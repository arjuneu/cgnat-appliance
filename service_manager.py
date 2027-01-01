import os
import re
import glob
import time
import socket
import shutil
import subprocess
import xml.etree.ElementTree as ET
from typing import Dict, Any, List, Optional
import yaml
import requests
import config

MANAGED_UNITS = ["clickhouse-server", "vector", "nat-ai-agent"]
ALLOWED_ACTIONS = {"start", "stop", "restart", "reload"}

VECTOR_YAML_PATH = "/etc/vector/vector.yaml"
CH_USERS_DROPIN_PATH = "/etc/clickhouse-server/users.d/99-gui-profiles.xml"
CH_SERVER_DROPIN_PATH = "/etc/clickhouse-server/config.d/99-gui-server.xml"
VAULT_PATH = "/opt/nat-ai-agent/data/appliance.vault"


def _ch_url() -> str:
    return f"http://{config.CLICKHOUSE_HOST}:{config.CLICKHOUSE_PORT}/"


def _ch_auth() -> Optional[tuple]:
    if config.CLICKHOUSE_USER:
        return (config.CLICKHOUSE_USER, config.CLICKHOUSE_PASSWORD or "")
    return None


def _ch_query(sql: str, fmt: str = "JSON") -> Any:
    query_sql = f"{sql.strip()} FORMAT {fmt}" if fmt and "FORMAT " not in sql.upper() else sql.strip()
    resp = requests.post(
        _ch_url(),
        params={"database": config.CLICKHOUSE_DB},
        data=query_sql.encode("utf-8"),
        auth=_ch_auth(),
        timeout=15,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"ClickHouse error ({resp.status_code}): {resp.text.strip()}")
    if fmt == "JSON":
        return resp.json()
    return resp.text


def get_units_status() -> List[Dict[str, Any]]:
    results = []
    props = "Id,ActiveState,SubState,MainPID,MemoryCurrent,NRestarts,ActiveEnterTimestamp,Description"
    for unit in MANAGED_UNITS:
        cmd = ["systemctl", "show", f"{unit}.service", f"--property={props}"]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
        info: Dict[str, str] = {}
        for line in proc.stdout.splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                info[k.strip()] = v.strip()

        mem_raw = info.get("MemoryCurrent", "")
        try:
            mem_mb = round(int(mem_raw) / (1024 * 1024), 1) if mem_raw and mem_raw != "[not set]" else None
        except ValueError:
            mem_mb = None

        try:
            pid = int(info.get("MainPID", "0") or "0")
        except ValueError:
            pid = 0

        try:
            restarts = int(info.get("NRestarts", "0") or "0")
        except ValueError:
            restarts = 0

        desc = re.sub(
            r"\s*\(analytic DBMS for big data\)|\s*&\s*Lawful Interception Assistant|^NAT\s*&\s*",
            "",
            info.get("Description", ""),
            flags=re.IGNORECASE,
        ).strip()

        results.append({
            "unit": unit,
            "active_state": info.get("ActiveState", "unknown"),
            "sub_state": info.get("SubState", "unknown"),
            "pid": pid,
            "memory_mb": mem_mb,
            "restarts": restarts,
            "active_since": info.get("ActiveEnterTimestamp", ""),
            "description": desc,
        })
    return results


def control_unit(unit: str, action: str) -> Dict[str, Any]:
    if unit not in MANAGED_UNITS:
        raise ValueError(f"Unit '{unit}' is not in managed allowlist: {MANAGED_UNITS}")
    if action not in ALLOWED_ACTIONS:
        raise ValueError(f"Action '{action}' is not allowed: {sorted(ALLOWED_ACTIONS)}")

    if unit == "nat-ai-agent" and action in ("restart", "reload"):
        subprocess.Popen(
            ["bash", "-c", "sleep 1.2 && systemctl restart nat-ai-agent.service"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return {
            "status": "scheduled",
            "unit": unit,
            "action": action,
            "message": "nat-ai-agent restart scheduled in 1s; UI will reconnect automatically.",
        }

    proc = subprocess.run(
        ["systemctl", action, f"{unit}.service"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or proc.stdout.strip() or f"systemctl {action} failed")

    return {
        "status": "ok",
        "unit": unit,
        "action": action,
        "message": f"Successfully executed 'systemctl {action} {unit}.service'.",
    }


def get_unit_logs(unit: str, lines: int = 100) -> str:
    if unit not in MANAGED_UNITS:
        raise ValueError(f"Unit '{unit}' is not in managed allowlist.")
    n = max(10, min(500, int(lines)))
    proc = subprocess.run(
        ["journalctl", "-u", f"{unit}.service", "-n", str(n), "--no-pager"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or "Failed to read journalctl")
    return proc.stdout


def _extract_vrl_list(source_text: str, var_name: str) -> List[str]:
    m = re.search(rf"{re.escape(var_name)}\s*=\s*\[(.*?)\]", source_text, re.DOTALL)
    if not m:
        return []
    return re.findall(r'"([^"]+)"', m.group(1))


def _replace_vrl_list(source_text: str, var_name: str, items: List[str]) -> str:
    formatted = ",\n        ".join(f'"{x}"' for x in items)
    replacement = f"{var_name} = [\n        {formatted}\n      ]"
    new_text, count = re.subn(
        rf"{re.escape(var_name)}\s*=\s*\[.*?\]",
        replacement,
        source_text,
        count=1,
        flags=re.DOTALL,
    )
    if count == 0:
        raise ValueError(f"Could not locate VRL list '{var_name}' in transform source")
    return new_text


def get_vector_config() -> Dict[str, Any]:
    if not os.path.exists(VECTOR_YAML_PATH):
        raise FileNotFoundError(f"Vector config not found at {VECTOR_YAML_PATH}")
    with open(VECTOR_YAML_PATH, "r", encoding="utf-8") as f:
        raw = f.read()
    data = yaml.safe_load(raw) or {}

    sources = data.get("sources", {})
    transforms = data.get("transforms", {})
    sinks = data.get("sinks", {})

    v4_src = sources.get("ipfix_v4_nfacctd", {})
    v6_src = sources.get("ipfix_v6_nfacctd", {})

    v4_vrl = transforms.get("parse_ipfix_v4_csv", {}).get("source", "")
    v6_vrl = transforms.get("parse_ipfix_v6_csv", {}).get("source", "")

    def _sink_summary(s: Dict[str, Any]) -> Dict[str, Any]:
        buf = s.get("buffer", {})
        bat = s.get("batch", {})
        return {
            "endpoint": s.get("endpoint", ""),
            "database": s.get("database", ""),
            "table": s.get("table", ""),
            "compression": s.get("compression", "none"),
            "buffer_type": buf.get("type", "memory"),
            "buffer_max_size_mb": round(int(buf.get("max_size", 268435488)) / (1024 * 1024), 1),
            "batch_max_events": int(bat.get("max_events", 10000)),
            "batch_timeout_secs": int(bat.get("timeout_secs", 1)),
            "request_concurrency": int(s.get("request", {}).get("concurrency", 1)),
        }

    api_health = None
    api_addr = str((data.get("api") or {}).get("address") or "127.0.0.1:8686")
    try:
        host, port_str = api_addr.rsplit(":", 1)
        with socket.create_connection((host.strip("[]"), int(port_str)), timeout=1.5):
            api_health = {"status": "online", "protocol": "grpc", "address": api_addr}
    except Exception:
        api_health = None

    return {
        "path": VECTOR_YAML_PATH,
        "api": data.get("api", {}),
        "api_health": api_health,
        "sources": {
            "v4_include": (v4_src.get("include") or [""])[0],
            "v4_read_from": v4_src.get("read_from", "end"),
            "v6_include": (v6_src.get("include") or [""])[0],
            "v6_read_from": v6_src.get("read_from", "end"),
        },
        "filters": {
            "v4_private_cidrs": _extract_vrl_list(v4_vrl, "private_v4"),
            "v6_noise_cidrs": _extract_vrl_list(v6_vrl, "noise_cidrs"),
        },
        "sinks": {
            "clickhouse_v4_out": _sink_summary(sinks.get("clickhouse_v4_out", {})),
            "clickhouse_v6_out": _sink_summary(sinks.get("clickhouse_v6_out", {})),
        },
    }


def list_vector_backups() -> List[Dict[str, Any]]:
    files = sorted(glob.glob(f"{VECTOR_YAML_PATH}.bak*"), key=os.path.getmtime, reverse=True)
    out = []
    for p in files[:20]:
        st = os.stat(p)
        out.append({
            "name": os.path.basename(p),
            "size": st.st_size,
            "mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime)),
        })
    return out


def rollback_vector_config(backup_name: str) -> Dict[str, Any]:
    if not re.match(r"^vector\.yaml\.bak[._0-9]+$", backup_name):
        raise ValueError("Invalid backup filename")
    src_bak = os.path.join(os.path.dirname(VECTOR_YAML_PATH), backup_name)
    if not os.path.exists(src_bak):
        raise FileNotFoundError(f"Backup not found: {backup_name}")

    val_proc = subprocess.run(
        ["vector", "validate", "--no-environment", src_bak],
        capture_output=True,
        text=True,
        timeout=15,
    )
    if val_proc.returncode != 0:
        raise ValueError(f"Backup failed validation:\n{val_proc.stderr}")

    pre_bak = f"{VECTOR_YAML_PATH}.bak.{int(time.time())}"
    shutil.copy2(VECTOR_YAML_PATH, pre_bak)
    shutil.copy2(src_bak, VECTOR_YAML_PATH)

    re_proc = subprocess.run(["systemctl", "reload-or-restart", "vector.service"], capture_output=True, text=True, timeout=20)
    if re_proc.returncode != 0:
        shutil.copy2(pre_bak, VECTOR_YAML_PATH)
        subprocess.run(["systemctl", "restart", "vector.service"], timeout=20)
        raise RuntimeError(f"Vector reload failed; reverted: {re_proc.stderr}")

    return {"status": "ok", "message": f"Rolled back Vector to {backup_name} and reloaded."}


def update_vector_config(payload: Dict[str, Any], dry_run: bool = False) -> Dict[str, Any]:
    if not os.path.exists(VECTOR_YAML_PATH):
        raise FileNotFoundError(f"Vector config not found at {VECTOR_YAML_PATH}")

    with open(VECTOR_YAML_PATH, "r", encoding="utf-8") as f:
        current_raw = f.read()

    data = yaml.safe_load(current_raw) or {}
    sources = data.setdefault("sources", {})
    if "sources" in payload:
        src_p = payload["sources"]
        if "v4_include" in src_p and src_p["v4_include"].strip() and "ipfix_v4_nfacctd" in sources:
            sources["ipfix_v4_nfacctd"]["include"] = [src_p["v4_include"].strip()]
        if "v4_read_from" in src_p and src_p["v4_read_from"] in ("end", "beginning") and "ipfix_v4_nfacctd" in sources:
            sources["ipfix_v4_nfacctd"]["read_from"] = src_p["v4_read_from"]
        if "v6_include" in src_p and src_p["v6_include"].strip() and "ipfix_v6_nfacctd" in sources:
            sources["ipfix_v6_nfacctd"]["include"] = [src_p["v6_include"].strip()]
        if "v6_read_from" in src_p and src_p["v6_read_from"] in ("end", "beginning") and "ipfix_v6_nfacctd" in sources:
            sources["ipfix_v6_nfacctd"]["read_from"] = src_p["v6_read_from"]

    sinks = data.setdefault("sinks", {})
    for sink_key in ("clickhouse_v4_out", "clickhouse_v6_out"):
        if sink_key in payload.get("sinks", {}) and sink_key in sinks:
            sc = payload["sinks"][sink_key]
            target = sinks[sink_key]
            if "batch_max_events" in sc:
                target.setdefault("batch", {})["max_events"] = max(100, int(sc["batch_max_events"]))
            if "batch_timeout_secs" in sc:
                target.setdefault("batch", {})["timeout_secs"] = max(1, int(sc["batch_timeout_secs"]))
            if "buffer_type" in sc and sc["buffer_type"] in ("memory", "disk"):
                target.setdefault("buffer", {})["type"] = sc["buffer_type"]
            if "buffer_max_size_mb" in sc:
                target.setdefault("buffer", {})["max_size"] = max(10, int(float(sc["buffer_max_size_mb"]) * 1024 * 1024))
            if "compression" in sc:
                comp = str(sc["compression"]).strip().lower()
                if comp in ("none", ""):
                    target.pop("compression", None)
                elif comp in ("gzip", "lz4", "snappy", "zlib"):
                    target["compression"] = comp
            if "request_concurrency" in sc:
                target.setdefault("request", {})["concurrency"] = max(1, min(32, int(sc["request_concurrency"])))

    filters = payload.get("filters", {})
    transforms = data.get("transforms", {})
    if "v4_private_cidrs" in filters and "parse_ipfix_v4_csv" in transforms:
        cidrs = [c.strip() for c in filters["v4_private_cidrs"] if c.strip()]
        transforms["parse_ipfix_v4_csv"]["source"] = _replace_vrl_list(
            transforms["parse_ipfix_v4_csv"]["source"], "private_v4", cidrs
        )
    if "v6_noise_cidrs" in filters and "parse_ipfix_v6_csv" in transforms:
        cidrs = [c.strip() for c in filters["v6_noise_cidrs"] if c.strip()]
        transforms["parse_ipfix_v6_csv"]["source"] = _replace_vrl_list(
            transforms["parse_ipfix_v6_csv"]["source"], "noise_cidrs", cidrs
        )

    candidate_raw = yaml.safe_dump(data, sort_keys=False, default_flow_style=False)
    tmp_path = "/tmp/vector_candidate.yaml"
    with open(tmp_path, "w", encoding="utf-8") as f:
        f.write(candidate_raw)

    val_proc = subprocess.run(
        ["vector", "validate", "--no-environment", tmp_path],
        capture_output=True,
        text=True,
        timeout=15,
    )
    val_output = (val_proc.stdout + "\n" + val_proc.stderr).strip()
    if val_proc.returncode != 0:
        raise ValueError(f"vector validate failed:\n{val_output}")

    if dry_run:
        return {"status": "ok", "dry_run": True, "valid": True, "validation_output": val_output}

    backup_path = f"{VECTOR_YAML_PATH}.bak.{int(time.time())}"
    shutil.copy2(VECTOR_YAML_PATH, backup_path)
    shutil.move(tmp_path, VECTOR_YAML_PATH)

    re_proc = subprocess.run(
        ["systemctl", "reload-or-restart", "vector.service"],
        capture_output=True,
        text=True,
        timeout=20,
    )
    if re_proc.returncode != 0:
        shutil.copy2(backup_path, VECTOR_YAML_PATH)
        subprocess.run(["systemctl", "restart", "vector.service"], timeout=20)
        raise RuntimeError(f"Vector reload failed; rolled back to {backup_path}: {re_proc.stderr}")

    return {
        "status": "ok",
        "dry_run": False,
        "valid": True,
        "backup": os.path.basename(backup_path),
        "validation_output": val_output,
        "message": "Vector configuration validated, applied, and reloaded.",
    }


def _read_ch_profile_overrides() -> Dict[str, Any]:
    defaults = {
        "max_memory_usage_gb": 16,
        "max_execution_time": 120,
        "max_threads": 16,
        "max_concurrent_queries": 100,
        "background_pool_size": 16,
    }
    if os.path.exists(CH_USERS_DROPIN_PATH):
        try:
            tree = ET.parse(CH_USERS_DROPIN_PATH)
            prof = tree.find("./profiles/default")
            if prof is not None:
                mem = prof.findtext("max_memory_usage")
                exe = prof.findtext("max_execution_time")
                thr = prof.findtext("max_threads")
                if mem:
                    defaults["max_memory_usage_gb"] = round(int(mem) / (1024 ** 3), 1)
                if exe:
                    defaults["max_execution_time"] = int(exe)
                if thr:
                    defaults["max_threads"] = int(thr)
        except Exception:
            pass
    if os.path.exists(CH_SERVER_DROPIN_PATH):
        try:
            tree = ET.parse(CH_SERVER_DROPIN_PATH)
            root = tree.getroot()
            mcq = root.findtext("max_concurrent_queries")
            bps = root.findtext("background_pool_size")
            if mcq:
                defaults["max_concurrent_queries"] = int(mcq)
            if bps:
                defaults["background_pool_size"] = int(bps)
        except Exception:
            pass
    return defaults


def get_clickhouse_status() -> Dict[str, Any]:
    parts_sql = """
        SELECT
            table,
            count() AS active_parts,
            uniqExact(partition) AS partitions,
            sum(rows) AS total_rows,
            sum(data_compressed_bytes) AS compressed_bytes,
            sum(data_uncompressed_bytes) AS uncompressed_bytes,
            min(min_time) AS min_time,
            max(max_time) AS max_time
        FROM system.parts
        WHERE database = currentDatabase() AND active = 1
        GROUP BY table
        ORDER BY compressed_bytes DESC
    """
    tables = _ch_query(parts_sql).get("data", [])
    for t in tables:
        try:
            ddl = _ch_query(f"SHOW CREATE TABLE `{config.CLICKHOUSE_DB}`.`{t['table']}`", fmt="TabSeparatedRaw")
            m = re.search(r"TTL\s+([^\n]+)", ddl)
            t["ttl"] = m.group(1).strip() if m else "None"
        except Exception:
            t["ttl"] = "Unknown"

    has_backup = bool(glob.glob(f"{CH_USERS_DROPIN_PATH}.bak.*") or glob.glob(f"{CH_SERVER_DROPIN_PATH}.bak.*"))
    return {
        "tables": tables,
        "profile": _read_ch_profile_overrides(),
        "has_backup": has_backup,
    }


def get_clickhouse_partitions(table: str = "translations") -> List[Dict[str, Any]]:
    if not re.match(r"^[a-zA-Z0-9_]+$", table):
        raise ValueError("Invalid table name")
    sql = f"""
        SELECT
            partition,
            count() AS parts,
            sum(rows) AS rows,
            sum(data_compressed_bytes) AS compressed_bytes,
            min(min_time) AS min_time,
            max(max_time) AS max_time
        FROM system.parts
        WHERE database = currentDatabase() AND table = '{table}' AND active = 1
        GROUP BY partition
        ORDER BY partition DESC
        LIMIT 36
    """
    return _ch_query(sql).get("data", [])


def drop_clickhouse_partition(table: str, partition: str) -> Dict[str, Any]:
    if not re.match(r"^[a-zA-Z0-9_]+$", table):
        raise ValueError("Invalid table name")
    if not re.match(r"^[a-zA-Z0-9_\-]+$", partition):
        raise ValueError("Invalid partition ID")
    _ch_query(f"ALTER TABLE `{config.CLICKHOUSE_DB}`.`{table}` DROP PARTITION '{partition}'", fmt="")
    return {"status": "ok", "message": f"Dropped partition '{partition}' from {table}."}


def optimize_clickhouse_table(table: str) -> Dict[str, Any]:
    if not re.match(r"^[a-zA-Z0-9_]+$", table):
        raise ValueError("Invalid table name")
    _ch_query(f"OPTIMIZE TABLE `{config.CLICKHOUSE_DB}`.`{table}`", fmt="")
    return {"status": "ok", "message": f"Triggered OPTIMIZE TABLE on {table}."}


def update_clickhouse_config(payload: Dict[str, Any]) -> Dict[str, Any]:
    messages = []
    ts = int(time.time())
    if any(k in payload for k in ("max_memory_usage_gb", "max_execution_time", "max_threads")):
        curr = _read_ch_profile_overrides()
        mem_gb = max(1.0, float(payload.get("max_memory_usage_gb", curr["max_memory_usage_gb"])))
        exe_sec = max(5, int(payload.get("max_execution_time", curr["max_execution_time"])))
        threads = max(1, min(64, int(payload.get("max_threads", curr["max_threads"]))))
        mem_bytes = int(mem_gb * (1024 ** 3))

        xml_content = f"""<clickhouse>
    <profiles>
        <default>
            <max_memory_usage>{mem_bytes}</max_memory_usage>
            <max_execution_time>{exe_sec}</max_execution_time>
            <max_threads>{threads}</max_threads>
        </default>
    </profiles>
</clickhouse>
"""
        os.makedirs(os.path.dirname(CH_USERS_DROPIN_PATH), exist_ok=True)
        if os.path.exists(CH_USERS_DROPIN_PATH):
            shutil.copy2(CH_USERS_DROPIN_PATH, f"{CH_USERS_DROPIN_PATH}.bak.{ts}")
        with open(CH_USERS_DROPIN_PATH, "w", encoding="utf-8") as f:
            f.write(xml_content)
        subprocess.run(["chown", "clickhouse:clickhouse", CH_USERS_DROPIN_PATH], check=False)
        _ch_query("SYSTEM RELOAD CONFIG", fmt="")
        messages.append(f"Updated query profile ({mem_gb} GB RAM, {exe_sec}s timeout, {threads} threads).")

    if any(k in payload for k in ("max_concurrent_queries", "background_pool_size")):
        curr = _read_ch_profile_overrides()
        mcq = max(10, min(1000, int(payload.get("max_concurrent_queries", curr["max_concurrent_queries"]))))
        bps = max(2, min(64, int(payload.get("background_pool_size", curr["background_pool_size"]))))
        srv_xml = f"""<clickhouse>
    <max_concurrent_queries>{mcq}</max_concurrent_queries>
    <background_pool_size>{bps}</background_pool_size>
</clickhouse>
"""
        os.makedirs(os.path.dirname(CH_SERVER_DROPIN_PATH), exist_ok=True)
        if os.path.exists(CH_SERVER_DROPIN_PATH):
            shutil.copy2(CH_SERVER_DROPIN_PATH, f"{CH_SERVER_DROPIN_PATH}.bak.{ts}")
        with open(CH_SERVER_DROPIN_PATH, "w", encoding="utf-8") as f:
            f.write(srv_xml)
        subprocess.run(["chown", "clickhouse:clickhouse", CH_SERVER_DROPIN_PATH], check=False)
        _ch_query("SYSTEM RELOAD CONFIG", fmt="")
        messages.append(f"Updated server limits (max_concurrent_queries={mcq}, background_pool_size={bps}).")

    for ttl_key, tbl_name in (("ttl_v4_days", "translations"), ("ttl_v6_days", "connections_v6")):
        if ttl_key in payload and payload[ttl_key] not in (None, "", 0, "0"):
            days = max(1, int(payload[ttl_key]))
            _ch_query(
                f"ALTER TABLE `{config.CLICKHOUSE_DB}`.`{tbl_name}` MODIFY TTL timestamp + INTERVAL {days} DAY",
                fmt="",
            )
            messages.append(f"Set TTL on {tbl_name} to {days} days.")

    return {"status": "ok", "messages": messages or ["No changes applied."]}


def rollback_clickhouse_config() -> Dict[str, Any]:
    restored = []
    for path in (CH_USERS_DROPIN_PATH, CH_SERVER_DROPIN_PATH):
        baks = sorted(glob.glob(f"{path}.bak.*"), key=os.path.getmtime, reverse=True)
        if baks:
            shutil.copy2(baks[0], path)
            subprocess.run(["chown", "clickhouse:clickhouse", path], check=False)
            restored.append(os.path.basename(baks[0]))
    if not restored:
        raise FileNotFoundError("No ClickHouse config backup found to roll back.")
    _ch_query("SYSTEM RELOAD CONFIG", fmt="")
    return {"status": "ok", "message": f"Rolled back ClickHouse config ({', '.join(restored)}) and reloaded."}


def get_clickhouse_queries() -> List[Dict[str, Any]]:
    sql = """
        SELECT
            query_id,
            user,
            elapsed,
            read_rows,
            memory_usage,
            substring(query, 1, 200) AS query_preview
        FROM system.processes
        ORDER BY elapsed DESC
    """
    return _ch_query(sql).get("data", [])


def kill_clickhouse_query(query_id: str) -> Dict[str, Any]:
    if not re.match(r"^[a-zA-Z0-9_\-]+$", query_id):
        raise ValueError("Invalid query_id")
    _ch_query(f"KILL QUERY WHERE query_id = '{query_id}'", fmt="")
    return {"status": "ok", "message": f"Kill signal sent for query {query_id}."}


def snapshot_vault() -> Dict[str, Any]:
    if not os.path.exists(VAULT_PATH):
        return {"status": "ok", "message": "No existing vault file to snapshot."}
    bak = f"{VAULT_PATH}.bak.{int(time.time())}"
    shutil.copy2(VAULT_PATH, bak)
    return {"status": "ok", "backup": os.path.basename(bak)}


def rollback_vault() -> Dict[str, Any]:
    baks = sorted(glob.glob(f"{VAULT_PATH}.bak.*"), key=os.path.getmtime, reverse=True)
    if not baks:
        raise FileNotFoundError("No appliance vault backup found to roll back.")
    shutil.copy2(baks[0], VAULT_PATH)
    return {"status": "ok", "message": f"Rolled back appliance settings to {os.path.basename(baks[0])}. Reload page or restart nat-ai-agent if needed."}
