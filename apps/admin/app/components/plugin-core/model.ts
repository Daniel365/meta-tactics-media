/**
 * plugin-core 规范层 · 管理端宿主模型派生。
 *
 * 与用户端 apps/web/app/components/plugin-core/model.ts 同规范、同形态：
 * 状态四徽标与价格类型标识的派生逻辑只用共享包 meta-plugin-core
 * （derivePriceTypes / normalizePricing 与后端 decorate 同一份），
 * 不在管理端再抄一份状态机/定价判断；本文件只做宿主适配——
 * 把后端 decorate 字段（state/status_message/next_action/pricing/
 * price_types/config_schema/permissions_declared）拼成页面 view，
 * 并叠加管理员本人的 probe 信号。owner 由后端按管理员登录态推导，
 * 前端不传 owner、不出现绑定用户账号的入口。
 */
import * as pluginCore from 'meta-plugin-core';
import type {
  PluginConfigField,
  PluginPriceType,
  PluginPricing,
  PluginState,
} from 'meta-plugin-core';

// 共享包当前是 CJS dist：命名空间导入保证 Vite/Rollup interop，
// 派生逻辑仍是包内同一份，不在管理端复制。
const { derivePriceTypes, normalizePricing } = pluginCore;

export type { PluginPriceType, PluginPricing, PluginState };

export const PLUGIN_STATE_LABEL: Record<PluginState, string> = {
  not_installed: '未安装',
  not_enabled: '未启用',
  not_ready: '未就绪',
  ready: '就绪',
};

export const CATEGORY_LABEL: Record<string, string> = {
  knowledge: '知识连接',
  publish: '发布',
  model: '模型',
  collect: '采集',
  other: '其他',
};

export const TYPE_LABEL: Record<string, string> = {
  connector: '连接器',
  tool: '工具',
  skill: '技能',
  extension_guide: '浏览器扩展',
  local_bridge: '本地桥接',
};

/** 能力内部词 → 人话（规范 §5.1：不对用户展示 local.agent 这类内部词）。 */
const CAPABILITY_LABEL: Record<string, string> = {
  'knowledge.read': '只读检索你的知识',
  'knowledge.import': '把挑中的条目导入素材',
  'knowledge.write': '把成品写回你的知识库',
  'ai.completion': '用本地引擎写作',
  'local.agent': '调用你电脑上的本地引擎',
  offline: '在本机运行，不经云端',
  'publish.browser-extension': '经浏览器扩展一键发布',
  'publish.video': '发布视频',
  'publish.article': '发布图文/长文',
  'publish.dynamic': '发布动态',
};
export const capabilityLabel = (cap: string): string => CAPABILITY_LABEL[cap] ?? '扩展功能';

/** config_schema 字段：共享包契约 + 宿主渲染需要的 rows/旧 optionsFrom 双读。 */
export type AdminPluginConfigField = PluginConfigField & {
  rows?: number;
  optionsFrom?: string;
};

export interface AdminPluginPermissionItem {
  key: string;
  label: string;
  hint?: string;
}

export interface AdminPluginProbe {
  ok?: boolean;
  online?: boolean;
  detail?: string;
  observedAt?: string;
  checked_at?: string;
  /** client_report=本体在浏览器，服务端无法确认，不拿它覆盖状态 */
  source?: string;
  state?: PluginState;
  next_action?: string;
}

export interface AdminPluginView {
  id: string;
  name: string;
  description: string;
  providerLabel: string;
  version: string;
  category: string;
  categoryLabel: string;
  type: string;
  typeLabel: string;
  installed: boolean;
  enabled: boolean;
  state: PluginState;
  statusMessage: string;
  nextActionLabel: string;
  priceTypes: PluginPriceType[];
  pricing: PluginPricing;
  grantSourceLabel: string;
  capabilityLabels: string[];
  permissionItems: AdminPluginPermissionItem[];
  grantedPermissions: Record<string, boolean>;
  configSchema: AdminPluginConfigField[];
  installSteps: string[];
  installedAt: string | null;
  /** 后端 decorate 原始行（配置值等宿主数据从这里取） */
  plugin: any;
}

const NEXT_ACTION_LABEL: Record<string, string> = {
  install: '安装',
  enable: '启用',
  configure: '去配置',
  authorize: '去授权',
  reconnect: '重新检测',
  open: '打开',
  none: '',
};

const nextActionText = (na: any): string => {
  if (!na) return '';
  if (typeof na === 'string') return NEXT_ACTION_LABEL[na] ?? na;
  return na.label ?? (na.action ? (NEXT_ACTION_LABEL[na.action] ?? '') : '');
};

const grantSourceLabel = (priceTypes: PluginPriceType[], grantSource?: string): string => {
  switch (grantSource) {
    case 'free':
      return '免费安装，长期有效';
    case 'member':
      return '会员权益，会员到期后停用（配置保留）';
    case 'buyout':
      return '已用积分买断，长期有效';
    case 'per_use':
      return '按次使用积分，失败不扣费';
    case 'trial':
      return '试用中，到期停用（配置保留）';
    default:
      break;
  }
  if (priceTypes.includes('free')) return '免费安装，长期有效';
  if (priceTypes.includes('member') && priceTypes.includes('points'))
    return '会员免费装，或积分买断';
  if (priceTypes.includes('member')) return '会员专享';
  if (priceTypes.includes('points')) return '积分购买后长期可用';
  return '';
};

const deriveInstallSteps = (type: string): string[] => {
  switch (type) {
    case 'extension_guide':
      return [
        '在浏览器里自行安装扩展本体（系统不代装），并在扩展弹窗里授权要用的站点。',
        '回本页启用插件，在常用配置里确认默认发布模式与标签。',
        '扩展连接状态由浏览器检测，管理端服务端无法确认，不假报已连接。',
      ];
    case 'local_bridge':
      return [
        '在下方引擎清单里选引擎，自行安装到本机并完成引擎自己的登录（系统不代装）。',
        '装好后点「重新检测」，真实探测本机引擎与桥接端口。',
        '状态变为「就绪」后，把引擎模型接入「我的模型」即可选用。',
      ];
    case 'connector':
      return [
        '点「安装」启用，先看清授权范围，默认只开最低档。',
        '在常用配置里完成授权与配置，状态变为「就绪」后即可使用。',
      ];
    default:
      return [
        '按该插件的说明自行安装到本机或浏览器（系统不代装）。',
        '装好后回来点「重新检测」确认连接状态，状态变为「就绪」后对应功能才可用。',
      ];
  }
};

const normalizeOptions = (options: any): Array<{ label: string; value: string }> =>
  (Array.isArray(options) ? options : [])
    .map((o: any) => (typeof o === 'string' ? { label: o, value: o } : o))
    .filter((o: any) => !!o && typeof o.value === 'string')
    .map((o: any) => ({ label: String(o.label ?? o.value), value: o.value }));

/**
 * config_schema 是配置唯一定义；动态选项（options_from=installed-engines）
 * 后端在 settings 里解析成真实 options，这里按 key 合并回 schema，
 * 保证下拉有候选、当前值不在候选时也有「（未安装）」兜底项。
 */
const mergeConfigSchema = (plugin: any): AdminPluginConfigField[] => {
  const schema: any[] = Array.isArray(plugin?.config_schema) ? plugin.config_schema : [];
  const settings: any[] = Array.isArray(plugin?.settings) ? plugin.settings : [];
  if (!schema.length) {
    return settings.map((s: any) => ({
      ...s,
      type: s.type === 'string' ? 'text' : s.type === 'password' ? 'secret' : s.type === 'path' ? 'file_path' : s.type,
      group: s.group === 'advanced' ? 'advanced' : 'basic',
      options: normalizeOptions(s.options),
      options_from: s.optionsFrom,
    }));
  }
  const byKey = new Map(settings.map((s: any) => [s.key, s]));
  return schema.map((f: any) => {
    const legacy = byKey.get(f.key);
    const options = normalizeOptions(f.options?.length ? f.options : legacy?.options);
    return { ...f, options: options.length ? options : f.options };
  });
};

const VALID_STATES: PluginState[] = ['not_installed', 'not_enabled', 'not_ready', 'ready'];

/**
 * 后端 decorate 行 + 管理员本人 probe → 统一 view。
 * state 派生顺序：本地桥 probe 真实信号 > decorate.state > installed/enabled 兜底；
 * 浏览器扩展的 client_report 不覆盖状态（服务端确认不了，不假阳性也不假阴性）。
 */
export function toAdminPluginView(plugin: any, probe?: AdminPluginProbe | null): AdminPluginView {
  const id = String(plugin?.id ?? '');
  const category = String(plugin?.category ?? 'other');
  const type = String(plugin?.type ?? 'tool');
  const installed = plugin?.installed !== undefined ? !!plugin.installed : !!plugin?.enabled;
  const enabled = !!plugin?.enabled;
  const pricing = normalizePricing(plugin?.pricing);
  const priceTypes: PluginPriceType[] = Array.isArray(plugin?.price_types) && plugin.price_types.length
    ? [...new Set(plugin.price_types as PluginPriceType[])]
    : derivePriceTypes(plugin?.pricing);

  let state: PluginState = VALID_STATES.includes(plugin?.state)
    ? plugin.state
    : !installed
      ? 'not_installed'
      : !enabled
        ? 'not_enabled'
        : 'not_ready';
  let statusMessage = String(plugin?.status_message ?? '');
  let nextActionLabel = nextActionText(plugin?.next_action);

  if (installed && enabled && type === 'local_bridge' && probe && probe.source !== 'client_report') {
    if (probe.ok ?? probe.online) {
      state = 'ready';
      statusMessage = probe.detail || statusMessage || '已连接本机，可以使用。';
      nextActionLabel = '';
    } else {
      state = 'not_ready';
      statusMessage = probe.detail || statusMessage || '连不上本机：确认引擎已安装并启动后重新检测。';
      nextActionLabel = '重新检测';
    }
  }
  if (!statusMessage) {
    statusMessage =
      state === 'not_installed'
        ? '还没安装，装好本体后回来启用检测。'
        : state === 'not_enabled'
          ? '已停用，配置保留，重新启用不用重配。'
          : state === 'not_ready'
            ? '还差一步，按下方下一步处理。'
            : '已启用，可以使用。';
  }
  if (!nextActionLabel && state !== 'ready') {
    nextActionLabel =
      state === 'not_installed' ? '安装' : state === 'not_enabled' ? '启用' : '去配置';
  }

  const declared: any[] = Array.isArray(plugin?.permissions_declared)
    ? plugin.permissions_declared
    : Array.isArray(plugin?.permissions)
      ? plugin.permissions
      : [];
  const granted: Record<string, boolean> =
    plugin?.permissions && !Array.isArray(plugin.permissions) ? { ...plugin.permissions } : {};
  for (const p of declared) {
    if (granted[p.key] === undefined) granted[p.key] = p.granted !== false;
  }

  return {
    id,
    name: String(plugin?.name ?? id),
    description: String(plugin?.description ?? ''),
    providerLabel: String(
      plugin?.provider ??
        (typeof plugin?.author === 'string' ? plugin.author : plugin?.author?.name) ??
        '未知提供方',
    ),
    version: String(plugin?.version ?? '0.0.0'),
    category,
    categoryLabel: CATEGORY_LABEL[category] ?? (category || '其他'),
    type,
    typeLabel: TYPE_LABEL[type] ?? '插件',
    installed,
    enabled,
    state,
    statusMessage,
    nextActionLabel,
    priceTypes,
    pricing,
    grantSourceLabel: grantSourceLabel(priceTypes, plugin?.grant_source),
    capabilityLabels: [
      ...new Set((Array.isArray(plugin?.capabilities) ? plugin.capabilities : []).map(capabilityLabel)),
    ],
    permissionItems: declared.map((p: any) => ({
      key: String(p.key),
      label: String(p.label || p.reason || '扩展权限'),
      hint: p.label ? p.reason : p.hint,
    })),
    grantedPermissions: granted,
    configSchema: mergeConfigSchema(plugin),
    installSteps: Array.isArray(plugin?.install_steps) && plugin.install_steps.length
      ? plugin.install_steps
      : deriveInstallSteps(type),
    installedAt: plugin?.installed_at ?? null,
    plugin,
  };
}

/** 配置表单基线值：已保存 config 优先，缺失用 schema 默认值（不擅自给 0）。 */
export function pluginConfigInitial(view: AdminPluginView): Record<string, any> {
  const config = view.plugin?.config ?? {};
  const out: Record<string, any> = {};
  for (const f of view.configSchema) {
    const raw = config[f.key];
    if (raw !== undefined && raw !== null) {
      out[f.key] = raw;
    } else if (f.type === 'boolean') {
      out[f.key] = typeof f.default === 'boolean' ? f.default : false;
    } else if (f.type === 'number') {
      out[f.key] = typeof f.default === 'number' ? f.default : '';
    } else if (Array.isArray(f.default)) {
      out[f.key] = [...f.default];
    } else {
      out[f.key] = f.default ?? '';
    }
  }
  return out;
}
