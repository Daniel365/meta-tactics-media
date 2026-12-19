import { request } from '../common/net';

/**
 * 网页正文解析：公众号长文 / 小红书图文 / 通用 og 兜底。
 *
 * 为什么单独一个文件：`SourcesService.importFromUrl()` 原来只对抖音（gateway）和
 * B 站（公开 API）做元数据解析，其它平台一律落 `meta` 兜底（标题 = 「导入作品 xxx」、
 * 正文为空）。公众号与小红书恰好是「页面里就有完整正文」的长文平台——
 * 不抓这一段，素材库详情里图文/文章就永远只能显示封面。
 *
 * 三条铁律：
 *   1. **抓不到就说抓不到**：返回 `reason`，不写空串冒充正文、不拼假正文；
 *   2. **不吞异常**：网络失败照常抛给调用方，由它决定是否降级为纯链接；
 *   3. **不在本站直连上游图片**：只把图片**地址**取回来，实际拉图走 `/api/library/:id/img` 代理。
 */

const UA_DESKTOP =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface WebArticle {
  url: string;
  platform: 'wechat' | 'xiaohongshu' | 'other';
  title: string;
  author: string;
  /** 纯文本正文：段落之间用 \n\n，行内空白已压缩 */
  fulltext: string;
  /** 配图原始地址（未代理），按正文出现顺序去重 */
  images: string[];
  cover_url: string;
  published_at: string;
  /** 正文来源：page = 抓到页面正文；meta = 只有 og 描述；none = 什么都没有 */
  text_source: 'page' | 'meta' | 'none';
  /** 抓不到正文时的原因（登录墙 / 付费 / 页面结构变化），给前端如实展示 */
  reason?: string;
}

const strip = (v: unknown) => String(v ?? '').trim();

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));

/** HTML 片段 → 纯文本：保留段落边界，丢掉样式与脚本 */
export const htmlToText = (html: string): string =>
  decodeEntities(
    String(html ?? '')
      // 块级标签前后补换行，否则所有段落会粘成一行
      .replace(/<\s*(script|style|svg)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      .replace(/<\s*br\s*\/?\s*>/gi, '\n')
      .replace(/<\s*\/\s*(p|div|section|h[1-6]|li|blockquote|tr)\s*>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    // 行内空白压缩成单空格，段落之间最多留一个空行
    .replace(/[ \t\u00a0\u3000]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** 按 class/id 截一段 HTML（公众号 #js_content、小红书 #detail-desc 这类固定锚点） */
const sliceByAnchor = (html: string, anchor: RegExp, tag = 'div'): string => {
  const at = html.search(anchor);
  if (at < 0) return '';
  const open = html.indexOf('>', at);
  if (open < 0) return '';
  // 从锚点往后配平同名标签；配不平就取到文档尾（正文通常就在页面后半段）
  const re = new RegExp(`<\\s*${tag}\\b[^>]*>|<\\s*/\\s*${tag}\\s*>`, 'gi');
  re.lastIndex = open + 1;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(open + 1, m.index);
  }
  return html.slice(open + 1);
};

const metaOf = (html: string, prop: string): string => {
  const m =
    html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i')) ??
    html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
  return strip(decodeEntities(m?.[1] ?? ''));
};

/** 图片地址收集：懒加载属性优先（公众号 data-src 才是真图，src 常是 1px 占位） */
const collectImages = (html: string, base: string): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /<img\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const pick = (attr: string) =>
      tag.match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1] ?? '';
    const raw = pick('data-src') || pick('data-original') || pick('data-actualsrc') || pick('src');
    if (!raw || /^data:/i.test(raw)) continue;
    let abs = raw;
    try {
      abs = new URL(raw.replace(/^\/\//, 'https://'), base).toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(abs) || seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
};

const fetchPage = async (url: string, referer?: string) => {
  const res = await request(url, {
    headers: {
      'user-agent': UA_DESKTOP,
      'accept-language': 'zh-CN,zh;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...(referer ? { referer } : {}),
    },
    timeoutMs: 20_000,
  });
  return { status: res.status, html: res.ok ? await res.text() : '' };
};

/** 公众号：mp.weixin.qq.com/s/xxx —— 正文在 #js_content，作者在 #js_name */
const resolveWechat = async (url: string): Promise<WebArticle> => {
  const { status, html } = await fetchPage(url);
  if (!html) throw new Error(`公众号页面打不开（HTTP ${status}）`);

  const title =
    metaOf(html, 'og:title') ||
    htmlToText(sliceByAnchor(html, /id=["']activity-name["']/i, 'h1')) ||
    strip(html.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '');
  const author =
    htmlToText(sliceByAnchor(html, /id=["']js_name["']/i, 'a')).replace(/\s+/g, ' ').trim() ||
    metaOf(html, 'og:article:author');
  const cover = (metaOf(html, 'og:image') || metaOf(html, 'twitter:image')).replace(/^\/\//, 'https://');
  const publishedAt = (() => {
    const raw = metaOf(html, 'og:article:published_time') ||
      strip(html.match(/var\s+ct\s*=\s*["']?(\d{10})["']?/)?.[1] ?? '');
    if (/^\d{10}$/.test(raw)) return new Date(Number(raw) * 1000).toISOString();
    const t = raw ? new Date(raw).getTime() : NaN;
    return Number.isFinite(t) ? new Date(t).toISOString() : '';
  })();

  const bodyHtml = sliceByAnchor(html, /id=["']js_content["']/i);
  const fulltext = htmlToText(bodyHtml);
  const images = collectImages(bodyHtml, url);

  // 公众号的登录墙/删除页同样是 200，正文区为空：如实说明，不拼假正文
  if (fulltext.length < 40) {
    const hint = /该内容已被发布者删除|此内容因违规无法查看|环境异常|访问过于频繁|需要登录/.test(html)
      ? '原站提示该文章不可访问（已删除、违规或需要登录）'
      : '页面里没有找到正文区（公众号可能要求登录，或页面结构已变化）';
    return {
      url, platform: 'wechat', title, author, fulltext: '', images,
      cover_url: cover || images[0] || '', published_at: publishedAt,
      text_source: 'none', reason: hint,
    };
  }
  return {
    url, platform: 'wechat', title, author, fulltext, images,
    cover_url: cover || images[0] || '', published_at: publishedAt,
    text_source: 'page',
  };
};

/** 从 __INITIAL_STATE__ 里捞 note：小红书把正文/配图都塞在这段 JSON 里 */
const findNote = (state: any): any => {
  const seen = new Set<any>();
  const walk = (v: any, depth: number): any => {
    if (!v || typeof v !== 'object' || depth > 8 || seen.has(v)) return null;
    seen.add(v);
    if (Array.isArray(v?.imageList) && (v?.desc !== undefined || v?.title !== undefined)) return v;
    for (const k of Object.keys(v)) {
      const hit = walk(v[k], depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(state, 0);
};

const parseInitialState = (html: string): any | null => {
  const at = html.indexOf('window.__INITIAL_STATE__');
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  if (start < 0) return null;
  for (let i = start; i < html.length; i++) {
    if (html[i] !== '}') continue;
    try {
      return JSON.parse(html.slice(start, i + 1).replace(/\bundefined\b/g, 'null'));
    } catch { /* 还没到配平的右括号，继续 */ }
  }
  return null;
};

/** 小红书：/explore/:id 或 /discovery/item/:id。未登录时常被跳登录页，正文只能取 og 描述 */
const resolveXiaohongshu = async (url: string): Promise<WebArticle> => {
  const { status, html } = await fetchPage(url, 'https://www.xiaohongshu.com/');
  if (!html) throw new Error(`小红书页面打不开（HTTP ${status}）`);

  const state = parseInitialState(html);
  const note = state ? findNote(state) : null;
  const title = strip(note?.title) || metaOf(html, 'og:title') || strip(html.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '');
  const author = strip(note?.user?.nickname) || metaOf(html, 'og:site_name');
  const desc = strip(note?.desc);
  const bodyText = desc ? htmlToText(desc) : '';
  const images = Array.isArray(note?.imageList)
    ? note.imageList
        .map((i: any) => strip(i?.urlDefault ?? i?.urlPre ?? i?.url ?? ''))
        .filter((u: string) => /^https?:\/\//.test(u))
    : [];
  const ogCover = metaOf(html, 'og:image').replace(/^\/\//, 'https://');

  if (bodyText.length >= 10) {
    return {
      url, platform: 'xiaohongshu', title, author, fulltext: bodyText, images,
      cover_url: ogCover || images[0] || '', published_at: '', text_source: 'page',
    };
  }
  // 没进 state：只能拿 og 描述。有就用，没有就明说需要登录
  const ogDesc = metaOf(html, 'og:description');
  if (ogDesc.length >= 10) {
    return {
      url, platform: 'xiaohongshu', title, author, fulltext: ogDesc, images,
      cover_url: ogCover || images[0] || '', published_at: '', text_source: 'meta',
      reason: '原站需要登录，正文只取到了页面摘要',
    };
  }
  return {
    url, platform: 'xiaohongshu', title, author, fulltext: '', images,
    cover_url: ogCover || images[0] || '', published_at: '', text_source: 'none',
    reason: '小红书要求登录后才会下发笔记正文，请点「打开原文」查看',
  };
};

/** 通用兜底：og:title / og:description / og:image，正文取 <article> 或 <p> 拼接 */
const resolveGeneric = async (url: string): Promise<WebArticle> => {
  const { status, html } = await fetchPage(url);
  if (!html) throw new Error(`页面打不开（HTTP ${status}）`);
  const title = metaOf(html, 'og:title') || metaOf(html, 'twitter:title') || strip(html.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '');
  const author = metaOf(html, 'og:article:author') || metaOf(html, 'author');
  const cover = (metaOf(html, 'og:image') || metaOf(html, 'twitter:image')).replace(/^\/\//, 'https://');

  const articleHtml = sliceByAnchor(html, /<article\b/i, 'article');
  const fromArticle = htmlToText(articleHtml);
  const paragraphs = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => htmlToText(m[1])).filter((t) => t.length > 8);
  const bodyText = fromArticle.length >= 80 ? fromArticle : paragraphs.join('\n\n');
  const ogDesc = metaOf(html, 'og:description') || metaOf(html, 'description');
  const images = collectImages(articleHtml || html.slice(0, 200_000), url).slice(0, 30);

  if (bodyText.length >= 40) {
    return {
      url, platform: 'other', title, author, fulltext: bodyText, images,
      cover_url: cover || images[0] || '', published_at: '', text_source: 'page',
    };
  }
  if (ogDesc.length >= 10) {
    return {
      url, platform: 'other', title, author, fulltext: ogDesc, images,
      cover_url: cover || images[0] || '', published_at: '', text_source: 'meta',
      reason: '正文需要登录或页面是动态渲染，只取到了页面摘要',
    };
  }
  return {
    url, platform: 'other', title, author, fulltext: '', images,
    cover_url: cover || images[0] || '', published_at: '', text_source: 'none',
    reason: '页面里没有可提取的正文',
  };
};

const platformKeyOf = (url: string): WebArticle['platform'] => {
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  if (host.includes('mp.weixin.qq.com') || host.includes('weixin.qq.com')) return 'wechat';
  if (host.includes('xiaohongshu.com') || host.includes('xhslink.com')) return 'xiaohongshu';
  return 'other';
};

/**
 * 解析入口：按平台挑路径。
 * 不支持（抖音 / B 站 / YouTube …）时返回 null —— 它们各自有专门的解析器，
 * 这里不抢它们的工作，也不让调用方以为「抓到了正文」。
 */
export async function resolveWebArticle(url: string): Promise<WebArticle | null> {
  const platform = platformKeyOf(url);
  if (platform === 'wechat') return resolveWechat(url);
  if (platform === 'xiaohongshu') return resolveXiaohongshu(url);
  // 通用 og 兜底只服务「页面型」链接；抖音/B站/YouTube 的视频页由各自解析器负责
  if (/douyin\.com|bilibili\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|tiktok\.com/i.test(url)) return null;
  return resolveGeneric(url);
}
