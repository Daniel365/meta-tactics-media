import { normalizePlatform } from '~/constants/catalog';

/**
 * 平台无图底图配置：封面没取到（无 cover / 代理与直链都失败）时，
 * CoverImage 用这里的底图代替中性占位。各平台可单独配，
 * 没配的平台继续走中性占位（细平台色条 + 首字 / 「封面未取到」）。
 *
 * 新增平台底图只在这里加一行，页面与卡片不用改。
 * fallback_url 用自有存储的相对路径（/api/images/...），
 * 不要写死 localhost 全 URL，换域名/端口不失效。
 */
export interface PlatformCoverFallback {
  fallback_url: string;
}

export const PLATFORM_COVER_FALLBACKS: Partial<Record<string, PlatformCoverFallback>> = {
  // 小红书无图底图（600×315 红底 logo，自有存储）
  xiaohongshu: {
    fallback_url: '/api/images/c48b23733ef36f5eadfb6b026f70b92b48a00c61062c2169cf72f1f2ded79bbd.png',
  },
};

/** 按平台取底图配置：别名（xhs/redbook 等）先归一，未配返回 null */
export const coverFallbackOf = (platform?: string | null): PlatformCoverFallback | null =>
  PLATFORM_COVER_FALLBACKS[normalizePlatform(String(platform ?? ''))] ?? null;
