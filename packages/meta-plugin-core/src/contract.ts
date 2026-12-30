/**
 * meta-plugin-core 契约层（插件中心规范 v1，见《元弈梦媒-插件中心规范规划》§2/§13.2）。
 *
 * 纯类型 + 常量，零依赖、框架无关：梦媒/网关/官网共用同一份 manifest 形态，
 * 宿主层（能力注册、执行环境、数据存储、权限上下文）各自实现，包只定义规矩。
 * 字段全下划线；旧 manifest 的 camelCase 字段（uiSlots/settings/optionsFrom）
 * 由宿主双读一版，不进 v1 契约。
 */

/** 插件五类型（§2.2）：技能是插件的一个类型，不再两套规范。 */
export type PluginType = 'connector' | 'tool' | 'skill' | 'extension_guide' | 'local_bridge';
export const PLUGIN_TYPES: PluginType[] = ['connector', 'tool', 'skill', 'extension_guide', 'local_bridge'];

/** 目录分类（§2.1）；开放字符串，宿主可扩展，内置五类先行。 */
export type PluginCategory = 'knowledge' | 'publish' | 'model' | 'collect' | 'other' | (string & {});

/** 权限声明：回答「它能碰什么」，安装时逐项给用户看；与 capabilities（能干什么）拆开。 */
export interface PluginPermission {
  key: string;
  /** 一句人话说清为什么要这个权限 */
  reason: string;
}

/** config_schema 字段类型收口（§4.2）；新类型先加进规范再用，不许插件自创控件。 */
export type PluginConfigFieldType =
  | 'text'
  | 'secret'
  | 'number'
  | 'boolean'
  | 'select'
  | 'multi_select'
  | 'folder_scope'
  | 'file_path'
  | 'url';
export const PLUGIN_CONFIG_FIELD_TYPES: PluginConfigFieldType[] = [
  'text', 'secret', 'number', 'boolean', 'select', 'multi_select', 'folder_scope', 'file_path', 'url',
];

/** basic=常用默认展开（≤5 个，逼作者做减法）；advanced=高级折叠。 */
export type PluginConfigGroup = 'basic' | 'advanced';

export interface PluginConfigOption {
  label: string;
  value: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginConfigFieldType;
  required?: boolean;
  default?: string | number | boolean | string[];
  help?: string;
  placeholder?: string;
  /** true=加密存储、回显掩码、永不进日志（secret 类型隐含 true） */
  sensitive?: boolean;
  group?: PluginConfigGroup;
  options?: PluginConfigOption[];
  /** 动态选项来源（宿主解析，如 'installed-engines'）；manifest 不写死 options */
  options_from?: string;
  min?: number;
  max?: number;
  /** number 字段是否必须为整数 */
  integer?: boolean;
  /** text/secret 校验正则（服务端强制，长度受限防滥用） */
  pattern?: string;
  min_length?: number;
  max_length?: number;
  /** url 字段是否允许内网地址（仅内置本地类插件；自制插件恒拒绝内网） */
  allow_private_url?: boolean;
  /** 联动显隐：{ key, equals } 宿主统一实现 */
  visible_when?: { key: string; equals: string | number | boolean };
}

/**
 * 定价模型（§11.3 + §13.2）：只有免费与使用积分，不开通订阅。
 * 会员是系统既有权益，插件只是挂载会员门槛（member_tier/member_access）。
 */
export type PluginPricingMode = 'free' | 'buyout' | 'per_use';
export type PluginMemberTier = 'none' | 'member' | 'pro' | (string & {});
export type PluginMemberAccess = 'none' | 'included' | 'discount';

export interface PluginPricing {
  mode: PluginPricingMode;
  /** 积分买断价；mode=buyout 时必填，会员单通道（included 且无积分价）可为 null */
  points_price?: number | null;
  /** 按次单价；mode=per_use 时必填 */
  per_use_points?: number | null;
  /** 最低会员等级 key；免费插件必须为 none（假免费真门槛不许） */
  member_tier?: PluginMemberTier;
  /** none=不挂会员；included=会员达标免费装用；discount=会员积分折扣价 */
  member_access?: PluginMemberAccess;
  /** member_access=discount 时的会员积分价，必须低于 points_price */
  member_points_price?: number | null;
  /** 可选试用天数，0/缺省=无试用 */
  trial_days?: number;
}

export const FREE_PRICING: PluginPricing = {
  mode: 'free',
  points_price: null,
  per_use_points: null,
  member_tier: 'none',
  member_access: 'none',
  member_points_price: null,
  trial_days: 0,
};

/** 价格类型标识（§13.6）：免费/积分/会员，由 pricing 派生，不许作者自填文案冒充。 */
export type PluginPriceType = 'free' | 'points' | 'member';

/** entry.kind 决定执行方式，用户界面无感（§2.1）。 */
export type PluginEntryKind = 'builtin' | 'declarative' | 'script' | 'external';
export interface PluginEntry {
  kind: PluginEntryKind;
  /** builtin 时宿主内的 handler 名；external 时本体说明（如浏览器扩展/本地程序） */
  handler?: string;
}

export interface PluginLifecycle {
  /** enable_only=安装即启用入口（本体在外部/内置）；install=真安装包 */
  install: 'enable_only' | 'install';
  /** keep_or_purge=卸载二选一（仅停用保留/停用并删除报数）；disable_only=只能停用 */
  uninstall: 'keep_or_purge' | 'disable_only';
}

/** manifest v1：一份说清我是谁、能干什么、要什么权限、要用户填什么配置。 */
export interface PluginManifestV1 {
  manifest_version: 1;
  /**
   * 全局唯一。内置用裸名（knowledge-obsidian），用户自制用 <author>.<name>
   * 命名空间防撞；市场发布后不可改、不可抢注内置名（§12.5）。
   */
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | { name: string; homepage?: string };
  provider?: string;
  icon?: string;
  type: PluginType;
  category: PluginCategory;
  capabilities?: string[];
  permissions?: PluginPermission[];
  config_schema?: PluginConfigField[];
  pricing?: PluginPricing;
  entry?: PluginEntry;
  lifecycle?: PluginLifecycle;
  builtin?: boolean;
  keywords?: string[];
  homepage?: string;
  license?: string;
  min_app_version?: string;
  /** L1 声明式声明块（entry.kind='declarative' 时必填，见 declarative.ts） */
  declarative?: import('./declarative').PluginDeclarative;
  /** L2 脚本声明块（entry.kind='script' 时必填，见 script.ts；原文不进 manifest） */
  script?: import('./script').PluginScript;
  /** 知识连接器插件对应的连接器 provider（宿主扩展字段，单一真相在连接器） */
  knowledge_provider?: string;
  /** admin=管理端运维插件，不进用户插件中心（宿主扩展字段） */
  surface?: string;
}

/** 内置插件 id 保留表：非内置 manifest 用这些 id 一律拒绝（冒名拦截，§12.5）。 */
export const BUILTIN_PLUGIN_IDS: string[] = [
  'local-agent-bridge',
  'multipost-publisher',
  'knowledge-ima',
  'knowledge-obsidian',
  'knowledge-feishu',
];

/** 保留命名空间：自制插件不得以这些作者段开头冒充官方。 */
export const RESERVED_PLUGIN_NAMESPACES: string[] = ['meta', 'yuanyi', 'metadream', 'official'];
