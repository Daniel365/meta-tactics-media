import { normalizePlatform, platformLabel as catalogLabel } from '~/constants/catalog';

/** 卡片共用的时间格式：素材库原有的口径，雷达/情报列表也用它，避免三处各写一份 */
export const formatTime = (value?: string) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
};

/**
 * 作品卡片的数据形状：选题雷达（sources）、素材库（library）、视频情报（video_intel）
 * 三张表字段名各不相同，进卡片前统一归一成这一份。
 * 卡片只认 MediaItem，新增字段时改这里一处，三处列表同时生效。
 */
export interface MediaItem {
  id: string | number;
  title: string;
  /** 卡片里露出的作者名 */
  author?: string;
  /** 归一后的平台 key（douyin / xiaohongshu / …） */
  platform?: string;
  /** 素材类型：video / image / article / post / other */
  kind?: string;
  /** 卡面上的类型文案：视频 / 图文 / 导入 … */
  kindLabel?: string;
  /** 本地代理封面；失败时退回 coverSourceUrl */
  cover?: string;
  coverSourceUrl?: string;
  url?: string;
  publishedAt?: string;
  createdAt?: string;
  hours?: string | number | null;
  /** 视频时长（秒）；null = 没取到，不补 0 */
  duration?: number | null;
  likes?: number | string | null;
  collects?: number | string | null;
  comments?: number | string | null;
  /** 有可播在线源 */
  videoReady?: boolean;
  /** 有直链 / 上游 id / aweme id，说明这条能反查到视频 */
  videoUrl?: string;
  upstreamId?: string;
  awemeId?: string;
  favorite?: boolean;
  /** 后端记录里该条是否已收藏（雷达 saved / 素材库 favorite） */
  saved?: boolean;
  lowFans?: boolean;
  /** 视频情报行 id：预览详情走 GET /video-intel/videos/:id/preview */
  intelId?: string;
  /** 素材库 sources 行 id：预览走 POST /preview 带 source */
  sourceId?: string;
  /** 素材库条目 id：收藏 / 删除走 /library/:id */
  libraryId?: number;
  /** 原始行，插槽里需要额外字段时直接用 */
  raw?: any;
}

/**
 * 数字展示。**null / undefined / 非数字 = 「—」，真实的 0 显示 0。**
 *
 * 以前 `if (!n) return '—'` 把 0 和「没有数据」混成一个符号：
 * 平台没回传的指标显示「—」看着像 0，真实的 0 赞又被当成缺数据。
 * 选题卡靠这个区别决定「数据分析 · 部分指标待补」要不要提示，不能混。
 */
export const fmtNum = (v: any) => {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n >= 10000 ? `${(n / 10000).toFixed(1)}万` : String(n);
};

export const platformText = (key?: string) => {
  if (!key) return '';
  const norm = normalizePlatform(key);
  return catalogLabel(norm) || '';
};

/** sources 行（选题雷达）→ MediaItem */
export const fromSource = (item: any): MediaItem => ({
  id: item.id,
  title: item.title ?? '',
  author: item.author ?? '',
  platform: item.platform ?? 'other',
  kind: item.kind,
  kindLabel: item.kind === 'image' || item.platform === 'wechat' ? '图文' : item.kind === 'hot' ? '热点线索' : item.platform === 'xiaohongshu' ? '笔记' : '视频',
  cover: item.cover ?? item.cover_url ?? '',
  coverSourceUrl: item.cover_source_url ?? '',
  url: item.url,
  publishedAt: item.published_at,
  createdAt: item.created_at,
  hours: item.hours,
  duration: item.duration ?? null,
  likes: item.likes,
  collects: item.collects,
  comments: item.comments,
  videoReady: item.video_ready === true,
  videoUrl: item.video_url,
  upstreamId: item.upstream_id,
  awemeId: item.aweme_id,
  saved: item.saved,
  lowFans: item.low_fans,
  sourceId: item.source_id,
  raw: item,
});

/** video_intel 行（视频情报）→ MediaItem */
export const fromIntel = (v: any): MediaItem => ({
  id: v.id,
  title: v.title ?? '',
  author: v.author?.nickname || v.author_nickname || '',
  platform: 'douyin',
  kind: 'video',
  cover: v.cover_url ?? '',
  coverSourceUrl: v.video_url ? '' : '',
  url: v.url,
  createdAt: v.fetched_at ?? v.created_at,
  likes: v.likes ?? v.stats?.likes,
  comments: v.comments ?? v.stats?.comments,
  collects: v.collects ?? v.stats?.collects,
  videoReady: true,
  videoUrl: v.video_url,
  awemeId: v.aweme_id,
  intelId: v.id,
  raw: v,
});

/** library 行（素材库）→ MediaItem */
export const fromLibrary = (i: any): MediaItem => ({
  id: i.id,
  title: i.title ?? '',
  author: i.author ?? '',
  platform: i.source ?? 'other',
  kind: i.type,
  kindLabel: ({ video: '视频', image: '图片', article: '图文', post: '动态', import: '导入', analysis: '分析', render: '成片' } as Record<string, string>)[i.type ?? ''] ?? '其他',
  cover: i.cover ?? '',
  coverSourceUrl: i.cover_source_url ?? '',
  url: i.url,
  createdAt: i.createdAt,
  videoReady: Boolean(i.video_ready),
  favorite: Boolean(i.favorite),
  sourceId: i.source_id,
  libraryId: Number(i.id),
  raw: i,
});
