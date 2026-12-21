import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { SourcesService } from '../sources/sources.service';
import { isRealTranscript } from '../sources/source-analysis.service';

const now = () => new Date().toISOString();

export type LibraryTaskType = 'import' | 'analysis' | 'render';
export type LibraryTaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export type LibraryItemType = 'video' | 'image' | 'article' | 'post' | 'other';

export interface LibraryItem {
  id: string;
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
  itemId?: string;
  workspaceId: string;
  error?: string;
}

/**
 * 素材库 = 当前工作台 sources 的视图。
 *
 * 以前这里是进程级内存 Map，启动时还从全库抓了任意工作台的前 14 条语料，
 * 结果所有账号看到同一份列表、收藏/删除互相影响、导入落不到自己的台。
 * 现在列表/详情/收藏/删除/导入全部按 workspace_id 查 sources 行，
 * 不再有内存态或跨台兜底；控制器挂在 /workspaces/:id 下由守卫校验成员归属。
 */
@Injectable()
export class LibraryService {
  private readonly logger = new Logger(LibraryService.name);
  /** 任务只记录本次进程里真实发生的导入结果，不再伪造延时进度 */
  private taskMap = new Map<number, LibraryTask>();
  private taskSeq = 0;

  constructor(
    private readonly db: StorageService,
    /** 正文与配图的唯一归属在 sources；素材库只是它的一个视图 */
    private readonly sources: SourcesService,
  ) {}

  /** sources 行 → 素材库卡片 */
  private toItem(r: any, workspaceId: string): LibraryItem {
    const id = String(r.id);
    const url = String(r.url ?? '').trim();
    const ws = encodeURIComponent(workspaceId);
    const platform = String(r.platform ?? '').trim();
    const fromUrl = url ? this.sourceFromUrl(url) : 'other';
    const source = fromUrl !== 'other'
      ? fromUrl
      : (platform && platform !== 'manual' ? platform : 'other');
    const hasCover = Boolean(String(r.cover_url ?? '').trim());
    return {
      id,
      title: String(r.title ?? '').trim().slice(0, 120) || this.titleFromUrl(url),
      url,
      source,
      type: this.typeFromUrl(url, r.platform),
      author: String(r.author ?? '').trim(),
      // 走本工作台的封面代理（服务端补 Referer 并缓存，浏览器不直连会过期的签名直链）
      cover: hasCover ? `/api/workspaces/${ws}/library/${encodeURIComponent(id)}/cover` : '',
      favorite: Number(r.library_favorite ?? 0) === 1,
      createdAt: String(r.created_at ?? now()),
      source_id: id,
      cover_source_url: String(r.cover_url ?? ''),
      video_ready: this.hasPlayableSource(r, workspaceId),
    };
  }

  /**
   * 能否在线播放：只要同工作台有对应的情报行或稳定上游封面，就能实时重签播放。
   * 查询限定 workspace_id，避免借别的账号的封面/直链把本条说成可播。
   */
  private hasPlayableSource(row: any, workspaceId: string): boolean {
    if (/\/video-intel\/cover\/\d+/.test(String(row?.cover_url ?? ''))) return true;
    const aweme = String(row?.aweme_id ?? '').trim();
    if (!aweme || !this.db?.db) return false;
    const hit = this.db.get(
      `SELECT 1 FROM video_intel
       WHERE workspace_id=? AND aweme_id=?
         AND (cover_url LIKE '%/video-intel/cover/%' OR length(COALESCE(video_url,'')) > 0)
       LIMIT 1`,
      workspaceId, aweme,
    );
    return Boolean(hit);
  }

  private rowOf(workspaceId: string, id: string): any {
    const row = this.db?.db
      ? (this.db.get('SELECT * FROM sources WHERE id=? AND workspace_id=?', id, workspaceId) as any)
      : null;
    if (!row) throw new NotFoundException('素材不存在');
    return row;
  }

  list(workspaceId: string, query: {
    q?: string;
    source?: string;
    type?: string;
    favorite?: string | boolean;
    range?: string;
    page?: string | number;
    pageSize?: string | number;
  }) {
    if (!this.db?.db) return { items: [], total: 0, page: 1, pageSize: 12 };
    const rows = this.db.all(
      'SELECT * FROM sources WHERE workspace_id=? ORDER BY created_at DESC',
      workspaceId,
    ) as any[];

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
    let list = rows.map((r) => this.toItem(r, workspaceId)).sort(
      (a, b) => score(b) - score(a) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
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
   * 导入直接写当前工作台的 sources 行（正文/配图也由 sources 统一持有），
   * 素材库随后从同一张表读出来，不再另建一份内存条目。
   */
  async importUrls(
    workspaceId: string,
    urls: string[],
    covers: Array<{ url?: string; cover_url?: string; title?: string; author?: string }> = [],
  ) {
    if (!String(workspaceId ?? '').trim()) throw new BadRequestException('缺少工作台');
    const clean = [...new Set((urls ?? []).map((u) => String(u ?? '').trim()).filter(Boolean))];
    if (!clean.length) throw new BadRequestException('urls 不能为空');
    const metaByUrl = new Map(
      (covers ?? []).map((c) => [String(c?.url ?? '').trim(), c] as const).filter(([k]) => k),
    );

    const results: Array<{ taskId: number; itemId: string }> = [];
    for (const url of clean) {
      const meta = metaByUrl.get(url);
      let row: any = null;
      try {
        row = await this.sources.importFromUrl(workspaceId, url);
      } catch (e) {
        this.logger.warn(`素材导入解析失败，降级为纯链接: ${url.slice(0, 80)} · ${(e as Error).message}`);
      }
      if (!row) {
        row = this.sources.create(workspaceId, {
          url,
          platform: this.sourceFromUrl(url),
          title: String(meta?.title ?? '').trim().slice(0, 120) || this.titleFromUrl(url),
          author: String(meta?.author ?? '').trim(),
          cover_url: String(meta?.cover_url ?? '').trim(),
          kind: 'work',
          saved: 1,
        });
      } else if (meta) {
        // 解析出的元信息补进 sources 行：只补缺失/占位项，不覆盖平台返回的有效值
        const patch: string[] = [];
        const args: any[] = [];
        const wantTitle = String(meta.title ?? '').trim().slice(0, 120);
        if (wantTitle && /^导入作品\s/.test(String(row.title ?? ''))) {
          patch.push('title=?'); args.push(wantTitle);
        }
        const wantAuthor = String(meta.author ?? '').trim();
        if (wantAuthor && (!row.author || ['本人导入', '平台用户'].includes(String(row.author)))) {
          patch.push('author=?'); args.push(wantAuthor);
        }
        const wantCover = String(meta.cover_url ?? '').trim();
        if (wantCover && !String(row.cover_url ?? '').trim()) {
          patch.push('cover_url=?'); args.push(wantCover);
        }
        if (patch.length) {
          try {
            this.db.run(`UPDATE sources SET ${patch.join(',')} WHERE id=? AND workspace_id=?`, ...args, row.id, workspaceId);
            row = this.rowOf(workspaceId, String(row.id));
          } catch (e) {
            this.logger.warn(`导入元信息回填失败(${row.id}): ${(e as Error).message}`);
          }
        }
      }
      const item = this.toItem(row, workspaceId);
      const task = this.createTask(workspaceId, 'import', `导入素材 · ${item.title}`, item.id, 'done', 100);
      results.push({ taskId: task.id, itemId: item.id });
    }
    return { taskIds: results.map((r) => r.taskId), results };
  }

  private createTask(
    workspaceId: string,
    type: LibraryTaskType,
    name: string,
    itemId?: string,
    status: LibraryTaskStatus = 'queued',
    progress = 0,
  ): LibraryTask {
    const ts = now();
    const task: LibraryTask = {
      id: ++this.taskSeq,
      type,
      name,
      status,
      progress,
      createdAt: ts,
      updatedAt: ts,
      itemId,
      workspaceId,
    };
    this.taskMap.set(task.id, task);
    return task;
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

  tasks(workspaceId: string) {
    return [...this.taskMap.values()]
      .filter((t) => t.workspaceId === workspaceId)
      .sort((a, b) => b.id - a.id);
  }

  /**
   * 素材详情：列表行 + 正文 + 配图。只查当前工作台的 sources 行。
   *
   * 抓取策略：库里没有真正文、且类型是图文/文章时，按需去原站抓一次
   * （SourcesService.enrichWebArticle，自带 10 分钟冷却）。抓不到如实给 reason，
   * 前端显示「原站需登录」而不是空正文——绝不拿标题拼一段假正文顶上。
   */
  async detail(workspaceId: string, id: string) {
    const src = this.rowOf(workspaceId, id);
    const item = this.toItem(src, workspaceId);
    const sid = String(src.id);
    const ws = encodeURIComponent(workspaceId);

    let fulltext = String(src?.fulltext ?? '');
    let images = this.sources.imagesOf(sid);
    let textSource: 'transcript' | 'page' | 'metadata' | 'none' = 'none';
    let note = '';

    const isArticleish = item.type === 'article' || item.type === 'post' || item.type === 'image';
    if (!fulltext.trim() && isArticleish) {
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
    const proxied = images.map((_, i) => `/api/workspaces/${ws}/library/${encodeURIComponent(sid)}/img/${i}`);

    return {
      ...item,
      published_at: String(src?.published_at ?? ''),
      source_id: sid,
      fulltext,
      text_source: textSource,
      text_note: note,
      chars: fulltext.length,
      excerpt: fulltext.replace(/\s+/g, ' ').trim().slice(0, 160),
      images: proxied,
      image_sources: images,
      images_source: images.length ? 'sources' : 'none',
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

  /** 配图代理：先校验素材行属于当前工作台，再按序号读配图表 */
  async image(workspaceId: string, sourceId: string, index: number) {
    this.rowOf(workspaceId, sourceId);
    return this.sources.imageBySourceId(sourceId, index);
  }

  toggleFavorite(workspaceId: string, id: string) {
    this.rowOf(workspaceId, id);
    this.db.run(
      `UPDATE sources SET library_favorite = CASE WHEN COALESCE(library_favorite,0)=1 THEN 0 ELSE 1 END
       WHERE id=? AND workspace_id=?`,
      id, workspaceId,
    );
    return this.toItem(this.rowOf(workspaceId, id), workspaceId);
  }

  cancelTask(workspaceId: string, id: number) {
    const task = this.taskMap.get(id);
    if (!task || task.workspaceId !== workspaceId) throw new NotFoundException('任务不存在');
    if (task.status === 'done' || task.status === 'error' || task.status === 'cancelled') return task;
    task.status = 'cancelled';
    task.updatedAt = now();
    return task;
  }

  remove(workspaceId: string, id: string) {
    this.rowOf(workspaceId, id);
    // 配图单独成表，没有外键级联；先删图再删素材行（均已校验归属）
    try { this.db.run('DELETE FROM source_images WHERE source_id=?', id); } catch { /* 配图表缺失时忽略 */ }
    this.db.run('DELETE FROM sources WHERE id=? AND workspace_id=?', id, workspaceId);
    for (const task of this.taskMap.values()) {
      if (task.workspaceId === workspaceId && task.itemId === id && (task.status === 'queued' || task.status === 'running')) {
        task.status = 'cancelled';
        task.updatedAt = now();
      }
    }
    return { ok: true, id };
  }
}
