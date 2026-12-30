/**
 * 插件中心统一类型层（单一配置来源）。
 *
 * 为什么单独放 types/：
 * - manifest.settings 是配置的唯一真源，前端只按 schema 渲染，不在组件里硬编码字段；
 * - PluginCard / PluginBridgeConfig / pages/plugins/[id].vue 三处曾经各写一遍表单，
 *   类型也各写一遍，这次收敛到这一个文件，组件只消费类型 + PluginSettingsForm。
 * - composables/usePluginCenter.ts 通过 `export type { ... } from '~/types/plugin'`
 *   继续对外暴露旧名字，老调用点不需要改 import。
 */

/** 表单支持的类型。新增类型只允许在这里加，并在 PluginSettingsForm 里补一个渲染分支。 */
export type PluginSettingType = 'string' | 'text' | 'number' | 'boolean' | 'select' | 'password' | 'path' | 'url';

export const PLUGIN_SETTING_TYPES: PluginSettingType[] = [
  'string',
  'text',
  'number',
  'boolean',
  'select',
  'password',
  'path',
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
  default?: string | number | boolean;
  options?: Array<string | PluginSettingOption>;
  /**
   * 动态选项来源（select）：'installed-engines' = 本机已安装且可调用的本地引擎。
   * 后端下发 schema 时已把动态选项解析进 options；这里保留字段标记便于识别。
   */
  optionsFrom?: string;
  help?: string;
  placeholder?: string;
  required?: boolean;
  /** 仅用于分组语义，渲染层可忽略 */
  group?: string;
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
export const settingDefaultValue = (s: PluginSetting): string | number | boolean => {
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

export const isPasswordSetting = (s: PluginSetting) => s.type === 'password' || s.sensitive === true;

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
