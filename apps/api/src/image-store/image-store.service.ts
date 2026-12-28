import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { request } from '../common/net';

/**
 * 图片转存自有存储（防 mmbiz 等外链失效断图，参考神泉口径）：
 * - 手动回填确认、一稿多吃继承、公众号封面/配图入库时，把外链图拉回
 *   apps/api/data/images/，按内容 sha256 命名去重，对外只给稳定地址
 *   /api/images/<sha256>.<ext>（前台 /api 代理直达 3101）。
 * - 单篇上限 50 张、单图 10MB；超限/拉取失败/非图片一律保留原外链，
 *   不阻断整篇保存或生成。预览与报价阶段不调用本服务（不转存）。
 * - 原外链不丢：调用方把 original_url 与转存地址一起落库，可反查来源。
 * - SSRF 防护：只拉公网 http(s)，内网/回环/本地域名直接保留外链不拉取。
 */

export const IMAGE_TRANSFER_MAX_COUNT = 50;
export const IMAGE_TRANSFER_MAX_BYTES = 10 * 1024 * 1024;

export const STORED_IMAGE_RE = /^\/api\/images\/([a-f0-9]{64})\.(jpg|png|webp|gif|avif)$/;

export const isStoredImageUrl = (url: unknown): boolean =>
  STORED_IMAGE_RE.test(String(url ?? '').trim());

/** 内网/回环/本地主机名：转存拉取一律拒绝（防 SSRF 打本机与局域网服务） */
export function isPrivateHost(hostname: string): boolean {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (!host.includes('.') && !host.includes(':')) return true; // 无点主机名按内网处理
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

/** 可转存的外链：公网 http(s) 直链。已转存地址与内网地址都不算。 */
export function isTransferableImageUrl(url: unknown): boolean {
  const raw = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(raw) || isStoredImageUrl(raw)) return false;
  try {
    return !isPrivateHost(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** 文件头嗅探（平台常把 webp 标成 jpeg，按字节判断）；svg 不收（防脚本注入） */
export function sniffImageType(buf: Buffer): { ext: string; content_type: string } | null {
  if (!buf?.length) return null;
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return { ext: 'webp', content_type: 'image/webp' };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return { ext: 'jpg', content_type: 'image/jpeg' };
  if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG')
    return { ext: 'png', content_type: 'image/png' };
  if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF')
    return { ext: 'gif', content_type: 'image/gif' };
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp')
    return { ext: 'avif', content_type: 'image/avif' };
  return null;
}

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
};

/** 防盗链 Referer：与封面代理同一口径，mmbiz 必须带公众号来源才给图 */
function refererFor(url: string): string {
  if (/qpic\.cn|weixin|wechat/i.test(url)) return 'https://mp.weixin.qq.com/';
  if (/xhscdn|xiaohongshu/i.test(url)) return 'https://www.xiaohongshu.com/';
  if (/douyin|douyinpic|douyinvod|zjcdn/i.test(url)) return 'https://www.douyin.com/';
  if (/bilibili|hdslb/i.test(url)) return 'https://www.bilibili.com/';
  try { return new URL(url).origin + '/'; } catch { return ''; }
}

export interface ImageTransferResult {
  /** 原外链 -> 转存地址（只含成功与已转存的；不在 map 里的保留原外链） */
  map: Record<string, string>;
  transferred_count: number;
  kept_external_count: number;
  already_stored_count: number;
  total_count: number;
}

export type ImageFetchOne = (url: string, maxBytes: number) => Promise<Buffer>;

/**
 * 深拷贝并把结构里与原外链完全相等的字符串换成转存地址；
 * 带 url 字段的对象同时补 original_url 保留来源（已有不覆盖）。
 */
export function rewriteImageUrls<T>(value: T, map: Record<string, string>): T {
  if (typeof value === 'string') return (map[value] ?? value) as T;
  if (Array.isArray(value)) return value.map((v) => rewriteImageUrls(v, map)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      out[k] = rewriteImageUrls(v, map);
    }
    const rawUrl = (value as Record<string, any>).url;
    if (typeof rawUrl === 'string' && map[rawUrl] && map[rawUrl] !== rawUrl && !out.original_url) {
      out.original_url = rawUrl;
    }
    return out as T;
  }
  return value;
}

@Injectable()
export class ImageStoreService {
  private readonly logger = new Logger(ImageStoreService.name);
  readonly dir = path.resolve(__dirname, '../../data/images');

  /** 默认拉取：走 common/net（本机代理 CA 口径），content-length 超限先拒 */
  private async fetchOne(url: string, maxBytes: number): Promise<Buffer> {
    const res = await request(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        referer: refererFor(url),
      },
      timeoutMs: 15_000,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers['content-length'] ?? 0);
    if (declared > maxBytes) throw new Error(`图片过大 ${declared} 字节`);
    const buffer = await res.buffer();
    if (buffer.length > maxBytes) throw new Error(`图片过大 ${buffer.length} 字节`);
    return buffer;
  }

  /**
   * 批量转存：去重保序、并发 4、单篇上限与单图上限内逐张尝试。
   * 任何一张失败都只保留其原外链，整体永不抛错（不阻断保存/生成）。
   */
  async transfer(
    urls: Array<string | null | undefined>,
    opts: { max_count?: number; max_bytes?: number; fetch_one?: ImageFetchOne; dir?: string } = {},
  ): Promise<ImageTransferResult> {
    const maxCount = Math.max(0, opts.max_count ?? IMAGE_TRANSFER_MAX_COUNT);
    const maxBytes = Math.max(1, opts.max_bytes ?? IMAGE_TRANSFER_MAX_BYTES);
    const dir = opts.dir ?? this.dir;
    const fetchOne = opts.fetch_one ?? ((u: string, m: number) => this.fetchOne(u, m));

    const unique: string[] = [];
    const seen = new Set<string>();
    for (const u of urls ?? []) {
      const url = String(u ?? '').trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      unique.push(url);
    }

    const result: ImageTransferResult = {
      map: {}, transferred_count: 0, kept_external_count: 0,
      already_stored_count: 0, total_count: unique.length,
    };
    const queue: string[] = [];
    for (const url of unique) {
      if (isStoredImageUrl(url)) {
        result.map[url] = url;
        result.already_stored_count += 1;
      } else if (!isTransferableImageUrl(url) || queue.length >= maxCount) {
        result.kept_external_count += 1;
      } else {
        queue.push(url);
      }
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const url = queue[cursor++];
        try {
          const buffer = await fetchOne(url, maxBytes);
          if (buffer.length > maxBytes) throw new Error(`图片过大 ${buffer.length} 字节`);
          const type = sniffImageType(buffer);
          if (!type) throw new Error('不是有效图片');
          const name = `${createHash('sha256').update(buffer).digest('hex')}.${type.ext}`;
          const file = path.join(dir, name);
          if (!fs.existsSync(file)) {
            fs.mkdirSync(dir, { recursive: true });
            const tmp = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buffer);
            fs.renameSync(tmp, file);
          }
          result.map[url] = `/api/images/${name}`;
          result.transferred_count += 1;
        } catch (e: any) {
          result.kept_external_count += 1;
          let host = '';
          try { host = new URL(url).hostname; } catch { /* 忽略 */ }
          this.logger.warn(`图片转存失败保留外链 host=${host} reason=${String(e?.message ?? e).slice(0, 120)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
    return result;
  }

  /** 转存地址 -> 本地文件（控制器直链用）；名字不合规或文件不存在回 null */
  resolveStored(name: string): { file: string; content_type: string } | null {
    const m = String(name ?? '').match(/^([a-f0-9]{64})\.(jpg|png|webp|gif|avif)$/);
    if (!m) return null;
    const file = path.join(this.dir, `${m[1]}.${m[2]}`);
    if (!fs.existsSync(file)) return null;
    return { file, content_type: CONTENT_TYPE_BY_EXT[m[2]] };
  }
}
