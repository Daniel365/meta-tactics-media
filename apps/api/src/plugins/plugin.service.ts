import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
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
import { runtimeConfigString } from '../config-center/runtime-config';
import { KnowledgeService } from '../knowledge/knowledge.service';
import {
  configSchemaToLegacySettings,
  derivePluginState,
  derivePriceTypes,
  legacySettingsToConfigSchema,
  normalizePricing,
  validateManifest,
  type PluginConfigField,
  type PluginEntry,
  type PluginLifecycle,
  type PluginNextAction,
  type PluginPermission,
  type PluginPriceType,
  type PluginPricing,
  type PluginState,
  type PluginType,
} from 'meta-plugin-core';
import { encryptValue } from '../config-center/dynamic-config.service';
import { checkPluginGate } from './plugin-gate';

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
@Injectable()
export class PluginService implements OnModuleInit {
  private readonly logger = new Logger(PluginService.name);
  private readonly manifests = new Map<string, PluginManifest>();
  /** 最近事件（内存环形缓冲，最多 60 条；重启即清空，前端需容忍空态） */
  private readonly recent: PluginEvent[] = [];
  private readonly maxEvents = 60;
  private warnedPlaintext = false;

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
    this.loadEngineState();
    this.scan();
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

  /** 授权开关当前值：声明项逐项给布尔；缺省已授权（安装确认口径），显式 false 才算撤销 */
  private grantedPermissions(m: PluginManifest, stored: Record<string, any>): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const perm of m.permissions ?? []) out[perm.key] = stored?.[perm.key] !== false;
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
      if (this.isSensitiveField(f) && out[f.key]) out[f.key] = maskConfigSecret(out[f.key]);
    }
    return out;
  }

  /** 必填配置是否齐（有值或有默认值）；未齐给未就绪原因 */
  private missingRequired(m: PluginManifest, config: Record<string, any>): string[] {
    return this.normalizeManifest(m).config_schema
      .filter((f) => f.required)
      .filter((f) => {
        const v = config?.[f.key] ?? f.default;
        return v === undefined || v === null || String(v).trim() === '';
      })
      .map((f) => f.label || f.key);
  }

  private async decorate(m: PluginManifest, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const norm = this.normalizeManifest(m);
    const base = {
      ...m,
      manifest_version: norm.manifest_version,
      type: norm.type,
      category: norm.category,
      permissions_declared: norm.permissions_declared,
      config_schema: norm.config_schema,
      pricing: norm.pricing,
      price_types: norm.price_types,
      entry: norm.entry,
      lifecycle: norm.lifecycle,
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
      permissions: this.grantedPermissions(m, storedPerms),
      installed_at: r?.installed_at ?? null,
      state: derived.state,
      status_message: derived.status_message,
      next_action: derived.next_action,
    };
  }

  async list(ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    return Promise.all(
      Array.from(this.manifests.values())
        .filter((m) => this.visible(m, ownerType))
        .map((m) => this.decorate(m, ownerUserId, ownerType)),
    );
  }

  async detail(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const m = this.manifests.get(id);
    if (!m || !this.visible(m, ownerType)) return null;
    return this.decorate(m, ownerUserId, ownerType);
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

  async toggle(id: string, enabled: boolean, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const manifest = this.manifests.get(id);
    if (!manifest || !this.visible(manifest, ownerType)) return null;
    if (this.isKnowledge(manifest)) {
      // 安装=启用入口、停用保留配置：委托知识连接器本身，不写 plugin_user_state
      if (!ownerUserId || !this.knowledge) return null;
      this.knowledge.setPluginEnabled(ownerUserId, manifest.knowledge_provider!, !!enabled);
      this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: enabled ? '知识连接器已启用' : '知识连接器已停用（配置与索引保留）' });
      return this.decorate(manifest, ownerUserId, ownerType);
    }
    if (ownerUserId) {
      // 未安装时停用无意义：不建行，保持 not_installed 语义；启用即安装
      if (!enabled && !this.row(id, ownerUserId, ownerType)) {
        return this.decorate(manifest, ownerUserId, ownerType);
      }
      this.upsertUserState(ownerUserId, id, { enabled }, ownerType);
    } else {
      this.db.run('UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?', enabled ? 1 : 0, now(), id);
    }
    this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: enabled ? '已启用' : '已停用（真停用，不删模型组）' });
    return this.decorate(this.manifests.get(id)!, ownerUserId, ownerType);
  }

  /**
   * 授权即时生效（规范 §4.4：拨开关即落库，废除「保存后生效」）。
   * - 知识插件委托连接器现读现判（permissions_json 单一真相在 knowledge_connectors）；
   * - 普通插件 permissions_json 落 plugin_user_state，调用强制点现读（plugin-gate）。
   * 只收 manifest 声明过的权限 key，未知 key 丢弃；值必须为布尔。
   */
  async setPermissions(
    id: string,
    permissions: Record<string, any>,
    ownerUserId = '',
    ownerType: 'user' | 'admin' = 'user',
  ) {
    const manifest = this.manifests.get(id);
    if (!manifest || !this.visible(manifest, ownerType)) return null;
    if (this.isKnowledge(manifest)) {
      if (!ownerUserId || !this.knowledge) return null;
      this.knowledge.setPluginPermissions(ownerUserId, manifest.knowledge_provider!, permissions ?? {});
      this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '分级授权已更新（即时生效）' });
      return this.decorate(manifest, ownerUserId, ownerType);
    }
    if (!ownerUserId) return null;
    const declared = new Set((manifest.permissions ?? []).map((x) => x.key));
    const cur = this.parse(this.row(id, ownerUserId, ownerType)?.permissions_json);
    const next: Record<string, boolean> = { ...cur };
    for (const [key, value] of Object.entries(permissions ?? {})) {
      if (!declared.has(key) || typeof value !== 'boolean') continue;
      next[key] = value;
    }
    this.upsertUserState(ownerUserId, id, { permissions: next }, ownerType);
    this.record({ kind: 'toggle', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '授权已更新（即时生效）' });
    return this.decorate(manifest, ownerUserId, ownerType);
  }

  /** 服务端强制点查询：该 owner 此刻能否调用该插件（现读现判，不信前端） */
  isEnabledFor(id: string, ownerUserId = '', ownerType: 'user' | 'admin' = 'user', permissionKey?: string) {
    return checkPluginGate(this.db, ownerType, ownerUserId, id, permissionKey);
  }

  /**
   * 保存配置（收口版）：与 saveSettings 同一校验通道——只收 config_schema
   * 声明键（含旧键别名映射），未知键丢弃，敏感字段加密落库、掩码回显视为不修改，
   * 旧键双写一版。未提交的键保留旧值（部分保存不清空）。校验失败保留旧值并记事件。
   */
  async saveConfig(id: string, config: Record<string, any>, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const manifest = this.manifests.get(id);
    // 知识连接器配置只走连接中心组件与知识接口，插件 config 不双写；运维插件不进用户端
    if (!manifest || this.isKnowledge(manifest) || !this.visible(manifest, ownerType)) return null;
    const { plugin } = await this.saveSettings(id, config ?? {}, ownerUserId, ownerType);
    return plugin;
  }

  /**
   * 按 config_schema（旧 settings 双读）校验并归一化后保存。
   * - 未知键丢弃（不让前端塞任意字段进 sqlite）；旧键别名映射到新键并双写；
   * - number 转数字、boolean 转布尔、select 只接受合法选项；
   * - required 且缺失 → 记 error 并保留旧值；
   * - 敏感字段加密落库，提交掩码/空值视为不修改（清除走卸载/断开）。
   */
  async saveSettings(id: string, values: Record<string, any>, ownerUserId = '', ownerType: 'user' | 'admin' = 'user') {
    const m = this.manifests.get(id);
    if (!m || this.isKnowledge(m) || !this.visible(m, ownerType)) {
      return { plugin: null, errors: [{ key: '*', message: '插件不存在或配置不在插件中心维护' }] };
    }
    const schema = this.normalizeManifest(m).config_schema;
    const prev = this.readConfig(this.parse(this.row(id, ownerUserId, ownerType)?.config));
    const incoming = this.readConfig(values ?? {});
    const errors: Array<{ key: string; message: string }> = [];
    const next: Record<string, any> = { ...prev };

    for (const f of schema) {
      const raw = incoming?.[f.key];
      const sensitive = this.isSensitiveField(f);
      const empty = raw === undefined || raw === null || String(raw).trim() === '';

      if (empty) {
        if (f.required && f.type !== 'boolean' && !prev[f.key]) {
          errors.push({ key: f.key, message: `${f.label || f.key} 为必填项` });
        } else if (raw === undefined || sensitive) {
          // 未提交/敏感空值保持原值，不主动清掉
        } else {
          delete next[f.key];
        }
        continue;
      }
      if (sensitive && isMaskedSecret(raw)) continue; // 掩码回显提交 = 不修改

      if (f.type === 'boolean') {
        next[f.key] = raw === true || raw === 'true' || raw === 1 || raw === '1';
      } else if (f.type === 'number') {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          errors.push({ key: f.key, message: '请填写数字' });
          continue;
        }
        if (typeof f.min === 'number' && n < f.min) {
          errors.push({ key: f.key, message: `不能小于 ${f.min}` });
          continue;
        }
        if (typeof f.max === 'number' && n > f.max) {
          errors.push({ key: f.key, message: `不能大于 ${f.max}` });
          continue;
        }
        next[f.key] = n;
      } else if (f.type === 'select' || f.type === 'multi_select') {
        const legacy = (m.settings ?? []).find((x) => x.key === f.key);
        const allowed = legacy
          ? (await this.resolveOptions(legacy, ownerUserId, ownerType)).map((o) => o.value)
          : (f.options ?? []).map((o) => o.value);
        if (f.type === 'multi_select') {
          const vals = (Array.isArray(raw) ? raw : String(raw).split(','))
            .map((x: any) => String(x).trim()).filter(Boolean);
          if (allowed.length && vals.some((v) => !allowed.includes(v))) {
            errors.push({ key: f.key, message: '请选择有效选项' });
            continue;
          }
          next[f.key] = vals;
        } else {
          const val = String(raw);
          // 动态候选（options_from）里，当前已保存的旧值也算合法：引擎暂时没装时别把整张表单卡死
          const keep = f.options_from ? String(prev?.[f.key] ?? '') : '';
          if (allowed.length && !allowed.includes(val) && val !== keep) {
            errors.push({ key: f.key, message: '请选择有效选项' });
            continue;
          }
          next[f.key] = val;
        }
      } else if (f.type === 'url') {
        const val = String(raw).trim();
        if (!/^https?:\/\/[^\s]+$/i.test(val)) {
          errors.push({ key: f.key, message: '请输入 http:// 或 https:// 开头的地址' });
          continue;
        }
        next[f.key] = val;
      } else if (f.type === 'file_path') {
        const val = String(raw).trim();
        if (/\s/.test(val)) {
          errors.push({ key: f.key, message: '路径中不能包含空格' });
          continue;
        }
        next[f.key] = val;
      } else if (f.type === 'folder_scope') {
        next[f.key] = (Array.isArray(raw) ? raw : String(raw).split(','))
          .map((x: any) => String(x).trim()).filter(Boolean).slice(0, 50);
      } else {
        next[f.key] = String(raw);
      }
      if (sensitive && typeof next[f.key] === 'string' && next[f.key]) {
        next[f.key] = this.encryptSecret(next[f.key]);
      }
    }

    if (errors.length) {
      this.record({
        kind: 'settings',
        pluginId: id,
        ok: false,
        owner_type: ownerType,
        owner_id: ownerUserId,
        detail: `校验失败: ${errors.map((e) => e.message).join('；')}`,
      });
      return { plugin: await this.decorate(m, ownerUserId, ownerType), errors };
    }

    const stored = this.dualWriteConfig(next);
    if (ownerUserId) this.upsertUserState(ownerUserId, id, { config: stored }, ownerType);
    else this.db.run('UPDATE plugins SET config = ?, updated_at = ? WHERE id = ?', JSON.stringify(stored), now(), id);
    this.record({ kind: 'settings', pluginId: id, ok: true, owner_type: ownerType, owner_id: ownerUserId, detail: '配置已保存' });
    return { plugin: await this.decorate(m, ownerUserId, ownerType), errors: [] as Array<{ key: string; message: string }> };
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
