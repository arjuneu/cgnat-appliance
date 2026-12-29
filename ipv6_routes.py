import io
import ipaddress
import json
import os
import socket
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse

from auth import get_current_user

CLICKHOUSE_URL = os.environ.get("CLICKHOUSE_URL", "http://127.0.0.1:8123")
CLICKHOUSE_USER = os.environ.get("CLICKHOUSE_USER", "default")
CLICKHOUSE_PASS = os.environ.get("CLICKHOUSE_PASS", "")
NPT_TZ = timezone(timedelta(hours=5, minutes=45))
ASN_CACHE_FILE = "/opt/nat-ai-agent/data/ipv6_asn_cache.json"
_asn_cache: Dict[str, Dict[str, Any]] = {}


def _load_asn_cache() -> None:
    if _asn_cache:
        return
    try:
        if os.path.exists(ASN_CACHE_FILE):
            with open(ASN_CACHE_FILE, "r", encoding="utf-8") as f:
                _asn_cache.update(json.load(f))
    except Exception:
        pass


def _save_asn_cache() -> None:
    try:
        os.makedirs(os.path.dirname(ASN_CACHE_FILE), exist_ok=True)
        with open(ASN_CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump(_asn_cache, f)
    except Exception:
        pass


def _dns_txt_query(qname: str, server: str = "1.1.1.1", timeout: float = 1.5) -> str:
    try:
        labels = b"".join(bytes([len(p)]) + p.encode("ascii") for p in qname.split(".")) + b"\x00"
        pkt = b"\xab\xcd\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00" + labels + b"\x00\x10\x00\x01"
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(timeout)
        try:
            s.sendto(pkt, (server, 53))
            data, _ = s.recvfrom(1024)
        finally:
            s.close()
        ancount = struct.unpack("!H", data[6:8])[0]
        if ancount < 1:
            return ""
        pos = 12 + len(labels) + 4
        # Skip answer name (compression pointer or labels)
        if data[pos] & 0xC0 == 0xC0:
            pos += 2
        else:
            while pos < len(data) and data[pos] != 0:
                pos += 1 + data[pos]
            pos += 1
        rtype, _, _, rdlen = struct.unpack("!HHIH", data[pos:pos + 10])
        pos += 10
        if rtype != 16:
            return ""
        end = pos + rdlen
        chunks = []
        while pos < end:
            n = data[pos]
            pos += 1
            chunks.append(data[pos:pos + n].decode("utf-8", errors="ignore"))
            pos += n
        return "".join(chunks).strip()
    except Exception:
        return ""


def _resolve_ipv6_asn(prefix_or_ip: str) -> Dict[str, str]:
    _load_asn_cache()
    key = prefix_or_ip.strip()
    now = time.time()
    cached = _asn_cache.get(key)
    if cached and (now - cached.get("ts", 0)) < 7 * 86400:
        return {"asn": cached.get("asn", ""), "org": cached.get("org", "")}

    try:
        ip_str = key.split("/")[0]
        addr = ipaddress.IPv6Address(ip_str)
        # Use ::1 inside the prefix if host part is 0 for reliable origin lookup
        if int(addr) & 0xFFFF == 0:
            addr = ipaddress.IPv6Address(int(addr) | 1)
        rev = ".".join(reversed(addr.exploded.replace(":", "")))
        origin = _dns_txt_query(f"{rev}.origin6.asn.cymru.com")
        if not origin:
            return {"asn": "", "org": ""}
        asn_num = origin.split("|")[0].strip().split()[0]
        if not asn_num.isdigit():
            return {"asn": "", "org": ""}
        org_txt = _dns_txt_query(f"AS{asn_num}.asn.cymru.com")
        org = ""
        if org_txt:
            parts = [pt.strip() for pt in org_txt.split("|")]
            org = parts[-1] if parts else ""
        res = {"asn": f"AS{asn_num}", "org": org}
        _asn_cache[key] = {"asn": res["asn"], "org": res["org"], "ts": now}
        _save_asn_cache()
        return res
    except Exception:
        return {"asn": "", "org": ""}


def _resolve_ipv4_asn(ip_or_prefix: str) -> Dict[str, str]:
    _load_asn_cache()
    key = ip_or_prefix.strip()
    now = time.time()
    cached = _asn_cache.get(key)
    if cached and (now - cached.get("ts", 0)) < 7 * 86400:
        return {"asn": cached.get("asn", ""), "org": cached.get("org", "")}

    try:
        ip_str = key.split("/")[0]
        parts = ipaddress.IPv4Address(ip_str).exploded.split(".")
        rev = ".".join(reversed(parts))
        origin = _dns_txt_query(f"{rev}.origin.asn.cymru.com")
        if not origin:
            return {"asn": "", "org": ""}
        asn_num = origin.split("|")[0].strip().split()[0]
        if not asn_num.isdigit():
            return {"asn": "", "org": ""}
        org_txt = _dns_txt_query(f"AS{asn_num}.asn.cymru.com")
        org = ""
        if org_txt:
            pts = [pt.strip() for pt in org_txt.split("|")]
            org = pts[-1] if pts else ""
        res = {"asn": f"AS{asn_num}", "org": org}
        _asn_cache[key] = {"asn": res["asn"], "org": res["org"], "ts": now}
        _save_asn_cache()
        return res
    except Exception:
        return {"asn": "", "org": ""}

def _batch_resolve_asns(items: List[Dict[str, Any]], is_v6: bool = True) -> None:
    if not items:
        return
    resolver = _resolve_ipv6_asn if is_v6 else _resolve_ipv4_asn
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(lambda it: resolver(it.get("sample_ip") or it["dst_ip"]), items))
    for item, info in zip(items, results):
        item["asn"] = info["asn"]
        item["org"] = info["org"]
        item.pop("sample_ip", None)


router = APIRouter(prefix="/api/v1/ipv6", tags=["IPv6"])


def _ch(sql: str, params: Optional[Dict[str, Any]] = None, fmt: str = "JSON") -> Any:
    qp = {"default_format": fmt}
    if params:
        for k, v in params.items():
            qp[f"param_{k}"] = str(v)
    url = f"{CLICKHOUSE_URL}/?{urllib.parse.urlencode(qp)}"
    req = urllib.request.Request(url, data=sql.encode("utf-8"), method="POST")
    req.add_header("X-ClickHouse-User", CLICKHOUSE_USER)
    if CLICKHOUSE_PASS:
        req.add_header("X-ClickHouse-Key", CLICKHOUSE_PASS)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return json.loads(body) if fmt == "JSON" else body
    except urllib.error.HTTPError as e:
        raise HTTPException(status_code=500, detail=f"ClickHouse error: {e.read().decode('utf-8', 'replace')[:300]}")
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"ClickHouse unavailable: {e}")


def _ip_clause(col: str, raw: str, pname: str, params: Dict[str, Any], is_v6: bool = True) -> str:
    val = raw.strip()
    if "/" in val:
        try:
            net = ipaddress.ip_network(val, strict=False)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid CIDR for {col}: {val}")
        if (is_v6 and net.version != 6) or (not is_v6 and net.version != 4):
            raise HTTPException(status_code=400, detail=f"Wrong IP version for {col}: {val}")
        params[pname] = str(net)
        return f"isIPAddressInRange(toString({col}), {{{pname}:String}})"
    try:
        addr = ipaddress.ip_address(val)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid IP for {col}: {val}")
    if (is_v6 and addr.version != 6) or (not is_v6 and addr.version != 4):
        raise HTTPException(status_code=400, detail=f"Wrong IP version for {col}: {val}")
    params[pname] = str(addr)
    return f"{col} = to{'IPv6' if is_v6 else 'IPv4'}({{{pname}:String}})"


def _parse_ts(s: str) -> str:
    c = s.strip().replace("T", " ")
    if len(c) == 16:
        c += ":00"
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(c, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    raise HTTPException(status_code=400, detail=f"Invalid timestamp: {s}")


def _filters(src_ip, dst_ip, router_ip, src_port, dst_port, protocol, from_ts, to_ts, window_minutes) -> Tuple[str, Dict[str, Any]]:
    clauses: List[str] = []
    params: Dict[str, Any] = {}
    if from_ts:
        params["from_ts"] = _parse_ts(from_ts)
        clauses.append("timestamp >= toDateTime64({from_ts:String}, 3, 'Asia/Kathmandu')")
    elif window_minutes and window_minutes > 0:
        params["win_min"] = int(window_minutes)
        clauses.append("timestamp >= now() - toIntervalMinute({win_min:UInt32})")
    if to_ts:
        params["to_ts"] = _parse_ts(to_ts)
        clauses.append("timestamp <= toDateTime64({to_ts:String}, 3, 'Asia/Kathmandu')")
    if src_ip and src_ip.strip():
        clauses.append(_ip_clause("src_ip", src_ip, "src_ip", params, True))
    if dst_ip and dst_ip.strip():
        clauses.append(_ip_clause("dst_ip", dst_ip, "dst_ip", params, True))
    if router_ip and router_ip.strip():
        clauses.append(_ip_clause("router_ip", router_ip, "router_ip", params, False))
    if src_port is not None:
        params["src_port"] = int(src_port)
        clauses.append("src_port = {src_port:UInt16}")
    if dst_port is not None:
        params["dst_port"] = int(dst_port)
        clauses.append("dst_port = {dst_port:UInt16}")
    if protocol and protocol.strip() and protocol.upper() != "ALL":
        params["protocol"] = protocol.strip().upper()
        clauses.append("protocol = {protocol:String}")
    return (f"WHERE {' AND '.join(clauses)}" if clauses else ""), params


@router.get("/summary")
def ipv6_summary(user_payload: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
    parts = _ch(
        """
        SELECT table, coalesce(sum(rows), 0) AS r, coalesce(sum(bytes_on_disk), 0) AS b
        FROM system.parts
        WHERE active AND database = 'nat_logs' AND table IN ('connections_v6', 'translations')
        GROUP BY table
        """
    )["data"]
    v4_rows = v6_rows = v4_bytes = v6_bytes = 0
    for row in parts:
        if row["table"] == "connections_v6":
            v6_rows, v6_bytes = int(row["r"]), int(row["b"])
        elif row["table"] == "translations":
            v4_rows, v4_bytes = int(row["r"]), int(row["b"])

    r6 = _ch(
        """
        SELECT
            countIf(timestamp >= now() - INTERVAL 60 SECOND) AS cnt_60s,
            uniq(IPv6CIDRToRange(src_ip, 64).1) AS prefixes_1h,
            uniq(router_ip) AS routers_1h,
            max(timestamp) AS latest_ts
        FROM nat_logs.connections_v6
        WHERE timestamp >= now() - INTERVAL 1 HOUR
        """
    )["data"][0]

    r4 = _ch(
        """
        SELECT
            countIf(timestamp >= now() - INTERVAL 60 SECOND) AS cnt_60s,
            uniq(router_ip) AS routers_1h,
            uniq(src_ip) AS subs_1h
        FROM nat_logs.translations
        WHERE timestamp >= now() - INTERVAL 1 HOUR
        """
    )["data"][0]

    v6_eps = round(int(r6["cnt_60s"]) / 60.0, 1)
    v4_eps = round(int(r4["cnt_60s"]) / 60.0, 1)

    p4 = _ch(
        """
        SELECT protocol, count() AS cnt
        FROM nat_logs.translations
        WHERE timestamp >= now() - INTERVAL 5 MINUTE
        GROUP BY protocol
        """
    )["data"]
    p6 = _ch(
        """
        SELECT protocol, count() AS cnt
        FROM nat_logs.connections_v6
        WHERE timestamp >= now() - INTERVAL 5 MINUTE
        GROUP BY protocol
        """
    )["data"]

    v4_tcp = sum(int(x["cnt"]) for x in p4 if x["protocol"] == "TCP")
    v4_udp = sum(int(x["cnt"]) for x in p4 if x["protocol"] == "UDP")
    v6_tcp = sum(int(x["cnt"]) for x in p6 if x["protocol"] == "TCP")
    v6_udp = sum(int(x["cnt"]) for x in p6 if x["protocol"] == "UDP")
    tot_all = max(1, v4_tcp + v4_udp + v6_tcp + v6_udp)

    return {
        "ipv4": {
            "total_rows": v4_rows,
            "bytes_on_disk": v4_bytes,
            "bytes_per_row": round(v4_bytes / v4_rows, 2) if v4_rows else 0.0,
            "eps_60s": v4_eps,
            "active_subs_1h": int(r4["subs_1h"]),
            "active_routers_1h": int(r4["routers_1h"]),
        },
        "ipv6": {
            "total_rows": v6_rows,
            "bytes_on_disk": v6_bytes,
            "bytes_per_row": round(v6_bytes / v6_rows, 2) if v6_rows else 0.0,
            "eps_60s": v6_eps,
            "active_prefixes_1h": int(r6["prefixes_1h"]),
            "active_routers_1h": int(r6["routers_1h"]),
            "latest_ts": r6["latest_ts"] if v6_rows else None,
        },
        "combined": {
            "total_rows": v4_rows + v6_rows,
            "eps_60s": round(v4_eps + v6_eps, 1),
            "active_routers_1h": int(r4["routers_1h"]) + int(r6["routers_1h"]),
        },
        "protocols": {
            "tcp_v4_pct": round((v4_tcp / tot_all) * 100, 1),
            "tcp_v6_pct": round((v6_tcp / tot_all) * 100, 1),
            "tcp_total_pct": round(((v4_tcp + v6_tcp) / tot_all) * 100, 1),
            "udp_v4_pct": round((v4_udp / tot_all) * 100, 1),
            "udp_v6_pct": round((v6_udp / tot_all) * 100, 1),
            "udp_total_pct": round(((v4_udp + v6_udp) / tot_all) * 100, 1),
        },
    }


@router.get("/logs")
def ipv6_logs(
    src_ip: Optional[str] = Query(None),
    dst_ip: Optional[str] = Query(None),
    router_ip: Optional[str] = Query(None),
    src_port: Optional[int] = Query(None, ge=0, le=65535),
    dst_port: Optional[int] = Query(None, ge=0, le=65535),
    protocol: Optional[str] = Query(None),
    from_ts: Optional[str] = Query(None),
    to_ts: Optional[str] = Query(None),
    window_minutes: Optional[int] = Query(1440, ge=0, le=129600),
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, Any]:
    w, p = _filters(src_ip, dst_ip, router_ip, src_port, dst_port, protocol, from_ts, to_ts, window_minutes)
    total = int(_ch(f"SELECT count() AS total FROM nat_logs.connections_v6 {w}", p)["data"][0]["total"])
    qp = dict(p, limit=limit, offset=offset)
    rows = _ch(
        f"""
        SELECT timestamp, router_ip, src_ip, src_port, dst_ip, dst_port, protocol
        FROM nat_logs.connections_v6 {w}
        ORDER BY timestamp DESC LIMIT {{limit:UInt32}} OFFSET {{offset:UInt32}}
        """,
        qp,
    )["data"]
    return {"total": total, "limit": limit, "offset": offset, "rows": rows}


@router.get("/stats")
def ipv6_stats(
    window_minutes: int = Query(60, ge=1, le=129600),
    top_n: int = Query(25, ge=5, le=100),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, Any]:
    p = {"win_min": int(window_minutes), "top_n": int(top_n)}
    w = "WHERE timestamp >= now() - toIntervalMinute({win_min:UInt32})"
    return {
        "window_minutes": window_minutes,
        "routers": _ch(f"SELECT router_ip, count() AS flows, uniq(IPv6CIDRToRange(src_ip, 64).1) AS prefixes FROM nat_logs.connections_v6 {w} GROUP BY router_ip ORDER BY flows DESC LIMIT {{top_n:UInt32}}", p)["data"],
        "top_prefixes": _ch(f"SELECT concat(toString(IPv6CIDRToRange(src_ip, 64).1), '/64') AS prefix, count() AS flows, uniq(dst_ip) AS unique_dsts FROM nat_logs.connections_v6 {w} GROUP BY prefix ORDER BY flows DESC LIMIT {{top_n:UInt32}}", p)["data"],
        "top_dsts": _ch(f"SELECT dst_ip, count() AS flows, uniq(IPv6CIDRToRange(src_ip, 64).1) AS prefixes FROM nat_logs.connections_v6 {w} GROUP BY dst_ip ORDER BY flows DESC LIMIT {{top_n:UInt32}}", p)["data"],
        "top_ports": _ch(f"SELECT dst_port, protocol, count() AS flows FROM nat_logs.connections_v6 {w} GROUP BY dst_port, protocol ORDER BY flows DESC LIMIT 20", p)["data"],
        "protocols": _ch(f"SELECT protocol, count() AS flows FROM nat_logs.connections_v6 {w} GROUP BY protocol ORDER BY flows DESC", p)["data"],
    }


@router.get("/routers")
def ipv6_routers(
    window_minutes: int = Query(5, ge=1, le=1440),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, Any]:
    p = {"win_min": int(window_minutes)}
    w = "WHERE timestamp >= now() - toIntervalMinute({win_min:UInt32})"
    rows = _ch(
        f"""
        SELECT
            router_ip,
            count() AS volume,
            round(count() / ({int(window_minutes)} * 60.0), 1) AS eps,
            uniq(IPv6CIDRToRange(src_ip, 64).1) AS active_subs,
            max(timestamp) AS last_seen
        FROM nat_logs.connections_v6 {w}
        GROUP BY router_ip
        ORDER BY volume DESC
        """,
        p,
    )["data"]
    return {"window_minutes": window_minutes, "routers": rows}


@router.get("/subscribers")
def ipv6_subscribers(
    window_minutes: int = Query(5, ge=1, le=1440),
    top_n: int = Query(100, ge=10, le=200),
    dst_prefix: str = Query("auto"),
    dst_limit: int = Query(10, ge=10, le=100),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, Any]:
    p = {"win_min": int(window_minutes), "top_n": int(top_n)}
    w = "WHERE timestamp >= now() - toIntervalMinute({win_min:UInt32})"

    summary = _ch(
        f"""
        SELECT
            uniq(IPv6CIDRToRange(src_ip, 64).1) AS total_subs,
            count() AS total_flows
        FROM nat_logs.connections_v6 {w}
        """,
        p,
    )["data"][0]

    rows = _ch(
        f"""
        SELECT
            concat(toString(IPv6CIDRToRange(src_ip, 64).1), '/64') AS prefix,
            any(router_ip) AS router_ip,
            count() AS flows,
            uniq(dst_ip) AS unique_targets,
            uniq(dst_port) AS distinct_ports
        FROM nat_logs.connections_v6 {w}
        GROUP BY prefix
        ORDER BY flows DESC
        LIMIT {{top_n:UInt32}}
        """,
        p,
    )["data"]

    heavy = 0
    scanners = 0
    for r in rows:
        f = int(r["flows"])
        t = int(r["unique_targets"])
        dp = int(r["distinct_ports"])
        if t >= 30 or dp >= 40:
            r["tag"] = "Scanner"
            scanners += 1
        elif f >= 50:
            r["tag"] = "Heavy"
            heavy += 1
        else:
            r["tag"] = "Normal"

    if dst_prefix == "auto":
        raw_dsts = _ch(
            f"""
            SELECT
                concat(toString(IPv6CIDRToRange(dst_ip, 32).1), '/32') AS p32,
                concat(toString(IPv6CIDRToRange(dst_ip, 48).1), '/48') AS p48,
                concat(toString(IPv6CIDRToRange(dst_ip, 64).1), '/64') AS p64,
                any(dst_ip) AS sample_ip,
                count() AS flows,
                uniq(IPv6CIDRToRange(src_ip, 64).1) AS unique_subs,
                uniq(dst_port) AS distinct_ports
            FROM nat_logs.connections_v6 {w}
            GROUP BY p32, p48, p64
            ORDER BY flows DESC
            LIMIT 500
            """,
            p,
        )["data"]
        p32_p48s: Dict[str, set] = {}
        p48_p64s: Dict[str, set] = {}
        for r in raw_dsts:
            p32_p48s.setdefault(r["p32"], set()).add(r["p48"])
            p48_p64s.setdefault(r["p48"], set()).add(r["p64"])
        merged: Dict[str, Dict[str, Any]] = {}
        for r in raw_dsts:
            if len(p32_p48s[r["p32"]]) > 1:
                key = r["p32"]
            elif len(p48_p64s[r["p48"]]) > 1:
                key = r["p48"]
            else:
                key = r["p64"]
            cur = merged.setdefault(key, {"dst_ip": key, "sample_ip": r.get("sample_ip", ""), "flows": 0, "unique_subs": 0, "distinct_ports": 0})
            cur["flows"] += int(r["flows"])
            cur["unique_subs"] = max(cur["unique_subs"], int(r["unique_subs"]))
            cur["distinct_ports"] = max(cur["distinct_ports"], int(r["distinct_ports"]))
        top_dsts = sorted(merged.values(), key=lambda x: x["flows"], reverse=True)[:dst_limit]
    else:
        pfx_len = int(dst_prefix) if dst_prefix.isdigit() and int(dst_prefix) in (32, 48, 64, 128) else 48
        dst_expr = "toString(dst_ip)" if pfx_len == 128 else f"concat(toString(IPv6CIDRToRange(dst_ip, {pfx_len}).1), '/{pfx_len}')"
        top_dsts = _ch(
            f"""
            SELECT
                {dst_expr} AS dst_ip,
                any(dst_ip) AS sample_ip,
                count() AS flows,
                uniq(IPv6CIDRToRange(src_ip, 64).1) AS unique_subs,
                uniq(dst_port) AS distinct_ports
            FROM nat_logs.connections_v6 {w}
            GROUP BY dst_ip
            ORDER BY flows DESC
            LIMIT {int(dst_limit)}
            """,
            p,
        )["data"]

    _batch_resolve_asns(top_dsts, is_v6=True)

    total_subs = int(summary["total_subs"])
    total_flows = int(summary["total_flows"])
    return {
        "window_minutes": window_minutes,
        "total_subscribers": total_subs,
        "total_flows": total_flows,
        "eps": round(total_flows / (window_minutes * 60.0), 1),
        "heavy_count": heavy,
        "scanners_count": scanners,
        "subscribers": rows,
        "top_destinations": top_dsts,
    }


@router.get("/v4-top-destinations")
def ipv4_top_destinations(
    window_minutes: int = Query(5, ge=1, le=1440),
    dst_prefix: str = Query("auto"),
    dst_limit: int = Query(10, ge=10, le=100),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> Dict[str, Any]:
    p = {"win_min": int(window_minutes)}
    w = "WHERE timestamp >= now() - toIntervalMinute({win_min:UInt32})"

    if dst_prefix == "auto":
        raw = _ch(
            f"""
            SELECT
                concat(toString(IPv4CIDRToRange(dst_ip, 16).1), '/16') AS p16,
                concat(toString(IPv4CIDRToRange(dst_ip, 24).1), '/24') AS p24,
                any(dst_ip) AS sample_ip,
                count() AS flows,
                uniq(src_ip) AS unique_subs,
                uniq(dst_port) AS distinct_ports
            FROM nat_logs.translations {w}
            GROUP BY p16, p24
            ORDER BY flows DESC
            LIMIT 500
            """,
            p,
        )["data"]
        p16_p24s: Dict[str, set] = {}
        for r in raw:
            p16_p24s.setdefault(r["p16"], set()).add(r["p24"])
        merged: Dict[str, Dict[str, Any]] = {}
        for r in raw:
            key = r["p16"] if len(p16_p24s[r["p16"]]) > 1 else r["p24"]
            cur = merged.setdefault(key, {"dst_ip": key, "sample_ip": r.get("sample_ip", ""), "flows": 0, "unique_subs": 0, "distinct_ports": 0})
            cur["flows"] += int(r["flows"])
            cur["unique_subs"] = max(cur["unique_subs"], int(r["unique_subs"]))
            cur["distinct_ports"] = max(cur["distinct_ports"], int(r["distinct_ports"]))
        top_dsts = sorted(merged.values(), key=lambda x: x["flows"], reverse=True)[:dst_limit]
    else:
        plen = int(dst_prefix) if dst_prefix.isdigit() and int(dst_prefix) in (16, 24, 32) else 24
        expr = "toString(dst_ip)" if plen == 32 else f"concat(toString(IPv4CIDRToRange(dst_ip, {plen}).1), '/{plen}')"
        top_dsts = _ch(
            f"""
            SELECT
                {expr} AS dst_ip,
                any(dst_ip) AS sample_ip,
                count() AS flows,
                uniq(src_ip) AS unique_subs,
                uniq(dst_port) AS distinct_ports
            FROM nat_logs.translations {w}
            GROUP BY dst_ip
            ORDER BY flows DESC
            LIMIT {int(dst_limit)}
            """,
            p,
        )["data"]

    _batch_resolve_asns(top_dsts, is_v6=False)

    return {"window_minutes": window_minutes, "top_destinations": top_dsts}


@router.get("/export")
def ipv6_export(
    src_ip: Optional[str] = Query(None),
    dst_ip: Optional[str] = Query(None),
    router_ip: Optional[str] = Query(None),
    dst_port: Optional[int] = Query(None, ge=0, le=65535),
    protocol: Optional[str] = Query(None),
    from_ts: Optional[str] = Query(None),
    to_ts: Optional[str] = Query(None),
    window_minutes: Optional[int] = Query(1440, ge=0, le=129600),
    limit: int = Query(50000, ge=1, le=50000),
    user_payload: Dict[str, Any] = Depends(get_current_user),
) -> StreamingResponse:
    w, p = _filters(src_ip, dst_ip, router_ip, None, dst_port, protocol, from_ts, to_ts, window_minutes)
    p["limit"] = limit
    body = _ch(
        f"SELECT timestamp, router_ip, src_ip, src_port, dst_ip, dst_port, protocol FROM nat_logs.connections_v6 {w} ORDER BY timestamp DESC LIMIT {{limit:UInt32}}",
        p,
        fmt="CSVWithNames",
    )
    fname = f"ipv6_logs_{datetime.now(NPT_TZ).strftime('%Y%m%d_%H%M%S')}.csv"
    return StreamingResponse(
        io.BytesIO(body.encode("utf-8")),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
