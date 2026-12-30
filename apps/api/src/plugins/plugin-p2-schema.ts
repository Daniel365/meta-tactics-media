/**
 * 插件中心 P2 表结构（沙箱/市场/付费生态，规范 §6.2/§6.3/§11/§12/§13）。
 *
 * 只加表、只加列，幂等：storage 迁移 plugin_center_p2_v1 为主路径
 * （迁移前整库备份 + Obsidian 配置/索引计数对账），PluginService
 * onModuleInit 兜底启动顺序，spec 在内存库复用同一份。
 * 既有表（plugin_user_state/knowledge_connectors/balances/ledger）不动结构，
 * plugin_grants 只加列（版本范围/到期/状态/订单）。
 */

export interface PluginP2Db {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: any[]): any[]; get(...p: any[]): any; run(...p: any[]): any };
}

/** P2 全量 DDL（CREATE IF NOT EXISTS，可重复执行） */
export const PLUGIN_P2_DDL = `
CREATE TABLE IF NOT EXISTS plugin_scripts (
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  source_encrypted TEXT NOT NULL,
  source_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id)
);
CREATE TABLE IF NOT EXISTS plugin_data (
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'plugin_data',
  data_key TEXT NOT NULL,
  value_json TEXT NOT NULL DEFAULT 'null',
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id, category, data_key)
);
CREATE TABLE IF NOT EXISTS plugin_violations (
  id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
  actor_owner_type TEXT NOT NULL DEFAULT '', actor_owner_id TEXT NOT NULL DEFAULT '',
  author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plugin_violations_plugin ON plugin_violations(plugin_id, created_at);
CREATE TABLE IF NOT EXISTS plugin_market_listings (
  plugin_id TEXT PRIMARY KEY,
  author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '', author_name TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'other',
  type TEXT NOT NULL DEFAULT 'tool', description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review',
  current_version TEXT NOT NULL DEFAULT '',
  pricing_json TEXT NOT NULL DEFAULT '{}',
  manifest_json TEXT NOT NULL DEFAULT '{}',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  install_count INTEGER NOT NULL DEFAULT 0,
  rating_avg REAL, rating_count INTEGER NOT NULL DEFAULT 0,
  revenue_frozen INTEGER NOT NULL DEFAULT 0,
  violation_count INTEGER NOT NULL DEFAULT 0,
  published_at TEXT, created_at TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plugin_market_status ON plugin_market_listings(status, category, published_at);
CREATE TABLE IF NOT EXISTS plugin_market_versions (
  id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, version TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  script_encrypted TEXT NOT NULL DEFAULT '',
  script_hash TEXT NOT NULL DEFAULT '',
  package_hash TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_review',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  pricing_json TEXT NOT NULL DEFAULT '{}',
  review_note TEXT NOT NULL DEFAULT '',
  submitted_by_owner_type TEXT NOT NULL DEFAULT '', submitted_by_owner_id TEXT NOT NULL DEFAULT '',
  submitted_at TEXT, reviewed_at TEXT, reviewer TEXT NOT NULL DEFAULT '',
  UNIQUE (plugin_id, version)
);
CREATE INDEX IF NOT EXISTS idx_plugin_market_versions_plugin ON plugin_market_versions(plugin_id, status);
CREATE TABLE IF NOT EXISTS plugin_market_installs (
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'installed',
  installed_at TEXT, updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id)
);
CREATE INDEX IF NOT EXISTS idx_plugin_market_installs_plugin ON plugin_market_installs(plugin_id, status);
CREATE TABLE IF NOT EXISTS plugin_market_ratings (
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  rating INTEGER NOT NULL, comment TEXT NOT NULL DEFAULT '',
  created_at TEXT, updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id)
);
CREATE TABLE IF NOT EXISTS plugin_market_reports (
  id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
  reporter_owner_type TEXT NOT NULL DEFAULT '', reporter_owner_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'report',
  reason TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  author_response TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  revenue_frozen INTEGER NOT NULL DEFAULT 0,
  created_at TEXT, updated_at TEXT, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plugin_market_reports_plugin ON plugin_market_reports(plugin_id, status);
CREATE TABLE IF NOT EXISTS plugin_orders (
  id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL DEFAULT '',
  buyer_owner_type TEXT NOT NULL, buyer_owner_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL, version_range TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'buyout',
  price_points INTEGER NOT NULL DEFAULT 0,
  commission_rate REAL NOT NULL DEFAULT 0,
  commission_points INTEGER NOT NULL DEFAULT 0,
  author_points INTEGER NOT NULL DEFAULT 0,
  author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'paid',
  self_purchase INTEGER NOT NULL DEFAULT 0,
  risk_flags_json TEXT NOT NULL DEFAULT '[]',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TEXT, refunded_at TEXT, refund_reason TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_orders_idempotency
  ON plugin_orders(buyer_owner_type, buyer_owner_id, idempotency_key)
  WHERE idempotency_key <> '';
CREATE INDEX IF NOT EXISTS idx_plugin_orders_buyer ON plugin_orders(buyer_owner_type, buyer_owner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plugin_orders_plugin ON plugin_orders(plugin_id, status);
CREATE TABLE IF NOT EXISTS plugin_author_accounts (
  author_owner_type TEXT NOT NULL, author_owner_id TEXT NOT NULL,
  pending_points INTEGER NOT NULL DEFAULT 0,
  settled_points_total INTEGER NOT NULL DEFAULT 0,
  frozen_points INTEGER NOT NULL DEFAULT 0,
  violation_level INTEGER NOT NULL DEFAULT 0,
  market_suspended_until TEXT,
  updated_at TEXT,
  PRIMARY KEY (author_owner_type, author_owner_id)
);
CREATE TABLE IF NOT EXISTS plugin_author_ledger (
  id TEXT PRIMARY KEY,
  author_owner_type TEXT NOT NULL, author_owner_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL DEFAULT '', order_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  delta_pending INTEGER NOT NULL DEFAULT 0,
  pending_after INTEGER NOT NULL DEFAULT 0,
  month TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_author_ledger_idempotency
  ON plugin_author_ledger(idempotency_key) WHERE idempotency_key <> '';
CREATE TABLE IF NOT EXISTS plugin_credit_usage (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  kind TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'charged',
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plugin_credit_usage_owner
  ON plugin_credit_usage(owner_type, owner_user_id, plugin_id, created_at);
CREATE TABLE IF NOT EXISTS plugin_usage_events (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
  author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
  grant_source TEXT NOT NULL DEFAULT '', success INTEGER NOT NULL DEFAULT 1,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plugin_usage_events_plugin ON plugin_usage_events(plugin_id, created_at);
CREATE TABLE IF NOT EXISTS plugin_settlements (
  id TEXT PRIMARY KEY,
  author_owner_type TEXT NOT NULL, author_owner_id TEXT NOT NULL,
  month TEXT NOT NULL, amount_points INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'settled',
  created_at TEXT,
  UNIQUE (author_owner_type, author_owner_id, month)
);
CREATE TABLE IF NOT EXISTS plugin_member_pool_runs (
  id TEXT PRIMARY KEY, month TEXT NOT NULL UNIQUE,
  pool_points INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT
);
`;

/** plugin_grants 加列（授权版本范围/到期/状态/订单，§11.3/§13.2） */
export const PLUGIN_GRANTS_ADD_COLUMNS: Array<[string, string]> = [
  ['version_range', "TEXT NOT NULL DEFAULT ''"],
  ['expires_at', 'TEXT'],
  ['status', "TEXT NOT NULL DEFAULT 'active'"],
  ['order_id', "TEXT NOT NULL DEFAULT ''"],
  ['updated_at', 'TEXT'],
];

/** 幂等建 P2 表 + grants 加列。db 需有 exec/prepare（DatabaseSync 形态）。 */
export function ensurePluginP2Tables(db: PluginP2Db): void {
  db.exec(PLUGIN_P2_DDL);
  try {
    const cols = (db.prepare('PRAGMA table_info(plugin_grants)').all() as any[]).map((c) => c.name);
    if (cols.length) {
      for (const [col, def] of PLUGIN_GRANTS_ADD_COLUMNS) {
        if (!cols.includes(col)) db.exec(`ALTER TABLE plugin_grants ADD COLUMN ${col} ${def}`);
      }
    }
  } catch {
    /* plugin_grants 尚未建（极早期）时由 P1 DDL 先行，下一轮启动补列 */
  }
}
