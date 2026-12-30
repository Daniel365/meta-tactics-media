/**
 * 平台内容统一模型（《平台内容组件封装大规划》§2，梦媒侧契约）。
 *
 * 平台差异只允许出现在适配器（网关 / gateway-item 映射）里；入库、详情接口、
 * 前端形态组件只认这一份。字段全下划线，缺失一律 null，永不冒充真零；
 * 摘要 digest 与正文 body 分开，封面 / 图片数组 / 视频三者独立。
 */

export type ContentForm = 'card_note' | 'rich_article' | 'short_video' | 'hotspot';

export interface MediaAsset {
  url: string;
  /** 转存前的原外链（url 已是 /api/images/ 自有地址时保留来源反查）；未转存为 null/缺失 */
  original_url?: string | null;
  /** 本地代理地址（详情接口填充）；前端 CoverImage 先代理、失败退 url 直链 */
  proxy_url?: string | null;
  width: number | null;
  height: number | null;
  ratio: string | null;
  expires_at: string | null;
  source: 'platform' | 'parsed' | 'uploaded' | 'generated' | 'rendered' | 'manual_paste' | 'inherited';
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
  availability_status: 'available' | 'unavailable' | 'unknown';
  unavailable_reason?: string | null;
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
    likes: number | null;
    collects: number | null;
    comments: number | null;
    shares: number | null;
    plays: number | null;
    reads: number | null;
    watch: number | null;
  };
  published_at: string | null;
  fetched_at: string | null;
  completeness: { level: 'full' | 'summary' | 'stub'; missing: string[] };
  /** 自动补采是否可跑（降级/未到期/无效链接为 false；手动重新补采走 force） */
  enrichable: boolean;
  /** 正文来源：manual_paste = 用户手动粘贴回填，不冒充自动采集；缺失 null */
  body_source?: string | null;
  manual_paste_at?: string | null;
  detail_status?: DetailStatus | null;
  detail_reason?: string | null;
  detail_next_retry_at?: string | null;
}

/**
 * 详情补采降级状态（2026-12-28 存量实证）：
 * 抖音批量直连会触发无 _ROUTER_DATA 壳页、小红书裸链接（无 xsec_token）被安全页拦、
 * RedFox 详情只给单封面。失败必须落状态+下次重试时间，后台/自动补采据此停手，
 * 不再每打开列表就重复打上游（付费通道 6 分/次）。
 */
export type DetailStatus =
  | 'pending' | 'invalid_link' | 'risk_shell' | 'upstream_blocked' | 'not_found' | 'upstream_incomplete';

/** 链接本身能不能补：测试数据/example/null id/无作品 id 直接判无效，不打上游 */
export function classifyDetailLink(
  platform: string, url: string, awemeId?: string | null,
): { status: DetailStatus; reason: string } | null {
  const u = String(url ?? '').trim();
  const id = String(awemeId ?? '').trim();
  if (!/^https?:\/\//i.test(u)) return { status: 'invalid_link', reason: '没有可补采的原作链接' };
  if (/example\.com/i.test(u)) return { status: 'invalid_link', reason: '测试数据链接，无法补采详情' };
  if (platform === 'douyin') {
    if (/^\d{10,}$/.test(id) || /\/(?:video|note|slides)\/\d{10,}/.test(u) || /v\.douyin\.com/i.test(u)) return null;
    return { status: 'invalid_link', reason: '抖音链接里没有有效作品 id，无法补采详情' };
  }
  if (platform === 'xiaohongshu') {
    if (/[0-9a-f]{24}/i.test(u) || /^[0-9a-f]{24}$/i.test(id)) return null;
    return { status: 'invalid_link', reason: '小红书链接里没有有效笔记 id，无法补采详情' };
  }
  return null;
}

/** 降级状态是否到期可再自动补：无效/已失效永不自动重试 */
export function detailDue(status: string | null | undefined, nextRetryAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!status || status === 'pending') return true;
  if (status === 'invalid_link' || status === 'not_found') return false;
  const t = nextRetryAt ? new Date(nextRetryAt).getTime() : NaN;
  return !Number.isFinite(t) || t <= nowMs;
}

/** 上游失败分类：壳页/安全验证/已失效分开，决定重试间隔与前端文案。
 * 小红书安全验证单独分因：是链接无分享令牌，不是上游不给字段，下一步引导不同。 */
export function classifyDetailError(message: string, platform?: string): { status: DetailStatus; reason: string; retry_ms: number } {
  const m = String(message ?? '');
  if (/_ROUTER_DATA|壳页|risk_shell/i.test(m)) {
    return { status: 'risk_shell', reason: '抖音分享页返回风控壳页（无作品数据），已暂停自动补采，稍后再试', retry_ms: 6 * 3600e3 };
  }
  if (/sec_|安全验证|website-login|captcha|需登录|需要登录|upstream_blocked/i.test(m)) {
    return {
      status: 'upstream_blocked',
      reason: platform === 'xiaohongshu'
        ? '链接无分享令牌，原站要求登录/安全验证，详情暂取不到，已暂停自动补采；可打开原作复制带分享令牌的链接重新导入，或手动重新补采'
        : '原站要求登录/安全验证，详情暂取不到，已暂停自动补采；可打开原作查看，或稍后手动重新补采',
      retry_ms: 7 * 86400e3,
    };
  }
  if (/不存在|已删除|已失效|下架|not_found|item_list[^0-9]*空|没有返回作品数据/i.test(m)) {
    return { status: 'not_found', reason: '原作可能已删除/失效，详情取不到，不再自动补采', retry_ms: 0 };
  }
  // 兜底不把原始错误拼进展示文案（可能带上游名/接口细节），原文只进日志
  return { status: 'upstream_incomplete', reason: '详情补采未取全，可稍后手动重新补采', retry_ms: 86400e3 };
}

/**
 * 存量 detail_reason 展示前净化：旧行可能存了带上游名/原始错误的文案，
 * 命中就换成中性说法，不把内部接口细节展示给用户。
 */
export function sanitizeDetailReason(reason?: string | null): string | null {
  const r = String(reason ?? '').trim();
  if (!r) return null;
  if (/genesis|gateway|上游|xsec_token/i.test(r) || r.startsWith('详情补采未取全：')) {
    return '详情暂取不到，可打开原作查看，或稍后手动重新补采';
  }
  return r;
}

/**
 * enrich 第二落点（RedFox download）资格（小红书视频笔记 P1）：
 * 仅手动 force、已判/疑似视频（形态/类型/时长任一）、且本次还没拿到新直链时才调；
 * 自动补采永不付费。refresh_video = 直链已失效时用户点重新补采（已有旧直链也刷新）。
 * 形态未探明（form_probe，无任何视频信号）不调——先走 url 详情探明，避免图文白烧。
 */
export function videoDownloadEligible(input: {
  platform?: any; form?: any; kind?: any; duration_s?: number | null;
  video_url?: any; force?: boolean; refresh_video?: boolean; has_fresh_video_url?: boolean;
}): boolean {
  if (!input.force || input.has_fresh_video_url) return false;
  if (String(input.platform ?? '').trim().toLowerCase() !== 'xiaohongshu') return false;
  const form = String(input.form ?? '').trim();
  const kind = String(input.kind ?? '').trim().toLowerCase();
  const suspected = form === 'short_video' || kind === 'video' || kind === 'short_video'
    || (Number(input.duration_s) > 0);
  if (!suspected) return false;
  return !String(input.video_url ?? '').trim() || Boolean(input.refresh_video);
}

export const numOrNull = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** 粉丝 / 播放的 0 是「采集链没取到」不是真零（存量行大量写 0），按未取得处理 */
export const posOrNull = (v: any): number | null => {
  const n = numOrNull(v);
  return n != null && n > 0 ? n : null;
};
export const strOrNull = (v: any): string | null => {
  const s = String(v ?? '').trim();
  return s ? s : null;
};

/** 小红书 heif 浏览器解不了，同图换 webp（封面/图片数组/头像统一处理） */
export const webpIfXhs = (url: string): string =>
  /xhscdn/i.test(url) ? url.replace('format/heif', 'format/webp') : url;

export function toAsset(raw: any, source: MediaAsset['source'] = 'platform'): MediaAsset | null {
  if (!raw) return null;
  const url = typeof raw === 'string' ? raw.trim() : String(raw.url ?? raw.cover_url ?? raw.src ?? '').trim();
  // 外链与已转存的自有地址（/api/images/<sha256>.<ext>）都收，其余形状丢弃
  if (!/^https?:\/\//i.test(url) && !/^\/api\/images\/[a-f0-9]{64}\.(jpg|png|webp|gif|avif)$/.test(url)) return null;
  const width = posOrNull(raw?.width);
  const height = posOrNull(raw?.height);
  const ratio = strOrNull(raw?.ratio) ?? (width && height ? `${width}:${height}` : null);
  return {
    url: webpIfXhs(url),
    original_url: strOrNull(raw?.original_url),
    width,
    height,
    ratio,
    expires_at: strOrNull(raw?.expires_at),
    source: (raw?.source as MediaAsset['source']) || source,
  };
}

export function toAssets(list: any, source: MediaAsset['source'] = 'platform'): MediaAsset[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: MediaAsset[] = [];
  for (const raw of list) {
    const a = toAsset(raw, source);
    if (!a || seen.has(a.url)) continue;
    seen.add(a.url);
    out.push(a);
    if (out.length >= 50) break; // 单篇图片上限 50（与转存口径一致）
  }
  return out;
}

const ARTICLE_PLATFORMS = new Set(['wechat', 'wechat_mp', 'gongzhonghao', 'zhihu', 'juejin', 'baijiahao', 'toutiao']);
const VIDEO_PLATFORMS = new Set(['douyin', 'wechat_channels', 'shipinhao', 'bilibili', 'youtube', 'kuaishou', 'tiktok']);
/** 时长可作视频弱信号的平台（小红书图文/视频混排，时长>0 即视频笔记） */
const DURATION_VIDEO_PLATFORMS = new Set(['xiaohongshu', ...VIDEO_PLATFORMS]);

/**
 * 形态判定统一优先级（小红书视频笔记 P0，三端同口径）：
 * 直链事实 > 上游类型信号(video) > 明确图文类型(normal/image，可推翻时长)
 * > 时长>0（视频平台）> 明确图文信号(kind/form) > 平台默认。
 * 图片数量永不作形态证据。例外只护长文（内嵌视频不翻）与热点线索。
 */
export function deriveForm(input: {
  form?: any; kind?: any; platform?: any;
  has_video?: boolean; image_count?: number; duration_s?: number | null;
  type?: any; video_url?: any;
}): ContentForm {
  const form = String(input.form ?? '').trim();
  const kind = String(input.kind ?? '').trim().toLowerCase();
  const type = String(input.type ?? '').trim().toLowerCase();
  const platform = String(input.platform ?? '').trim().toLowerCase();
  if (form === 'hotspot' || kind === 'hot' || kind === 'hotspot') return 'hotspot';
  const isArticle = form === 'rich_article' || kind === 'article' || kind === 'rich_article'
    || (ARTICLE_PLATFORMS.has(platform) && kind !== 'video' && type !== 'video');
  if (isArticle) return 'rich_article';
  const videoUrl = String(input.video_url ?? '').trim();
  if (input.has_video || /^https?:\/\//i.test(videoUrl)) return 'short_video';
  if (type === 'video' || type === 'short_video' || form === 'short_video' || kind === 'video' || kind === 'short_video') return 'short_video';
  if (type === 'normal' || type === 'image' || type === 'card_note') return 'card_note';
  if (input.duration_s && input.duration_s > 0 && DURATION_VIDEO_PLATFORMS.has(platform)) return 'short_video';
  if (form === 'card_note' || kind === 'image' || kind === 'note' || kind === 'card_note' || kind === 'post') return 'card_note';
  if (VIDEO_PLATFORMS.has(platform)) return 'short_video';
  return 'card_note';
}

/** form → sources.kind（kind 写形态：image/article/video/hot，不再只有 hot|work） */
export const kindOfForm = (form: ContentForm): string =>
  ({ card_note: 'image', rich_article: 'article', short_video: 'video', hotspot: 'hot' } as const)[form];

/** 完整度：缺什么明说，驱动「补采详情」与界面明示，不假装齐全 */
export function completenessOf(c: {
  form: ContentForm; body?: string | null; digest?: string | null;
  cover?: MediaAsset | null; images?: MediaAsset[]; video?: MediaAsset | null;
  author_avatar_url?: string | null; blocks?: ContentBlock[] | null;
  /** 形态未探明（gxai 无类型信号的小红书）：missing 含 form_probe，驱动免费补采探一次 */
  form_probe?: boolean;
}): { level: 'full' | 'summary' | 'stub'; missing: string[] } {
  const missing: string[] = [];
  const hasBody = Boolean(String(c.body ?? '').trim());
  if (c.form === 'card_note') {
    if (!c.images?.length) missing.push('images');
    if (!hasBody) missing.push('body');
  } else if (c.form === 'rich_article') {
    if (!hasBody && !c.blocks?.length) missing.push('body');
    if (!c.cover && !c.images?.length) missing.push('cover');
  } else if (c.form === 'short_video') {
    if (!c.cover) missing.push('cover');
    if (!c.video) missing.push('video');
  }
  if (c.form_probe && c.form === 'card_note') missing.push('form_probe');
  if (!c.author_avatar_url) missing.push('author_avatar');
  const core = missing.filter((m) => m !== 'author_avatar');
  const level = !core.length ? 'full' : (hasBody || c.digest || c.cover || c.images?.length ? 'summary' : 'stub');
  return { level, missing };
}

/** markdown / 纯文本 + 图片数组 → 块序列（公众号内文图按出现顺序进 image 块） */
export function blocksFromText(text: string, images: MediaAsset[] = []): ContentBlock[] | null {
  const raw = String(text ?? '').trim();
  if (!raw && !images.length) return null;
  const blocks: ContentBlock[] = [];
  const usedImages = new Set<string>();
  const lines = raw.split(/\r?\n/);
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    const t = para.join('\n').trim();
    para = [];
    if (t) blocks.push({ type: 'paragraph', text: t });
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: 'list', items: list });
    list = [];
  };
  for (const line of lines) {
    const t = line.trim();
    const img = t.match(/^!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)$/);
    if (img) {
      flushPara(); flushList();
      const asset = toAsset(img[2], 'parsed');
      if (asset) { blocks.push({ type: 'image', asset, caption: img[1] || null }); usedImages.add(asset.url); }
      continue;
    }
    const heading = t.match(/^(#{2,3})\s+(.+)$/);
    if (heading) {
      flushPara(); flushList();
      blocks.push({ type: 'heading', level: heading[1].length as 2 | 3, text: heading[2].trim() });
      continue;
    }
    if (/^>\s?/.test(t)) {
      flushPara(); flushList();
      blocks.push({ type: 'quote', text: t.replace(/^>\s?/, '') });
      continue;
    }
    if (/^([-*+]|\d+[.、)])\s+/.test(t)) {
      flushPara();
      list.push(t.replace(/^([-*+]|\d+[.、)])\s+/, ''));
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) {
      flushPara(); flushList();
      blocks.push({ type: 'divider' });
      continue;
    }
    if (!t) { flushPara(); flushList(); continue; }
    flushList();
    para.push(t.replace(/^#{1,6}\s+/, ''));
  }
  flushPara(); flushList();
  // 正文里没定位到的内文图按原顺序补在文末，不丢图、不假装位置
  for (const a of images) {
    if (!usedImages.has(a.url)) blocks.push({ type: 'image', asset: a, caption: null });
  }
  return blocks.length ? blocks : null;
}

export interface ManualPasteResult {
  body: string;
  blocks: ContentBlock[];
  images: MediaAsset[];
  paragraph_count: number;
  image_count: number;
}

const decodeEntities = (s: string): string => String(s ?? '')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (_m, n) => { const c = Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; });

/**
 * 手动粘贴正文净化（公众号验证拦路时的回填入口）：粘贴内容只作数据。
 * 富文本 HTML 只抽段落/标题/引用/列表/图片链接进统一 blocks，脚本、事件属性、
 * javascript: 链接一律丢弃，原始 HTML 永不落库、永不渲染。纯文本按段落切块，
 * markdown 图片行保留位置。图片只收 http(s) 直链。
 */
export function parseManualPaste(input: { text?: unknown; html?: unknown }): ManualPasteResult | null {
  const html = String(input?.html ?? '').trim();
  const text = String(input?.text ?? '').trim();
  let md = '';
  if (html && /<[a-z][\s\S]*>/i.test(html)) {
    md = html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|iframe|object|embed|form|noscript|svg|video|audio)[\s\S]*?<\/\1>/gi, '')
      .replace(/<img\b[^>]*>/gi, (tag) => {
        const src = tag.match(/\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i)?.[1] ?? '';
        const alt = decodeEntities(tag.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] ?? '').replace(/[\[\]]/g, '');
        const url = decodeEntities(src).trim();
        return /^https?:\/\//i.test(url) ? `\n\n![${alt}](${url})\n\n` : '\n\n';
      })
      .replace(/<h[12]\b[^>]*>/gi, '\n\n## ').replace(/<\/h[12]>/gi, '\n\n')
      .replace(/<h[3-6]\b[^>]*>/gi, '\n\n### ').replace(/<\/h[3-6]>/gi, '\n\n')
      .replace(/<blockquote\b[^>]*>/gi, '\n\n> ').replace(/<\/blockquote>/gi, '\n\n')
      .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|tr|ul|ol|table)>/gi, '\n\n')
      .replace(/<[^>]+>/g, '');
    md = decodeEntities(md);
  } else {
    md = text;
  }
  md = md.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!md) return null;
  const rawBlocks = blocksFromText(md, []) ?? [];
  const blocks: ContentBlock[] = rawBlocks.map((b) => b.type === 'image'
    ? { ...b, asset: { ...b.asset, source: 'manual_paste' as const } }
    : b);
  const images = blocks.filter((b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image')
    .map((b) => b.asset);
  const body = blocks.map((b) => {
    switch (b.type) {
      case 'heading': case 'paragraph': case 'quote': return b.text;
      case 'list': return b.items.join('\n');
      default: return '';
    }
  }).filter(Boolean).join('\n\n').trim();
  if (!body && !images.length) return null;
  return {
    body,
    blocks,
    images,
    paragraph_count: blocks.filter((b) => b.type !== 'image' && b.type !== 'divider').length,
    image_count: images.length,
  };
}

export const parseJson = <T,>(v: any, fallback: T): T => {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fallback; }
};
