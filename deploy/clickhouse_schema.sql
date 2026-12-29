CREATE DATABASE IF NOT EXISTS nat_logs;

CREATE TABLE IF NOT EXISTS nat_logs.translations
(
    `timestamp` DateTime64(3, 'Asia/Kathmandu') CODEC(Delta(8), ZSTD(3)),
    `router_ip` IPv4 CODEC(ZSTD(3)),
    `src_ip` IPv4 CODEC(ZSTD(3)),
    `src_port` UInt16 CODEC(ZSTD(3)),
    `nat_src_ip` IPv4 CODEC(ZSTD(3)),
    `nat_src_port` UInt16 CODEC(ZSTD(3)),
    `dst_ip` IPv4 CODEC(ZSTD(3)),
    `dst_port` UInt16 CODEC(ZSTD(3)),
    `protocol` LowCardinality(String) CODEC(ZSTD(3))
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (toDate(timestamp), router_ip, nat_src_ip, nat_src_port, src_ip, dst_ip, dst_port)
TTL toDateTime(timestamp) + toIntervalDay(90)
SETTINGS index_granularity = 8192;

CREATE TABLE IF NOT EXISTS nat_logs.connections_v6
(
    `timestamp` DateTime64(3, 'Asia/Kathmandu') CODEC(Delta(8), ZSTD(3)),
    `router_ip` IPv4 CODEC(ZSTD(3)),
    `src_ip` IPv6 CODEC(ZSTD(3)),
    `src_port` UInt16 CODEC(ZSTD(3)),
    `dst_ip` IPv6 CODEC(ZSTD(3)),
    `dst_port` UInt16 CODEC(ZSTD(3)),
    `protocol` LowCardinality(String) CODEC(ZSTD(3))
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(timestamp)
ORDER BY (toDate(timestamp), router_ip, src_ip, dst_ip, dst_port)
TTL toDateTime(timestamp) + toIntervalDay(90)
SETTINGS index_granularity = 8192;
