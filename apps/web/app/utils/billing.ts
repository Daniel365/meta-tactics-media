/** 账单/订单页共用的展示格式（金额、状态、来源） */

export const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

export const statusLabel = (s: string) =>
  ({
    pending: '待支付', paid: '已支付', closed: '已关闭', failed: '支付失败',
    cancelled: '已取消', canceled: '已取消', expired: '已过期',
    refunded: '已退款', refunding: '退款中', partial_refunded: '部分退款',
  } as Record<string, string>)[s] ?? s ?? '—';

export const sourceLabel = (s: string) => {
  const key = String(s ?? '');
  const map: Record<string, string> = {
    membership: '会员开通', member: '会员开通', credits: '积分充值', credit: '积分充值',
    topup: '积分充值', recharge: '积分充值', order: '套餐购买', purchase: '套餐购买',
    manual: '管理员开通', admin: '管理员开通', admin_grant: '后台赠送', redeem: '兑换',
    activity: '活动', credits_topup: '积分充值', referral: '邀请奖励', invite: '邀请奖励',
  };
  if (map[key]) return map[key];
  if (key.includes('member')) return '会员开通';
  if (key.includes('credit') || key.includes('topup') || key.includes('recharge')) return '积分充值';
  return key || '套餐购买';
};
