import { request } from '../common/net';
import { runtimeConfigString } from '../config-center/runtime-config';

/**
 * 链接解析（去水印取原片）。
 *
 * 形状照搬 datatool.vip：一条作品链接 → 标题 / 封面 / 作者 / 无水印直链 / 码率。
 * 这里只做「解析」，下载与落盘在 ResourcesService。
 *
 * 抖音这条路实测（2026-12）走的是分享页 SSR：
 *   GET https://www.iesdouyin.com/share/video/<aweme>/  （手机 UA）
 *   → 302 到 www.douyin.com/video/<aweme>，HTML 里内联 window._ROUTER_DATA
 *   → loaderData['video_(id)/page'].videoInfoRes.item_list[0]
 *   → video.play_addr.uri = 不带水印的 video_id
 *   → https://aweme.snssdk.com/aweme/v1/play/?video_id=<uri>&ratio=1080p 返回完整 mp4
 * 分享页给的 play_addr.url_list 是 playwm（带水印），所以要用 uri 重新拼 play 端点。
 *
 * yt-dlp 作为兜底：桌面站点要 fresh cookies，机器上通常没装，可用才用。
 */

/** 抖音主页链接：短链展开后的 sec_uid，或 /user/<sec_uid> */
export const douyinSecUid = (url: string): string => {
  const m = url.match(/\/user\/([A-Za-z0-9_-]{20,})/) ?? url.match(/[?&]sec_uid=([A-Za-z0-9_-]{20,})/);
  return m?.[1] ?? '';
};

/** 抖音唯一号（抖音号）：/user/<unique_id> 这种短号链接 */
export const douyinUniqueId = (url: string): string => {
  const m = url.match(/\/user\/([A-Za-z0-9._-]{2,30})\/?(?:[?#]|$)/);
  const v = m?.[1] ?? '';
  return v && !/^MS4wLjAB/.test(v) ? v : '';
};

export interface ProfileInfo {
  url: string;
  platform: ResolvePlatform;
  sec_uid: string;
  unique_id: string;
  nickname: string;
  signature: string;
  avatar_url: string;
  follower_count: number;
  following_count: number;
  aweme_count: number;
  total_favorited: number;
  /** 作品列表是否抓到：抖音 web 作品接口要 Argus 签名，未配通道时为 false */
  works_available: boolean;
  works_note: string;
  works: any[];
  resolver: string;
}

/**
 * 抖音主页用户信息。
 *
 * 实测（2026-12）：
 *   GET https://www.douyin.com/web/api/v2/user/info/?sec_uid=<sec_uid>
 *   → 200，免签名，返回 nickname / signature / avatar_medium / aweme_count /
 *     total_favorited / follower_count / following_count
 * 而作品列表（aweme/v1/web/aweme/post）需要 Argus 签名，裸请求 403 Uifid Not Found，
 * 主页分享页返回的是 _$jsvmprt 验证挑战页。所以这里如实返回 works_available=false，
 * 让前端说清楚「能拿到账号信息、拿不到作品」，而不是静默给一个空列表。
 */
export async function resolveProfile(input: string): Promise<ProfileInfo> {
  const raw = extractUrl(input);
  if (!/^https?:\/\//i.test(raw)) throw new Error('链接必须以 http(s):// 开头');
  const url = await expandShortLink(raw);
  const secUid = douyinSecUid(url);
  const uniqueId = douyinUniqueId(url);
  if (!secUid && !uniqueId) {
    throw new Error('没有识别出主页账号标识：请粘贴抖音主页链接（含 /user/ 或 sec_uid）');
  }

  const errors: string[] = [];
  if (secUid) {
    try {
      const res = await request(`https://www.douyin.com/web/api/v2/user/info/?sec_uid=${encodeURIComponent(secUid)}`, {
        headers: {
          'user-agent': UA_MOBILE,
          'accept-language': 'zh-CN,zh;q=0.9',
          referer: `https://www.douyin.com/user/${secUid}`,
        },
        timeoutMs: 20_000,
      });
      const data = await res.json().catch(() => null);
      const u = data?.user_info;
      if (!u) {
        throw new Error(`用户信息接口没有返回 user_info（HTTP ${res.status}${data?.status_msg ? `，${data.status_msg}` : ''}）`);
      }
      return {
        url,
        platform: 'douyin',
        sec_uid: strip(u.sec_uid) || secUid,
        unique_id: strip(u.unique_id),
        nickname: strip(u.nickname),
        signature: strip(u.signature),
        avatar_url: strip(u.avatar_medium?.url_list?.[0] ?? u.avatar_larger?.url_list?.[0]),
        // 抖音 user/info 给的是 mplatform_followers_count（18000 = 1.8 万粉），
        // 不是 follower_count —— 后者在返回值里根本不存在，直接取会静默变 0。
        follower_count: num(u.mplatform_followers_count ?? u.follower_count),
        following_count: num(u.following_count),
        aweme_count: num(u.aweme_count),
        total_favorited: num(u.total_favorited),
        works_available: false,
        works_note: '抖音作品列表接口需要 Argus 签名，当前通道只能取到账号资料。'
          + '作品可在「解析视频」里粘贴单条链接，或在选题雷达用对标账号采集。',
        works: [],
        resolver: 'douyin_user_info',
      };
    } catch (e) {
      errors.push(`用户信息：${(e as Error).message}`);
    }
  } else {
    errors.push('这是抖音号短链，作品与资料都需要先拿到 sec_uid');
  }
  throw new Error(`主页解析失败 · ${errors.join(' · ')}`);
}

export type ResolvePlatform =
  | 'douyin' | 'xiaohongshu' | 'bilibili' | 'kuaishou' | 'weibo'
  | 'youtube' | 'x' | 'tiktok' | 'instagram' | 'other';

export interface ResolvedFormat {
  /** 展示用标签：1080p / 720p / 原画 */
  label: string;
  /** 实际可取到该码率的直链（抖音按 ratio 参数拼同一个 play 端点） */
  url: string;
  ext: string;
  /** 预估字节数，未知为 null */
  bytes: number | null;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  /** 取链方式：share_page / play_endpoint / yt_dlp / page */
  via: string;
  /** 内置播放器能不能直接播（m3u8 / 分段流只能下载） */
  playable: boolean;
}

export interface ResolvedMedia {
  url: string;
  platform: ResolvePlatform;
  aweme_id: string;
  title: string;
  author: string;
  author_id: string;
  author_avatar_url?: string;
  /** 图文/图集图片数组（小红书 imageList、抖音 note images）；单封面不冒充数组 */
  images?: string[];
  body?: string;
  cover_url: string;
  duration: number | null;
  likes: number;
  comments: number;
  collects: number;
  shares: number;
  hashtags: string[];
  /** 无水印原片 */
  video_url: string;
  /** 带水印版本（抖音 playwm），留作对照 */
  watermark_url: string;
  formats: ResolvedFormat[];
  resolver: string;
}

const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_DESKTOP =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const strip = (v: any) => String(v ?? '').trim();
const num = (v: any) => Number(String(v ?? '0').replace(/,/g, '')) || 0;

/** 从一段文本里抠出第一个 http(s) 链接：用户常把「复制整段口令」直接贴进来 */
export const extractUrl = (input: string): string => {
  const text = strip(input);
  const m = text.match(/https?:\/\/[^\s"'<>，。、；）)】]+/i);
  return (m?.[0] ?? text).replace(/[.,;:!?]+$/, '');
};

export const platformOf = (url: string): ResolvePlatform => {
  const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } })();
  if (host.includes('douyin') || host.includes('iesdouyin')) return 'douyin';
  if (host.includes('tiktok')) return 'tiktok';
  if (host.includes('xiaohongshu') || host.includes('xhslink')) return 'xiaohongshu';
  if (host.includes('bilibili') || host.includes('b23.tv')) return 'bilibili';
  if (host.includes('kuaishou') || host.includes('chenzhongtech')) return 'kuaishou';
  if (host.includes('weibo')) return 'weibo';
  if (host.includes('youtube') || host.includes('youtu.be')) return 'youtube';
  if (host.includes('instagram')) return 'instagram';
  if (host === 'x.com' || host.includes('twitter')) return 'x';
  return 'other';
};

/** 抖音作品 id：/video/<id>、/note/<id>、modal_id=<id>、短链跳转后的最终地址 */
export const douyinAwemeId = (url: string): string => {
  const m = url.match(/(?:video|note|slides)\/(\d{6,})/) ?? url.match(/[?&](?:modal_id|aweme_id|item_id)=(\d{6,})/);
  return m?.[1] ?? '';
};

/** 短链展开：v.douyin.com / xhslink.com / b23.tv 等，跟随 3xx 拿到真链 */
export async function expandShortLink(url: string): Promise<string> {
  if (!/v\.douyin\.com|iesdouyin\.com\/share|xhslink\.com|b23\.tv|t\.co|youtu\.be|chenzhongtech\.com/i.test(url)) return url;
  try {
    const res = await request(url, {
      headers: { 'user-agent': UA_MOBILE, 'accept-language': 'zh-CN,zh;q=0.9' },
      timeoutMs: 12_000,
    });
    await res.buffer().catch(() => Buffer.alloc(0));
    return res.url || url;
  } catch {
    return url;
  }
}

/** 把分享页里内联的 _ROUTER_DATA 抠出来：它是页面 HTML 中的一段合法 JSON */
export const parseRouterData = (html: string): any | null => {
  const at = html.indexOf('window._ROUTER_DATA');
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  if (start < 0) return null;
  // 括号配平：JSON 里的字符串可能含 { }，必须跳过字符串内部
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
};

/**
 * 把小红书分享页里内联的 window.__INITIAL_STATE__ 抠出来。
 *
 * 和抖音的 _ROUTER_DATA 是两套东西：抖音是 SSR 的 loaderData，小红书是状态快照。
 * 结构也深一层——`noteData.data.noteData` 才是笔记本体，`noteData.noteDetailMap`
 * 那条路在移动端 UA 下是空的（试过，永远是 {}）。所以别照抄桌面版的选择器。
 */
export const parseInitialState = (html: string): any | null => {
  const at = html.indexOf('window.__INITIAL_STATE__');
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        // 小红书会往 JSON 里塞裸 undefined（不是字符串），JSON.parse 直接炸
        try { return JSON.parse(html.slice(start, i + 1).replace(/\bundefined\b/g, 'null')); } catch { return null; }
      }
    }
  }
  return null;
};

/** 小红书互动数是带千分位的字符串（"2,499"），不是数字 */
const xhsCount = (v: any): number => num(String(v ?? '').replace(/,/g, ''));

/**
 * 小红书：分享页 SSR。
 *
 * 为什么必须走分享页而不是作品页：桌面 UA 请求 www.xiaohongshu.com/explore|discovery/item
 * 一律 302 到 /login，页面里没有笔记数据（实测 2026-12）。而**手机 UA 跟随 xhslink 短链**
 * 能拿到完整 __INITIAL_STATE__，含标题/正文/作者/点赞收藏/图集/视频各码率直链。
 *
 * 图文笔记没有 video 字段——这不是失败，是另一种作品类型，封面取 imageList 首图。
 */
async function resolveXiaohongshu(url: string, noteId: string): Promise<ResolvedMedia> {
  // explore 裸链接与 discovery/item 同等对待，保留 xsec_token（分享令牌）query；
  // 无令牌时上游常 302 到 /404/sec_* 安全页（2026-12-28 存量抽样含对照组全中），
  // 那是需登录/安全验证，不是笔记已删除，必须分类明示、停自动重试。
  const qs = url.includes('?') ? url.slice(url.indexOf('?')) : '';
  const target = noteId ? `https://www.xiaohongshu.com/discovery/item/${noteId}${qs}` : url;
  const res = await request(target, {
    headers: { 'user-agent': UA_MOBILE, 'accept-language': 'zh-CN,zh;q=0.9', referer: 'https://www.xiaohongshu.com/' },
    timeoutMs: 20_000,
  });
  const html = await res.text();
  if (/\/404\/sec_|website-login\/captcha|xhs_sec_server/i.test(res.url || '')) {
    throw new Error('upstream_blocked: 小红书分享页被安全验证拦截（需登录或分享令牌 xsec_token）');
  }
  const state = parseInitialState(html);
  const note = state?.noteData?.data?.noteData;
  if (!note?.noteId) {
    throw new Error(`upstream_blocked: 小红书分享页没有返回笔记数据（HTTP ${res.status}），可能需登录/安全验证或链接已删除`);
  }

  const images: any[] = Array.isArray(note.imageList) ? note.imageList : [];
  const imageUrls = images.map((im: any) => strip(im?.urlDefault ?? im?.url)).filter(Boolean);
  const cover = imageUrls[0] ?? '';

  const formats: ResolvedFormat[] = [];
  const stream = note.video?.media?.stream ?? {};
  for (const codec of ['h264', 'h265', 'av1']) {
    for (const s of Array.isArray(stream[codec]) ? stream[codec] : []) {
      const u = strip(s?.masterUrl ?? s?.backupUrls?.[0]);
      if (!u) continue;
      formats.push({
        label: `${num(s.height) || '?'}p ${strip(s.format) || 'mp4'}${codec === 'h264' ? '' : ` · ${codec}`}`,
        url: u,
        ext: strip(s.format) || 'mp4',
        bytes: null,
        width: num(s.width) || null,
        height: num(s.height) || null,
        has_audio: true,
        via: 'page',
        playable: true,
      });
    }
  }
  // 码率从高到低，同一个高度只留一条（h265 通常和 h264 同分辨率）
  const seen = new Set<number>();
  const dedup = formats
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))
    .filter((f) => {
      const h = f.height ?? 0;
      if (seen.has(h)) return false;
      seen.add(h);
      return true;
    });

  const tags: string[] = Array.isArray(note.tagList)
    ? note.tagList.map((t: any) => strip(t?.name)).filter(Boolean)
    : [];

  return {
    url,
    platform: 'xiaohongshu',
    aweme_id: strip(note.noteId) || noteId,
    title: strip(note.title) || strip(note.desc).split('\n')[0].slice(0, 60) || '未命名笔记',
    author: strip(note.user?.nickName ?? note.user?.nickname),
    author_id: strip(note.user?.userId),
    author_avatar_url: strip(note.user?.avatar ?? note.user?.image ?? note.user?.avatarUrl),
    images: imageUrls,
    body: strip(note.desc),
    cover_url: cover,
    duration: num(note.video?.capa?.duration) || null,
    likes: xhsCount(note.interactInfo?.likedCount),
    comments: xhsCount(note.interactInfo?.commentCount),
    collects: xhsCount(note.interactInfo?.collectedCount),
    shares: xhsCount(note.interactInfo?.shareCount),
    hashtags: tags,
    video_url: dedup[0]?.url ?? '',
    watermark_url: '',
    formats: dedup,
    // 图文笔记没有视频，resolver 标出来让前端知道「这条不是视频」
    resolver: dedup.length ? 'xhs_ssr' : 'xhs_ssr_image',
  };
}

const firstUrl = (v: any): string => {
  const list = Array.isArray(v?.url_list) ? v.url_list : [];
  return strip(list.find((u: any) => /^https?:\/\//.test(String(u))) ?? list[0] ?? '');
};

/** 抖音无水印播放端点：play_addr.uri 即 video_id，playwm 才是带水印 */
const douyinPlayUrl = (videoId: string, ratio: string) =>
  `https://aweme.snssdk.com/aweme/v1/play/?video_id=${encodeURIComponent(videoId)}&ratio=${ratio}&line=0`;

async function resolveDouyin(url: string, awemeId: string): Promise<ResolvedMedia> {
  // 图文 note 走 share/note 字段更全；先 video、拿不到作品再 note（低量单次，不批量连打）。
  // 无 _ROUTER_DATA = 风控壳页（批量补采实证），与作品已失效分开分类。
  const kinds = /\/note\//.test(url) ? ['note', 'video'] : ['video', 'note'];
  let item: any = null;
  let lastStatus = 0;
  let sawRouter = false;
  for (const kind of kinds) {
    const share = `https://www.iesdouyin.com/share/${kind}/${awemeId}/`;
    const res = await request(share, {
      headers: {
        'user-agent': UA_MOBILE,
        'accept-language': 'zh-CN,zh;q=0.9',
        referer: 'https://www.douyin.com/',
      },
      timeoutMs: 20_000,
    });
    lastStatus = res.status;
    const html = await res.text();
    const data = parseRouterData(html);
    if (data) sawRouter = true;
    const list = data?.loaderData
      ? Object.values<any>(data.loaderData).flatMap((v) => v?.videoInfoRes?.item_list ?? [])
      : [];
    item = list.find((i: any) => String(i?.aweme_id ?? '') === awemeId) ?? list[0] ?? null;
    if (item && (strip(item.video?.play_addr?.uri) || (Array.isArray(item.images) && item.images.length))) break;
    if (item && kind === kinds[kinds.length - 1]) break;
    item = item ?? null;
  }
  if (!item) {
    if (!sawRouter) throw new Error(`risk_shell: 抖音分享页无 _ROUTER_DATA（风控壳页，HTTP ${lastStatus}）`);
    throw new Error(`not_found: 抖音分享页没有返回作品数据（HTTP ${lastStatus}），链接可能已删除或需要登录`);
  }

  const videoId = strip(item.video?.play_addr?.uri);
  const watermark = firstUrl(item.video?.play_addr);
  const imageUrls = (Array.isArray(item.images) ? item.images : [])
    .map((im: any) => firstUrl(im)).filter(Boolean);
  if (!videoId && !imageUrls.length) throw new Error('not_found: 抖音分享页未给出 video_id 或图片，作品可能已失效');

  const durationMs = num(item.video?.duration);
  const ratios = ['1080p', '720p'];
  const formats: ResolvedFormat[] = ratios.map((r, i) => ({
    label: i === 0 ? '1080p 原画' : '720p 轻量',
    url: douyinPlayUrl(videoId, r),
    ext: 'mp4',
    bytes: null,
    width: num(item.video?.width) || null,
    height: num(item.video?.height) || null,
    has_audio: true,
    via: 'play_endpoint',
    playable: true,
  }));

  return {
    url,
    platform: 'douyin',
    aweme_id: awemeId,
    title: strip(item.desc) || `抖音作品 ${awemeId}`,
    author: strip(item.author?.nickname),
    author_id: strip(item.author?.unique_id),
    author_avatar_url: firstUrl(item.author?.avatar_medium) || firstUrl(item.author?.avatar_thumb) || firstUrl(item.author?.avatar_larger),
    images: imageUrls,
    body: strip(item.desc),
    cover_url: firstUrl(item.video?.cover) || firstUrl(item.video?.origin_cover) || imageUrls[0] || '',
    duration: durationMs ? Math.round(durationMs / 1000) : null,
    likes: num(item.statistics?.digg_count),
    comments: num(item.statistics?.comment_count),
    collects: num(item.statistics?.collect_count),
    shares: num(item.statistics?.share_count),
    hashtags: (Array.isArray(item.text_extra) ? item.text_extra : [])
      .map((t: any) => strip(t?.hashtag_name))
      .filter(Boolean),
    video_url: videoId ? douyinPlayUrl(videoId, '1080p') : '',
    watermark_url: watermark,
    formats,
    resolver: 'douyin_share_page',
  };
}

/** yt-dlp 兜底：装了才走。只取元数据，不下载。 */
async function resolveWithYtDlp(url: string, platform: ResolvePlatform): Promise<ResolvedMedia> {
  const { execFile } = await import('node:child_process');
  const bin = runtimeConfigString('system.ytdlp_bin', 'yt-dlp');
  const json: string = await new Promise((resolve, reject) => {
    execFile(bin, ['-J', '--no-warnings', '--no-playlist', '--socket-timeout', '20', url], { timeout: 90_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${strip(stderr).split('\n').filter(Boolean).pop() || err.message}`));
      else resolve(stdout);
    });
  });
  const meta = JSON.parse(json);
  const all: any[] = (Array.isArray(meta.formats) ? meta.formats : []).filter((f) => f?.url);
  const noAudio = (f: any) => String(f.acodec ?? '').startsWith('none');
  const noVideo = (f: any) => String(f.vcodec ?? '').startsWith('none');
  const isDash = (f: any) => !noVideo(f) && noAudio(f);
  const progressive = all.filter((f) => !noVideo(f) && !noAudio(f) && !String(f.protocol ?? '').includes('m3u8'));
  const dashVideo = all.filter(isDash).sort((a, b) => num(b.height) - num(a.height) || num(b.tbr) - num(a.tbr));
  const bestAudio = all.filter((f) => noVideo(f) && !noAudio(f)).sort((a, b) => num(b.abr ?? b.tbr) - num(a.abr ?? a.tbr))[0] ?? null;

  /** 每个高度只留一条，码率从高到低 */
  const perHeight = (pool: any[], via: string, playable: boolean) => {
    const seen = new Set<number>();
    return pool
      .sort((a, b) => num(b.height) - num(a.height) || num(b.tbr) - num(a.tbr))
      .filter((f) => {
        const h = num(f.height);
        if (seen.has(h)) return false;
        seen.add(h);
        return true;
      })
      .map((f) => {
        const dash = isDash(f);
        const height = num(f.height);
        return {
          label: `${height || '未知'}p ${strip(f.ext) || 'mp4'}${dash ? ' · 无音轨' : ''}`,
          url: strip(f.url),
          ext: strip(f.ext) || 'mp4',
          bytes: num(f.filesize ?? f.filesize_approx) || null,
          width: num(f.width) || null,
          height: height || null,
          has_audio: !dash,
          via,
          playable,
        } as ResolvedFormat;
      });
  };

  const formats: ResolvedFormat[] = [
    ...perHeight(progressive, 'yt_dlp', true).slice(0, 3),
    ...perHeight(dashVideo, 'yt_dlp', false).slice(0, 3),
  ];
  if (bestAudio) {
    formats.push({
      label: `音轨 ${strip(bestAudio.ext) || 'm4a'}`,
      url: strip(bestAudio.url),
      ext: strip(bestAudio.ext) || 'm4a',
      bytes: num(bestAudio.filesize ?? bestAudio.filesize_approx) || null,
      width: null,
      height: null,
      has_audio: true,
      via: 'yt_dlp',
      playable: true,
    });
  }
  const video = formats[0];
  if (!video) throw new Error('yt-dlp 没有给出可直接下载的地址（可能只有 HLS 分段流）');
  return {
    url,
    platform,
    aweme_id: strip(meta.id) || douyinAwemeId(url),
    title: strip(meta.title) || '未命名作品',
    author: strip(meta.uploader ?? meta.channel ?? meta.creator),
    author_id: strip(meta.uploader_id),
    cover_url: strip(meta.thumbnail),
    duration: num(meta.duration) || null,
    likes: num(meta.like_count),
    comments: num(meta.comment_count),
    collects: 0,
    shares: 0,
    hashtags: Array.isArray(meta.tags) ? meta.tags.map(String) : [],
    video_url: video.url,
    watermark_url: '',
    formats,
    resolver: 'yt_dlp',
  };
}

/** 兜底：只读页面元信息（og:video / og:title / og:image）。能播就播，不能播也能看到封面与标题。 */
async function resolveFromPage(url: string, platform: ResolvePlatform): Promise<ResolvedMedia> {
  const res = await request(url, {
    headers: { 'user-agent': UA_DESKTOP, 'accept-language': 'zh-CN,zh;q=0.9', referer: `${new URL(url).origin}/` },
    timeoutMs: 20_000,
  });
  const html = await res.text();
  const metaOf = (prop: string) => {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'))
      ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
    return strip(m?.[1]);
  };
  const direct = metaOf('og:video') || metaOf('og:video:url') || metaOf('twitter:player:stream');
  // og:image 常见协议相对地址（//host/path），补成 https 才能在浏览器里出图
  const cover = (metaOf('og:image') || metaOf('twitter:image')).replace(/^\/\//, 'https://');
  const title = metaOf('og:title') || metaOf('twitter:title') || strip(html.match(/<title>([^<]+)<\/title>/i)?.[1]);
  if (!direct && !cover && !title) throw new Error(`页面没有可识别的作品信息（HTTP ${res.status}）`);
  const formats: ResolvedFormat[] = /^https?:\/\//.test(direct)
    ? [{
      label: '页面直链', url: direct, ext: /\.m3u8/i.test(direct) ? 'm3u8' : 'mp4', bytes: null,
      width: null, height: null, has_audio: true, via: 'page', playable: !/\.m3u8/i.test(direct),
    }]
    : [];
  return {
    url,
    platform,
    aweme_id: douyinAwemeId(url),
    title: title || '未命名作品',
    author: metaOf('og:site_name'),
    author_id: '',
    cover_url: cover,
    duration: null,
    likes: 0, comments: 0, collects: 0, shares: 0,
    hashtags: [],
    video_url: formats[0]?.url ?? '',
    watermark_url: '',
    formats,
    resolver: 'page_meta',
  };
}

/**
 * 解析入口。按平台挑第一条能走通的路：
 *   抖音：分享页 SSR → yt-dlp → 页面元信息
 *   其它：yt-dlp → 页面元信息
 * 三条都失败时把各自的失败原因拼起来抛出去，而不是笼统说「解析失败」。
 */
export async function resolveMedia(input: string): Promise<ResolvedMedia> {
  const raw = extractUrl(input);
  if (!/^https?:\/\//i.test(raw)) throw new Error('链接必须以 http(s):// 开头');
  const url = await expandShortLink(raw);
  const platform = platformOf(url);
  const awemeId = douyinAwemeId(url);

  const errors: string[] = [];
  // 小红书排最前：yt-dlp 对小红书永远「No video formats found」，页面兜底又会被跳登录，
  // 两条老路都必然失败，先试它们只会让用户多等 40 秒
  if (platform === 'xiaohongshu') {
    try {
      return await resolveXiaohongshu(url, url.match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i)?.[1] ?? '');
    } catch (e) {
      const msg = (e as Error).message;
      if (/upstream_blocked|risk_shell|not_found/.test(msg)) throw e;
      errors.push(`小红书分享页：${msg}`);
    }
  }
  if (platform === 'douyin' && awemeId) {
    try {
      return await resolveDouyin(url, awemeId);
    } catch (e) {
      const msg = (e as Error).message;
      if (/upstream_blocked|risk_shell|not_found/.test(msg)) throw e;
      errors.push(`分享页：${msg}`);
    }
  }
  if (platform === 'douyin' && !awemeId) errors.push('链接里没有作品 id，先确认是作品链接而不是主页链接');
  try {
    return await resolveWithYtDlp(url, platform);
  } catch (e) {
    errors.push(`yt-dlp：${(e as Error).message}`);
  }
  try {
    const page = await resolveFromPage(url, platform);
    assertUsable(page);
    return page;
  } catch (e) {
    errors.push(`页面：${(e as Error).message}`);
  }
  throw new Error(`解析失败 · ${errors.join(' · ')}`);
}

/** 页面兜底最容易「假成功」：404 页也有 title/og:image。至少要拿到原片，或者看起来确实是作品页 */
const assertUsable = (media: ResolvedMedia) => {
  if (media.video_url) return;
  if (/不存在|不见了|已删除|删除|not found|page not found|404|error/i.test(media.title)) {
    throw new Error(`作品页返回的是「${media.title.slice(0, 30)}」，链接可能已删除或需要登录`);
  }
  if (!media.cover_url) throw new Error('页面里没有视频地址，也没有封面，无法确认是作品链接');
};
