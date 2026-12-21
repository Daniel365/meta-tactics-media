import { Injectable, OnModuleDestroy, OnModuleInit, Logger } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dropLegacyTables } from './drop-legacy-tables';

const SCHEMA = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  password_hash TEXT,
  name TEXT,
  wechat_openid TEXT,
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
  member_expires_at TEXT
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
  created_at TEXT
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
  highlight INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  sku TEXT,
  amount_fen INTEGER,
  credits INTEGER,
  status TEXT,
  created_at TEXT,
  paid_at TEXT
);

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
  created_at TEXT
);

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
  saved INTEGER DEFAULT 0,
  created_at TEXT,
  cover_url TEXT,
  aweme_id TEXT,
  -- 真实互动指标。NULL = 平台没回传该字段，绝不能当 0 参与判定
  -- （选题卡的「数据分析 · 部分指标待补」就是靠这些 NULL 算出来的）
  collects INTEGER,
  comments INTEGER,
  shares INTEGER,
  plays INTEGER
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
  created_at TEXT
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
  created_at TEXT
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
  created_at TEXT
);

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
  created_at TEXT,
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_models_key ON llm_models(workspace_id, key);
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
  sort_order   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT,
  updated_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_model_groups_key ON llm_model_groups(workspace_id, key);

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
  created_at TEXT
);

-- 场景路由：哪个环节用哪个模型。global 也是这里的普通一行，不是硬编码兜底
CREATE TABLE IF NOT EXISTS llm_scene_routes (
  workspace_id TEXT NOT NULL DEFAULT '',
  surface TEXT NOT NULL,
  kind TEXT NOT NULL,
  model_key TEXT NOT NULL,
  updated_at TEXT,
  PRIMARY KEY (workspace_id, surface, kind)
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
    this.logger.log(`sqlite ready: ${file}`);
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
    } catch (e) {
      this.logger.warn(`migrate sources metrics failed: ${(e as Error).message}`);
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
