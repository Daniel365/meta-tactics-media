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
/** 网关 sync 上限 5 篇（§6）；≤5 同步分批，>5 改走网关 async job（P1） */
export const ARTICLE_PARSE_CHUNK = 5;
export const ARTICLE_PARSE_ASYNC_THRESHOLD = 5;

/** 有效篇数决定模式：≤5 同步体验不变，>5 建 async 任务轮询进度 */
export const articleParseMode = (validCount: number): 'sync' | 'async' =>
  validCount > ARTICLE_PARSE_ASYNC_THRESHOLD ? 'async' : 'sync';

/**
 * async 任务的 workspace 隔离标记：网关 job 只认 internal 账户（全站共用），
 * 梦媒把 workspace 编进 client_ref，查/取消/重试/按 job 保存前逐条核对，
 * 别的 workspace 拿到 job_id 也只会得到「任务不存在」。client_ref 不下发前端。
 */
export const articleJobClientRef = (workspaceId: string, index: number): string =>
  `mdws:${workspaceId}:${index}`;

export function articleJobBelongsToWorkspace(results: any, workspaceId: string): boolean {
  if (!Array.isArray(results) || !results.length || !workspaceId) return false;
  const prefix = `mdws:${workspaceId}:`;
  return results.every((r: any) => String(r?.client_ref ?? '').startsWith(prefix));
}

export const ARTICLE_JOB_TERMINAL = ['succeeded', 'partial', 'failed', 'cancelled'];
export const isArticleJobTerminal = (status: unknown): boolean =>
  ARTICLE_JOB_TERMINAL.includes(String(status ?? ''));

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
  verification_required: '平台要求环境验证（环境异常），已停止自动重试；不会稍后自动补齐正文，请打开原文复制后在选题详情「粘贴正文回填」',
  // circuit_open 不在此映射：透传网关 message，里面带冷却截止时间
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
  /** 封面转存前的原外链（入库转存时填充，预览阶段为空） */
  cover_original_url?: string;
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

export interface ArticleJobRow {
  input: string;
  url: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  error?: string;
  preview?: ArticlePreview;
}

/**
 * 网关 jobDetail → 梦媒前台形状：只给逐篇状态+预览/人话失败，
 * 整篇正文不进轮询响应（保存时服务端按 job 结果入库，防前端篡改），
 * client_ref（含 workspace 标记）不下发。
 */
export function mapArticleJobView(job: any) {
  const results: ArticleJobRow[] = (Array.isArray(job?.results) ? job.results : []).map((r: any) => {
    const url = String(r?.url ?? '');
    const status = ['queued', 'running', 'succeeded', 'failed', 'cancelled'].includes(String(r?.status))
      ? (String(r.status) as ArticleJobRow['status'])
      : 'queued';
    return {
      input: url,
      url,
      status,
      ...(status === 'succeeded' && r?.content ? { preview: toArticlePreview(r.content, url) } : {}),
      ...(status === 'failed'
        ? { error: humanizeParseError(r?.error?.code, r?.error?.message) }
        : status === 'cancelled'
          ? { error: '已取消，未解析' }
          : {}),
    };
  });
  const total = typeof job?.total === 'number' ? job.total : results.length;
  const succeeded = results.filter((r) => r.status === 'succeeded').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const cancelled = results.filter((r) => r.status === 'cancelled').length;
  const done = succeeded + failed + cancelled;
  return {
    job_id: String(job?.job_id ?? ''),
    mode: 'async' as const,
    status: String(job?.status ?? 'queued'),
    terminal: isArticleJobTerminal(job?.status),
    total,
    succeeded,
    failed,
    cancelled,
    pending: Math.max(0, total - done),
    progress_pct: total ? Math.round((done / total) * 100) : 100,
    ...(typeof job?.retried === 'number' ? { retried: job.retried } : {}),
    results,
  };
}
