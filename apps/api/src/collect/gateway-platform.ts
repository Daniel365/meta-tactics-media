import type { Platform } from './channel.contract';

/**
 * 平台标识在两边不是同一套，必须显式映射。
 *
 * metadream 有 15 个平台，gateway 有 10 个，且**同名不同义**的有三组。
 * 不做映射直接透传会导致「传 xiaohongshu 能用、传 twitter 静默拿到空结果」，
 * 那种错误在线上极难排查。
 *
 * 这张表是双向契约：改任何一边的平台集合都要回来同步这里。
 */
export const TO_GATEWAY: Partial<Record<Platform, string>> = {
  douyin: 'douyin',
  xiaohongshu: 'xiaohongshu',
  bilibili: 'bilibili',
  kuaishou: 'kuaishou',
  weibo: 'weibo',
  zhihu: 'zhihu',

  // 别名：同一个东西两边叫法不同
  wechat_mp: 'gongzhonghao',        // 微信公众号（旧键）
  wechat: 'gongzhonghao',           // 微信公众号（catalog 现行键，templates 里写的就是它）
  wechat_channels: 'shipinhao',     // 视频号
  twitter: 'x',                     // X（旧键）
  x: 'x',                           // X（catalog 现行键）

  // youtube 之前这里写着「gateway 暂不支持」——那句话已经过时了。
  // gateway 侧 youtube 接了 search / url / comments，但能不能跑起来还取决于
  // video-intel 那边 supports 有没有放开平台（见 video-intel.service.ts）。
  // 映射先加上，能力面跟着一起放。
  youtube: 'youtube',

  // 以下四个 gateway 确实不支持：toutiao / baijiahao / tiktok / instagram / facebook
  // 故意留空而不是映射到 'unknown'——调用方需要知道「不支持」而不是「未知」。
};

/** gateway 明确支持、但 metadream 这侧还没有对应平台的（未来扩平台时用） */
export const FROM_GATEWAY: Record<string, Platform> = {
  douyin: 'douyin',
  xiaohongshu: 'xiaohongshu',
  bilibili: 'bilibili',
  kuaishou: 'kuaishou',
  weibo: 'weibo',
  zhihu: 'zhihu',
  gongzhonghao: 'wechat_mp',
  shipinhao: 'wechat_channels',
  x: 'twitter',
  youtube: 'youtube',
};

/**
 * metadream 平台 → gateway 平台。
 *
 * 不支持时**抛错**而不是返回 undefined：
 * 静默降级会让调用方以为「这个平台没数据」，而实际是我们不支持它。
 */
export function toGatewayPlatform(p: Platform): string {
  const mapped = TO_GATEWAY[p];
  if (!mapped) {
    throw new Error(`gateway 暂不支持平台：${p}（已支持：${Object.keys(TO_GATEWAY).join(', ')}）`);
  }
  return mapped;
}

export function supportedByGateway(p: Platform): boolean {
  return TO_GATEWAY[p] !== undefined;
}
