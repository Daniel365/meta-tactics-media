import { normalizePlatform, platformLabel } from '~/constants/catalog';

/**
 * 详情层共用逻辑：三处接入点（素材库 / 选题雷达 / 视频情报）都走这里。
 *
 * 分两层判断，别混在一起：
 *   ① 数据从哪来（route）—— 决定打哪个接口，必须在打开时就知道；
 *   ② 界面怎么渲染（mode）—— 依赖详情返回的正文与配图，拿到数据后才能定。
 * 上一版把这两件事合成一个 `video_ready` 判断，结果图文和公众号长文
 * 因为没有视频源，被一律打成「纯封面」支，正文压根没机会显示。
 */

export type PreviewMode = 'video' | 'image' | 'article' | 'text';
export type PreviewRoute = 'video-intel' | 'library' | 'none';

/** 少于这个字数不认为是长文：一句话的素材撑不起阅读器 */
export const TEXT_MIN = 80;

/**
 * 数据通路。`__preview_kind` 由接入点打标：
 *   source      —— 选题雷达的 sources 行，POST video-intel/preview 带 source 反查视频
 *   videoIntel  —— video_intel 行，GET video-intel/preview
 *   media       —— 素材库条目，GET library/:id/detail（正文 + 配图）
 * 没打标的按视频情报处理，保持老行为。
 */
export const resolvePreviewRoute = (item: any): PreviewRoute => {
  if (!item) return 'none';
  if (item.__preview_kind === 'media') return item.source_id || item.id ? 'library' : 'none';
  if (item.__preview_kind === 'source' || item.__preview_kind === 'videoIntel') return 'video-intel';
  return item.id ? 'video-intel' : 'none';
};

/**
 * 渲染形态。顺序即优先级，每条理由都写在旁边：
 *   1. 有可播视频 → 视频（素材库里 video_ready 的视频、雷达里的抖音作品）
 *   2. 有正文     → 长文（公众号 / 粘贴文稿 / 转写稿都归这里）
 *   3. 有配图     → 图集（小红书图文、图片素材）
 *   4. 其余       → 短图文兜底（封面 + 标题 + 打开原文）
 */
export const resolvePreviewMode = (item: any, detail: any): PreviewMode => {
  const fulltext = String(detail?.fulltext ?? item?.fulltext ?? '').trim();
  const images = Array.isArray(detail?.images) ? detail.images.filter(Boolean) : [];
  // 素材库条目：video_ready 是「有可播在线源」的明确标记
  if (item?.__preview_kind === 'media' && item?.video_ready) return 'video';
  // 视频情报 / 雷达来源：本身就是视频
  if (item?.__preview_kind === 'source' || item?.__preview_kind === 'videoIntel') return 'video';
  if (fulltext.length >= TEXT_MIN) return 'article';
  if (images.length > 0) return 'image';
  if (item?.type === 'image') return 'image';
  return 'text';
};

/** 详情请求：按 route 打不同接口，互不兜底（一条 404 不该被另一条悄悄顶上） */
export const fetchPreviewDetail = async (
  api: any,
  item: any,
  route: PreviewRoute,
  workspaceId?: string,
): Promise<any> => {
  if (route === 'library') {
    if (!item?.id || !workspaceId) return null;
    return api.get(`/workspaces/${encodeURIComponent(workspaceId)}/library/${encodeURIComponent(item.id)}/detail`);
  }
  if (route === 'video-intel') {
    if (!item?.id || !workspaceId) return null;
    const base = `/workspaces/${workspaceId}/video-intel/videos/${item.id}/preview`;
    return item.__preview_kind === 'source' ? api.post(base, { source: item }) : api.get(base);
  }
  return null;
};

/**
 * 作者名：normaliseItem 会把 author 包成 { nickname, … }，
 * 但详情接口返回的是 sources 里的原始字符串。
 * 子组件只想显示一个名字，这里统一取一次，免得每处各写一遍三元。
 */
export const authorNameOf = (detail: any): string => {
  const a = detail?.author;
  if (typeof a === 'string' && a.trim()) return a.trim();
  if (a && typeof a === 'object') return String(a.nickname ?? a.name ?? '').trim();
  return String(detail?.author_nickname ?? '').trim() || '未知作者';
};

/** 卡片字段归一：三张表字段名不同，进详情前统一一份 */
export const normaliseItem = (item: any) => ({
  ...item,
  stats: item?.stats ?? {
    likes: item?.likes,
    comments: item?.comments,
    plays: item?.plays,
    shares: item?.shares,
    collects: item?.collects,
  },
  author: typeof item?.author === 'object' && item?.author !== null
    ? item.author
    : {
        nickname: item?.author ?? item?.author_nickname ?? '未知作者',
        follower_count: item?.fans ?? item?.author_followers ?? 0,
        avatar_url: item?.author_avatar_url ?? '',
      },
  comments: item?.comments_source ? item.comments : [],
  comments_source: item?.comments_source ?? 'unavailable',
});

/**
 * 数字展示。null / undefined = 「—」，真实的 0 显示 0。
 * 和 media/shared.ts 的 fmtNum 同口径，这里不再单独引一份：
 * 详情层拿到的既有字符串也有数字，统一转一次。
 */
export const fmt = (n: any) => {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return v >= 10000 ? `${(v / 10000).toFixed(1)}万` : String(v);
};

export const sourceLabelOf = (v?: string) => platformLabel(normalizePlatform(v ?? 'other')) || '其他来源';

export const dateOf = (v?: string) => {
  const raw = String(v ?? '').trim();
  if (!raw) return '';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
};

/** 正文来源的中文说明：抓不到就说抓不到，不拿标题拼假正文 */
export const textSourceLabel = (src?: string, note?: string) => {
  if (note) return note;
  return ({ page: '已入库正文', transcript: '已入库正文', metadata: '仅标题与链接', none: '正文未获取' } as Record<string, string>)[src ?? 'none'] ?? '正文未获取';
};

/**
 * 目录：只认「短行 + 不是句末」的启发式标题。
 * 长文里没有明确标题行时返回空数组——宁可不显示目录，也不硬造一份。
 */
export const extractOutline = (text: string): Array<{ title: string; index: number }> => {
  const lines = String(text ?? '').split('\n');
  const out: Array<{ title: string; index: number }> = [];
  lines.forEach((line, index) => {
    const t = line.trim();
    if (t.length < 4 || t.length > 32) return;
    // 以句末标点收尾的是正文段落，不是标题
    if (/[。！？；，,.!?;]$/.test(t)) return;
    // 纯数字/符号行跳过
    if (!/[\u4e00-\u9fa5a-zA-Z]/.test(t)) return;
    out.push({ title: t, index });
  });
  // 标题太多（超过 12 条）说明启发式失效了，这时不提供目录
  return out.length >= 2 && out.length <= 12 ? out : [];
};
