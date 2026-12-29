#!/usr/bin/env python3
"""
NAT AI Threat Shield — Local Subscriber Quarantine Shield
=========================================================
Two-step subscriber-side port-sweep detector with 3-day MikroTik quarantine:
1. Flags any internal subscriber (src_ip) hitting >= 50,000 unique dst_ports
   in the analysis window.
2. For flagged subscribers, quarantines any non-whitelisted, non-cloud,
   non-camera dst_ip/32 where that subscriber hit >= 10,000 unique dst_ports,
   pushing it to the existing MikroTik `scanner` address-list with timeout=3d.
3. Saves subscriber attribution (src_ip, nat_ip, router_ip, timestamp window)
   to quarantine_cache.json and alerts Discord so NOC can trace dynamic PPPoE
   sessions in RADIUS and admins can promote (permanent) or release in the UI.
"""

import os
import sys
import json
import time
import logging
import ipaddress
import urllib.request
from typing import Dict, List, Any, Optional, Tuple

sys.path.insert(0, "/opt/nat-ai-agent")

import config
import ai_threat_classifier
from ai_threat_classifier import (
    CLICKHOUSE_HOST,
    CLICKHOUSE_PORT,
    CLICKHOUSE_DB,
    CLICKHOUSE_USER,
    CLICKHOUSE_PASSWORD,
    ADDRESS_LIST_NAME,
    is_threat_sync_enabled,
    is_whitelisted,
    is_target_locally_blocked,
    is_major_cloud_provider,
    resolve_asn_cymru,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("quarantine_shield")

QUARANTINE_CACHE_FILE = os.getenv(
    "QUARANTINE_CACHE_FILE", "/opt/nat-ai-agent/data/quarantine_cache.json"
)
CAMERA_PORTS = {
    19000, 19001, 8000, 37777, 37778, 34567, 8554, 554, 8883,
    10007, 15301, 21001, 6035, 3478, 4000, 4001, 8888, 8800, 2020,
    32100, 32108,
}


def load_quarantine_cache() -> Dict[str, Any]:
    """Loads quarantine_cache.json from disk."""
    if not os.path.exists(QUARANTINE_CACHE_FILE):
        return {"entries": {}}
    try:
        with open(QUARANTINE_CACHE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or "entries" not in data:
            return {"entries": {}}
        return data
    except Exception as e:
        logger.warning(f"Failed to load quarantine cache: {e}")
        return {"entries": {}}


def save_quarantine_cache(cache: Dict[str, Any]) -> bool:
    """Atomically writes quarantine_cache.json to disk."""
    try:
        os.makedirs(os.path.dirname(QUARANTINE_CACHE_FILE), exist_ok=True)
        tmp_path = f"{QUARANTINE_CACHE_FILE}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(cache, f, indent=2)
        os.replace(tmp_path, QUARANTINE_CACHE_FILE)
        return True
    except Exception as e:
        logger.error(f"Failed to save quarantine cache: {e}")
        return False


def is_actively_quarantined(target: str, cache: Optional[Dict[str, Any]] = None) -> bool:
    """Returns True if target has an active (unexpired) or permanent quarantine entry."""
    if cache is None:
        cache = load_quarantine_cache()
    entries = cache.get("entries", {})
    norm = target if "/" in target else f"{target}/32"
    entry = entries.get(norm) or entries.get(target.split("/")[0])
    if not entry:
        return False
    status = entry.get("status", "")
    if status == "permanent":
        return True
    if status == "quarantined_3d":
        expires_at = float(entry.get("expires_at") or 0)
        return expires_at > time.time()
    return False


def _build_sql_exclusions() -> str:
    exclusions = [
        "AND NOT (dst_ip >= IPv4StringToNum('100.64.0.0') AND dst_ip <= IPv4StringToNum('100.127.255.255'))",
        "AND NOT (dst_ip >= IPv4StringToNum('10.0.0.0') AND dst_ip <= IPv4StringToNum('10.255.255.255'))",
        "AND NOT (dst_ip >= IPv4StringToNum('172.16.0.0') AND dst_ip <= IPv4StringToNum('172.31.255.255'))",
        "AND NOT (dst_ip >= IPv4StringToNum('192.168.0.0') AND dst_ip <= IPv4StringToNum('192.168.255.255'))",
    ]
    for pool in getattr(config, "ISP_PUBLIC_POOLS", []):
        try:
            if pool and not pool.startswith("203.0.113."):
                net = ipaddress.ip_network(pool.strip())
                exclusions.append(
                    f"AND NOT (dst_ip >= IPv4StringToNum('{net.network_address}') AND dst_ip <= IPv4StringToNum('{net.broadcast_address}'))"
                )
        except Exception:
            pass
    mgmt_pools = os.getenv("INTERNAL_MANAGEMENT_NETWORKS", "")
    for pool in [x.strip() for x in mgmt_pools.split(",") if x.strip()]:
        try:
            net = ipaddress.ip_network(pool)
            exclusions.append(
                f"AND NOT (dst_ip >= IPv4StringToNum('{net.network_address}') AND dst_ip <= IPv4StringToNum('{net.broadcast_address}'))"
            )
        except Exception:
            pass
    return "\n          ".join(exclusions)


def _enrich_dst_intel(client, dst_ip: str) -> Tuple[str, str]:
    """Resolves ASN and org_name from ClickHouse destination_intel or Team Cymru."""
    asn = "Unknown"
    org = "External ISP"
    try:
        q = (
            f"SELECT asn_number, org_name FROM {CLICKHOUSE_DB}.destination_intel "
            f"WHERE ip = IPv4StringToNum('{dst_ip}') LIMIT 1"
        )
        res = client.query(q).result_rows
        if res and res[0][0] and str(res[0][1]).strip() and str(res[0][1]) != "External ISP":
            return f"AS{res[0][0]}", str(res[0][1])
    except Exception:
        pass
    try:
        cymru = resolve_asn_cymru(dst_ip)
        asn = cymru.get("asn", "Unknown")
        org = cymru.get("org_name", "External ISP")
    except Exception:
        pass
    return asn, org


def find_subscriber_quarantine_candidates(
    hours: float = 0.5,
    sub_port_threshold: int = 50000,
    dst_port_threshold: int = 10000,
) -> Dict[str, Any]:
    """
    Two-step detection:
    1. Find subscribers with total uniq(dst_port) >= sub_port_threshold.
    2. Inspect their per-dst_ip breakdown and filter by dst_port_threshold + safety guards.
    """
    import clickhouse_connect
    from router_registry import router_registry

    managed_ips = [
        a.ip for a in router_registry.get_adapters(enabled_only=True)
        if getattr(a, "ip", None)
    ]
    if not managed_ips:
        logger.warning("No enabled routers in router_registry; skipping Quarantine Shield scan.")
        return {
            "flagged_subscribers": [],
            "quarantine_candidates": [],
            "skipped_items": [],
        }

    quoted_routers = ", ".join(f"'{ip}'" for ip in managed_ips)
    router_clause = f"AND router_ip IN ({quoted_routers})"

    ai_threat_classifier.PROTECTED_NETWORKS = ai_threat_classifier._build_protected_networks()

    client = clickhouse_connect.get_client(
        host=CLICKHOUSE_HOST,
        port=CLICKHOUSE_PORT,
        database=CLICKHOUSE_DB,
        username=CLICKHOUSE_USER,
        password=CLICKHOUSE_PASSWORD,
    )
    interval_minutes = max(1, int(hours * 60))
    exclusions_clause = _build_sql_exclusions()

    # Step 1: Flag subscribers hitting >= sub_port_threshold unique dst_ports
    q_subs = f"""
    SELECT
        IPv4NumToString(src_ip) AS src_ip_str,
        IPv4NumToString(any(nat_src_ip)) AS nat_ip_str,
        topK(1)(router_ip)[1] AS router_ip_str,
        count() AS total_flows,
        uniq(dst_ip) AS distinct_dst_ips,
        uniq(dst_port) AS distinct_ports,
        min(timestamp) AS first_seen,
        max(timestamp) AS last_seen
    FROM {CLICKHOUSE_DB}.translations
    WHERE toDate(timestamp) >= today() - 1
      AND timestamp >= now() - INTERVAL {interval_minutes} MINUTE
      {router_clause}
      {exclusions_clause}
    GROUP BY src_ip
    HAVING distinct_ports >= {int(sub_port_threshold)}
    ORDER BY distinct_ports DESC, total_flows DESC
    LIMIT 30
    SETTINGS max_threads = 8, max_execution_time = 60
    """
    sub_rows = client.query(q_subs).result_rows

    flagged_subscribers: List[Dict[str, Any]] = []
    quarantine_candidates: List[Dict[str, Any]] = []
    skipped_items: List[Dict[str, Any]] = []

    if not sub_rows:
        client.close()
        return {
            "flagged_subscribers": [],
            "quarantine_candidates": [],
            "skipped_items": [],
        }

    q_cache = load_quarantine_cache()
    sub_ips = [str(r[0]) for r in sub_rows]
    for r in sub_rows:
        flagged_subscribers.append({
            "src_ip": str(r[0]),
            "nat_ip": str(r[1]),
            "router_ip": str(r[2]),
            "total_flows": int(r[3]),
            "distinct_dst_ips": int(r[4]),
            "distinct_ports": int(r[5]),
            "first_seen": str(r[6]),
            "last_seen": str(r[7]),
        })

    # Step 2: Per-(src_ip, dst_ip) breakdown for flagged subscribers
    quoted_subs = ", ".join(f"'{ip}'" for ip in sub_ips)
    q_pairs = f"""
    SELECT
        IPv4NumToString(src_ip) AS src_ip_str,
        IPv4NumToString(any(nat_src_ip)) AS nat_ip_str,
        topK(1)(router_ip)[1] AS router_ip_str,
        IPv4NumToString(dst_ip) AS dst_ip_str,
        count() AS total_flows,
        uniq(dst_port) AS distinct_ports,
        topK(2)(protocol) AS protocols,
        topK(25)(dst_port) AS sample_ports,
        min(timestamp) AS first_seen,
        max(timestamp) AS last_seen
    FROM {CLICKHOUSE_DB}.translations
    WHERE toDate(timestamp) >= today() - 1
      AND timestamp >= now() - INTERVAL {interval_minutes} MINUTE
      AND src_ip IN ({quoted_subs})
      {router_clause}
      {exclusions_clause}
    GROUP BY src_ip, dst_ip
    HAVING distinct_ports >= {int(dst_port_threshold)}
    ORDER BY distinct_ports DESC, total_flows DESC
    LIMIT 60
    SETTINGS max_threads = 8, max_execution_time = 60
    """
    pair_rows = client.query(q_pairs).result_rows

    seen_targets = set()
    for r in pair_rows:
        src_ip = str(r[0])
        nat_ip = str(r[1])
        router_ip = str(r[2])
        dst_ip = str(r[3])
        target = f"{dst_ip}/32"
        total_flows = int(r[4])
        distinct_ports = int(r[5])
        protocols = [str(p) for p in r[6]]
        sample_ports = [int(p) for p in r[7]]
        first_seen = str(r[8])
        last_seen = str(r[9])

        if target in seen_targets:
            continue
        seen_targets.add(target)

        from threat_shield_engine import is_whitelisted as engine_is_whitelisted
        if is_whitelisted(dst_ip) or is_whitelisted(target) or engine_is_whitelisted(dst_ip) or engine_is_whitelisted(target):
            skipped_items.append({"target": target, "src_ip": src_ip, "reason": "whitelisted"})
            continue

        if is_actively_quarantined(target, q_cache) or is_target_locally_blocked(target):
            skipped_items.append({"target": target, "src_ip": src_ip, "reason": "already_blocked_or_quarantined"})
            continue

        if any(p in CAMERA_PORTS for p in sample_ports):
            skipped_items.append({"target": target, "src_ip": src_ip, "reason": "camera_port_guard"})
            continue

        asn, org = _enrich_dst_intel(client, dst_ip)
        if is_major_cloud_provider(org, asn):
            skipped_items.append({"target": target, "src_ip": src_ip, "reason": f"cloud_guard ({org})"})
            continue

        quarantine_candidates.append({
            "target": target,
            "dst_ip": dst_ip,
            "src_ip": src_ip,
            "nat_ip": nat_ip,
            "router_ip": router_ip,
            "total_flows": total_flows,
            "distinct_ports": distinct_ports,
            "protocols": protocols,
            "sample_ports": sample_ports,
            "asn": asn,
            "org_name": org,
            "first_seen": first_seen,
            "last_seen": last_seen,
        })

    client.close()
    return {
        "flagged_subscribers": flagged_subscribers,
        "quarantine_candidates": quarantine_candidates,
        "skipped_items": skipped_items,
    }


def apply_quarantines(
    candidates: List[Dict[str, Any]],
    timeout: str = "3d",
    dry_run: bool = True,
) -> Dict[str, Any]:
    """Pushes 3-day quarantine entries onto the MikroTik `scanner` address-list."""
    if dry_run or not candidates:
        return {"applied": 0, "dry_run": dry_run, "results": []}

    from threat_shield_engine import threat_engine
    from router_registry import router_registry

    q_cache = load_quarantine_cache()
    now_ts = time.time()
    ttl_seconds = 3 * 86400

    results = []
    applied = 0

    for c in candidates:
        target = c["target"]
        org_short = (c.get("org_name") or "External")[:20].replace('"', "").replace("'", "")
        comment = f"Quarantine-3d: src={c['src_ip']} | {c['distinct_ports']}p | {org_short}"

        adapter = router_registry.get_adapter_by_ip(c["router_ip"])
        if not adapter or not getattr(adapter, "enabled", True):
            msg = f"Originating router {c['router_ip']} not found or disabled in router_registry; skipping fleet-wide push."
            logger.warning(msg)
            results.append({"target": target, "ok": False, "msg": msg})
            continue
        target_router_id = adapter.router_id

        ok, msg = threat_engine.add_threat_to_fleet(
            address=target,
            comment=comment,
            router_id=target_router_id,
            list_name=ADDRESS_LIST_NAME,
            timeout=timeout,
        )
        results.append({"target": target, "ok": ok, "msg": msg})
        if ok:
            applied += 1
            q_cache["entries"][target] = {
                "target": target,
                "dst_ip": c["dst_ip"],
                "src_ip": c["src_ip"],
                "nat_ip": c["nat_ip"],
                "router_ip": c["router_ip"],
                "total_flows": c["total_flows"],
                "distinct_ports": c["distinct_ports"],
                "protocols": c["protocols"],
                "asn": c["asn"],
                "org_name": c["org_name"],
                "first_seen": c["first_seen"],
                "last_seen": c["last_seen"],
                "comment": comment,
                "timeout": timeout,
                "status": "quarantined_3d",
                "created_at": now_ts,
                "expires_at": now_ts + ttl_seconds,
                "router_scope": target_router_id,
            }

    if applied > 0:
        save_quarantine_cache(q_cache)

    return {"applied": applied, "dry_run": False, "results": results}


def _get_discord_webhook() -> str:
    try:
        from config_vault import ConfigVault
        url = (ConfigVault().get("DISCORD_WEBHOOK_URL") or "").strip()
        if url:
            return url
    except Exception:
        pass
    return os.getenv("DISCORD_WEBHOOK_URL", "").strip()


def send_quarantine_discord_report(
    flagged_subscribers: List[Dict[str, Any]],
    candidates: List[Dict[str, Any]],
    applied_count: int,
    dry_run: bool,
    timeout: str = "3d",
) -> bool:
    if not flagged_subscribers and not candidates:
        return False
    webhook_url = _get_discord_webhook()
    if not webhook_url or "discord.com" not in webhook_url:
        return False

    sub_lines = []
    for s in flagged_subscribers[:6]:
        t1 = str(s.get("first_seen", ""))[11:19] or str(s.get("first_seen", ""))[:19]
        t2 = str(s.get("last_seen", ""))[11:19] or str(s.get("last_seen", ""))[:19]
        line = (
            f"• `{s['src_ip']}` (NAT `{s['nat_ip']}` @ `{s['router_ip']}`) — "
            f"**{s['distinct_ports']:,}**p | **{s['total_flows']:,}**f | `{t1}–{t2}`"
        )
        if sum(len(x) + 1 for x in sub_lines) + len(line) <= 980:
            sub_lines.append(line)

    dst_lines = []
    for c in candidates[:8]:
        line = (
            f"• `{c['target']}` ({c['asn']} {c['org_name'][:25]}) — "
            f"**{c['distinct_ports']:,}**p | **{c['total_flows']:,}**f | from `{c['src_ip']}`"
        )
        if sum(len(x) + 1 for x in dst_lines) + len(line) <= 980:
            dst_lines.append(line)

    mode_label = "DRY RUN" if dry_run else f"ENFORCED ({applied_count} quarantined for {timeout} on `{ADDRESS_LIST_NAME}`)"
    payload = {
        "embeds": [
            {
                "title": "🛡️ Local Subscriber Quarantine Shield Alert",
                "description": f"**Status:** {mode_label}",
                "color": 16750848 if not dry_run else 3447003,
                "fields": [
                    {
                        "name": f"Flagged Subscribers (>=50k ports) [{len(flagged_subscribers)}]",
                        "value": "\n".join(sub_lines) or "None",
                        "inline": False,
                    },
                    {
                        "name": f"Quarantined Destinations (>=10k ports) [{len(candidates)}]",
                        "value": "\n".join(dst_lines) or "None (spread across many IPs or filtered by whitelist/cloud guard)",
                        "inline": False,
                    },
                ],
                "footer": {"text": "Dynamic PPPoE note: match src_ip + timestamp in RADIUS to identify subscriber CPE."},
            }
        ]
    }
    try:
        req = urllib.request.Request(
            webhook_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "NAT-AI-Quarantine/1.0"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return 200 <= resp.status < 300
    except Exception as e:
        logger.warning(f"Discord quarantine webhook failed: {e}")
        return False


def main():
    import argparse

    parser = argparse.ArgumentParser(description="Local Subscriber Quarantine Shield (50k/10k)")
    parser.add_argument("--hours", type=float, default=0.5, help="Analysis window in hours (default: 0.5 = 30m)")
    parser.add_argument("--sub-ports", type=int, default=50000, help="Subscriber total distinct_ports threshold (default: 50000)")
    parser.add_argument("--dst-ports", type=int, default=10000, help="Per-dst_ip distinct_ports threshold (default: 10000)")
    parser.add_argument("--timeout", type=str, default="3d", help="MikroTik address-list timeout (default: 3d)")
    parser.add_argument("--apply", action="store_true", default=False, help="Apply 3-day quarantine to MikroTik")
    parser.add_argument("--discord", action="store_true", default=False, help="Send Discord alert")
    parser.add_argument("--force", action="store_true", default=False, help="Run even if Threat Shield sync is paused")
    args = parser.parse_args()

    if not args.force and not is_threat_sync_enabled():
        logger.info("Threat Shield sync is paused. Skipping Quarantine Shield cycle.")
        return

    res = find_subscriber_quarantine_candidates(
        hours=args.hours,
        sub_port_threshold=args.sub_ports,
        dst_port_threshold=args.dst_ports,
    )
    subs = res["flagged_subscribers"]
    cands = res["quarantine_candidates"]
    skipped = res["skipped_items"]

    print("=" * 95)
    print(f"LOCAL QUARANTINE SHIELD | Window: {args.hours}h | Sub>={args.sub_ports:,}p | Dst>={args.dst_ports:,}p | Mode: {'APPLY' if args.apply else 'DRY-RUN'}")
    print("=" * 95)
    print(f"Flagged subscribers: {len(subs)} | Quarantine candidates: {len(cands)} | Skipped by guards: {len(skipped)}")

    for s in subs:
        print(f"  [SUB] {s['src_ip']} (NAT {s['nat_ip']} @ {s['router_ip']}) -> {s['distinct_ports']:,} ports, {s['total_flows']:,} flows ({s['first_seen']} .. {s['last_seen']})")
    for c in cands:
        print(f"  [DST] {c['target']} ({c['asn']} {c['org_name']}) <- {c['src_ip']} | {c['distinct_ports']:,} ports, {c['total_flows']:,} flows")
    for sk in skipped:
        print(f"  [SKIP] {sk['target']} (src={sk['src_ip']}) -> {sk['reason']}")

    apply_res = apply_quarantines(cands, timeout=args.timeout, dry_run=not args.apply)
    if args.apply:
        print(f"[OK] Quarantined {apply_res['applied']} targets for {args.timeout} on list '{ADDRESS_LIST_NAME}'.")

    if args.discord and (subs or cands):
        send_quarantine_discord_report(
            flagged_subscribers=subs,
            candidates=cands,
            applied_count=apply_res["applied"],
            dry_run=not args.apply,
            timeout=args.timeout,
        )


if __name__ == "__main__":
    main()
