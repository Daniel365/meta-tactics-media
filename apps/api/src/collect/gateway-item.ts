import type { VideoItem, VideoSource } from '../video-intel/video-intel.adapter';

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
  // 时长：顶层 duration_s 优先（视频号/抖音都给），其次 media 里 video 项，
  // 再其次任意 media 项。只取 media[0] 会在封面图排第一（小红书热作/视频号无直链）时丢时长。
  const pos = (v: any) => (typeof v === 'number' && v > 0 ? v : null);
  const duration = pos(c.duration_s)
    ?? pos(media.find((x) => x?.type === 'video')?.duration_s)
    ?? pos(media.find((x) => pos(x?.duration_s) != null)?.duration_s);
  const rawCover = media.map((x) => x?.cover_url || x?.url).find((u) => typeof u === 'string' && u) ?? '';
  // 小红书封面常给 heif，浏览器解不了会误报失效；同图换 webp
  const cover = /xhscdn/i.test(rawCover) ? rawCover.replace('format/heif', 'format/webp') : rawCover;

  return {
    aweme_id: String(c.id ?? ''),
    source,
    account_id: null,
    account_name: null,
    keyword: null,
    category: null,
    url: c.url ?? null,
    cover_url: cover,
    // 搜索/热榜接口不返回播放直链。留空串表示「不可播放」，
    // 而不是拼一个猜测的 URL 让前端去撞 403。
    video_url: '',
    title: String(c.title ?? ''),
    author: {
      nickname: String(author.nickname ?? ''),
      unique_id: String(author.id ?? ''),
      sec_uid: String(author.id ?? ''),
      follower_count: typeof author.follower_count === 'number' ? author.follower_count : 0,
      avatar_url: author.avatar_url ?? '',
    },
    stats: {
      plays: typeof stats.play === 'number' ? stats.play : 0,
      likes: typeof stats.like === 'number' ? stats.like : 0,
      comments: typeof stats.comment === 'number' ? stats.comment : 0,
      shares: typeof stats.share === 'number' ? stats.share : 0,
      collects: typeof stats.collect === 'number' ? stats.collect : 0,
      // 公众号阅读量在条目顶层 read_count（不在 stats 里）；丢了它公众号就只能拿点赞卡门槛，永远过不了
      reads: typeof c.read_count === 'number' ? c.read_count
        : typeof stats.read === 'number' ? stats.read
        : typeof stats.reads === 'number' ? stats.reads : 0,
    },
    // gateway 已经把它转成秒；metadream 的 duration 也是秒。没取到是 null，不补 0
    duration,
    hashtags: Array.isArray(c.topics) ? c.topics.map((t: any) => String(t.name ?? '')).filter(Boolean) : [],
    status: 'new',
    // 发布时间原样透传（可为 null）：丢掉它，采集的「近 N 天」过滤就无从判断，
    // 入库还会拿抓取时间冒充发布时间，旧作看起来像新作。
    published_at: c.published_at ? String(c.published_at) : null,
    fetched_at: String(c.fetched_at ?? new Date().toISOString()),
    unavailable_reason: unavailableReasonOf(c.title, (c.platform_fields ?? {}) as Record<string, any>, c),
    ...extra,
  };
}

/** 批量转换，丢掉解析不出 id 的（没有 id 无法入库去重） */
export function toVideoItems(list: any[], source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem[] {
  return list
    .filter((c) => c && c.id)
    .map((c) => toVideoItem(c, source, extra));
}
