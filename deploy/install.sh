#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo ./deploy/install.sh" >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_DIR="${APP_DIR}/deploy"

# Defaults (can be overridden by env vars or interactive prompts)
NON_INTERACTIVE=0
MODE="${MODE:-dual}"
TZ_NAME="${TZ_NAME:-Asia/Kathmandu}"
IPFIX_PORT="${IPFIX_PORT:-2055}"
TTL_DAYS="${TTL_DAYS:-90}"
CH_MODE="${CH_MODE:-auto}" # auto | lts | latest
CH_LTS_VERSION="${CH_LTS_VERSION:-25.8.33.6}"
VECTOR_VERSION="${VECTOR_VERSION:-0.64.0}"
EXTRA_V6_CIDRS="${EXTRA_V6_CIDRS:-}"
IGNORE_V4_DNS="${IGNORE_V4_DNS:-}"
IGNORE_V4_NAT_PREFIX="${IGNORE_V4_NAT_PREFIX:-}"

for arg in "$@"; do
  case "$arg" in
    -y|--yes|--non-interactive)
      NON_INTERACTIVE=1
      ;;
    -h|--help)
      cat <<'EOF'
Usage: sudo ./deploy/install.sh [OPTIONS]

Options:
  -y, --yes, --non-interactive  Skip prompts and use defaults / env vars
  -h, --help                    Show this help message

Environment overrides:
  MODE=dual|v4|v6               Logging mode (default: dual)
  TZ_NAME=Asia/Kathmandu        Timezone (default: Asia/Kathmandu)
  IPFIX_PORT=2055               UDP port for nfacctd (default: 2055)
  TTL_DAYS=90                   ClickHouse retention in days (default: 90)
  CH_MODE=auto|lts|latest       ClickHouse build selection (default: auto)
  CH_LTS_VERSION=25.8.33.6      Pinned LTS version when using lts/non-AVX2
  VECTOR_VERSION=0.64.0         Vector .deb version from GitHub releases
  EXTRA_V6_CIDRS="a::/64,b::/64" Extra IPv6 noise CIDRs to drop
  IGNORE_V4_DNS="1.2.3.4,5.6.7.8" IPv4 DNS dst IPs to drop
  IGNORE_V4_NAT_PREFIX="198.51.100." IPv4 nat_src_ip prefix to drop
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --help)" >&2
      exit 1
      ;;
  esac
done

HAS_AVX2=0
if grep -qw avx2 /proc/cpuinfo; then
  HAS_AVX2=1
fi

prompt_default() {
  local var_name="$1"
  local label="$2"
  local default_val="$3"
  local input=""
  if [ -n "$default_val" ]; then
    read -r -p "${label} [${default_val}]: " input || true
  else
    read -r -p "${label} [blank=none]: " input || true
  fi
  if [ -z "$input" ]; then
    input="$default_val"
  fi
  printf -v "$var_name" '%s' "$input"
}

if [ "$NON_INTERACTIVE" -eq 0 ] && [ -t 0 ]; then
  echo "============================================================"
  echo "  CGNAT & IPv6 IPFIX Log Server - Interactive Installer"
  echo "============================================================"
  echo
  echo "Select logging mode:"
  echo "  1) Dual-stack (IPv4 CGNAT + IPv6 IPFIX) [default]"
  echo "  2) IPv4 CGNAT only"
  echo "  3) IPv6 IPFIX only"
  read -r -p "Choice [1]: " mode_choice || true
  case "${mode_choice:-1}" in
    1) MODE="dual" ;;
    2) MODE="v4" ;;
    3) MODE="v6" ;;
    *) echo "Invalid choice, using dual-stack."; MODE="dual" ;;
  esac

  prompt_default TZ_NAME "Timezone" "$TZ_NAME"
  prompt_default IPFIX_PORT "IPFIX UDP port" "$IPFIX_PORT"
  prompt_default TTL_DAYS "ClickHouse log retention (days)" "$TTL_DAYS"

  echo
  if [ "$HAS_AVX2" -eq 1 ]; then
    echo "CPU AVX2 detected -> default ClickHouse: latest stable"
  else
    echo "CPU lacks AVX2 -> default ClickHouse: pinned LTS ${CH_LTS_VERSION}"
  fi
  echo "  1) Auto (recommended) [default]"
  echo "  2) Pinned LTS (${CH_LTS_VERSION})"
  echo "  3) Latest stable"
  read -r -p "ClickHouse build [1]: " ch_choice || true
  case "${ch_choice:-1}" in
    1) CH_MODE="auto" ;;
    2) CH_MODE="lts" ;;
    3) CH_MODE="latest" ;;
    *) CH_MODE="auto" ;;
  esac

  echo
  echo "Optional ISP-specific exclusions (press Enter to skip):"
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    prompt_default EXTRA_V6_CIDRS "Extra IPv6 noise CIDRs (comma-separated, e.g. 2001:db8::/64)" "$EXTRA_V6_CIDRS"
  fi
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    prompt_default IGNORE_V4_DNS "IPv4 DNS destination IPs to ignore (comma-separated, e.g. 192.0.2.53,198.51.100.53)" "$IGNORE_V4_DNS"
    prompt_default IGNORE_V4_NAT_PREFIX "IPv4 internal NAT IP prefix to ignore (e.g. 198.51.100.)" "$IGNORE_V4_NAT_PREFIX"
  fi

  echo
  echo "------------------------------------------------------------"
  echo "  Summary"
  echo "------------------------------------------------------------"
  echo "  Mode:               ${MODE}"
  echo "  Timezone:           ${TZ_NAME}"
  echo "  IPFIX UDP port:     ${IPFIX_PORT}"
  echo "  Retention (TTL):    ${TTL_DAYS} days"
  echo "  ClickHouse build:   ${CH_MODE} (AVX2=${HAS_AVX2})"
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    echo "  Extra IPv6 CIDRs:   ${EXTRA_V6_CIDRS:-<none>}"
  fi
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    echo "  Ignore IPv4 DNS:    ${IGNORE_V4_DNS:-<none>}"
    echo "  Ignore NAT prefix:  ${IGNORE_V4_NAT_PREFIX:-<none>}"
  fi
  echo "------------------------------------------------------------"
  read -r -p "Proceed with installation? [Y/n]: " confirm || true
  case "${confirm:-Y}" in
    y|Y|yes|YES) ;;
    *) echo "Aborted."; exit 0 ;;
  esac
fi

# Validate numeric inputs
case "$MODE" in dual|v4|v6) ;; *) echo "Invalid MODE: $MODE" >&2; exit 1 ;; esac
[[ "$IPFIX_PORT" =~ ^[0-9]+$ ]] || { echo "Invalid IPFIX_PORT: $IPFIX_PORT" >&2; exit 1; }
[[ "$TTL_DAYS" =~ ^[0-9]+$ ]] || { echo "Invalid TTL_DAYS: $TTL_DAYS" >&2; exit 1; }

USE_CH_LTS=0
if [ "$CH_MODE" = "lts" ] || { [ "$CH_MODE" = "auto" ] && [ "$HAS_AVX2" -eq 0 ]; }; then
  USE_CH_LTS=1
fi

echo "==> [1/7] Setting timezone (${TZ_NAME}) and base packages"
ln -snf "/usr/share/zoneinfo/${TZ_NAME}" /etc/localtime
echo "${TZ_NAME}" > /etc/timezone
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl gnupg ca-certificates git python3 python3-venv python3-pip pmacct logrotate openssl

echo "==> [2/7] Installing ClickHouse"
if ! command -v clickhouse-server >/dev/null 2>&1; then
  mkdir -p /etc/apt/keyrings
  curl -fsSL 'https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key' \
    | gpg --dearmor -o /etc/apt/keyrings/clickhouse-keyring.gpg
  echo "deb [signed-by=/etc/apt/keyrings/clickhouse-keyring.gpg] https://packages.clickhouse.com/deb stable main" \
    > /etc/apt/sources.list.d/clickhouse.list
  apt-get update -qq
  if [ "$USE_CH_LTS" -eq 1 ]; then
    echo "Installing pinned ClickHouse LTS ${CH_LTS_VERSION}"
    apt-get install -y -qq --allow-downgrades \
      "clickhouse-common-static=${CH_LTS_VERSION}" \
      "clickhouse-server=${CH_LTS_VERSION}" \
      "clickhouse-client=${CH_LTS_VERSION}"
    apt-mark hold clickhouse-common-static clickhouse-server clickhouse-client
  else
    apt-get install -y -qq clickhouse-server clickhouse-client
  fi
fi

mkdir -p /etc/clickhouse-server/config.d
cat > /etc/clickhouse-server/config.d/timezone.xml <<EOF
<clickhouse>
    <timezone>${TZ_NAME}</timezone>
</clickhouse>
EOF
chown clickhouse:clickhouse /etc/clickhouse-server/config.d/timezone.xml
systemctl enable --now clickhouse-server

echo "==> Waiting for ClickHouse HTTP (8123)..."
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8123/ping >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "==> Creating ClickHouse schema (TTL ${TTL_DAYS} days)"
clickhouse-client --query "CREATE DATABASE IF NOT EXISTS nat_logs"
if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
  clickhouse-client --query "CREATE TABLE IF NOT EXISTS nat_logs.translations (
    timestamp DateTime64(3, '${TZ_NAME}') CODEC(Delta(8), ZSTD(3)),
    router_ip IPv4 CODEC(ZSTD(3)),
    src_ip IPv4 CODEC(ZSTD(3)),
    src_port UInt16 CODEC(ZSTD(3)),
    nat_src_ip IPv4 CODEC(ZSTD(3)),
    nat_src_port UInt16 CODEC(ZSTD(3)),
    dst_ip IPv4 CODEC(ZSTD(3)),
    dst_port UInt16 CODEC(ZSTD(3)),
    protocol LowCardinality(String) CODEC(ZSTD(3))
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(timestamp)
  ORDER BY (toDate(timestamp), router_ip, nat_src_ip, nat_src_port, src_ip, dst_ip, dst_port)
  TTL toDateTime(timestamp) + toIntervalDay(${TTL_DAYS})
  SETTINGS index_granularity = 8192"
fi
if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
  clickhouse-client --query "CREATE TABLE IF NOT EXISTS nat_logs.connections_v6 (
    timestamp DateTime64(3, '${TZ_NAME}') CODEC(Delta(8), ZSTD(3)),
    router_ip IPv4 CODEC(ZSTD(3)),
    src_ip IPv6 CODEC(ZSTD(3)),
    src_port UInt16 CODEC(ZSTD(3)),
    dst_ip IPv6 CODEC(ZSTD(3)),
    dst_port UInt16 CODEC(ZSTD(3)),
    protocol LowCardinality(String) CODEC(ZSTD(3))
  ) ENGINE = MergeTree
  PARTITION BY toYYYYMM(timestamp)
  ORDER BY (toDate(timestamp), router_ip, src_ip, dst_ip, dst_port)
  TTL toDateTime(timestamp) + toIntervalDay(${TTL_DAYS})
  SETTINGS index_granularity = 8192"
fi

echo "==> [3/7] Installing Vector (${VECTOR_VERSION})"
if ! command -v vector >/dev/null 2>&1; then
  TMP_DEB="$(mktemp /tmp/vector-XXXXXX.deb)"
  curl -fsSL -o "${TMP_DEB}" \
    "https://github.com/vectordotdev/vector/releases/download/v${VECTOR_VERSION}/vector_${VECTOR_VERSION}-1_amd64.deb"
  dpkg -i "${TMP_DEB}" || apt-get install -f -y -qq
  rm -f "${TMP_DEB}"
fi

echo "==> [4/7] Configuring nfacctd (UDP ${IPFIX_PORT}, mode=${MODE}) and logrotate"
mkdir -p /var/log/nat
PLUGINS_LINE="print[v6], print[cgnat]"
if [ "$MODE" = "v4" ]; then
  PLUGINS_LINE="print[cgnat]"
elif [ "$MODE" = "v6" ]; then
  PLUGINS_LINE="print[v6]"
fi

{
  cat <<EOF
daemonize: true
pidfile: /var/run/nfacctd.pid
syslog: daemon

nfacctd_ip: 0.0.0.0
nfacctd_port: ${IPFIX_PORT}
nfacctd_time_new: true
nfacctd_pro_rating: false
nfacctd_renormalize: false

plugin_buffer_size: 102400
plugin_pipe_size: 10240000

plugins: ${PLUGINS_LINE}
EOF
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    cat <<'EOF'

aggregate[v6]: peer_src_ip, src_host, dst_host, src_port, dst_port, proto
print_refresh_time[v6]: 5
print_output[v6]: csv
print_output_file[v6]: /var/log/nat/ipv6.csv
print_output_file_append[v6]: true
print_markers[v6]: false
print_cache_entries[v6]: 99991
EOF
    touch /var/log/nat/ipv6.csv
  fi
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    cat <<'EOF'

aggregate[cgnat]: peer_src_ip, src_host, dst_host, src_port, dst_port, proto, post_nat_src_host, post_nat_src_port
print_refresh_time[cgnat]: 5
print_output[cgnat]: csv
print_output_file[cgnat]: /var/log/nat/nat.csv
print_output_file_append[cgnat]: true
print_markers[cgnat]: false
print_cache_entries[cgnat]: 99991
EOF
    touch /var/log/nat/nat.csv
  fi
} > /etc/pmacct/nfacctd.conf

cp "${DEPLOY_DIR}/logrotate-pmacct" /etc/logrotate.d/pmacct
systemctl enable --now nfacctd

echo "==> [5/7] Generating /etc/vector/vector.yaml"
NOISE_V6_BLOCK='        "fe80::/10",
        "ff00::/8",
        "fc00::/7",
        "::/128",
        "::1/128"'
if [ -n "$EXTRA_V6_CIDRS" ]; then
  IFS=',' read -r -a cidr_arr <<< "$EXTRA_V6_CIDRS"
  for c in "${cidr_arr[@]}"; do
    c="$(echo "$c" | xargs)"
    [ -n "$c" ] && NOISE_V6_BLOCK+=$',\n'"        \"${c}\""
  done
fi

DNS_V4_CONDITION='priv_err != null || is_dst_priv == true'
if [ -n "$IGNORE_V4_DNS" ]; then
  IFS=',' read -r -a dns_arr <<< "$IGNORE_V4_DNS"
  for d in "${dns_arr[@]}"; do
    d="$(echo "$d" | xargs)"
    [ -n "$d" ] && DNS_V4_CONDITION+=" || dst_ip_str == \"${d}\""
  done
fi

NAT_PREFIX_BLOCK=""
if [ -n "$IGNORE_V4_NAT_PREFIX" ]; then
  NAT_PREFIX_BLOCK="      if starts_with(nat_src_ip_str, \"${IGNORE_V4_NAT_PREFIX}\") {
        abort
      }"
fi

{
  cat <<'EOF'
data_dir: /var/lib/vector

api:
  enabled: true
  address: 127.0.0.1:8686

sources:
EOF
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    cat <<'EOF'
  ipfix_v6_nfacctd:
    type: file
    include:
      - /var/log/nat/ipv6.csv
    read_from: end
    data_dir: /var/lib/vector
EOF
  fi
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    cat <<'EOF'
  ipfix_v4_nfacctd:
    type: file
    include:
      - /var/log/nat/nat.csv
    read_from: end
    data_dir: /var/lib/vector
EOF
  fi

  echo ""
  echo "transforms:"
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    cat <<EOF
  parse_ipfix_v6_csv:
    type: remap
    inputs:
      - ipfix_v6_nfacctd
    source: |
      msg = string!(.message)
      parts = split(msg, ",")
      if length(parts) < 8 {
        abort
      }
      if parts[0] == "PEER_SRC_IP" {
        abort
      }

      router_ip_str = strip_whitespace(string(parts[0]) ?? "")
      src_ip_str = strip_whitespace(string(parts[1]) ?? "")
      dst_ip_str = strip_whitespace(string(parts[2]) ?? "")
      src_port_int = to_int(strip_whitespace(string(parts[3]) ?? "0")) ?? 0
      dst_port_int = to_int(strip_whitespace(string(parts[4]) ?? "0")) ?? 0
      proto_raw = strip_whitespace(string(parts[5]) ?? "unknown")

      if !contains(src_ip_str, ":") || !contains(dst_ip_str, ":") {
        abort
      }

      noise_cidrs = [
${NOISE_V6_BLOCK}
      ]

      src_noise, src_err = ip_cidr_contains(noise_cidrs, src_ip_str)
      dst_noise, dst_err = ip_cidr_contains(noise_cidrs, dst_ip_str)
      if src_err != null || dst_err != null || src_noise == true || dst_noise == true {
        abort
      }

      .timestamp = to_unix_timestamp(now(), unit: "milliseconds")
      .router_ip = router_ip_str
      .src_ip = src_ip_str
      .dst_ip = dst_ip_str
      .src_port = src_port_int
      .dst_port = dst_port_int
      .protocol = upcase(proto_raw)
EOF
  fi

  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    cat <<EOF
  parse_ipfix_v4_csv:
    type: remap
    inputs:
      - ipfix_v4_nfacctd
    source: |
      msg = string!(.message)
      parts = split(msg, ",")
      if length(parts) < 8 {
        abort
      }
      if parts[0] == "PEER_SRC_IP" {
        abort
      }

      router_ip_str = strip_whitespace(string(parts[0]) ?? "")
      src_ip_str = strip_whitespace(string(parts[1]) ?? "")
      dst_ip_str = strip_whitespace(string(parts[2]) ?? "")
      src_port_int = to_int(strip_whitespace(string(parts[3]) ?? "0")) ?? 0
      dst_port_int = to_int(strip_whitespace(string(parts[4]) ?? "0")) ?? 0
      proto_raw = strip_whitespace(string(parts[5]) ?? "unknown")
      nat_src_ip_str = strip_whitespace(string(parts[6]) ?? "")
      nat_src_port_int = to_int(strip_whitespace(string(parts[7]) ?? "0")) ?? 0

      if contains(src_ip_str, ":") || contains(dst_ip_str, ":") || contains(nat_src_ip_str, ":") {
        abort
      }
      if src_ip_str == "0.0.0.0" || dst_ip_str == "0.0.0.0" || nat_src_ip_str == "" {
        abort
      }
${NAT_PREFIX_BLOCK}
      private_v4 = ["10.0.0.0/8", "192.168.0.0/16", "172.16.0.0/12", "100.64.0.0/10"]
      is_dst_priv, priv_err = ip_cidr_contains(private_v4, dst_ip_str)
      if ${DNS_V4_CONDITION} {
        abort
      }

      if nat_src_ip_str == src_ip_str || nat_src_port_int == 0 {
        abort
      }

      .timestamp = to_unix_timestamp(now(), unit: "milliseconds")
      .router_ip = router_ip_str
      .src_ip = src_ip_str
      .src_port = src_port_int
      .nat_src_ip = nat_src_ip_str
      .nat_src_port = nat_src_port_int
      .dst_ip = dst_ip_str
      .dst_port = dst_port_int
      .protocol = upcase(proto_raw)
EOF
  fi

  echo ""
  echo "sinks:"
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v6" ]; then
    cat <<'EOF'
  clickhouse_v6_out:
    type: clickhouse
    inputs:
      - parse_ipfix_v6_csv
    endpoint: http://127.0.0.1:8123
    database: nat_logs
    table: connections_v6
    skip_unknown_fields: true
    auth:
      strategy: basic
      user: default
      password: ""
    buffer:
      type: disk
      max_size: 5368709120
    batch:
      max_events: 50000
      timeout_secs: 2
EOF
  fi
  if [ "$MODE" = "dual" ] || [ "$MODE" = "v4" ]; then
    cat <<'EOF'
  clickhouse_v4_out:
    type: clickhouse
    inputs:
      - parse_ipfix_v4_csv
    endpoint: http://127.0.0.1:8123
    database: nat_logs
    table: translations
    skip_unknown_fields: true
    auth:
      strategy: basic
      user: default
      password: ""
    buffer:
      type: disk
      max_size: 5368709120
    batch:
      max_events: 50000
      timeout_secs: 2
EOF
  fi
} > /etc/vector/vector.yaml

mkdir -p /var/lib/vector /etc/systemd/system/vector.service.d
cp "${DEPLOY_DIR}/vector-after-clickhouse.conf" /etc/systemd/system/vector.service.d/after-clickhouse.conf
if id -u vector >/dev/null 2>&1; then
  chown -R vector:vector /var/lib/vector
  su -s /bin/sh vector -c '/usr/bin/vector validate'
else
  /usr/bin/vector validate
fi
systemctl daemon-reload
systemctl enable --now vector

echo "==> [6/7] Setting up Python venv and nat-ai-agent service"
if [ ! -f /etc/nat-ai-agent.env ]; then
  SECRET_KEY="$(openssl rand -hex 32)"
  printf 'NAT_AI_SECRET_KEY=%s\n' "${SECRET_KEY}" > /etc/nat-ai-agent.env
  chmod 600 /etc/nat-ai-agent.env
fi

mkdir -p "${APP_DIR}/data"
if [ ! -d "${APP_DIR}/venv" ]; then
  python3 -m venv "${APP_DIR}/venv"
fi
"${APP_DIR}/venv/bin/pip" install -q --upgrade pip
"${APP_DIR}/venv/bin/pip" install -q -r "${APP_DIR}/requirements.txt"

cp "${DEPLOY_DIR}/nat-ai-agent.service" /etc/systemd/system/nat-ai-agent.service
systemctl daemon-reload
systemctl enable --now nat-ai-agent

echo "==> [7/7] Verifying services"
sleep 3
for svc in clickhouse-server nfacctd vector nat-ai-agent; do
  printf "  %-20s %s\n" "${svc}" "$(systemctl is-active "${svc}")"
done
echo "Done. Web UI should be available on http://<container-ip>:8088/"
