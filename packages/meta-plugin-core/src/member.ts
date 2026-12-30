import { FREE_PRICING, type PluginPricing } from './contract';
import { derivePriceTypes, normalizePricing } from './state';

/**
 * 会员门槛与价格标识引导（§13，P1 先行后端）。
 *
 * 标识由 pricing 派生（不许作者自填文案）；会员等级校验服务端为准。
 * 付费开关（plugin_market_paid_enabled）默认关：关时只做标识与引导，
 * 不真扣积分、不生成付费授权；会员达标可装、未达标明示三条路。
 */

/** 会员等级序：none < member < pro；未知等级按 none 处理（不静默放行）。 */
export const MEMBER_TIER_RANK: Record<string, number> = { none: 0, member: 1, pro: 2 };

export function memberTierRank(tier: string | null | undefined): number {
  return MEMBER_TIER_RANK[String(tier ?? 'none')] ?? 0;
}

export function memberTierLabel(tier: string | null | undefined): string {
  if (tier === 'pro') return 'Pro 会员';
  if (tier === 'member') return '会员';
  return '普通用户';
}

export type PluginGrantSource = 'free' | 'member' | 'buyout' | 'per_use' | 'trial' | 'none';

export interface MemberGateResult {
  /** 当前用户此刻能否安装/使用（免费或会员达标或已有买断授权） */
  allowed: boolean;
  grant_source: PluginGrantSource;
  required_tier: string;
  current_tier: string;
  /** 价格类型标识（免费/积分/会员），与列表/详情/市场三处同一派生 */
  price_types: ReturnType<typeof derivePriceTypes>;
  pricing: PluginPricing;
  /** 付费开关状态：false=积分通道未开通，只引导不开单 */
  paid_enabled: boolean;
  guidance: {
    /** none=可直接装；open_member=开通会员；upgrade_member=升级；buy_points=积分买断 */
    action: 'none' | 'open_member' | 'upgrade_member' | 'buy_points';
    message: string;
    /** 三条路并列（§13.5）：开通/升级会员、积分买断、试用；不可用项明示原因不藏 */
    options: Array<{
      kind: 'member' | 'points' | 'trial';
      label: string;
      available: boolean;
      detail: string;
    }>;
  };
}

/**
 * 会员等级校验（安装与使用双校验共用同一份）：
 * - free 直接放行；
 * - 会员 included 且等级达标放行（grant_source=member）；
 * - 已有买断授权放行且优先（会员到期不受影响）；
 * - 未达标不放行，给引导：开通/升级会员、积分买断（开关关时明示未开通）、试用。
 */
export function evaluateMemberGate(input: {
  pricing?: PluginPricing;
  current_tier?: string | null;
  has_buyout_grant?: boolean;
  /** 有效试用授权（服务端记录，未过期） */
  has_trial_grant?: boolean;
  paid_enabled?: boolean;
}): MemberGateResult {
  const pricing = normalizePricing(input.pricing ?? FREE_PRICING);
  const currentTier = String(input.current_tier ?? 'none');
  const requiredTier = String(pricing.member_tier ?? 'none');
  const access = pricing.member_access ?? 'none';
  const paidEnabled = input.paid_enabled === true;
  const priceTypes = derivePriceTypes(pricing);
  const memberOk = access === 'included' && memberTierRank(currentTier) >= memberTierRank(requiredTier) && requiredTier !== 'none';
  const trialDays = pricing.trial_days ?? 0;

  const options: MemberGateResult['guidance']['options'] = [];
  if (access === 'included' || access === 'discount') {
    options.push({
      kind: 'member',
      label: memberOk
        ? `${memberTierLabel(requiredTier)}免费安装`
        : currentTier === 'none'
          ? `开通${memberTierLabel(requiredTier)}免费装`
          : `升级到${memberTierLabel(requiredTier)}免费装`,
      available: true,
      detail: memberOk
        ? '你已是达标会员，可直接安装使用'
        : `开通${memberTierLabel(requiredTier)}后可免费装这个及同档插件`,
    });
  }
  if (pricing.mode === 'buyout' && pricing.points_price != null) {
    options.push({
      kind: 'points',
      label: `积分买断 ${pricing.points_price} 积分`,
      available: paidEnabled,
      detail: paidEnabled ? '一次付积分，授权版本范围内长期可用' : '积分付费通道尚未开通，暂不能买断',
    });
  }
  if (pricing.mode === 'per_use' && pricing.per_use_points != null) {
    options.push({
      kind: 'points',
      label: `按次使用 ${pricing.per_use_points} 积分/次`,
      available: paidEnabled,
      detail: paidEnabled ? '每次调用明示单价，失败不扣费' : '积分付费通道尚未开通，暂不能按次使用',
    });
  }
  if (trialDays > 0) {
    options.push({
      kind: 'trial',
      label: `先试用 ${trialDays} 天`,
      available: true,
      detail: '同一账号同一插件只试一次，到期停用保留配置',
    });
  }

  if (pricing.mode === 'free') {
    return {
      allowed: true, grant_source: 'free', required_tier: requiredTier, current_tier: currentTier,
      price_types: priceTypes, pricing, paid_enabled: paidEnabled,
      guidance: { action: 'none', message: '免费插件，可直接安装', options },
    };
  }
  if (input.has_buyout_grant) {
    return {
      allowed: true, grant_source: 'buyout', required_tier: requiredTier, current_tier: currentTier,
      price_types: priceTypes, pricing, paid_enabled: paidEnabled,
      guidance: { action: 'none', message: '已买断 · 长期有效', options },
    };
  }
  if (input.has_trial_grant) {
    return {
      allowed: true, grant_source: 'trial', required_tier: requiredTier, current_tier: currentTier,
      price_types: priceTypes, pricing, paid_enabled: paidEnabled,
      guidance: { action: 'none', message: '试用中 · 到期停用保留配置', options },
    };
  }
  if (memberOk) {
    return {
      allowed: true, grant_source: 'member', required_tier: requiredTier, current_tier: currentTier,
      price_types: priceTypes, pricing, paid_enabled: paidEnabled,
      guidance: { action: 'none', message: '会员权益 · 会员期内可装可用', options },
    };
  }
  if (pricing.mode === 'per_use' && paidEnabled) {
    // 按次：安装不收费，调用时后端按单价扣分（失败不扣）；开关关时下方明示未开通
    return {
      allowed: true, grant_source: 'per_use', required_tier: requiredTier, current_tier: currentTier,
      price_types: priceTypes, pricing, paid_enabled: paidEnabled,
      guidance: { action: 'none', message: `按次使用 ${pricing.per_use_points} 积分/次，失败不扣费`, options },
    };
  }
  const action = access === 'included' || access === 'discount'
    ? currentTier === 'none' ? 'open_member' : 'upgrade_member'
    : 'buy_points';
  return {
    allowed: false, grant_source: 'none', required_tier: requiredTier, current_tier: currentTier,
    price_types: priceTypes, pricing, paid_enabled: paidEnabled,
    guidance: {
      action,
      message: action === 'buy_points'
        ? paidEnabled
          ? '该插件需积分购买后使用'
          : '该插件为积分插件，积分付费通道尚未开通'
        : `该插件需${memberTierLabel(requiredTier)}，你当前是${memberTierLabel(currentTier)}`,
      options,
    },
  };
}
