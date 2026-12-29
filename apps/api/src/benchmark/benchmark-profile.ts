/** 自己添加粘贴识别（纯函数，无服务依赖，避免循环引用） */
export interface ParsedProfile {
  platform: string;
  author_id: string;
  profile_url: string;
  name_hint: string;
  recognized: string;
}

/**
 * 由平台 + 作者标识拼主页链接（发现博主「查看主页」用）。
 * 只认能确定是主页标识的形态：抖音 sec_uid（MS4wLjABAAAA…）、小红书 hex userId。
 * 抖音号/昵称/公众号标识拼不出公开主页，返回空串，前端置灰说明、不拿代表作冒充主页。
 */
export function profileUrlOf(platform: string, authorId: string): string {
  const id = String(authorId ?? '').trim();
  if (!id) return '';
  if (platform === 'douyin' && /^MS4wLjABAAAA/.test(id)) return `https://www.douyin.com/user/${encodeURIComponent(id)}`;
  if (platform === 'xiaohongshu' && /^[0-9a-f]{24,64}$/i.test(id)) return `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(id)}`;
  return '';
}

/**
 * 自己添加：粘贴主页链接 / 抖音号 / 小红书 userId / 公众号名，平台自动识别。
 * 短链（v.douyin / xhslink）无法在不抓取的情况下识别账号，明示报错不假装。
 * 公众号文章链接不是账号主页：只提取 __biz（有则）并明示。
 */
export function parseProfileInput(rawInput: string, platformHint = ''): ParsedProfile {
  const raw = String(rawInput ?? '').trim();
  const hint = String(platformHint ?? '').trim().toLowerCase();
  if (!raw) throw new Error('请粘贴账号主页链接、抖音号、小红书 userId 或公众号名');
  const urlMatch = raw.match(/https?:\/\/[^\s]+/);
  const url = urlMatch ? urlMatch[0].replace(/[，。；;]+$/, '') : '';
  if (url) {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error('链接格式无法识别，请粘贴完整主页链接'); }
    const host = u.hostname.toLowerCase();
    if (host.includes('douyin.com')) {
      const m = u.pathname.match(/\/user\/([^/?#]+)/);
      if (m) return { platform: 'douyin', author_id: decodeURIComponent(m[1]), profile_url: url, name_hint: '', recognized: '已识别抖音主页链接' };
      throw new Error('这是抖音作品/短链链接，识别不到账号；请粘贴抖音主页链接（/user/…）或抖音号');
    }
    if (host.includes('xiaohongshu.com') || host.includes('xhslink')) {
      const m = u.pathname.match(/\/user\/profile\/([^/?#]+)/);
      if (m) return { platform: 'xiaohongshu', author_id: decodeURIComponent(m[1]), profile_url: url, name_hint: '', recognized: '已识别小红书主页链接' };
      throw new Error('这是小红书笔记/短链链接，识别不到账号；请粘贴小红书主页链接（/user/profile/…）或 userId');
    }
    if (host.includes('mp.weixin.qq.com')) {
      const biz = u.searchParams.get('__biz') ?? '';
      if (biz) return { platform: 'wechat', author_id: biz, profile_url: '', name_hint: '', recognized: '已从公众号文章链接识别公众号标识（公众号只手动添加，不自动监控）' };
      throw new Error('这是公众号文章链接，识别不到公众号；请直接填公众号名称');
    }
    throw new Error('暂只支持抖音 / 小红书主页链接与公众号名称，这个链接识别不了');
  }
  // 裸 ID / 名称
  if (/^[0-9a-f]{24,64}$/i.test(raw) && hint !== 'douyin') {
    return { platform: 'xiaohongshu', author_id: raw, profile_url: `https://www.xiaohongshu.com/user/profile/${raw}`, name_hint: '', recognized: '已识别小红书 userId' };
  }
  if (/^MS4wLjABAAAA/.test(raw)) {
    return { platform: 'douyin', author_id: raw, profile_url: `https://www.douyin.com/user/${raw}`, name_hint: '', recognized: '已识别抖音账号标识' };
  }
  if (hint === 'douyin') return { platform: 'douyin', author_id: raw, profile_url: '', name_hint: raw, recognized: '按抖音号/昵称添加（作品靠既有采集同 ID/同名匹配）' };
  if (hint === 'xiaohongshu') return { platform: 'xiaohongshu', author_id: raw, profile_url: '', name_hint: raw, recognized: '按小红书 userId/昵称添加' };
  if (hint === 'wechat') return { platform: 'wechat', author_id: '', profile_url: '', name_hint: raw, recognized: '按公众号名称添加（只手动添加，不自动监控）' };
  throw new Error('识别不了这个账号：请粘贴主页链接，或先选平台再填抖音号 / 小红书 userId / 公众号名');
}

