#!/usr/bin/env python3

"""

NAT AI Threat Shield — Autonomous AI Threat Classifier Engine

===================================================================

Replaces static 3 AM / 15-minute heuristic rules with an Agentic LLM Decision Engine.

Integrates with:

- AIKeyVault: Encrypted multi-account priority key pool with custom naming & failover.

- ClickHouse CTE: Sub-second traffic aggregation (~0.25s).

- Google Gemini AI API: Structured JSON threat evaluation.

- MikroTik RouterOS: Dynamic address-list synchronization & single-IP pruning.

- Threat Shield Web UI: Real-time 15-minute threat streaming.

- Discord Operations Alerts: Rich threat reports with AI explanations.

"""

import os

import sys

import json

import time

import logging

import ipaddress

import urllib.request

import urllib.error

from typing import Dict, List, Tuple, Any, Optional

import config

try:

    from ai_key_vault import key_vault

except ImportError:

    try:

        sys.path.insert(0, "/opt/nat-ai-agent")

        from ai_key_vault import key_vault

    except Exception:

        key_vault = None

def is_threat_sync_enabled() -> bool:

    try:

        from threat_shield_engine import is_sync_enabled

        return is_sync_enabled()

    except Exception:

        try:

            import mikrotik_sync

            return mikrotik_sync.is_sync_enabled()

        except Exception:

            return True

logging.basicConfig(

    level=logging.INFO,

    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"

)

logger = logging.getLogger("ai_threat_classifier")

# Router & Storage Settings

def _get_default_router_ip() -> str:

    env_ip = os.getenv("MIKROTIK_IP", "").strip()

    if env_ip and not env_ip.startswith("192.0.2."):

        return env_ip

    try:

        from router_registry import router_registry

        adapters = router_registry.get_adapters(enabled_only=True)

        if adapters:

            return adapters[0].ip

    except Exception:

        pass

    try:

        cfg_ip = getattr(config, "MIKROTIK_IP", "")

        if cfg_ip and not cfg_ip.startswith("192.0.2."):

            return cfg_ip

    except Exception:

        pass

    return "192.0.2.1"

MIKROTIK_IP = _get_default_router_ip()

ADDRESS_LIST_NAME = os.getenv("MIKROTIK_ADDRESS_LIST", "scanner")

CLICKHOUSE_HOST = os.getenv("CLICKHOUSE_HOST", "127.0.0.1")

CLICKHOUSE_PORT = int(os.getenv("CLICKHOUSE_PORT", "8123"))

CLICKHOUSE_DB = os.getenv("CLICKHOUSE_DB", "nat_logs")

CLICKHOUSE_USER = os.getenv("CLICKHOUSE_USER", "default")

CLICKHOUSE_PASSWORD = os.getenv("CLICKHOUSE_PASSWORD", "")

try:

    from config_vault import ConfigVault

    _cv = ConfigVault()

    _vault_disc = _cv.get("DISCORD_WEBHOOK_URL", "")

except Exception:

    _vault_disc = ""

DISCORD_WEBHOOK_URL = os.getenv("DISCORD_WEBHOOK_URL", _vault_disc or getattr(config, "DISCORD_WEBHOOK_URL", ""))

LATEST_THREATS_FILE = os.getenv("LATEST_THREATS_FILE", "/opt/nat-ai-agent/data/latest_ai_threats.json")

# Protected ISP Whitelist (Strictly Immune from Blocking)

def _build_protected_networks() -> List[ipaddress.IPv4Network]:

    nets = [

        ipaddress.ip_network("10.0.0.0/8"),

        ipaddress.ip_network("172.16.0.0/12"),

        ipaddress.ip_network("192.168.0.0/16"),

        ipaddress.ip_network("127.0.0.0/8"),

        ipaddress.ip_network("100.64.0.0/10"),

    ]

    for pool in getattr(config, "ISP_PUBLIC_POOLS", []):

        try:

            if pool and not pool.startswith("203.0.113."):

                nets.append(ipaddress.ip_network(pool.strip()))

        except Exception:

            pass

    mgmt_pools = os.getenv("INTERNAL_MANAGEMENT_NETWORKS", "")

    for pool in [x.strip() for x in mgmt_pools.split(",") if x.strip()]:

        try:

            nets.append(ipaddress.ip_network(pool))

        except Exception:

            pass

    for pool in getattr(config, "CGNAT_POOLS", []):

        try:

            nets.append(ipaddress.ip_network(pool.strip()))

        except Exception:

            pass

    # Dynamic Threat Shield Whitelist entries

    try:

        from threat_shield_engine import get_threat_whitelist

        wl = get_threat_whitelist()

        for target in wl.get("entries", {}).keys():

            try:

                if "/" in target:

                    nets.append(ipaddress.ip_network(target.strip(), strict=False))

                else:

                    nets.append(ipaddress.ip_network(f"{target.strip()}/32"))

            except Exception:

                pass

    except Exception as e:

        logger.warning(f"Could not load dynamic threat whitelist into protected networks: {e}")

    return nets

PROTECTED_NETWORKS = _build_protected_networks()

GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-lite-latest", "gemini-2.5-flash-lite", "gemini-3.8-flash"]

def is_whitelisted(addr_str: str) -> bool:

    try:

        if "/" in addr_str:

            target_net = ipaddress.ip_network(addr_str, strict=False)

            return any(target_net.overlaps(p) for p in PROTECTED_NETWORKS)

        else:

            target_ip = ipaddress.ip_address(addr_str)

            return any(target_ip in p for p in PROTECTED_NETWORKS)

    except Exception:

        return False

# ==============================================================================

LOCAL_BLOCK_CACHE_FILE = os.getenv("LOCAL_BLOCK_CACHE_FILE", "/opt/nat-ai-agent/data/active_blocked_cache.json")

def get_local_blocked_cache() -> Dict[str, Any]:

    """Reads local blocked targets cache from disk (<1ms, zero SSH)."""

    if os.path.exists(LOCAL_BLOCK_CACHE_FILE):

        try:

            with open(LOCAL_BLOCK_CACHE_FILE, "r", encoding="utf-8") as f:

                data = json.load(f)

                return data if isinstance(data, dict) else {"targets": {}}

        except Exception as e:

            logger.warning(f"Error reading local blocked cache: {e}")

    return {"targets": {}}

def is_target_locally_blocked(target: str, cache: Optional[Dict[str, Any]] = None) -> bool:
    """Checks if a target IP (/32 or plain IP) or subnet (/24) is already recorded as blocked."""
    if cache is None:
        cache = get_local_blocked_cache()
    targets = cache.get("targets", {})
    clean_target = str(target).strip()
    plain_ip = clean_target[:-3] if clean_target.endswith("/32") else (clean_target.split("/")[0] if "/" in clean_target else clean_target)
    cidr_32 = f"{plain_ip}/32"

    if clean_target in targets or plain_ip in targets or cidr_32 in targets:
        return True

    try:
        if "/" in clean_target:
            net = ipaddress.ip_network(clean_target, strict=False)
            parent_24 = f"{ipaddress.ip_network(f'{net.network_address}/24', strict=False).network_address}/24"
        else:
            parent_24 = f"{ipaddress.ip_network(f'{clean_target}/24', strict=False).network_address}/24"
        if parent_24 in targets:
            return True
    except Exception:
        pass

    try:
        q_cache_file = os.getenv("QUARANTINE_CACHE_FILE", "/opt/nat-ai-agent/data/quarantine_cache.json")
        if os.path.exists(q_cache_file):
            with open(q_cache_file, "r", encoding="utf-8") as qf:
                q_entries = json.load(qf).get("entries", {})
            q_entry = q_entries.get(clean_target) or q_entries.get(plain_ip) or q_entries.get(cidr_32)
            if q_entry:
                q_status = q_entry.get("status", "")
                if q_status == "permanent" or (q_status in ("quarantined_3d", "quarantined_7d") and float(q_entry.get("expires_at") or 0) > time.time()):
                    return True
    except Exception:
        pass

    return False

def add_targets_to_local_cache(verdicts_or_targets: List[Any], updated_by: str = "ai_classifier"):

    """Adds newly blocked targets to local cache immediately."""

    cache = get_local_blocked_cache()

    targets = cache.get("targets", {})

    now_str = time.strftime("%Y-%m-%d %H:%M:%S")

    added = False

    

    for item in verdicts_or_targets:

        if isinstance(item, dict):

            target = item.get("target") or item.get("address")

            threat_type = item.get("threat_type", "BOTNET_SWEEP")

            rationale = item.get("rationale", "AI Blocked")

        else:

            target = str(item)

            threat_type = "MANUAL_BLOCK"

            rationale = "Operator block"

            

        if target and target not in targets:

            targets[target] = {

                "blocked_at": now_str,

                "threat_type": threat_type,

                "rationale": rationale,

                "source": updated_by

            }

            added = True

    if added or "targets" not in cache:

        cache["targets"] = targets

        cache["last_updated"] = now_str

        try:

            os.makedirs(os.path.dirname(LOCAL_BLOCK_CACHE_FILE), exist_ok=True)

            with open(LOCAL_BLOCK_CACHE_FILE, "w", encoding="utf-8") as f:

                json.dump(cache, f, indent=2)

            logger.info(f"Local blocklist cache updated. Total active cached blocks: {len(targets)}")

        except Exception as e:

            logger.error(f"Failed to write local block cache: {e}")

def remove_target_from_local_cache(target: str):

    """Removes a target from local cache upon unblock."""

    cache = get_local_blocked_cache()

    targets = cache.get("targets", {})

    if target in targets:

        del targets[target]

        cache["targets"] = targets

        cache["last_updated"] = time.strftime("%Y-%m-%d %H:%M:%S")

        try:

            with open(LOCAL_BLOCK_CACHE_FILE, "w", encoding="utf-8") as f:

                json.dump(cache, f, indent=2)

            logger.info(f"Removed {target} from local block cache.")

        except Exception as e:

            logger.error(f"Failed to update local block cache: {e}")

def seed_cache_from_router_if_empty():

    """Initializes local cache from router once on startup if cache is empty."""

    cache = get_local_blocked_cache()

    if not cache.get("targets"):

        try:

            from router_registry import router_registry

            adapters = router_registry.get_adapters(enabled_only=True)

            all_entries = []

            for a in adapters:

                all_entries.extend(a.get_address_list())

            if not all_entries:

                import mikrotik_sync

                all_entries = mikrotik_sync.get_mikrotik_address_list()

            if all_entries:

                targets = [e["address"] for e in all_entries if "address" in e]

                add_targets_to_local_cache(targets, updated_by="router_sync_seed")

                logger.info(f"Seeded local block cache with {len(targets)} existing router entries.")

        except Exception as e:

            logger.warning(f"Could not seed local block cache: {e}")


# Major Cloud / CDN / Shared Hosting providers that must NEVER be blocked as /24 subnets
MAJOR_CLOUD_KEYWORDS = [
    "amazon", "aws", "tencent", "baidu", "huawei", "alibaba", "aliyun", "asepl", "zenlayer",
    "akamai", "cloudflare", "google", "microsoft", "azure", "chinanet", "chinatelecom",
    "chinamobile", "unicom", "digitalocean", "oracle", "linode", "ovh", "fastly", "hetzner",
    "tuya", "hikvision", "ezviz", "dahua", "imou", "uniview", "v380", "xiongmai",
    "airtel", "bharti", "reliance", "jio", "tata", "bsnl", "vodafone",
    "classic", "vianet", "worldlink", "subisu", "nepal telecom", "nptelecom", "dishhome", "websurfer", "uphost", "hostinger", "vultr", "zetservers", "netinternet", "contabo"
]

def is_major_cloud_provider(org_name: str, asn: str = "") -> bool:
    """Returns True if the network belongs to a hyperscale or shared tenancy cloud/CDN provider."""
    if not org_name:
        return False
    text = f"{org_name} {asn}".lower()
    return any(kw in text for kw in MAJOR_CLOUD_KEYWORDS)

# 1. ClickHouse Candidate Extraction (High-Speed Pre-Aggregation)

# ==============================================================================

def extract_candidate_threats(hours: float = 0.5, router_ip: Optional[str] = None, limit: int = 40, bypass_block_cache: bool = False) -> List[Dict[str, Any]]:

    """Extracts top destination subnet & IP candidate clusters with rich traffic vectors."""

    try:

        import clickhouse_connect

        client = clickhouse_connect.get_client(

            host=CLICKHOUSE_HOST, port=CLICKHOUSE_PORT,

            database=CLICKHOUSE_DB, username=CLICKHOUSE_USER, password=CLICKHOUSE_PASSWORD

        )

    except Exception as e:

        logger.error(f"ClickHouse connection failed: {e}")

        return []

    interval_minutes = int(hours * 60) if hours < 1 else int(hours * 60)

    global PROTECTED_NETWORKS
    PROTECTED_NETWORKS = _build_protected_networks()

    managed_ips = []

    try:

        from router_registry import router_registry

        managed_ips = [a.ip for a in router_registry.get_adapters(enabled_only=True) if getattr(a, "ip", None)]

    except Exception as e:

        logger.warning(f"Could not load managed routers: {e}")

    if router_ip and router_ip != "all":

        router_clause = f"AND router_ip = '{router_ip}'"

        router_label = f"Router {router_ip}"

    elif managed_ips:

        quoted_ips = ", ".join(f"'{ip}'" for ip in managed_ips)

        router_clause = f"AND router_ip IN ({quoted_ips})"

        router_label = f"Managed Routers ({', '.join(managed_ips)})"

    else:

        router_clause = ""

        router_label = "All Fleet Routers"

    logger.info(f"Aggregating destination traffic clusters from {router_label} (Window: {interval_minutes} minutes)...")

    

    # Dynamic RFC 1918 / RFC 6598 + Configured Protected Subnets exclusions for ClickHouse

    sql_exclusions = [

        "AND NOT (dst_ip >= IPv4StringToNum('100.64.0.0') AND dst_ip <= IPv4StringToNum('100.127.255.255'))",

        "AND NOT (dst_ip >= IPv4StringToNum('10.0.0.0') AND dst_ip <= IPv4StringToNum('10.255.255.255'))",

        "AND NOT (dst_ip >= IPv4StringToNum('172.16.0.0') AND dst_ip <= IPv4StringToNum('172.31.255.255'))",

        "AND NOT (dst_ip >= IPv4StringToNum('192.168.0.0') AND dst_ip <= IPv4StringToNum('192.168.255.255'))",

    ]

    for pool in getattr(config, "ISP_PUBLIC_POOLS", []):

        try:

            if pool and not pool.startswith("203.0.113."):

                net = ipaddress.ip_network(pool.strip())

                sql_exclusions.append(f"AND NOT (dst_ip >= IPv4StringToNum('{net.network_address}') AND dst_ip <= IPv4StringToNum('{net.broadcast_address}'))")

        except Exception:

            pass

    mgmt_pools = os.getenv("INTERNAL_MANAGEMENT_NETWORKS", "")

    for pool in [x.strip() for x in mgmt_pools.split(",") if x.strip()]:

        try:

            net = ipaddress.ip_network(pool)

            sql_exclusions.append(f"AND NOT (dst_ip >= IPv4StringToNum('{net.network_address}') AND dst_ip <= IPv4StringToNum('{net.broadcast_address}'))")

        except Exception:

            pass

        # Dynamic Threat Shield Whitelist SQL Exclusions:
    # Note: Dynamic whitelist (1,300+ entries) is evaluated in Python via is_whitelisted()
    # to keep the SQL query lightweight and prevent ClickHouse max_query_size / AST buffer overflow.

    exclusions_clause = "\n          ".join(sql_exclusions)

    # High-Speed 2-Step Subquery (0.2s for 15-30m window)
    # Extract ONLY candidate clusters that exhibit suspicious threat/anomaly patterns:
    # 1. Port Sweep: Scanning >= 500 ports across <= 5 internal subscribers
    # 2. Multi-Host Botnet Horizontal Sweep: Probing >= 20 distinct host IPs across <= 3 subscribers
    # 3. High-Intensity Flood: >= 5,000 flows/sub concentrated across <= 2 internal subscribers
    # Default enforcement targets single IP (/32). Subnet promotion to /24 requires distinct_hosts >= 20 on non-cloud networks.
    sql_subnets = f"""
    WITH suspicious_subnets AS (
        SELECT 
            bitAnd(toUInt32(dst_ip), 4294967040) as subnet_int,
            count() as flows,
            uniq(dst_ip) as hosts,
            uniq(dst_port) as ports,
            uniq(src_ip) as subs,
            round(count() / uniq(src_ip), 1) as flows_per_sub
        FROM {CLICKHOUSE_DB}.translations
        WHERE toDate(timestamp) >= today() - 1 AND timestamp >= now() - INTERVAL {interval_minutes} MINUTE
          {router_clause}
          {exclusions_clause}
        GROUP BY subnet_int
        HAVING 
            (ports >= 500 AND subs <= 5)
            OR (hosts >= 20 AND subs <= 3)
            OR (flows_per_sub >= 5000 AND subs <= 2)
        ORDER BY ports DESC, flows DESC
        LIMIT {limit}
    )
    SELECT 
        concat(toString(IPv4NumToString(bitAnd(toUInt32(dst_ip), 4294967040))), '/24') as subnet_cidr,
        count() as total_flows,
        uniq(dst_ip) as distinct_host_ips,
        uniq(dst_port) as distinct_ports,
        uniq(src_ip) as subscriber_count,
        round(count() / uniq(src_ip), 1) as avg_flows_per_sub,
        topK(25)(dst_port) as sample_ports,
        topK(2)(protocol) as protocols,
        min(timestamp) as first_seen,
        max(timestamp) as last_seen,
        topK(1)(router_ip)[1] as origin_router,
        IPv4NumToString(topK(1)(dst_ip)[1]) as primary_dst_ip,
        topK(5)(IPv4NumToString(dst_ip)) as sample_dst_ips
    FROM {CLICKHOUSE_DB}.translations
    WHERE toDate(timestamp) >= today() - 1 AND timestamp >= now() - INTERVAL {interval_minutes} MINUTE
      {router_clause}
      AND bitAnd(toUInt32(dst_ip), 4294967040) IN (SELECT subnet_int FROM suspicious_subnets)
    GROUP BY subnet_cidr
    ORDER BY distinct_ports DESC, total_flows DESC
    SETTINGS max_threads = 8, max_execution_time = 60;
    """

    rows = client.query(sql_subnets, settings={"max_query_size": 10485760}).result_rows
    client.close()
    candidates = []
    blocked_cache = get_local_blocked_cache()
    skipped_already_blocked = 0

    for r in rows:
        subnet_cidr = str(r[0])
        total_flows = int(r[1])
        distinct_host_ips = int(r[2])
        distinct_ports = int(r[3])
        distinct_subscribers = int(r[4])
        avg_flows_per_sub = float(r[5])
        sample_ports = list(r[6])
        protocols = list(r[7])
        first_seen = r[8]
        last_seen = r[9]
        origin_ip = str(r[10]) if len(r) > 10 and r[10] else (router_ip or MIKROTIK_IP)
        primary_dst_ip = str(r[11]) if len(r) > 11 and r[11] else subnet_cidr.split("/")[0]
        sample_dst_ips = list(r[12]) if len(r) > 12 and r[12] else [primary_dst_ip]

        # Single-IP enforcement default: /32
        target_32 = f"{primary_dst_ip}/32"

        if is_whitelisted(subnet_cidr) or is_whitelisted(primary_dst_ip) or is_whitelisted(target_32):
            continue

        # ZERO-SSH DEDUPLICATION: Skip if already blocked in local cache (unless rescan requested)
        if not bypass_block_cache and (is_target_locally_blocked(target_32, blocked_cache) or is_target_locally_blocked(subnet_cidr, blocked_cache)):
            skipped_already_blocked += 1
            continue

        # P2P CCTV / WebRTC / Gaming Outgoing UDP NAT Hole Punching Pre-Filter:
        # If <= 3 internal subscribers send UDP flows to a single host or tiny cluster,
        # this is normal subscriber outbound traffic, not an attack on the ISP border.
        if distinct_subscribers <= 3 and distinct_host_ips <= 2 and ('UDP' in protocols or protocols == ['UDP']):
            continue

        candidates.append({
            "target": target_32,
            "target_type": "SINGLE_IP_32",
            "primary_dst_ip": primary_dst_ip,
            "subnet_cidr": subnet_cidr,
            "sample_dst_ips": sample_dst_ips,
            "origin_router_ip": origin_ip,
            "total_flows": total_flows,
            "distinct_host_ips": distinct_host_ips,
            "host_saturation_pct": round((distinct_host_ips / 256.0) * 100, 1),
            "distinct_ports": distinct_ports,
            "distinct_subscribers": distinct_subscribers,
            "avg_flows_per_sub": avg_flows_per_sub,
            "sample_ports": sample_ports,
            "protocols": protocols,
            "duration": f"{first_seen} to {last_seen}"
        })

    if skipped_already_blocked > 0:

        logger.info(f"[ZERO-SSH DEDUP] Skipped {skipped_already_blocked} candidate clusters that are ALREADY in local blocklist cache.")

    logger.info(f"Extracted {len(candidates)} brand-new candidate threat clusters for AI analysis.")

    return candidates

# ==============================================================================

# 2. ASN & Organization Enrichment

# ==============================================================================

ASN_CACHE_FILE = os.getenv("ASN_CACHE_FILE", "/opt/nat-ai-agent/data/asn_cache.json")
_asn_cache = {}

def load_asn_cache():
    global _asn_cache
    if os.path.exists(ASN_CACHE_FILE):
        try:
            with open(ASN_CACHE_FILE, "r", encoding="utf-8") as f:
                _asn_cache = json.load(f)
        except Exception:
            _asn_cache = {}

def save_asn_cache():
    try:
        os.makedirs(os.path.dirname(ASN_CACHE_FILE), exist_ok=True)
        with open(ASN_CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump(_asn_cache, f, indent=2)
    except Exception:
        pass

load_asn_cache()

def resolve_asn_cymru(ip: str) -> Dict[str, str]:
    """Resolves IP to true ASN, BGP prefix, and organization name via Team Cymru DNS TXT lookups (<10ms)."""
    sample_ip = ip.split("/")[0]
    if sample_ip in _asn_cache and isinstance(_asn_cache[sample_ip], dict):
        return _asn_cache[sample_ip]
    
    rev = ".".join(reversed(sample_ip.split("."))) + ".origin.asn.cymru.com"
    asn = "Unknown"
    bgp_prefix = ""
    org_name = "External ISP"
    
    try:
        import subprocess
        out = subprocess.check_output(["dig", "+short", "TXT", rev], timeout=2).decode().strip()
        if out and '"' in out:
            parts = out.replace('"', '').split('|')
            asn = f"AS{parts[0].strip()}"
            bgp_prefix = parts[1].strip() if len(parts) > 1 else ""
            
            asn_num = parts[0].strip()
            if asn_num in _asn_cache and isinstance(_asn_cache[asn_num], str):
                org_name = _asn_cache[asn_num]
            else:
                out_name = subprocess.check_output(["dig", "+short", "TXT", f"AS{asn_num}.asn.cymru.com"], timeout=2).decode().strip()
                if out_name and '"' in out_name:
                    name_parts = out_name.replace('"', '').split('|')
                    org_name = name_parts[-1].strip() if len(name_parts) > 4 else "External ISP"
                    _asn_cache[asn_num] = org_name
    except Exception as e:
        logger.debug(f"Cymru lookup failed for {sample_ip}: {e}")

    result = {"asn": asn, "bgp_prefix": bgp_prefix, "org_name": org_name}
    _asn_cache[sample_ip] = result
    save_asn_cache()
    return result

KNOWN_IOT_PORTS = {
    80: "HTTP (Web API / Control)",
    443: "HTTPS (TLS Video / Web API)",
    554: "RTSP (Real Time Streaming)",
    8554: "RTSP-Alt (IP Camera Stream)",
    1935: "RTMP (Video Stream)",
    3478: "STUN/TURN (WebRTC / NAT Traversal)",
    5004: "RTP (Media Transport)",
    5005: "RTCP (Media Control)",
    8000: "Hikvision / DVR Port",
    8080: "HTTP-Alt (Camera Stream)",
    8883: "MQTT (Secure IoT Telemetry)",
    1883: "MQTT (IoT Telemetry)",
    10007: "UniEase P2P Video Relay",
    15301: "UniEase Cloud Media",
    21001: "Zenlayer Video Edge Relay",
    37777: "Dahua Surveillance API",
    6035: "Zenlayer Video Stream",
    500: "IPsec IKE (VPN Media Tunnel)"
}

def annotate_traffic_ports(ports: List[int]) -> List[str]:
    hints = []
    for p in ports:
        if p in KNOWN_IOT_PORTS:
            hints.append(f"{p}:{KNOWN_IOT_PORTS[p]}")
    return hints

def enrich_candidates_with_intel(candidates: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Enriches candidate targets with ISP / ASN / Organization metadata and IoT port signatures."""
    try:
        import clickhouse_connect
        client = clickhouse_connect.get_client(
            host=CLICKHOUSE_HOST, port=CLICKHOUSE_PORT,
            database=CLICKHOUSE_DB, username=CLICKHOUSE_USER, password=CLICKHOUSE_PASSWORD
        )
    except Exception as e:
        client = None
        logger.warning(f"ClickHouse intel query client failed: {e}")

    for c in candidates:
        sample_ip = c.get("primary_dst_ip") or c["target"].split("/")[0]
        found_in_db = False
        if client:
            try:
                q = f"SELECT asn_number, org_name, category FROM {CLICKHOUSE_DB}.destination_intel WHERE ip = IPv4StringToNum('{sample_ip}') LIMIT 1"
                res = client.query(q).result_rows
                if res and res[0][0] and str(res[0][1]).strip() and str(res[0][1]) != "External ISP":
                    c["asn"] = f"AS{res[0][0]}"
                    c["org_name"] = str(res[0][1])
                    c["intel_category"] = str(res[0][2])
                    found_in_db = True
            except Exception:
                pass
        
        # Real-time Team Cymru DNS resolution fallback for missing or unknown entries
        if not found_in_db or c.get("asn") == "Unknown" or c.get("org_name") in ["External ISP", "Unknown"]:
            cymru = resolve_asn_cymru(sample_ip)
            c["asn"] = cymru.get("asn", "Unknown")
            c["org_name"] = cymru.get("org_name", "External ISP")
            c["bgp_prefix"] = cymru.get("bgp_prefix", "")
            c["intel_category"] = "Cloud / Infrastructure" if is_major_cloud_provider(c["org_name"], c["asn"]) else "General Internet"

        # Port & protocol semantic annotations for Gemini
        c["port_hints"] = annotate_traffic_ports(c.get("sample_ports", []))

        # Check cloud provider status
        is_cloud = is_major_cloud_provider(c.get("org_name", ""), c.get("asn", ""))
        c["is_cloud_provider"] = is_cloud

        # AUTO-AGGREGATE ONLY ON MULTI-HOST ATTACKS:
        # Only promote to /24 when distinct_host_ips >= 20 within that subnet AND NEVER for major cloud providers!
        if c.get("distinct_host_ips", 1) >= 20 and not is_cloud:
            c["target"] = c["subnet_cidr"]
            c["target_type"] = "SUBNET_24"
            c["aggregation_status"] = f"Promoted to /24 ({c['distinct_host_ips']} hosts in subnet)"
            logger.info(f"[PROMOTION] Subnet {c['subnet_cidr']} promoted to /24 ({c['distinct_host_ips']} hosts, ASN: {c.get('asn')}, Org: {c.get('org_name')})")
        else:
            c["target"] = f"{c['primary_dst_ip']}/32"
            c["target_type"] = "SINGLE_IP_32"
            if is_cloud and c.get("distinct_host_ips", 1) >= 20:
                c["aggregation_status"] = f"Protected Cloud Provider ({c.get('org_name')}) - Kept at /32 to safeguard neighbor tenants"
                logger.info(f"[CLOUD GUARD] Kept at /32 despite {c['distinct_host_ips']} hosts because provider '{c.get('org_name')}' is shared cloud/CDN.")
            else:
                c["aggregation_status"] = f"Single IP /32 enforcement ({c.get('distinct_host_ips', 1)} host(s))"

    if client:
        try:
            client.close()
        except Exception:
            pass

    return candidates

# ==============================================================================
# 3. Gemini AI Decision Reasoner (Ordered Key Vault Failover)
# ==============================================================================
AI_SYSTEM_INSTRUCTION = """
You are an expert Autonomous ISP Network Security Engineer, Threat Intelligence Analyst, and CGNAT Firewall Architect.
Analyze candidate destination traffic clusters on an ISP border router and return strict JSON threat evaluations with deep forensic service attribution.

FORENSIC EVALUATION & DECISION RULES:
CRITICAL DISTINCTION: REAL CAMERAS VS MALICIOUS SCANNERS & BOTNETS:

1. REAL SMART CAMERAS & RESIDENTIAL CLOUD IOT (DO NOT BLOCK):
   - REAL CAMERAS CONNECT TO 1 OR 2 SPECIFIC HOSTS (distinct_host_ips <= 3). They NEVER probe 256 hosts!
   - REAL CAMERAS USE LOW PORT DIVERSITY (distinct_ports <= 10), strictly matching well-known IoT/video ports:
     80, 443 (Web/TLS video), 554/8554 (RTSP), 3478 (STUN/WebRTC P2P NAT traversal), 8883/1883 (MQTT), 10007/15301 (UniEase), 21001/6035 (Zenlayer), 37777 (Dahua), 8000 (Hikvision).
   - Hyperscaler cloud hosting: AWS, Tencent, Baidu, Huawei, Zenlayer, Alibaba.
   - VERDICT: "SUGGEST_WHITELIST" or "ALLOW". DO NOT BLOCK.
   - Set service_attribution to the identified camera service (e.g., "UniEase / Tencent Cloud IoT", "AWS Camera Streaming", "Zenlayer Video Edge").
   - Set traffic_nature to "Smart Camera P2P Video Relay" or "Cloud Video Streaming".

2. MALICIOUS BOTNET PROPAGATION & PORT SWEEPS (MUST BLOCK):
   - RESIDENTIAL P2P CAMERAS, STUN & UDP NAT HOLE-PUNCHING (CRITICAL - DO NOT BLOCK):
     * In CGNAT networks, when 1 to 5 subscribers connect to an external destination over UDP across many high/ephemeral ports (even 500, 1,000, or 10,000+ random ports), this is OUTGOING P2P NAT HOLE-PUNCHING used by smart cameras (Tuya, EZVIZ, Hik-Connect, Dahua/DMSS, Imou, Xiongmai, V380, Tapo), WebRTC, and STUN rendezvous relays.
     * Because CGNAT prevents incoming unsolicited packets, this outbound UDP traffic is subscriber-initiated to view remote cameras or sync video feeds.
     * If distinct_subscribers <= 5 and protocols contains UDP: NEVER BLOCK! VERDICT MUST BE "ALLOW" or "SUGGEST_WHITELIST" with traffic_nature "Smart Camera P2P Video Relay" or "P2P NAT Traversal".
     * PORT 19000 TCP/UDP: Proprietary Hikvision / EZVIZ Cloud Video Streaming Protocol (ezvizlife.com / hik-connect.com). Carries live camera video streaming and MUST NEVER be classified as a port scanner or blocked! Always return "ALLOW" or "SUGGEST_WHITELIST"!

   - MALICIOUS BOTNET PROPAGATION & INCOMING UDP FLOODS (MUST BLOCK):
     * HORIZONTAL BOTNET PROPAGATION: Probing across >= 20 distinct host IPs (up to all 256 hosts in a /24) across random high ports from multiple subscribers is a classic Mirai-style horizontal botnet sweep. Real cameras NEVER connect to 256 host IPs in a subnet!
     * VOLUMETRIC UDP/TCP FLOODS: Single destination flooded with > 50,000 flows on a specific service port from multiple subscribers.
     * VERDICT: "BLOCK".
     * Set service_attribution to "Malicious Mirai Botnet Sweep" or "Coordinated Port Scanner" or "Volumetric UDP Flood".
     * Set traffic_nature to "Coordinated Port Sweep" or "Mirai Horizontal Sweep" or "UDP Amplification Flood".

3. MAJOR CDNS & INTERNET INFRASTRUCTURE (DO NOT BLOCK):
   - Akamai, Cloudflare, Google, Apple, Microsoft, ByteDance, Fastly, Meta, Steam.
   - VERDICT: "ALLOW" or "SUGGEST_WHITELIST".
   - Set service_attribution to the CDN name (e.g., "Akamai CDN & Edge", "Google Cloud Edge", "Cloudflare CDN").
   - Set traffic_nature to "CDN Content Delivery".

ENFORCEMENT GRANULARITY & ZERO-COLLATERAL-DAMAGE RULES:
- Candidate targets default to single IP /32 (e.g. "103.232.64.59/32") to guarantee ZERO collateral damage to neighboring customer camera streams or legitimate services.
- Multi-host botnet horizontal sweeps are promoted to /24 (e.g. "195.12.191.0/24") ONLY when distinct_host_ips >= 20 within that subnet AND the provider is not a major cloud/CDN network.
- Major cloud providers (AWS, Tencent, Baidu, Huawei, Zenlayer, Alibaba, Akamai, Cloudflare, Google, Microsoft, Azure, DigitalOcean) must NEVER be blocked as /24 subnets.
- Always preserve the exact candidate target CIDR in your output JSON verdicts.

Return ONLY valid JSON matching this schema:
{
  "verdicts": [
    {
      "target": "<Target CIDR exactly as given in candidate, e.g. 103.232.64.59/32 or 195.12.191.0/24>",
      "service_attribution": "<e.g. UniEase / Tencent Cloud IoT | AWS Camera Streaming | Mirai Botnet>",
      "asn_network_owner": "<e.g. AS45090 Tencent Computer Systems | AS16509 Amazon.com, Inc.>",
      "traffic_nature": "<e.g. Smart Camera P2P Video Relay | Port Sweep Attack | CDN Content Delivery>",
      "action": "ALLOW" | "BLOCK" | "SUGGEST_WHITELIST" | "MONITOR",
      "confidence": <float between 0.0 and 1.0>,
      "rationale": "<1-2 sentence detailed technical explanation>",
      "mikrotik_comment": "<Max 80 chars comment for firewall address-list>"
    }
  ]
}
"""

def evaluate_threats_with_ai(candidates: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], str]:

    """Sends candidate threat features to Google Gemini AI API in strict Key Vault priority order."""

    if not candidates:

        return [], "No candidates"

    # Whitelist Safety Filter: Ensure NO whitelisted targets are sent to Gemini

    unwhitelisted = [c for c in candidates if not is_whitelisted(c.get("target", ""))]

    if len(unwhitelisted) < len(candidates):

        logger.info(f"[WHITELIST FILTER] Filtered {len(candidates) - len(unwhitelisted)} whitelisted candidates before Gemini AI evaluation.")

    candidates = unwhitelisted

    if not candidates:

        return [], "All candidates whitelisted"

    keys_in_order = key_vault.get_raw_keys_in_order() if key_vault else []

    if not keys_in_order:

        # Fallback default key if vault unavailable

        env_key = os.getenv("GEMINI_API_KEY", "")

        keys_in_order = [("Environment Key", env_key)] if env_key else []

    prompt_payload = {

        "system_instruction": {

            "parts": [{"text": AI_SYSTEM_INSTRUCTION}]

        },

        "contents": [

            {

                "parts": [

                    {

                        "text": f"Evaluate the following network traffic clusters and return JSON verdicts:\n{json.dumps(candidates, indent=2)}"

                    }

                ]

            }

        ],

        "generationConfig": {

            "response_mime_type": "application/json",

            "temperature": 0.1

        }

    }

    for key_idx, (key_name, api_key) in enumerate(keys_in_order, 1):

        masked_key = f"{api_key[:12]}...{api_key[-6:]}" if len(api_key) > 18 else "***"

        logger.info(f"Trying Priority #{key_idx} Key: '{key_name}' ({masked_key}) for {len(candidates)} candidates...")

        for model_name in GEMINI_MODELS:

            api_url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"

            try:

                req = urllib.request.Request(

                    api_url,

                    data=json.dumps(prompt_payload).encode("utf-8"),

                    headers={"Content-Type": "application/json"}

                )

                with urllib.request.urlopen(req, timeout=25) as resp:

                    resp_data = json.loads(resp.read().decode("utf-8"))

                    text_content = resp_data["candidates"][0]["content"]["parts"][0]["text"]
                    verdict_obj = json.loads(text_content)
                    used_account_info = f"{key_name} ({model_name})"
                    logger.info(f"✅ Success with Priority #{key_idx} '{key_name}' using model '{model_name}'.")
                    raw_verdicts = verdict_obj.get("verdicts", [])
                    
                    # Merge candidate metrics into verdicts
                    cand_map = {}
                    for c in candidates:
                        cand_map[c["target"]] = c
                        if "primary_dst_ip" in c:
                            cand_map[c["primary_dst_ip"]] = c
                            cand_map[f"{c['primary_dst_ip']}/32"] = c
                        if "subnet_cidr" in c:
                            cand_map[c["subnet_cidr"]] = c

                    enriched_verdicts = []
                    for v in raw_verdicts:
                        c_info = cand_map.get(v.get("target"), {})
                        if not c_info:
                            tgt_clean = str(v.get("target", "")).split("/")[0]
                            c_info = cand_map.get(tgt_clean, {})
                        
                        if c_info:
                            v["target"] = c_info.get("target", v.get("target"))
                            v["target_type"] = c_info.get("target_type", "SINGLE_IP_32")
                            v["distinct_host_ips"] = c_info.get("distinct_host_ips", 1)
                            v["aggregation_status"] = c_info.get("aggregation_status", "")
                        else:
                            v["target_type"] = "SINGLE_IP_32" if str(v.get("target")).endswith("/32") else "SUBNET_24"
                            v["distinct_host_ips"] = 1
                            v["aggregation_status"] = ""

                        v["total_flows"] = c_info.get("total_flows", 0)
                        v["distinct_subscribers"] = c_info.get("distinct_subscribers", 0)
                        v["distinct_ports"] = c_info.get("distinct_ports", 0)
                        v["sample_ports"] = c_info.get("sample_ports", [])
                        v["protocols"] = c_info.get("protocols", [])
                        v["origin_router_ip"] = c_info.get("origin_router_ip", MIKROTIK_IP)
                        if not v.get("asn_network_owner"):
                            v["asn_network_owner"] = f"{c_info.get('asn', '')} {c_info.get('org_name', '')}".strip()
                        enriched_verdicts.append(v)

                    # Persistent Auto-Whitelist Hook for AI-Protected Streams & Whitelist Suggestions
                    try:
                        from threat_shield_engine import add_to_whitelist, is_whitelisted as engine_is_whitelisted
                        for v in enriched_verdicts:
                            action = v.get("action", "")
                            conf = v.get("confidence", 0)
                            if action in ("SUGGEST_WHITELIST", "ALLOW") and conf >= 0.85:
                                tgt = v.get("target")
                                if not tgt or engine_is_whitelisted(tgt):
                                    continue

                                nature = (v.get("traffic_nature") or "").lower()
                                attrib = (v.get("service_attribution") or "").lower()
                                owner = v.get("asn_network_owner", "")
                                
                                is_camera_iot = any(k in nature for k in ["camera", "video", "cctv", "iot", "p2p", "stream"]) or                                                 any(k in attrib for k in ["camera", "cctv", "uniease", "v380", "tapo", "dahua", "hikvision", "tuya", "iot"])
                                is_cloud_cdn = any(k in attrib for k in ["akamai", "cloudflare", "google", "aws", "amazon", "fastly", "bytedance", "cdn", "linode", "tencent", "baidu", "huawei", "zenlayer"]) or                                                any(k in nature for k in ["cdn", "cloud"])

                                if action == "SUGGEST_WHITELIST" or is_camera_iot or is_cloud_cdn:
                                    cat = "Camera & IoT" if is_camera_iot else ("Cloud & CDN" if is_cloud_cdn else "General")
                                    desc = f"{v.get('service_attribution', 'Protected Service')}".strip()
                                    add_to_whitelist(
                                        target=tgt,
                                        description=desc,
                                        category=cat,
                                        added_by="Gemini AI Auto-Protect",
                                        asn=v.get("asn", ""),
                                        as_name=owner
                                    )
                                    logger.info(f"[AUTO-WHITELIST] Auto-whitelisted {tgt} ({desc}) [{cat}] ({owner})")
                    except Exception as e:
                        logger.warning(f"Auto-whitelist hook error: {e}")

                    return enriched_verdicts, used_account_info

            except urllib.error.HTTPError as e:

                err_body = e.read().decode("utf-8", errors="ignore")

                logger.warning(f"Key #{key_idx} ('{key_name}') model {model_name} HTTP {e.code}: {err_body[:90]}")

                if e.code == 429:

                    logger.warning(f"Key #{key_idx} ('{key_name}') quota exceeded. Failing over to next key...")

                    break

            except Exception as e:

                logger.warning(f"Key #{key_idx} ('{key_name}') model {model_name} error: {e}")

    # Check if offline fallback heuristic rule engine is permitted

    offline_fallback = getattr(config, "AI_OFFLINE_FALLBACK_ENABLED", False)

    if not offline_fallback:

        logger.warning("All Gemini AI keys in vault are exhausted or unconfigured, and offline heuristic engine is DISABLED. Skipping classification.")

        return [], "None (Offline Rules Disabled - Requires Cloud AI)"

    logger.warning("All Gemini API keys in vault exhausted. Falling back to embedded AI deterministic rule engine.")

    # Embedded AI Semantic Reasoning Engine (Fallback / Offline Mode)

    verdicts = []

    for c in candidates:

        target = c["target"]

        flows = c["total_flows"]

        host_ips = c["distinct_host_ips"]

        ports = c["distinct_ports"]

        subs = c["distinct_subscribers"]

        avg_flows = c["avg_flows_per_sub"]

        org = c.get("org_name", "External ISP")

        

        is_known_cdn = any(cdn in org.lower() for cdn in ["akamai", "cloudflare", "google", "apple", "bytedance", "meta", "fastly", "amazon", "garena"])

        is_full_host_saturation = host_ips >= 200

        is_full_port_sweep = ports >= 10000

        is_extreme_sub_intensity = avg_flows >= 10000

        

        if is_known_cdn and not is_full_port_sweep:

            verdicts.append({

                "target": target,

                "action": "ALLOW",

                "confidence": 0.98,

                "threat_type": "LEGITIMATE_CDN_SERVICE",

                "rationale": f"High subscriber volume ({subs:,} users) accessing verified CDN provider ({org}) with low avg flows ({avg_flows} flows/sub).",

                "mikrotik_comment": ""

            })

        elif is_full_host_saturation and is_full_port_sweep:

            verdicts.append({

                "target": target,

                "action": "BLOCK",

                "confidence": 0.99,

                "threat_type": "COORDINATED_BOTNET_SWEEP",

                "rationale": f"Systematic sweep of all {host_ips}/256 host IPs across {ports:,} ports ({flows:,} flows) with {avg_flows:,.0f} flows/sub intensity on {org}.",

                "mikrotik_comment": f"AI-Block: Botnet Sweep ({host_ips} IPs | {ports//1000}k Ports | {org[:20]})"

            })

        elif is_full_port_sweep or is_extreme_sub_intensity:

            verdicts.append({

                "target": target,

                "action": "BLOCK",

                "confidence": 0.95,

                "threat_type": "UDP_REFLECTION_FLOOD" if "UDP" in c.get("protocols", []) else "PORT_SCAN",

                "rationale": f"Anomalous traffic flood of {flows:,} flows probing {ports:,} ports across {subs} internal subscribers.",

                "mikrotik_comment": f"AI-Block: Traffic Flood ({flows//1000}k flows | {ports:,} ports | {org[:20]})"

            })

        else:

            verdicts.append({

                "target": target,

                "action": "MONITOR",

                "confidence": 0.70,

                "threat_type": "UNKNOWN",

                "rationale": f"Moderate activity ({flows:,} flows, {host_ips} IPs). Recommended for observation.",

                "mikrotik_comment": ""

            })

    return verdicts, "Offline Embedded Engine"

# ==============================================================================

# 4. MikroTik Router Synchronization & Pruning

# ==============================================================================

def apply_verdicts_to_mikrotik(verdicts: List[Dict[str, Any]], dry_run: bool = True, force: bool = False) -> Dict[str, Any]:
    """Applies AI-approved block verdicts based on the configured enforcement_scope (fleet_wide, originating_router, hybrid)."""
    blocks_to_apply = []
    camera_ports = {19000, 19001, 8000, 37777, 37778, 34567, 8554, 554, 8883, 10007, 15301, 21001, 6035, 3478, 4000, 4001, 8888, 8800, 2020, 32100, 32108}
    telecom_keywords = ["airtel", "reliance", "jio", "bharti", "tata", "bsnl", "vodafone", "hetzner", "ovh", "asepl", "alibaba", "classic", "vianet", "worldlink", "subisu", "telecom", "nptelecom", "dishhome", "nepal"]

    for v in verdicts:
        if v.get("action") != "BLOCK":
            continue
        tgt = v.get("target", "")
        raw_ip = tgt.split("/")[0]

        # 1. Whitelist Check
        if is_whitelisted(tgt):
            logger.info(f"[WHITELIST GUARD] Target '{tgt}' is whitelisted. Skipping block.")
            continue

        # 2. Extract org and ASN from all possible fields
        org = v.get("asn_network_owner", "") or v.get("org_name", "") or v.get("as_name", "")
        asn = str(v.get("asn", ""))
        if not org or org == "Unknown":
            try:
                c_info = resolve_asn_cymru(raw_ip)
                org = c_info.get("org_name", "")
                asn = str(c_info.get("asn", ""))
            except Exception:
                pass

        # 3. Camera / Video Streaming Port Guardrail
        sample_ports = v.get("sample_ports", [])
        if any(p in camera_ports for p in sample_ports):
            logger.warning(f"[CAMERA PORT GUARD] Target '{tgt}' communicates on camera/video port {sample_ports}. Downgraded BLOCK to ALLOW.")
            continue

        # 4. Major Cloud / Telecom / Camera Provider Guardrail
        if is_major_cloud_provider(org, asn):
            logger.warning(f"[CLOUD GUARDRAIL] Block prevented for major cloud/telecom provider '{tgt}' ({org} AS{asn}). Downgraded to ALLOW.")
            continue

        # 5. Single / Few-Host Residential P2P Camera / CCTV NAT Traversal Guardrail
        # When <= 5 internal subscribers send UDP flows to an external destination (distinct_host_ips <= 5),
        # this is outgoing P2P hole-punching / STUN for cameras or streaming, NOT an external attack.
        subs_cnt = v.get("distinct_subscribers", 1)
        hosts_cnt = v.get("distinct_host_ips", 1)
        is_single_32 = str(tgt).endswith("/32") or "/" not in str(tgt)
        if subs_cnt <= 5 and (hosts_cnt <= 5 or is_single_32):
            if "UDP" in v.get("protocols", []) or v.get("protocols") == ["UDP"]:
                logger.warning(f"[P2P CCTV GUARD] Outgoing UDP P2P NAT traversal to '{tgt}' ({org}, subs: {subs_cnt}, hosts: {hosts_cnt}). Downgraded to ALLOW.")
                continue

        blocks_to_apply.append(v)
    logger.info(f"AI Engine recommended {len(blocks_to_apply)} targets for blocking (Dry Run: {dry_run}, Force: {force}).")

    if not force and not is_threat_sync_enabled():

        logger.warning("Threat Shield sync is currently STOPPED (Paused). Skipping address-list / prefix-list push.")

        return {"applied": 0, "status": "paused", "message": "Threat Shield sync is paused. No router changes made."}

    if dry_run or not blocks_to_apply:

        return {"applied": len(blocks_to_apply), "dry_run": True, "blocks": blocks_to_apply}

    try:

        from router_registry import router_registry

        from threat_shield_engine import get_threat_config

        

        cfg = get_threat_config()

        enforcement_scope = cfg.get("enforcement_scope", "fleet_wide")

        logger.info(f"[ENFORCEMENT DISPATCHER] Active scope mode: '{enforcement_scope}'")

        all_enabled_adapters = router_registry.get_adapters(enabled_only=True)

        if not all_enabled_adapters:

            import mikrotik_sync

            applied_results = []

            for b in blocks_to_apply:

                target = b["target"]

                comment = b.get("mikrotik_comment", "AI-Blocked Threat")

                success, msg = mikrotik_sync.add_to_mikrotik(target, comment=comment, list_name=ADDRESS_LIST_NAME, notify_discord=False)

                applied_results.append({"target": target, "success": success, "msg": msg})

            prune_result = mikrotik_sync.prune_redundant_single_ips(address_list=ADDRESS_LIST_NAME, dry_run=False)

            add_targets_to_local_cache(blocks_to_apply, updated_by="ai_threat_classifier")

            return {"applied": len(applied_results), "dry_run": False, "results": applied_results, "pruned": prune_result}

        fleet_results = {}

        total_applied = 0

        for b in blocks_to_apply:

            target = b["target"]

            comment = b.get("mikrotik_comment", "AI-Blocked Threat")

            origin_ip = b.get("origin_router_ip") or MIKROTIK_IP

            threat_type = b.get("threat_type", "")

            host_sat = b.get("host_saturation_pct", 0)

            # Resolve target adapters based on enforcement_scope

            target_adapters = []

            if enforcement_scope == "originating_router":

                adapter = router_registry.get_adapter_by_ip(origin_ip)

                if adapter and getattr(adapter, "sync_enabled", True):

                    target_adapters = [adapter]

                else:

                    logger.warning(f"[ORIGINATING SCOPE] Origin router '{origin_ip}' is not configured in Router Management (or sync is disabled). Skipping automated block to prevent cross-router leak.")

                    target_adapters = []

            elif enforcement_scope == "hybrid":

                is_severe_sweep = (

                    "BOTNET" in threat_type.upper() or 

                    "SWEEP" in threat_type.upper() or 

                    "FLOOD" in threat_type.upper() or 

                    host_sat >= 80.0

                )

                if is_severe_sweep:

                    logger.info(f"[HYBRID SCOPE] Threat '{target}' is severe ({threat_type}, Sat: {host_sat}%). Dispatching FLEET-WIDE.")

                    target_adapters = all_enabled_adapters

                else:

                    logger.info(f"[HYBRID SCOPE] Threat '{target}' is local ({threat_type}). Dispatching ORIGINATING ROUTER ONLY ({origin_ip}).")

                    adapter = router_registry.get_adapter_by_ip(origin_ip)

                    if adapter and getattr(adapter, "sync_enabled", True):

                        target_adapters = [adapter]

                    else:

                        logger.warning(f"[HYBRID SCOPE] Origin router '{origin_ip}' is not managed. Skipping local block.")

                        target_adapters = []

            else:  # fleet_wide

                target_adapters = all_enabled_adapters

            # Apply to resolved adapters

            for adapter in target_adapters:

                ok, msg = adapter.add_entry(target, comment=comment)

                if adapter.name not in fleet_results:

                    fleet_results[adapter.name] = {"added": 0, "messages": []}

                fleet_results[adapter.name]["messages"].append(msg)

                if ok:

                    fleet_results[adapter.name]["added"] += 1

                    total_applied += 1

        # Cache new blocks immediately in local storage (Zero-SSH for future runs)

        add_targets_to_local_cache(blocks_to_apply, updated_by="ai_threat_classifier")

        return {"applied": total_applied, "dry_run": False, "scope": enforcement_scope, "fleet_results": fleet_results}

    except Exception as e:

        logger.error(f"Router fleet synchronization error: {e}")

        return {"applied": 0, "error": str(e)}

# 5. Threat Shield Real-Time State# 5. Threat Shield Real-Time State & Discord Reporting

# ==============================================================================

def save_latest_threat_stream(verdicts: List[Dict[str, Any]], account_used: str, window_minutes: int, router_scope: Optional[str] = None):

    """Saves the latest 15-minute AI threat evaluations for Threat Shield Web UI display."""

    try:

        os.makedirs(os.path.dirname(LATEST_THREATS_FILE) or ".", exist_ok=True)

        if router_scope and router_scope != "all":

            reported_router = router_scope

        else:

            try:

                from router_registry import router_registry

                managed_ips = [a.ip for a in router_registry.get_adapters(enabled_only=True) if getattr(a, "ip", None)]

                reported_router = ", ".join(managed_ips) if managed_ips else MIKROTIK_IP

            except Exception:

                reported_router = MIKROTIK_IP

        data = {

            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),

            "window_minutes": window_minutes,

            "account_used": account_used,

            "router_ip": reported_router,

            "total_evaluated": len(verdicts),

            "blocked_count": sum(1 for v in verdicts if v.get("action") == "BLOCK"),

            "allowed_count": sum(1 for v in verdicts if v.get("action") == "ALLOW"),

            "monitored_count": sum(1 for v in verdicts if v.get("action") == "MONITOR"),

            "verdicts": verdicts

        }

        with open(LATEST_THREATS_FILE, "w", encoding="utf-8") as f:

            json.dump(data, f, indent=2)

        logger.info(f"Saved latest AI threat stream to {LATEST_THREATS_FILE}")

    except Exception as e:

        logger.error(f"Failed to save latest threat stream: {e}")

def send_discord_ai_report(verdicts: List[Dict[str, Any]], account_used: str, dry_run: bool = True, router_scope: Optional[str] = None) -> bool:

    """Delivers rich AI threat intelligence report to Discord operations channel."""

    if not DISCORD_WEBHOOK_URL:

        return False

    scope_map = {

        "fleet_wide": "🌐 All Fleet Routers",

        "originating_router": "🎯 Originating Router Only",

        "hybrid": "⚡ Smart Hybrid Mode"

    }

    from threat_shield_engine import get_threat_config

    enforcement_scope = get_threat_config().get("enforcement_scope", "fleet_wide")

    scope_display = scope_map.get(enforcement_scope, "🌐 All Fleet Routers")

    # Determine accurate router scope text for Discord header

    if router_scope and router_scope != "all":

        router_desc = f"router `{router_scope}`"

    else:

        try:

            from router_registry import router_registry

            managed_ips = [a.ip for a in router_registry.get_adapters(enabled_only=True) if getattr(a, "ip", None)]

            if managed_ips:

                router_desc = f"Managed Routers (`{', '.join(managed_ips)}`)"

            else:

                router_desc = "All Fleet Routers"

        except Exception:

            router_desc = "All Fleet Routers"

        blocks = [v for v in verdicts if v.get("action") == "BLOCK"]
    allows = [v for v in verdicts if v.get("action") == "ALLOW"]
    suggested_wl = [v for v in verdicts if v.get("action") == "SUGGEST_WHITELIST"]
    monitored = [v for v in verdicts if v.get("action") == "MONITOR"]
    
    fields = []
    for w in suggested_wl[:6]:
        fields.append({
            "name": f"🔰 `{w['target']}` — {w.get('service_attribution', 'Protected Camera / Cloud Media')}",
            "value": f"**Owner:** {w.get('asn_network_owner', 'Cloud Provider')}\n**Nature:** {w.get('traffic_nature', 'P2P Media Stream')}\n**Action:** AUTO-PROTECTED / WHITELISTED (Confidence: {int(w.get('confidence', 0.95)*100)}%)\n**Rationale:** {w['rationale']}",
            "inline": False
        })

    for b in blocks[:8]:
        fields.append({
            "name": f"🛡️ `{b['target']}` — {b.get('service_attribution') or b.get('threat_type', 'Threat')}",
            "value": f"**Owner:** {b.get('asn_network_owner', 'External Host')}\n**Nature:** {b.get('traffic_nature', 'Attack Pattern')}\n**Verdict:** BLOCK (Confidence: {int(b['confidence']*100)}%)\n**Rationale:** {b['rationale']}",
            "inline": False
        })

    if not blocks and not suggested_wl and monitored:
        for m in monitored[:4]:
            fields.append({
                "name": f"👁️ `{m['target']}` — {m.get('service_attribution') or m.get('threat_type', 'Observed Traffic')}",
                "value": f"**Owner:** {m.get('asn_network_owner', 'External Host')}\n**Verdict:** MONITOR (Confidence: {int(m.get('confidence', 0.7)*100)}%)\n**Rationale:** {m['rationale']}",
                "inline": False
            })

    mode_text = "[DRY-RUN AUDIT]" if dry_run else "[ACTIVE ENFORCEMENT]"

    payload = {

        "username": "Antigravity AI Threat Classifier",

        "avatar_url": "https://cdn-icons-png.flaticon.com/512/2040/2040946.png",

        "embeds": [

            {

                "title": f"🧠 AI Threat Intelligence Report {mode_text}",

                "description": f"Analyzed real-time destination clusters on {router_desc} using LLM Contextual Reasoning.",

                "color": 15158332 if blocks else (15844367 if monitored else 3066993),

                "fields": [

                    {"name": "Enforcement Scope", "value": f"`{scope_display}`", "inline": True},

                    {"name": "Total Evaluated", "value": f"`{len(verdicts)} clusters`", "inline": True},

                    {"name": "Threats Blocked", "value": f"`{len(blocks)} targets`", "inline": True},
                    {"name": "Auto-Protected / Whitelisted", "value": f"`{len(suggested_wl)} services`", "inline": True},
                    {"name": "Legitimate Passed", "value": f"`{len(allows)} services`", "inline": True},

                    {"name": "Under Observation", "value": f"`{len(monitored)} targets`", "inline": True},

                    {"name": "AI Engine Account", "value": f"`{account_used}`", "inline": True}

                ] + fields,

                "footer": {"text": f"Evaluated by Gemini AI • Account: {account_used}"},

                "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

            }

        ]

    }

    

    try:

        req = urllib.request.Request(

            DISCORD_WEBHOOK_URL,

            data=json.dumps(payload).encode("utf-8"),

            headers={"Content-Type": "application/json", "User-Agent": "Antigravity-AI-Agent"}

        )

        with urllib.request.urlopen(req, timeout=8) as resp:

            logger.info("Discord AI report delivered successfully.")

            return True

    except Exception as e:

        logger.warning(f"Failed to post to Discord: {e}")

        return False

# ==============================================================================

# Main CLI Entry Point

# ==============================================================================

def main():

    import argparse

    parser = argparse.ArgumentParser(description="Antigravity AI Threat Classifier Engine")

    parser.add_argument("hours_pos", type=float, nargs="?", default=None, help="Positional window in hours")

    parser.add_argument("--hours", type=float, default=None, help="Analysis window in hours (default: 0.25 = 15m)")

    parser.add_argument("--limit", type=int, default=30, help="Max candidate clusters to analyze (default: 30)")

    parser.add_argument("--router", type=str, default=None, help="Filter to specific router IP or 'all' for fleet-wide (default: all)")

    parser.add_argument("--apply", action="store_true", default=False, help="Apply changes to router fleet")

    parser.add_argument("--discord", action="store_true", default=False, help="Send report to Discord")

    parser.add_argument("--force", action="store_true", default=False, help="Force AI evaluation and sync even if Threat Shield is paused")
    parser.add_argument("--rescan", action="store_true", default=False, help="Bypass local block cache and rescan all prefixes")

    args = parser.parse_args()

    analysis_hours = args.hours if args.hours is not None else (args.hours_pos if args.hours_pos is not None else 0.25)

    apply_mode = args.apply or (args.hours_pos is not None)

    discord_mode = args.discord or (args.hours_pos is not None)

    # Check if Threat Shield sync is paused

    if not args.force and not is_threat_sync_enabled():

        print("=" * 85)

        print("⏸️  THREAT SHIELD IS CURRENTLY STOPPED / PAUSED")

        print("AI threat reasoning and address-list/prefix-list sync are paused by administrator.")

        print("Automatic background reasoning cycles and router pushes are paused.")

        print("Run with '--force' to perform a one-off manual run, or click Resume in Web UI.")

        print("=" * 85)

        logger.info("Threat Shield is STOPPED (Paused). Skipping AI reasoning and router sync cycle.")

        return

    router_scope_label = args.router if args.router else "ALL FLEET ROUTERS (Aggregated)"

    print("=" * 85)

    print("🚀 ANTIGRAVITY AI THREAT CLASSIFIER (15-MIN REAL-TIME / 3-AM ENGINE)")

    print(f"Scope: {router_scope_label} | Window: {analysis_hours}h ({int(analysis_hours*60)}m) | Mode: {'ACTIVE APPLY' if apply_mode else 'DRY RUN'} | Force: {args.force}")

    print("=" * 85)

    # 1. ClickHouse Extraction

    candidates = extract_candidate_threats(hours=analysis_hours, router_ip=args.router, limit=args.limit, bypass_block_cache=args.rescan)

    if not candidates:

        print("No suspicious candidate clusters found in time window.")

        return

    # 2. Enrichment

    enriched = enrich_candidates_with_intel(candidates)

    # 3. AI Reasoning with Key Vault

    verdicts, account_used = evaluate_threats_with_ai(enriched)

    # 4. Save Stream for Threat Shield UI

    save_latest_threat_stream(verdicts, account_used=account_used, window_minutes=int(analysis_hours*60), router_scope=args.router)

    # 5. Display Results

    print("\n" + "=" * 105)

    print(f"{'#':<3} | {'TARGET':<20} | {'TYPE':<12} | {'SERVICE ATTRIBUTION':<26} | {'ASN & OWNER':<28} | {'ACTION':<10} | {'CONF':<5}")
    print("=" * 115)

    for idx, v in enumerate(verdicts, 1):
        action = v.get("action", "MONITOR")
        action_icon = "🛑" if action == "BLOCK" else ("🔰" if action == "SUGGEST_WHITELIST" else ("✅" if action == "ALLOW" else "👁️"))
        attrib = v.get("service_attribution") or v.get("threat_type", "General Internet")
        owner = v.get("asn_network_owner") or "External ISP"
        t_type = "Single /32" if str(v['target']).endswith("/32") else f"Subnet /24 ({v.get('distinct_host_ips', 20)}h)"
        print(f"{idx:<3} | {v['target']:<20} | {t_type:<12} | {attrib[:26]:<26} | {owner[:28]:<28} | {action_icon} {action:<8} | {int(v.get('confidence', 0.8)*100)}%")

    # 6. Router Fleet Enforcement

    if apply_mode:

        res = apply_verdicts_to_mikrotik(verdicts, dry_run=False, force=args.force)

        print(f"\n[OK] Enforced {res.get('applied', 0)} block rules across router fleet.")

    else:

        print("\n[INFO] Dry-run complete. Run with '--apply' to enforce blocks on router fleet.")

    # 7. Discord Alert

    if discord_mode:

        send_discord_ai_report(verdicts, account_used=account_used, dry_run=not apply_mode, router_scope=args.router)

if __name__ == '__main__':

    main()

