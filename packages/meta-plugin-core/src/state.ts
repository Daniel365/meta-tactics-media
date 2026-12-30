import { FREE_PRICING, type PluginPriceType, type PluginPricing } from './contract';

/**
 * 统一状态机（§3.2）：全站只有四徽标，列表/详情/助手全部派生自同一计算，
 * 单一真相、处处派生，不存第二份状态。异常是未就绪的子态，徽标带原因。
 */
export type PluginState = 'not_installed' | 'not_enabled' | 'not_ready' | 'ready';

/** 下一步动作：状态不是标签，是路标——未就绪必须有且只有一个主按钮指向下一步。 */
export type PluginNextAction =
  | 'install'
  | 'enable'
  | 'configure'
  | 'authorize'
  | 'reconnect'
  | 'open'
  | 'none';

export interface PluginStateInput {
  /** 本人已有安装/接入记录（无行=未安装，存量回填后收紧语义） */
  installed: boolean;
  enabled: boolean;
  /** 配置齐+连通才为 true；探测类插件以最近一次探测为准，不假装实时 */
  ready?: boolean;
  /** 未就绪原因（一句人话），如「还差勾选读范围」 */
  not_ready_reason?: string;
  /** 未就绪时的下一步（缺省 configure） */
  next_action?: PluginNextAction;
  /** 就绪时的一句话状态，如「已连接，只读 AutoCut 一个文件夹」 */
  ready_message?: string;
}

export interface PluginStateResult {
  state: PluginState;
  /** 状态一句话（详情第一层/列表徽标旁文案） */
  status_message: string;
  next_action: PluginNextAction;
}

export function derivePluginState(input: PluginStateInput): PluginStateResult {
  if (!input.installed) {
    return { state: 'not_installed', status_message: '未安装', next_action: 'install' };
  }
  if (!input.enabled) {
    return { state: 'not_enabled', status_message: '未启用', next_action: 'enable' };
  }
  if (!input.ready) {
    const reason = (input.not_ready_reason ?? '').trim();
    return {
      state: 'not_ready',
      status_message: reason ? `未就绪 · ${reason}` : '未就绪',
      next_action: input.next_action ?? 'configure',
    };
  }
  return {
    state: 'ready',
    status_message: (input.ready_message ?? '').trim() || '就绪',
    next_action: 'open',
  };
}

/**
 * 价格类型标识派生（§13.6）：免费/积分/会员三选一为基础、双通道双标识。
 * - free → ['free']
 * - buyout/per_use → ['points']，挂会员（included/discount）再加 'member'
 * - 会员单通道（buyout + included + 无积分价）→ ['member']
 * 顺序固定 member 在前、points 在后（状态徽标之后、名称旁统一排布）。
 */
export function derivePriceTypes(pricing: PluginPricing | undefined): PluginPriceType[] {
  const p: PluginPricing = pricing ?? FREE_PRICING;
  if (p.mode === 'free') return ['free'];
  const access = p.member_access ?? 'none';
  const hasPointsPrice = p.mode === 'per_use'
    ? p.per_use_points != null
    : p.points_price != null;
  const types: PluginPriceType[] = [];
  if (access === 'included' || access === 'discount') types.push('member');
  if (hasPointsPrice) types.push('points');
  // 声明不完整时不假装免费：按 mode 兜底露出积分标识，校验层另行拦截
  if (!types.length) types.push('points');
  return types;
}

/** pricing 归一化：缺字段补默认值并明示（不静默猜价格，缺省即免费档）。 */
export function normalizePricing(pricing: PluginPricing | undefined): PluginPricing {
  if (!pricing) return { ...FREE_PRICING };
  return {
    mode: pricing.mode,
    points_price: pricing.points_price ?? null,
    per_use_points: pricing.per_use_points ?? null,
    member_tier: pricing.member_tier ?? 'none',
    member_access: pricing.member_access ?? 'none',
    member_points_price: pricing.member_points_price ?? null,
    trial_days: pricing.trial_days ?? 0,
  };
}
