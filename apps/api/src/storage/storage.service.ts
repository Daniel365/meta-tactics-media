import { Injectable, OnModuleDestroy, OnModuleInit, Logger } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dropLegacyTables } from './drop-legacy-tables';
import { ensurePluginP2Tables } from '../plugins/plugin-p2-schema';

/** 全量建表 DDL（导出供自检/迁移脚本在内存库上复用同一份 schema） */
export const SCHEMA = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  password_hash TEXT,
  name TEXT,
  wechat_openid TEXT,
  status TEXT DEFAULT 'active',
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT,
  track TEXT,
  theme TEXT,
  owner_id TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  role TEXT
);

CREATE TABLE IF NOT EXISTS profiles (
  workspace_id TEXT PRIMARY KEY,
  configured INTEGER DEFAULT 0,
  days INTEGER DEFAULT 7,
  exclude TEXT DEFAULT '[]',
  keywords TEXT DEFAULT '[]',
  minimum INTEGER DEFAULT 1000,
  requirements TEXT DEFAULT '',
  theme TEXT DEFAULT 'plum',
  track TEXT DEFAULT 'AI自媒体',
  x_accounts TEXT DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS editorial_profiles (
  workspace_id TEXT PRIMARY KEY,
  account_id TEXT DEFAULT '',
  revision TEXT DEFAULT '',
  positioning TEXT DEFAULT '',
  conversion TEXT DEFAULT '',
  audience TEXT DEFAULT '',
  goals TEXT DEFAULT '',
  voice TEXT DEFAULT '',
  cta TEXT DEFAULT '',
  limits TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS balances (
  user_id TEXT PRIMARY KEY,
  credits INTEGER DEFAULT 0,
  member_sku TEXT,
  member_expires_at TEXT,
  frozen_credits INTEGER DEFAULT 0,
  total_topup INTEGER DEFAULT 0,
  total_spent INTEGER DEFAULT 0,
  member_started_at TEXT
);

CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  workspace_id TEXT,
  kind TEXT,
  reference TEXT,
  label TEXT,
  delta INTEGER,
  balance_after INTEGER,
  created_at TEXT,
  snapshot_json TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS products (
  sku TEXT PRIMARY KEY,
  kind TEXT,
  label TEXT,
  amount_fen INTEGER,
  credits INTEGER,
  days INTEGER,
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  badge TEXT DEFAULT '',
  highlight INTEGER DEFAULT 0,
  original_amount_fen INTEGER,
  description TEXT DEFAULT ''
);

-- 订单：支付事实源。source 区分会员/积分/兑换/后台赠送/活动，
-- type 区分正常单/补录单/赠送单；商品与邀请人在建单时快照锁定，
-- 事后改套餐/规则不影响存量订单。状态机：
-- pending -> paid -> refunding -> refunded/partial_refunded；pending -> closed/failed
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  sku TEXT,
  amount_fen INTEGER,
  credits INTEGER,
  status TEXT,
  created_at TEXT,
  paid_at TEXT,
  order_no TEXT,
  source TEXT DEFAULT 'credits_topup',
  type TEXT DEFAULT 'normal',
  channel TEXT,
  channel_trade_no TEXT,
  payable_fen INTEGER,
  paid_fen INTEGER,
  discount_fen INTEGER DEFAULT 0,
  refund_fen INTEGER DEFAULT 0,
  inviter_id TEXT,
  snapshot_json TEXT DEFAULT '{}',
  workspace_id TEXT,
  closed_at TEXT,
  expires_at TEXT,
  fulfilled_at TEXT,
  app_code TEXT DEFAULT 'metadream',
  intent_type TEXT DEFAULT 'product_sku',
  entry_source TEXT DEFAULT 'unknown',
  acquisition_source TEXT DEFAULT 'unknown',
  checkout_kind TEXT,
  presentation TEXT,
  payment_no TEXT,
  snapshot_version INTEGER DEFAULT 2
);
CREATE INDEX IF NOT EXISTS idx_orders_user_status ON orders(user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS referral_codes (
  code TEXT PRIMARY KEY,
  user_id TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY,
  inviter_id TEXT,
  invitee_id TEXT,
  bound_at TEXT,
  first_paid_at TEXT,
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS commissions (
  id TEXT PRIMARY KEY,
  referral_id TEXT,
  order_id TEXT,
  inviter_id TEXT,
  amount_fen INTEGER,
  rate REAL,
  status TEXT,
  frozen_until TEXT,
  settled_at TEXT,
  created_at TEXT,
  settled_amount_fen INTEGER DEFAULT 0,
  settlement_batch_id TEXT,
  reversed_by TEXT,
  rule_snapshot_json TEXT DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_commissions_inviter_status ON commissions(inviter_id, status);
CREATE INDEX IF NOT EXISTS idx_commissions_order ON commissions(order_id);
CREATE INDEX IF NOT EXISTS idx_referrals_invitee ON referrals(invitee_id);

-- 动态配置中心：运行时参数（支付商户、返佣比例、域名、开关等）后台维护、热生效。
-- 敏感值 AES-256-GCM 加密存 value（enc:v1: 前缀），主密钥只在启动 env。
CREATE TABLE IF NOT EXISTS system_configs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  encrypted INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'string',
  component TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS system_config_versions (
  id TEXT PRIMARY KEY,
  config_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  old_value TEXT,
  new_value TEXT,
  encrypted INTEGER NOT NULL DEFAULT 0,
  reason TEXT DEFAULT '',
  updated_by TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_scv_key_version ON system_config_versions(config_key, version DESC);

-- 管理员体系：与前台用户分离。RBAC 菜单表模型（目录/菜单/按钮/接口一表，
-- permission 路径式标识支持通配），角色勾选菜单组装权限。
CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role_code TEXT NOT NULL DEFAULT 'operator',
  status TEXT NOT NULL DEFAULT 'active',
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS admin_roles (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS admin_menus (
  id TEXT PRIMARY KEY,
  parent_id TEXT DEFAULT '',
  type INTEGER NOT NULL DEFAULT 2,
  name TEXT NOT NULL,
  path TEXT DEFAULT '',
  permission TEXT DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS admin_role_menus (
  role_code TEXT NOT NULL,
  menu_id TEXT NOT NULL,
  PRIMARY KEY (role_code, menu_id)
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  sid TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT,
  action TEXT,
  target TEXT,
  detail TEXT DEFAULT '',
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_logs(created_at DESC);

-- 支付事件日志：回调/查单原始报文（脱敏截断），对账与排障用
CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  order_no TEXT,
  channel TEXT,
  event_type TEXT,
  payload TEXT DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(order_no, created_at DESC);

-- 会员开通/续费历史
CREATE TABLE IF NOT EXISTS membership_history (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  sku TEXT,
  order_id TEXT,
  started_at TEXT,
  expires_at TEXT,
  source TEXT DEFAULT 'order',
  created_at TEXT
);

-- 后台管理第二批：权益模板/版本/绑定、扣分表、兑换码、结算批次、
-- meta-tactics-gateway 网关资产缓存与场景映射、用户资产审核。
-- 权益模板是可复用定义，product_benefits 决定挂到哪个商品，
-- 发布时把模板+绑定快照进 benefit_template_versions，可回滚。
CREATE TABLE IF NOT EXISTS benefit_templates (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT,
  type TEXT,
  value_kind TEXT,
  config_json TEXT DEFAULT '{}',
  enabled INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS benefit_template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT,
  version INTEGER,
  config_json TEXT DEFAULT '{}',
  published_by TEXT,
  published_at TEXT,
  note TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_benefit_versions_template ON benefit_template_versions(template_id, version DESC);
CREATE TABLE IF NOT EXISTS product_benefits (
  product_sku TEXT,
  benefit_id TEXT,
  sort_order INTEGER DEFAULT 0,
  PRIMARY KEY (product_sku, benefit_id)
);
-- 扣分表：后台可维护的功能单价（积分），与 api/common/pricing.ts 现价对齐种子；
-- formula_json 描述计价公式（固定/按块/按条封顶等），pricing 接入时以此为准。
CREATE TABLE IF NOT EXISTS feature_prices (
  feature_key TEXT PRIMARY KEY,
  label TEXT,
  base_price INTEGER DEFAULT 0,
  member_price INTEGER,
  unit TEXT DEFAULT '次',
  formula_json TEXT DEFAULT '{}',
  refund_on_fail INTEGER DEFAULT 1,
  show_in_table INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS coupon_batches (
  id TEXT PRIMARY KEY,
  name TEXT,
  type TEXT,
  value INTEGER DEFAULT 0,
  total_count INTEGER DEFAULT 0,
  used_count INTEGER DEFAULT 0,
  valid_from TEXT,
  valid_to TEXT,
  status TEXT DEFAULT 'active',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY,
  batch_id TEXT,
  code TEXT UNIQUE,
  status TEXT DEFAULT 'unused',
  user_id TEXT,
  used_at TEXT,
  expires_at TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_coupons_batch_status ON coupons(batch_id, status);
-- 佣金结算批次：汇总 available 佣金锁定（commissions.settlement_batch_id），
-- 审批后打款标记 settled；period 为结算期如 2026-12。
CREATE TABLE IF NOT EXISTS settlement_batches (
  id TEXT PRIMARY KEY,
  period TEXT,
  total_fen INTEGER DEFAULT 0,
  commission_count INTEGER DEFAULT 0,
  status TEXT DEFAULT 'pending_approval',
  approved_by TEXT,
  paid_at TEXT,
  payout_method TEXT,
  payout_ref TEXT,
  created_by TEXT,
  created_at TEXT
);
-- meta-tactics-gateway 资产目录缓存：同步 /v1/models、/v1/voices、
-- /v1/digital-humans 落表，kind=model/voice/digital_human。
CREATE TABLE IF NOT EXISTS gateway_assets (
  id TEXT PRIMARY KEY,
  kind TEXT,
  external_id TEXT,
  name TEXT,
  provider TEXT,
  capabilities_json TEXT DEFAULT '{}',
  status TEXT DEFAULT 'active',
  synced_at TEXT,
  -- 网关衔接：multiplier 旗舰判定（>=2 扣分×档位系数）、cost_hint_fen 内部成本提示（分）、
  -- basic 非会员基础库标记、preview_url/meta_json 音色与数字人扩展字段、stale_since 目录消失时间
  multiplier REAL DEFAULT 1,
  cost_hint_fen INTEGER,
  basic INTEGER DEFAULT 0,
  preview_url TEXT,
  meta_json TEXT DEFAULT '{}',
  stale_since TEXT,
  UNIQUE(kind, external_id)
);
-- 网关目录同步状态：每端点 ETag/版本，304 增量不更新
CREATE TABLE IF NOT EXISTS gateway_sync_state (
  endpoint TEXT PRIMARY KEY,
  kind TEXT,
  etag TEXT,
  version TEXT,
  generated_at TEXT,
  last_checked_at TEXT,
  last_synced_at TEXT,
  last_status TEXT,
  last_error TEXT,
  item_count INTEGER DEFAULT 0
);
-- 月额度：数字人分钟 / TTS 字数按月（UTC YYYY-MM）累计，reservations 按任务幂等扣/退
CREATE TABLE IF NOT EXISTS quota_usage (
  user_id TEXT,
  quota_key TEXT,
  period TEXT,
  used INTEGER DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (user_id, quota_key, period)
);
CREATE TABLE IF NOT EXISTS quota_reservations (
  reference TEXT,
  quota_key TEXT,
  user_id TEXT,
  period TEXT,
  amount INTEGER DEFAULT 0,
  status TEXT DEFAULT 'charged',
  label TEXT DEFAULT '',
  created_at TEXT,
  updated_at TEXT,
  PRIMARY KEY (reference, quota_key)
);
CREATE INDEX IF NOT EXISTS idx_gateway_assets_kind ON gateway_assets(kind, status);
-- 场景到网关资产的映射：writing/cover/production/tts 等场景的默认资产、
-- 允许清单与场景定价，后台维护，运行时选模型/音色/数字人时读取。
CREATE TABLE IF NOT EXISTS gateway_scene_mappings (
  scene TEXT PRIMARY KEY,
  asset_kind TEXT,
  default_external_id TEXT,
  allowlist_json TEXT DEFAULT '[]',
  pricing_json TEXT DEFAULT '{}',
  updated_at TEXT,
  -- 模型档位系数覆盖：NULL = 按资产 multiplier 推导（>=2 为 2，否则 1），后台可改
  tier_coefficient REAL
);
-- 用户自有资产（形象/音色等）：owner 上传后待审核，consent_json 存授权同意记录，
-- review_json 存审核动作/原因/审核人。
CREATE TABLE IF NOT EXISTS user_assets (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  kind TEXT,
  name TEXT,
  file_refs_json TEXT DEFAULT '[]',
  status TEXT DEFAULT 'pending',
  consent_json TEXT DEFAULT '{}',
  review_json TEXT DEFAULT '{}',
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_assets_status ON user_assets(status, kind);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  platform TEXT,
  title TEXT,
  author TEXT,
  url TEXT,
  kind TEXT,
  fans INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  published_at TEXT,
  fulltext TEXT,
  -- 定位：选题池 = 全部 sources；素材库 = saved=1 子集。saved_at/saved_from 记录加入素材库的时间与入口
  saved INTEGER DEFAULT 0,
  saved_at TEXT,
  saved_from TEXT,
  created_at TEXT,
  cover_url TEXT,
  aweme_id TEXT,
  -- 真实互动指标。NULL = 平台没回传该字段，绝不能当 0 参与判定
  -- （选题卡的「数据分析 · 部分指标待补」就是靠这些 NULL 算出来的）
  collects INTEGER,
  comments INTEGER,
  shares INTEGER,
  plays INTEGER,
  -- 视频时长（秒，可带小数）。采集入库直接存，不再只靠 video_intel 按 aweme_id 回查
  duration REAL,
  -- 库内精选（星标）：只对素材库内条目有意义，置顶排序 P1 再做；与 saved（是否在素材库）语义分开
  library_favorite INTEGER DEFAULT 0,
  -- 平台内容统一模型（规划 §2）：形态入库即定，摘要与正文分开，作者/指标真源
  form TEXT,
  digest TEXT,
  author_id TEXT,
  author_avatar_url TEXT,
  author_verified INTEGER,
  reads INTEGER,
  watch INTEGER,
  video_url TEXT,
  topics_json TEXT,
  blocks_json TEXT,
  completeness_json TEXT,
  body_source TEXT,
  manual_paste_at TEXT
);

-- 选题卡的「文案分析 / 选题拆解」结果。
-- 单独成表而不是往 sources 上堆列：同一条素材可以按不同切口反复拆解，
-- 一份正文对应多份分析，列存不下，也没法留历史。
CREATE TABLE IF NOT EXISTS source_analyses (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  source_id TEXT,
  kind TEXT,
  payload TEXT,
  model TEXT,
  credits INTEGER DEFAULT 0,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_source_analyses_source ON source_analyses(workspace_id, source_id, kind);

-- 图文/长文的配图。单独成表而不是往 sources 上堆一列 JSON：
-- 一条公众号长文可能十几张图，详情页要按正文顺序渲染、要能单张走代理，
-- 列存既不好排序也不好按需取。position 就是正文里出现的顺序。
CREATE TABLE IF NOT EXISTS source_images (
  id TEXT PRIMARY KEY,
  source_id TEXT,
  url TEXT,
  position INTEGER DEFAULT 0,
  created_at TEXT,
  width INTEGER,
  height INTEGER,
  original_url TEXT
);

CREATE INDEX IF NOT EXISTS idx_source_images_source ON source_images(source_id, position);

-- 导入素材的流水账（docs/INTAKE_AND_ANGLES_PRD.md §3.6）。
-- 为什么不并进 sources：记录要能表达「还没入库 / 转写失败」这类中间态，
-- 而 sources 行一写就是一条真实素材。两笔账分开记，失败重试才不会在素材库里留垃圾。
-- 正文不在这里：全文的唯一归属是 sources.fulltext，这里只存字数与状态。
CREATE TABLE IF NOT EXISTS intake_records (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  kind          TEXT NOT NULL,            -- url | text | file | media
  source_id     TEXT,                     -- 落库后的 sources.id（可能为空：仅记录未入库）
  platform      TEXT,
  title         TEXT,
  origin_url    TEXT,
  status        TEXT NOT NULL,            -- pending | running | success | partial | failed
  chars         INTEGER DEFAULT 0,
  job_id        TEXT,
  error         TEXT,
  engine        TEXT,                     -- direct | faster-whisper | metadata-fallback | manual
  partial       INTEGER DEFAULT 0,
  created_at    TEXT,
  updated_at    TEXT
);
-- 列表固定按工作台 + 时间倒序翻页，索引跟着这个顺序建
CREATE INDEX IF NOT EXISTS idx_intake_ws ON intake_records(workspace_id, created_at DESC);

-- 统一流水线：内容域收口为两张表（详见 docs/PIPELINE_REDESIGN.md §3）。
-- 主表一行 = 一条内容线从选题到复盘的全部字段；标量高频字段单独成列，阶段产物用 JSON 列。
CREATE TABLE IF NOT EXISTS content_threads (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  source_id     TEXT DEFAULT '',
  source_origin TEXT DEFAULT 'manual',
  parent_id     TEXT DEFAULT '',
  title         TEXT DEFAULT '',
  body          TEXT DEFAULT '',
  mode          TEXT DEFAULT 'original',
  revision      TEXT DEFAULT '',
  status        TEXT DEFAULT 'draft',
  script        TEXT DEFAULT '',
  writing_variants TEXT DEFAULT '[]',
  video         TEXT DEFAULT '{}',
  cover         TEXT DEFAULT '{}',
  repurpose     TEXT DEFAULT '[]',
  publish       TEXT DEFAULT '{}',
  review        TEXT DEFAULT '[]',
  archived_at   TEXT DEFAULT '',
  deleted_at    TEXT DEFAULT '',
  created_at    TEXT,
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_ct_ws ON content_threads(workspace_id, updated_at);

-- 进度表一行 = 一条线 × 一个阶段（最多 7 行/线，段集跟随 stage_enabled）。
-- 真相是主表产物字段 + 磁盘文件，本表只是物化投影，由 recomputeProgress() 独占写入。
CREATE TABLE IF NOT EXISTS content_progress (
  content_id   TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  stage        TEXT NOT NULL,
  state        TEXT NOT NULL DEFAULT 'todo',
  evidence     TEXT DEFAULT '',
  blocker      TEXT DEFAULT '',
  checks       TEXT DEFAULT '[]',
  job_id       TEXT DEFAULT '',
  skipped      INTEGER DEFAULT 0,
  stale        INTEGER DEFAULT 0,
  updated_at   TEXT,
  PRIMARY KEY (content_id, stage)
);
CREATE INDEX IF NOT EXISTS idx_cp_scan ON content_progress(workspace_id, state, stage);

-- 成稿草稿跨设备同步（B5）：表单状态 JSON，按线一条，条件 upsert 取较新
CREATE TABLE IF NOT EXISTS content_drafts (
  content_id   TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cd_ws ON content_drafts(workspace_id);

-- 稿件版本快照（#11）：一行 = 某条线某次保存的标题/正文，历史抽屉按线查。
-- 写入在 content.repository 的 insertContent/updateContent（去重、保留最近 50 版）。
CREATE TABLE IF NOT EXISTS content_versions (
  id           TEXT PRIMARY KEY,
  content_id   TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  version_no   INTEGER NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'draft',
  label        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cv_content ON content_versions(content_id, version_no DESC);
CREATE INDEX IF NOT EXISTS idx_cv_ws ON content_versions(workspace_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  type TEXT,
  status TEXT,
  credits INTEGER DEFAULT 0,
  refunded INTEGER DEFAULT 0,
  error TEXT,
  payload TEXT,
  result TEXT,
  created_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS review_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  platform TEXT,
  handle TEXT,
  followers INTEGER DEFAULT 0,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT,
  body TEXT,
  level TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  label TEXT,
  email TEXT,
  max_uses INTEGER,
  used INTEGER DEFAULT 0,
  expires_days INTEGER,
  revoked INTEGER DEFAULT 0,
  created_at TEXT
);

-- 工作台级规则：一个工作台 = 一套工具台，所有步骤的规则存在这里
CREATE TABLE IF NOT EXISTS workspace_settings (
  workspace_id TEXT PRIMARY KEY,
  template TEXT DEFAULT 'general',
  stage_enabled TEXT DEFAULT '{}',
  collect_rules TEXT DEFAULT '{}',
  writing_rules TEXT DEFAULT '{}',
  cover_rules TEXT DEFAULT '{}',
  repurpose_rules TEXT DEFAULT '{}',
  review_rules TEXT DEFAULT '{}',
  display_rules TEXT DEFAULT '{}',
  model_config TEXT DEFAULT '{}',
  platform_config TEXT DEFAULT '{}',
  generation_models TEXT DEFAULT '{}',
  tts_voice TEXT DEFAULT '',
  digital_human TEXT DEFAULT '',
  pipeline_focus TEXT DEFAULT '',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS ip_materials (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  title TEXT,
  content TEXT,
  filename TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS video_intel (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  aweme_id TEXT,
  source TEXT,
  account_id TEXT,
  account_name TEXT,
  keyword TEXT,
  category TEXT,
  url TEXT,
  cover_url TEXT,
  video_url TEXT,
  title TEXT,
  author_nickname TEXT,
  author_unique_id TEXT,
  author_sec_uid TEXT,
  author_avatar_url TEXT,
  author_followers INTEGER DEFAULT 0,
  plays INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  collects INTEGER DEFAULT 0,
  duration INTEGER,
  hashtags TEXT DEFAULT '[]',
  status TEXT DEFAULT 'new',
  summary TEXT,
  breakdown TEXT,
  fetched_at TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_video_intel_ws ON video_intel(workspace_id, source);
CREATE UNIQUE INDEX IF NOT EXISTS idx_video_intel_aweme ON video_intel(workspace_id, aweme_id);

-- 资源模块：链接解析记录 + 去水印原片下载记录（文件落在 data/resources/）
CREATE TABLE IF NOT EXISTS resource_resolves (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  url TEXT,
  platform TEXT,
  title TEXT,
  author TEXT,
  cover_url TEXT,
  duration INTEGER,
  video_url TEXT,
  payload TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_resource_resolves_ws ON resource_resolves(workspace_id, created_at);

CREATE TABLE IF NOT EXISTS resource_downloads (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  url TEXT,
  platform TEXT,
  title TEXT,
  author TEXT,
  cover_url TEXT,
  duration INTEGER,
  aweme_id TEXT,
  quality TEXT,
  video_url TEXT,
  file_path TEXT,
  bytes INTEGER DEFAULT 0,
  status TEXT DEFAULT 'queued',
  progress INTEGER DEFAULT 0,
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_resource_downloads_ws ON resource_downloads(workspace_id, created_at);

-- 采集花费：付费通道按次计费，必须能按天核对，否则出了事只能看供应商账单
CREATE TABLE IF NOT EXISTS collect_spend (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  channel TEXT NOT NULL,
  scene TEXT NOT NULL,
  cost REAL DEFAULT 0,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_collect_spend_day ON collect_spend(day, channel);

-- 采集批次（热点分析 P1 图7）：collect 完成写一行，近 N 批趋势/漏斗的唯一真相源。
-- 字段全下划线；channel_summary 存 per_platform/errors/cache 等明细 JSON，
-- 成本只进库供运维核对，分析接口不向创作者展示金额。
CREATE TABLE IF NOT EXISTS collect_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'rules',
  trigger TEXT NOT NULL DEFAULT 'manual',
  fetched INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  filtered_exclude INTEGER NOT NULL DEFAULT 0,
  filtered_min_likes INTEGER NOT NULL DEFAULT 0,
  filtered_min_reads INTEGER NOT NULL DEFAULT 0,
  filtered_days INTEGER NOT NULL DEFAULT 0,
  filtered_unavailable INTEGER NOT NULL DEFAULT 0,
  degraded INTEGER NOT NULL DEFAULT 0,
  channel_summary TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_collect_runs_ws_finished ON collect_runs(workspace_id, finished_at DESC);

CREATE TABLE IF NOT EXISTS video_intel_keywords (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  keyword TEXT,
  category TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS video_intel_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  name TEXT,
  url TEXT,
  external_uid TEXT,
  followers INTEGER DEFAULT 0,
  note TEXT,
  last_fetched_at TEXT,
  created_at TEXT,
  -- 七点 P1 对标监控扩表（字段全下划线）：platform 不再靠 note 前缀猜
  platform TEXT DEFAULT 'douyin',
  avatar_url TEXT,
  source TEXT DEFAULT 'manual',
  status TEXT DEFAULT 'active',
  sync_interval_hours INTEGER DEFAULT 24,
  last_synced_at TEXT,
  next_sync_at TEXT,
  last_sync_job_id TEXT,
  last_error TEXT,
  updated_at TEXT
);

-- 七点 P1：系统推荐候选（选题作者聚合，四类理由；确认才进监控表，忽略不再推）
CREATE TABLE IF NOT EXISTS benchmark_candidates (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  author_id TEXT,
  name TEXT NOT NULL,
  avatar_url TEXT,
  follower_count INTEGER,
  reason_codes_json TEXT NOT NULL DEFAULT '[]',
  reasons_json TEXT NOT NULL DEFAULT '[]',
  work_count INTEGER NOT NULL DEFAULT 0,
  recent_30d_count INTEGER NOT NULL DEFAULT 0,
  best_likes INTEGER,
  median_likes INTEGER,
  low_fans_hits INTEGER NOT NULL DEFAULT 0,
  sample_title TEXT,
  sample_url TEXT,
  last_published_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  generated_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_benchmark_candidates_ws ON benchmark_candidates(workspace_id, status);

-- 七点 P1 快照埋点：自己池子每日一行（总量/平台构成/主题构成），积累后才有真趋势
CREATE TABLE IF NOT EXISTS pool_daily_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  day TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  by_platform_json TEXT NOT NULL DEFAULT '{}',
  by_keyword_json TEXT NOT NULL DEFAULT '{}',
  low_fans_count INTEGER NOT NULL DEFAULT 0,
  taken_at TEXT NOT NULL,
  UNIQUE(workspace_id, day)
);

-- 对标账号每日快照（已知样本口径：粉丝/作品数/点赞中位，抖音公众号不假装新采）
CREATE TABLE IF NOT EXISTS benchmark_account_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  follower_count INTEGER,
  work_count INTEGER NOT NULL DEFAULT 0,
  median_likes INTEGER,
  best_likes INTEGER,
  taken_at TEXT NOT NULL,
  UNIQUE(account_id, day)
);

-- 素材指标快照埋点：同一素材同一天一行，NULL 保持 NULL 不假零
CREATE TABLE IF NOT EXISTS source_metric_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  platform TEXT,
  day TEXT NOT NULL,
  likes INTEGER,
  collects INTEGER,
  comments INTEGER,
  reads INTEGER,
  plays INTEGER,
  taken_at TEXT NOT NULL,
  UNIQUE(source_id, day)
);
CREATE INDEX IF NOT EXISTS idx_source_metric_snapshots_ws ON source_metric_snapshots(workspace_id, day);

-- 七点 P2 跨平台同人：同名只作疑似提示，人工确认才合并；拒绝/拆分后不再反复提示（可恢复提示）
CREATE TABLE IF NOT EXISTS benchmark_identity_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  members_json TEXT NOT NULL DEFAULT '[]',
  excluded_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, name_key)
);
CREATE INDEX IF NOT EXISTS idx_benchmark_identity_ws ON benchmark_identity_links(workspace_id, status);

-- 拆解进流水线留痕：按来源作品标识键控复用已建流水线，来源可回查
CREATE TABLE IF NOT EXISTS benchmark_report_handoffs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  angle_index INTEGER NOT NULL,
  source_work_key TEXT,
  angle TEXT NOT NULL,
  evidence TEXT,
  source_url TEXT,
  target TEXT NOT NULL DEFAULT 'writing',
  thread_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id, account_id, angle_index, target)
);
CREATE INDEX IF NOT EXISTS idx_benchmark_handoffs_ws ON benchmark_report_handoffs(workspace_id, account_id);

CREATE TABLE IF NOT EXISTS video_intel_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  status TEXT,
  source TEXT,
  result TEXT,
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);

-- 技能：原先是进程内存 Map，重启即回到内置三条，用户装的/改的启停全丢。
-- body 存 SKILL.md 正文，供「命中即注入」使用（渐进披露第二层）。
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT,
  description TEXT,
  source TEXT,
  owner TEXT,
  repo TEXT,
  ref TEXT,
  subdir TEXT,
  enabled INTEGER DEFAULT 0,
  sha256 TEXT,
  installed_at TEXT,
  manifest_path TEXT,
  body TEXT,
  imported_at TEXT,
  file_name TEXT,
  size_bytes INTEGER
);

-- 技能 × 环节 的挂载关系，一个技能可挂多个环节
CREATE TABLE IF NOT EXISTS skill_mounts (
  skill_id TEXT,
  surface TEXT,
  enabled INTEGER DEFAULT 1,
  PRIMARY KEY (skill_id, surface)
);

-- 违禁词规则：内置词库随代码走，用户/运营可在此追加自定义规则（workspace_id 为空即全局）
CREATE TABLE IF NOT EXISTS compliance_rules (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  category TEXT,
  level TEXT,
  pattern TEXT,
  is_regex INTEGER DEFAULT 0,
  flags TEXT,
  suggestion TEXT,
  platforms TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TEXT
);

-- 检测记录：便于复盘「这条稿子当时命中了什么」
CREATE TABLE IF NOT EXISTS compliance_checks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  content_id TEXT,
  text_len INTEGER,
  hit_count INTEGER,
  block_count INTEGER,
  warn_count INTEGER,
  platforms TEXT,
  result TEXT,
  created_at TEXT
);

-- 模型中心：一张表收口内置 / 自备 Key / 本地桥接三种来源
CREATE TABLE IF NOT EXISTS llm_models (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'builtin',
  kind TEXT NOT NULL DEFAULT 'text',
  provider TEXT NOT NULL DEFAULT '',
  endpoint TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  secret_ref TEXT NOT NULL DEFAULT '',
  capabilities TEXT NOT NULL DEFAULT '{}',
  credit_multiplier REAL NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- 桥接失败后的降级策略：'none' 不降级（默认，避免数据静默出境）/ 'builtin' 回落内置
  fallback TEXT NOT NULL DEFAULT 'none',
  workspace_id TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  -- 所属模型分组（llm_model_groups.key）；'' = 未分组（预置 / 手建 / BYOK）
  group_key TEXT NOT NULL DEFAULT '',
  -- 归属：platform=平台供给；user=用户自加；admin=管理员个人（owner_user_id 存 admin_users.id，两边互不可见）
  owner_type TEXT NOT NULL DEFAULT 'platform',
  owner_user_id TEXT NOT NULL DEFAULT '',
  instance_id TEXT NOT NULL DEFAULT '',
  created_at TEXT,
  updated_at TEXT
);
-- owner unique index created in migrate after addColumn
CREATE INDEX IF NOT EXISTS idx_llm_models_kind ON llm_models(kind, enabled);

-- 模型分组：一个本地引擎（Codex CLI / OpenCode / Pi …）接入后形成的组。
-- 组是生命周期单元：建组 / 同步 / 移除 / 本地 agent 模式关闭删组都是整组一个动作。
-- 详见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md
CREATE TABLE IF NOT EXISTS llm_model_groups (
  id           TEXT PRIMARY KEY,
  key          TEXT NOT NULL,
  label        TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'local-engine',
  provider     TEXT NOT NULL DEFAULT '',
  plugin_id    TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL DEFAULT '',
  owner_type   TEXT NOT NULL DEFAULT 'platform',
  owner_user_id TEXT NOT NULL DEFAULT '',
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT,
  updated_at   TEXT
);
-- owner unique index created in migrate after addColumn

-- 用户供应商实例（我的模型卡片）：一张卡 = 一把密钥 + 一组模型 + 高级设置；桥接组仍在 llm_model_groups
CREATE TABLE IF NOT EXISTS llm_provider_instances (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL DEFAULT 'user',
  owner_user_id TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'byok',
  template_slug TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  endpoint TEXT NOT NULL DEFAULT '',
  secret_ref TEXT NOT NULL DEFAULT '',
  advanced_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'enabled',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_llm_provider_instances_owner ON llm_provider_instances(owner_user_id, kind);

-- 断开展示偏好快照：重接按快照恢复展示集
CREATE TABLE IF NOT EXISTS user_engine_prefs (
  owner_type TEXT NOT NULL DEFAULT 'user',
  owner_user_id TEXT NOT NULL,
  engine_id TEXT NOT NULL,
  shown_model_ids TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, engine_id)
);

-- 用户插件接入状态（插件目录全局只读，接入开关/config 按用户）
-- P0：config_version 配置版本、permissions_json 授权开关、installed_at 安装时间；
-- 无行=未安装（存量用户迁移 plugin_center_p0_v1 回填保现状后收紧语义）
CREATE TABLE IF NOT EXISTS plugin_user_state (
  owner_type TEXT NOT NULL DEFAULT 'user',
  owner_user_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config TEXT NOT NULL DEFAULT '{}',
  config_version INTEGER NOT NULL DEFAULT 1,
  permissions_json TEXT NOT NULL DEFAULT '{}',
  installed_at TEXT,
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id)
);

-- 音色中心：目前只有 macos say 一个引擎，一条记录 = 一个 say -v 可用的音色名。
-- key 存的是**完整音色名**：带语言限定的要写全（'Eddy (中文（中国大陆）)'），
-- 裸 'Eddy' 会落到 de_DE 只合成出 0.016s 空音频。
CREATE TABLE IF NOT EXISTS tts_voices (
  id              TEXT PRIMARY KEY,
  key             TEXT NOT NULL,
  label           TEXT NOT NULL,
  engine          TEXT NOT NULL DEFAULT 'say',
  locale          TEXT NOT NULL DEFAULT 'zh_CN',
  gender          TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  enabled         INTEGER NOT NULL DEFAULT 1,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  workspace_id    TEXT NOT NULL DEFAULT '',
  source          TEXT NOT NULL DEFAULT 'builtin-seed',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE(workspace_id, key)
);
CREATE INDEX IF NOT EXISTS idx_tts_voices_kind ON tts_voices(enabled, sort_order);

-- 登录会话：cookie 写了 30 天，会话本身也必须活这么久。
-- 之前放内存 Map，dev 每次编译重启 API 就把所有人踢下线（cookie 还在、sid 却已失效），
-- 表现为「没一会就跳登录页」。落库后重启不再丢会话。
-- expires_at 存 ISO 时间，取会话时顺手清过期行。
CREATE TABLE IF NOT EXISTS sessions (
  sid         TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

-- 数字人档案：形象图 + 绑定音色 + 驱动 + 授权确认。
-- consent 是硬门槛：没勾授权（0）的形象不允许出片，接口层直接 400。
-- image_name 只是落盘文件名，真实路径 data/digital-human/<workspace_id>/<image_name>，
-- 库里不存绝对路径，换机器/换目录不用改数据。
CREATE TABLE IF NOT EXISTS digital_humans (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL DEFAULT '',
  name            TEXT NOT NULL,
  gender          TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  image_name      TEXT NOT NULL DEFAULT '',
  image_w         INTEGER NOT NULL DEFAULT 0,
  image_h         INTEGER NOT NULL DEFAULT 0,
  voice_key       TEXT NOT NULL DEFAULT '',
  driver          TEXT NOT NULL DEFAULT 'local',
  consent         INTEGER NOT NULL DEFAULT 0,
  consent_note    TEXT NOT NULL DEFAULT '',
  consent_at      TEXT NOT NULL DEFAULT '',
  enabled         INTEGER NOT NULL DEFAULT 1,
  is_default      INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  source          TEXT NOT NULL DEFAULT 'manual',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE(workspace_id, name)
);
CREATE INDEX IF NOT EXISTS idx_digital_humans_ws ON digital_humans(workspace_id, sort_order);

-- 密钥：AES-256-GCM 加密落库，明文只在解密后的调用瞬间存在
CREATE TABLE IF NOT EXISTS llm_secrets (
  id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  created_at TEXT,
  owner_type TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS plugin_engine_state (
  owner_type TEXT NOT NULL DEFAULT 'user',
  owner_user_id TEXT NOT NULL DEFAULT '',
  plugin_id TEXT NOT NULL,
  engine_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_user_id, plugin_id, engine_id)
);

-- 场景路由：哪个环节用哪个模型。global 也是这里的普通一行，不是硬编码兜底
CREATE TABLE IF NOT EXISTS llm_scene_routes (
  owner_type TEXT NOT NULL DEFAULT 'platform',
  owner_id TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL DEFAULT '',
  surface TEXT NOT NULL,
  kind TEXT NOT NULL,
  model_key TEXT NOT NULL,
  updated_at TEXT,
  PRIMARY KEY (owner_type, owner_id, workspace_id, surface, kind)
);
`;

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export const DEMO_USER_ID = 'u_demo_wechat';
export const DEMO_WORKSPACE_ID = 'f4a0b135053e435cbc28156140a8c8a2';

@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  db: DatabaseSync;

  onModuleInit() {
    const file = process.env.DATABASE_PATH
      ? path.resolve(process.env.DATABASE_PATH)
      : path.resolve(__dirname, '../../data/app.db');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.migrate();
    // 统一流水线：不搬迁，直接删旧 7 表（发布表建表段在 publish.service.ts 同步移除）
    dropLegacyTables(this.db);
    this.seed();
    this.seedAdminConsole();
    this.logger.log(`sqlite ready: ${file}`);
  }

  /**
   * 素材库 P0：选题池=全部 sources，素材库=saved=1 子集。
   * 老库补 saved_at/saved_from；存量一次性回填：精选过（library_favorite=1）或已被
   * 流水线/一稿多吃引用（content_threads.source_id / 线 id / repurpose JSON 内的
   * source_id）的行补进素材库。回填只跑一次（schema_migrations 标记），否则用户
   * 主动移出素材库后重启会被反复加回。已 saved=1 但时间/来源为空的补齐每次启动
   * 都跑（不复活已移出的行，幂等）。
   */
  private backfillSourcesSaved(
    cols: (table: string) => Array<{ name: string }>,
    srcCols: string[],
  ) {
    const ctCols = cols('content_threads').map((c) => c.name);
    const hasThreads = ctCols.includes('source_id');
    let favorite = 0;
    let referenced = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (srcCols.includes('library_favorite')) {
        favorite = Number((this.db.prepare(
          "UPDATE sources SET saved=1, saved_from='migration'," +
          " saved_at=COALESCE(NULLIF(saved_at,''), created_at)" +
          ' WHERE COALESCE(saved,0)=0 AND COALESCE(library_favorite,0)=1',
        ).run() as any)?.changes ?? 0);
      }
      if (hasThreads) {
        const repurposeHit = ctCols.includes('repurpose')
          ? " OR instr(COALESCE(ct.repurpose,''), '\"source_id\":\"' || sources.id || '\"') > 0"
          : '';
        referenced = Number((this.db.prepare(
          "UPDATE sources SET saved=1, saved_from='migration'," +
          " saved_at=COALESCE(NULLIF(saved_at,''), created_at)" +
          ' WHERE COALESCE(saved,0)=0 AND EXISTS (' +
          ' SELECT 1 FROM content_threads ct' +
          ' WHERE ct.source_id = sources.id OR ct.id = sources.id' + repurposeHit + ')',
        ).run() as any)?.changes ?? 0);
      }
      // content_threads 尚不存在时不落标记，下次启动再补引用回填
      if (hasThreads) {
        this.db.prepare(
          "INSERT OR IGNORE INTO schema_migrations (key, applied_at) VALUES ('sources_saved_backfill_v1', ?)",
        ).run(new Date().toISOString());
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* 已回滚 */ }
      throw e;
    }
    if (favorite || referenced) {
      this.logger.log(
        'migrate: sources saved backfill favorite=' + favorite + ' referenced=' + referenced,
      );
    }
  }

  private migrateSourcesSaved(cols: (table: string) => Array<{ name: string }>) {
    try {
      const srcCols = cols('sources').map((c) => c.name);
      if (!srcCols.length) return;
      for (const col of ['saved_at', 'saved_from']) {
        if (!srcCols.includes(col)) {
          this.db.exec('ALTER TABLE sources ADD COLUMN ' + col + ' TEXT');
          this.logger.log('migrate: sources.' + col + ' added');
        }
      }
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS schema_migrations (key TEXT PRIMARY KEY, applied_at TEXT)',
      );
      const marker = this.db.prepare(
        "SELECT key FROM schema_migrations WHERE key='sources_saved_backfill_v1'",
      ).get() as any;
      if (!marker) this.backfillSourcesSaved(cols, srcCols);
      const filled = Number((this.db.prepare(
        "UPDATE sources SET saved_at=COALESCE(NULLIF(saved_at,''), created_at)," +
        " saved_from=COALESCE(NULLIF(saved_from,''), 'migration')" +
        " WHERE saved=1 AND (saved_at IS NULL OR saved_at='' OR saved_from IS NULL OR saved_from='')",
      ).run() as any)?.changes ?? 0);
      if (filled) this.logger.log('migrate: sources saved_at/saved_from filled rows=' + filled);
    } catch (e) {
      this.logger.warn('migrate sources saved failed: ' + (e as Error).message);
    }
  }

  /** 轻量迁移：给老库补列，避免 CREATE TABLE IF NOT EXISTS 不生效 */
  private migrate() {
    const cols = (table: string) =>
      this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    try {
      const inviteCols = cols('invites').map((c) => c.name);
      if (inviteCols.length && !inviteCols.includes('workspace_id')) {
        this.db.exec('ALTER TABLE invites ADD COLUMN workspace_id TEXT');
        this.logger.log('migrate: invites.workspace_id added');
      }
    } catch (e) {
      this.logger.warn(`migrate invites failed: ${(e as Error).message}`);
    }
    try {
      // 采集批次来源：manual=手动 / schedule=定时；存量批次历史上都是手动，默认 manual 准确
      const runCols = cols('collect_runs').map((c) => c.name);
      if (runCols.length && !runCols.includes('trigger')) {
        this.db.exec("ALTER TABLE collect_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'manual'");
        this.logger.log('migrate: collect_runs.trigger added');
      }
    } catch (e) {
      this.logger.warn(`migrate collect_runs failed: ${(e as Error).message}`);
    }
    try {
      // 同工作台同链接只入一行：手动与定时撞车时数据库层兜底防双插（应用层另有 job 互斥）。
      // 存量若已有重复行建索引会失败——只记日志不阻塞启动，清理重复后再重启即可建上。
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_ws_url_unique ON sources(workspace_id, url) WHERE url IS NOT NULL AND url <> ''",
      );
    } catch (e) {
      this.logger.warn(`migrate sources unique index failed: ${(e as Error).message}`);
    }
    try {
      const settingCols = cols('workspace_settings').map((c) => c.name);
      if (settingCols.length && !settingCols.includes('model_config')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN model_config TEXT DEFAULT '{}'");
        this.logger.log('migrate: workspace_settings.model_config added');
      }
      if (settingCols.length && !settingCols.includes('display_rules')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN display_rules TEXT DEFAULT '{}'");
        this.logger.log('migrate: workspace_settings.display_rules added');
      }
      if (settingCols.length && !settingCols.includes('platform_config')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN platform_config TEXT DEFAULT '{}'");
        this.logger.log('migrate: workspace_settings.platform_config added');
      }
      if (settingCols.length && !settingCols.includes('generation_models')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN generation_models TEXT DEFAULT '{}'");
        this.logger.log('migrate: workspace_settings.generation_models added');
      }
      // 音色中心：工作台私有的默认音色。'' = 没配，回落到全局 → 内置兜底。
      // 存的是 tts_voices.key 的完整音色名（带语言限定的要写全）。
      if (settingCols.length && !settingCols.includes('tts_voice')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN tts_voice TEXT DEFAULT ''");
        this.logger.log('migrate: workspace_settings.tts_voice added');
      }
      // 数字人：工作台私有的默认形象 id。'' = 没配，回落到全局默认 → 无。
      if (settingCols.length && !settingCols.includes('digital_human')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN digital_human TEXT DEFAULT ''");
        this.logger.log('migrate: workspace_settings.digital_human added');
      }
      // 流水线：工作台钉住的主推线 id（Pipeline focus）
      if (settingCols.length && !settingCols.includes('pipeline_focus')) {
        this.db.exec("ALTER TABLE workspace_settings ADD COLUMN pipeline_focus TEXT DEFAULT ''");
        this.logger.log('migrate: workspace_settings.pipeline_focus added');
      }
    } catch (e) {
      this.logger.warn(`migrate workspace_settings failed: ${(e as Error).message}`);
    }
    // 七点 P1：对标监控扩 platform/同步状态列；存量平台按 note 前缀回填，其余抖音存量
    try {
      const accCols = cols('video_intel_accounts').map((c) => c.name);
      const add: Array<[string, string]> = [
        ['platform', "TEXT DEFAULT 'douyin'"], ['avatar_url', 'TEXT'],
        ['source', "TEXT DEFAULT 'manual'"], ['status', "TEXT DEFAULT 'active'"],
        ['sync_interval_hours', 'INTEGER DEFAULT 24'], ['last_synced_at', 'TEXT'],
        ['next_sync_at', 'TEXT'], ['last_sync_job_id', 'TEXT'], ['last_error', 'TEXT'], ['updated_at', 'TEXT'],
      ];
      for (const [col, def] of add) {
        if (accCols.length && !accCols.includes(col)) {
          this.db.exec(`ALTER TABLE video_intel_accounts ADD COLUMN ${col} ${def}`);
          this.logger.log(`migrate: video_intel_accounts.${col} added`);
        }
      }
      if (accCols.length) {
        this.db.exec("UPDATE video_intel_accounts SET platform='xiaohongshu' WHERE note LIKE 'source_card:xiaohongshu%'");
        this.db.exec("UPDATE video_intel_accounts SET platform='wechat' WHERE note LIKE 'source_card:wechat%'");
        this.db.exec("UPDATE video_intel_accounts SET platform='douyin' WHERE platform IS NULL OR platform=''");
        this.db.exec("UPDATE video_intel_accounts SET status='active' WHERE status IS NULL OR status=''");
        this.db.exec('UPDATE video_intel_accounts SET sync_interval_hours=24 WHERE sync_interval_hours IS NULL OR sync_interval_hours<=0');
      }
    } catch (e) {
      this.logger.warn(`migrate video_intel_accounts failed: ${(e as Error).message}`);
    }
    // 模型中心：CREATE TABLE IF NOT EXISTS 不会给已存在的表补列，新字段单独迁移
    try {
      const modelCols = cols('llm_models').map((c) => c.name);
      if (modelCols.length && !modelCols.includes('fallback')) {
        // 默认 'none'：桥接失败不静默切云端，避免数据在用户不知情时出境
        this.db.exec("ALTER TABLE llm_models ADD COLUMN fallback TEXT NOT NULL DEFAULT 'none'");
        this.logger.log('migrate: llm_models.fallback added');
      }
      if (modelCols.length && !modelCols.includes('group_key')) {
        // 本地引擎模型分组（llm_model_groups.key）；老库补列后建索引
        this.db.exec("ALTER TABLE llm_models ADD COLUMN group_key TEXT NOT NULL DEFAULT ''");
        this.logger.log('migrate: llm_models.group_key added');
      }
      if (modelCols.length) {
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_llm_models_group ON llm_models(group_key)');
      }
    } catch (e) {
      this.logger.warn(`migrate llm_models failed: ${(e as Error).message}`);
    }
    // 管理员独立插件中心（2026-12-24）：状态表 PK 加 owner_type 重建 + 密钥/路由 owner 列。
    // 幂等：已有 owner_type 列直接跳过；重建在事务内，失败整表回滚不丢行。
    try {
      const rebuildWithOwner = (
        table: string,
        createSql: string,
        copyCols: string,
        selectExpr: string,
      ) => {
        const existing = cols(table).map((c) => c.name);
        if (!existing.length || existing.includes('owner_type')) return;
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.exec(createSql);
          this.db.exec(`INSERT OR IGNORE INTO ${table}_new(${copyCols}) SELECT ${selectExpr} FROM ${table}`);
          this.db.exec(`DROP TABLE ${table}`);
          this.db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
          this.db.exec('COMMIT');
          this.logger.log(`migrate: ${table} rebuilt with owner_type`);
        } catch (e) {
          try { this.db.exec('ROLLBACK'); } catch { /* noop */ }
          throw e;
        }
      };
      rebuildWithOwner(
        'plugin_user_state',
        `CREATE TABLE plugin_user_state_new (
          owner_type TEXT NOT NULL DEFAULT 'user', owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL DEFAULT '{}', updated_at TEXT,
          PRIMARY KEY (owner_type, owner_user_id, plugin_id))`,
        'owner_type,owner_user_id,plugin_id,enabled,config,updated_at',
        "'user',owner_user_id,plugin_id,enabled,config,updated_at",
      );
      rebuildWithOwner(
        'plugin_engine_state',
        `CREATE TABLE plugin_engine_state_new (
          owner_type TEXT NOT NULL DEFAULT 'user', owner_user_id TEXT NOT NULL DEFAULT '',
          plugin_id TEXT NOT NULL, engine_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT,
          PRIMARY KEY (owner_type, owner_user_id, plugin_id, engine_id))`,
        'owner_type,owner_user_id,plugin_id,engine_id,enabled,updated_at',
        "'user',owner_user_id,plugin_id,engine_id,enabled,updated_at",
      );
      rebuildWithOwner(
        'user_engine_prefs',
        `CREATE TABLE user_engine_prefs_new (
          owner_type TEXT NOT NULL DEFAULT 'user', owner_user_id TEXT NOT NULL, engine_id TEXT NOT NULL,
          shown_model_ids TEXT NOT NULL DEFAULT '[]', updated_at TEXT,
          PRIMARY KEY (owner_type, owner_user_id, engine_id))`,
        'owner_type,owner_user_id,engine_id,shown_model_ids,updated_at',
        "'user',owner_user_id,engine_id,shown_model_ids,updated_at",
      );
      rebuildWithOwner(
        'llm_scene_routes',
        `CREATE TABLE llm_scene_routes_new (
          owner_type TEXT NOT NULL DEFAULT 'platform', owner_id TEXT NOT NULL DEFAULT '',
          workspace_id TEXT NOT NULL DEFAULT '', surface TEXT NOT NULL, kind TEXT NOT NULL,
          model_key TEXT NOT NULL, updated_at TEXT,
          PRIMARY KEY (owner_type, owner_id, workspace_id, surface, kind))`,
        'owner_type,owner_id,workspace_id,surface,kind,model_key,updated_at',
        "CASE WHEN workspace_id='' THEN 'platform' ELSE 'user' END,'',workspace_id,surface,kind,model_key,updated_at",
      );
      // llm_secrets 补 owner 列并按引用方回填（实例优先，其次模型行）
      const secretCols = cols('llm_secrets').map((c) => c.name);
      if (secretCols.length && !secretCols.includes('owner_type')) {
        this.db.exec("ALTER TABLE llm_secrets ADD COLUMN owner_type TEXT NOT NULL DEFAULT ''");
        this.db.exec("ALTER TABLE llm_secrets ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''");
        this.logger.log('migrate: llm_secrets owner columns added');
      }
      if (secretCols.length) {
        this.db.exec(`UPDATE llm_secrets SET
          owner_type=COALESCE((SELECT owner_type FROM llm_provider_instances WHERE secret_ref=llm_secrets.id AND secret_ref<>'' LIMIT 1), owner_type),
          owner_id=COALESCE((SELECT owner_user_id FROM llm_provider_instances WHERE secret_ref=llm_secrets.id AND secret_ref<>'' LIMIT 1), owner_id)
          WHERE owner_type=''`);
        this.db.exec(`UPDATE llm_secrets SET
          owner_type=COALESCE((SELECT owner_type FROM llm_models WHERE secret_ref=llm_secrets.id AND secret_ref<>'' LIMIT 1), owner_type),
          owner_id=COALESCE((SELECT owner_user_id FROM llm_models WHERE secret_ref=llm_secrets.id AND secret_ref<>'' LIMIT 1), owner_id)
          WHERE owner_type=''`);
      }
      // BYOK 实例防同名重复：同 owner+kind+模板+名称唯一
      try {
        this.db.exec(
          'CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_provider_instances_owner_name ON llm_provider_instances(owner_type, owner_user_id, kind, template_slug, name)',
        );
      } catch (e) {
        this.logger.warn(`migrate provider instance unique index skipped (存量重名?): ${(e as Error).message}`);
      }
    } catch (e) {
      this.logger.warn(`migrate admin owner isolation failed: ${(e as Error).message}`);
    }
    // 插件中心/模型归属（2026-12-24）：owner 列 + 实例/偏好/用户插件态 + 存量全局桥接/BYOK 归人。
    // 存量目标：test@metadream.local 存在则归它；否则保留 legacy owner 明示，不猜邮箱、不丢数据。
    try {
      const addCols2 = (table: string, defs: Record<string, string>) => {
        const existing = cols(table).map((c) => c.name);
        if (!existing.length) return;
        for (const [col, def] of Object.entries(defs)) {
          if (!existing.includes(col)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
            this.logger.log(`migrate: ${table}.${col} added`);
          }
        }
      };
      addCols2('llm_models', {
        owner_type: "TEXT NOT NULL DEFAULT 'platform'",
        owner_user_id: "TEXT NOT NULL DEFAULT ''",
        instance_id: "TEXT NOT NULL DEFAULT ''",
      });
      addCols2('llm_model_groups', {
        owner_type: "TEXT NOT NULL DEFAULT 'platform'",
        owner_user_id: "TEXT NOT NULL DEFAULT ''",
      });
      this.db.exec(`CREATE TABLE IF NOT EXISTS llm_provider_instances (
        id TEXT PRIMARY KEY, owner_type TEXT NOT NULL DEFAULT 'user', owner_user_id TEXT NOT NULL DEFAULT '',
        workspace_id TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'byok', template_slug TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '', endpoint TEXT NOT NULL DEFAULT '',
        secret_ref TEXT NOT NULL DEFAULT '', advanced_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'enabled', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT)`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS user_engine_prefs (
        owner_user_id TEXT NOT NULL, engine_id TEXT NOT NULL, shown_model_ids TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT, PRIMARY KEY (owner_user_id, engine_id))`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_user_state (
        owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        config TEXT NOT NULL DEFAULT '{}', updated_at TEXT, PRIMARY KEY (owner_user_id, plugin_id))`);
      // plugin_engine_state 旧 PK (plugin,engine) 无法容纳多用户：重建为 (owner,plugin,engine)
      const esCols = cols('plugin_engine_state').map((c) => c.name);
      if (esCols.length && !esCols.includes('owner_user_id')) {
        this.db.exec(`CREATE TABLE plugin_engine_state_new (
          owner_user_id TEXT NOT NULL DEFAULT '', plugin_id TEXT NOT NULL, engine_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT,
          PRIMARY KEY (owner_user_id, plugin_id, engine_id))`);
        this.db.exec(`INSERT OR IGNORE INTO plugin_engine_state_new(owner_user_id,plugin_id,engine_id,enabled,updated_at)
          SELECT '',plugin_id,engine_id,enabled,updated_at FROM plugin_engine_state`);
        this.db.exec('DROP TABLE plugin_engine_state');
        this.db.exec('ALTER TABLE plugin_engine_state_new RENAME TO plugin_engine_state');
        this.logger.log('migrate: plugin_engine_state rebuilt with owner_user_id');
      }
      const testUser = this.db.prepare("SELECT id FROM users WHERE email='test@metadream.local' LIMIT 1").get() as any;
      const legacyOwner = testUser?.id ? String(testUser.id) : 'legacy';
      const ts = now();
      // 工作台非空的非内置行：归工作台创建者（查不到保留 legacy），workspace 仅作共享标记保留
      this.db.prepare(`UPDATE llm_models SET owner_type='user',
        owner_user_id=COALESCE((SELECT owner_id FROM workspaces WHERE workspaces.id=llm_models.workspace_id AND owner_id<>''), ?)
        WHERE mode IN ('bridge','byok') AND owner_type='platform' AND workspace_id<>''`).run(legacyOwner);
      const mRes: any = this.db.prepare(`UPDATE llm_models SET owner_type='user', owner_user_id=?
        WHERE mode IN ('bridge','byok') AND owner_type='platform' AND workspace_id=''`).run(legacyOwner);
      const gRes: any = this.db.prepare(`UPDATE llm_model_groups SET owner_type='user', owner_user_id=?
        WHERE owner_type='platform'`).run(legacyOwner);
      this.db.prepare(`UPDATE plugin_engine_state SET owner_user_id=? WHERE owner_user_id=''`).run(legacyOwner);
      const hasPlugins = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='plugins'").get() as any;
      // 只在状态表全空时复制存量全局开关：管理员资产迁移后 test 行已迁走，
      // 若每启动都复制会把 test 插件中心重新填回来，破坏不互通。
      const stateCount = (this.db.prepare('SELECT COUNT(*) AS n FROM plugin_user_state').get() as any)?.n ?? 0;
      if (testUser?.id && hasPlugins && Number(stateCount) === 0) {
        // 存量全局插件开关/config 复制为目标用户的接入状态（原样保留体验）
        const legacyPlugins = this.db.prepare('SELECT id,enabled,config FROM plugins').all() as any[];
        const ins = this.db.prepare(`INSERT OR IGNORE INTO plugin_user_state(owner_type,owner_user_id,plugin_id,enabled,config,updated_at)
          VALUES ('user',?,?,?,?,?)`);
        for (const r of legacyPlugins) ins.run(legacyOwner, r.id, r.enabled ?? 1, r.config ?? '{}', ts);
      }
      // 存量 BYOK 聚合成供应商实例（按 owner/provider/endpoint/secret_ref），回填 instance_id
      const byokRows = this.db.prepare(`SELECT * FROM llm_models WHERE mode='byok' AND (instance_id='' OR instance_id IS NULL)`).all() as any[];
      const instByKey = new Map<string, string>();
      for (const r of byokRows) {
        const k = [r.owner_type || 'user', r.owner_user_id, r.provider, r.endpoint, r.secret_ref].join('|');
        let instId = instByKey.get(k);
        if (!instId) {
          instId = 'inst_' + uid();
          instByKey.set(k, instId);
          this.db.prepare(`INSERT INTO llm_provider_instances
            (id,owner_type,owner_user_id,workspace_id,kind,template_slug,name,icon,endpoint,secret_ref,advanced_json,status,sort_order,created_at,updated_at)
            VALUES (?,?,?,?,'byok',?,?, '',?,?, '{}','enabled',100,?,?)`)
            .run(instId, r.owner_type === 'admin' ? 'admin' : 'user', r.owner_user_id || legacyOwner, r.workspace_id || '', r.provider || 'custom', r.provider || '我的供应商', r.endpoint || '', r.secret_ref || '', ts, ts);
        }
        this.db.prepare('UPDATE llm_models SET instance_id=? WHERE id=?').run(instId, r.id);
      }
      this.db.exec('DROP INDEX IF EXISTS idx_llm_models_key');
      this.db.exec('DROP INDEX IF EXISTS idx_llm_model_groups_key');
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_models_owner_key ON llm_models(owner_type, owner_user_id, workspace_id, key)');
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_model_groups_owner_key ON llm_model_groups(owner_type, owner_user_id, workspace_id, key)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_llm_models_owner ON llm_models(owner_user_id, mode)');
      if (Number(mRes?.changes ?? 0) || Number(gRes?.changes ?? 0)) {
        this.logger.log(`migrate: 模型归属落定 models=${mRes?.changes ?? 0} groups=${gRes?.changes ?? 0} owner=${testUser?.id ? 'test-user' : 'legacy'}`);
      }
    } catch (e) {
      this.logger.warn(`migrate model ownership failed: ${(e as Error).message}`);
    }
    // 前一轮把默认列数调成 4（1600px 视口下卡片更宽），用户复盘后要求改回 6：
    // 大屏信息密度优先。存量库里只有上一轮迁移写入的 4，按老默认值迁移回 6。
    // 只动恰好等于 4 的值——用户手动配置过的 3/5/7 等自定义值不碰。
    try {
      const rows = this.db
        .prepare("SELECT workspace_id, display_rules FROM workspace_settings WHERE display_rules LIKE '%grid_columns%'")
        .all() as Array<{ workspace_id: string; display_rules: string }>;
      const upd = this.db.prepare('UPDATE workspace_settings SET display_rules=? WHERE workspace_id=?');
      let migrated = 0;
      for (const row of rows) {
        let parsed: any = null;
        try {
          parsed = JSON.parse(row.display_rules || '{}');
        } catch {
          continue;
        }
        if (Number(parsed?.grid_columns) !== 4) continue;
        parsed.grid_columns = 6;
        upd.run(JSON.stringify(parsed), row.workspace_id);
        migrated += 1;
      }
      if (migrated) this.logger.log(`migrate: display_rules grid_columns 4 -> 6 (${migrated})`);
    } catch (e) {
      this.logger.warn(`migrate display_rules failed: ${(e as Error).message}`);
    }
    // 选题素材真实互动指标：老库补 collects / comments / shares / plays。
    // 不加 DEFAULT 0 —— 老行补成 0 会被当成「平台回传了 0」，卡片上就会把
    // 一批本来没有数据的素材说成「低互动」。留 NULL 才是诚实的。
    try {
      const srcCols = cols('sources').map((c) => c.name);
      for (const col of ['collects', 'comments', 'shares', 'plays']) {
        if (srcCols.length && !srcCols.includes(col)) {
          this.db.exec(`ALTER TABLE sources ADD COLUMN ${col} INTEGER`);
          this.logger.log(`migrate: sources.${col} added`);
        }
      }
      if (srcCols.length && !srcCols.includes('duration')) {
        this.db.exec('ALTER TABLE sources ADD COLUMN duration REAL');
        this.logger.log('migrate: sources.duration added');
      }
      if (srcCols.length && !srcCols.includes('library_favorite')) {
        this.db.exec('ALTER TABLE sources ADD COLUMN library_favorite INTEGER DEFAULT 0');
        this.logger.log('migrate: sources.library_favorite added');
      }
    } catch (e) {
      this.logger.warn(`migrate sources metrics failed: ${(e as Error).message}`);
    }
    // 插件中心 P0（2026-12-30）：plugin_user_state 加列 + 存量回填保现状 + 对账日志。
    // 旧语义「无行默认开启」收紧为「无行=未安装」前，先给全部存量用户/管理员
    // 回填 local-agent-bridge / multipost-publisher 已启用行（体验不变）；
    // 知识连接器配置不迁移，单一真相仍在 knowledge_connectors。
    // 回填只跑一次（schema_migrations 标记），否则用户卸载/停用后重启会被加回。
    try {
      const stateCols = cols('plugin_user_state').map((c) => c.name);
      if (stateCols.length) {
        const addCols: Array<[string, string]> = [
          ['config_version', 'INTEGER NOT NULL DEFAULT 1'],
          ['permissions_json', "TEXT NOT NULL DEFAULT '{}'"],
          ['installed_at', 'TEXT'],
        ];
        for (const [col, def] of addCols) {
          if (!stateCols.includes(col)) {
            this.db.exec(`ALTER TABLE plugin_user_state ADD COLUMN ${col} ${def}`);
            this.logger.log(`migrate: plugin_user_state.${col} added`);
          }
        }
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS schema_migrations (key TEXT PRIMARY KEY, applied_at TEXT)',
        );
        const marker = this.db.prepare(
          "SELECT key FROM schema_migrations WHERE key='plugin_center_p0_v1'",
        ).get() as any;
        if (!marker) {
          const countOf = (sql: string) => {
            try {
              return Number((this.db.prepare(sql).get() as any)?.n ?? 0);
            } catch {
              return 0; // 知识表尚未建（全新库启动顺序）时按 0 计，不拖垮回填
            }
          };
          const before = {
            users: countOf('SELECT COUNT(*) AS n FROM users'),
            admins: countOf('SELECT COUNT(*) AS n FROM admin_users'),
            state_rows: countOf('SELECT COUNT(*) AS n FROM plugin_user_state'),
            state_enabled: countOf('SELECT COUNT(*) AS n FROM plugin_user_state WHERE enabled=1'),
            state_with_config: countOf(
              "SELECT COUNT(*) AS n FROM plugin_user_state WHERE config IS NOT NULL AND config NOT IN ('','{}')",
            ),
            knowledge_rows: countOf('SELECT COUNT(*) AS n FROM knowledge_connectors'),
            knowledge_enabled: countOf('SELECT COUNT(*) AS n FROM knowledge_connectors WHERE enabled=1'),
            obsidian_rows: countOf(
              "SELECT COUNT(*) AS n FROM knowledge_connectors WHERE provider='obsidian'",
            ),
            obsidian_index: countOf(
              "SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'",
            ),
          };
          const ts = now();
          this.db.exec('BEGIN IMMEDIATE');
          try {
            // 存量行补 installed_at（用 updated_at 兜底，不猜更早时间）
            this.db.prepare(
              'UPDATE plugin_user_state SET installed_at=COALESCE(installed_at, updated_at, ?) WHERE installed_at IS NULL',
            ).run(ts);
            this.db.exec(
              'UPDATE plugin_user_state SET config_version=1 WHERE config_version IS NULL',
            );
            // 存量用户/管理员回填两内置插件已启用（保现状；新用户无行=未安装）
            let backfilled = 0;
            for (const pluginId of ['local-agent-bridge', 'multipost-publisher']) {
              const u: any = this.db.prepare(
                `INSERT OR IGNORE INTO plugin_user_state
                   (owner_type,owner_user_id,plugin_id,enabled,config,config_version,permissions_json,installed_at,updated_at)
                 SELECT 'user', id, ?, 1, '{}', 1, '{}', ?, ? FROM users`,
              ).run(pluginId, ts, ts);
              const a: any = this.db.prepare(
                `INSERT OR IGNORE INTO plugin_user_state
                   (owner_type,owner_user_id,plugin_id,enabled,config,config_version,permissions_json,installed_at,updated_at)
                 SELECT 'admin', id, ?, 1, '{}', 1, '{}', ?, ? FROM admin_users`,
              ).run(pluginId, ts, ts);
              backfilled += Number(u?.changes ?? 0) + Number(a?.changes ?? 0);
            }
            this.db.prepare(
              "INSERT OR IGNORE INTO schema_migrations (key, applied_at) VALUES ('plugin_center_p0_v1', ?)",
            ).run(ts);
            this.db.exec('COMMIT');
            const after = {
              state_rows: countOf('SELECT COUNT(*) AS n FROM plugin_user_state'),
              state_enabled: countOf('SELECT COUNT(*) AS n FROM plugin_user_state WHERE enabled=1'),
              state_with_config: countOf(
                "SELECT COUNT(*) AS n FROM plugin_user_state WHERE config IS NOT NULL AND config NOT IN ('','{}')",
              ),
              knowledge_rows: countOf('SELECT COUNT(*) AS n FROM knowledge_connectors'),
              knowledge_enabled: countOf('SELECT COUNT(*) AS n FROM knowledge_connectors WHERE enabled=1'),
              obsidian_rows: countOf(
                "SELECT COUNT(*) AS n FROM knowledge_connectors WHERE provider='obsidian'",
              ),
              obsidian_index: countOf(
                "SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'",
              ),
            };
            this.logger.log(
              'migrate: plugin_center_p0_v1 backfilled=' + backfilled
              + ' before=' + JSON.stringify(before)
              + ' after=' + JSON.stringify(after),
            );
          } catch (e) {
            try { this.db.exec('ROLLBACK'); } catch { /* 已回滚 */ }
            throw e;
          }
        }
      }
    } catch (e) {
      this.logger.warn(`migrate plugin_center_p0 failed: ${(e as Error).message}`);
    }
    // 插件中心 P1（2026-12-30）：自制 L1/分享/审计/水印/授权表 + 技能对账。
    // 只加表不改既有数据：应用层不动、Obsidian 配置索引不迁移、技能不复制
    // （统一列表同源映射）；迁移前已整库备份，计数 before/after 记日志对账。
    try {
      const countOf = (sql: string) => {
        try { return Number((this.db.prepare(sql).get() as any)?.n ?? 0); } catch { return 0; }
      };
      const before = {
        skills: countOf('SELECT COUNT(*) AS n FROM skills'),
        skill_mounts: countOf('SELECT COUNT(*) AS n FROM skill_mounts'),
        state_rows: countOf('SELECT COUNT(*) AS n FROM plugin_user_state'),
        state_with_config: countOf("SELECT COUNT(*) AS n FROM plugin_user_state WHERE config IS NOT NULL AND config NOT IN ('','{}')"),
        obsidian_rows: countOf("SELECT COUNT(*) AS n FROM knowledge_connectors WHERE provider='obsidian'"),
        obsidian_index: countOf("SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'"),
      };
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_custom_manifests (
        owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
        manifest_json TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
        source_kind TEXT NOT NULL DEFAULT 'self', source_hash TEXT NOT NULL DEFAULT '',
        review_status TEXT NOT NULL DEFAULT 'unreviewed', distribution_mark TEXT NOT NULL DEFAULT '',
        created_at TEXT, updated_at TEXT,
        PRIMARY KEY (owner_type, owner_user_id, plugin_id))`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_shares (
        share_code TEXT PRIMARY KEY, author_owner_type TEXT NOT NULL, author_owner_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL, manifest_json TEXT NOT NULL, manifest_hash TEXT NOT NULL,
        author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
        review_status TEXT NOT NULL DEFAULT 'unreviewed', distribution_mark TEXT NOT NULL DEFAULT '',
        created_at TEXT, revoked INTEGER NOT NULL DEFAULT 0)`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_audit_logs (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
        author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
        actor_owner_type TEXT NOT NULL DEFAULT '', actor_owner_id TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL, capability TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1,
        detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT)`);
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_plugin_audit_actor ON plugin_audit_logs(actor_owner_type, actor_owner_id, created_at)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_plugin_audit_author ON plugin_audit_logs(author_owner_type, author_owner_id, created_at)');
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_distribution_marks (
        mark TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
        author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
        distributed_to_owner_type TEXT NOT NULL DEFAULT '', distributed_to_owner_id TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT 'share', source_hash TEXT NOT NULL DEFAULT '', created_at TEXT)`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS plugin_grants (
        owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
        grant_source TEXT NOT NULL, created_at TEXT,
        PRIMARY KEY (owner_type, owner_user_id, plugin_id, grant_source))`);
      this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (key TEXT PRIMARY KEY, applied_at TEXT)');
      const marker = this.db.prepare("SELECT key FROM schema_migrations WHERE key='plugin_center_p1_v1'").get() as any;
      if (!marker) {
        this.db.prepare("INSERT OR IGNORE INTO schema_migrations (key, applied_at) VALUES ('plugin_center_p1_v1', ?)").run(now());
        const after = {
          skills: countOf('SELECT COUNT(*) AS n FROM skills'),
          skill_mounts: countOf('SELECT COUNT(*) AS n FROM skill_mounts'),
          state_rows: countOf('SELECT COUNT(*) AS n FROM plugin_user_state'),
          state_with_config: countOf("SELECT COUNT(*) AS n FROM plugin_user_state WHERE config IS NOT NULL AND config NOT IN ('','{}')"),
          obsidian_rows: countOf("SELECT COUNT(*) AS n FROM knowledge_connectors WHERE provider='obsidian'"),
          obsidian_index: countOf("SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'"),
        };
        this.logger.log('migrate: plugin_center_p1_v1 before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after));
      }
    } catch (e) {
      this.logger.warn(`migrate plugin_center_p1 failed: ${(e as Error).message}`);
    }
    // 插件中心 P2（2026-12-30）：沙箱/市场/付费表，只加表加列。
    // 迁移前已整库备份（桥接 db_backup）；Obsidian 配置/索引计数
    // before/after 对账记日志，知识连接器配置不迁移不双写。
    try {
      const countOf = (sql: string) => {
        try { return Number((this.db.prepare(sql).get() as any)?.n ?? 0); } catch { return 0; }
      };
      const snapshot = () => ({
        state_rows: countOf('SELECT COUNT(*) AS n FROM plugin_user_state'),
        state_with_config: countOf("SELECT COUNT(*) AS n FROM plugin_user_state WHERE config IS NOT NULL AND config NOT IN ('','{}')"),
        custom_manifests: countOf('SELECT COUNT(*) AS n FROM plugin_custom_manifests'),
        grants: countOf('SELECT COUNT(*) AS n FROM plugin_grants'),
        obsidian_rows: countOf("SELECT COUNT(*) AS n FROM knowledge_connectors WHERE provider='obsidian'"),
        obsidian_index: countOf("SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'"),
        knowledge_rows: countOf('SELECT COUNT(*) AS n FROM knowledge_connectors'),
      });
      const before = snapshot();
      ensurePluginP2Tables(this.db);
      this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (key TEXT PRIMARY KEY, applied_at TEXT)');
      const marker = this.db.prepare("SELECT key FROM schema_migrations WHERE key='plugin_center_p2_v1'").get() as any;
      if (!marker) {
        this.db.prepare("INSERT OR IGNORE INTO schema_migrations (key, applied_at) VALUES ('plugin_center_p2_v1', ?)").run(now());
        const after = snapshot();
        this.logger.log('migrate: plugin_center_p2_v1 before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after));
      }
    } catch (e) {
      this.logger.warn(`migrate plugin_center_p2 failed: ${(e as Error).message}`);
    }
    // 素材库 P0 迁移（saved_at/saved_from + 存量回填）见 migrateSourcesSaved
    this.migrateSourcesSaved(cols);
    // 平台内容统一模型：老库补 form/digest/作者/reads/watch/视频/话题/块/完整度列，
    // 并一次性回填存量行（cover_url→cover 读时归一、source_images→images、
    // author 字符串→nickname、kind+platform→form、kind 写形态），不要求用户重采。
    try {
      const colsNow = cols('sources').map((c) => c.name);
      const defs: Record<string, string> = {
        form: 'TEXT', digest: 'TEXT', author_id: 'TEXT', author_avatar_url: 'TEXT',
        author_verified: 'INTEGER', reads: 'INTEGER', watch: 'INTEGER', video_url: 'TEXT',
        topics_json: 'TEXT', blocks_json: 'TEXT', completeness_json: 'TEXT',
        body_source: 'TEXT', manual_paste_at: 'TEXT', cover_original_url: 'TEXT',
        author_avatar_original_url: 'TEXT',
        // 图片转存：cover_url/author_avatar_url 转成 /api/images/ 自有地址时，
        // 原外链存 cover_original_url/author_avatar_original_url 反查
        detail_status: 'TEXT', detail_reason: 'TEXT', detail_attempts: 'INTEGER',
        detail_last_attempt_at: 'TEXT', detail_next_retry_at: 'TEXT',
      };
      for (const [col, def] of Object.entries(defs)) {
        if (colsNow.length && !colsNow.includes(col)) {
          this.db.exec(`ALTER TABLE sources ADD COLUMN ${col} ${def}`);
          this.logger.log(`migrate: sources.${col} added`);
        }
      }
      // handoff 按来源作品标识键控（老库补列）
      const handoffCols = cols('benchmark_report_handoffs').map((c) => c.name);
      if (handoffCols.length && !handoffCols.includes('source_work_key')) {
        this.db.exec('ALTER TABLE benchmark_report_handoffs ADD COLUMN source_work_key TEXT');
        this.logger.log('migrate: benchmark_report_handoffs.source_work_key added');
      }
      const imgCols = cols('source_images').map((c) => c.name);
      for (const col of ['width', 'height']) {
        if (imgCols.length && !imgCols.includes(col)) {
          this.db.exec(`ALTER TABLE source_images ADD COLUMN ${col} INTEGER`);
        }
      }
      if (imgCols.length && !imgCols.includes('original_url')) {
        this.db.exec('ALTER TABLE source_images ADD COLUMN original_url TEXT');
      }
      // 存量外链回填转存（scripts/backfill-stored-images.mjs）：采集/解析表的
      // 封面与头像转 /api/images/ 时原外链落 *_original_url，不丢来源
      for (const [table, col] of [
        ['video_intel', 'cover_original_url'], ['video_intel', 'author_avatar_original_url'],
        ['resource_resolves', 'cover_original_url'], ['resource_downloads', 'cover_original_url'],
      ] as const) {
        const tCols = cols(table).map((c) => c.name);
        if (tCols.length && !tCols.includes(col)) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
        }
      }
      const rows = this.db.prepare(
        `SELECT s.id, s.platform, s.kind, s.form, s.cover_url, s.fulltext, s.digest, s.duration, s.aweme_id,
                s.author_avatar_url, s.video_url, s.completeness_json,
                (SELECT COUNT(*) FROM source_images si WHERE si.source_id = s.id) AS image_count
         FROM sources s`,
      ).all() as any[];
      const articlePlatforms = new Set(['wechat', 'wechat_mp', 'zhihu', 'juejin', 'baijiahao', 'toutiao']);
      const videoPlatforms = new Set(['douyin', 'wechat_channels', 'shipinhao', 'bilibili', 'youtube', 'kuaishou']);
      const kindOf: Record<string, string> = { card_note: 'image', rich_article: 'article', short_video: 'video', hotspot: 'hot' };
      const upd = this.db.prepare('UPDATE sources SET form=?, kind=?, completeness_json=? WHERE id=?');
      let backfilled = 0;
      for (const r of rows) {
        const kind = String(r.kind ?? '').toLowerCase();
        const platform = String(r.platform ?? '').toLowerCase();
        let form = ['card_note', 'rich_article', 'short_video', 'hotspot'].includes(r.form) ? r.form : '';
        if (!form) {
          // 存量 kind=hot 有两种历史含义：热点线索 / 低粉爆款作品；有作品 id 的是后者
          if ((kind === 'hot' || kind === 'hotspot') && !r.aweme_id) form = 'hotspot';
          else if (kind === 'image' || kind === 'note' || kind === 'post') form = 'card_note';
          else if (kind === 'article') form = 'rich_article';
          else if (kind === 'video') form = 'short_video';
          else if (articlePlatforms.has(platform)) form = 'rich_article';
          else if (r.video_url) form = 'short_video';
          else if (platform === 'xiaohongshu') form = Number(r.duration) > 0 && !Number(r.image_count) ? 'short_video' : 'card_note';
          else if (videoPlatforms.has(platform)) form = 'short_video';
          else form = 'card_note';
        }
        const missing: string[] = [];
        const hasBody = Boolean(String(r.fulltext ?? '').trim());
        if (form === 'card_note') {
          if (!Number(r.image_count)) missing.push('images');
          if (!hasBody) missing.push('body');
        } else if (form === 'rich_article') {
          if (!hasBody) missing.push('body');
          if (!r.cover_url && !Number(r.image_count)) missing.push('cover');
        } else if (form === 'short_video') {
          if (!r.cover_url) missing.push('cover');
          if (!r.video_url) missing.push('video');
        }
        // 形态未探明标记只存 completeness_json.missing=form_probe：启动重算必须保留，
        // 否则每次重启都把 gxai 无信号小红书刷回 full、形态探查永不触发。
        // 已有视频事实（直链/时长）或已翻 short_video 时不再保留。
        if (form === 'card_note' && !r.video_url && !(Number(r.duration) > 0)
          && String(r.completeness_json ?? '').includes('form_probe')) {
          missing.push('form_probe');
        }
        if (!r.author_avatar_url) missing.push('author_avatar');
        const core = missing.filter((m) => m !== 'author_avatar');
        const level = !core.length ? 'full' : (hasBody || r.digest || r.cover_url || Number(r.image_count) ? 'summary' : 'stub');
        const completeness = JSON.stringify({ level, missing });
        if (r.form !== form || r.kind !== kindOf[form] || r.completeness_json !== completeness) {
          upd.run(form, kindOf[form], completeness, r.id);
          backfilled++;
        }
      }
      if (backfilled) this.logger.log(`migrate: platform-content backfill rows=${backfilled}/${rows.length}`);
    } catch (e) {
      this.logger.warn(`migrate platform-content failed: ${(e as Error).message}`);
    }
    // 老库补 users.password_hash：登录即注册要存密码摘要
    try {
      const userCols = cols('users').map((c) => c.name);
      if (userCols.length && !userCols.includes('password_hash')) {
        this.db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
        this.logger.log('migrate: users.password_hash added');
      }
    } catch (e) {
      this.logger.warn(`migrate users failed: ${(e as Error).message}`);
    }
    // 会员/积分/支付第一批：orders/balances/commissions 老库补列。
    // 新表（system_configs/admin_*/payment_events/membership_history）由 SCHEMA
    // 的 CREATE TABLE IF NOT EXISTS 直接建，老库无需额外迁移。
    try {
      const addCols = (table: string, defs: Record<string, string>) => {
        const existing = cols(table).map((c) => c.name);
        if (!existing.length) return;
        for (const [col, def] of Object.entries(defs)) {
          if (!existing.includes(col)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
            this.logger.log(`migrate: ${table}.${col} added`);
          }
        }
      };
      addCols('orders', {
        order_no: 'TEXT',
        source: "TEXT DEFAULT 'credits_topup'",
        type: "TEXT DEFAULT 'normal'",
        channel: 'TEXT',
        channel_trade_no: 'TEXT',
        payable_fen: 'INTEGER',
        paid_fen: 'INTEGER',
        discount_fen: 'INTEGER DEFAULT 0',
        refund_fen: 'INTEGER DEFAULT 0',
        inviter_id: 'TEXT',
        snapshot_json: "TEXT DEFAULT '{}'",
        workspace_id: 'TEXT',
        closed_at: 'TEXT',
        expires_at: 'TEXT',
        fulfilled_at: 'TEXT',
        app_code: "TEXT DEFAULT 'metadream'",
        intent_type: "TEXT DEFAULT 'product_sku'",
        entry_source: "TEXT DEFAULT 'unknown'",
        acquisition_source: "TEXT DEFAULT 'unknown'",
        checkout_kind: 'TEXT',
        presentation: 'TEXT',
        payment_no: 'TEXT',
        snapshot_version: 'INTEGER DEFAULT 2',
      });
      addCols('balances', {
        frozen_credits: 'INTEGER DEFAULT 0',
        total_topup: 'INTEGER DEFAULT 0',
        total_spent: 'INTEGER DEFAULT 0',
        member_started_at: 'TEXT',
      });
      addCols('commissions', {
        settled_amount_fen: 'INTEGER DEFAULT 0',
        settlement_batch_id: 'TEXT',
        reversed_by: 'TEXT',
        rule_snapshot_json: "TEXT DEFAULT '{}'",
      });
      // 后台管理第二批：用户状态、商品原价/描述、公告启停/更新时间
      addCols('users', {
        status: "TEXT DEFAULT 'active'",
      });
      addCols('products', {
        original_amount_fen: 'INTEGER',
        description: "TEXT DEFAULT ''",
      });
      addCols('announcements', {
        enabled: 'INTEGER DEFAULT 1',
        updated_at: 'TEXT',
      });
      // 网关衔接批：账本报价快照、网关资产扩展列、场景档位系数（新表由 SCHEMA 建）
      addCols('ledger', {
        snapshot_json: "TEXT DEFAULT '{}'",
      });
      addCols('gateway_assets', {
        multiplier: 'REAL DEFAULT 1',
        cost_hint_fen: 'INTEGER',
        basic: 'INTEGER DEFAULT 0',
        preview_url: 'TEXT',
        meta_json: "TEXT DEFAULT '{}'",
        stale_since: 'TEXT',
      });
      addCols('gateway_scene_mappings', {
        tier_coefficient: 'REAL',
      });
      this.db.exec("UPDATE users SET status='active' WHERE status IS NULL OR status=''");
      this.db.exec('UPDATE announcements SET enabled=1 WHERE enabled IS NULL');
      this.db.exec('UPDATE announcements SET updated_at=created_at WHERE updated_at IS NULL');
      // 老订单回填：order_no 用 id 兜底，payable_fen 用 amount_fen，source 按商品类型推
      this.db.exec("UPDATE orders SET order_no = id WHERE order_no IS NULL OR order_no = ''");
      this.db.exec('UPDATE orders SET payable_fen = amount_fen WHERE payable_fen IS NULL');
      this.db.exec(
        "UPDATE orders SET source = CASE WHEN sku IN (SELECT sku FROM products WHERE kind='membership') THEN 'membership' ELSE 'credits_topup' END WHERE source IS NULL OR source = ''",
      );
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_order_no ON orders(order_no) WHERE order_no IS NOT NULL');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user_status ON orders(user_id, status, created_at DESC)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger(user_id, created_at DESC)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_commissions_inviter_status ON commissions(inviter_id, status)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_commissions_order ON commissions(order_id)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_referrals_invitee ON referrals(invitee_id)');
    } catch (e) {
      this.logger.warn(`migrate billing/payment failed: ${(e as Error).message}`);
    }
    // 本地导入技能：CREATE TABLE IF NOT EXISTS 不会给已存在的 skills 表补列
    try {
      const skillCols = cols('skills').map((c) => c.name);
      if (skillCols.length && !skillCols.includes('imported_at')) {
        this.db.exec('ALTER TABLE skills ADD COLUMN imported_at TEXT');
        this.logger.log('migrate: skills.imported_at added');
      }
      if (skillCols.length && !skillCols.includes('file_name')) {
        this.db.exec('ALTER TABLE skills ADD COLUMN file_name TEXT');
        this.logger.log('migrate: skills.file_name added');
      }
      if (skillCols.length && !skillCols.includes('size_bytes')) {
        this.db.exec('ALTER TABLE skills ADD COLUMN size_bytes INTEGER');
        this.logger.log('migrate: skills.size_bytes added');
      }
    } catch (e) {
      this.logger.warn(`migrate skills failed: ${(e as Error).message}`);
    }
  }

  onModuleDestroy() {
    try {
      this.db?.close();
    } catch {
      /* noop */
    }
  }

  all<T = any>(sql: string, ...params: any[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  get<T = any>(sql: string, ...params: any[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  run(sql: string, ...params: any[]) {
    return this.db.prepare(sql).run(...params);
  }

  exec(sql: string) {
    return this.db.exec(sql);
  }

  /**
   * 事务。SQLite 不支持嵌套 BEGIN（会抛 "cannot start a transaction within a transaction"，
   * 未捕获就是整个进程退出），所以这里必须支持重入：
   *   - 最外层用 BEGIN IMMEDIATE / COMMIT / ROLLBACK
   *   - 嵌套层用 SAVEPOINT spN / RELEASE / ROLLBACK TO，语义与真事务一致（内层失败只回滚内层）
   * 典型调用链：JobsService.execute 的 tx → BillingService.refund 里再 tx。
   */
  private txDepth = 0;

  tx<T>(fn: () => T): T {
    const depth = this.txDepth++;
    const savepoint = `sp_${depth}`;
    if (depth === 0) this.db.exec('BEGIN IMMEDIATE');
    else this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const out = fn();
      if (depth === 0) this.db.exec('COMMIT');
      else this.db.exec(`RELEASE ${savepoint}`);
      return out;
    } catch (e) {
      try {
        if (depth === 0) this.db.exec('ROLLBACK');
        else this.db.exec(`ROLLBACK TO ${savepoint}`);
      } catch { /* 连接已失效时回滚本身也会失败，吞掉避免二次抛出掩盖原始错误 */ }
      throw e;
    } finally {
      this.txDepth--;
    }
  }

  /**
   * 后台管理种子：权益模板、扣分表、网关场景映射。
   * 与 seed() 分开且不依赖演示账号是否存在——已种库 seed() 会提前 return，
   * 这里每次启动幂等 INSERT OR IGNORE，只补缺失行，不覆盖后台改过的值。
   */
  private seedAdminConsole() {
    try {
      const ts = now();
      const benefits: Array<[string, string, string, string, string, Record<string, unknown>, number]> = [
        // id, code, name, type, value_kind, config, sort_order
        ['bt_member_writing_price', 'member_writing_price', '会员写稿价', 'discount', 'fixed_price',
          { feature_key: 'writing', mode: 'fixed', price: 2 }, 10],
        ['bt_member_digital_human_price', 'member_digital_human_price', '会员数字人价', 'discount', 'fixed_price',
          { feature_key: 'digital_human', mode: 'fixed', price: 15 }, 20],
        ['bt_member_credits_grant', 'member_credits_grant', '赠送积分', 'credits_grant', 'credits',
          { credits: 100, cycle: 'once', grant_on: 'membership_purchase' }, 30],
        ['bt_member_priority', 'member_priority', '排队优先级', 'priority', 'level',
          { level: 1, queue: 'priority' }, 40],
        ['bt_default_daily_quota', 'default_daily_quota', '默认档每日免费额度', 'quota', 'daily_quota',
          { feature_key: 'writing', daily_free: 5 }, 50],
        // 网关衔接：数字人/音色会员免费供给（全库 + 月额度），不扣积分
        ['bt_member_digital_human_access', 'member_digital_human_access', '数字人全库', 'feature_access', 'full_library',
          { feature_key: 'digital_human', scope: 'all' }, 60],
        ['bt_member_voice_access', 'member_voice_access', '音色全库', 'feature_access', 'full_library',
          { feature_key: 'voice', scope: 'all' }, 70],
        ['bt_member_custom_assets', 'member_custom_assets', '自加数字人/音色资产', 'feature_access', 'full_library',
          { feature_key: 'custom_assets', scope: 'all' }, 80],
        ['bt_member_digital_quota', 'member_digital_quota', '数字人月生成额度', 'quota', 'monthly_quota',
          { quota_key: 'digital_human_minutes', monthly_limit: 60, unit: 'minutes' }, 90],
        ['bt_member_tts_quota', 'member_tts_quota', 'TTS 月字数额度', 'quota', 'monthly_quota',
          { quota_key: 'tts_chars', monthly_limit: 50000, unit: 'chars' }, 100],
      ];
      const newlySeeded = new Set<string>();
      for (const [id, code, name, type, valueKind, config, sort] of benefits) {
        const r: any = this.run(
          `INSERT OR IGNORE INTO benefit_templates
             (id,code,name,type,value_kind,config_json,enabled,sort_order,created_at,updated_at)
           VALUES (?,?,?,?,?,?,1,?,?,?)`,
          id, code, name, type, valueKind, JSON.stringify(config), sort, ts, ts,
        );
        if (Number(r?.changes ?? 0) > 0) newlySeeded.add(id);
      }
      // 会员折扣/优先级默认绑到两个会员商品（商品不存在时不绑，赠分与
      // 默认额度不绑定：赠分由商品 credits 承担，额度是默认档权益）
      for (const sku of ['creator', 'team']) {
        for (const [benefitId, sort] of [
          ['bt_member_writing_price', 10],
          ['bt_member_digital_human_price', 20],
          ['bt_member_priority', 30],
          // 新增权益只在模板首次种子时绑定，避免后台解绑后重启被重新绑回
          ...(newlySeeded.has('bt_member_digital_human_access')
            ? [['bt_member_digital_human_access', 40] as [string, number]] : []),
          ...(newlySeeded.has('bt_member_voice_access')
            ? [['bt_member_voice_access', 50] as [string, number]] : []),
          ...(newlySeeded.has('bt_member_custom_assets')
            ? [['bt_member_custom_assets', 60] as [string, number]] : []),
          ...(newlySeeded.has('bt_member_digital_quota')
            ? [['bt_member_digital_quota', 70] as [string, number]] : []),
          ...(newlySeeded.has('bt_member_tts_quota')
            ? [['bt_member_tts_quota', 80] as [string, number]] : []),
        ] as Array<[string, number]>) {
          this.run(
            `INSERT OR IGNORE INTO product_benefits (product_sku,benefit_id,sort_order)
             SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM products WHERE sku=?)`,
            sku, benefitId, sort, sku,
          );
        }
      }
      // 扣分表：与 api/common/pricing.ts 现价一致（写稿 4/会员 2、
      // 数字人 18/会员 15、AI 复盘 8、今日选题免费等）
      const prices: Array<[string, string, number, number, string, Record<string, unknown>, number]> = [
        // feature_key, label, base, member, unit, formula, sort
        ['writing', '写稿', 4, 2, '篇', { type: 'fixed' }, 10],
        ['rewrite_variants', '三版口播', 12, 12, '组', { type: 'fixed' }, 20],
        ['video_cover', '封面生图', 4, 4, '张', { type: 'fixed' }, 30],
        ['digital_human', '数字人口播成片', 18, 15, '条', { type: 'fixed' }, 40],
        ['ai_review', 'AI 复盘诊断', 8, 8, '次', { type: 'fixed' }, 50],
        ['transcription', '转写', 5, 5, '5分钟', { type: 'per_block', block_seconds: 300 }, 60],
        ['analysis', '爆款拆解', 5, 5, '条', { type: 'fixed' }, 70],
        ['knowledge_analysis', '知识库分析', 2, 2, '条', { type: 'per_item', min: 5, max: 60 }, 80],
        ['collection', '采集（免费）', 0, 0, '次', { type: 'fixed' }, 90],
        ['topic_daily', '今日选题', 0, 0, '次', { type: 'fixed' }, 100],
        ['image', '长文配图', 4, 4, '张', { type: 'per_image', max_images: 6 }, 110],
        // 增值项（组合定价购物车）：默认 0 免费，后台扣分表改价即时生效；
        // label 只存裸名，「增值 · 」前缀由 entitlements 拼行标签时统一加（存量带前缀行由 stripLabelPrefix 兜底）
        ['addon:resolution_1080p', '1080P 高清', 0, 0, '次', { type: 'addon', mode: 'fixed' }, 300],
        ['addon:subtitles', '字幕', 0, 0, '次', { type: 'addon', mode: 'fixed' }, 301],
        ['addon:lip_sync', '真口型驱动（预留）', 0, 0, '10秒', { type: 'addon', mode: 'per_unit', unit: '10秒' }, 302],
      ];
      for (const [key, label, base, member, unit, formula, sort] of prices) {
        this.run(
          `INSERT OR IGNORE INTO feature_prices
             (feature_key,label,base_price,member_price,unit,formula_json,refund_on_fail,show_in_table,sort_order,enabled)
           VALUES (?,?,?,?,?,?,1,1,?,1)`,
          key, label, base, member, unit, JSON.stringify(formula), sort,
        );
      }
      // 采集免费定版：存量库 collection 扣分行强制置 0（种子 INSERT OR IGNORE 不更新旧行）
      this.run(
        `UPDATE feature_prices SET label='采集（免费）', base_price=0, member_price=0,
           unit='次', formula_json='{"type":"fixed"}' WHERE feature_key='collection'`,
      );
      // meta-tactics-gateway 场景映射种子：默认资产留空待同步后在后台选
      const scenes: Array<[string, string]> = [
        ['writing', 'model'],
        ['cover', 'model'],
        ['production', 'digital_human'],
        ['tts', 'voice'],
      ];
      for (const [scene, assetKind] of scenes) {
        this.run(
          `INSERT OR IGNORE INTO gateway_scene_mappings
             (scene,asset_kind,default_external_id,allowlist_json,pricing_json,updated_at)
           VALUES (?,?,NULL,'[]','{}',?)`,
          scene, assetKind, ts,
        );
      }
    } catch (e) {
      this.logger.warn(`seedAdminConsole failed: ${(e as Error).message}`);
    }
  }

  private seed() {
    const user = this.get('SELECT id FROM users WHERE id = ?', DEMO_USER_ID);
    if (user) return;

    this.run(
      'INSERT INTO users (id,email,name,wechat_openid,created_at) VALUES (?,?,?,?,?)',
      DEMO_USER_ID,
      'wechat.9a91519807bb2a5e6174bf6164d5e1f2@wechat.invalid',
      '微信用户',
      'o_demo',
      now(),
    );

    this.run(
      'INSERT INTO workspaces (id,name,track,theme,owner_id,created_at) VALUES (?,?,?,?,?,?)',
      DEMO_WORKSPACE_ID,
      'AI自媒体工作台',
      'AI自媒体',
      'plum',
      DEMO_USER_ID,
      now(),
    );
    this.run(
      'INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)',
      uid(),
      DEMO_WORKSPACE_ID,
      DEMO_USER_ID,
      'owner',
    );
    this.run(`INSERT INTO profiles (workspace_id) VALUES (?)`, DEMO_WORKSPACE_ID);
    this.run(`INSERT INTO editorial_profiles (workspace_id) VALUES (?)`, DEMO_WORKSPACE_ID);
    this.run(
      'INSERT INTO workspace_settings (workspace_id,template,updated_at) VALUES (?,?,?)',
      DEMO_WORKSPACE_ID,
      'ai_media',
      now(),
    );

    this.run(
      'INSERT INTO balances (user_id,credits,member_sku,member_expires_at) VALUES (?,?,?,?)',
      DEMO_USER_ID,
      300,
      null,
      null,
    );

    const products: [string, string, string, number, number, number, string, number][] = [
      ['creator', 'membership', '日常创作会员', 8900, 1100, 30, '', 10],
      ['team', 'membership', '高频创作会员', 13900, 1800, 30, '本周首选 · 常用', 11],
      ['credits100', 'credits', '体验充值', 1000, 100, 0, '新手体验', 20],
      ['credits500', 'credits', '创作充值', 4500, 500, 0, '加赠 50 积分', 21],
      ['credits1200', 'credits', '常用充值', 9900, 1200, 0, '加赠 210 积分 · 最划算', 22],
    ];
    for (const [sku, kind, label, amount, credits, days, badge, order] of products) {
      this.run(
        'INSERT INTO products (sku,kind,label,amount_fen,credits,days,enabled,sort_order,badge,highlight) VALUES (?,?,?,?,?,?,?,?,?,?)',
        sku,
        kind,
        label,
        amount,
        credits,
        days,
        1,
        order,
        badge,
        sku === 'team' ? 1 : 0,
      );
    }

    this.run(
      'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      uid(),
      DEMO_USER_ID,
      DEMO_WORKSPACE_ID,
      'invite_bonus',
      'welcome',
      '学员福利邀请码赠送（300 积分）',
      300,
      300,
      now(),
    );

    this.run(
      'INSERT INTO referral_codes (code,user_id,created_at) VALUES (?,?,?)',
      'ctN9CPzLU_Nz',
      DEMO_USER_ID,
      now(),
    );

    this.run(
      'INSERT INTO announcements (id,title,body,level,created_at) VALUES (?,?,?,?,?)',
      uid(),
      '元弈梦媒 1.4 上线：一稿多吃支持 1～12 张图卡',
      '小红书图文现在可在确认后继续补生成剩余图卡；失败或中断会按实际消耗退分。',
      'info',
      now(),
    );
    this.run(
      'INSERT INTO announcements (id,title,body,level,created_at) VALUES (?,?,?,?,?)',
      uid(),
      '复盘同步助手已更新',
      '新版插件支持抖音 / 小红书后台一键同步，保留 Excel 手动导入。',
      'info',
      now(),
    );
  }
}
