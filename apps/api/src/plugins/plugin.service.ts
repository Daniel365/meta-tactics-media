import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import {
  detectBridgeAgents,
  engineSpec,
  getBridgeInstallJob,
  LOCAL_ENGINE_PLUGIN_ID,
  ownerScopeKey,
  setDisabledEngines,
  setAllDisabledEngines,
  startBridgeAgentInstall,
  type BridgeAgentStatus,
} from './local-engines';
import { assertAllowedUrl } from '../skills/skill.service';
import { runtimeConfigBool, runtimeConfigString } from '../config-center/runtime-config';
import { KnowledgeService } from '../knowledge/knowledge.service';
import {
  PLUGIN_TEMPLATES,
  canonicalizeManifest,
  configSchemaToLegacySettings,
  derivePluginState,
  derivePriceTypes,
  evaluateMemberGate,
  isPrivateHostname,
  legacySettingsToConfigSchema,
  normalizePluginName,
  normalizePricing,
  validateConfigValues,
  validateDeclarative,
  validateManifest,
  validateScript,
  PLUGIN_SCRIPT_TEMPLATE,
  type PluginConfigField,
  type PluginEntry,
  type PluginLifecycle,
  type PluginNextAction,
  type PluginPermission,
  type PluginPriceType,
  type PluginPricing,
  type PluginDeclarative,
  type PluginScript,
  type PluginState,
  type PluginType,
  type SystemCapability,
} from 'meta-plugin-core';
import { decryptValue, encryptValue } from '../config-center/dynamic-config.service';
import { checkPluginGate } from './plugin-gate';
import { PluginP2 } from './plugin-p2';

export interface PluginSlot {
  section: 'flow' | 'studio' | 'resources';
  label: string;
  path: string;
  icon?: string;
  order?: number;
  badge?: string;
}

/** 表单类型：未知值也允许出现在 manifest 里，前端降级成只读展示。 */
export type PluginSettingKind =
  | 'string'
  | 'text'
  | 'number'
  | 'boolean'
  | 'select'
  | 'password'
  | 'path'
  | 'url';

export interface PluginSettingOption {
  label: string;
  value: string;
}

export interface PluginSetting {
  key: string;
  label: string;
  type: PluginSettingKind | string;
  default?: string | number | boolean;
  /** 兼容 string[] 与 {label,value}[] 两种写法 */
  options?: Array<string | PluginSettingOption>;
  /**
   * 动态选项来源（select 用）：'installed-engines' = 本机已安装且已接入调用的本地引擎
   * （plugins/local-engines.ts 的探测结果，和插件中心「桥接与探测」同一份）。
   * 有它时 manifest 不写死 options，decorate() 会把解析后的 options 拼进下发的 schema。
   */
  optionsFrom?: string;
  help?: string;
  placeholder?: string;
  required?: boolean;
  group?: string;
  min?: number;
  max?: number;
  rows?: number;
  /** 兼容旧字段：等价于 type='password' */
  sensitive?: boolean;
}

export interface PluginManifest {
  /** manifest 规范版本（v1 起必填；旧 manifest 缺失时双读一版并明示） */
  manifest_version?: number;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | { name: string; homepage?: string };
  /** 提供方（生态署名，如 George / 元弈）；author 为 manifest 原署名 */
  provider?: string;
  icon?: string;
  capabilities?: string[];
  uiSlots?: PluginSlot[];
  page?: { title?: string; description?: string };
  settings?: PluginSetting[];
  /** 分发来源（P0 真市场）：有它才允许在线升级/卸载到磁盘，内置插件没有。 */
  source?: PluginSource;
  keywords?: string[];
  homepage?: string;
  license?: string;
  /** 分类：knowledge = 内置知识连接器（ima/Obsidian/飞书），进用户插件中心「知识连接」分类 */
  category?: string;
  /** 内置标识：随系统提供、用户自己装自己填，默认关闭 */
  builtin?: boolean;
  /** 知识连接器插件对应的连接器 provider（ima/obsidian/feishu）；状态与配置单一真相在知识连接器 */
  knowledge_provider?: string;
  /** admin = 管理端运维插件，不进用户插件中心 */
  surface?: string;
  /** 五类型（connector/tool/skill/extension_guide/local_bridge），旧 manifest 缺失时宿主推导 */
  type?: PluginType;
  /** 权限声明（能碰什么），与 capabilities（能干什么）拆开 */
  permissions?: PluginPermission[];
  /** 配置唯一定义（宿主渲染表单）；旧 settings 双读一版 */
  config_schema?: PluginConfigField[];
  /** 定价：免费/积分买断/按次使用积分 + 会员门槛，不开通订阅 */
  pricing?: PluginPricing;
  entry?: PluginEntry;
  lifecycle?: PluginLifecycle;
  min_app_version?: string;
  /** L1 声明式声明块（自制插件，entry.kind='declarative'） */
  declarative?: PluginDeclarative;
  /** L2 脚本声明块（entry.kind='script'；原文不进 manifest，加密存储） */
  script?: PluginScript;
}

/** 插件来源：当前只支持 GitHub raw（复用 skill.service 的白名单 + SSRF 防护）。 */
export interface PluginSource {
  type: 'github';
  repo: string; // owner/repo
  ref?: string;
  path?: string; // 仓库内插件目录
  sha256?: string; // 安装时算出的远端 manifest 原文哈希
}

/** registry 清单里的一条可发现插件（与本地已安装解耦）。 */
export interface PluginRegistryItem {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  provider?: string;
  icon?: string;
  keywords?: string[];
  capabilities?: string[];
  repo?: string;
  ref?: string;
  path?: string;
  sha256?: string;
  builtin?: boolean;
  category?: string;
  knowledge_provider?: string;
  /** 发现字段：与 manifest 一致不漂移（registry 只留发现面） */
  type?: PluginType;
  pricing?: PluginPricing;
  price_types?: PluginPriceType[];
}

/** 市场条目 = registry 条目 + 本地安装状态。 */
export interface PluginMarketItem extends PluginRegistryItem {
  installed: boolean;
  installedVersion: string | null;
  upgradable: boolean;
}

export interface InstallPluginDto {
  repo: string;
  ref?: string;
  path?: string;
  sha256?: string;
}

export interface InstallPluginResult {
  ok: boolean;
  plugin?: any;
  message?: string;
  manifestUrl?: string;
  sha256?: string;
}

export interface PluginEvent {
  at: string;
  kind: 'scan' | 'toggle' | 'settings' | 'probe' | 'engine';
  pluginId: string;
  ok?: boolean;
  detail?: string;
  /** 记录归属：详情记录层按 owner 过滤，管理员与用户事件互不可见 */
  owner_type?: 'user' | 'admin';
  owner_id?: string;
}

export interface PluginProbeResult {
  ok: boolean;
  online: boolean;
  latencyMs: number;
  detail: string;
  url?: string;
  agents?: Array<{ name: string; path: string }>;
  observedAt: string;
  /** 探测时间别名（全下划线新字段，observedAt 为旧字段双读一版） */
  checked_at: string;
  /** server=服务端真探测；client_report=本体在浏览器，服务端无法确认、等前端上报（不假阳性） */
  source: 'server' | 'client_report';
  state?: PluginState;
  next_action?: PluginNextAction;
}

const now = () => new Date().toISOString();
const RAW_BASE = 'https://raw.githubusercontent.com';
const FETCH_TIMEOUT_MS = 8000;
const MAX_MANIFEST_BYTES = 512 * 1024;

/** 极简 semver 比较：a > b 返回正、相等 0、小于返回负。非数字段按字符串比。 */
const compareVersion = (a: string, b: string): number => {
  const pa = String(a ?? '').split('.');
  const pb = String(b ?? '').split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** 需要桥接的能力判定：前端 types/plugin.ts 的 pluginNeedsBridge 与此完全一致。 */
const needBridge = (m: PluginManifest) =>
  (m.capabilities ?? []).some(
    (c) => c === 'local.agent' || c === 'offline' || /^local\./i.test(c) || /bridge/i.test(c),
  );

const normalizeOptions = (options?: Array<string | PluginSettingOption>): PluginSettingOption[] =>
  (options ?? [])
    .map((o) => (typeof o === 'string' ? { label: o, value: o } : o))
    .filter((o): o is PluginSettingOption => !!o && typeof o.value === 'string');

/**
 * 旧配置键 → 新键映射（双读双写一版）：读时旧键兜底、写时新旧同写，
 * 下一主版本删旧键。bridgeHost/bridgePort 是桥接旧键，enabledHint 是旧驼峰键。
 */
const LEGACY_CONFIG_ALIASES: Record<string, string> = {
  bridgeHost: 'host',
  bridgePort: 'port',
  enabledHint: 'enabled_hint',
};
const LEGACY_CONFIG_REVERSE: Record<string, string> = Object.fromEntries(
  Object.entries(LEGACY_CONFIG_ALIASES).map(([oldKey, newKey]) => [newKey, oldKey]),
);

/** 敏感值回显掩码：只露末 4 位（与知识连接器 maskSecret 同口径） */
const maskConfigSecret = (v: any): string => {
  const s = String(v ?? '');
  if (!s) return '';
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`;
};
const isMaskedSecret = (v: any): boolean => typeof v === 'string' && v.includes('*');

/**
 * 插件运行时（P1）。
 *
 * 约定：项目根 plugins/<id>/manifest.json 就是一个插件。扫描到本地目录即注册，
 * 默认启用；启停/配置落 sqlite，manifest 是唯一真源（删目录即消失）。
 * ui-slots 供前端侧栏聚合，capabilities 只是能力声明，不做权限沙箱（P3 才做）。
 *
 * P2（插件中心 V2）：settings 走 manifest schema 校验后落 plugins.config；
 * probe 真实检测本机 codex / opencode 可执行（3s 超时）；事件走内存环形缓冲，
 * 不新增表也不造假——没有记录时前端显示空态。
 */

/**
 * 系统能力清单（宿主注册，§6.1）：L1 声明式插件只能声明清单内能力，
 * 每项能力绑定所需授权 permission_key，调用时服务端逐项强制。
 * executable=false 的能力可声明但调用明示未接通，不假成功（生成类能力
 * 涉及积分报价确认，接通前不开放执行）。
 */
export const SYSTEM_CAPABILITIES: SystemCapability[] = [
  { key: 'knowledge.read', label: '读取知识资料', description: '通过连接器读取外部资料供创作使用', permission_key: 'data.read', executable: true },
  { key: 'knowledge.import', label: '导入知识资料', description: '把外部条目导入选题池或素材库', permission_key: 'data.write', executable: false },
  { key: 'material.read', label: '读取素材', description: '只读你选中的素材', permission_key: 'data.read', executable: false },
  { key: 'topic.read', label: '读取选题', description: '只读选题池条目', permission_key: 'data.read', executable: false },
  { key: 'text.generate', label: '生成文本', description: '调用文本模型生成（消耗积分，调用前确认）', permission_key: 'credits.spend', executable: false },
  { key: 'image.generate', label: '生成图片', description: '调用生图模型（消耗积分，调用前确认）', permission_key: 'credits.spend', executable: false },
  { key: 'publish.prepare', label: '准备发布', description: '生成发布草稿，不代提交', permission_key: 'data.write', executable: false },
  { key: 'notify.send', label: '发送通知', description: '给自己发站内通知', permission_key: 'data.write', executable: false },
  { key: 'profile.read', label: '只读消费画像', description: '只读用户授权分析的画像结论（逐插件授权+审计，不读原始数据）', permission_key: 'data.read', executable: true },
];

export type PluginOwnerType = 'user' | 'admin';

@Injectable()
export class PluginService implements OnModuleInit {
  private readonly logger = new Logger(PluginService.name);
  private readonly manifests = new Map<string, PluginManifest>();
  /** 最近事件（内存环形缓冲，最多 60 条；重启即清空，前端需容忍空态） */
  private readonly recent: PluginEvent[] = [];
  private readonly maxEvents = 60;
  private warnedPlaintext = false;
  /** P2 业务层（沙箱/市场/付费）：host 注入本服务内部能力 */
  readonly p2 = new PluginP2(this);

  constructor(
    private readonly db: StorageService,
    /** 内置知识连接器插件的状态/启停委托知识服务（单一真相）；e2e 直构时可缺省 */
    @Optional() private readonly knowledge?: KnowledgeService,
  ) {}

  /** 插件目录现算：配置中心 system.plugins_dir（env PLUGINS_DIR 回落）优先，改后重新扫描生效 */
  private get dir(): string {
    const configured = runtimeConfigString('system.plugins_dir').trim();
    const candidates = [
      configured || undefined,
      path.resolve(process.cwd(), 'plugins'),
      path.resolve(process.cwd(), '../plugins'),
      path.resolve(process.cwd(), '../../plugins'),
      path.resolve(__dirname, '../../../../plugins'),
      path.resolve(__dirname, '../../../plugins'),
    ].filter(Boolean) as string[];
    return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
  }

  onModuleInit() {
    this.db.run(`CREATE TABLE IF NOT EXISTS plugins (
      id TEXT PRIMARY KEY,
      enabled INTEGER DEFAULT 1,
      config TEXT DEFAULT '{}',
      installed_at TEXT,
      updated_at TEXT
    )`);
    // 本地引擎的手动启停状态（已安装但不想用的引擎）：只影响桥接清单/模型接入，不卸载程序
    // owner_type+owner_user_id 双键：user=users.id，admin=admin_users.id，两边状态互不可见
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_engine_state (
      owner_type TEXT NOT NULL DEFAULT 'user',
      owner_user_id TEXT NOT NULL DEFAULT '',
      plugin_id TEXT NOT NULL,
      engine_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT,
      PRIMARY KEY (owner_type, owner_user_id, plugin_id, engine_id)
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_user_state (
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
    )`);
    // P0 加列幂等（storage 迁移 plugin_center_p0_v1 为主路径，这里兜底启动顺序）
    try {
      const cols = this.db.all<{ name: string }>('PRAGMA table_info(plugin_user_state)').map((c) => c.name);
      const add: Array<[string, string]> = [
        ['config_version', 'INTEGER NOT NULL DEFAULT 1'],
        ['permissions_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['installed_at', 'TEXT'],
      ];
      for (const [col, def] of add) {
        if (cols.length && !cols.includes(col)) {
          this.db.run(`ALTER TABLE plugin_user_state ADD COLUMN ${col} ${def}`);
        }
      }
    } catch (e) {
      this.logger.warn(`plugin_user_state add columns deferred: ${(e as Error).message}`);
    }

    // ── P1 表（自制 L1/分享/审计/水印/授权来源；storage 迁移 plugin_center_p1_v1
    //    为主路径含备份对账，这里幂等兜底启动顺序，应用层与既有配置不动） ──
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_custom_manifests (
      owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      manifest_json TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
      source_kind TEXT NOT NULL DEFAULT 'self', source_hash TEXT NOT NULL DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'unreviewed', distribution_mark TEXT NOT NULL DEFAULT '',
      created_at TEXT, updated_at TEXT,
      PRIMARY KEY (owner_type, owner_user_id, plugin_id)
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_shares (
      share_code TEXT PRIMARY KEY, author_owner_type TEXT NOT NULL, author_owner_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL, manifest_json TEXT NOT NULL, manifest_hash TEXT NOT NULL,
      author_id TEXT NOT NULL, author_name TEXT NOT NULL DEFAULT '',
      review_status TEXT NOT NULL DEFAULT 'unreviewed', distribution_mark TEXT NOT NULL DEFAULT '',
      created_at TEXT, revoked INTEGER NOT NULL DEFAULT 0
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_audit_logs (
      id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
      author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
      actor_owner_type TEXT NOT NULL DEFAULT '', actor_owner_id TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL, capability TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1,
      detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT
    )`);
    this.db.run('CREATE INDEX IF NOT EXISTS idx_plugin_audit_actor ON plugin_audit_logs(actor_owner_type, actor_owner_id, created_at)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_plugin_audit_author ON plugin_audit_logs(author_owner_type, author_owner_id, created_at)');
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_distribution_marks (
      mark TEXT PRIMARY KEY, plugin_id TEXT NOT NULL,
      author_owner_type TEXT NOT NULL DEFAULT '', author_owner_id TEXT NOT NULL DEFAULT '',
      distributed_to_owner_type TEXT NOT NULL DEFAULT '', distributed_to_owner_id TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT 'share', source_hash TEXT NOT NULL DEFAULT '', created_at TEXT
    )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS plugin_grants (
      owner_type TEXT NOT NULL, owner_user_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      grant_source TEXT NOT NULL, created_at TEXT,
      PRIMARY KEY (owner_type, owner_user_id, plugin_id, grant_source)
    )`);
    // P2 表（沙箱/市场/付费）：只加表加列，storage 迁移 plugin_center_p2_v1 为主路径
    try { this.p2.ensureTables(); } catch (e) {
      this.logger.warn(`plugin p2 tables deferred: ${(e as Error).message}`);
    }
    this.loadEngineState();
    this.scan();
    // 内置五插件种子上架免费档（§11.7，幂等）
    this.p2.seedBuiltinMarket();
    this.logger.log(`plugin runtime ready: ${this.dir} (${this.manifests.size} plugins)`);
  }

  /**
   * 扫目录。只在 onModuleInit 调一次——删掉 plugins/<id> 后进程不会自己察觉，
   * 得重启 API 才生效。tsc 增量模式对「只改 mtime」的文件可能直接跳过，
   * 所以靠 touch 触发不了重启，要真改内容。
   */
  scan() {
    this.manifests.clear();
    if (!fs.existsSync(this.dir)) {
      this.logger.warn(`plugins dir missing: ${this.dir}`);
      this.record({ kind: 'scan', pluginId: '*', ok: false, detail: `插件目录不存在: ${this.dir}` });
      return;
    }
    for (const entry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.dir, entry.name, 'manifest.json');
      if (!fs.existsSync(file)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(file, 'utf8')) as PluginManifest;
        if (!m?.id || !m?.name) {
          this.logger.warn(`plugin ${entry.name}: manifest missing id/name`);
          continue;
        }
        // manifest v1 校验（meta-plugin-core 同一份）：内置不合规是发布事故记 error；
        // 旧 manifest 双读一版只查 id 安全，冒名内置 id 一律拒绝注册。
        const validation = validateManifest(m, { allowLegacy: m.manifest_version == null });
        if (!validation.ok) {
          const impersonate = validation.errors.some((e) => e.includes('保留名') || e.includes('保留命名空间'));
          this.logger.warn(
            `plugin ${entry.name}: manifest 校验未通过${impersonate ? '（冒名拦截，不注册）' : ''} — ${validation.errors.join('；')}`,
          );
          if (impersonate) continue;
        }
        this.manifests.set(m.id, m);
        const ts = now();
        this.db.run(
          `INSERT INTO plugins(id,enabled,config,installed_at,updated_at) VALUES(?,1,'{}',?,?)
           ON CONFLICT(id) DO NOTHING`,
          m.id,
          ts,
          ts,
        );
      } catch (e) {
        this.logger.warn(`plugin ${entry.name}: invalid manifest — ${(e as Error).message}`);
      }
    }
    this.record({
      kind: 'scan',
      pluginId: '*',
      ok: true,
      detail: `扫描 ${this.dir}，共 ${this.manifests.size} 个插件`,
    });
  }

  private record(e: Omit<PluginEvent, 'at'>) {
    this.recent.unshift({ ...e, at: now() });
    if (this.recent.length > this.maxEvents) this.recent.length = this.maxEvents;
  }

  /**
   * 全量事件或某个插件的事件（* 为目录级扫描事件）。
   * 带 owner 查询时只回本人记录（无归属的扫描/全局事件不混进详情记录层），
   * 保证管理员独立中心与用户端记录互不可见。
   */
  events(id?: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user'): PluginEvent[] {
    if (!id) return [...this.recent];
    if (ownerUserId) {
      return this.recent.filter(
        (e) => e.pluginId === id && e.owner_type === ownerType && e.owner_id === ownerUserId,
      );
    }
    return this.recent.filter((e) => e.pluginId === id || (e.pluginId === '*' && e.kind === 'scan'));
  }


  // ───────────────────────── P1 基础：审计/作者/会员 ─────────────────────────

  /** 审计落库（§12.4）：只记谁/何时/哪个插件/结果，detail 由调用方保证不含凭证正文。 */
  private audit(entry: {
    plugin_id: string;
    action: string;
    actor_owner_type: PluginOwnerType;
    actor_owner_id: string;
    author_owner_type?: string;
    author_owner_id?: string;
    capability?: string;
    ok?: boolean;
    detail?: Record<string, any>;
  }) {
    try {
      this.db.run(
        `INSERT INTO plugin_audit_logs(id,plugin_id,author_owner_type,author_owner_id,actor_owner_type,actor_owner_id,action,capability,ok,detail_json,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        randomUUID(), entry.plugin_id,
        entry.author_owner_type ?? '', entry.author_owner_id ?? '',
        entry.actor_owner_type, entry.actor_owner_id,
        entry.action, entry.capability ?? '', entry.ok === false ? 0 : 1,
        JSON.stringify(entry.detail ?? {}), now(),
      );
    } catch (e) {
      this.logger.warn(`plugin audit failed: ${(e as Error).message}`);
    }
  }

  /** 作者身份标识：按账号派生稳定 author_id（不露账号原文），展示名取 manifest 自报。 */
  private authorIdentity(ownerType: PluginOwnerType, ownerId: string, manifest?: PluginManifest, source: 'self' | 'share' | 'builtin' = 'self') {
    const authorName = typeof manifest?.author === 'string'
      ? manifest.author
      : manifest?.author?.name ?? '';
    return {
      author_id: source === 'builtin' ? 'builtin' : `author_${sha256(`${ownerType}:${ownerId}`).slice(0, 16)}`,
      display_name: authorName || '未署名作者',
      verified: source === 'builtin',
      source,
    };
  }

  /** manifest 来源哈希：规范化序列化 sha256，分享生成与导入复算同一口径。 */
  private manifestHash(manifest: unknown): string {
    return sha256(canonicalizeManifest(manifest));
  }

  private customRow(id: string, ownerUserId: string, ownerType: PluginOwnerType) {
    if (!ownerUserId) return null;
    try {
      return this.db.get<any>(
        'SELECT * FROM plugin_custom_manifests WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ownerType, ownerUserId, id,
      ) ?? null;
    } catch { return null; }
  }

  private customManifests(ownerUserId: string, ownerType: PluginOwnerType): Array<{ manifest: PluginManifest; row: any }> {
    if (!ownerUserId) return [];
    try {
      return this.db.all<any>(
        'SELECT * FROM plugin_custom_manifests WHERE owner_type=? AND owner_user_id=? ORDER BY created_at',
        ownerType, ownerUserId,
      ).map((row) => ({ manifest: this.parse(row.manifest_json) as PluginManifest, row }))
        .filter((x) => x.manifest?.id);
    } catch { return []; }
  }

  /** 统一解析：内置目录优先，其次本人自制（owner 隔离，他人自制不可见）。 */
  private resolveManifest(id: string, ownerUserId = '', ownerType: PluginOwnerType = 'user'):
    { manifest: PluginManifest; custom: any | null } | null {
    const builtin = this.manifests.get(id);
    if (builtin) return { manifest: builtin, custom: null };
    const row = this.customRow(id, ownerUserId, ownerType);
    if (!row) return null;
    const manifest = this.parse(row.manifest_json) as PluginManifest;
    return manifest?.id ? { manifest, custom: row } : null;
  }

  /** 当前会员等级：creator=会员、team=Pro 会员（products 种子口径）；管理员独立中心按 Pro。 */
  private currentMemberTier(ownerUserId: string, ownerType: PluginOwnerType): string {
    if (ownerType === 'admin') return 'pro';
    if (!ownerUserId) return 'none';
    try {
      const bal = this.db.get<any>('SELECT member_sku, member_expires_at FROM balances WHERE user_id=?', ownerUserId);
      if (!bal?.member_sku) return 'none';
      if (bal.member_expires_at && String(bal.member_expires_at) <= now()) return 'none';
      if (bal.member_sku === 'team') return 'pro';
      return 'member';
    } catch { return 'none'; }
  }

  /** 会员门槛校验（§13）：买断优先/试用/按次/会员双通道，授权服务端记录为准 */
  memberGate(manifest: PluginManifest, ownerUserId = '', ownerType: PluginOwnerType = 'user') {
    return this.p2.memberGate(manifest, ownerType, ownerUserId);
  }
  /**
   * 本人接入状态行。无行 = 未安装（P0 收紧语义）：存量用户已在迁移
   * plugin_center_p0_v1 回填保现状，新用户须在插件中心安装启用才有行。
   * 不继承全局，避免串号。
   */
  private row(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    if (ownerUserId) {
      return this.db.get<any>(
        `SELECT plugin_id AS id, enabled, config, config_version, permissions_json,
                installed_at, updated_at
         FROM plugin_user_state WHERE owner_type=? AND owner_user_id=? AND plugin_id=?`,
        ownerType, ownerUserId, id,
      ) ?? null;
    }
    return this.db.get<any>('SELECT * FROM plugins WHERE id = ?', id) ?? null;
  }

  private upsertUserState(
    ownerUserId: string,
    id: string,
    patch: { enabled?: boolean; config?: Record<string, any>; permissions?: Record<string, boolean> },
    ownerType: 'user' | 'admin' = 'user',
  ) {
    const cur = this.row(id, ownerUserId, ownerType);
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_user_state(owner_type,owner_user_id,plugin_id,enabled,config,config_version,permissions_json,installed_at,updated_at)
       VALUES (?,?,?,?,?,1,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
         enabled=excluded.enabled, config=excluded.config, config_version=1,
         permissions_json=excluded.permissions_json,
         installed_at=COALESCE(plugin_user_state.installed_at, excluded.installed_at),
         updated_at=excluded.updated_at`,
      ownerType, ownerUserId, id,
      // 新行默认未启用：配置/授权先行不等于启用，启用只走 toggle（安装=启用入口）
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (cur ? cur.enabled : 0),
      JSON.stringify(patch.config ?? this.parse(cur?.config)),
      JSON.stringify(patch.permissions ?? this.parse(cur?.permissions_json)),
      cur?.installed_at ?? ts,
      ts,
    );
  }

  private parse(v: any) {
    try {
      return v ? JSON.parse(v) : {};
    } catch {
      return {};
    }
  }

  /** select 的候选选项：静态 manifest.options，或按 optionsFrom 动态生成 */
  private async resolveOptions(s: PluginSetting, ownerUserId = '', ownerType: 'user' | 'admin' = 'user'): Promise<PluginSettingOption[]> {
    if (s.optionsFrom === 'installed-engines') {
      // 和「桥接与探测」的已安装引擎同一份检测：只列装了的、已启用的、且已接入非交互调用（chat）的引擎
      const engines = await detectBridgeAgents(false, ownerScopeKey(ownerType, ownerUserId));
      return engines
        .filter((e) => e.installed && e.enabled && e.chat)
        .map((e) => ({ value: e.id, label: `${e.label}（${e.id}）` }));
    }
    return normalizeOptions(s.options);
  }

  /**
   * 拼给前端的 settings schema：optionsFrom 的动态选项在这里解析成真实 options。
   * 当前已保存（或默认）的值不在候选里（引擎被卸载）时补一项「（未安装）」，避免下拉显示空白。
   */
  private async resolveSettings(
    settings: PluginSetting[],
    config: Record<string, any>,
    ownerUserId = '',
    ownerType: 'user' | 'admin' = 'user',
  ): Promise<PluginSetting[]> {
    const out: PluginSetting[] = [];
    for (const s of settings) {
      if (!s.optionsFrom) {
        out.push(s);
        continue;
      }
      const options = await this.resolveOptions(s, ownerUserId, ownerType);
      const cur = String(config?.[s.key] ?? s.default ?? '').trim();
      if (cur && !options.some((o) => o.value === cur)) {
        options.push({ value: cur, label: `${cur}（未安装）` });
      }
      out.push({ ...s, options });
    }
    return out;
  }

  /** 内置知识连接器插件判定：manifest 声明 category=knowledge + knowledge_provider */
  private isKnowledge(m: PluginManifest): boolean {
    return m.category === 'knowledge' && !!m.knowledge_provider;
  }

  /**
   * 可见性边界：管理端运维插件（surface=admin）不进用户插件中心；
   * 知识连接器只进用户插件中心——管理员独立中心本期不做（owner 隔离预留），
   * 3102 看不见用户知识连接与配置。
   */
  private visible(m: PluginManifest, ownerType: 'user' | 'admin'): boolean {
    if (ownerType === 'admin') return !this.isKnowledge(m);
    return m.surface !== 'admin';
  }


  /** manifest 归一化视图：v1 字段缺失时宿主推导并明示（旧 manifest 双读一版，不静默猜价格） */
  private normalizeManifest(m: PluginManifest) {
    const type: PluginType = m.type
      ?? (this.isKnowledge(m) ? 'connector' : needBridge(m) ? 'local_bridge' : 'tool');
    const category = m.category ?? (type === 'local_bridge' ? 'model' : type === 'extension_guide' ? 'publish' : 'other');
    const configSchema: PluginConfigField[] = m.config_schema
      ?? legacySettingsToConfigSchema(m.settings as any);
    const pricing = normalizePricing(m.pricing);
    return {
      type,
      category,
      permissions_declared: m.permissions ?? [],
      config_schema: configSchema,
      pricing,
      price_types: derivePriceTypes(pricing),
      entry: m.entry ?? { kind: type === 'connector' || type === 'tool' || type === 'skill' ? 'builtin' : 'external' },
      lifecycle: m.lifecycle ?? { install: 'enable_only', uninstall: 'keep_or_purge' },
      manifest_version: m.manifest_version ?? null,
    };
  }

  /**
   * 授权开关当前值：内置缺省已授权（安装确认口径，显式 false 才算撤销）；
   * 自制 L1 默认拒绝、逐项显式授权才为 true（§6.2 权限逐项授权服务端强制）。
   */
  private grantedPermissions(m: PluginManifest, stored: Record<string, any>, custom = false): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const perm of m.permissions ?? []) {
      out[perm.key] = custom ? stored?.[perm.key] === true : stored?.[perm.key] !== false;
    }
    return out;
  }

  /** 配置读映射：旧键兜底新键（bridgeHost→host 等），新键优先 */
  private readConfig(raw: Record<string, any>): Record<string, any> {
    const out = { ...(raw ?? {}) };
    for (const [oldKey, newKey] of Object.entries(LEGACY_CONFIG_ALIASES)) {
      if (out[newKey] === undefined && out[oldKey] !== undefined) out[newKey] = out[oldKey];
    }
    return out;
  }

  /** 配置写双写：新键落库时旧键同写一版，旧前端/旧探测仍读得到 */
  private dualWriteConfig(config: Record<string, any>): Record<string, any> {
    const out = { ...config };
    for (const [newKey, oldKey] of Object.entries(LEGACY_CONFIG_REVERSE)) {
      if (out[newKey] !== undefined) out[oldKey] = out[newKey];
    }
    return out;
  }

  private isSensitiveField(f: PluginConfigField): boolean {
    return f.sensitive === true || f.type === 'secret';
  }

  /** 敏感字段加密落库（配置中心同一套 AES-256-GCM）；无主密钥明文回落并 warn 明示 */
  private encryptSecret(plain: string): string {
    if (process.env.CONFIG_MASTER_KEY) return encryptValue(plain);
    if (!this.warnedPlaintext) {
      this.warnedPlaintext = true;
      this.logger.warn('CONFIG_MASTER_KEY 未配置，插件敏感配置将以明文落库（仅限开发环境，生产必须配置主密钥）');
    }
    return plain;
  }

  /** 对外配置视图：敏感字段脱敏回显，绝不回明文/密文 */
  private publicConfig(m: PluginManifest, config: Record<string, any>): Record<string, any> {
    const out = { ...config };
    for (const f of this.normalizeManifest(m).config_schema) {
      if (this.isSensitiveField(f) && out[f.key]) {
        // 密文先解密再掩码（只露明文末 4 位），解密失败只回全掩码不露密文
        let plain = String(out[f.key]);
        if (plain.startsWith('enc:v1:')) {
          try { plain = decryptValue(plain); } catch { plain = ''; }
        }
        out[f.key] = plain ? maskConfigSecret(plain) : '****';
      }
    }
    return out;
  }

  /** 必填配置是否齐（有值或有默认值）；未齐给未就绪原因 */
  private missingRequired(m: PluginManifest, config: Record<string, any>): string[] {
    const schema = this.normalizeManifest(m).config_schema;
    const { visible_keys } = validateConfigValues(schema, {}, { prev: config });
    return schema
      .filter((f) => f.required && visible_keys.includes(f.key))
      .filter((f) => {
        const v = config?.[f.key] ?? f.default;
        return v === undefined || v === null || String(v).trim() === '';
      })
      .map((f) => f.label || f.key);
  }

  private async decorate(m: PluginManifest, ownerUserId = '', ownerType: 'user' | 'admin' = 'user', customRow: any = null) {
    const norm = this.normalizeManifest(m);
    const sanitizedManifest = this.p2.sanitizeManifest(m);
    const base = {
      ...sanitizedManifest,
      manifest_version: norm.manifest_version,
      type: norm.type,
      category: norm.category,
      permissions_declared: norm.permissions_declared,
      config_schema: norm.config_schema,
      pricing: norm.pricing,
      price_types: norm.price_types,
      entry: norm.entry,
      lifecycle: norm.lifecycle,
      // P1：价格标识/会员引导/作者身份/审核与来源标识统一派生下发
      member_gate: this.memberGate(m, ownerUserId, ownerType),
      author_identity: customRow
        ? {
            author_id: customRow.author_id,
            display_name: customRow.author_name || '未署名作者',
            verified: false,
            source: customRow.source_kind === 'share' ? 'share' : 'self',
          }
        : this.authorIdentity(ownerType, ownerUserId, m, 'builtin'),
      review_status: customRow ? customRow.review_status : 'builtin',
      source_kind: customRow ? customRow.source_kind : 'builtin',
      source_hash: customRow ? customRow.source_hash : null,
      distribution_mark: customRow ? customRow.distribution_mark : null,
      is_custom: !!customRow,
      grant_source: this.memberGate(m, ownerUserId, ownerType).grant_source,
      market: (() => {
        try {
          const listing = this.db.get<any>(
            'SELECT status,current_version,is_builtin FROM plugin_market_listings WHERE plugin_id=?', m.id,
          );
          if (!listing) return null;
          const install = ownerUserId ? this.db.get<any>(
            'SELECT version,status FROM plugin_market_installs WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
            ownerType, ownerUserId, m.id,
          ) : null;
          return {
            listed: listing.status === 'approved',
            status: listing.status,
            current_version: listing.current_version,
            is_builtin: !!listing.is_builtin,
            installed_version: install?.version ?? null,
            update_available: !!install && install.status === 'installed'
              && !!listing.current_version && install.version !== listing.current_version,
          };
        } catch { return null; }
      })(),
    };
    if (this.isKnowledge(m)) {
      // 单一真相：启停/安装/连接状态/分级授权全部派生自知识连接器（knowledge_connectors），
      // 不读不写 plugin_user_state，避免两套状态打架；配置与凭证不进插件列表。
      const ks = ownerUserId && this.knowledge
        ? this.knowledge.pluginState(ownerUserId, m.knowledge_provider!)
        : null;
      const installed = !!ks?.installed;
      const enabled = !!ks?.enabled;
      const ready = ks?.status === 'ready';
      const derived = derivePluginState({
        installed,
        enabled,
        ready,
        not_ready_reason: ks && installed && enabled ? ks.status_message : undefined,
        next_action: ks?.status === 'error' ? 'reconnect' : 'configure',
        ready_message: ks?.status_message,
      });
      return {
        ...base,
        settings: [],
        enabled,
        installed,
        config: {},
        config_version: 1,
        permissions: ks?.permissions ?? { read: true, import: false, write: false },
        installed_at: installed ? ks!.updated_at : null,
        state: derived.state,
        status_message: installed ? derived.status_message : '未安装 · 默认关闭，安装后按分级授权连接',
        next_action: derived.next_action,
        knowledge: ks
          ? {
              provider: ks.provider,
              installed: ks.installed,
              status: ks.status,
              status_message: ks.status_message,
              index_entry_count: ks.index_entry_count,
              updated_at: ks.updated_at,
            }
          : {
              provider: m.knowledge_provider,
              installed: false,
              status: 'disabled',
              status_message: '未安装：默认关闭，安装后按分级授权连接',
              index_entry_count: 0,
              updated_at: null,
            },
      };
    }
    const r = this.row(m.id, ownerUserId, ownerType);
    // 全局上下文（无 owner）：plugins 表有行即已装，开关看全局 enabled
    const installed = ownerUserId ? !!r : !!r;
    const enabled = !!r?.enabled;
    const config = this.readConfig(this.parse(r?.config));
    const storedPerms = this.parse(r?.permissions_json);
    const missing = this.missingRequired(m, config);
    let ready = false;
    let notReadyReason: string | undefined;
    let nextAction: PluginNextAction = 'configure';
    let readyMessage: string | undefined;
    if (installed && enabled) {
      if (missing.length) {
        notReadyReason = `还差填写${missing.join('、')}`;
      } else if (norm.type === 'extension_guide') {
        // 本体在浏览器：服务端无法确认扩展连接，不假阳性，等前端 client_report 覆盖展示
        notReadyReason = '扩展连接状态由浏览器检测，服务端无法确认';
        nextAction = 'reconnect';
      } else if (customRow) {
        // 自制 L1：配置齐 + 声明能力所需授权齐才就绪，未授权明示去授权
        const granted = this.grantedPermissions(m, storedPerms, true);
        const needPerms = new Set<string>();
        for (const capKey of m.declarative?.system_capabilities ?? m.script?.system_capabilities ?? []) {
          const cap = SYSTEM_CAPABILITIES.find((c) => c.key === capKey);
          if (cap?.permission_key) needPerms.add(cap.permission_key);
        }
        if (m.entry?.kind === 'script') {
          if ((m.script?.network_domains ?? []).length) needPerms.add('network.fetch');
          if ((m.script?.data_categories ?? []).length) needPerms.add('data.read');
          if ((m.script?.file_scope_keys ?? []).length) {
            if ((m.permissions ?? []).some((x) => x.key === 'file.read_scoped')) needPerms.add('file.read_scoped');
            if ((m.permissions ?? []).some((x) => x.key === 'file.write_scoped')) needPerms.add('file.write_scoped');
          }
          if (m.script?.credits_cap_per_run != null || m.script?.credits_cap_per_day != null) needPerms.add('credits.spend');
        }
        const lacking = [...needPerms].filter((k) => !granted[k]);
        if (lacking.length) {
          notReadyReason = '还差授权：请在详情逐项开启所需权限';
          nextAction = 'authorize';
        } else {
          ready = true;
          readyMessage = customRow.review_status === 'unreviewed' && customRow.source_kind === 'share'
            ? '就绪 · 用户分享，未经审核'
            : '就绪 · 自制插件';
        }
      } else if (norm.type === 'local_bridge') {
        const engines = await detectBridgeAgents(false, ownerScopeKey(ownerType, ownerUserId));
        const usable = engines.filter((e) => e.installed && e.enabled);
        if (usable.length) {
          ready = true;
          readyMessage = `就绪 · 本机可用引擎 ${usable.map((e) => e.label).join(' / ')}`;
        } else {
          notReadyReason = '本机未发现可用的本地引擎';
          nextAction = 'reconnect';
        }
      } else {
        ready = true;
        readyMessage = '就绪';
      }
    }
    const derived = derivePluginState({
      installed,
      enabled,
      ready,
      not_ready_reason: notReadyReason,
      next_action: nextAction,
      ready_message: readyMessage,
    });
    const settingsResolved = await this.resolveSettings(
      (m.settings ?? configSchemaToLegacySettings(norm.config_schema)) as PluginSetting[],
      config,
      ownerUserId,
      ownerType,
    );
    // 动态选项（options_from）只在 settings 里解析成真实候选；合并回
    // config_schema（配置唯一定义），两端表单下拉都有候选，不各写一份解析逻辑
    const settingsByKey = new Map(settingsResolved.map((s) => [s.key, s]));
    const configSchema = norm.config_schema.map((f) => {
      if (f.options?.length) return f;
      const options = normalizeOptions(settingsByKey.get(f.key)?.options);
      return options.length ? { ...f, options } : f;
    });
    return {
      ...base,
      config_schema: configSchema,
      settings: settingsResolved,
      enabled,
      installed,
      config: this.publicConfig(m, config),
      config_version: Number(r?.config_version ?? 1),
      permissions: this.grantedPermissions(m, storedPerms, !!customRow),
      installed_at: r?.installed_at ?? null,
      state: derived.state,
      status_message: derived.status_message,
      next_action: derived.next_action,
    };
  }

  /**
   * 统一列表（P1）：内置 + 本人自制 L1。
   * George 定版（2026-12-30）：技能与插件分开，技能中心独立保留，
   * 插件中心只管插件——列表不并入技能、不动技能数据。
   * opts.workspace_id/include_skills 仅为接口兼容保留，不再影响结果。
   */
  async list(
    ownerUserId = '',
    ownerType: 'user' | 'admin' = 'user',
    opts: { workspace_id?: string; include_skills?: boolean; type?: string } = {},
  ) {
    const builtin = await Promise.all(
      Array.from(this.manifests.values())
        .filter((m) => this.visible(m, ownerType))
        .map((m) => this.decorate(m, ownerUserId, ownerType)),
    );
    const custom = await Promise.all(
      this.customManifests(ownerUserId, ownerType)
        .filter(({ manifest }) => !this.manifests.has(manifest.id))
        .map(({ manifest, row }) => this.decorate(manifest, ownerUserId, ownerType, row)),
    );
    const all = [...builtin, ...custom];
    return opts.type ? all.filter((x: any) => x.type === opts.type) : all;
  }

  async detail(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user', workspaceId = '') {
    void workspaceId; // 兼容旧参数：技能已与插件分开，不再映射
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    if (!resolved || (!resolved.custom && !this.visible(resolved.manifest, ownerType))) return null;
    return this.decorate(resolved.manifest, ownerUserId, ownerType, resolved.custom);
  }

  /** 侧栏聚合：只返回启用插件的 slot。全局路由，不带 workspace id。 */
  uiSlots(section?: string) {
    const enabled = new Set(
      this.db.all<{ id: string }>('SELECT id FROM plugins WHERE enabled = 1').map((r) => r.id),
    );
    const out: any[] = [];
    for (const m of this.manifests.values()) {
      if (!enabled.has(m.id)) continue;
      for (const slot of m.uiSlots ?? []) {
        if (section && slot.section !== section) continue;
        out.push({ pluginId: m.id, pluginName: m.name, ...slot, order: slot.order ?? 50 });
      }
    }
    return out.sort((a, b) => a.order - b.order);
  }

  async toggle(id: string, enabled: boolean, ownerUserId = '', ownerType: 'user' | 'admin' = 'user', workspaceId = '') {
    void workspaceId;
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    if (!resolved || (!resolved.custom && !this.visible(resolved.manifest, ownerType))) return null;
    const manifest = resolved.manifest;
    if (enabled) {
      const marketBlock = this.p2.marketInvokeBlock(ownerType, ownerUserId, id, resolved.custom);
      if (!marketBlock.ok) {
        const plugin: any = await this.decorate(manifest, ownerUserId, ownerType, resolved.custom);
        plugin.status_message = `未就绪 · ${marketBlock.message}`;
        plugin.next_action = 'reconnect';
        return plugin;
      }
      // 会员门槛安装校验（§13.3）：未达标不启用，明示引导，不真扣积分
      const gate = this.memberGate(manifest, ownerUserId, ownerType);
      if (!gate.allowed) {
        const plugin: any = await this.decorate(manifest, ownerUserId, ownerType, resolved.custom);
        plugin.member_gate = gate;
        plugin.status_message = `未就绪 · ${gate.guidance.message}`;
        plugin.next_action = 'authorize';
        return plugin;
      }
    }
    if (this.isKnowledge(manifest)) {
      // 安装=启用入口、停用保留配置：委托知识连接器本身，不写 plugin_user_state
      if (!ownerUserId || !this.knowledge) return null;
      this.knowledge.setPluginEnabled(ownerUserId, manifest.knowledge_provider!, !!enabled);
      this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: enabled ? '知识连接器已启用' : '知识连接器已停用（配置与索引保留）' });
      this.audit({ plugin_id: id, action: enabled ? 'install' : 'toggle', actor_owner_type: ownerType, actor_owner_id: ownerUserId, detail: { enabled: !!enabled } });
      return this.decorate(manifest, ownerUserId, ownerType);
    }
    if (ownerUserId) {
      // 未安装时停用无意义：不建行，保持 not_installed 语义；启用即安装
      if (!enabled && !this.row(id, ownerUserId, ownerType)) {
        return this.decorate(manifest, ownerUserId, ownerType, resolved.custom);
      }
      const wasInstalled = !!this.row(id, ownerUserId, ownerType);
      this.upsertUserState(ownerUserId, id, { enabled }, ownerType);
      this.audit({
        plugin_id: id, action: enabled && !wasInstalled ? 'install' : 'toggle',
        actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        author_owner_type: resolved.custom?.owner_type ?? '', author_owner_id: resolved.custom?.owner_user_id ?? '',
        detail: { enabled: !!enabled },
      });
    } else {
      this.db.run('UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?', enabled ? 1 : 0, now(), id);
    }
    this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: enabled ? '已启用' : '已停用（真停用，不删模型组）' });
    return this.decorate(manifest, ownerUserId, ownerType, resolved.custom);
  }

  /**
   * 授权即时生效（规范 §4.4：拨开关即落库，废除「保存后生效」）。
   * - 知识插件委托连接器现读现判（permissions_json 单一真相在 knowledge_connectors）；
   * - 普通/自制插件 permissions_json 落 plugin_user_state，调用强制点现读。
   * 只收 manifest 声明过的权限 key，未知 key 丢弃；值必须为布尔。审计只记 key。
   */
  async setPermissions(
    id: string,
    permissions: Record<string, any>,
    ownerUserId = '',
    ownerType: 'user' | 'admin' = 'user',
  ) {
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    if (!resolved || (!resolved.custom && !this.visible(resolved.manifest, ownerType))) return null;
    const manifest = resolved.manifest;
    if (this.isKnowledge(manifest)) {
      if (!ownerUserId || !this.knowledge) return null;
      this.knowledge.setPluginPermissions(ownerUserId, manifest.knowledge_provider!, permissions ?? {});
      this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '分级授权已更新（即时生效）' });
      this.audit({ plugin_id: id, action: 'authorize', actor_owner_type: ownerType, actor_owner_id: ownerUserId, detail: { keys: Object.keys(permissions ?? {}) } });
      return this.decorate(manifest, ownerUserId, ownerType);
    }
    if (!ownerUserId) return null;
    const declared = new Set((manifest.permissions ?? []).map((x) => x.key));
    const cur = this.parse(this.row(id, ownerUserId, ownerType)?.permissions_json);
    const next: Record<string, boolean> = { ...cur };
    const changed: string[] = [];
    for (const [key, value] of Object.entries(permissions ?? {})) {
      if (!declared.has(key) || typeof value !== 'boolean') continue;
      next[key] = value;
      changed.push(key);
    }
    this.upsertUserState(ownerUserId, id, { permissions: next }, ownerType);
    this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '授权已更新（即时生效）' });
    this.audit({
      plugin_id: id, action: 'authorize', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
      author_owner_type: resolved.custom?.owner_type ?? '', author_owner_id: resolved.custom?.owner_user_id ?? '',
      detail: { keys: changed },
    });
    return this.decorate(manifest, ownerUserId, ownerType, resolved.custom);
  }

  /** 服务端强制点查询：该 owner 此刻能否调用该插件（现读现判，不信前端） */
  isEnabledFor(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user', permissionKey?: string) {
    return checkPluginGate(this.db, ownerType, ownerUserId, id, permissionKey);
  }

  /**
   * 保存配置（收口版）：与 saveSettings 同一校验通道——只收 config_schema
   * 声明键（含旧键别名映射），未知键剔除明示，敏感字段加密落库、掩码回显
   * 视为不修改，旧键双写一版。校验失败保留旧值并记事件。
   */
  async saveConfig(id: string, config: Record<string, any>, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    if (!resolved || this.isKnowledge(resolved.manifest) || (!resolved.custom && !this.visible(resolved.manifest, ownerType))) return null;
    const { plugin } = await this.saveSettings(id, config ?? {}, ownerUserId, ownerType);
    return plugin;
  }

  /**
   * config_schema 全量校验保存（§4.2 P1，meta-plugin-core 同一份）：
   * 全字段类型/必填/默认值/范围/选项/正则/visible_when 服务端强制；
   * 隐藏字段不卡必填且不接受新值；未知键剔除明示；敏感字段加密存储、
   * 脱敏回显、掩码/空提交视为不修改，审计与日志只记 key 不记正文。
   */
  async saveSettings(id: string, values: Record<string, any>, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    if (!resolved || this.isKnowledge(resolved.manifest) || (!resolved.custom && !this.visible(resolved.manifest, ownerType))) {
      return { plugin: null, errors: [{ key: '*', message: '插件不存在或配置不在插件中心维护' }], visible_keys: [] as string[], unknown_keys: [] as string[] };
    }
    const m = resolved.manifest;
    const schema = this.normalizeManifest(m).config_schema;
    const prev = this.readConfig(this.parse(this.row(id, ownerUserId, ownerType)?.config));
    const incoming = this.readConfig(values ?? {});

    // 动态选项（options_from）宿主解析后交给核心校验，候选与表单下发同一份
    const dynamicOptions: Record<string, string[]> = {};
    for (const f of schema) {
      if (!f.options_from) continue;
      const legacy = (m.settings ?? []).find((x) => x.key === f.key)
        ?? { key: f.key, label: f.label, type: 'select', optionsFrom: f.options_from };
      dynamicOptions[f.key] = (await this.resolveOptions(legacy as PluginSetting, ownerUserId, ownerType)).map((o) => o.value);
    }

    const result = validateConfigValues(schema, incoming, {
      prev,
      dynamicOptions,
      isMaskedSecret: (v) => isMaskedSecret(v),
    });
    if (!result.ok) {
      this.record({
        kind: 'settings', pluginId: id, ok: false, owner_type: ownerType, owner_id: ownerUserId,
        detail: `校验失败: ${result.errors.map((e) => e.message).join('；')}`,
      });
      return {
        plugin: await this.decorate(m, ownerUserId, ownerType, resolved.custom),
        errors: result.errors, visible_keys: result.visible_keys, unknown_keys: result.unknown_keys,
      };
    }

    const schemaKeys = new Set(schema.map((f) => f.key));
    const preserved: Record<string, any> = {};
    for (const [k, v] of Object.entries(prev)) {
      if (!schemaKeys.has(k) && !LEGACY_CONFIG_ALIASES[k]) preserved[k] = v;
    }
    const next: Record<string, any> = { ...preserved, ...result.values };
    for (const f of schema) {
      if (!this.isSensitiveField(f)) continue;
      const val = next[f.key];
      // 只加密本次提交的新明文；旧密文/掩码保留值原样，不重复加密
      if (typeof val === 'string' && val && val !== prev[f.key] && !val.startsWith('enc:v1:')) {
        next[f.key] = this.encryptSecret(val);
      }
    }
    const stored = this.dualWriteConfig(next);
    if (ownerUserId) this.upsertUserState(ownerUserId, id, { config: stored }, ownerType);
    else this.db.run('UPDATE plugins SET config = ?, updated_at = ? WHERE id = ?', JSON.stringify(stored), now(), id);
    this.record({ kind: 'settings', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '配置已保存' });
    if (ownerUserId) {
      this.audit({
        plugin_id: id, action: 'config', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        author_owner_type: resolved.custom?.owner_type ?? '', author_owner_id: resolved.custom?.owner_user_id ?? '',
        detail: { keys: Object.keys(incoming).filter((k) => schema.some((f) => f.key === k)) },
      });
    }
    return {
      plugin: await this.decorate(m, ownerUserId, ownerType, resolved.custom),
      errors: [] as Array<{ key: string; message: string }>,
      visible_keys: result.visible_keys, unknown_keys: result.unknown_keys,
    };
  }

  capabilities() {
    const caps: Record<string, string[]> = {};
    for (const [id, m] of this.manifests) caps[id] = m.capabilities ?? [];
    return caps;
  }

  /**
   * 本地引擎清单（插件中心 → 本地桥接 的引擎配置/检测入口）。
   * 只有声明本地桥接能力（local.agent / offline）的插件才有引擎；其它插件返回 []。
   * 检测与 `models/bridge-agents` 是同一份实现（plugins/local-engines.ts，PATH 扫描 + 15s 缓存）。
   */
  async engines(id: string, force = false, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const m = this.manifests.get(id);
    if (!m) return null;
    if (!needBridge(m)) return [];
    const list = await detectBridgeAgents(force, ownerScopeKey(ownerType, ownerUserId));
    // 附带每个引擎已接入分组的模型清单 + 展示开关（llm_models.enabled）：
    // 插件中心行内展开直接配置哪些模型展示；关掉的模型不进成稿/成片等模型选择
    // （后端 getCustomModels / modelsOfKind 已按 enabled 过滤，这里只负责把开关露出来）。
    let rows: Array<{ id: string; key: string; label: string; model_id: string; enabled: number; group_key: string }> = [];
    try {
      rows = this.db.all(
        `SELECT id,key,label,model_id,enabled,group_key FROM llm_models
         WHERE group_key LIKE 'engine:%' AND owner_type=? AND owner_user_id=?
         ORDER BY sort_order, created_at, key`,
        ownerType, ownerUserId,
      );
    } catch (e) {
      this.logger.warn(`load engine models failed: ${(e as Error).message}`);
    }
    return list.map((e) => ({
      ...e,
      attached: rows.some((r) => r.group_key === `engine:${e.id}`),
      models: rows
        .filter((r) => r.group_key === `engine:${e.id}`)
        .map((r) => ({ id: r.id, key: r.key, label: r.label, model_id: r.model_id, enabled: !!r.enabled })),
    }));
  }

  /**
   * 配置一个本地引擎模型展示/隐藏（插件中心 → 本地桥接 → 引擎行内展开）。
   * 复用原模型管理的开放开关 llm_models.enabled：展示=1 进模型选择，隐藏=0 不进；
   * 模型行保留不删，重新打开即恢复。只允许动该引擎分组内的模型。
   */
  async setEngineModelEnabled(id: string, engineId: string, modelRowId: string, enabled: boolean, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const m = this.manifests.get(id);
    if (!m) return { ok: false as const, error: '插件不存在' };
    if (!needBridge(m)) return { ok: false as const, error: '该插件没有本地引擎' };
    const spec = engineSpec(engineId);
    if (!spec) return { ok: false as const, error: `未知引擎：${engineId}` };
    const row = this.db.get<{ id: string; label: string }>(
      'SELECT id,label FROM llm_models WHERE id=? AND group_key=? AND owner_type=? AND owner_user_id=?',
      modelRowId, `engine:${engineId}`, ownerType, ownerUserId,
    );
    if (!row) return { ok: false as const, error: '该引擎下没有这个模型' };
    const on = !!enabled;
    this.db.run('UPDATE llm_models SET enabled=?, updated_at=? WHERE id=?', on ? 1 : 0, now(), row.id);
    this.record({
      kind: 'engine',
      pluginId: id,
      ok: true,
      owner_type: ownerType,
      owner_id: ownerUserId,
      detail: `${on ? '展示' : '隐藏'}本地引擎模型 ${row.label}`,
    });
    return { ok: true as const, engine: engineId, model: { id: row.id, enabled: on } };
  }

  /** 从库里载入被禁用的引擎 id 到 local-engines 的内存集合 */
  private loadEngineState(): void {
    try {
      const rows = this.db.all<{ owner_type: string; owner_user_id: string; engine_id: string }>(
        'SELECT owner_type,owner_user_id,engine_id FROM plugin_engine_state WHERE plugin_id=? AND enabled=0',
        LOCAL_ENGINE_PLUGIN_ID,
      );
      setAllDisabledEngines(rows);
    } catch (e) {
      this.logger.warn(`load engine state failed: ${(e as Error).message}`);
      setAllDisabledEngines([]);
    }
  }

  /**
   * 启用/禁用一个本地引擎（插件中心 → 本地桥接的开关）。
   * 禁用只是「不参与桥接」，不卸载本机程序；重新启用立即恢复。
   */
  async setEngineEnabled(id: string, engineId: string, enabled: boolean, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const m = this.manifests.get(id);
    if (!m) return { ok: false as const, error: '插件不存在' };
    if (!needBridge(m)) return { ok: false as const, error: '该插件没有本地引擎' };
    const spec = engineSpec(engineId);
    if (!spec) return { ok: false as const, error: `未知引擎：${engineId}` };
    const on = !!enabled;
    this.db.run(
      `INSERT INTO plugin_engine_state(owner_type,owner_user_id,plugin_id,engine_id,enabled,updated_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id,engine_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`,
      ownerType, ownerUserId, id, engineId, on ? 1 : 0, now(),
    );
    const rows = this.db.all<{ engine_id: string }>(
      'SELECT engine_id FROM plugin_engine_state WHERE owner_type=? AND owner_user_id=? AND plugin_id=? AND enabled=0',
      ownerType, ownerUserId, id,
    );
    setDisabledEngines(rows.map((r) => r.engine_id), ownerScopeKey(ownerType, ownerUserId));
    this.record({
      kind: 'engine',
      pluginId: id,
      ok: true,
      owner_type: ownerType,
      owner_id: ownerUserId,
      detail: `${on ? '启用' : '禁用'}本地引擎 ${spec.label}`,
    });
    return { ok: true as const, engine: engineId, enabled: on };
  }

  /**
   * 一键安装本地引擎：由后端在本机执行白名单里的安装命令。
   * 只接受清单里存在的 engineId，命令永远取服务端 BRIDGE_AGENTS[id].install，前端不能传命令。
   * 返回 job 供前端轮询；已安装/正在安装都返回 ok:true，由前端按状态提示。
   */
  async installEngine(id: string, engineId: string) {
    const m = this.manifests.get(id);
    if (!m) return { ok: false as const, error: '插件不存在' };
    if (!needBridge(m)) return { ok: false as const, error: '该插件没有本地引擎' };
    const spec = engineSpec(engineId);
    if (!spec) return { ok: false as const, error: `未知引擎：${engineId}` };

    const started = startBridgeAgentInstall(engineId);
    if (!started.ok) return { ok: false as const, error: started.error || '安装启动失败' };
    if (started.alreadyInstalled) {
      this.record({ kind: 'engine', pluginId: id, ok: true, detail: `本地引擎 ${spec.label} 已安装` });
      return { ok: true as const, alreadyInstalled: true, job: null };
    }

    const isOpen = spec.install.trimStart().startsWith('open ');
    this.record({
      kind: 'engine',
      pluginId: id,
      ok: true,
      detail: isOpen ? `打开 ${spec.label} 官方下载页` : `开始安装本地引擎 ${spec.label}`,
    });
    // 只有本次真正启动了新任务才挂完成回调；重复点击/另一个标签页复用同一任务，不重复记事件
    started.done?.then((job) => {
      const ok = job.status === 'succeeded';
      this.record({
        kind: 'engine',
        pluginId: id,
        ok,
        detail: ok
          ? isOpen
            ? `已打开 ${spec.label} 官方下载页`
            : `本地引擎 ${spec.label} 安装完成`
          : `本地引擎 ${spec.label} 安装失败：${job.error || '未知错误'}`,
      });
    });
    return { ok: true as const, alreadyInstalled: false, job: started.job ?? null };
  }

  /** 查询某引擎最近一次安装任务（前端轮询进度/结果用） */
  getEngineInstall(id: string, engineId: string) {
    const m = this.manifests.get(id);
    if (!m) return { ok: false as const, error: '插件不存在' };
    if (!needBridge(m)) return { ok: false as const, error: '该插件没有本地引擎' };
    if (!engineSpec(engineId)) return { ok: false as const, error: `未知引擎：${engineId}` };
    return { ok: true as const, job: getBridgeInstallJob(engineId) };
  }

  /** 探测某插件的桥接可用性：HTTP 端点 + 本机可执行文件，二者其一即 ok。 */
  async probe(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user'): Promise<PluginProbeResult | null> {
    const m = this.manifests.get(id);
    if (!m || !this.visible(m, ownerType)) return null;
    const started = Date.now();
    const observedAt = now();

    const finish = (
      r: Omit<PluginProbeResult, 'latencyMs' | 'observedAt' | 'checked_at' | 'source'> & { source?: PluginProbeResult['source'] },
    ): PluginProbeResult => {
      const out: PluginProbeResult = {
        ...r,
        latencyMs: Date.now() - started,
        observedAt,
        checked_at: observedAt,
        source: r.source ?? 'server',
      };
      this.record({ kind: 'probe', pluginId: id, ok: out.ok, owner_type: ownerType, owner_id: ownerUserId, detail: out.detail });
      return out;
    };

    if (this.isKnowledge(m)) {
      // 真实状态探测：派生自知识连接器（未安装/未配置/已连接/异常如实回报，不假装已连接）
      const ks = ownerUserId && this.knowledge
        ? this.knowledge.pluginState(ownerUserId, m.knowledge_provider!)
        : null;
      const ok = ks?.status === 'ready';
      const derived = derivePluginState({
        installed: !!ks?.installed,
        enabled: !!ks?.enabled,
        ready: ok,
        not_ready_reason: ks?.installed && ks?.enabled ? ks.status_message : undefined,
        next_action: ks?.status === 'error' ? 'reconnect' : 'configure',
        ready_message: ks?.status_message,
      });
      return finish({
        ok,
        online: ok,
        state: derived.state,
        next_action: derived.next_action,
        detail: ks
          ? (ks.installed ? ks.status_message : '未安装：默认关闭，安装后按分级授权连接')
          : '未安装：默认关闭',
      });
    }
    const norm = this.normalizeManifest(m);
    if (norm.type === 'extension_guide') {
      // 本体是浏览器扩展：服务端看不到扩展，绝不假阳性报已连接；
      // 真实连接状态由前端浏览器桥检测后 client_report 覆盖展示。
      const gate = ownerUserId ? this.isEnabledFor(id, ownerUserId, ownerType) : null;
      return finish({
        ok: false,
        online: false,
        source: 'client_report',
        state: gate && !gate.ok ? (gate.state === 'permission_denied' ? 'not_ready' : gate.state) : 'not_ready',
        next_action: gate && !gate.ok && gate.state !== 'permission_denied' ? (gate.state === 'not_installed' ? 'install' : 'enable') : 'reconnect',
        detail: gate && !gate.ok
          ? gate.message
          : '扩展连接状态由浏览器检测（client_report），服务端无法确认是否已连接',
      });
    }
    if (!needBridge(m)) {
      const gate = ownerUserId ? this.isEnabledFor(id, ownerUserId, ownerType) : null;
      if (gate && !gate.ok) {
        return finish({
          ok: false,
          online: false,
          state: gate.state === 'permission_denied' ? 'not_ready' : gate.state,
          next_action: gate.state === 'not_installed' ? 'install' : gate.state === 'not_enabled' ? 'enable' : 'authorize',
          detail: gate.message,
        });
      }
      return finish({ ok: true, online: true, state: 'ready', next_action: 'open', detail: '该插件不需要桥接，已启用' });
    }

    const cfg = this.readConfig(this.parse(this.row(id, ownerUserId, ownerType)?.config));
    // 默认值来自 manifest.settings（单一配置来源），config 里用户改写优先；兼容旧 bridgeHost/bridgePort 键。
    const defaultOf = (key: string): any => m.settings?.find((s) => s.key === key)?.default;
    const host = String(cfg?.host ?? cfg?.bridgeHost ?? defaultOf('host') ?? '127.0.0.1');
    const port = Number(cfg?.port ?? cfg?.bridgePort ?? defaultOf('port') ?? 18472) || 18472;
    const urls = [`http://${host}:${port}/v1/models`, `http://127.0.0.1:${port}/v1/models`];

    let httpUrl: string | undefined;
    let httpDetail = '';
    for (const url of new Set(urls)) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          httpUrl = url;
          httpDetail = 'opencode-bridge 在线';
          break;
        }
        httpDetail = `HTTP ${res.status}`;
      } catch (e) {
        httpDetail = (e as Error)?.name === 'TimeoutError' ? '连接超时' : '连接失败';
      }
    }

    // 引擎检测复用 plugins/local-engines.ts 的唯一实现（与 GET /plugins/:id/engines 同一份）
    // 被用户禁用的引擎不算「本机可用」：装了很多但只用其中一两个是常态
    const found = (await detectBridgeAgents(false, ownerScopeKey(ownerType, ownerUserId)))
      .filter((a) => a.installed && a.enabled)
      .map((a) => ({ name: a.id, path: a.path ?? '' }));

    if (httpUrl) {
      return finish({ ok: true, online: true, url: httpUrl, detail: `${httpDetail}（探测于 ${observedAt}）`, agents: found, state: 'ready', next_action: 'open' });
    }
    if (found.length) {
      return finish({
        ok: true,
        online: true,
        detail: `桥接端口 ${port} 未响应，但本机已安装 ${found.map((a) => a.name).join(' / ')}（直连通道可用，探测于 ${observedAt}）`,
        agents: found,
        state: 'ready',
        next_action: 'open',
      });
    }
    return finish({
      ok: false,
      online: false,
      url: urls[0],
      detail: `未发现可用的本地引擎，且 ${host}:${port} 不可达（${httpDetail || '无响应'}，探测于 ${observedAt}）`,
      agents: [],
      state: 'not_ready',
      next_action: 'reconnect',
    });
  }

  // ───────────────────────── P1 自制 L1 / 分享 / 审计 ─────────────────────────

  /** 系统能力清单接口数据（§6.1）：声明式插件只能声明清单内能力。 */
  systemCapabilities() {
    return SYSTEM_CAPABILITIES;
  }

  /** 自制模板（连接器/工具，§6.4；技能与插件分开）。 */
  templates() {
    return [...PLUGIN_TEMPLATES, PLUGIN_SCRIPT_TEMPLATE];
  }

  /**
   * 自制 manifest 校验（导入前/页面粘贴校验共用）：manifest v1 + 声明式 +
   * 作者身份查重（id 被他人占用、同名插件、内置名保留）。warnings 不拦截。
   */
  validateCustomManifest(input: any, ownerUserId: string, ownerType: PluginOwnerType = 'user', opts: { share_author_id?: string } = {}) {
    const manifest = (input?.manifest ?? input ?? {}) as PluginManifest;
    const errors: string[] = [];
    const warnings: string[] = [];
    const v = validateManifest(manifest);
    errors.push(...v.errors);
    if (manifest?.builtin === true) errors.push('自制插件不得声明 builtin=true（内置名保留）');
    // 定价上限与制作抽屉一致（服务端强制，不信前端）：草稿定价可存，超限拒绝
    const pricing: any = (manifest as any)?.pricing ?? {};
    if (pricing.mode === 'buyout' && Number(pricing.points_price) > 100000) errors.push('买断价超过平台上限 100000 积分');
    if (pricing.mode === 'per_use' && Number(pricing.per_use_points) > 1000) errors.push('按次单价超过平台上限 1000 积分');
    if (pricing.trial_days != null && Number(pricing.trial_days) > 30) errors.push('试用天数上限 30 天');
    if (manifest?.entry?.kind === 'script') {
      errors.push(...validateScript(manifest as any, SYSTEM_CAPABILITIES));
    } else {
      errors.push(...validateDeclarative(manifest as any, SYSTEM_CAPABILITIES));
      if ((input as any)?.script_source != null || (manifest as any)?.script_source != null) {
        errors.push('声明式插件不得携带 script_source（脚本插件 entry.kind 须为 script）');
      }
    }
    // 作者身份查重：同 id 已被其他作者注册 -> 拒绝冒名；同名不同 id -> 警告
    if (manifest?.id) {
      try {
        const rows = this.db.all<any>(
          'SELECT owner_type, owner_user_id, author_id, author_name, source_kind FROM plugin_custom_manifests WHERE plugin_id=?',
          manifest.id,
        );
        // 只有本人自制行算作者身份；分享/市场副本的 author_id 是原作者，不能当本人
        const ownAuthorId = rows.find((r) => r.owner_type === ownerType && r.owner_user_id === ownerUserId && ['custom', 'self'].includes(r.source_kind))?.author_id;
        const others = rows.filter((r) => !(r.owner_type === ownerType && r.owner_user_id === ownerUserId)
          // 市场安装副本不是作者注册，不参与查重（否则作者更新自己插件会被买家副本拦）
          && r.source_kind !== 'market'
          && !(ownAuthorId && r.author_id === ownAuthorId)
          && !(opts.share_author_id && r.author_id === opts.share_author_id));
        if (others.length) {
          errors.push(`插件 id ${manifest.id} 已被其他作者使用（作者 ${others[0].author_id}），请换命名空间防冒名`);
        }
        const sameName = this.db.all<any>('SELECT plugin_id, manifest_json FROM plugin_custom_manifests')
          .filter((r) => r.plugin_id !== manifest.id)
          .some((r) => normalizePluginName(this.parse(r.manifest_json)?.name ?? '') === normalizePluginName(manifest.name ?? ''));
        if (sameName) warnings.push('已有同名自制插件，请确认不是冒名或重复创建');
      } catch { /* 表未就绪不拦截校验 */ }
    }
    return {
      ok: errors.length === 0,
      errors,
      warnings,
      author_identity: this.authorIdentity(ownerType, ownerUserId, manifest, 'self'),
      manifest_hash: manifest?.id ? this.manifestHash(manifest) : null,
    };
  }

  /** 预览：校验 + 详情五层所需派生（价格标识/会员引导/配置分组/权限清单），不落库。 */
  previewCustomManifest(input: any, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const manifest = (input?.manifest ?? input ?? {}) as PluginManifest;
    const check = this.validateCustomManifest(manifest, ownerUserId, ownerType);
    const schema = manifest?.config_schema ?? [];
    return {
      ...check,
      preview: check.ok || manifest?.id
        ? {
            id: manifest.id, name: manifest.name, type: manifest.type, category: manifest.category,
            description: manifest.description, version: manifest.version,
            price_types: derivePriceTypes(normalizePricing(manifest.pricing)),
            pricing: normalizePricing(manifest.pricing),
            member_gate: this.memberGate(manifest, ownerUserId, ownerType),
            permissions_declared: manifest.permissions ?? [],
            system_capabilities: (manifest.declarative?.system_capabilities ?? manifest.script?.system_capabilities ?? [])
              .map((k) => SYSTEM_CAPABILITIES.find((c) => c.key === k) ?? { key: k }),
            network_domains: manifest.declarative?.network_domains ?? manifest.script?.network_domains ?? [],
            entry_kind: manifest.entry?.kind ?? null,
            config_basic: schema.filter((f) => (f.group ?? 'basic') === 'basic'),
            config_advanced: schema.filter((f) => f.group === 'advanced'),
            review_status: 'unreviewed',
            state: 'not_installed',
            status_message: '未安装 · 自制插件，未经审核',
            next_action: 'install',
          }
        : null,
    };
  }

  /**
   * 导入自制 manifest 自用（owner 隔离、即装即用不审核）：
   * 落 plugin_custom_manifests + 安装记录（默认未启用、权限默认全关逐项授权）。
   */
  async importCustomManifest(input: any, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const rawManifest = (input?.manifest ?? input ?? {}) as PluginManifest;
    const manifest = this.p2.sanitizeManifest(rawManifest) as PluginManifest;
    const check = this.validateCustomManifest(rawManifest, ownerUserId, ownerType);
    if (!check.ok) return { ok: false as const, errors: check.errors, warnings: check.warnings, plugin: null };
    // L2 脚本原文：独立字段提交、加密存储只在沙箱解密，不进 manifest/日志/前端
    const scriptSource = typeof input?.script_source === 'string' ? input.script_source : '';
    if (manifest.entry?.kind === 'script') {
      this.p2.ensureTables();
      const existingScript = this.db.get<any>(
        'SELECT source_hash FROM plugin_scripts WHERE owner_type=? AND owner_user_id=? AND plugin_id=?',
        ownerType, ownerUserId, manifest.id,
      );
      if (!scriptSource && !existingScript) {
        return { ok: false as const, errors: ['脚本插件必须提供 script_source（脚本原文，服务端加密存储）'], warnings: check.warnings, plugin: null };
      }
      if (scriptSource && !process.env.CONFIG_MASTER_KEY) {
        return { ok: false as const, errors: ['主密钥 CONFIG_MASTER_KEY 未配置，脚本不能加密存储，已明示拒绝导入'], warnings: check.warnings, plugin: null };
      }
      if (scriptSource && Buffer.byteLength(scriptSource) > 256 * 1024) {
        return { ok: false as const, errors: ['脚本原文超过 256KB 上限'], warnings: check.warnings, plugin: null };
      }
    }
    const identity = check.author_identity;
    const hash = this.manifestHash(manifest);
    const existing = this.customRow(manifest.id, ownerUserId, ownerType);
    const mark = existing?.distribution_mark || `wm_${sha256(`${ownerType}:${ownerUserId}:${manifest.id}:${hash}`).slice(0, 24)}`;
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_custom_manifests(owner_type,owner_user_id,plugin_id,manifest_json,author_id,author_name,source_kind,source_hash,review_status,distribution_mark,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
         manifest_json=excluded.manifest_json, author_name=excluded.author_name,
         source_hash=excluded.source_hash, updated_at=excluded.updated_at`,
      ownerType, ownerUserId, manifest.id, JSON.stringify(manifest),
      identity.author_id, identity.display_name, 'self', hash, 'unreviewed', mark,
      existing?.created_at ?? ts, ts,
    );
    if (manifest.entry?.kind === 'script' && scriptSource) {
      this.db.run(
        `INSERT INTO plugin_scripts(owner_type,owner_user_id,plugin_id,version,source_encrypted,source_hash,updated_at)
         VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
           version=excluded.version, source_encrypted=excluded.source_encrypted,
           source_hash=excluded.source_hash, updated_at=excluded.updated_at`,
        ownerType, ownerUserId, manifest.id, manifest.version,
        encryptValue(scriptSource), sha256(scriptSource), ts,
      );
    }
    if (!this.row(manifest.id, ownerUserId, ownerType)) {
      this.upsertUserState(ownerUserId, manifest.id, { enabled: false, permissions: {} }, ownerType);
    }
    this.recordDistributionMark(mark, manifest.id, ownerType, ownerUserId, ownerType, ownerUserId, 'self', hash);
    this.audit({
      plugin_id: manifest.id, action: existing ? 'import' : 'install',
      actor_owner_type: ownerType, actor_owner_id: ownerUserId,
      author_owner_type: ownerType, author_owner_id: ownerUserId,
      detail: { source_kind: 'self', review_status: 'unreviewed', source_hash: hash },
    });
    return {
      ok: true as const, errors: [] as string[], warnings: check.warnings,
      plugin: await this.detail(manifest.id, ownerUserId, ownerType),
    };
  }

  /**
   * 统一更新本人自制插件（制作抽屉合并入口）：声明配置与脚本同单提交，
   * 内部按 entry.kind 分审核档（界面不暴露分级）。脚本原文可省略=保留旧版；
   * 由脚本改回免代码时清掉旧脚本行，避免残留可执行代码。
   */
  async updateCustomManifest(id: string, input: any, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const row = this.customRow(id, ownerUserId, ownerType);
    if (!row || row.source_kind === 'market') {
      return { ok: false as const, errors: ['自制插件不存在或不属于你'], warnings: [] as string[], plugin: null };
    }
    const manifest = { ...((input?.manifest ?? input ?? {}) as PluginManifest), id };
    const result = await this.importCustomManifest(
      { manifest, script_source: typeof input?.script_source === 'string' && input.script_source ? input.script_source : undefined },
      ownerUserId, ownerType,
    );
    if (result.ok && manifest.entry?.kind !== 'script') {
      try {
        this.db.run('DELETE FROM plugin_scripts WHERE owner_type=? AND owner_user_id=? AND plugin_id=?', ownerType, ownerUserId, id);
      } catch { /* 脚本表未就绪 */ }
    }
    if (result.ok) {
      this.audit({
        plugin_id: id, action: 'update', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        author_owner_type: ownerType, author_owner_id: ownerUserId,
        detail: { entry_kind: manifest.entry?.kind ?? 'declarative' },
      });
    }
    return result;
  }

  /** 删除本人自制插件（manifest + 安装状态；审计留痕）。 */
  async deleteCustomManifest(id: string, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const row = this.customRow(id, ownerUserId, ownerType);
    if (!row) return { ok: false as const, message: '自制插件不存在或不属于你' };
    this.db.run('DELETE FROM plugin_custom_manifests WHERE owner_type=? AND owner_user_id=? AND plugin_id=?', ownerType, ownerUserId, id);
    this.db.run('DELETE FROM plugin_user_state WHERE owner_type=? AND owner_user_id=? AND plugin_id=?', ownerType, ownerUserId, id);
    try {
      this.db.run('DELETE FROM plugin_scripts WHERE owner_type=? AND owner_user_id=? AND plugin_id=?', ownerType, ownerUserId, id);
      this.db.run('DELETE FROM plugin_data WHERE owner_type=? AND owner_user_id=? AND plugin_id=?', ownerType, ownerUserId, id);
    } catch { /* P2 表未就绪 */ }
    this.audit({
      plugin_id: id, action: 'delete', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
      author_owner_type: ownerType, author_owner_id: ownerUserId, detail: {},
    });
    return { ok: true as const, message: '已删除自制插件及其配置与授权' };
  }

  private recordDistributionMark(
    mark: string, pluginId: string,
    authorType: string, authorId: string,
    toType: string, toId: string, channel: string, sourceHash: string,
  ) {
    try {
      this.db.run(
        `INSERT OR IGNORE INTO plugin_distribution_marks(mark,plugin_id,author_owner_type,author_owner_id,distributed_to_owner_type,distributed_to_owner_id,channel,source_hash,created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        mark, pluginId, authorType, authorId, toType, toId, channel, sourceHash, now(),
      );
    } catch (e) {
      this.logger.warn(`distribution mark failed: ${(e as Error).message}`);
    }
  }

  /**
   * 生成分享包（§6.3）：仅本人自制插件可分享；包带来源哈希、作者身份、
   * 未审核标识与水印分发标记。他人凭 share_code 导入，安装时看权限自决。
   */
  createShare(id: string, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const row = this.customRow(id, ownerUserId, ownerType);
    if (!row) return { ok: false as const, message: '只有本人自制插件可以生成分享' };
    const manifest = this.parse(row.manifest_json) as PluginManifest;
    if (manifest.entry?.kind === 'script') {
      return { ok: false as const, message: '脚本插件不能生成分享包（原文不下发，保护作者知识产权）；请走插件市场上架分发' };
    }
    if (row.source_kind === 'market') {
      return { ok: false as const, message: '市场安装的插件不能转分享（作者权利归原作者）' };
    }
    const hash = this.manifestHash(manifest);
    const shareCode = `share_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
    const mark = `wm_${sha256(`${shareCode}:${hash}`).slice(0, 24)}`;
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_shares(share_code,author_owner_type,author_owner_id,plugin_id,manifest_json,manifest_hash,author_id,author_name,review_status,distribution_mark,created_at,revoked)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,0)`,
      shareCode, ownerType, ownerUserId, id, JSON.stringify(manifest), hash,
      row.author_id, row.author_name, 'unreviewed', mark, ts,
    );
    this.recordDistributionMark(mark, id, ownerType, ownerUserId, '', '', 'share', hash);
    this.audit({
      plugin_id: id, action: 'share', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
      author_owner_type: ownerType, author_owner_id: ownerUserId,
      detail: { review_status: 'unreviewed', source_hash: hash, distribution_mark: mark },
    });
    return {
      ok: true as const,
      share: {
        share_code: shareCode,
        manifest,
        manifest_hash: hash,
        author: { author_id: row.author_id, display_name: row.author_name, verified: false, source: 'share' as const },
        review_status: 'unreviewed' as const,
        review_label: '用户分享，未经审核',
        distribution_mark: mark,
        created_at: ts,
      },
    };
  }

  /** 分享预览：导入前看权限清单与未审核标识，不落库。 */
  previewShare(shareCode: string, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    const row = this.db.get<any>('SELECT * FROM plugin_shares WHERE share_code=? AND revoked=0', String(shareCode ?? '').trim());
    if (!row) return { ok: false as const, message: '分享不存在或已撤销' };
    const manifest = this.parse(row.manifest_json) as PluginManifest;
    const hashOk = this.manifestHash(manifest) === row.manifest_hash;
    return {
      ok: hashOk,
      message: hashOk ? '' : '分享包哈希校验失败，内容可能被篡改，已拒绝',
      share: {
        share_code: row.share_code, manifest, manifest_hash: row.manifest_hash,
        author: { author_id: row.author_id, display_name: row.author_name, verified: false, source: 'share' as const },
        review_status: 'unreviewed' as const, review_label: '用户分享，未经审核',
        distribution_mark: row.distribution_mark, created_at: row.created_at,
      },
      preview: this.previewCustomManifest(manifest, ownerUserId, ownerType).preview,
    };
  }

  /**
   * 导入分享包：支持 share_code 或完整包对象；包对象复算哈希，篡改拒绝。
   * 导入后标未审核 + 来源哈希 + 新水印标记（溯源到导入者），默认未启用未授权。
   */
  async importShare(input: any, ownerUserId: string, ownerType: PluginOwnerType = 'user') {
    let manifest: PluginManifest;
    let authorId = '';
    let authorName = '';
    let authorOwnerType = '';
    let authorOwnerId = '';
    let expectedHash = '';
    if (input?.share_code) {
      const row = this.db.get<any>('SELECT * FROM plugin_shares WHERE share_code=? AND revoked=0', String(input.share_code).trim());
      if (!row) return { ok: false as const, message: '分享不存在或已撤销', plugin: null };
      manifest = this.parse(row.manifest_json);
      authorId = row.author_id; authorName = row.author_name;
      authorOwnerType = row.author_owner_type; authorOwnerId = row.author_owner_id;
      expectedHash = row.manifest_hash;
    } else if (input?.share?.manifest || input?.manifest) {
      const pkg = input.share ?? input;
      manifest = pkg.manifest;
      authorId = pkg.author?.author_id ?? '';
      authorName = pkg.author?.display_name ?? '';
      expectedHash = pkg.manifest_hash ?? '';
      if (!expectedHash) return { ok: false as const, message: '分享包缺来源哈希，已拒绝导入', plugin: null };
    } else {
      return { ok: false as const, message: '请提供 share_code 或分享包', plugin: null };
    }
    const hash = this.manifestHash(manifest);
    if (hash !== expectedHash) {
      this.audit({
        plugin_id: manifest?.id ?? '*', action: 'import', ok: false,
        actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        detail: { reason: 'hash_mismatch' },
      });
      return { ok: false as const, message: '分享包哈希校验失败，内容可能被篡改，已拒绝导入', plugin: null };
    }
    const check = this.validateCustomManifest(manifest, ownerUserId, ownerType, { share_author_id: authorId });
    // 分享导入允许同 id 存在于原作者处（同一插件分发）；冒名占用他人 id 仍拦截
    if (!check.ok) return { ok: false as const, message: check.errors.join('；'), errors: check.errors, plugin: null };
    const existing = this.customRow(manifest.id, ownerUserId, ownerType);
    const mark = `wm_${sha256(`${ownerType}:${ownerUserId}:${manifest.id}:${hash}:${now()}`).slice(0, 24)}`;
    const ts = now();
    this.db.run(
      `INSERT INTO plugin_custom_manifests(owner_type,owner_user_id,plugin_id,manifest_json,author_id,author_name,source_kind,source_hash,review_status,distribution_mark,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(owner_type,owner_user_id,plugin_id) DO UPDATE SET
         manifest_json=excluded.manifest_json, author_id=excluded.author_id, author_name=excluded.author_name,
         source_kind='share', source_hash=excluded.source_hash, review_status='unreviewed',
         distribution_mark=excluded.distribution_mark, updated_at=excluded.updated_at`,
      ownerType, ownerUserId, manifest.id, JSON.stringify(manifest),
      authorId || check.author_identity.author_id, authorName || check.author_identity.display_name,
      'share', hash, 'unreviewed', mark, existing?.created_at ?? ts, ts,
    );
    if (!this.row(manifest.id, ownerUserId, ownerType)) {
      this.upsertUserState(ownerUserId, manifest.id, { enabled: false, permissions: {} }, ownerType);
    }
    this.recordDistributionMark(mark, manifest.id, authorOwnerType || ownerType, authorOwnerId || ownerUserId, ownerType, ownerUserId, 'share_import', hash);
    this.audit({
      plugin_id: manifest.id, action: 'import', actor_owner_type: ownerType, actor_owner_id: ownerUserId,
      author_owner_type: authorOwnerType, author_owner_id: authorOwnerId,
      detail: { source_kind: 'share', review_status: 'unreviewed', source_hash: hash, distribution_mark: mark },
    });
    return {
      ok: true as const, message: '已导入分享插件（用户分享，未经审核），请逐项授权后启用',
      plugin: await this.detail(manifest.id, ownerUserId, ownerType),
    };
  }

  /**
   * 插件调用（服务端强制，P1 声明式 + P2 脚本沙箱统一入口）：
   * 已安装+已启用+会员/授权门槛+市场吊销下架+能力已声明+权限已授权
   * 全过才执行；按次插件成功才扣分、失败不扣；使用记录供会员池/
   * 退款判定/异常共享检测。未接通能力明示不假成功。
   * capability 可为声明的系统能力，或脚本插件的 'script.run'。
   */
  async invoke(id: string, capability: string, params: any, ownerUserId: string, ownerType: PluginOwnerType = 'user'): Promise<any> {
    const resolved = this.resolveManifest(id, ownerUserId, ownerType);
    const listing = (() => {
      try { return this.db.get<any>('SELECT author_owner_type,author_owner_id FROM plugin_market_listings WHERE plugin_id=?', id); }
      catch { return null; }
    })();
    const authorType = listing?.author_owner_id ? listing.author_owner_type : (resolved?.custom?.owner_type ?? '');
    const authorId = listing?.author_owner_id ? listing.author_owner_id : (resolved?.custom?.owner_user_id ?? '');
    const fail = (code: string, message: string, grantSource = '') => {
      this.p2.recordUsage(ownerType, ownerUserId, id, grantSource, false, authorType, authorId);
      this.audit({
        plugin_id: id, action: 'invoke', ok: false, capability,
        actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        author_owner_type: authorType, author_owner_id: authorId, detail: { code },
      });
      return { ok: false as const, code, message };
    };
    if (!resolved) return fail('not_found', '插件不存在或不属于你');
    const manifest = resolved.manifest;
    const kind = manifest.entry?.kind;
    if (!resolved.custom || (kind !== 'declarative' && kind !== 'script')) {
      return fail('not_invocable', '该插件不是自制声明式/脚本插件，不能走插件调用');
    }
    // 市场吊销/下架优先于启停提示：吊销会强制停用，用户应先看到吊销原因
    const marketBlock = this.p2.marketInvokeBlock(ownerType, ownerUserId, id, resolved.custom);
    if (!marketBlock.ok) return fail(marketBlock.code, marketBlock.message);
    const gate = this.isEnabledFor(id, ownerUserId, ownerType);
    if (!gate.ok) return fail(gate.state, gate.message);
    const member = this.memberGate(manifest, ownerUserId, ownerType);
    if (!member.allowed) return fail('member_required', member.guidance.message);
    const abnormal = this.p2.abnormalSharingCheck(ownerType, ownerUserId, id);
    if (!abnormal.ok) return fail('rate_limited', abnormal.message, member.grant_source);
    const perUseCheck = this.p2.perUsePrecheck(manifest, ownerType, ownerUserId, member.grant_source);
    if (!perUseCheck.ok) return fail('per_use_blocked', perUseCheck.message, member.grant_source);

    const declared = kind === 'script'
      ? (manifest.script?.system_capabilities ?? [])
      : (manifest.declarative?.system_capabilities ?? []);
    const effectiveCapability = capability || (kind === 'script' ? 'script.run' : '');
    if (kind === 'script' && effectiveCapability !== 'script.run' && !declared.includes(effectiveCapability)) {
      return fail('capability_not_declared', `插件未声明能力 ${effectiveCapability}，已拒绝`, member.grant_source);
    }
    if (kind === 'declarative' && !declared.includes(effectiveCapability)) {
      return fail('capability_not_declared', `插件未声明能力 ${effectiveCapability}，已拒绝`, member.grant_source);
    }
    if (effectiveCapability !== 'script.run') {
      const cap = SYSTEM_CAPABILITIES.find((c) => c.key === effectiveCapability);
      if (!cap) return fail('capability_unknown', `系统能力 ${effectiveCapability} 不在开放清单内`, member.grant_source);
      const storedPerms = this.parse(this.row(id, ownerUserId, ownerType)?.permissions_json);
      const granted = this.grantedPermissions(manifest, storedPerms, true);
      if (cap.permission_key && !granted[cap.permission_key]) {
        return fail('permission_denied', `能力 ${effectiveCapability} 需要授权 ${cap.permission_key}，请先在插件详情逐项开启`, member.grant_source);
      }
      if (kind === 'declarative' && !cap.executable) {
        return fail('capability_not_connected', `能力「${cap.label}」尚未接通执行，已明示不假成功`, member.grant_source);
      }
    }

    try {
      let result: any;
      if (kind === 'script') {
        result = await this.p2.invokeScript(manifest, resolved.custom, effectiveCapability, params ?? {}, ownerType, ownerUserId);
        if (!result.ok) {
          // invokeScript 已记 usage/audit，避免重复记失败
          return result;
        }
      } else if (effectiveCapability === 'knowledge.read' && manifest.declarative?.connector) {
        const data = await this.invokeConnector(manifest, params ?? {}, ownerUserId, ownerType);
        result = { ok: true as const, capability: effectiveCapability, data };
      } else {
        const cap = SYSTEM_CAPABILITIES.find((c) => c.key === effectiveCapability);
        return fail('capability_not_connected', `能力「${cap?.label ?? effectiveCapability}」在此插件形态下尚未接通`, member.grant_source);
      }
      // 按次扣分：成功才扣，幂等键防重放
      const charge = await this.p2.chargePerUseAfterSuccess(
        manifest, ownerType, ownerUserId, member.grant_source,
        String(params?.idempotency_key ?? ''),
      );
      this.p2.recordUsage(ownerType, ownerUserId, id, member.grant_source, true, authorType, authorId);
      this.audit({
        plugin_id: id, action: 'invoke', ok: true, capability: effectiveCapability,
        actor_owner_type: ownerType, actor_owner_id: ownerUserId,
        author_owner_type: authorType, author_owner_id: authorId,
        detail: {
          grant_source: member.grant_source,
          per_use_charged: charge.charged,
          script_credits_charged: result.credits_charged ?? 0,
          host: manifest.declarative?.connector ? new URL(manifest.declarative.connector.base_url).hostname : '',
        },
      });
      return {
        ...result,
        grant_source: member.grant_source,
        per_use_charged: charge.charged,
        credits_charged: (result.credits_charged ?? 0) + charge.charged,
      };
    } catch (e) {
      return fail('invoke_failed', (e as Error).message, member.grant_source);
    }
  }

  /** connector 声明式请求：白名单域名 + https + DNS 私网复查 + 凭证注入 + 字段映射。 */
  private async invokeConnector(manifest: PluginManifest, params: any, ownerUserId: string, ownerType: PluginOwnerType) {
    const conn = manifest.declarative!.connector!;
    const domains = (manifest.declarative?.network_domains ?? []).map((d) => String(d).toLowerCase());
    const base = new URL(conn.base_url);
    if (base.protocol !== 'https:' || isPrivateHostname(base.hostname) || !domains.includes(base.hostname.toLowerCase())) {
      throw new Error('连接器地址不在域名白名单或指向内网，已拒绝');
    }
    const subPath = String(params?.path ?? '').trim();
    if (subPath && (!subPath.startsWith('/') || subPath.includes('..') || subPath.includes('\\'))) {
      throw new Error('调用 path 不合法');
    }
    const url = new URL(subPath ? `${base.origin}${subPath}` : base.toString());
    if (url.hostname.toLowerCase() !== base.hostname.toLowerCase()) {
      throw new Error('调用地址域名与声明不一致，已拒绝');
    }
    if (params?.query && typeof params.query === 'object') {
      for (const [k, v] of Object.entries(params.query).slice(0, 20)) {
        url.searchParams.set(String(k).slice(0, 64), String(v).slice(0, 256));
      }
    }
    // DNS rebinding 防护：解析结果含私网地址一律拒绝
    const records = await lookup(url.hostname, { all: true }).catch(() => []);
    if (!records.length || records.some((r) => isPrivateHostname(r.address))) {
      throw new Error('域名解析指向内网或无法解析，已拒绝');
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (conn.auth_type && conn.auth_type !== 'none' && conn.auth_config_key) {
      const config = this.readConfig(this.parse(this.row(manifest.id, ownerUserId, ownerType)?.config));
      const raw = String(config[conn.auth_config_key] ?? '');
      const secret = raw ? decryptValue(raw) : '';
      if (!secret) throw new Error('连接器凭证未配置，请先在插件详情填写');
      if (conn.auth_type === 'bearer') headers.authorization = `Bearer ${secret}`;
      else headers[conn.auth_header || 'x-api-key'] = secret;
    }
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000), redirect: 'error' });
    const text = (await res.text()).slice(0, 256 * 1024);
    if (!res.ok) throw new Error(`外部接口返回 HTTP ${res.status}`);
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { return { text: text.slice(0, 4000) }; }
    const mapping = conn.field_mapping ?? {};
    const mapItem = (item: any) => {
      if (!item || typeof item !== 'object' || !Object.keys(mapping).length) return item;
      const out: Record<string, any> = {};
      for (const [from, to] of Object.entries(mapping)) if (item[from] !== undefined) out[to] = item[from];
      return out;
    };
    return Array.isArray(parsed) ? parsed.slice(0, 100).map(mapItem) : mapItem(parsed);
  }

  /** 审计双视图：user=我操作过的；author=我创作的插件被安装/授权/调用。不含凭证正文。 */
  auditLogs(ownerUserId: string, ownerType: PluginOwnerType, view: 'user' | 'author' = 'user', pluginId = '', limit = 100) {
    const lim = Math.max(1, Math.min(200, Math.floor(limit) || 100));
    const where = view === 'author'
      ? 'author_owner_type=? AND author_owner_id=?'
      : 'actor_owner_type=? AND actor_owner_id=?';
    const rows = pluginId
      ? this.db.all<any>(`SELECT * FROM plugin_audit_logs WHERE ${where} AND plugin_id=? ORDER BY created_at DESC LIMIT ?`, ownerType, ownerUserId, pluginId, lim)
      : this.db.all<any>(`SELECT * FROM plugin_audit_logs WHERE ${where} ORDER BY created_at DESC LIMIT ?`, ownerType, ownerUserId, lim);
    return rows.map((r) => ({
      id: r.id, plugin_id: r.plugin_id, action: r.action, capability: r.capability,
      ok: !!r.ok, detail: this.parse(r.detail_json), created_at: r.created_at,
      actor_owner_type: r.actor_owner_type, author_owner_type: r.author_owner_type,
    }));
  }

  /** 水印溯源查询：本人作为作者或分发对象的标记（本地分发/分享均留痕）。 */
  distributionMarks(ownerUserId: string, ownerType: PluginOwnerType, mark = '') {
    const rows = mark
      ? this.db.all<any>(
          `SELECT * FROM plugin_distribution_marks WHERE mark=?
           AND ((author_owner_type=? AND author_owner_id=?) OR (distributed_to_owner_type=? AND distributed_to_owner_id=?))`,
          mark, ownerType, ownerUserId, ownerType, ownerUserId)
      : this.db.all<any>(
          `SELECT * FROM plugin_distribution_marks
           WHERE (author_owner_type=? AND author_owner_id=?) OR (distributed_to_owner_type=? AND distributed_to_owner_id=?)
           ORDER BY created_at DESC LIMIT 100`,
          ownerType, ownerUserId, ownerType, ownerUserId);
    return rows.map((r) => ({
      mark: r.mark, plugin_id: r.plugin_id, channel: r.channel,
      source_hash: r.source_hash, created_at: r.created_at,
      role: r.author_owner_id === ownerUserId && r.author_owner_type === ownerType ? 'author' : 'recipient',
    }));
  }

  // ───────────────────────── P2 市场/付费委托 ─────────────────────────

  marketConfig() { return this.p2.marketConfig(); }
  submitToMarket(ownerType: PluginOwnerType, ownerId: string, pluginId: string, body: any = {}) {
    return this.p2.submitToMarket(ownerType, ownerId, pluginId, body);
  }
  myMarketSubmissions(ownerType: PluginOwnerType, ownerId: string) { return this.p2.mySubmissions(ownerType, ownerId); }
  marketList(ownerType: PluginOwnerType, ownerId: string, query: any = {}) { return this.p2.marketList(ownerType, ownerId, query); }
  marketDetail(ownerType: PluginOwnerType, ownerId: string, pluginId: string) { return this.p2.marketDetail(ownerType, ownerId, pluginId); }
  installFromMarket(ownerType: PluginOwnerType, ownerId: string, pluginId: string, body: any = {}) {
    return this.p2.installFromMarket(ownerType, ownerId, pluginId, body);
  }
  uninstallFromMarket(ownerType: PluginOwnerType, ownerId: string, pluginId: string) {
    return this.p2.uninstallFromMarket(ownerType, ownerId, pluginId);
  }
  ownedLibrary(ownerType: PluginOwnerType, ownerId: string) { return this.p2.ownedLibrary(ownerType, ownerId); }
  rateMarketPlugin(ownerType: PluginOwnerType, ownerId: string, pluginId: string, rating: any, comment = '') {
    return this.p2.rate(ownerType, ownerId, pluginId, rating, comment);
  }
  reportMarketPlugin(ownerType: PluginOwnerType, ownerId: string, pluginId: string, body: any = {}) {
    return this.p2.report(ownerType, ownerId, pluginId, body);
  }
  appealMarketReport(ownerType: PluginOwnerType, ownerId: string, reportId: string, body: any = {}) {
    return this.p2.appealReport(ownerType, ownerId, reportId, body);
  }
  marketQuote(ownerType: PluginOwnerType, ownerId: string, items: any[]) { return this.p2.quote(ownerType, ownerId, items); }
  marketCheckout(ownerType: PluginOwnerType, ownerId: string, body: any = {}) { return this.p2.checkout(ownerType, ownerId, body); }
  myPluginOrders(ownerType: PluginOwnerType, ownerId: string) { return this.p2.myOrders(ownerType, ownerId); }
  refundPluginOrder(ownerType: PluginOwnerType, ownerId: string, orderId: string, reason = '') {
    return this.p2.refund(ownerType, ownerId, orderId, reason);
  }
  startPluginTrial(ownerType: PluginOwnerType, ownerId: string, pluginId: string) {
    return this.p2.startTrial(ownerType, ownerId, pluginId);
  }
  authorAccount(ownerType: PluginOwnerType, ownerId: string) { return this.p2.authorAccountView(ownerType, ownerId); }
  // 管理端市场运营（审核/下架/吊销/投诉结论/结算/会员池）
  marketReviewQueue() { return this.p2.reviewQueue(); }
  reviewMarketVersion(adminId: string, versionId: string, decision: string, note = '') {
    return this.p2.reviewVersion(adminId, versionId, decision, note);
  }
  revokeMarketVersion(adminId: string, pluginId: string, version: string, reason = '') {
    return this.p2.revokeVersion(adminId, pluginId, version, reason);
  }
  setMarketListingStatus(adminId: string, pluginId: string, status: string, reason = '') {
    return this.p2.setListingStatus(adminId, pluginId, status, reason);
  }
  marketReports(status = '') { return this.p2.listReports(status); }
  decideMarketReport(adminId: string, reportId: string, decision: string, note = '') {
    return this.p2.decideReport(adminId, reportId, decision, note);
  }
  settlePluginAuthors(adminId: string, month?: string) { return this.p2.settleAuthors(adminId, month); }
  runPluginMemberPool(adminId: string, month?: string, poolPoints?: number) {
    return this.p2.runMemberPool(adminId, month, poolPoints);
  }
  marketMyReports(ownerType: PluginOwnerType, ownerId: string) { return this.p2.myReports(ownerType, ownerId); }
  authorComplaints(ownerType: PluginOwnerType, ownerId: string) { return this.p2.authorComplaints(ownerType, ownerId); }
  authorMine(ownerType: PluginOwnerType, ownerId: string) { return this.p2.authorMine(ownerType, ownerId); }
  authorEarnings(ownerType: PluginOwnerType, ownerId: string) { return this.p2.authorEarnings(ownerType, ownerId); }
  debugScript(ownerType: PluginOwnerType, ownerId: string, pluginId: string, input: any) {
    return this.p2.debugScript(ownerType, ownerId, pluginId, input);
  }
  adminMarketProducts() { return this.p2.adminProducts(); }
  adminMarketSettlements() { return this.p2.adminSettlements(); }

  // ───────────────────────── P0 真市场 ─────────────────────────

  /** 拉一段文本（manifest / registry），非文本、超限、超时一律返回 null。复用 skill 市场同样的防线。 */
  private async fetchText(url: string): Promise<string | null> {
    assertAllowedUrl(url); // 白名单 + SSRF 兜底
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json,text/plain', 'user-agent': 'metadream-plugin-market' },
        signal: ctl.signal,
      });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (ct && !/json|text\/|application\/octet-stream/.test(ct)) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > MAX_MANIFEST_BYTES) return null;
      return buf.toString('utf8');
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private safeId(id: string): boolean {
    return /^[A-Za-z0-9_.-]+$/.test(id) && !id.includes('..') && !id.startsWith('.');
  }

  /**
   * 市场目录：优先拉配置中心 system.plugin_registry_url（env PLUGIN_REGISTRY_URL 回落，白名单校验），失败回退到本地 plugins/registry.json。
   * 与本地已安装解耦——市场条目来自 registry，安装状态来自 manifests。
   */
  async marketSearch(q?: string, tag?: string) {
    let items: PluginRegistryItem[] = [];
    let source = 'local';
    let error = '';

    const remote = runtimeConfigString('system.plugin_registry_url').trim();
    if (remote) {
      try {
        const raw = await this.fetchText(remote);
        if (!raw) throw new Error('registry 拉取失败或格式不符');
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed?.plugins)) throw new Error('registry 缺少 plugins 数组');
        items = parsed.plugins as PluginRegistryItem[];
        source = 'remote';
      } catch (e) {
        error = `远端 registry 不可用，已回退本地目录：${(e as Error).message}`;
        this.logger.warn(error);
      }
    }

    if (source !== 'remote') {
      const file = path.join(this.dir, 'registry.json');
      if (fs.existsSync(file)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
          items = Array.isArray(parsed?.plugins) ? (parsed.plugins as PluginRegistryItem[]) : [];
        } catch (e) {
          error = `本地 registry 解析失败：${(e as Error).message}`;
        }
      }
    }

    const term = (q ?? '').trim().toLowerCase();
    const filtered = items.filter((it) => {
      if (!it?.id || !it?.name) return false;
      if (tag && !(it.keywords ?? []).some((k) => k.toLowerCase() === tag.toLowerCase())) return false;
      if (!term) return true;
      return `${it.id} ${it.name} ${it.description ?? ''} ${(it.keywords ?? []).join(' ')}`.toLowerCase().includes(term);
    });

    const out: PluginMarketItem[] = filtered.map((it) => {
      const local = this.manifests.get(it.id);
      // 发现字段与 manifest 对齐：本地有 manifest 时以 manifest 为准，不漂移；
      // 远端旧 registry 缺 pricing/type 时补免费档并明示派生标识。
      const norm = local ? this.normalizeManifest(local) : null;
      const pricing = norm?.pricing ?? normalizePricing(it.pricing);
      return {
        ...it,
        type: norm?.type ?? it.type,
        category: norm?.category ?? it.category,
        pricing,
        price_types: derivePriceTypes(pricing),
        installed: !!local,
        installedVersion: local?.version ?? null,
        upgradable: !!local && compareVersion(it.version ?? '0', local?.version ?? '0') > 0,
      };
    });
    return { items: out, source, error, total: out.length };
  }

  /**
   * 真安装：repo/ref/path → raw manifest.json → sha256 校验 → 写 plugins/<id>/manifest.json → scan。
   * 失败返回 { ok:false, message }，不抛 500。写入前强校验 id 防路径穿越。
   */
  async installFromGithub(dto: InstallPluginDto): Promise<InstallPluginResult> {
    const repo = (dto?.repo ?? '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      return { ok: false, message: 'repo 必须是 owner/repo 格式' };
    }
    const ref = (dto.ref ?? '').trim();
    const sub = (dto.path ?? '').trim().replace(/^\/+|\/+$/g, '');
    for (const f of [ref, sub]) {
      if (f && (f.includes('..') || f.startsWith('/'))) {
        return { ok: false, message: 'ref/path 不允许路径穿越' };
      }
    }

    const [owner, name] = repo.split('/');
    const refs = ref ? [ref, ref === 'main' ? 'master' : 'main'] : ['main', 'master'];
    let found: { raw: string; url: string; ref: string } | null = null;
    for (const r of refs) {
      const url = `${RAW_BASE}/${owner}/${name}/${r}/${sub ? `${sub}/` : ''}manifest.json`;
      const raw = await this.fetchText(url);
      if (!raw) continue;
      try {
        const probe = JSON.parse(raw);
        if (probe?.id && probe?.name) {
          found = { raw, url, ref: r };
          break;
        }
      } catch {
        // 下一个 ref
      }
    }
    if (!found) return { ok: false, message: '未找到有效的 manifest.json（检查 repo/ref/path）' };

    const m = JSON.parse(found.raw) as PluginManifest;
    if (!this.safeId(m.id)) return { ok: false, message: 'manifest.id 不合法（禁止路径穿越）' };
    if (!m.name || !m.version) return { ok: false, message: 'manifest 缺少 name/version' };
    const validation = validateManifest(m, { allowLegacy: m.manifest_version == null });
    if (!validation.ok) {
      return { ok: false, message: `manifest 校验未通过：${validation.errors.join('；')}` };
    }

    const digest = sha256(found.raw);
    if (dto.sha256?.trim() && dto.sha256.trim() !== digest) {
      return { ok: false, message: 'sha256 校验失败，清单可能被篡改' };
    }

    const targetDir = path.resolve(this.dir, m.id);
    if (path.dirname(targetDir) !== path.resolve(this.dir)) {
      return { ok: false, message: '插件 id 非法' };
    }
    if (fs.existsSync(targetDir)) {
      return { ok: false, message: `插件 ${m.id} 已存在，请用升级或先卸载` };
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const withSource: PluginManifest = {
      ...m,
      source: { type: 'github', repo, ref: found.ref, path: sub, sha256: digest },
    };
    fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(withSource, null, 2), 'utf8');
    this.scan();
    this.record({ kind: 'scan', pluginId: m.id, ok: true, detail: `从 GitHub 安装 ${repo}@${found.ref}` });
    this.logger.log(`已安装插件 ${m.id} ← ${found.url} (${digest.slice(0, 8)})`);
    return { ok: true, plugin: await this.detail(m.id), manifestUrl: found.url, sha256: digest };
  }

  /**
   * 在线升级：仅对带 source 的 GitHub 插件生效。远端 version 更高才覆盖 manifest.json；
   * sqlite 里的 config 不动（scan 用 INSERT ... ON CONFLICT DO NOTHING，配置原样保留）。
   */
  async upgrade(id: string, expectedSha?: string): Promise<InstallPluginResult> {
    const m = this.manifests.get(id);
    if (!m) return { ok: false, message: '插件不存在' };
    if (!m.source || m.source.type !== 'github') {
      return { ok: false, message: '该插件不是 GitHub 来源，无法在线升级' };
    }
    const { repo, ref, path: sub } = m.source;
    const [owner, name] = repo.split('/');
    if (!owner || !name) return { ok: false, message: '来源 repo 格式非法' };

    const refs = ref ? [ref, ref === 'main' ? 'master' : 'main'] : ['main', 'master'];
    let found: { raw: string; ref: string } | null = null;
    for (const r of refs) {
      const url = `${RAW_BASE}/${owner}/${name}/${r}/${sub ? `${sub}/` : ''}manifest.json`;
      const raw = await this.fetchText(url);
      if (!raw) continue;
      try {
        const probe = JSON.parse(raw);
        if (probe?.id === id && probe?.version) {
          found = { raw, ref: r };
          break;
        }
      } catch {
        // 下一个 ref
      }
    }
    if (!found) return { ok: false, message: '拉取远端 manifest 失败' };

    const remote = JSON.parse(found.raw) as PluginManifest;
    const validation = validateManifest(remote, { allowLegacy: remote.manifest_version == null });
    if (!validation.ok) {
      return { ok: false, message: `远端 manifest 校验未通过：${validation.errors.join('；')}` };
    }
    if (compareVersion(remote.version, m.version) <= 0) {
      return { ok: false, message: `已是最新版本（${m.version}）`, plugin: await this.detail(id) };
    }
    const digest = sha256(found.raw);
    // 只有调用方显式传入 registry 里新版本的 sha256 才校验；source.sha256 是安装时的溯源记录，
    // 升级时远端内容本就该变，不能用旧哈希卡住（否则任何升级都会被拒）。
    if (expectedSha?.trim() && expectedSha.trim() !== digest) {
      return { ok: false, message: '远端 sha256 与 registry 期望值不符，已阻止升级' };
    }

    const targetDir = path.resolve(this.dir, id);
    const file = path.join(targetDir, 'manifest.json');
    if (path.dirname(targetDir) !== path.resolve(this.dir) || !fs.existsSync(file)) {
      return { ok: false, message: '插件目录非法或不存在' };
    }
    const withSource: PluginManifest = {
      ...remote,
      source: { type: 'github', repo, ref: found.ref, path: sub, sha256: digest },
    };
    fs.writeFileSync(file, JSON.stringify(withSource, null, 2), 'utf8');
    this.scan();
    this.record({ kind: 'scan', pluginId: id, ok: true, detail: `升级 ${m.version} → ${remote.version}` });
    return { ok: true, plugin: await this.detail(id), sha256: digest, message: `已升级到 ${remote.version}` };
  }

  /** 卸载：仅删带 source 的外部插件目录 + sqlite 行；内置插件拒绝删除。 */
  uninstall(id: string): { ok: boolean; message?: string } {
    const m = this.manifests.get(id);
    if (!m) return { ok: false, message: '插件不存在' };
    if (!m.source) return { ok: false, message: '内置插件不可卸载，可停用' };
    const targetDir = path.resolve(this.dir, id);
    if (path.dirname(targetDir) !== path.resolve(this.dir)) {
      return { ok: false, message: '插件 id 非法' };
    }
    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
      this.db.run('DELETE FROM plugins WHERE id = ?', id);
      this.manifests.delete(id);
      this.record({ kind: 'scan', pluginId: id, ok: true, detail: `已卸载 ${id}` });
      return { ok: true, message: `已卸载 ${id}` };
    } catch (e) {
      const msg = `卸载失败：${(e as Error).message}`;
      this.record({ kind: 'scan', pluginId: id, ok: false, detail: msg });
      return { ok: false, message: msg };
    }
  }
}
