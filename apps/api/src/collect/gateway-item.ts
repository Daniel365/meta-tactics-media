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
 *   media[0].duration_s              duration
 *
 * 语义差异要注意的：
 *   - duration：gateway 是**秒**（已从毫秒转过），metadream 也存秒。直接搬。
 *   - video_url：gateway 的搜索接口不返回可播放直链（只有封面），
 *     所以这个字段会是空串。metadream 的 UI 靠它判断能否预览，
 *     空串 = 不可预览，比填一个会过期的假链更诚实。
 *   - plays：搜索接口不返回播放量，填 0 会污染统计（0 是真的零），
 *     所以下游要区分「0」和「未知」得看 source。
 */
export function toVideoItem(c: any, source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem {
  const m = Array.isArray(c.media) ? c.media[0] : null;
  const stats = c.stats ?? {};
  const author = c.author ?? {};

  return {
    aweme_id: String(c.id ?? ''),
    source,
    account_id: null,
    account_name: null,
    keyword: null,
    category: null,
    url: c.url ?? null,
    cover_url: m?.cover_url ?? m?.url ?? '',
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
    },
    // gateway 已经把它转成秒；metadream 的 duration 也是秒
    duration: typeof m?.duration_s === 'number' ? m.duration_s : null,
    hashtags: Array.isArray(c.topics) ? c.topics.map((t: any) => String(t.name ?? '')).filter(Boolean) : [],
    status: 'new',
    // 发布时间原样透传（可为 null）：丢掉它，采集的「近 N 天」过滤就无从判断，
    // 入库还会拿抓取时间冒充发布时间，旧作看起来像新作。
    published_at: c.published_at ? String(c.published_at) : null,
    fetched_at: String(c.fetched_at ?? new Date().toISOString()),
    ...extra,
  };
}

/** 批量转换，丢掉解析不出 id 的（没有 id 无法入库去重） */
export function toVideoItems(list: any[], source: VideoSource, extra: Partial<VideoItem> = {}): VideoItem[] {
  return list
    .filter((c) => c && c.id)
    .map((c) => toVideoItem(c, source, extra));
}
