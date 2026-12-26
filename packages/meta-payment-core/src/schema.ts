/**
 * pay_ 表 DDL（设计 §4）：支付内核/中心侧数据归属。
 *
 * 过渡期落在首个开通项目的库里以 pay_ 前缀隔离（梦媒先行），抽独立服务时整表迁移。
 * 中心只存「钱」的事实，业务项目只存「货」的事实，两边以 biz_order_no + payment_no 对账；
 * 已支付订单只禁用/归档，不物理删。
 *
 * 各项目独立商户主体/独立商户号与 AppID：pay_channels 按 app_code 隔离渠道实例，
 * 同一渠道在三项目各一行、各自开关/沙箱/回调地址，互不覆盖。
 * 商户参数加密存储（config_encrypted，宿主配置中心 AES-256-GCM 口径），明文不落此表。
 *
 * DDL 为 SQLite 方言（现三项目均 SQLite），全部 IF NOT EXISTS 可重复执行。
 * 2026-12-26 契约 1.2 追加 pay_ledger_entries（只追加流水）与
 * checkout_entry_contexts（entry_token 只存哈希）；存量表加列走宿主加法迁移。
 */

export const PAY_TABLE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS pay_channels (
    id               TEXT PRIMARY KEY,
    app_code         TEXT NOT NULL,
    channel          TEXT NOT NULL,
    merchant_ref     TEXT NOT NULL DEFAULT '',
    config_encrypted TEXT,
    enabled          INTEGER NOT NULL DEFAULT 0,
    sandbox          INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    UNIQUE (app_code, channel, merchant_ref)
  )`,
  `CREATE TABLE IF NOT EXISTS pay_payments (
    payment_no       TEXT PRIMARY KEY,
    app_code         TEXT NOT NULL,
    biz_order_no     TEXT NOT NULL,
    channel          TEXT NOT NULL,
    amount_fen       INTEGER NOT NULL CHECK (amount_fen > 0),
    paid_amount_fen  INTEGER,
    status           TEXT NOT NULL DEFAULT 'pending',
    channel_trade_no TEXT,
    subject          TEXT,
    snapshot_hash    TEXT,
    idempotency_key  TEXT NOT NULL UNIQUE,
    expire_at        TEXT,
    paid_at          TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pay_payments_biz
     ON pay_payments (app_code, biz_order_no, created_at)`,
  // 渠道交易号唯一：回调重复投递/查单补单防重复入账的数据库兜底
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_payments_channel_trade
     ON pay_payments (channel, channel_trade_no)
     WHERE channel_trade_no IS NOT NULL AND channel_trade_no <> ''`,
  `CREATE TABLE IF NOT EXISTS pay_refunds (
    refund_no         TEXT PRIMARY KEY,
    payment_no        TEXT NOT NULL REFERENCES pay_payments (payment_no),
    app_code          TEXT NOT NULL,
    biz_order_no      TEXT NOT NULL,
    channel           TEXT NOT NULL,
    amount_fen        INTEGER NOT NULL CHECK (amount_fen > 0),
    status            TEXT NOT NULL DEFAULT 'pending',
    reason            TEXT,
    operator          TEXT,
    channel_refund_id TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pay_refunds_payment
     ON pay_refunds (payment_no, created_at)`,
  // direction: channel_notify=渠道回调原文(脱敏) / outbound_event=向业务项目投递的 outbox / query=查单留痕
  `CREATE TABLE IF NOT EXISTS pay_events (
    id              TEXT PRIMARY KEY,
    app_code        TEXT,
    biz_order_no    TEXT,
    payment_no      TEXT,
    channel         TEXT,
    event_type      TEXT NOT NULL,
    direction       TEXT NOT NULL DEFAULT 'channel_notify',
    payload         TEXT,
    verified        INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT,
    retry_count     INTEGER NOT NULL DEFAULT 0,
    next_retry_at   TEXT,
    created_at      TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pay_events_biz
     ON pay_events (biz_order_no, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_pay_events_outbox
     ON pay_events (direction, delivery_status, next_retry_at)`,
  // 只追加流水账本：状态变更与流水同事务；写错用 reversal 冲正，不改行不删行。
  // mock 流水照常记录供验收，收入统计默认排除（channel='mock'）。
  `CREATE TABLE IF NOT EXISTS pay_ledger_entries (
    ledger_entry_id TEXT PRIMARY KEY,
    app_code        TEXT NOT NULL,
    biz_order_no    TEXT NOT NULL,
    payment_no      TEXT NOT NULL,
    refund_no       TEXT,
    entry_type      TEXT NOT NULL,
    direction       TEXT NOT NULL DEFAULT 'none',
    amount_fen      INTEGER NOT NULL DEFAULT 0,
    fee_amount_fen  INTEGER,
    currency        TEXT NOT NULL DEFAULT 'CNY',
    channel         TEXT NOT NULL,
    checkout_kind   TEXT,
    presentation    TEXT,
    channel_trade_no TEXT,
    status_before   TEXT,
    status_after    TEXT,
    source          TEXT NOT NULL DEFAULT 'system',
    request_id      TEXT,
    operator        TEXT,
    occurred_at     TEXT NOT NULL,
    recorded_at     TEXT NOT NULL,
    remark          TEXT,
    reversal_of     TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pay_ledger_app_time
     ON pay_ledger_entries (app_code, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_pay_ledger_payment
     ON pay_ledger_entries (payment_no)`,
  `CREATE INDEX IF NOT EXISTS idx_pay_ledger_biz
     ON pay_ledger_entries (biz_order_no)`,
  `CREATE INDEX IF NOT EXISTS idx_pay_ledger_channel_trade
     ON pay_ledger_entries (channel, channel_trade_no)`,
  `CREATE INDEX IF NOT EXISTS idx_pay_ledger_type_time
     ON pay_ledger_entries (entry_type, occurred_at)`,
  // 同一支付事实只记一笔 payment_paid：回调重复/查单竞态靠唯一约束挡重复入账
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_ledger_paid_once
     ON pay_ledger_entries (payment_no)
     WHERE entry_type = 'payment_paid'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_ledger_refund_once
     ON pay_ledger_entries (refund_no)
     WHERE entry_type = 'refund_succeeded' AND refund_no IS NOT NULL`,
  // entry_token 服务端签发、只存哈希；订单只快照派生后的 entry_source
  `CREATE TABLE IF NOT EXISTS checkout_entry_contexts (
    token_hash   TEXT PRIMARY KEY,
    app_code     TEXT NOT NULL,
    entry_source TEXT NOT NULL,
    intent_type  TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id   TEXT NOT NULL,
    user_id      TEXT,
    guest_id     TEXT,
    session_id_hash TEXT,
    expires_at   TEXT NOT NULL,
    created_at   TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_checkout_entry_expires
     ON checkout_entry_contexts (expires_at)`,
  `CREATE TABLE IF NOT EXISTS pay_reconciliations (
    id          TEXT PRIMARY KEY,
    app_code    TEXT NOT NULL,
    channel     TEXT NOT NULL,
    batch_date  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    total_count INTEGER NOT NULL DEFAULT 0,
    diff_count  INTEGER NOT NULL DEFAULT 0,
    detail      TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    UNIQUE (app_code, channel, batch_date)
  )`,
];

/** 全部 DDL 拼成一段 SQL，宿主 exec 一次建齐（幂等） */
export const PAY_SCHEMA_SQL = PAY_TABLE_DDL.join(';\n') + ';\n';

export const PAY_TABLE_NAMES = [
  'pay_channels',
  'pay_payments',
  'pay_refunds',
  'pay_events',
  'pay_reconciliations',
  'pay_ledger_entries',
  'checkout_entry_contexts',
] as const;
