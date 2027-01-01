#!/usr/bin/env python3
"""
NAT AI Threat Shield — Fast Local Subscriber Quarantine Shield
==============================================================
Runs as a persistent 15-second daemon (scanning the last 3 minutes of
ClickHouse NAT logs) plus a periodic 30-minute sweep every 10 minutes:

1. Step 1 (Subscriber Trigger): Flags any internal subscriber (src_ip) on an
   enabled router_registry router with total uniq(dst_port) >= 50,000
   (or >= 30,000 in the 3-minute fast window).
2. Step 2 (Destination Tiering): For flagged subscribers, inspects per-dst_ip
   usage (excluding whitelisted, active-blocked, camera-port, and cloud IPs):
   - >= 60,000 unique dst_ports -> Quarantine dst_ip/32 for 7 days (`timeout=7d`)
   - >= 10,000 unique dst_ports -> Quarantine dst_ip/32 for 3 days (`timeout=3d`)
   - Existing 3-day entries that cross >= 60,000 ports are upgraded to 7 days.
3. Enforcement: Pushes ONLY to the originating MikroTik router's `scanner`
   address-list (never fleet-wide, and never for routers not in router_registry).
4. Alerts: Sends Discord alerts only on new quarantines/upgrades or newly
   flagged subscribers (15-minute per-subscriber cooldown to avoid spam).
"""

import os
import sys
import json
import time
import signal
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

_RUNNING = True
_SUB_ALERT_COOLDOWN: Dict[str, float] = {}
ALERT_COOLDOWN_SECONDS = 900  # 15 minutes


def _handle_stop(signum, frame):
    global _RUNNING
    logger.info(f"Received signal {signum}; shutting down gracefully...")
    _RUNNING = False


signal.signal(signal.SIGTERM, _handle_stop)
signal.signal(signal.SIGINT, _handle_stop)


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


def get_active_quarantine_status(target: str, cache: Optional[Dict[str, Any]] = None) -> Optional[str]:
    """Returns 'permanent', 'quarantined_7d', 'quarantined_3d', or None if not active."""
    if cache is None:
        cache = load_quarantine_cache()
    entries = cache.get("entries", {})
    norm = target if "/" in target else f"{target}/32"
    entry = entries.get(norm) or entries.get(target.split("/")[0])
    if not entry:
        return None
    status = entry.get("status", "")
    if status == "permanent":
        return "permanent"
    if status in ("quarantined_3d", "quarantined_7d"):
        expires_at = float(entry.get("expires_at") or 0)
        if expires_at > time.time():
            return status
    return None


def is_actively_quarantined(target: str, cache: Optional[Dict[str, Any]] = None) -> bool:
    return get_active_quarantine_status(target, cache) is not None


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


def _get_ch_client():
    import clickhouse_connect
    return clickhouse_connect.get_client(
        host=CLICKHOUSE_HOST,
        port=CLICKHOUSE_PORT,
        database=CLICKHOUSE_DB,
        username=CLICKHOUSE_USER,
        password=CLICKHOUSE_PASSWORD,
    )


def find_subscriber_quarantine_candidates(
    minutes: int = 3,
    sub_port_threshold: int = 50000,
    dst_port_threshold: int = 10000,
    dst_port_7d_threshold: int = 60000,
    client=None,
) -> Dict[str, Any]:
    """
    Two-step detection:
    1. Find subscribers on enabled routers with total uniq(dst_port) >= sub_port_threshold.
    2. Inspect per-dst_ip breakdown:
       - >= dst_port_7d_threshold (60k) -> 7d quarantine (or upgrade 3d -> 7d)
       - >= dst_port_threshold (10k)    -> 3d quarantine
    """
    from router_registry import router_registry
    from threat_shield_engine import is_whitelisted as engine_is_whitelisted

    managed_ips = [
        a.ip for a in router_registry.get_adapters(enabled_only=True)
        if getattr(a, "ip", None)
    ]
    if not managed_ips:
        logger.warning("No enabled routers in router_registry; skipping Quarantine Shield scan.")
        return {"flagged_subscribers": [], "quarantine_candidates": [], "skipped_items": []}

    quoted_routers = ", ".join(f"'{ip}'" for ip in managed_ips)
    router_clause = f"AND router_ip IN ({quoted_routers})"

    ai_threat_classifier.PROTECTED_NETWORKS = ai_threat_classifier._build_protected_networks()

    owns_client = client is None
    if owns_client:
        client = _get_ch_client()

    interval_minutes = max(1, int(minutes))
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
    SETTINGS max_threads = 4, max_execution_time = 20
    """
    try:
        sub_rows = client.query(q_subs).result_rows

        flagged_subscribers: List[Dict[str, Any]] = []
        quarantine_candidates: List[Dict[str, Any]] = []
        skipped_items: List[Dict[str, Any]] = []

        if not sub_rows:
            return {"flagged_subscribers": [], "quarantine_candidates": [], "skipped_items": []}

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
        SETTINGS max_threads = 4, max_execution_time = 20
        """
        pair_rows = client.query(q_pairs).result_rows

        # Compute combined unique dst_ports per dst_ip across the window so multi-sub cloud floods
        # (e.g. 12 subs x 55k ports = 65,532 total ports on 1 dst_ip) are accurately tiered at 7d.
        dst_total_ports_map: Dict[str, int] = {}
        if pair_rows:
            unique_dsts = list({str(r[3]) for r in pair_rows})
            quoted_dsts = ", ".join(f"'{ip}'" for ip in unique_dsts)
            q_dst_totals = f"""
            SELECT IPv4NumToString(dst_ip) AS dst_ip_str, uniq(dst_port) AS total_ports
            FROM {CLICKHOUSE_DB}.translations
            WHERE toDate(timestamp) >= today() - 1
              AND timestamp >= now() - INTERVAL {interval_minutes} MINUTE
              AND dst_ip IN ({quoted_dsts})
              {router_clause}
            GROUP BY dst_ip
            SETTINGS max_threads = 4, max_execution_time = 15
            """
            for dr in client.query(q_dst_totals).result_rows:
                dst_total_ports_map[str(dr[0])] = int(dr[1])

        seen_targets = set()
        for r in pair_rows:
            src_ip = str(r[0])
            nat_ip = str(r[1])
            router_ip = str(r[2])
            dst_ip = str(r[3])
            target = f"{dst_ip}/32"
            total_flows = int(r[4])
            distinct_ports = max(int(r[5]), dst_total_ports_map.get(dst_ip, 0))
            protocols = [str(p) for p in r[6]]
            sample_ports = [int(p) for p in r[7]]
            first_seen = str(r[8])
            last_seen = str(r[9])

            if target in seen_targets:
                continue
            seen_targets.add(target)

            if is_whitelisted(dst_ip) or is_whitelisted(target) or engine_is_whitelisted(dst_ip) or engine_is_whitelisted(target):
                skipped_items.append({"target": target, "src_ip": src_ip, "reason": "whitelisted"})
                continue

            desired_tier = "7d" if distinct_ports >= dst_port_7d_threshold else "3d"
            active_status = get_active_quarantine_status(target, q_cache)
            is_upgrade = False

            if active_status == "permanent" or active_status == "quarantined_7d":
                skipped_items.append({"target": target, "src_ip": src_ip, "reason": f"already_{active_status}"})
                continue
            elif active_status == "quarantined_3d":
                if desired_tier == "7d":
                    is_upgrade = True
                else:
                    skipped_items.append({"target": target, "src_ip": src_ip, "reason": "already_quarantined_3d"})
                    continue
            elif is_target_locally_blocked(target):
                skipped_items.append({"target": target, "src_ip": src_ip, "reason": "already_blocked"})
                continue

            if any(p in CAMERA_PORTS for p in sample_ports):
                skipped_items.append({"target": target, "src_ip": src_ip, "reason": "camera_port_guard"})
                continue

            asn, org = _enrich_dst_intel(client, dst_ip)
            if is_major_cloud_provider(org, asn) and distinct_ports < dst_port_7d_threshold:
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
                "tier": desired_tier,
                "is_upgrade": is_upgrade,
            })

        return {
            "flagged_subscribers": flagged_subscribers,
            "quarantine_candidates": quarantine_candidates,
            "skipped_items": skipped_items,
        }
    finally:
        if owns_client and client:
            try:
                client.close()
            except Exception:
                pass


def apply_quarantines(
    candidates: List[Dict[str, Any]],
    dry_run: bool = True,
) -> Dict[str, Any]:
    """Pushes 3-day or 7-day quarantine entries onto ONLY the originating router's `scanner` list."""
    if dry_run or not candidates:
        return {"applied": 0, "dry_run": dry_run, "results": []}

    from threat_shield_engine import threat_engine
    from router_registry import router_registry

    q_cache = load_quarantine_cache()
    now_ts = time.time()

    results = []
    applied = 0

    for c in candidates:
        target = c["target"]
        tier = c.get("tier", "3d")
        timeout = "7d" if tier == "7d" else "3d"
        ttl_seconds = (7 if tier == "7d" else 3) * 86400
        status_label = "quarantined_7d" if tier == "7d" else "quarantined_3d"

        org_short = (c.get("org_name") or "External")[:20].replace('"', "").replace("'", "")
        comment = f"Quarantine-{timeout}: src={c['src_ip']} | {c['distinct_ports']}p | {org_short}"

        adapter = router_registry.get_adapter_by_ip(c["router_ip"])
        if not adapter or not getattr(adapter, "enabled", True):
            msg = f"Originating router {c['router_ip']} not found or disabled in router_registry; skipping."
            logger.warning(msg)
            results.append({"target": target, "ok": False, "msg": msg})
            continue
        target_router_id = adapter.router_id

        # If upgrading from 3d -> 7d, remove the old 3d entry first so MikroTik accepts the new 7d TTL
        if c.get("is_upgrade"):
            threat_engine.remove_threat_from_fleet(
                address=target,
                router_id=target_router_id,
                list_name=ADDRESS_LIST_NAME,
            )

        ok, msg = threat_engine.add_threat_to_fleet(
            address=target,
            comment=comment,
            router_id=target_router_id,
            list_name=ADDRESS_LIST_NAME,
            timeout=timeout,
        )
        results.append({"target": target, "tier": timeout, "upgrade": c.get("is_upgrade", False), "ok": ok, "msg": msg})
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
                "status": status_label,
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
        tier = c.get("tier", "3d")
        tag = f"[{tier.upper()}{' UPGRADE' if c.get('is_upgrade') else ''}]"
        line = (
            f"• `{c['target']}` **{tag}** ({c['asn']} {c['org_name'][:22]}) — "
            f"**{c['distinct_ports']:,}**p | **{c['total_flows']:,}**f | from `{c['src_ip']}`"
        )
        if sum(len(x) + 1 for x in dst_lines) + len(line) <= 980:
            dst_lines.append(line)

    mode_label = "DRY RUN" if dry_run else f"ENFORCED ({applied_count} quarantined on `{ADDRESS_LIST_NAME}`)"
    payload = {
        "embeds": [
            {
                "title": "🛡️ Fast Local Quarantine Shield Alert",
                "description": f"**Status:** {mode_label}",
                "color": 15158332 if any(c.get("tier") == "7d" for c in candidates) else (16750848 if not dry_run else 3447003),
                "fields": [
                    {
                        "name": f"Flagged Subscribers [{len(flagged_subscribers)}]",
                        "value": "\n".join(sub_lines) or "None",
                        "inline": False,
                    },
                    {
                        "name": f"Quarantined Destinations (3d >=10k / 7d >=60k) [{len(candidates)}]",
                        "value": "\n".join(dst_lines) or "None (spread across many IPs or filtered by guards)",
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
            headers={"Content-Type": "application/json", "User-Agent": "NAT-AI-Quarantine/2.0"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return 200 <= resp.status < 300
    except Exception as e:
        logger.warning(f"Discord quarantine webhook failed: {e}")
        return False


def _filter_new_alert_subs(subs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    now = time.time()
    fresh = []
    for s in subs:
        ip = s["src_ip"]
        if now - _SUB_ALERT_COOLDOWN.get(ip, 0) >= ALERT_COOLDOWN_SECONDS:
            fresh.append(s)
            _SUB_ALERT_COOLDOWN[ip] = now
    return fresh


def run_cycle(
    minutes: int,
    sub_ports: int,
    dst_ports: int,
    dst_ports_7d: int,
    apply_mode: bool,
    discord_mode: bool,
    force: bool,
    client=None,
    quiet_if_empty: bool = False,
):
    if not force and not is_threat_sync_enabled():
        if not quiet_if_empty:
            logger.info("Threat Shield sync is paused. Skipping Quarantine Shield cycle.")
        return

    res = find_subscriber_quarantine_candidates(
        minutes=minutes,
        sub_port_threshold=sub_ports,
        dst_port_threshold=dst_ports,
        dst_port_7d_threshold=dst_ports_7d,
        client=client,
    )
    subs = res["flagged_subscribers"]
    cands = res["quarantine_candidates"]
    skipped = res["skipped_items"]

    if not quiet_if_empty or subs or cands:
        logger.info(
            f"[WINDOW {minutes}m] Flagged subs: {len(subs)} | Quarantine candidates: {len(cands)} | Skipped: {len(skipped)}"
        )
        for s in subs:
            logger.info(f"  [SUB] {s['src_ip']} (NAT {s['nat_ip']} @ {s['router_ip']}) -> {s['distinct_ports']:,}p, {s['total_flows']:,}f")
        for c in cands:
            logger.info(f"  [DST {c['tier'].upper()}] {c['target']} ({c['asn']} {c['org_name']}) <- {c['src_ip']} | {c['distinct_ports']:,}p, {c['total_flows']:,}f")

    apply_res = apply_quarantines(cands, dry_run=not apply_mode)
    if apply_mode and apply_res["applied"] > 0:
        logger.info(f"[OK] Enforced {apply_res['applied']} quarantine rule(s) on originating router '{ADDRESS_LIST_NAME}'.")

    if discord_mode:
        fresh_subs = _filter_new_alert_subs(subs)
        # Alert immediately if any new dst_ip was quarantined/upgraded OR a brand-new subscriber crossed the threshold
        if cands or fresh_subs:
            send_quarantine_discord_report(
                flagged_subscribers=subs if cands else fresh_subs,
                candidates=cands,
                applied_count=apply_res["applied"],
                dry_run=not apply_mode,
            )


def main():
    import argparse

    parser = argparse.ArgumentParser(description="Fast Local Subscriber Quarantine Shield (15s/3m + 7d/3d tiers)")
    parser.add_argument("--minutes", type=int, default=3, help="Fast scan window in minutes (default: 3)")
    parser.add_argument("--sub-ports", type=int, default=30000, help="Fast-window subscriber distinct_ports threshold (default: 30000)")
    parser.add_argument("--slow-sub-ports", type=int, default=50000, help="30m-window subscriber distinct_ports threshold (default: 50000)")
    parser.add_argument("--dst-ports", type=int, default=10000, help="Per-dst_ip 3-day quarantine threshold (default: 10000)")
    parser.add_argument("--dst-ports-7d", type=int, default=60000, help="Per-dst_ip 7-day quarantine threshold (default: 60000)")
    parser.add_argument("--interval", type=int, default=15, help="Daemon poll interval in seconds (default: 15)")
    parser.add_argument("--daemon", action="store_true", default=False, help="Run continuously every --interval seconds")
    parser.add_argument("--apply", action="store_true", default=False, help="Apply quarantine entries to originating MikroTik router")
    parser.add_argument("--discord", action="store_true", default=False, help="Send Discord alerts on new detections")
    parser.add_argument("--force", action="store_true", default=False, help="Run even if Threat Shield sync is paused")
    args = parser.parse_args()

    if not args.daemon:
        run_cycle(
            minutes=args.minutes,
            sub_ports=args.sub_ports,
            dst_ports=args.dst_ports,
            dst_ports_7d=args.dst_ports_7d,
            apply_mode=args.apply,
            discord_mode=args.discord,
            force=args.force,
            quiet_if_empty=False,
        )
        return

    logger.info(
        f"Starting Fast Quarantine Daemon: poll={args.interval}s, fast_window={args.minutes}m (sub>={args.sub_ports:,}p), "
        f"slow_window=30m (sub>={args.slow_sub_ports:,}p), dst_3d>={args.dst_ports:,}p, dst_7d>={args.dst_ports_7d:,}p, apply={args.apply}"
    )

    ch_client = None
    last_slow_sweep = 0.0
    SLOW_SWEEP_INTERVAL = 600  # 10 minutes

    while _RUNNING:
        cycle_start = time.time()
        try:
            if ch_client is None:
                ch_client = _get_ch_client()

            # Fast 3-minute cycle every 15s
            run_cycle(
                minutes=args.minutes,
                sub_ports=args.sub_ports,
                dst_ports=args.dst_ports,
                dst_ports_7d=args.dst_ports_7d,
                apply_mode=args.apply,
                discord_mode=args.discord,
                force=args.force,
                client=ch_client,
                quiet_if_empty=True,
            )

            # Periodic 30-minute sweep every 10 minutes for slower scanners
            if cycle_start - last_slow_sweep >= SLOW_SWEEP_INTERVAL:
                last_slow_sweep = cycle_start
                run_cycle(
                    minutes=30,
                    sub_ports=args.slow_sub_ports,
                    dst_ports=args.dst_ports,
                    dst_ports_7d=args.dst_ports_7d,
                    apply_mode=args.apply,
                    discord_mode=args.discord,
                    force=args.force,
                    client=ch_client,
                    quiet_if_empty=True,
                )
        except Exception as e:
            logger.error(f"Daemon cycle error: {e}")
            if ch_client is not None:
                try:
                    ch_client.close()
                except Exception:
                    pass
                ch_client = None

        elapsed = time.time() - cycle_start
        sleep_for = max(1.0, args.interval - elapsed)
        # Sleep in 1s increments for responsive SIGTERM shutdown
        end_sleep = time.time() + sleep_for
        while _RUNNING and time.time() < end_sleep:
            time.sleep(min(1.0, max(0.1, end_sleep - time.time())))

    if ch_client is not None:
        try:
            ch_client.close()
        except Exception:
            pass
    logger.info("Fast Quarantine Daemon stopped.")


if __name__ == "__main__":
    main()
