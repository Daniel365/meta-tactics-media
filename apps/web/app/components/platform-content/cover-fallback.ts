import { normalizePlatform } from '~/constants/catalog';

/**
 * 平台无图底图配置：封面没取到（无 cover / 代理与直链都失败）时，
 * CoverImage 用这里的底图代替中性占位。各平台可单独配，
 * 没配的平台继续走中性占位（细平台色条 + 首字 / 「封面未取到」）。
 *
 * 新增平台底图只在这里加一行，页面与卡片不用改。
 * 底图文件放前端静态目录 apps/web/public/cover-fallbacks/ 并提交进 git，
 * 跟代码一起部署；不要放运行时图片目录（/api/images/...），换机器会丢。
 * fallback_url 用相对路径，不要写死 localhost 全 URL，换域名/端口不失效。
 */
export interface PlatformCoverFallback {
  fallback_url: string;
}

export const PLATFORM_COVER_FALLBACKS: Partial<Record<string, PlatformCoverFallback>> = {
  // 小红书无图底图（600×800 竖向红底，与公众号同构图：标识在上、平台名在下；
  // ?v= 防浏览器缓存旧底图，换图时递增）
  xiaohongshu: {
    fallback_url: '/cover-fallbacks/xiaohongshu.png?v=2',
  },
  // 微信公众号无图底图（600×800 竖向绿底气泡，前端静态目录，横卡封面列整列撑满）
  wechat: {
    fallback_url: '/cover-fallbacks/wechat.png',
  },
};

/** 按平台取底图配置：别名（xhs/redbook 等）先归一，未配返回 null */
export const coverFallbackOf = (platform?: string | null): PlatformCoverFallback | null =>
  PLATFORM_COVER_FALLBACKS[normalizePlatform(String(platform ?? ''))] ?? null;
