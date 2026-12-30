/**
 * plugin-core 规范层 · 统一模型派生（纯函数，无宿主依赖）。
 *
 * P1 抽包边界：本目录（components/plugin-core/）整体抽为 meta-plugin-core Vue 包；
 * 包只依赖 ~/types/plugin 的契约类型与宿主传入的 view/回调，不 import 任何宿主
 * composable / API / 路由。宿主适配（数据拉取、探测、保存）在
 * composables/usePluginHost.ts，抽包时留在各项目。
 *
 * 派生原则：后端 decorate 字段（state/status_message/next_action/price_types/
 * pricing/manifest type/permissions/config_schema）优先；缺失时从旧字段派生兜底，
 * 派生不出就明示未知，不假报就绪/免费。
 */
import type {
  PluginItem,
  PluginMarketItem,
  PluginPermissionDecl,
  PluginPriceType,
  PluginPricing,
  PluginSetting,
  PluginState,
} from '~/types/plugin';
import { PLUGIN_TYPE_LABEL } from '~/types/plugin';

/** 运行时信号：宿主探测结果，规范层只消费结论。 */
export interface PluginRuntimeSignal {
  /** 本地桥/服务端 probe 是否在线；undefined=未探测 */
  probeOnline?: boolean;
  probeDetail?: string;
  probeAt?: string;
  /** 浏览器扩展状态：connected/untrusted/not-installed/checking/error/unknown */
  extensionStatus?: string;
  extensionDetail?: string;
}

export interface PluginView {
  id: string;
  name: string;
  description: string;
  providerLabel: string;
  author?: string;
  provider?: string;
  version: string;
  icon?: string;
  category: string;
  categoryLabel: string;
  type: string;
  typeLabel: string;
  runtime: string;
  builtin: boolean;
  plugin: PluginItem | null;
  market: PluginMarketItem | null;
  state: PluginState;
  statusMessage: string;
  nextActionLabel: string;
  priceTypes: PluginPriceType[];
  pricing?: PluginPricing;
  grantSourceLabel: string;
  capabilities: string[];
  capabilityLabels: string[];
  permissions: PluginPermissionDecl[];
  grantedPermissions: Record<string, boolean>;
  configSchema: PluginSetting[];
  installSteps: string[];
  knowledgeProvider: string;
  /** 知识连接器索引条数（有才带） */
  indexEntryCount?: number;
  /** P1：来源与审核（shared=用户分享未审核，必须明示） */
  sourceKind: string;
  reviewed: boolean;
  isAuthor: boolean;
  shareUrl?: string;
  memberGate?: any;
}

export const CATEGORY_LABEL: Record<string, string> = {
  knowledge: '知识连接',
  publish: '发布',
  model: '模型',
  collect: '采集',
  tool: '工具',
  other: '其他',
};

/** 能力内部词 → 人话（规范 §5.1：不对用户展示 knowledge.read 这类内部词）。 */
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
  'knowledge.search': '检索你的知识库',
  'material.create': '把结果存进素材库',
  'ai.text': '生成文本（消耗积分需确认）',
  'ai.image': '生成图片（消耗积分需确认）',
  'notify.send': '给你发站内通知',
  'skill.run': '在创作环节运行技能',
  'http.request': '访问你声明的接口地址',
};
export const capabilityLabel = (cap: string): string =>
  CAPABILITY_LABEL[cap] ?? '扩展功能';

export const deriveType = (raw: {
  type?: string;
  category?: string;
  capabilities?: string[];
  knowledge_provider?: string;
}): string => {
  if (raw.type) return raw.type;
  const caps = raw.capabilities ?? [];
  if (raw.category === 'knowledge' || raw.knowledge_provider) return 'connector';
  if (caps.some((c) => c.startsWith('publish.browser-extension'))) return 'extension_guide';
  if (caps.some((c) => c === 'local.agent' || c === 'offline' || /^local\./i.test(c) || /bridge/i.test(c)))
    return 'local_bridge';
  if (caps.some((c) => c.startsWith('skill.'))) return 'skill';
  if (raw.category === 'publish') return 'extension_guide';
  if (raw.category === 'model') return 'local_bridge';
  return 'tool';
};

export const deriveRuntime = (type: string, raw?: string): string => {
  if (raw) return raw;
  if (type === 'extension_guide') return 'browser_extension';
  if (type === 'local_bridge') return 'local';
  return 'host';
};

export const derivePriceTypes = (
  priceTypes?: PluginPriceType[],
  pricing?: PluginPricing,
): PluginPriceType[] => {
  if (priceTypes?.length) return [...new Set(priceTypes)];
  if (!pricing) return ['free']; // 现有内置插件无 pricing 声明 = 免费（基础能力免费定版）
  const out: PluginPriceType[] = [];
  const member =
    (pricing.member_tier && pricing.member_tier !== 'none') ||
    (pricing.member_access && pricing.member_access !== 'none');
  if (member) out.push('member');
  if (
    pricing.mode === 'buyout' ||
    pricing.mode === 'per_use' ||
    (pricing.points_price ?? 0) > 0 ||
    (pricing.per_use_points ?? 0) > 0
  )
    out.push('points');
  if (!out.length) out.push('free');
  return out;
};

export const grantSourceLabel = (view: {
  grant_source?: string;
  priceTypes: PluginPriceType[];
  state: PluginState;
}): string => {
  switch (view.grant_source) {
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
  if (view.priceTypes.includes('free')) return '免费安装，长期有效';
  if (view.priceTypes.includes('member') && view.priceTypes.includes('points'))
    return '会员免费装，或积分买断';
  if (view.priceTypes.includes('member')) return '会员专享';
  if (view.priceTypes.includes('points')) return '积分购买后长期可用';
  return '';
};

const NEXT_ACTION_LABEL: Record<string, string> = {
  install: '安装',
  enable: '启用',
  configure: '去配置',
  authorize: '授权本站点',
  reconnect: '重新检测',
  open: '打开',
  none: '',
};
const nextActionText = (na: PluginItem['next_action']): string => {
  if (!na) return '';
  if (typeof na === 'string') return NEXT_ACTION_LABEL[na] ?? na;
  return na.label ?? (na.action ? (NEXT_ACTION_LABEL[na.action] ?? '') : '');
};

/** 安装步骤数据驱动：manifest install_steps 优先，否则按 type/runtime 生成。 */
export const deriveInstallSteps = (view: {
  type: string;
  runtime: string;
  install_steps?: string[];
}): string[] => {
  if (view.install_steps?.length) return view.install_steps;
  switch (view.type) {
    case 'connector':
      return [
        '点「安装」进详情，先看清读什么、存哪、谁能看、怎么删，确认后才启用（默认关闭）。',
        '在详情里完成授权与配置：填你自己的凭证，或勾选可读范围。',
        '状态变为「就绪」后即可使用；停用保留配置，卸载时可选删除配置与数据。',
      ];
    case 'extension_guide':
      return [
        '点「安装入口」，在 Chrome / Edge 商店或离线包自行安装扩展到你的浏览器。',
        '刷新本页点「重新检测」；首次使用在扩展弹窗里授权本站点。',
        '状态变为「就绪」后即可使用对应功能。',
      ];
    case 'local_bridge':
      return [
        '在详情的引擎清单里选引擎，点「去下载」或「复制命令」，自行安装到本机并完成引擎自己的登录。',
        '装好后点「重新检测」，真实探测本机引擎与桥接端口。',
        '状态变为「就绪」后即可选用本地引擎。',
      ];
    case 'skill':
      return ['点「安装」启用技能。', '在创作环节里选用它。'];
    default:
      return [
        '按该插件的说明自行安装到本机或浏览器（系统不代装）。',
        '装好后回来点「重新检测」确认连接状态。',
        '状态变为「就绪」后对应功能才可用。',
      ];
  }
};

/**
 * 合并 market 目录条目 + 已接入 plugin + 运行时信号 → 统一 view。
 * state 派生顺序：decorate.state > 知识连接器真实状态 > runtime 信号 > enabled。
 */
export function toPluginView(
  plugin: PluginItem | null,
  market: PluginMarketItem | null,
  signal: PluginRuntimeSignal = {},
): PluginView {
  const id = plugin?.id ?? market?.id ?? '';
  const category = plugin?.category ?? market?.category ?? '';
  const capabilities = plugin?.capabilities ?? market?.capabilities ?? [];
  const knowledgeProvider = plugin?.knowledge_provider ?? market?.knowledge_provider ?? '';
  const type = deriveType({
    type: plugin?.type ?? market?.type,
    category,
    capabilities,
    knowledge_provider: knowledgeProvider,
  });
  const runtime = deriveRuntime(type, plugin?.runtime ?? market?.runtime);
  const pricing = plugin?.pricing ?? market?.pricing;
  const priceTypes = derivePriceTypes(plugin?.price_types ?? market?.price_types, pricing);

  let state: PluginState;
  let statusMessage = plugin?.status_message ?? '';
  let nextActionLabel = nextActionText(plugin?.next_action);

  if (plugin?.state && runtime === 'browser_extension' && plugin.enabled && signal.extensionStatus) {
    // 服务端无法确认扩展连接（client_report），以浏览器真实检测为准，不假阳性也不假阴性
    if (signal.extensionStatus === 'connected') {
      state = 'ready';
      statusMessage = signal.extensionDetail || '扩展已连接，可以使用。';
      nextActionLabel = '';
    } else if (signal.extensionStatus === 'untrusted') {
      state = 'not_ready';
      statusMessage = '扩展已安装，还没有授权本站点。';
      nextActionLabel = '授权本站点';
    } else if (signal.extensionStatus === 'not-installed') {
      state = 'not_installed';
      statusMessage = '还没有检测到扩展，请先在浏览器安装。';
      nextActionLabel = '安装入口';
    } else {
      state = plugin.state;
    }
  } else if (plugin?.state) {
    state = plugin.state;
  } else if (!plugin) {
    state = 'not_installed';
    statusMessage = statusMessage || '还没安装，装好后回来检测。';
    nextActionLabel = nextActionLabel || '安装';
  } else if (plugin.knowledge) {
    const ks = plugin.knowledge;
    if (!ks.installed) {
      state = 'not_installed';
      statusMessage = statusMessage || ks.status_message || '默认关闭，安装后按授权连接。';
      nextActionLabel = nextActionLabel || '安装并配置';
    } else if (!plugin.enabled) {
      state = 'not_enabled';
      statusMessage = statusMessage || '已停用，配置与索引保留，重新启用不用重配。';
      nextActionLabel = nextActionLabel || '启用';
    } else if (ks.status === 'ready') {
      state = 'ready';
      statusMessage =
        statusMessage || ks.status_message || `已连接，索引 ${ks.index_entry_count} 条。`;
    } else {
      state = 'not_ready';
      statusMessage = statusMessage || ks.status_message || '还差配置，填完保存即可。';
      nextActionLabel = nextActionLabel || '去配置';
    }
  } else if (!plugin.enabled) {
    state = 'not_enabled';
    statusMessage = statusMessage || '已停用，配置保留，重新启用不用重配。';
    nextActionLabel = nextActionLabel || '启用';
  } else if (runtime === 'browser_extension') {
    const ext = signal.extensionStatus ?? 'unknown';
    if (ext === 'connected') {
      state = 'ready';
      statusMessage = statusMessage || signal.extensionDetail || '扩展已连接，可以使用。';
    } else if (ext === 'untrusted') {
      state = 'not_ready';
      statusMessage = statusMessage || '扩展已安装，还没有授权本站点。';
      nextActionLabel = nextActionLabel || '授权本站点';
    } else if (ext === 'not-installed') {
      state = 'not_installed';
      statusMessage = statusMessage || '还没有检测到扩展，请先在浏览器安装。';
      nextActionLabel = nextActionLabel || '安装入口';
    } else if (ext === 'error') {
      state = 'not_ready';
      statusMessage = statusMessage || signal.extensionDetail || '扩展未就绪，请刷新重试。';
      nextActionLabel = nextActionLabel || '重新检测';
    } else {
      state = 'not_ready';
      statusMessage = statusMessage || '正在检测浏览器扩展…';
      nextActionLabel = nextActionLabel || '重新检测';
    }
  } else if (runtime === 'local') {
    if (signal.probeOnline === undefined) {
      state = 'not_ready';
      statusMessage = statusMessage || '尚未检测，点「重新检测」真实探测本机。';
      nextActionLabel = nextActionLabel || '重新检测';
    } else if (signal.probeOnline) {
      state = 'ready';
      statusMessage = statusMessage || signal.probeDetail || '已连接本机，可以使用。';
    } else {
      state = 'not_ready';
      statusMessage =
        statusMessage || signal.probeDetail || '连不上本机：确认引擎已安装并启动后重新检测。';
      nextActionLabel = nextActionLabel || '重新检测';
    }
  } else {
    state = 'ready';
    statusMessage = statusMessage || '已启用，可以使用。';
  }

  const view: PluginView = {
    id,
    name: plugin?.name ?? market?.name ?? id,
    description: plugin?.description ?? market?.description ?? '',
    providerLabel: plugin?.provider ?? market?.provider ?? plugin?.author ?? market?.author ?? '未知提供方',
    author: plugin?.author ?? market?.author,
    provider: plugin?.provider ?? market?.provider,
    version: plugin?.version ?? market?.version ?? '0.0.0',
    icon: plugin?.icon ?? market?.icon,
    category,
    categoryLabel: CATEGORY_LABEL[category] ?? (category || '其他'),
    type,
    typeLabel: PLUGIN_TYPE_LABEL[type] ?? '插件',
    runtime,
    builtin: !!(plugin?.builtin ?? market?.builtin),
    plugin,
    market,
    state,
    statusMessage,
    nextActionLabel,
    priceTypes,
    pricing,
    grantSourceLabel: '',
    capabilities,
    capabilityLabels: [...new Set(capabilities.map(capabilityLabel))],
    permissions:
      plugin?.permissions_declared ??
      market?.permissions_declared ??
      (Array.isArray(plugin?.permissions) ? plugin.permissions : undefined) ??
      market?.permissions ??
      [],
    grantedPermissions:
      plugin?.granted_permissions ??
      (plugin?.permissions && !Array.isArray(plugin.permissions)
        ? (plugin.permissions as Record<string, boolean>)
        : {}),
    configSchema:
      plugin?.config_schema ?? market?.config_schema ?? plugin?.settings ?? [],
    installSteps: [],
    knowledgeProvider,
    indexEntryCount: plugin?.knowledge?.index_entry_count,
    sourceKind: String((plugin as any)?.source_kind ?? (market as any)?.source_kind ?? (plugin?.builtin ?? market?.builtin ? 'builtin' : 'declarative')),
    reviewed: (plugin as any)?.review_status
      ? (plugin as any).review_status !== 'unreviewed'
      : (plugin as any)?.reviewed ?? (market as any)?.reviewed ?? !!(plugin?.builtin ?? market?.builtin),
    isAuthor: !!((plugin as any)?.is_custom ?? (plugin as any)?.is_author ?? (market as any)?.is_author),
    memberGate: (plugin as any)?.member_gate,
    shareUrl: (plugin as any)?.share_url ?? (market as any)?.share_url,
  };
  view.grantSourceLabel = grantSourceLabel({
    grant_source: plugin?.grant_source,
    priceTypes,
    state,
  });
  view.installSteps = deriveInstallSteps({
    type,
    runtime,
    install_steps: plugin?.install_steps ?? market?.install_steps,
  });
  return view;
}

/** 会员未达标判定：需要引导一屏（开通/买断/试用）时返回 true。 */
export const needsMemberGate = (
  view: Pick<PluginView, 'priceTypes' | 'pricing' | 'state'>,
  ctx?: { member_tier?: string; member_active?: boolean } | null,
): boolean => {
  if (!view.priceTypes.includes('member') && !view.priceTypes.includes('points')) return false;
  if (view.state === 'ready') return false;
  const need = view.pricing?.member_tier;
  if (view.priceTypes.includes('member') && need && need !== 'none') {
    if (!ctx?.member_active) return true;
    if (need === 'pro' && ctx.member_tier !== 'pro') return true;
    return false;
  }
  return view.priceTypes.includes('points');
};
