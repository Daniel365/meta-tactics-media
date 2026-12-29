import { normalizePlatform, platformLabel } from '../../constants/catalog';

/**
 * 平台内容组件（《平台内容组件封装大规划》§4）：同种行为一套组件。
 * 组件只吃统一模型 PlatformContent，不认上游字段；旧行/旧接口形状在这里归一一次，
 * 页面禁止再靠平台猜类型、禁止自创指标格式化。
 */

export type ContentForm = 'card_note' | 'rich_article' | 'short_video' | 'hotspot';

export interface MediaAsset {
  url: string;
  /** 转存前的原外链（url 为 /api/images/ 自有地址时保留） */
  original_url?: string | null;
  proxy_url?: string | null;
  width: number | null;
  height: number | null;
  ratio: string | null;
  expires_at: string | null;
  source: string;
}

export type ContentBlock =
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'image'; asset: MediaAsset; caption: string | null }
  | { type: 'divider' };

export interface PlatformContent {
  id: string;
  platform: string;
  form: ContentForm;
  kind: string;
  source_id: string;
  url: string;
  title: string;
  body: string | null;
  digest: string | null;
  blocks: ContentBlock[] | null;
  topics: string[];
  cover: MediaAsset | null;
  images: MediaAsset[];
  image_count: number;
  video: MediaAsset | null;
  duration_s: number | null;
  author: {
    id: string | null;
    nickname: string | null;
    avatar_url: string | null;
    follower_count: number | null;
    verified: boolean | null;
  };
  stats: {
    likes: number | null; collects: number | null; comments: number | null;
    shares: number | null; plays: number | null; reads: number | null; watch: number | null;
  };
  published_at: string | null;
  fetched_at: string | null;
  completeness: { level: 'full' | 'summary' | 'stub'; missing: string[] };
  enrichable: boolean;
  body_source?: string | null;
  manual_paste_at?: string | null;
  detail_status?: string | null;
  detail_reason?: string | null;
  detail_next_retry_at?: string | null;
  raw?: any;
}

export const FORM_LABEL: Record<ContentForm, string> = {
  card_note: '图文笔记',
  rich_article: '长文',
  short_video: '视频',
  hotspot: '热点线索',
};

/** 全站同一指标格式化：null/缺失显「—」，真 0 显 0 */
export const fmtStat = (v: any): string => {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n);
};

export const fmtDuration = (v: any): string => {
  const d = Number(v);
  if (!Number.isFinite(d) || d <= 0) return '';
  const s = Math.round(d);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const num = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const pos = (v: any): number | null => { const n = num(v); return n != null && n > 0 ? n : null; };
const str = (v: any): string | null => { const s = String(v ?? '').trim(); return s || null; };

export const toAsset = (raw: any): MediaAsset | null => {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const url = raw.trim();
    return url ? { url, proxy_url: null, width: null, height: null, ratio: null, expires_at: null, source: 'platform' } : null;
  }
  const url = String(raw.url ?? '').trim();
  if (!url && !raw.proxy_url) return null;
  return {
    url,
    original_url: str(raw.original_url),
    proxy_url: str(raw.proxy_url) ?? (url.startsWith('/api/images/') ? url : null), 
    width: pos(raw.width),
    height: pos(raw.height),
    ratio: str(raw.ratio),
    expires_at: str(raw.expires_at),
    source: String(raw.source ?? 'platform'),
  };
};

const ARTICLE_PLATFORMS = new Set(['wechat', 'wechat_mp', 'gongzhonghao', 'zhihu', 'juejin', 'baijiahao', 'toutiao']);
const VIDEO_PLATFORMS = new Set(['douyin', 'wechat_channels', 'shipinhao', 'bilibili', 'youtube', 'kuaishou', 'tiktok']);
const DURATION_VIDEO_PLATFORMS = new Set(['xiaohongshu', ...VIDEO_PLATFORMS]);

/**
 * 形态判定统一优先级（与后端 deriveForm 同口径）：
 * 直链事实 > 上游类型信号(video) > 明确图文类型(normal/image，可推翻时长)
 * > 时长>0（视频平台）> 明确图文信号(kind/form) > 平台默认。图片数量永不作证据。
 */
export function deriveForm(item: any): ContentForm {
  const c = item?.content && typeof item.content === 'object' ? item.content : {};
  const form = String(item?.form ?? c.form ?? '').trim();
  const kind = String(item?.kind ?? c.kind ?? '').trim().toLowerCase();
  const pf = item?.platform_fields ?? c.platform_fields ?? {};
  const rawType = String(item?.upstream_type ?? item?.type ?? c.upstream_type ?? c.type
    ?? pf.type ?? pf.workType ?? pf.work_type ?? pf.note_type ?? '').trim().toLowerCase();
  const type = rawType === '1' ? 'video' : rawType;
  const platform = normalizePlatform(String(item?.platform ?? c.platform ?? item?.source ?? 'other'));
  if (form === 'hotspot' || kind === 'hot' || kind === 'hotspot') return 'hotspot';
  const isArticle = form === 'rich_article' || kind === 'article' || kind === 'rich_article'
    || (ARTICLE_PLATFORMS.has(platform) && kind !== 'video' && type !== 'video');
  if (isArticle) return 'rich_article';
  const videoUrl = str(item?.video?.url ?? c.video?.url ?? item?.video_url ?? c.video_url);
  if (videoUrl && /^https?:\/\//i.test(videoUrl)) return 'short_video';
  if (type === 'video' || type === 'short_video' || form === 'short_video' || kind === 'video' || kind === 'short_video') return 'short_video';
  if (type === 'normal' || type === 'image' || type === 'card_note') return 'card_note';
  const duration = pos(item?.duration_s ?? c.duration_s ?? item?.duration ?? c.duration);
  if (duration && DURATION_VIDEO_PLATFORMS.has(platform)) return 'short_video';
  if (form === 'card_note' || kind === 'image' || kind === 'note' || kind === 'card_note' || kind === 'post' || type === 'note' || type === 'post') return 'card_note';
  if (VIDEO_PLATFORMS.has(platform)) return 'short_video';
  return 'card_note';
}

/** 任意旧形状（sources 列表行 / 素材库行 / 详情 / 今日推荐）→ 统一模型 */
export function normalizeContent(item: any): PlatformContent {
  const c = item?.content && typeof item.content === 'object' ? item.content : item ?? {};
  const platform = normalizePlatform(String(c.platform ?? item?.source ?? 'other'));
  const imagesRaw = Array.isArray(c.images) ? c.images : (Array.isArray(item?.images) ? item.images : []);
  const images = imagesRaw.map(toAsset).filter(Boolean) as MediaAsset[];
  const cover = toAsset(c.cover) ?? toAsset(item?.cover_asset)
    ?? (str(item?.cover) || str(item?.cover_url) || str(item?.cover_source_url)
      ? {
          url: String(item?.cover_source_url ?? item?.cover_url ?? ''),
          proxy_url: str(item?.cover) && String(item.cover).startsWith('/api/') ? String(item.cover) : null,
          width: null, height: null, ratio: null, expires_at: null, source: 'platform',
        }
      : null)
    ?? images[0] ?? null;
  const authorRaw = c.author && typeof c.author === 'object' ? c.author : (item?.author_info ?? {});
  const statsRaw = c.stats ?? item?.stats ?? item?.metrics ?? {};
  const form = deriveForm({ ...item, ...c });
  const completeness = c.completeness?.level
    ? { level: c.completeness.level, missing: Array.isArray(c.completeness.missing) ? c.completeness.missing : [] }
    : { level: 'summary' as const, missing: [] as string[] };
  return {
    id: String(c.id ?? item?.id ?? item?.source_id ?? ''),
    platform,
    form,
    kind: String(c.kind ?? item?.kind ?? ''),
    source_id: String(c.source_id ?? item?.aweme_id ?? ''),
    url: String(c.url ?? item?.url ?? ''),
    // 空字符串标题不能盖掉列表行/desc（抖音详情 title 常为空、文案在 desc）
    title: String(c.title || item?.title || c.desc || item?.desc || ''), 
    body: str(c.body) ?? str(item?.fulltext),
    digest: str(c.digest) ?? str(item?.digest) ?? str(item?.excerpt),
    blocks: Array.isArray(c.blocks) ? c.blocks : null,
    topics: Array.isArray(c.topics) ? c.topics.map(String) : [],
    cover,
    images,
    image_count: num(c.image_count ?? item?.image_count) ?? images.length,
    video: toAsset(c.video) ?? (str(item?.video_url) ? toAsset(item.video_url) : null),
    duration_s: pos(c.duration_s ?? item?.duration),
    author: {
      id: str(authorRaw.id),
      nickname: str(authorRaw.nickname) ?? (typeof item?.author === 'string' ? str(item.author) : null) ?? str(item?.author_nickname),
      avatar_url: str(authorRaw.avatar_url) ?? str(item?.author_avatar_url),
      follower_count: pos(authorRaw.follower_count ?? item?.fans ?? item?.author_followers),
      verified: typeof authorRaw.verified === 'boolean' ? authorRaw.verified : null,
    },
    stats: {
      likes: num(statsRaw.likes ?? item?.likes),
      collects: num(statsRaw.collects ?? item?.collects),
      comments: num(statsRaw.comments ?? item?.comments),
      shares: num(statsRaw.shares ?? item?.shares),
      plays: pos(statsRaw.plays ?? item?.plays),
      reads: num(statsRaw.reads ?? item?.reads),
      watch: num(statsRaw.watch ?? item?.watch),
    },
    published_at: str(c.published_at ?? item?.published_at),
    fetched_at: str(c.fetched_at ?? item?.created_at ?? item?.createdAt),
    completeness,
    enrichable: Boolean(c.enrichable ?? item?.enrichable),
    body_source: str(c.body_source ?? item?.body_source),
    manual_paste_at: str(c.manual_paste_at ?? item?.manual_paste_at),
    detail_status: str(c.detail_status ?? item?.detail_status),
    detail_reason: str(c.detail_reason ?? item?.detail_reason),
    detail_next_retry_at: str(c.detail_next_retry_at ?? item?.detail_next_retry_at),
    raw: item,
  };
}

export const platformTextOf = (platform: string) => platformLabel(normalizePlatform(platform)) || '其他来源';

export const MISSING_LABEL: Record<string, string> = {
  images: '图片数组', body: '正文', cover: '封面', video: '视频直链', author_avatar: '作者头像', form_probe: '形态确认（图文/视频）',
};
