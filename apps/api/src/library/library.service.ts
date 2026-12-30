import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { SourcesService } from '../sources/sources.service';
import { isRealTranscript } from '../sources/source-analysis.service';

const now = () => new Date().toISOString();

export type LibraryTaskType = 'import' | 'analysis' | 'render';
export type LibraryTaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export type LibraryItemType = 'video' | 'image' | 'article' | 'post' | 'other';

export interface LibraryItem {
  form?: string;
  kind?: string;
  platform?: string;
  author_info?: any;
  stats?: any;
  cover_asset?: any;
  image_count?: number;
  digest?: string | null;
  topics?: string[];
  completeness?: any;
  enrichable?: boolean;
  content?: any;
  id: string;
  title: string;
  url: string;
  source: string;
  type: LibraryItemType;
  author: string;
  cover: string;
  /** 库内精选（星标）旧字段名，兼容保留；新代码读 library_favorite */
  favorite: boolean;
  library_favorite: boolean;
  saved: boolean;
  saved_at: string | null;
  saved_from: string | null;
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
 * 素材库 = 当前工作台 sources 中 saved=1 的子集（选题池 = 全部 sources）。
 * library_favorite = 库内精选（星标，置顶排序 P1 再做）。
 *
 * 以前这里是进程级内存 Map，启动时还从全库抓了任意工作台的前 14 条语料，
 * 结果所有账号看到同一份列表、收藏/删除互相影响、导入落不到自己的台。
 * 现在列表/详情/精选/删除/导入全部按 workspace_id 查 sources 行，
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
    const form = ['card_note', 'rich_article', 'short_video', 'hotspot'].includes(r.form)
      ? r.form
      : (source === 'wechat' ? 'rich_article' : source === 'xiaohongshu' ? 'card_note' : 'short_video');
    const kind = ({ card_note: 'image', rich_article: 'article', short_video: 'video', hotspot: 'hot' } as Record<string, string>)[form];
    const num = (v: any) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const pos = (v: any) => { const n = num(v); return n != null && n > 0 ? n : null; };
    const authorInfo = {
      id: r.author_id || null,
      nickname: String(r.author ?? '').trim() || null,
      avatar_url: r.author_avatar_url || null,
      follower_count: pos(r.fans),
      verified: r.author_verified === null || r.author_verified === undefined ? null : Boolean(r.author_verified),
    };
    const stats = {
      likes: num(r.likes), collects: num(r.collects), comments: num(r.comments),
      shares: num(r.shares), plays: pos(r.plays), reads: num(r.reads), watch: num(r.watch),
    };
    let completeness: any = null;
    try { completeness = r.completeness_json ? JSON.parse(r.completeness_json) : null; } catch { completeness = null; }
    let topics: string[] = [];
    try { topics = r.topics_json ? JSON.parse(r.topics_json) : []; } catch { topics = []; }
    const coverAsset = hasCover
      ? { url: String(r.cover_url), proxy_url: `/api/workspaces/${ws}/library/${encodeURIComponent(id)}/cover`, width: null, height: null, ratio: null, expires_at: null, source: 'platform' }
      : null;
    const content = {
      id, platform: source, form, kind, source_id: String(r.aweme_id ?? ''), url,
      title: String(r.title ?? '').trim(), body: null, digest: r.digest ?? null, blocks: null,
      topics, cover: coverAsset, images: [], image_count: 0,
      video: r.video_url ? { url: r.video_url, width: null, height: null, ratio: null, expires_at: null, source: 'platform' } : null,
      duration_s: pos(r.duration), author: authorInfo, stats,
      published_at: r.published_at ?? null, fetched_at: r.created_at ?? null,
      completeness: completeness ?? { level: 'summary', missing: [] },
      enrichable: Boolean(url && completeness?.level !== 'full'
        && !['invalid_link', 'not_found'].includes(String(r.detail_status ?? ''))
        && (!r.detail_next_retry_at || String(r.detail_next_retry_at) <= new Date().toISOString())),
    };
    return {
      form, kind, platform: source, author_info: authorInfo, stats,
      cover_asset: coverAsset, image_count: 0, digest: r.digest ?? null, topics,
      completeness: content.completeness, enrichable: content.enrichable, content,
      id,
      title: String(r.title ?? '').trim().slice(0, 120) || this.titleFromUrl(url),
      url,
      source,
      type: (({ card_note: 'image', rich_article: 'article', short_video: 'video', hotspot: 'post' } as Record<string, LibraryItemType>)[form] ?? this.typeFromUrl(url, r.platform)),
      author: String(r.author ?? '').trim(),
      // 走本工作台的封面代理（服务端补 Referer 并缓存，浏览器不直连会过期的签名直链）
      cover: hasCover ? `/api/workspaces/${ws}/library/${encodeURIComponent(id)}/cover` : '',
      favorite: Number(r.library_favorite ?? 0) === 1,
      library_favorite: Number(r.library_favorite ?? 0) === 1,
      saved: Number(r.saved ?? 0) === 1,
      saved_at: r.saved_at ? String(r.saved_at) : null,
      saved_from: r.saved_from ? String(r.saved_from) : null,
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
    // 素材库只列 saved=1；默认按加入时间倒序（saved_at 空靠后），再按创建时间倒序
    const rows = this.db.all(
      `SELECT * FROM sources WHERE workspace_id=? AND saved=1
        ORDER BY (saved_at IS NULL OR saved_at='') ASC, saved_at DESC, created_at DESC`,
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

    // 排序以 SQL 的 saved_at DESC 为准（最近加入在前），这里不再二次打分重排
    let list = rows.map((r) => this.toItem(r, workspaceId));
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
          saved_from: 'import',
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

    // 统一详情与选题共用同一真源（sources.detailUnified），素材库只补正文抓取状态
    const unified = this.sources.detailUnified(workspaceId, sid) as any;
    return {
      ...item,
      ...unified,
      // 素材库旧字段兼容
      source: item.source,
      type: item.type,
      favorite: item.favorite,
      library_favorite: item.library_favorite,
      saved: item.saved,
      saved_at: item.saved_at,
      saved_from: item.saved_from,
      createdAt: item.createdAt,
      published_at: String(src?.published_at ?? ''),
      source_id: sid,
      fulltext,
      body: fulltext || null,
      text_source: textSource,
      text_note: note,
      chars: fulltext.length,
      excerpt: String(src?.digest ?? '').trim() || fulltext.replace(/\s+/g, ' ').trim().slice(0, 160),
      image_sources: images,
      images_source: images.length ? 'sources' : 'none',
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

  /** 是否被流水线/一稿多吃引用（content_threads）；表/列缺失时防御式返回 false */
  private isReferenced(workspaceId: string, id: string): boolean {
    try {
      const cols = (this.db.all('PRAGMA table_info(content_threads)') as any[])
        .map((c) => String(c.name));
      if (!cols.includes('source_id')) return false;
      const hasRepurpose = cols.includes('repurpose');
      const sql = 'SELECT 1 AS x FROM content_threads WHERE workspace_id=?'
        + ' AND (source_id=? OR id=?'
        + (hasRepurpose ? " OR instr(COALESCE(repurpose,''), ?) > 0" : '')
        + ') LIMIT 1';
      const args: any[] = [workspaceId, id, id];
      if (hasRepurpose) args.push('"source_id":"' + id + '"');
      return Boolean(this.db.get(sql, ...args));
    } catch {
      return false;
    }
  }

  remove(workspaceId: string, id: string) {
    this.rowOf(workspaceId, id);
    if (this.isReferenced(workspaceId, id)) {
      throw new ConflictException('已被流水线/一稿多吃引用，不能删除，可先移出素材库');
    }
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

  /** 批量真删除：逐条删，被引用/不存在的跳过并回明原因，不整批失败 */
  removeBatch(workspaceId: string, ids: string[]) {
    const unique = [...new Set((ids ?? []).map((x) => String(x ?? '').trim()).filter(Boolean))];
    const deleted: string[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];
    for (const id of unique) {
      try {
        this.remove(workspaceId, id);
        deleted.push(id);
      } catch (e: any) {
        skipped.push({ id, reason: String(e?.message ?? '删除失败') });
      }
    }
    return { ok: true, deleted, skipped };
  }
}
