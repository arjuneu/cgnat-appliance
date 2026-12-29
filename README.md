# 🛡️ Antigravity CGNAT & IPv6 IPFIX AI Threat Shield Platform

An enterprise-grade, dual-stack network defense, lawful interception, and CGNAT/IPv6 intelligence platform designed for Internet Service Providers (ISPs), telcos, and carrier networks. Integrates real-time **IPv4 CGNAT & IPv6 IPFIX** aggregation in **ClickHouse**, contextual **Google Gemini AI reasoning**, and multi-vendor edge firewall mitigation (**MikroTik RouterOS**, **Juniper Junos**, and more).

---

## 🚀 Key Architecture & Features

```
 ┌──────────────────────────────┐      ┌──────────────────────┐      ┌──────────────────────┐
 │  IPFIX Collector (UDP 2055) │ ──►  │  Vector Pipeline     │ ──►  │ ClickHouse Columnar  │
 │  IPv4 CGNAT + IPv6 IPFIX     │      │  Filter + 5 GB Disk  │      │  (ZSTD(3) + TTL)     │
 └──────────────────────────────┘      └──────────────────────┘      └──────────┬───────────┘
                                                                                │
                                          ┌─────────────────────────────────────┤
                                          ▼                                     ▼
                       ┌──────────────────────────────────┐  ┌──────────────────────────────────┐
                       │   Unified Dual-Stack Web Console │  │     Google Gemini AI Shield      │
                       │   Live Logs · Forensics · ASN    │  │  Multi-Vendor Fleet Dispatcher   │
                       └──────────────────────────────────┘  └──────────────────────────────────┘
```

### ⚡ Dual-Stack IPv4 + IPv6 Highlights
* **Unified IPv4 CGNAT & IPv6 IPFIX Pipeline**: Single shared **UDP `2055`** IPFIX collector feeding **Vector** (with noise filtering and 5 GB disk buffers) into separate **ClickHouse** tables (`nat_logs.translations` and `nat_logs.connections_v6`) with `ZSTD(3)` compression and configurable TTL (default **90 days**).
* **Unified Web Console (No Separate UI)**: Native `IPv4` / `IPv6` toggles inside existing views with zero visual bloat:
  * **Server & Telemetry Health**: Combined EPS & active routers, per-family IPv4/IPv6 breakdowns, 2-color stacked protocol bars, and an **IPv4 vs IPv6 Comparison** summary.
  * **Live Logs**: Real-time `IPv4` / `IPv6` flow viewer with color-coded protocol badges (`TCP`, `UDP`, `ICMP`), click-to-filter, and whole-second timestamps.
  * **Private Pool & Heavy Subscribers**: Top 10 / Top 100 IPv4 private IPs and IPv6 `/64` subscribers, plus **Top 10 / Top 100 Destinations** with prefix aggregation (`/24` IPv4, `/48` IPv6 defaults, plus `Auto`) and cached **Team Cymru ASN** resolution.
  * **Auto-Detect Forensics Exporter**: Automatically detects IPv6 (`:`) in input filters, preserves **millisecond timestamps** for lawful interception queries, and exports CSV (up to 50,000 rows).
* **Auto-Detected ClickHouse Compatibility**: Installer automatically detects CPU `avx2` support and pins ClickHouse LTS on older CPUs (e.g. Xeon E5 v2).

### 🧠 Threat Shield & Operations
* **Contextual AI Threat Classifier**: Uses Google Gemini LLMs to evaluate candidate destination clusters with rich traffic vectors (host saturation %, distinct port variance, flows-per-subscriber), distinguishing legitimate CDNs (Google, Apple, Cloudflare, Akamai) from abusive botnet sweeps and DDoS reflection attacks.
* **Multi-Vendor Router Fleet (`router_sync`)**: Generalized driver architecture supporting MikroTik RouterOS and Juniper Junos with extensible adapters for Cisco and Huawei.
* **Managed Router Targeting**: Automatically confines active AI scans and automated mitigations to configured routers, eliminating unmanaged cross-router leaks while maintaining full forensic visibility across all streaming gateways.
* **Zero-SSH Local Cache Deduplication**: Sub-millisecond candidate filtering prevents redundant SSH polling, protecting edge router control planes from CPU overload.
* **3-Mode Enforcement Scope**:
  * 🌐 **All Fleet Routers**: Autonomous AS-wide perimeter defense.
  * 🎯 **Originating Router Only**: Keeps individual edge gateway firewall tables isolated and lean.
  * ⚡ **Smart Hybrid Mode**: Local scans stay on the originating router; massive `/24` sweeps and volumetric floods trigger fleet-wide mitigation.
* **AI Key Vault with Failover**: Encrypted multi-key vault supporting hot key rotation, priority ordering, and automatic quota failover across Gemini API keys.
* **Dual Theme Modern Web Console**: Light and Dark mode UI, interactive "+ Block" modal with TTL timeouts, lawful interception search, and Discord operations alerting.

---

## 🛠️ Quickstart & Deployment

### Option A: Automated Interactive Installer (Debian 12 LXC — Recommended)
Spins up a complete dual-stack server (ClickHouse, Vector, `logrotate`, Python `venv`, and `nat-ai-agent.service`) on a fresh **Debian 12** container:

```bash
apt-get update && apt-get install -y git
git clone https://github.com/arjuneu/cgnat-appliance.git /opt/nat-ai-agent
cd /opt/nat-ai-agent
chmod +x deploy/install.sh
sudo ./deploy/install.sh
```

Prompts for logging mode (`dual` / `v4` / `v6`), timezone, IPFIX UDP port, ClickHouse retention days, ClickHouse build (`auto` / `lts` / `latest`), and optional ISP-specific exclusions.

For non-interactive / automated installs:
```bash
sudo ./deploy/install.sh --yes
```
See [`deploy/README.md`](deploy/README.md) and `./deploy/install.sh --help` for all options and environment overrides.

### Option B: Manual Installation
#### 1. Requirements
* Linux (Debian 12+ / Ubuntu 22.04+ recommended)
* Python 3.10+
* ClickHouse Server 23+ (or LTS 25.8 on non-AVX2 CPUs)
* Vector (for high-speed Syslog/IPFIX ingestion)

#### 2. Setup
```bash
git clone https://github.com/arjuneu/cgnat-appliance.git
cd cgnat-appliance

python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
cp data/routers.example.json data/routers.json
```

#### 3. Running the Service
```bash
# Start backend API & Web UI (default port 8088)
python3 main.py

# Or manage via systemd
sudo cp deploy/nat-ai-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nat-ai-agent
```

#### 4. Background Sync Services (Optional Threat Shield)
* `nat-ai-threat-sync.timer`: 15-minute real-time threat classifier and firewall sync.
* `nat-daily-threat-sync.timer`: Nightly 03:00 deep scan and subnet consolidation.

---

## 🖥️ Web GUI Access

Once the service is running, open the console in your browser:

```text
http://<server-ip>:8088/
```

* **Default credentials** (auto-created on first launch):
  * **Username:** `admin`
  * **Password:** `admin`
  * > **Security note:** Change the default `admin` password immediately after first login.
* **Available roles:** `admin`, `operator`, `viewer`
* **Remote access without exposing port `8088`:**
  ```bash
  ssh -L 8088:127.0.0.1:8088 root@<server-ip>
  ```
  Then open `http://localhost:8088/` in your local browser.
* For production deployments, place the web console behind an HTTPS reverse proxy (e.g. Nginx/Caddy) and restrict port `8088` to management VLANs.

---

## 📜 License
Licensed under the [Apache License, Version 2.0](LICENSE).
