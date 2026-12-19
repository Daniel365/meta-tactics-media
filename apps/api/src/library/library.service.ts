import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { SourcesService } from '../sources/sources.service';
import { isRealTranscript } from '../sources/source-analysis.service';

const now = () => new Date().toISOString();

export type LibraryTaskType = 'import' | 'analysis' | 'render';
export type LibraryTaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export type LibraryItemType = 'video' | 'image' | 'article' | 'post' | 'other';

export interface LibraryItem {
  id: number;
  title: string;
  url: string;
  source: string;
  type: LibraryItemType;
  author: string;
  cover: string;
  favorite: boolean;
  createdAt: string;
  /** 真实语料行的 sources.id（TEXT 主键）：有值说明这条素材能反查到原视频，预览层可走视频情报 */
  source_id?: string;
  /** 原始封面直链：本地代理失败时的二级回退 */
  cover_source_url?: string;
  /** 是否接入了可播放的在线源：只有走上游稳定封面的作品才能实时重签播放 */
  video_ready?: boolean;
}

export interface LibraryTask {
  id: number;
  type: LibraryTaskType;
  name: string;
  status: LibraryTaskStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
  itemId?: number;
  error?: string;
}

@Injectable()
export class LibraryService implements OnModuleInit {
  private readonly logger = new Logger(LibraryService.name);
  private items = new Map<number, LibraryItem>();
  private taskMap = new Map<number, LibraryTask>();
  private itemSeq = 0;
  private taskSeq = 0;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly db: StorageService,
    /** 正文与配图的唯一归属在 sources；素材库只是它的一个视图 */
    private readonly sources: SourcesService,
  ) {}

  /**
   * 依赖 StorageService 的 onModuleInit 先把 sqlite 打开，
   * 构造函数里查库会拿到 undefined（Cannot read properties of undefined (reading 'prepare')）。
   */
  onModuleInit() {
    this.seed();
    this.seedFromCorpus();
  }

  /**
   * 从已采集语料补真实素材：素材库的封面只能来自真实资产，
   * 演示文案没有封面时卡片只能落占位色块。这里把 sources / video_intel 里
   * 已有真实封面的作品收进素材库，列表与预览就能直接出封面。
   */
  private seedFromCorpus() {
    if (!this.db?.db) return;
    const rows = this.db.all(
      `SELECT id, workspace_id, title, url, platform, author, cover_url, aweme_id, created_at FROM sources
       WHERE cover_url IS NOT NULL AND cover_url <> ''
       ORDER BY (cover_url LIKE '%/video-intel/cover/%') DESC, COALESCE(likes, 0) DESC
       LIMIT 14`,
    ) as any[];
    if (!rows.length) return;
    const seen = new Set([...this.items.values()].map((i) => i.url));
    for (const r of rows) {
      const url = String(r.url ?? '').trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const item: LibraryItem = {
        id: ++this.itemSeq,
        title: String(r.title ?? '').slice(0, 80) || this.titleFromUrl(url),
        url,
        source: this.sourceFromUrl(url) || String(r.platform ?? 'other'),
        author: String(r.author ?? ''),
        // 走素材库自己的封面代理（不挂工作台、跨台可读），
        // 直连上游签名直链在浏览器里会 401/过期
        cover: `/api/library/${r.id}/cover`,
        source_id: String(r.id),
        cover_source_url: String(r.cover_url ?? ''),
        video_ready: this.hasPlayableSource(r),
        type: this.typeFromUrl(url, r.platform),
        favorite: false,
        createdAt: String(r.created_at ?? now()),
      };
      this.items.set(item.id, item);
    }
  }

  /**
   * 能否在线播放：只有封面来自上游 `/video-intel/cover/:id` 的作品，
   * 播放时才能让上游按 aweme 实时重签 CDN 地址。Apify 采集的 douyinvod 直链
   * 带签名有效期，几小时后就 403，不能当作可播源，否则预览层必然报「无法播放」。
   */
  private hasPlayableSource(row: any): boolean {
    if (/\/video-intel\/cover\/\d+/.test(String(row?.cover_url ?? ''))) return true;
    const aweme = String(row?.aweme_id ?? '').trim();
    if (!aweme || !this.db?.db) return false;
    const hit = this.db.get(
      `SELECT 1 FROM video_intel WHERE aweme_id=? AND cover_url LIKE '%/video-intel/cover/%' LIMIT 1`,
      aweme,
    );
    return Boolean(hit);
  }

  /**
   * 导入/列表补封面：按 aweme_id 或原始 URL 在语料里找回真实封面。
   * 命中 sources 行时返回同源封面代理地址（浏览器可用），否则回退原始直链。
   */
  private resolveCover(url: string, awemeId?: string): { cover: string; sourceId?: string; coverSourceUrl: string } {
    const empty = { cover: '', coverSourceUrl: '' };
    if (!this.db?.db) return empty;
    const key = String(awemeId ?? '').trim() || (url.match(/\/video\/(\d{6,})/)?.[1] ?? '');
    if (key) {
      const hit = this.db.get(
        `SELECT id, cover_url FROM sources
         WHERE aweme_id=? AND cover_url IS NOT NULL AND cover_url<>'' LIMIT 1`,
        key,
      ) as any;
      if (hit?.cover_url) {
        return {
          cover: `/api/library/${hit.id}/cover`,
          sourceId: String(hit.id),
          coverSourceUrl: String(hit.cover_url),
        };
      }
      const intel = this.db.get(
        `SELECT cover_url FROM video_intel WHERE aweme_id=? AND cover_url IS NOT NULL AND cover_url<>'' LIMIT 1`,
        key,
      ) as any;
      if (intel?.cover_url) return { cover: '', coverSourceUrl: String(intel.cover_url) };
    }
    const byUrl = this.db.get(
      `SELECT id, cover_url FROM sources
       WHERE url=? AND cover_url IS NOT NULL AND cover_url<>'' LIMIT 1`,
      url,
    ) as any;
    if (byUrl?.cover_url) {
      return {
        cover: `/api/library/${byUrl.id}/cover`,
        sourceId: String(byUrl.id),
        coverSourceUrl: String(byUrl.cover_url),
      };
    }
    return empty;
  }

  private seed() {
    const DAY = 24 * 60 * 60 * 1000;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
    const samples = [
      { title: 'AI 自媒体工作台如何搭建内容流水线', url: 'https://www.douyin.com/video/7300000000000000001', source: 'douyin', author: '生产力观察', favorite: true, at: daysAgo(0) },
      { title: '小红书爆款封面的 6 个公式', url: 'https://www.xiaohongshu.com/explore/abc001', source: 'xiaohongshu', author: '设计生长', favorite: false, at: daysAgo(0) },
      { title: '从 0 到 1 搭建个人 IP 的内容矩阵', url: 'https://www.douyin.com/video/7300000000000000002', source: 'douyin', author: '内容实验室', favorite: true, at: daysAgo(1) },
      { title: '公众号长文选题的底层方法', url: 'https://mp.weixin.qq.com/s/demo001', source: 'wechat', author: '.write 研习社', favorite: false, at: daysAgo(3) },
      { title: '短视频脚本结构拆解：前 3 秒决定完播', url: 'https://www.bilibili.com/video/BV1xx411c7mD', source: 'bilibili', author: '镜头语言', favorite: false, at: daysAgo(9) },
      { title: 'YouTube Shorts 的封面与标题实验', url: 'https://www.youtube.com/watch?v=demo0001', source: 'youtube', author: 'Growth Lab', favorite: true, at: daysAgo(18) },
      { title: '一条 X Thread 如何拆成 10 条内容', url: 'https://x.com/demo/status/10001', source: 'x', author: 'Content Ops', favorite: false, at: daysAgo(42) },
    ];
    samples.forEach((s) => {
      const resolved = this.resolveCover(s.url);
      const item: LibraryItem = {
        id: ++this.itemSeq,
        title: s.title,
        url: s.url,
        source: s.source,
        author: s.author,
        cover: resolved.cover,
        source_id: resolved.sourceId,
        cover_source_url: resolved.coverSourceUrl,
        type: this.typeFromUrl(s.url, s.source),
        favorite: s.favorite,
        createdAt: s.at,
      };
      this.items.set(item.id, item);
    });
  }

  list(query: {
    q?: string;
    source?: string;
    type?: string;
    favorite?: string | boolean;
    range?: string;
    page?: string | number;
    pageSize?: string | number;
  }) {
    const q = String(query?.q ?? '').trim().toLowerCase();
    const sources = String(query?.source ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'all');
    const sourceSet = new Set(sources);
    const types = String(query?.type ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'all');
    const typeSet = new Set<LibraryItemType>(types as LibraryItemType[]);
    const fav = query?.favorite;
    const favoriteMode: 'all' | 'true' | 'false' =
      fav === true || fav === 'true' || fav === '1'
        ? 'true'
        : fav === false || fav === 'false' || fav === '0'
          ? 'false'
          : 'all';
    const rangeDays = query?.range === '7d' ? 7 : query?.range === '30d' ? 30 : 0;
    const rangeFrom = rangeDays ? Date.now() - rangeDays * 24 * 60 * 60 * 1000 : 0;
    const page = Math.max(1, Number(query?.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(query?.pageSize) || 12));

    // 排序：可播的真实素材 > 有封面 > 新。
    // 演示文案没有封面、签名直链作品不能播，都压在后面，首屏才不会全是色块或死链。
    const score = (i: LibraryItem) => (i.video_ready ? 2 : 0) + (i.cover ? 1 : 0);
    let list = [...this.items.values()].sort(
      (a, b) => score(b) - score(a) || b.createdAt.localeCompare(a.createdAt) || b.id - a.id,
    );
    if (q) list = list.filter((item) =>
      item.title.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q),
    );
    if (sourceSet.size) list = list.filter((item) => sourceSet.has(item.source));
    if (typeSet.size) list = list.filter((item) => typeSet.has(item.type));
    if (favoriteMode !== 'all') list = list.filter((item) => item.favorite === (favoriteMode === 'true'));
    if (rangeFrom) list = list.filter((item) => new Date(item.createdAt).getTime() >= rangeFrom);

    const total = list.length;
    return {
      items: list.slice((page - 1) * pageSize, page * pageSize),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 导入素材。
   *
   * covers 是资源模块解析出来的元信息（标题 / 封面直链 / 作者）：解析过的链接
   * 不该再显示成「导入作品 7300000…」这种文件名兜底标题，也不该只落个占位色块。
   * 没有对应解析结果时照旧走 resolveCover 反查语料封面。
   */
  async importUrls(urls: string[], covers: Array<{ url?: string; cover_url?: string; title?: string; author?: string }> = []) {
    const clean = [...new Set((urls ?? []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    if (!clean.length) throw new BadRequestException('urls 不能为空');
    const metaByUrl = new Map(
      (covers ?? []).map((c) => [String(c?.url ?? '').trim(), c] as const).filter(([k]) => k),
    );

    // 逐条走 sources 导入，拿一条真实语料行挂到素材上。
    //
    // 为什么现在要这么做：以前这里只调 resolveCover（按 URL 反查已有封面），
    // 导入的链接既没有 sources 行也没有正文，素材详情只能显示一个标题。
    // 公众号/小红书这类页面型链接的正文本来就该落在 sources.fulltext，
    // 让 importFromUrl 统一处理（它内部已经接了抖音/B站/网页三条解析路径），
    // 素材库就只是 sources 的一个视图，正文不用另存一份。
    const results: Array<{ taskId: number; itemId: number }> = [];
    for (const url of clean) {
      const meta = metaByUrl.get(url);
      let row: any = null;
      try {
        row = await this.sources.importFromUrl(this.defaultWorkspaceId(), url);
      } catch (e) {
        this.logger.warn(`素材导入解析失败，降级为纯链接: ${url.slice(0, 80)} · ${(e as Error).message}`);
      }
      const resolved = row ? { cover: `/api/library/${row.id}/cover`, sourceId: String(row.id), coverSourceUrl: String(row.cover_url ?? '') } : this.resolveCover(url);
      const parsedCover = String(meta?.cover_url ?? '').trim();
      const item: LibraryItem = {
        id: ++this.itemSeq,
        title: String(row?.title ?? meta?.title ?? '').trim().slice(0, 120) || this.titleFromUrl(url),
        url,
        source: this.sourceFromUrl(url),
        author: String(row?.author ?? meta?.author ?? '').trim(),
        cover: resolved.coverSourceUrl ? resolved.cover : '',
        source_id: resolved.sourceId,
        // 语料里找得到同源封面就用它（可代理），否则用解析出的原始直链
        cover_source_url: resolved.coverSourceUrl || parsedCover,
        type: this.typeFromUrl(url),
        favorite: false,
        createdAt: now(),
      };
      this.items.set(item.id, item);
      const task = this.createTask('import', `导入素材 · ${item.title}`, item.id);
      this.runMockTask(task.id, item.id);
      results.push({ taskId: task.id, itemId: item.id });
    }
    return { taskIds: results.map((r) => r.taskId), results };
  }

  /**
   * 素材库导入没有工作台上下文（路径不挂 /workspaces），
   * 但 sources 行必须有 workspace_id。取「最近一个有素材的工作台」当归属：
   * 用户是在自己的工作台里点「导入素材」，落回它才是对的；
   * 一个工作台都没有时退回空串，前端会把它显示成「其他来源」。
   */
  private defaultWorkspaceId(): string {
    try {
      const hit = this.db.get(
        'SELECT workspace_id FROM sources WHERE workspace_id IS NOT NULL AND workspace_id<>\'\' ORDER BY created_at DESC LIMIT 1',
      ) as any;
      if (hit?.workspace_id) return String(hit.workspace_id);
      const ws = this.db.get('SELECT id FROM workspaces ORDER BY created_at DESC LIMIT 1') as any;
      return String(ws?.id ?? '');
    } catch {
      return '';
    }
  }

  private createTask(type: LibraryTaskType, name: string, itemId?: number): LibraryTask {
    const ts = now();
    const task: LibraryTask = {
      id: ++this.taskSeq,
      type,
      name,
      status: 'queued',
      progress: 0,
      createdAt: ts,
      updatedAt: ts,
      itemId,
    };
    this.taskMap.set(task.id, task);
    return task;
  }

  private runMockTask(taskId: number, itemId: number) {
    const tick = () => {
      const task = this.taskMap.get(taskId);
      if (!task || task.status === 'cancelled') return;
      if (task.status === 'queued') {
        task.status = 'running';
        task.progress = 25;
      } else {
        task.progress = Math.min(100, task.progress + 25);
      }
      task.updatedAt = now();
      const item = this.items.get(itemId);
      if (item && task.progress >= 50 && item.title.startsWith('导入作品')) {
        item.title = this.titleFromUrl(item.url);
      }
      if (task.progress >= 100) {
        task.status = 'done';
        this.timers.delete(taskId);
        return;
      }
      this.timers.set(taskId, setTimeout(tick, 700));
    };
    this.timers.set(taskId, setTimeout(tick, 400));
  }

  private titleFromUrl(url: string) {
    try {
      const u = new URL(url);
      const last = u.pathname.split('/').filter(Boolean).pop() ?? '';
      return decodeURIComponent(last).slice(0, 60) || `导入作品 ${u.hostname}`;
    } catch {
      return `导入作品 ${url.slice(0, 40)}`;
    }
  }

  private sourceFromUrl(url: string) {
    const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
    if (host.includes('douyin')) return 'douyin';
    if (host.includes('xiaohongshu') || host.includes('xhslink')) return 'xiaohongshu';
    if (host.includes('weixin') || host.includes('wechat')) return 'wechat';
    if (host.includes('bilibili')) return 'bilibili';
    if (host.includes('youtube') || host.includes('youtu.be')) return 'youtube';
    if (host.includes('x.com') || host.includes('twitter')) return 'x';
    return 'other';
  }

  private typeFromUrl(url: string, fallbackSource?: string): LibraryItemType {
    const value = `${url} ${fallbackSource ?? ''}`.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|avif|svg)(\?|$)/.test(value)) return 'image';
    if (value.includes('weixin') || value.includes('mp.weixin') || /\/article\//.test(value)) return 'article';
    if (value.includes('douyin') || value.includes('bilibili') || value.includes('youtube') || value.includes('youtu.be')) return 'video';
    if (value.includes('xiaohongshu') || value.includes('xhslink') || value.includes('x.com') || value.includes('twitter')) return 'post';
    return 'other';
  }

  tasks() {
    return [...this.taskMap.values()].sort((a, b) => b.id - a.id);
  }

  /**
   * 素材详情：列表行 + 正文 + 配图。
   *
   * 为什么单独一条接口而不是塞进 list：正文可能上万字，列表一次拉 24 条会撑爆；
   * 配图要走代理（跨台可读、签名不过期），也需要一次拿全张数才能渲染缩略图条。
   *
   * 抓取策略：库里没有真正文、且类型是图文/文章时，按需去原站抓一次
   * （SourcesService.enrichWebArticle，自带 10 分钟冷却）。抓不到如实给 reason，
   * 前端显示「原站需登录」而不是空正文——绝不拿标题拼一段假正文顶上。
   */
  async detail(id: number) {
    const item = this.items.get(Number(id));
    if (!item) throw new NotFoundException('素材不存在');
    const sid = String(item.source_id ?? '').trim();
    const src = sid && this.db?.db ? (this.db.get('SELECT * FROM sources WHERE id=?', sid) as any) : null;

    let fulltext = String(src?.fulltext ?? '');
    let images = sid ? this.sources.imagesOf(sid) : [];
    let textSource: 'transcript' | 'page' | 'metadata' | 'none' = 'none';
    let note = '';

    // 纯演示条目（没有挂 sources 行）：没有正文可读，也不该去抓
    // ——它的 url 是编的示例地址，抓了只会拿到一个 404 页面
    if (!sid) note = '这条是演示素材，没有关联的原作正文。';

    const isArticleish = item.type === 'article' || item.type === 'post' || item.type === 'image';
    if (sid && !fulltext.trim() && isArticleish) {
      const got = await this.sources.enrichWebArticle(sid);
      fulltext = got.fulltext || '';
      images = got.images.length ? got.images : images;
      note = got.reason ?? '';
    } else if (fulltext.trim()) {
      // 元数据兜底（标题 + 作者 + 原链接）不是正文，如实标出来
      note = isRealTranscript(fulltext) ? '' : '这条只有标题与链接，正文未获取';
    }
    textSource = !fulltext.trim() ? 'none' : isRealTranscript(fulltext) ? 'page' : 'metadata';

    // 配图统一改写成稳定代理地址：原站直链在浏览器里会 403 / 过期
    const proxied = images.map((_, i) => (sid ? `/api/library/${sid}/img/${i}` : ''));

    return {
      ...item,
      published_at: String(src?.published_at ?? ''),
      source_id: sid || undefined,
      fulltext,
      text_source: textSource,
      text_note: note,
      chars: fulltext.length,
      excerpt: fulltext.replace(/\s+/g, ' ').trim().slice(0, 160),
      images: proxied.filter(Boolean),
      image_sources: images,
      images_source: images.length ? (src ? 'sources' : 'page') : 'none',
      stats: {
        likes: Number(src?.likes ?? NaN) || null,
        comments: src?.comments ?? null,
        collects: src?.collects ?? null,
        shares: src?.shares ?? null,
        plays: src?.plays ?? null,
      },
      author: String(src?.author ?? item.author ?? ''),
      fetched_at: new Date().toISOString(),
    };
  }

  toggleFavorite(id: number) {
    const item = this.items.get(id);
    if (!item) throw new NotFoundException('素材不存在');
    item.favorite = !item.favorite;
    return item;
  }

  cancelTask(id: number) {
    const task = this.taskMap.get(id);
    if (!task) throw new NotFoundException('任务不存在');
    if (task.status === 'done' || task.status === 'error' || task.status === 'cancelled') return task;
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
    task.status = 'cancelled';
    task.updatedAt = now();
    return task;
  }

  remove(id: number) {
    if (!this.items.delete(id)) throw new NotFoundException('素材不存在');
    for (const [taskId, task] of this.taskMap) {
      if (task.itemId === id && (task.status === 'queued' || task.status === 'running')) this.cancelTask(taskId);
    }
    return { ok: true, id };
  }
}
