import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Request, Response } from 'express';
import { request } from '../common/net';
import { StorageService } from '../storage/storage.service';
import { ResolvedFormat, ResolvedMedia, extractUrl, douyinSecUid, platformOf, resolveMedia, resolveProfile } from './resolvers';
import { CollectHub } from '../collect/collect-hub.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { ChannelHealth, CollectChannel, Platform, Scene } from '../collect/channel.contract';

const now = () => new Date().toISOString();
const uid = () => createHash('md5').update(`${Date.now()}-${Math.random()}`).digest('hex');

const FORMAT_LABEL: Record<string, string> = {
  douyin: '抖音', tiktok: 'TikTok', xiaohongshu: '小红书', bilibili: 'B站', kuaishou: '快手',
  weibo: '微博', youtube: 'YouTube', x: 'X', instagram: 'Instagram', other: '其他站点',
};

/** 下载任务：解析后立刻建，后台拉原片，前端轮询 status */
export interface ResourceTask {
  id: string;
  workspace_id: string | null;
  url: string;
  platform: string;
  title: string;
  author: string;
  cover_url: string;
  duration: number | null;
  aweme_id: string;
  /** 用户点的那一档（1080p / 720p …） */
  quality: string;
  video_url: string;
  file_path: string;
  bytes: number;
  status: 'queued' | 'running' | 'done' | 'error';
  progress: number;
  error: string;
  created_at: string;
  updated_at: string;
}

/**
 * 资源模块：把作品链接解析成无水印原片，下载到本机并管理下载记录。
 *
 * 为什么落到本机文件而不是只给直链：
 * 抖音 CDN 的 play 端点要带 Referer 与手机 UA，浏览器直连会 403，
 * 且签名地址几小时后就失效。落成本地文件后，预览、下载、再导入素材库都走自己的端点。
 */
@Injectable()
export class ResourcesService {
  private readonly logger = new Logger(ResourcesService.name);
  private dir: string;
  /** 解析结果短期缓存：同一个链接反复点「解析」不必重复打上游 */
  private cache = new Map<string, { at: number; data: ResolvedMedia }>();
  private inflight = new Set<string>();

  constructor(
    private readonly db: StorageService,
    private readonly hub: CollectHub,
    /* 解析/主页采集统一走 genesis-gateway（docs/COLLECT_GATEWAY_MIGRATION.md §5.4） */
    private readonly gateway: GatewayProxyService,
  ) {
    const base = process.env.DATABASE_PATH
      ? path.dirname(path.resolve(process.env.DATABASE_PATH))
      : path.resolve(__dirname, '../../data');
    this.dir = path.join(base, 'resources');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** 前端展示用的平台清单 */
  platforms() {
    return Object.entries(FORMAT_LABEL).map(([key, label]) => ({ key, label }));
  }

  /**
   * 可用通道：只保留 genesis_gateway。
   * 本地 resolvers（分享页 SSR / yt-dlp）在 collect() 里作为 resolvers_fallback 兜底，
   * gateway 不可用或端点暂不可用时自动降级到它。
   */
  private channels(): CollectChannel[] {
    return [this.gatewayChannel()];
  }

  /** 一次 gateway 调用：成功不改状态，失败标记通道不可用，CollectHub 才会降级到 resolvers_fallback */
  private gatewayChannel(): CollectChannel {
    const g = this.gateway;
    const health: ChannelHealth = {
      available: g.configured,
      reason: g.configured ? undefined : '未配置 GATEWAY_KEY',
      fatal: !g.configured,
    };
    const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        const out = await fn();
        health.available = true;
        health.fatal = false;
        health.reason = undefined;
        health.last_ok_at = new Date().toISOString();
        return out;
      } catch (e) {
        health.available = false;
        health.reason = `自建网关调用失败：${(e as Error).message}`;
        throw e;
      }
    };
    return {
      name: 'genesis_gateway',
      costPerCall: 0,
      // gateway /v1/collect/{url,profile} 目前覆盖的平台（§2.3）
      supports: [
        { platform: 'douyin', scenes: ['url', 'profile', 'download'] as Scene[] },
        { platform: 'xiaohongshu', scenes: ['url', 'profile', 'download'] as Scene[] },
        { platform: 'youtube', scenes: ['url', 'download'] as Scene[] },
      ],
      health: () => health,
      run: {
        url: (link: string) => guard(async () => [await this.mediaViaGateway(link)]),
        download: (link: string) => guard(() => this.mediaViaGateway(link)),
        profile: (platform: Platform, link: string) => guard(() => this.profileViaGateway(platform, link)),
      },
    };
  }

  /** gateway ContentItem → metadream ResolvedMedia（资源解析页/下载任务共用的形状） */
  private contentToMedia(c: any, fallbackUrl: string, fallbackPlatform: ResolvedMedia['platform']): ResolvedMedia {
    const m = Array.isArray(c?.media) ? c.media[0] : null;
    const stats = c?.stats ?? {};
    const mediaUrl = String(m?.url ?? '');
    const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const formats: ResolvedFormat[] = mediaUrl
      ? [{
        label: '原画',
        url: mediaUrl,
        ext: 'mp4',
        bytes: typeof m?.size_bytes === 'number' ? m.size_bytes : null,
        width: typeof m?.width === 'number' ? m.width : null,
        height: typeof m?.height === 'number' ? m.height : null,
        has_audio: true,
        via: 'genesis_gateway',
        playable: true,
      }]
      : [];
    return {
      url: String(c?.url ?? fallbackUrl),
      platform: fallbackPlatform,
      aweme_id: String(c?.id ?? ''),
      title: String(c?.title ?? '未命名作品'),
      author: String(c?.author?.nickname ?? ''),
      author_id: String(c?.author?.id ?? ''),
      cover_url: String(m?.cover_url ?? ''),
      duration: typeof m?.duration_s === 'number' ? m.duration_s : null,
      likes: num(stats.like),
      comments: num(stats.comment),
      collects: num(stats.collect),
      shares: num(stats.share),
      hashtags: Array.isArray(c?.topics) ? c.topics.map((t: any) => String(t?.name ?? '')).filter(Boolean) : [],
      video_url: mediaUrl,
      watermark_url: '',
      formats,
      resolver: 'genesis_gateway',
    };
  }

  private resolvePlatformName(platform: Platform): ResolvedMedia['platform'] {
    const map: Partial<Record<Platform, ResolvedMedia['platform']>> = {
      douyin: 'douyin', xiaohongshu: 'xiaohongshu', bilibili: 'bilibili', kuaishou: 'kuaishou',
      weibo: 'weibo', youtube: 'youtube', twitter: 'x', tiktok: 'tiktok', instagram: 'instagram',
    };
    return map[platform] ?? 'other';
  }

  /** 单条链接解析：gateway POST /v1/collect/url */
  private async mediaViaGateway(link: string): Promise<ResolvedMedia> {
    const r = await this.gateway.url(link);
    const item: any = (r.items ?? [])[0];
    if (!item) throw new Error('gateway 未返回作品数据');
    const p = platformOf(link);
    const resolvedPlatform = p === 'x' ? 'x' : p;
    return this.contentToMedia(item, link, resolvedPlatform);
  }

  /** 主页资料：gateway POST /v1/collect/profile */
  private async profileViaGateway(platform: Platform, link: string): Promise<any> {
    // gateway profile 需要账号 id：抖音取链接里的 sec_uid；其它平台退化为链接本身
    const id = platform === 'douyin'
      ? (douyinSecUid(link) || link)
      : (link.match(/\/(?:user|profile)\/([A-Za-z0-9_-]{6,})/)?.[1] ?? link);
    const p = await this.gateway.profile(platform, id);
    if (!p) throw new Error('gateway 未返回账号资料');
    const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    // gateway 的 profile 契约字段是 fans / works / avatar / signature，
    // 不是 video-intel 那套 follower_count / work_count / avatar_url / bio。
    // 之前只按后者读，结果粉丝/作品/头像/简介全变成 0 和空，看起来像「采集失败」。
    return {
      url: String(p.profile_url ?? p.url ?? link),
      platform: this.resolvePlatformName(platform),
      sec_uid: String(p.id ?? ''),
      unique_id: String(p.id ?? ''),
      nickname: String(p.nickname ?? ''),
      signature: String(p.signature ?? p.bio ?? ''),
      avatar_url: String(p.avatar_url ?? p.avatar ?? ''),
      follower_count: num(p.follower_count ?? p.fans),
      following_count: num(p.following_count ?? p.following),
      aweme_count: num(p.work_count ?? p.works ?? p.aweme_count),
      total_favorited: num(p.total_like ?? p.total_favorited),
      works_available: false,
      works_note: '账号资料已采集；作品列表请到「对标账号 · 已监控账号」按账号采集。',
      works: [],
      resolver: 'genesis_gateway',
      kind: 'profile',
    };
  }

  /**
   * 走统一采集层执行。
   *
   * resolvers_fallback 是内置兜底：gateway 不可用、未配置或端点暂不可用时，
   * 用本地分享页 SSR / yt-dlp 补最后一档。这样 CollectHub 的能力面声明不必
   * 为了「resolvers 其实能兜底」而撒谎。
   */
  private async collect<T>(
    url: string,
    scene: Scene,
    fallback: () => Promise<T>,
  ): Promise<T> {
    const platform = (platformOf(url) === 'x' ? 'twitter' : platformOf(url)) as Platform;
    const candidates: CollectChannel[] = [
      ...this.channels(),
      {
        name: 'resolvers_fallback',
        supports: [{ platform, scenes: [scene] }],
        costPerCall: 0,
        health: () => ({ available: true }),
        run: { [scene]: async () => [await fallback()] } as any,
      },
    ];
    const r = await this.hub.exec(candidates, platform, scene, async (ch) => {
      if (ch.name === 'resolvers_fallback') return fallback();
      if (scene === 'download') return (ch.run.download as any)(url);
      if (scene === 'profile') return (ch.run.profile as any)(platform, url);
      const list = await (ch.run.url as any)(url);
      return Array.isArray(list) ? list[0] : list;
    });
    return r.items as T;
  }

  async resolve(input: string, ws?: string) {
    const url = extractUrl(String(input ?? ''));
    if (!url) throw new BadRequestException('请粘贴作品链接');
    const hit = this.cache.get(url);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return { ...hit.data, cached: true };
    // 走统一采集层：直连优先（免费+无水印），抖音改版时自动降级到供应商
    const data = await this.collect(url, 'download', () => resolveMedia(url));
    this.cache.set(url, { at: Date.now(), data });
    // 解析记录落库：用户解析过的东西不该在刷新后消失
    try {
      this.db.run(
        `INSERT INTO resource_resolves (id,workspace_id,url,platform,title,author,cover_url,duration,video_url,payload,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), ws ?? null, data.url, data.platform, data.title, data.author, data.cover_url,
        data.duration, data.video_url, JSON.stringify(data), now(),
      );
    } catch (e) {
      this.logger.warn(`解析记录落库失败: ${(e as Error).message}`);
    }
    return { ...data, cached: false };
  }

  /**
   * 主页采集：抖音主页链接 → 账号资料 → 写进 video_intel_accounts。
   *
   * 为什么写这张表：对标账号 02（已监控账号作品与深度拆解）读的就是
   * `video_intel_accounts` + `video_intel`，AccountMonitorService 按
   * external_uid / url 里的 sec_uid 匹配作品。这里落同一张表，
   * 解析管理里采集的账号就会直接出现在对标账号里，不用维护第二套账号库。
   */
  async resolveProfile(input: string, ws?: string, monitor = true) {
    const url = extractUrl(String(input ?? ''));
    if (!url) throw new BadRequestException('请粘贴主页链接');
    // 主页同样走统一层：直连能拿抖音资料，其他平台交给供应商
    const info = await this.collect(url, 'profile', () => resolveProfile(url));
    let account: any = null;
    if (monitor && ws && info.sec_uid) {
      account = this.upsertMonitorAccount(ws, info);
    }
    try {
      this.db.run(
        `INSERT INTO resource_resolves (id,workspace_id,url,platform,title,author,cover_url,duration,video_url,payload,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), ws ?? null, info.url, info.platform, info.nickname, info.unique_id,
        info.avatar_url, null, '', JSON.stringify({ ...info, works: [] }), now(),
      );
    } catch (e) {
      this.logger.warn(`主页解析落库失败: ${(e as Error).message}`);
    }
    return { ...info, monitored: Boolean(account), account };
  }

  /** 已监控就更新资料，没监控就建一条；对标账号 02 立即能看到 */
  private upsertMonitorAccount(ws: string, info: any) {
    const existing = (this.db.get(
      `SELECT * FROM video_intel_accounts
        WHERE workspace_id=? AND (external_uid=? OR url LIKE ?)
        LIMIT 1`,
      ws, info.sec_uid, `%/user/${info.sec_uid}%`,
    ) ?? null) as any;
    const name = info.nickname || info.unique_id || info.sec_uid.slice(0, 12);
    if (existing) {
      this.db.run(
        'UPDATE video_intel_accounts SET name=?,url=?,external_uid=?,followers=?,last_fetched_at=? WHERE id=?',
        name, info.url, info.sec_uid, info.follower_count || existing.followers || 0, now(), existing.id,
      );
      return this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', existing.id);
    }
    const id = uid();
    this.db.run(
      'INSERT INTO video_intel_accounts (id,workspace_id,name,url,external_uid,followers,note,last_fetched_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, ws, name, info.url, info.sec_uid, info.follower_count || 0,
      '解析管理采集', now(), now(),
    );
    return this.db.get('SELECT * FROM video_intel_accounts WHERE id=?', id);
  }

  listResolves(ws: string | undefined, limit = 30) {
    const rows = (ws
      ? this.db.all('SELECT * FROM resource_resolves WHERE workspace_id=? ORDER BY created_at DESC LIMIT ?', ws, limit)
      : this.db.all('SELECT * FROM resource_resolves ORDER BY created_at DESC LIMIT ?', limit)) as any[];
    // 同一作品/主页可能被解析多次，历史里只留最新一条，避免「已下载」合并后重复铺满。
    // 作品按 aweme_id / url 去重，主页按 sec_uid / url 去重。
    const seen = new Set<string>();
    const deduped = rows.filter((r) => {
      let data: any = null;
      try { data = r.payload ? JSON.parse(r.payload) : null; } catch { /* payload 损坏当普通记录 */ }
      // 同一作品/主页不管被哪个 resolver 解析过，都按 platform+业务 id 合成一条。
      // rows 已按 created_at DESC 排，保留的是最新那条（gateway 资料最全）。
      const bizId = data?.aweme_id || data?.sec_uid || data?.id;
      const key = bizId ? `${r.platform}:${bizId}` : r.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // 已下载记录：按 url / aweme_id 匹配，让解析历史能标出「已下载」并直接在线预览。
    // 一个作品可能下载过多档，优先取最近一次成功的，没有成功记录就取最近一条。
    const dl = (ws
      ? this.db.all('SELECT id,url,aweme_id,status,quality,bytes,created_at FROM resource_downloads WHERE workspace_id=?', ws)
      : this.db.all('SELECT id,url,aweme_id,status,quality,bytes,created_at FROM resource_downloads')) as any[];
    const byUrl = new Map<string, any>();
    const byAweme = new Map<string, any>();
    for (const d of dl) {
      const rank = (x: any) => (x.status === 'done' ? 1 : 0) * 1e13 + new Date(x.created_at).getTime();
      for (const [map, key] of [[byUrl, d.url], [byAweme, d.aweme_id]] as [Map<string, any>, string][]) {
        if (!key) continue;
        const prev = map.get(key);
        if (!prev || rank(d) > rank(prev)) map.set(key, d);
      }
    }
    return deduped.map((r) => {
      const data = r.payload ? JSON.parse(r.payload) : null;
      const isProfile = data?.kind === 'profile' || data?.resolver === 'douyin_user_info';
      const download = byAweme.get(data?.aweme_id) ?? byUrl.get(r.url) ?? null;
      return {
        id: r.id,
        kind: isProfile ? 'profile' : 'video',
        url: r.url,
        platform: r.platform,
        title: r.title,
        author: r.author,
        cover_url: r.cover_url,
        duration: r.duration,
        created_at: r.created_at,
        // 主页记录给资料摘要，作品记录给可下载的清晰度档位
        profile: isProfile
          ? {
            nickname: data.nickname,
            unique_id: data.unique_id,
            sec_uid: data.sec_uid,
            signature: data.signature,
            follower_count: data.follower_count,
            aweme_count: data.aweme_count,
            total_favorited: data.total_favorited,
            works_available: data.works_available,
          }
          : null,
        formats: data?.formats ?? [],
        // 合并「已下载」：前端据此打「已下载」标 + 在线预览入口
        download,
        data,
      };
    });
  }

  /** 解析后挑一档下载：quality 对应 formats 里的 label */
  async startDownload(body: any, ws?: string) {
    const url = extractUrl(String(body?.url ?? ''));
    if (!url) throw new BadRequestException('url 不能为空');
    const id = uid();
    const quality = String(body?.quality ?? '').trim();
    const row: ResourceTask = {
      id,
      workspace_id: ws ?? null,
      url,
      platform: platformOf(url),
      title: String(body?.title ?? '').trim(),
      author: String(body?.author ?? '').trim(),
      cover_url: String(body?.cover_url ?? '').trim(),
      duration: Number(body?.duration) || null,
      aweme_id: String(body?.aweme_id ?? '').trim(),
      quality: quality || '原画',
      video_url: String(body?.video_url ?? '').trim(),
      file_path: '',
      bytes: 0,
      status: 'queued',
      progress: 0,
      error: '',
      created_at: now(),
      updated_at: now(),
    };
    this.saveTask(row);
    void this.runDownload(id, String(body?.video_url ?? ''), quality);
    return row;
  }

  private saveTask(t: ResourceTask) {
    t.updated_at = now();
    this.db.run(
      `INSERT INTO resource_downloads
        (id,workspace_id,url,platform,title,author,cover_url,duration,aweme_id,quality,video_url,file_path,bytes,status,progress,error,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
        title=excluded.title,author=excluded.author,cover_url=excluded.cover_url,duration=excluded.duration,
        aweme_id=excluded.aweme_id,quality=excluded.quality,video_url=excluded.video_url,file_path=excluded.file_path,
        bytes=excluded.bytes,status=excluded.status,progress=excluded.progress,error=excluded.error,updated_at=excluded.updated_at`,
      t.id, t.workspace_id, t.url, t.platform, t.title, t.author, t.cover_url, t.duration, t.aweme_id,
      t.quality, t.video_url, t.file_path, t.bytes, t.status, t.progress, t.error, t.created_at, t.updated_at,
    );
  }

  private rowToTask(r: any): ResourceTask {
    return {
      id: r.id,
      workspace_id: r.workspace_id,
      url: r.url,
      platform: r.platform,
      title: r.title,
      author: r.author,
      cover_url: r.cover_url,
      duration: r.duration,
      aweme_id: r.aweme_id,
      quality: r.quality,
      video_url: r.video_url,
      file_path: r.file_path,
      bytes: Number(r.bytes ?? 0),
      status: r.status,
      progress: Number(r.progress ?? 0),
      error: r.error,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  /**
   * 拉原片到本地。抖音 CDN 校验 Referer / UA，必须带手机 UA + douyin Referer；
   * 进度按 content-length 回写，前端能看到真实的百分比而不是假动画。
   */
  private async runDownload(id: string, url: string, quality: string) {
    const key = `${id}`;
    if (this.inflight.has(key)) return;
    this.inflight.add(key);
    const row = this.getTask(id);
    const upd = (patch: Partial<ResourceTask>) => {
      Object.assign(row, patch);
      this.saveTask(row);
    };
    try {
      if (!/^https?:\/\//.test(url)) throw new Error('没有可下载的地址，请先解析链接');
      upd({ status: 'running', progress: 1, error: '' });
      const platform = row.platform;
      const headers: Record<string, string> = {
        'user-agent': platform === 'douyin'
          ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
          : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: '*/*',
      };
      if (platform === 'douyin') headers.referer = 'https://www.douyin.com/';
      else if (platform === 'bilibili') headers.referer = 'https://www.bilibili.com/';
      else if (platform === 'xiaohongshu') headers.referer = 'https://www.xiaohongshu.com/';

      const res = await request(url, { headers, timeoutMs: 120_000 });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`上游返回 HTTP ${res.status}${body ? `：${body.slice(0, 120)}` : ''}`);
      }
      const ext = /mpegurl|m3u8/i.test(String(res.headers['content-type'] ?? '')) ? 'm3u8'
        : /audio\//i.test(String(res.headers['content-type'] ?? '')) ? 'm4a' : 'mp4';
      const total = Number(res.headers['content-length'] ?? 0) || 0;
      const safe = (String(row.title || row.aweme_id || 'video').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'video');
      const file = path.join(this.dir, `${row.id}-${safe}-${quality.replace(/\s+/g, '')}.${ext}`);
      const out = fs.createWriteStream(file);
      let received = 0;
      let lastTick = 0;
      await new Promise<void>((resolve, reject) => {
        res.body.on('data', (chunk: Buffer) => {
          received += chunk.length;
          const t = Date.now();
          if (t - lastTick > 500) {
            lastTick = t;
            upd({ progress: total ? Math.min(99, Math.round((received / total) * 100)) : Math.min(95, Math.round(received / (2 * 1024 * 1024))) });
          }
        });
        res.body.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        res.body.pipe(out);
      });
      const bytes = fs.statSync(file).size;
      if (!bytes) throw new Error('下载内容为空');
      upd({ status: 'done', progress: 100, bytes, file_path: file });
      // 封面签名会过期，跟着原片一起落盘；失败不影响下载结果
      await this.cacheCover(row.id, row.cover_url);
      this.logger.log(`资源下载完成 ${row.title || row.id} · ${(bytes / 1024 / 1024).toFixed(1)}MB → ${path.basename(file)}`);
    } catch (e) {
      upd({ status: 'error', error: (e as Error).message });
      this.logger.warn(`资源下载失败(${url.slice(0, 60)}): ${(e as Error).message}`);
    } finally {
      this.inflight.delete(key);
    }
  }

  private getTask(id: string): ResourceTask {
    const r = this.db.get('SELECT * FROM resource_downloads WHERE id=?', id);
    if (!r) throw new NotFoundException('下载任务不存在');
    return this.rowToTask(r);
  }

  list(ws: string | undefined, limit = 50) {
    const rows = (ws
      ? this.db.all('SELECT * FROM resource_downloads WHERE workspace_id=? ORDER BY created_at DESC LIMIT ?', ws, limit)
      : this.db.all('SELECT * FROM resource_downloads ORDER BY created_at DESC LIMIT ?', limit)) as any[];
    return rows.map((r) => {
      const task = this.rowToTask(r);
      // 封面签名会过期（douyinpic 带 x-expires）：下载成功时落了一份本地副本，
      // 列表优先走本地缓存，过期后才回退原始直链
      if (fs.existsSync(this.coverPath(task.id))) task.cover_url = `/api/resources/downloads/${task.id}/cover`;
      return task;
    });
  }

  /** 本地封面缓存路径 */
  private coverPath(id: string) {
    return path.join(this.dir, `${id}-cover.bin`);
  }

  /**
   * 下载成功后顺手存一份封面。
   * 抖音 CDN 的封面地址带签名有效期，几小时后浏览器再加载就是 401；
   * 原片既然已经落盘，封面也该跟着落盘，否则「已下载原片」列表会整片破图。
   */
  private async cacheCover(id: string, url: string) {
    if (!/^https?:\/\//.test(url)) return;
    try {
      const res = await request(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          referer: 'https://www.douyin.com/',
        },
        timeoutMs: 20_000,
      });
      if (!res.ok) return;
      const buf = await res.buffer();
      if (buf.length < 512) return;
      fs.writeFileSync(this.coverPath(id), buf);
    } catch (e) {
      this.logger.warn(`封面缓存失败(${url.slice(0, 50)}): ${(e as Error).message}`);
    }
  }

  /** 本地封面：先落盘的那份，没有就 404 让前端回退直链 */
  cover(id: string, res: Response) {
    const file = this.coverPath(id);
    if (!fs.existsSync(file)) throw new NotFoundException('该任务没有本地封面缓存');
    const buf = fs.readFileSync(file);
    const type = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png'
      : buf.subarray(0, 3).toString('latin1') === 'GIF' ? 'image/gif'
        : buf.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : 'image/jpeg';
    res.setHeader('content-type', type);
    res.setHeader('cache-control', 'public, max-age=604800');
    res.setHeader('content-length', String(buf.length));
    res.end(buf);
  }

  status(id: string) {
    return this.getTask(id);
  }

  remove(id: string) {
    const row = this.getTask(id);
    if (row.file_path) { try { fs.unlinkSync(row.file_path); } catch { /* 文件已不在 */ } }
    try { fs.unlinkSync(this.coverPath(id)); } catch { /* 没有封面缓存 */ }
    this.db.run('DELETE FROM resource_downloads WHERE id=?', id);
    return { ok: true, id };
  }

  /** 只删解析历史这一条记录，不动已下载文件和监控账号 */
  removeResolve(id: string) {
    this.db.run('DELETE FROM resource_resolves WHERE id=?', id);
    return { ok: true, id };
  }

  private fileOf(id: string): { row: ResourceTask; file: string } {
    const row = this.getTask(id);
    if (row.status !== 'done' || !row.file_path) throw new NotFoundException('该任务还没有可用的文件');
    let file = row.file_path;
    if (!fs.existsSync(file)) {
      // 项目从旧目录迁移过来后，库里 file_path 还指向老 absolute path（如
      // /Applications/MyMedia/project/...），文件本身已跟仓库搬到新目录。
      // 用 basename 在现 data/resources 下找一次，找到就地回写，避免每条记录都重扫。
      const moved = path.join(this.dir, path.basename(file));
      if (fs.existsSync(moved)) {
        file = moved;
        try { this.db.run('UPDATE resource_downloads SET file_path=? WHERE id=?', file, id); } catch { /* 回写失败不影响本次播放 */ }
      } else {
        throw new NotFoundException('本地文件已被清理，请重新下载');
      }
    }
    return { row, file };
  }

  /**
   * 内置播放：本地文件按 Range 分片回传。
   * 开放式 `bytes=0-` 收敛成定长分片（与视频情报的媒体透传同一策略），
   * 否则浏览器一上来要整段 8MB，首帧要等好几秒。
   */
  stream(id: string, req: Request, res: Response) {
    const { file } = this.fileOf(id);
    const ext = path.extname(file);
    if (ext === '.m3u8') throw new BadRequestException('该档是 HLS 分段流，请用「下载到本机」取回后再播放');
    const stat = fs.statSync(file);
    const raw = String(req.headers.range ?? '');
    const m = /^bytes=(\d+)-(\d*)$/.exec(raw.trim());
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] !== ''
      ? Math.min(Number(m[2]), stat.size - 1)
      : Math.min(start + 512 * 1024 - 1, stat.size - 1);
    if (start >= stat.size) {
      res.status(416).setHeader('content-range', `bytes */${stat.size}`);
      return res.end();
    }
    res.status(m ? 206 : 200);
    res.setHeader('content-type', ext === '.mp4' ? 'video/mp4' : ext === '.m4a' ? 'audio/mp4' : 'application/octet-stream');
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('content-length', String(end - start + 1));
    if (m) res.setHeader('content-range', `bytes ${start}-${end}/${stat.size}`);
    fs.createReadStream(file, { start, end }).pipe(res);
  }

  /** 下载到本机：浏览器另存为 */
  serve(id: string, res: Response) {
    const { row, file } = this.fileOf(id);
    const name = `${(row.title || row.aweme_id || 'video').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)}.${path.extname(file).replace('.', '') || 'mp4'}`;
    res.setHeader('content-type', path.extname(file) === '.mp4' ? 'video/mp4' : 'application/octet-stream');
    res.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.setHeader('content-length', String(fs.statSync(file).size));
    fs.createReadStream(file).pipe(res);
  }
}
