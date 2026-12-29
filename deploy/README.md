# Dual-Stack CGNAT & IPv6 IPFIX Deployment (Debian 12 LXC)

Reproducible installer for a fresh **Debian 12 (bookworm)** container running:
- **ClickHouse** (`nat_logs.translations` and/or `nat_logs.connections_v6`, configurable TTL, `ZSTD(3)`)
- **IPFIX Collector** (shared UDP port, default `2055`)
- **Vector** (file tail + noise filtering + ClickHouse sinks with 5 GB disk buffers)
- **nat-ai-agent** (FastAPI web UI on port `8088`)

## Interactive Install (Recommended)

```bash
apt-get update && apt-get install -y git
git clone https://github.com/arjuneu/cgnat-appliance.git /opt/nat-ai-agent
cd /opt/nat-ai-agent
chmod +x deploy/install.sh
sudo ./deploy/install.sh
```

Prompts for mode (`dual` / `v4` / `v6`), timezone, IPFIX UDP port, ClickHouse retention days, ClickHouse build (`auto` / `lts` / `latest`), and optional ISP-specific IPv6 CIDRs / IPv4 DNS IPs / internal NAT prefix.

## Non-Interactive Install (Automation)

```bash
sudo ./deploy/install.sh --yes
```

Override defaults via environment variables:

```bash
MODE=dual TZ_NAME=Asia/Kathmandu IPFIX_PORT=2055 TTL_DAYS=90   EXTRA_V6_CIDRS="2001:db8::/64,2001:db8:1::/64"   IGNORE_V4_DNS="192.0.2.53,198.51.100.53"   IGNORE_V4_NAT_PREFIX="198.51.100."   sudo -E ./deploy/install.sh --yes
```

Run `./deploy/install.sh --help` to see all options.

## Web GUI Access

- **URL:** `http://<container-ip>:8088/`
- **Default login:** `admin` / `admin` *(change immediately after first login)*
- **Roles:** `admin`, `operator`, `viewer`
