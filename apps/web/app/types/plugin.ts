/**
 * 插件中心统一类型层（单一配置来源）。
 *
 * 为什么单独放 types/：
 * - manifest.settings 是配置的唯一真源，前端只按 schema 渲染，不在组件里硬编码字段；
 * - 规范层组件在 components/plugin-core/（P1 抽 meta-plugin-core Vue 包，见该目录 README），
 *   本文件是其类型契约；宿主适配在 composables/usePluginHost.ts。
 * - composables/usePluginCenter.ts 通过 `export type { ... } from '~/types/plugin'`
 *   继续对外暴露旧名字，老调用点不需要改 import。
 */

/** 表单支持的类型。新增类型只允许在这里加，并在 PluginSettingsForm 里补一个渲染分支。 */
export type PluginSettingType = 'string' | 'text' | 'number' | 'boolean' | 'select' | 'multi_select' | 'password' | 'secret' | 'path' | 'file_path' | 'folder_scope' | 'url';

export const PLUGIN_SETTING_TYPES: PluginSettingType[] = [
  'string',
  'text',
  'number',
  'boolean',
  'select',
  'password',
  'secret',
  'path',
  'file_path',
  'folder_scope',
  'multi_select',
  'url',
];

export const isKnownSettingType = (type: string): type is PluginSettingType =>
  (PLUGIN_SETTING_TYPES as string[]).includes(type);

/** manifest 里 options 既可能是 ["codex"] 也可能是 [{ label, value }] */
export interface PluginSettingOption {
  label: string;
  value: string;
}

export interface PluginSetting {
  key: string;
  label: string;
  /** 未知类型（manifest 写了宿主不认识的 type）降级成只读展示，不炸表单 */
  type: PluginSettingType | string;
  default?: string | number | boolean | string[];
  options?: Array<string | PluginSettingOption>;
  /**
   * 动态选项来源（select）：'installed-engines' = 本机已安装且可调用的本地引擎。
   * 后端下发 schema 时已把动态选项解析进 options；这里保留字段标记便于识别。
   */
  optionsFrom?: string;
  /** 契约全下划线别名（P1）：动态选项来源 */
  options_from?: string;
  help?: string;
  placeholder?: string;
  required?: boolean;
  /** basic=常用（默认展开，≤5 项）/ advanced=高级（折叠）；缺省由宿主按顺序派生 */
  group?: 'basic' | 'advanced' | string;
  /** 联动显隐：{ key, equals } 或字段名，宿主统一实现（P0 只做 equals） */
  visible_when?: { key: string; equals?: unknown; in?: unknown[]; truthy?: boolean } | string;
  /** number 类型的边界 */
  min?: number;
  max?: number;
  /** text 类型的行数 */
  rows?: number;
  /** 兼容旧字段：等价于 type: 'password' */
  sensitive?: boolean;
}

export const normalizeSettingOptions = (options?: Array<string | PluginSettingOption>): PluginSettingOption[] =>
  (options ?? [])
    .map((o) => (typeof o === 'string' ? { label: o, value: o } : o))
    .filter((o): o is PluginSettingOption => !!o && typeof o.value === 'string');

/** 表单初值：boolean 缺省 false，number 缺省空串（不擅自给 0），其余缺省空串。 */
export const settingDefaultValue = (s: PluginSetting): string | number | boolean | string[] => {
  if (s.type === 'multi_select' || s.type === 'folder_scope')
    return Array.isArray(s.default) ? [...s.default] : typeof s.default === 'string' && s.default ? [s.default] : [];
  if (s.type === 'boolean') return typeof s.default === 'boolean' ? s.default : false;
  if (s.type === 'number') {
    if (typeof s.default === 'number') return s.default;
    if (typeof s.default === 'string' && s.default.trim() !== '' && Number.isFinite(Number(s.default))) {
      return Number(s.default);
    }
    return '';
  }
  if (typeof s.default === 'boolean') return s.default ? 'true' : '';
  return s.default ?? '';
};

export const isPasswordSetting = (s: PluginSetting) => s.type === 'password' || s.type === 'secret' || s.sensitive === true;


/** 统一状态机四态（规范 §3.2）：徽标只显示这四种，异常是 not_ready 子态带原因。 */
export type PluginState = 'not_installed' | 'not_enabled' | 'not_ready' | 'ready';
export const PLUGIN_STATE_LABEL: Record<PluginState, string> = {
  not_installed: '未安装',
  not_enabled: '未启用',
  not_ready: '未就绪',
  ready: '就绪',
};

/** 价格类型标识（规范 §13.6）：免费 / 积分 / 会员，双通道双标识。 */
export type PluginPriceType = 'free' | 'points' | 'member';

export interface PluginPricing {
  mode?: 'free' | 'buyout' | 'per_use' | string;
  points_price?: number | null;
  per_use_points?: number | null;
  member_tier?: string;
  member_access?: 'none' | 'included' | 'discount' | string;
  member_points_price?: number | null;
  trial_days?: number;
}

/** manifest 权限声明：key 内部标识，reason 人话（安装/授权时逐项给用户看）。 */
export interface PluginPermissionDecl {
  key: string;
  label?: string;
  reason?: string;
  hint?: string;
  /** 当前授权状态（decorate 下发时带） */
  granted?: boolean;
}

export type PluginType = 'connector' | 'tool' | 'skill' | 'extension_guide' | 'local_bridge';
export const PLUGIN_TYPE_LABEL: Record<string, string> = {
  connector: '连接器',
  tool: '工具',
  skill: '技能',
  extension_guide: '浏览器扩展',
  local_bridge: '本地桥接',
};

/** 后端 decorate 统一字段（并行落地）：缺失时宿主从旧字段派生，不假报。 */
export interface PluginDecorate {
  state?: PluginState;
  status_message?: string;
  /** 下一步动作：字符串文案，或 { label, action/href } */
  next_action?: string | { label?: string; action?: string; href?: string } | null;
  price_types?: PluginPriceType[];
  pricing?: PluginPricing;
  /** 授权来源：free/member/buyout/per_use/trial */
  grant_source?: string;
  /** decorate: permissions=当前授权 map，permissions_declared=manifest 声明列表 */
  permissions?: Record<string, boolean> | PluginPermissionDecl[];
  permissions_declared?: PluginPermissionDecl[];
  config_schema?: PluginSetting[];
  type?: PluginType | string;
  runtime?: string;
  category?: string;
  install_steps?: string[];
  /** P1 来源与审核：builtin|declarative|shared|market；shared 未审核必须明示 */
  source_kind?: string;
  reviewed?: boolean;
  author_id?: string;
  is_author?: boolean;
  share_url?: string;
}

export interface PluginSlot {
  pluginId: string;
  pluginName: string;
  section: 'flow' | 'studio' | 'resources';
  label: string;
  path: string;
  icon?: string;
  order?: number;
  badge?: string;
}

export interface PluginPageMeta {
  title?: string;
  description?: string;
}

/** manifest 里的分发来源：当前只支持 GitHub raw。 */
export interface PluginSource {
  type: 'github';
  repo: string;
  ref?: string;
  path?: string;
  sha256?: string;
}

/** registry 清单条目（市场可发现插件，与本地已安装解耦）。 */
export interface PluginRegistryItem {
  id: string;
  name: string;
  description: string;
  version: string;
  author?: string;
  /** 提供方（生态署名，如 George / 元弈） */
  provider?: string;
  icon?: string;
  keywords?: string[];
  capabilities?: string[];
  repo?: string;
  ref?: string;
  path?: string;
  sha256?: string;
  builtin?: boolean;
  /** knowledge = 内置知识连接器（ima/Obsidian/飞书），插件中心「知识连接」分类 */
  category?: string;
  knowledge_provider?: string;
  type?: PluginType | string;
  runtime?: string;
  permissions?: PluginPermissionDecl[];
  permissions_declared?: PluginPermissionDecl[];
  config_schema?: PluginSetting[];
  pricing?: PluginPricing;
  price_types?: PluginPriceType[];
  install_steps?: string[];
  /** P1 来源与审核：builtin|declarative|shared|market；shared 未审核必须明示 */
  source_kind?: string;
  reviewed?: boolean;
  author_id?: string;
  is_author?: boolean;
  share_url?: string;
}

/** 生态条目 = registry 条目 + 接入状态（installed 指 manifest 已接入生态，不代表用户已在本机/浏览器装好插件本体；本体连接状态另行真实检测）。 */
export interface PluginMarketItem extends PluginRegistryItem {
  installed: boolean;
  installedVersion: string | null;
  upgradable: boolean;
}

export interface MarketSearchResult {
  items: PluginMarketItem[];
  source: 'local' | 'remote';
  error?: string;
  total: number;
}

export interface InstallPluginResult {
  ok: boolean;
  plugin?: PluginItem;
  message?: string;
  manifestUrl?: string;
  sha256?: string;
}

export interface PluginItem {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  provider?: string;
  icon?: string;
  capabilities?: string[];
  uiSlots?: PluginSlot[];
  page?: PluginPageMeta;
  settings?: PluginSetting[];
  source?: PluginSource;
  keywords?: string[];
  homepage?: string;
  license?: string;
  category?: string;
  builtin?: boolean;
  knowledge_provider?: string;
  surface?: string;
  /** 内置知识连接器插件的真实状态（派生自知识连接器，单一真相；不含配置与凭证） */
  knowledge?: {
    provider: string;
    installed: boolean;
    status: 'disabled' | 'not_configured' | 'ready' | 'error';
    status_message: string;
    index_entry_count: number;
    updated_at: string | null;
  };
  enabled: boolean;
  config: Record<string, any>;
  installed_at: string | null;
  /** decorate 统一字段（后端并行提供，缺失时前端派生兜底） */
  state?: PluginState;
  status_message?: string;
  next_action?: PluginDecorate['next_action'];
  price_types?: PluginPriceType[];
  pricing?: PluginPricing;
  grant_source?: string;
  type?: PluginType | string;
  runtime?: string;
  /** decorate: permissions=当前授权 map；permissions_declared=manifest 声明 */
  permissions?: Record<string, boolean> | PluginPermissionDecl[];
  permissions_declared?: PluginPermissionDecl[];
  config_schema?: PluginSetting[];
  install_steps?: string[];
  granted_permissions?: Record<string, boolean>;
  installed?: boolean;
}

export type PluginCenterTab = 'entries' | 'installed' | 'market' | 'bridge';

/** 后端 probe 归一化结果。ok 与 online 同义（online 为兼容旧字段保留）。 */
export interface PluginBridgeProbe {
  ok?: boolean;
  online: boolean;
  url?: string;
  latencyMs?: number;
  detail?: string;
  observedAt?: string;
  agents?: Array<{ name: string; path: string }>;
}

/** 后端最近事件（probe / scan / toggle / settings），只展示真实记录，没有就空态。 */
export interface PluginEvent {
  at: string;
  kind: 'scan' | 'toggle' | 'settings' | 'probe' | 'engine';
  pluginId: string;
  ok?: boolean;
  detail?: string;
}

/** 兼容旧名：UI 侧宽松配置项 = PluginSetting */
export type UIPluginSetting = PluginSetting;

/** 「该插件是否需要桥接」的唯一判断处，前后端语义保持一致。 */
export const pluginNeedsBridge = (plugin: { capabilities?: string[] } | null | undefined): boolean =>
  (plugin?.capabilities ?? []).some(
    (c) => c === 'local.agent' || c === 'offline' || /^local\./i.test(c) || /bridge/i.test(c),
  );

/** ── P1 契约（全下划线，后端并行提供；缺失时前端明示未就绪不假成功）── */
export interface PluginCapabilityDecl {
  key: string;
  label: string;
  description?: string;
  permission_key?: string;
  permission_reason?: string;
  executable?: boolean;
}
export interface PluginPricingContext {
  /** 付费开关 plugin_market_paid_enabled；false 时不假装可买 */
  paid_enabled: boolean;
  member_tier?: string;
  member_active?: boolean;
  member_expires_at?: string | null;
  points_balance?: number;
  member_gate?: any;
}
export interface PluginAuditItem {
  id?: string;
  plugin_id: string;
  plugin_name?: string;
  action: string;
  action_label?: string;
  result?: string;
  detail?: string;
  actor_label?: string;
  created_at: string;
  points_delta?: number;
}
export interface PluginAuthorStats {
  plugin_id: string;
  plugin_name?: string;
  install_count?: number;
  call_count?: number;
  success_count?: number;
  failure_count?: number;
  active_user_count?: number;
  points_earned?: number;
}
export interface PluginManifestDraft {
  manifest_version: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: { name: string; homepage?: string };
  type: string;
  category: string;
  icon?: string;
  capabilities: string[];
  permissions: Array<{ key: string; reason: string }>;
  config_schema: PluginSetting[];
  pricing: PluginPricing & { mode: string };
  entry: { kind: 'declarative' | 'script'; handler?: string };
  script?: {
    system_capabilities?: string[];
    network_domains?: string[];
    file_scope_keys?: string[];
    data_categories?: string[];
    credits_cap_per_run?: number;
  };
  lifecycle: { install: string; uninstall: string };
  declarative?: {
    system_capabilities: string[];
    network_domains?: string[];
    connector?: { base_url: string; auth_type?: string; auth_config_key?: string; auth_header?: string; field_mapping?: Record<string, string> };
    tool?: { steps: Array<{ capability: string; label?: string }> };
  };
  [key: string]: any;
}

/** ── P2 市场契约（全下划线，后端并行实现；缺失字段前端明示未知，不假零）──
 * 商品 = registry 条目 + 市场统计/授权/审核。评分、安装量后端统计，不信前端上报；
 * 无数据时为 null，界面显示「暂无评分 / —」，不冒充真零。
 */
export type PluginMarketSort = 'recommended' | 'installs' | 'rating' | 'newest';
export type PluginReviewStatus =
  | 'draft' | 'pending' | 'approved' | 'rejected' | 'listed' | 'delisted' | 'revoked' | string;
export type PluginGrantSource = 'free' | 'member' | 'buyout' | 'per_use' | 'trial' | string;

export interface PluginMarketVersion {
  version: string;
  released_at?: string | null;
  changelog?: string;
  /** 本版本新增权限（更新确认必须逐项给用户看，不静默扩权） */
  added_permissions?: PluginPermissionDecl[];
  /** 付费升级价（积分）；null/缺失=免费更新。金额只进商品卡与订单摘要 */
  upgrade_points_price?: number | null;
  revoked?: boolean;
}

export interface PluginMarketProduct extends PluginRegistryItem {
  /** 一句话（卡片只露一句话；缺失回落 description 首句） */
  summary?: string;
  /** 能力说明长文（商品详情；纯文本分段渲染，不注入 HTML） */
  detail?: string;
  author_name?: string;
  author_verified?: boolean;
  install_count?: number | null;
  rating_avg?: number | null;
  rating_count?: number | null;
  recommended?: boolean;
  listed_at?: string | null;
  updated_at?: string | null;
  review_status?: PluginReviewStatus;
  /** 已审核 / 已审核·付费（§11.4）；分享未审核不进市场 */
  trust_label?: string;
  installed?: boolean;
  installed_version?: string | null;
  owned?: boolean;
  grant_source?: PluginGrantSource | null;
  trial_expires_at?: string | null;
  upgradable?: boolean;
  latest_version?: string | null;
  /** 含更新范围人话，如「含同主版本更新」 */
  update_scope?: string;
  versions?: PluginMarketVersion[];
  /** 信任四问（读什么/存哪/谁能看/怎么删）；缺失前端按权限派生兜底并明示 */
  trust_answers?: Array<{ label: string; text: string }>;
  /** 沙箱限额明示（L2 脚本插件） */
  sandbox_limits?: PluginSandboxLimits;
  runtime_kind?: 'declarative' | 'script' | 'builtin' | string;
}

export interface PluginSandboxLimits {
  network_domains?: string[];
  file_scope?: string;
  data_scope?: string;
  points_cap_per_call?: number | null;
  timeout_ms?: number | null;
  memory_mb?: number | null;
  concurrency?: number | null;
}

export interface PluginMarketReview {
  id: string;
  plugin_id: string;
  author_label?: string;
  rating: number;
  content: string;
  created_at: string;
  is_mine?: boolean;
}

export interface PluginOwnedItem {
  plugin_id: string;
  name: string;
  version?: string | null;
  latest_version?: string | null;
  grant_source?: PluginGrantSource | null;
  /** 已购未装 / 已装（派生自授权+安装记录，后端为准） */
  installed: boolean;
  per_use_points?: number | null;
  trial_expires_at?: string | null;
  member_expires_at?: string | null;
  upgradable?: boolean;
  update?: PluginMarketVersion | null;
  price_types?: PluginPriceType[];
  pricing?: PluginPricing;
}

export interface PluginReportItem {
  id: string;
  plugin_id: string;
  plugin_name?: string;
  reason_type: 'report' | 'copyright' | string;
  detail?: string;
  status: string;
  status_label?: string;
  resolution?: string;
  created_at: string;
  updated_at?: string;
}

export interface PluginAuthorPlugin {
  plugin_id: string;
  name: string;
  version?: string;
  runtime_kind?: string;
  review_status?: PluginReviewStatus;
  review_note?: string;
  listed?: boolean;
  install_count?: number | null;
  rating_avg?: number | null;
  pricing?: PluginPricing;
  price_types?: PluginPriceType[];
  /** 脚本声明（原文不回传前端定版：服务端加密存储，编辑时 code 为空、需重新粘贴完整代码） */
  script?: { language?: string; code?: string; entry?: string };
  manifest?: Record<string, any>;
  sandbox_limits?: PluginSandboxLimits;
  updated_at?: string;
}

export interface PluginAuthorEarnings {
  summary?: {
    points_earned_total?: number;
    points_pending?: number;
    points_settled?: number;
    member_pool_points?: number;
  };
  items?: Array<{
    id: string;
    plugin_id?: string;
    plugin_name?: string;
    kind?: string;
    kind_label?: string;
    points: number;
    status?: string;
    created_at: string;
    note?: string;
  }>;
  member_pool?: {
    period?: string;
    pool_points_total?: number;
    my_effective_users?: number;
    my_calls?: number;
    my_share_percent?: number | null;
    my_points?: number;
  } | null;
  message?: string;
}
