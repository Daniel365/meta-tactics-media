import type { VideoItem, VideoSource } from '../video-intel/video-intel.adapter';
import {
  completenessOf, deriveForm, numOrNull, strOrNull, toAsset, toAssets, webpIfXhs,
} from '../content/platform-content';

/**
 * gateway 的 ContentItem → metadream 的 VideoItem。
 *
 * 两个模型的字段名几乎不重叠，必须逐字段映射：
 *
 *   gateway                          metadream
 *   ───────────────────────────────  ─────────────────────
 *   id                               aweme_id
 *   title                            title
 *   author.nickname                  author.nickname
 *   author.follower_count            author.follower_count
 *   stats.like / comment / share     stats.likes / comments / shares
 *   stats.play                       stats.plays
 *   media[0].cover_url               cover_url
 *   media[0].url                     video_url
 *   topics[].name                    hashtags
 *   duration_s（顶层优先）           duration
 *
 * 语义差异要注意的：
 *   - duration：gateway 是**秒**（已从毫秒转过），metadream 也存秒。直接搬。
 *   - video_url：gateway 的搜索接口不返回可播放直链（只有封面），
 *     所以这个字段会是空串。metadream 的 UI 靠它判断能否预览，
 *     空串 = 不可预览，比填一个会过期的假链更诚实。
 *   - plays / follower_count：搜索接口不返回时这里折成 0（VideoItem 类型是 number），
 *     入库层（upsertRealSources）把 0 按「未取得」存 NULL，卡片显示「—」不显示 0。
 */

/**
 * 失效 / 下架 / 违规识别（与网关 Hub 同口径，梦媒侧再加一道防线：
 * 旧缓存、直连通道、网关未标记的条目都在这里兜住）。
 * 只认明确信号：availability_status、platform_fields 明确标记、
 * 整句占位标题（「该作品已失效」）；正常标题带「违规」二字不误杀。
 */
const PLACEHOLDER_TITLE = /^(该|此)?(作品|视频|笔记|内容|文章|帖子)?(已|被)?(失效|下架|删除|被删除|违规下架|违规|封禁|不存在|无法查看|不可见)[。！!？?]?$/;
const UNAVAILABLE_WORDS = new Set(['deleted', 'delete', 'offline', 'removed', 'unavailable', 'invalid', 'violation', 'violated', 'banned', 'blocked', 'hidden', 'private', '失效', '下架', '已删除', '违规', '封禁']);

export function unavailableReasonOf(title: unknown, pf: Record<string, any> = {}, explicit?: any): string | null {
  if (explicit?.availability_status === 'unavailable') return String(explicit.unavailable_reason || '作品已失效/下架');
  if (pf.radar_review_excluded === true || pf.review_excluded === true) return '上游审核排除（违规/下架）';
  for (const k of ['is_deleted', 'deleted', 'is_delete', 'unavailable', 'is_unavailable', 'offline', 'is_offline', 'removed', 'is_removed', 'violation', 'is_violation']) {
    if (pf[k] === true) return '作品已失效/下架/违规';
  }
  for (const k of ['valid', 'is_valid', 'available', 'is_available', 'visible', 'is_visible']) {
    if (pf[k] === false) return '作品已失效/下架/违规';
  }
  const st = pf.status;
  if (st && typeof st === 'object' && (st.is_delete === true || st.deleted === true)) return '作品已删除';
  for (const v of [pf.status, pf.state, pf.availability_status, pf.work_status, pf.note_status]) {
    if (typeof v === 'string' && UNAVAILABLE_WORDS.has(v.trim().toLowerCase())) return '作品已失效/下架/违规';
  }
  const t = String(title ?? '').trim();
  if (t.length <= 20 && PLACEHOLDER_TITLE.test(t)) return `作品已失效/下架（${t}）`;
  return null;
}

export function toVideoItem(c: any, source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem {
  const media: any[] = Array.isArray(c.media) ? c.media : [];
  const stats = c.stats ?? {};
  const author = c.author ?? {};
  const platform = String(c.platform ?? extra.category ?? '').trim();
  // 时长：顶层 duration_s 优先，其次 media 里 video 项，再其次任意 media 项。
  const pos = (v: any) => (typeof v === 'number' && v > 0 ? v : null);
  const duration = pos(c.duration_s)
    ?? pos(media.find((x) => x?.type === 'video')?.duration_s)
    ?? pos(media.find((x) => pos(x?.duration_s) != null)?.duration_s);

  // 统一模型新字段优先，旧字段回退（网关并行补字段期间两边都要能读）：
  // cover/images/video 独立成字段，不再靠 media[0] 猜；media[] 只作旧通道回退。
  const mediaImages = media.filter((x) => x?.type === 'image' || (!x?.type && (x?.url || x?.cover_url)));
  const images = toAssets(
    Array.isArray(c.images) && c.images.length ? c.images : mediaImages,
  );
  const coverAsset = toAsset(c.cover)
    ?? toAsset(media.map((x) => x?.cover_url).find((u) => typeof u === 'string' && u))
    ?? images[0]
    ?? null;
  const cover = coverAsset ? webpIfXhs(coverAsset.url) : '';
  const videoAsset = toAsset(c.video)
    ?? toAsset(media.find((x) => x?.type === 'video' && x?.url)?.url)
    ?? (strOrNull(c.video_url) ? toAsset(c.video_url) : null);
  const body = strOrNull(c.body) ?? strOrNull(c.content) ?? strOrNull(c.text);
  const digest = strOrNull(c.digest) ?? strOrNull(c.summary) ?? strOrNull(c.description);
  // 上游类型信号：platform_fields 原样保留 workType/type（RedFox/gxai/直连都在这里）
  const pf: Record<string, any> = (c.platform_fields && typeof c.platform_fields === 'object') ? c.platform_fields : {};
  const rawType = String(pf.type ?? pf.workType ?? pf.work_type ?? pf.note_type ?? c.type ?? '').trim().toLowerCase();
  const upstreamType = rawType === '1' ? 'video' : (rawType || null);
  const form = deriveForm({
    form: c.form, kind: c.kind, platform, type: upstreamType,
    has_video: Boolean(videoAsset), video_url: videoAsset?.url ?? null,
    image_count: images.length, duration_s: duration,
  });
  // 形态未探明：只认 gxai 来源/上游已标 form_probe，且无直链无时长无明确类型；
  // RedFox/直连给了明确类型的不标，避免无谓补采打上游。
  const formProbe = platform === 'xiaohongshu' && form === 'card_note'
    && !videoAsset && !duration
    && upstreamType !== 'normal' && upstreamType !== 'image' && upstreamType !== 'video'
    && (pf.gxai_source != null
      || (Array.isArray(c.completeness?.missing) && c.completeness.missing.includes('form_probe')));
  const authorAvatar = strOrNull(author.avatar_url) ?? strOrNull(author.avatar);
  const completeness = c.completeness?.level
    ? {
        level: formProbe && c.completeness.level === 'full' ? 'summary' : String(c.completeness.level),
        missing: [
          ...(Array.isArray(c.completeness.missing) ? c.completeness.missing.map(String) : []),
          ...(formProbe && !(c.completeness.missing ?? []).includes('form_probe') ? ['form_probe'] : []),
        ],
      }
    : completenessOf({
        form, body, digest, cover: coverAsset, images, video: videoAsset,
        author_avatar_url: authorAvatar, blocks: Array.isArray(c.blocks) ? c.blocks : null,
        form_probe: formProbe,
      });

  // 指标口径收口：文章形态旧 play 装的是阅读量（网关 v4 缓存/旧通道），
  // 搬到 reads、plays 清零（入库层存 NULL）；新通道 reads 已分开时不重复搬。
  const ARTICLE_PLATFORMS = new Set(['wechat', 'wechat_mp', 'gongzhonghao', 'zhihu', 'toutiao', 'baijiahao']);
  let plays = numOrNull(stats.plays ?? stats.play) ?? 0;
  let reads = numOrNull(stats.reads ?? stats.read ?? c.read_count) ?? 0;
  if (form === 'rich_article' || ARTICLE_PLATFORMS.has(platform)) {
    if (!reads && plays) reads = plays;
    plays = 0;
  }

  return {
    aweme_id: String(c.id ?? c.source_id ?? ''),
    source,
    account_id: null,
    account_name: null,
    keyword: null,
    category: platform || null,
    url: c.url ?? null,
    cover_url: cover,
    // 有真直链才给；没有留空串表示「不可播放」，不拼猜测 URL 让前端撞 403。
    video_url: videoAsset?.url ?? '',
    title: String(c.title ?? ''),
    author: {
      nickname: String(author.nickname ?? author.name ?? ''),
      unique_id: String(author.id ?? ''),
      sec_uid: String(author.id ?? ''),
      follower_count: typeof author.follower_count === 'number' ? author.follower_count : 0,
      avatar_url: authorAvatar ? webpIfXhs(authorAvatar) : '',
    },
    stats: {
      plays,
      likes: numOrNull(stats.likes ?? stats.like) ?? 0,
      comments: numOrNull(stats.comments ?? stats.comment) ?? 0,
      shares: numOrNull(stats.shares ?? stats.share) ?? 0,
      collects: numOrNull(stats.collects ?? stats.collect) ?? 0,
      reads,
      watch: numOrNull(stats.watch ?? stats.watching ?? c.watch_count),
    },
    duration,
    hashtags: Array.isArray(c.topics)
      ? c.topics.map((t: any) => String(typeof t === 'string' ? t : t?.name ?? '')).filter(Boolean)
      : [],
    status: 'new',
    published_at: c.published_at ? String(c.published_at) : null,
    fetched_at: String(c.fetched_at ?? new Date().toISOString()),
    unavailable_reason: unavailableReasonOf(c.title, (c.platform_fields ?? {}) as Record<string, any>, c),
    form,
    kind: strOrNull(c.kind),
    upstream_type: upstreamType,
    form_probe: formProbe,
    cover: coverAsset,
    images,
    video: videoAsset,
    digest,
    body,
    blocks: Array.isArray(c.blocks) ? c.blocks : null,
    author_verified: typeof author.verified === 'boolean' ? author.verified : null,
    completeness,
    ...extra,
  };
}

/** 批量转换，丢掉解析不出 id 的（没有 id 无法入库去重） */
export function toVideoItems(list: any[], source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem[] {
  return list
    .filter((c) => c && c.id)
    .map((c) => toVideoItem(c, source, extra));
}
