import json
import logging
import os
import time
import requests

logger = logging.getLogger("nat_pool_monitor")

ALERT_THRESHOLD_PCT = 80.0
CHECK_INTERVAL_SECONDS = 60
WINDOW_MINUTES = 5
STATE_FILE = "/opt/nat-ai-agent/data/nat_pool_alert_state.json"


def _get_discord_webhook_url():
    try:
        from config_vault import ConfigVault
        url = ConfigVault().get("DISCORD_WEBHOOK_URL", "")
        if url:
            return str(url).strip()
    except Exception as e:
        logger.warning(f"Could not read DISCORD_WEBHOOK_URL from ConfigVault: {e}")
    try:
        import config
        url = getattr(config, "DISCORD_WEBHOOK_URL", "")
        if url:
            return str(url).strip()
    except Exception:
        pass
    return ""


def _load_state(state_path=STATE_FILE):
    try:
        if os.path.exists(state_path):
            with open(state_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    return data
    except Exception as e:
        logger.warning(f"Could not load NAT pool alert state: {e}")
    return {}


def _save_state(state, state_path=STATE_FILE):
    try:
        os.makedirs(os.path.dirname(state_path), exist_ok=True)
        tmp_path = f"{state_path}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2)
        os.replace(tmp_path, state_path)
    except Exception as e:
        logger.warning(f"Could not save NAT pool alert state: {e}")


def _send_discord_embed(webhook_url, title, description, color, fields):
    if not webhook_url:
        logger.warning("Skipping Discord NAT pool alert: DISCORD_WEBHOOK_URL is not configured.")
        return False
    payload = {
        "embeds": [{
            "title": title,
            "description": description,
            "color": color,
            "fields": fields,
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        }]
    }
    try:
        resp = requests.post(webhook_url, json=payload, timeout=8)
        if resp.status_code in (200, 204):
            return True
        logger.error(f"Discord webhook returned HTTP {resp.status_code}: {resp.text[:200]}")
    except Exception as e:
        logger.error(f"Failed to send Discord NAT pool alert: {e}")
    return False


def evaluate_nat_pool_utilization(collector, state_path=STATE_FILE, threshold_pct=ALERT_THRESHOLD_PCT):
    """Check single public NAT IP port utilization and send >=80% alert / <80% recovery to Discord."""
    time_ctx = collector._build_telemetry_time_filter(minutes=WINDOW_MINUTES)
    pool_data = collector.get_public_nat_pool_details(time_ctx, limit=500)
    top_nat_ips = pool_data.get("top_nat_ips", [])

    state = _load_state(state_path)
    state_changed = False
    current_map = {}

    for row in top_nat_ips:
        nat_ip = str(row.get("nat_src_ip", "")).strip()
        router_ip = str(row.get("router_ip", "")).strip()
        if not nat_ip:
            continue
        key = f"{nat_ip}|{router_ip}"
        current_map[key] = row

    webhook_url = _get_discord_webhook_url()

    # 1. Check all active public NAT IPs for >= threshold
    for key, row in current_map.items():
        util_pct = float(row.get("util_pct", 0.0) or 0.0)
        active_ports = int(row.get("active_ports", 0) or 0)
        active_subs = int(row.get("active_subscribers", 0) or 0)
        nat_ip = row.get("nat_src_ip", "")
        router_ip = row.get("router_ip", "")

        if util_pct >= threshold_pct:
            if key not in state:
                sent = _send_discord_embed(
                    webhook_url=webhook_url,
                    title="🚨 High Public NAT Port Utilization (>= 80%)",
                    description=f"Public NAT IP **{nat_ip}** on router **{router_ip}** has reached **{util_pct:.1f}%** port utilization.",
                    color=15158332,  # Red
                    fields=[
                        {"name": "Public NAT IP", "value": f"`{nat_ip}`", "inline": True},
                        {"name": "Router", "value": f"`{router_ip}`", "inline": True},
                        {"name": "Utilization", "value": f"**{util_pct:.1f}%**", "inline": True},
                        {"name": "Active Ports", "value": f"{active_ports:,} / 64,512", "inline": True},
                        {"name": "Subscribers", "value": f"{active_subs:,}", "inline": True},
                        {"name": "Window", "value": f"Last {WINDOW_MINUTES} min", "inline": True},
                    ],
                )
                if sent:
                    state[key] = {
                        "nat_src_ip": nat_ip,
                        "router_ip": router_ip,
                        "triggered_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                        "peak_util_pct": util_pct,
                        "last_util_pct": util_pct,
                    }
                    state_changed = True
            else:
                prev_peak = float(state[key].get("peak_util_pct", 0.0) or 0.0)
                if util_pct > prev_peak:
                    state[key]["peak_util_pct"] = util_pct
                state[key]["last_util_pct"] = util_pct
                state_changed = True

    # 2. Check existing alerting IPs for recovery (< threshold, or dropped out of active list)
    for key in list(state.keys()):
        row = current_map.get(key)
        util_pct = float(row.get("util_pct", 0.0) or 0.0) if row else 0.0
        active_ports = int(row.get("active_ports", 0) or 0) if row else 0

        if util_pct < threshold_pct:
            entry = state[key]
            nat_ip = entry.get("nat_src_ip", key.split("|")[0])
            router_ip = entry.get("router_ip", key.split("|")[1] if "|" in key else "")
            peak_pct = float(entry.get("peak_util_pct", util_pct) or util_pct)

            sent = _send_discord_embed(
                webhook_url=webhook_url,
                title="✅ Public NAT Port Utilization Recovered (< 80%)",
                description=f"Public NAT IP **{nat_ip}** on router **{router_ip}** has recovered to **{util_pct:.1f}%**.",
                color=3066993,  # Green
                fields=[
                    {"name": "Public NAT IP", "value": f"`{nat_ip}`", "inline": True},
                    {"name": "Router", "value": f"`{router_ip}`", "inline": True},
                    {"name": "Current Utilization", "value": f"**{util_pct:.1f}%**", "inline": True},
                    {"name": "Active Ports", "value": f"{active_ports:,} / 64,512", "inline": True},
                    {"name": "Peak Utilization", "value": f"{peak_pct:.1f}%", "inline": True},
                    {"name": "Triggered At", "value": entry.get("triggered_at", "--"), "inline": True},
                ],
            )
            if sent:
                del state[key]
                state_changed = True

    if state_changed:
        _save_state(state, state_path)


def nat_pool_alert_loop(collector):
    """Background worker checking public NAT IP port utilization every 60s."""
    time.sleep(15)
    while True:
        try:
            evaluate_nat_pool_utilization(collector)
        except Exception as e:
            logger.error(f"Error in NAT pool utilization monitor: {e}", exc_info=True)
        time.sleep(CHECK_INTERVAL_SECONDS)
