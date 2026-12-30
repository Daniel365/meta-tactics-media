import { normalizePlatform } from '~/constants/catalog';

/**
 * 平台无图底图配置：封面没取到（无 cover / 代理与直链都失败）时，
 * CoverImage 用这里的底图代替中性占位，不再显示「封面未取到」。
 *
 * 覆盖 catalog 全部真实平台（42 个，saved 是虚拟筛选不配）：
 * 600×800 竖版、平台色底、白字标居中，有明确标识的平台带自绘图标，
 * 只留一排字标不重复小字；标识都在中央安全区，横卡整列撑满轻裁两侧不切字，
 * 竖卡完整居中。图标均为简洁自绘（项目里没有平台图标资产），
 * 小红书/公众号为既有底图。未知平台归一 other 也有底图兜底。
 *
 * 底图文件放前端静态目录 apps/web/public/cover-fallbacks/ 并提交进 git，
 * 跟代码一起部署；不要放运行时图片目录（/api/images/...），换机器会丢。
 * fallback_url 用相对路径，不要写死 localhost 全 URL，换域名/端口不失效。
 * ?v= 防浏览器缓存旧底图，换图时递增。
 */
export interface PlatformCoverFallback {
  fallback_url: string;
}

const fb = (key: string): PlatformCoverFallback => ({
  fallback_url: `/cover-fallbacks/${key}.png?v=1`,
});

export const PLATFORM_COVER_FALLBACKS: Partial<Record<string, PlatformCoverFallback>> = {
  douyin: fb('douyin'),
  // 小红书既有底图（红底只留第一排大字标，版本沿用 ?v=4）
  xiaohongshu: { fallback_url: '/cover-fallbacks/xiaohongshu.png?v=4' },
  wechat_channels: fb('wechat_channels'),
  // 微信公众号既有底图（绿底双气泡 + 微信公众号）
  wechat: { fallback_url: '/cover-fallbacks/wechat.png?v=1' },
  bilibili: fb('bilibili'),
  kuaishou: fb('kuaishou'),
  weibo: fb('weibo'),
  zhihu: fb('zhihu'),
  x: fb('x'),
  youtube: fb('youtube'),
  toutiao: fb('toutiao'),
  xigua: fb('xigua'),
  tencent_video: fb('tencent_video'),
  baijiahao: fb('baijiahao'),
  qiehao: fb('qiehao'),
  sohu: fb('sohu'),
  wangyi: fb('wangyi'),
  douban: fb('douban'),
  tieba: fb('tieba'),
  juejin: fb('juejin'),
  csdn: fb('csdn'),
  jianshu: fb('jianshu'),
  xiaoyuzhou: fb('xiaoyuzhou'),
  moments: fb('moments'),
  qqzone: fb('qqzone'),
  weishi: fb('weishi'),
  meipai: fb('meipai'),
  baidu: fb('baidu'),
  wechat_search: fb('wechat_search'),
  tiktok: fb('tiktok'),
  instagram: fb('instagram'),
  facebook: fb('facebook'),
  linkedin: fb('linkedin'),
  threads: fb('threads'),
  pinterest: fb('pinterest'),
  telegram: fb('telegram'),
  medium: fb('medium'),
  substack: fb('substack'),
  reddit: fb('reddit'),
  quora: fb('quora'),
  tumblr: fb('tumblr'),
  other: fb('other'),
};

/** catalog 别名之外的旧键/网关侧键，先直达对应底图再走归一 */
const RAW_ALIASES: Record<string, string> = {
  wechat_mp: 'wechat',
  gongzhonghao: 'wechat',
  shipinhao: 'wechat_channels',
  twitter: 'x',
};

/** 按平台取底图配置：别名先归一，未知平台落 other 底图，不再走中性占位 */
export const coverFallbackOf = (platform?: string | null): PlatformCoverFallback | null => {
  const raw = String(platform ?? '').trim().toLowerCase();
  const key = RAW_ALIASES[raw] ?? normalizePlatform(raw);
  return PLATFORM_COVER_FALLBACKS[key] ?? PLATFORM_COVER_FALLBACKS.other ?? null;
};
