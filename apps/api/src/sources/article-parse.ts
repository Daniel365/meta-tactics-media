/**
 * 文章解析消费侧纯函数（梦媒 P0）。
 *
 * 网关契约见设计文档《元弈网关-文章与图文解析技术设计》§4：
 * POST /v1/parse/articles，入参 items 数组，逐篇 results（client_ref 对齐），
 * 成功带 ParsedContent，失败带 error.code/message，部分成功不整批失败。
 *
 * 本文件只做梦媒侧的校验、映射与人话化，不写任何平台抓取/抽取逻辑——
 * 抓取归网关，梦媒只消费统一结果（职责划分 §1）。
 */

export const ARTICLE_PARSE_MAX = 20;
/** 网关 sync 上限 5 篇（§6）；梦媒按 5 一批顺序调用，保证逐篇状态同步可见，不走 async 排队 */
export const ARTICLE_PARSE_CHUNK = 5;

export interface ArticleUrlRow {
  /** 原始行（用户粘贴的整行，可能带分享文案） */
  input: string;
  /** 校验通过的链接；为空表示这一行被拒，reason 说明原因 */
  url: string;
  reason?: string;
}

const PRIVATE_HOST =
  /^(localhost|.*\.local|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$/i;

/** 从一行分享文案里抽第一个 http(s) 链接，并去掉尾随中文标点 */
export const extractUrlFromLine = (line: string): string => {
  const m = String(line ?? '').match(/https?:\/\/[^\s"'<>，。；、）】》」』…\u4e00-\u9fff]+/i);
  if (!m) return '';
  return m[0].replace(/[，。；、）】》」』…]+$/u, '').replace(/[)\]}>]+$/, '');
};

/**
 * 校验用户粘贴的文章链接（后端不信任前端：篇数、协议、内网地址都在这里判）。
 * 入参可以是 urls 数组，也可以是整段 text（每行一链）；逐行返回，坏行不拖垮整批。
 */
export function validateArticleUrls(body: any): ArticleUrlRow[] {
  const lines: string[] = Array.isArray(body?.urls)
    ? body.urls.map((u: any) => String(u ?? ''))
    : String(body?.text ?? '').split(/\r?\n/);
  const rows: ArticleUrlRow[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const input = raw.trim();
    if (!input) continue;
    if (rows.length >= ARTICLE_PARSE_MAX) {
      rows.push({ input, url: '', reason: `一次最多解析 ${ARTICLE_PARSE_MAX} 篇，这篇请下一批再贴` });
      continue;
    }
    const url = extractUrlFromLine(input);
    if (!url) {
      rows.push({ input, url: '', reason: '这一行没有 http(s) 链接，每行贴一条文章链接' });
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      rows.push({ input, url: '', reason: '链接格式不对，请检查是否贴全' });
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      rows.push({ input, url: '', reason: '只支持 http(s) 文章链接' });
      continue;
    }
    if (parsed.username || parsed.password) {
      rows.push({ input, url: '', reason: '链接里带账号信息，已拒绝；请贴公开文章链接' });
      continue;
    }
    if (PRIVATE_HOST.test(parsed.hostname)) {
      rows.push({ input, url: '', reason: '这是内网/本机地址，不能解析；请贴公开文章链接' });
      continue;
    }
    if (seen.has(url)) {
      rows.push({ input, url: '', reason: '与上面重复，已跳过' });
      continue;
    }
    seen.add(url);
    rows.push({ input, url });
  }
  return rows;
}

/** 网关 platform → 梦媒 sources.platform（目录口径：wechat=公众号） */
const PLATFORM_MAP: Record<string, string> = {
  wechat_mp: 'wechat',
  wechat: 'wechat',
  mp_weixin: 'wechat',
  juejin: 'juejin',
  zhihu: 'zhihu',
  xiaohongshu: 'xiaohongshu',
  bilibili: 'bilibili',
  douyin: 'douyin',
  youtube: 'youtube',
  generic: 'other',
  web: 'other',
  other: 'other',
};

export const mapArticlePlatform = (platform: unknown, url = ''): string => {
  const key = String(platform ?? '').trim().toLowerCase();
  if (PLATFORM_MAP[key]) return PLATFORM_MAP[key];
  // 网关没给平台时按域名兜底标来源，不编造
  if (/mp\.weixin\.qq\.com/i.test(url)) return 'wechat';
  if (/juejin\.cn/i.test(url)) return 'juejin';
  if (/zhihu\.com/i.test(url)) return 'zhihu';
  if (/xiaohongshu\.com|xhslink\.com/i.test(url)) return 'xiaohongshu';
  return 'other';
};

export const ARTICLE_PLATFORM_LABEL: Record<string, string> = {
  wechat: '微信公众号',
  juejin: '掘金',
  zhihu: '知乎',
  xiaohongshu: '小红书',
  bilibili: 'B站',
  douyin: '抖音',
  youtube: 'YouTube',
  other: '网页文章',
};

/** 网关失败 code → 人话（§3 失败分类）；未知 code 透传网关 message，不吞原因 */
const ERROR_HUMAN: Record<string, string> = {
  verification_required: '平台要求验证（环境异常），已停止重试；稍后再试或换一条链接',
  login_required: '这篇需要登录后才能看，服务端不存你的平台账号；请贴公开链接',
  deleted: '原文已删除或不可见',
  not_found: '原文不存在或链接已失效',
  rate_limited: '平台限流，稍后再试',
  parse_empty: '没抽到正文，可能是页面结构变了或内容为空',
  low_quality: '抽到的正文质量太低，未当作文章收下',
  unsupported_content_type: '这类链接不是单篇文章（如问题页/列表页），请贴具体文章链接',
  unsupported_platform: '这个平台暂不支持文章解析',
  timeout: '解析超时，稍后再试',
  fetch_failed: '抓取原文失败，稍后再试',
  ssrf_blocked: '链接指向内网地址，已拒绝',
  invalid_url: '链接格式不对，请检查是否贴全',
  gateway_not_configured: '网关未配置：请在后台配置中心填写 gateway.base_url 与 gateway.api_key',
  gateway_unreachable: '连不上网关解析服务，稍后再试',
  unauthorized: '网关密钥无效或没有解析权限，请在后台检查网关配置',
  forbidden: '网关密钥没有文章解析权限（scope）',
};

export function humanizeParseError(code: unknown, message?: unknown): string {
  const key = String(code ?? '').trim().toLowerCase();
  if (ERROR_HUMAN[key]) return ERROR_HUMAN[key];
  const msg = String(message ?? '').trim();
  if (msg) return msg.replace(/^gateway:\s*/i, '');
  return '解析失败，稍后再试';
}

const stripMarkdown = (md: string): string =>
  String(md ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export interface ArticlePreview {
  platform: string;
  platform_label: string;
  title: string;
  author: string;
  publisher: string;
  published_at: string | null;
  word_count: number | null;
  excerpt: string;
  cover_url: string;
  canonical_url: string;
  source_url: string;
  image_count: number;
  cache_hit: boolean;
}

/** ParsedContent → 前台预览（不把整篇 markdown 塞进列表响应，保存时服务端重解析入库） */
export function toArticlePreview(content: any, fallbackUrl: string): ArticlePreview {
  const platform = mapArticlePlatform(content?.platform, content?.canonical_url || fallbackUrl);
  const markdown = String(content?.markdown ?? '');
  const text = String(content?.text ?? '');
  const summary = String(content?.summary ?? '').trim();
  const excerptSource = summary || stripMarkdown(markdown) || text.replace(/\s+/g, ' ').trim();
  const wordCount =
    typeof content?.word_count === 'number' && content.word_count > 0
      ? content.word_count
      : text
        ? text.replace(/\s/g, '').length
        : markdown
          ? stripMarkdown(markdown).replace(/\s/g, '').length
          : null;
  return {
    platform,
    platform_label: ARTICLE_PLATFORM_LABEL[platform] ?? '网页文章',
    title: String(content?.title ?? '').trim() || '未命名文章',
    author: String(content?.author?.name ?? '').trim(),
    publisher: String(content?.publisher?.name ?? '').trim(),
    published_at: content?.published_at ? String(content.published_at) : null,
    word_count: wordCount,
    excerpt: excerptSource.slice(0, 220),
    cover_url: String(content?.cover_url ?? '').trim(),
    canonical_url: String(content?.canonical_url ?? '').trim() || fallbackUrl,
    source_url: String(content?.source_url ?? '').trim() || fallbackUrl,
    image_count: Array.isArray(content?.images) ? content.images.length : 0,
    cache_hit: !!content?.provenance?.cache_hit,
  };
}

/** 入库去重键：去跟踪参数、统一尾斜杠，公众号保留能定位文章的参数 */
export function articleDedupeKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const keep = new URLSearchParams();
    for (const [k, v] of u.searchParams) {
      if (/^(utm_|spm|from|scene|chksm|mpshare|sharer_|share_|ref|source$)/i.test(k)) continue;
      keep.set(k, v);
    }
    const qs = keep.toString();
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${qs ? `?${qs}` : ''}`.toLowerCase();
  } catch {
    return String(rawUrl ?? '').trim().toLowerCase();
  }
}
