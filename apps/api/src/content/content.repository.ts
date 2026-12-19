import { Injectable } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';

/**
 * 统一流水线内容仓库（docs/PIPELINE_REDESIGN.md §3/§4/§6）。
 *
 * 真相 = content_threads（一行 = 一条内容线的全部字段）+ 磁盘产物；
 * content_progress 是它的物化投影，由 recomputeProgress() 独占写入。
 *
 * 本仓库同时承担「兼容层」：把旧 7 张表（contents / production_jobs /
 * cover_projects / repurpose_outputs / publish_jobs / publish_job_items /
 * review_posts）的读写语义映射到两张新表，并还原旧行形状，让六个业务服务
 * 只需替换 SQL 调用、业务逻辑（计费/校验/回执）零改动。
 */

export type StageKey =
  | 'sources'
  | 'writing'
  | 'production'
  | 'cover'
  | 'repurpose'
  | 'distribute'
  | 'review';

export const ALL_STAGES: StageKey[] = [
  'sources', 'writing', 'production', 'cover', 'repurpose', 'distribute', 'review',
];

export const STAGE_LABEL: Record<StageKey, string> = {
  sources: '选题', writing: '成稿', production: '成片', cover: '封面',
  repurpose: '一稿多吃', distribute: '发布', review: '复盘',
};

export const STAGE_HREF: Record<StageKey, string> = {
  sources: '/sources', writing: '/writing', production: '/production',
  cover: '/cover', repurpose: '/repurpose', distribute: '/distribute', review: '/publish',
};

const uid = () => Math.random().toString(16).slice(2) + Date.now().toString(16);
const now = () => new Date().toISOString();

export interface ThreadRow {
  id: string;
  workspace_id: string;
  source_id: string;
  source_origin: string;
  parent_id: string;
  title: string;
  body: string;
  mode: string;
  revision: string;
  status: string;
  script: string;
  writing_variants: string;
  video: string;
  cover: string;
  repurpose: string;
  publish: string;
  review: string;
  archived_at: string;
  deleted_at: string;
  created_at: string;
  updated_at: string;
}

export interface ProgressRow {
  content_id: string;
  workspace_id: string;
  stage: StageKey;
  state: 'todo' | 'running' | 'failed' | 'done' | 'skipped';
  evidence: string;
  blocker: string;
  checks: string;
  job_id: string;
  skipped: number;
  stale: number;
  updated_at: string;
}

@Injectable()
export class ContentRepository {
  constructor(private readonly db: StorageService) {}

  // ---------------------------------------------------------------------------
  // 线程 CRUD
  // ---------------------------------------------------------------------------

  getThread(id: string): ThreadRow | undefined {
    return this.db.get<ThreadRow>('SELECT * FROM content_threads WHERE id = ?', id);
  }

  getThreadIn(workspaceId: string, id: string): ThreadRow | undefined {
    return this.db.get<ThreadRow>(
      'SELECT * FROM content_threads WHERE id = ? AND workspace_id = ?', id, workspaceId,
    );
  }

  listThreads(workspaceId: string, opts: { includeArchived?: boolean; includeTrash?: boolean; limit?: number } = {}): ThreadRow[] {
    const where = ['workspace_id = ?'];
    const params: any[] = [workspaceId];
    if (!opts.includeArchived) where.push("(archived_at = '' OR archived_at IS NULL)");
    if (!opts.includeTrash) where.push("(deleted_at = '' OR deleted_at IS NULL)");
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    return this.db.all<ThreadRow>(
      `SELECT * FROM content_threads WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ${limit}`,
      ...params,
    );
  }

  insertThread(row: Partial<ThreadRow> & { id: string; workspace_id: string }): ThreadRow {
    const ts = now();
    this.db.run(
      `INSERT INTO content_threads
        (id,workspace_id,source_id,source_origin,parent_id,title,body,mode,revision,status,script,
         writing_variants,video,cover,repurpose,publish,review,archived_at,deleted_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      row.id, row.workspace_id, row.source_id ?? '', row.source_origin ?? 'manual',
      row.parent_id ?? '', row.title ?? '', row.body ?? '', row.mode ?? 'original',
      row.revision ?? '', row.status ?? 'draft', row.script ?? '',
      row.writing_variants ?? '[]', row.video ?? '{}', row.cover ?? '{}',
      row.repurpose ?? '[]', row.publish ?? '{}', row.review ?? '[]',
      row.archived_at ?? '', row.deleted_at ?? '', row.created_at ?? ts, row.updated_at ?? ts,
    );
    this.recomputeProgress(row.id);
    return this.getThread(row.id)!;
  }

  patchThread(id: string, workspaceId: string | null, patch: Partial<ThreadRow>): void {
    const keys = Object.keys(patch).filter((k) => k !== 'id' && k !== 'workspace_id');
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    const params: any[] = keys.map((k) => (patch as any)[k]);
    params.push(now());
    let sql = `UPDATE content_threads SET ${sets}, updated_at = ? WHERE id = ?`;
    params.push(id);
    if (workspaceId) { sql += ' AND workspace_id = ?'; params.push(workspaceId); }
    this.db.run(sql, ...params);
    this.recomputeProgress(id);
  }

  /** 归档/还原/删除（软删） */
  setThreadFlags(id: string, workspaceId: string, flags: { archivedAt?: string; deletedAt?: string }): void {
    const patch: Partial<ThreadRow> = {};
    if (flags.archivedAt !== undefined) patch.archived_at = flags.archivedAt;
    if (flags.deletedAt !== undefined) patch.deleted_at = flags.deletedAt;
    this.patchThread(id, workspaceId, patch);
  }

  removeThread(id: string, workspaceId: string): void {
    this.db.run('DELETE FROM content_progress WHERE content_id = ? AND workspace_id = ?', id, workspaceId);
    this.db.run('DELETE FROM content_threads WHERE id = ? AND workspace_id = ?', id, workspaceId);
  }

  /**
   * 找/建一条线：写入侧统一入口。
   * 优先按 sourceId（内容 id / 素材 id）挂到已有线；否则按显式 threadId；再否则按 workspace 最近线；最后新建。
   */
  ensureThread(workspaceId: string, opts: { sourceId?: string; threadId?: string; title?: string; sourceOrigin?: string } = {}): string {
    const sourceId = String(opts.sourceId ?? '').trim();
    const threadId = String(opts.threadId ?? '').trim();
    if (threadId) {
      const t = this.db.get<ThreadRow>('SELECT id FROM content_threads WHERE id = ? AND workspace_id = ?', threadId, workspaceId);
      if (t) return t.id;
    }
    if (sourceId) {
      const t = this.db.get<ThreadRow>(
        'SELECT id FROM content_threads WHERE workspace_id = ? AND (id = ? OR source_id = ?) ORDER BY updated_at DESC LIMIT 1',
        workspaceId, sourceId, sourceId,
      );
      if (t) return t.id;
    }
    const id = threadId || sourceId || uid();
    this.insertThread({
      id, workspace_id: workspaceId,
      source_id: sourceId,
      source_origin: opts.sourceOrigin ?? (sourceId ? 'source' : 'manual'),
      title: opts.title ?? '',
    });
    return id;
  }

  // ---------------------------------------------------------------------------
  // JSON 列读写
  // ---------------------------------------------------------------------------

  readJson<T = any>(thread: ThreadRow, col: 'writing_variants' | 'video' | 'cover' | 'repurpose' | 'publish' | 'review'): T {
    try { return JSON.parse((thread as any)[col] || (col === 'repurpose' || col === 'review' || col === 'writing_variants' ? '[]' : '{}')); }
    catch { return ([] as any) as T; }
  }

  writeJson(id: string, workspaceId: string, col: 'writing_variants' | 'video' | 'cover' | 'repurpose' | 'publish' | 'review', value: any): void {
    this.patchThread(id, workspaceId, { [col]: JSON.stringify(value) } as any);
  }

  // ---------------------------------------------------------------------------
  // 兼容层：contents（→ content_threads 标量列 + writing_variants）
  // ---------------------------------------------------------------------------

  getContent(workspaceId: string, id: string): any | undefined {
    const t = this.getThreadIn(workspaceId, id);
    return t ? this.toContentRow(t) : undefined;
  }

  findContent(id: string, workspaceId?: string): any | undefined {
    const t = workspaceId ? this.getThreadIn(workspaceId, id) : this.getThread(id);
    return t ? this.toContentRow(t) : undefined;
  }

  listContents(workspaceId: string, limit = 100): any[] {
    return this.listThreads(workspaceId, { limit })
      .filter((t) => t.body || t.title || t.status !== 'draft')
      .map((t) => this.toContentRow(t));
  }

  /** 旧 contents 列表：还包含视频拆解出的「选题灵感」（mode='inspiration'），一并返回 */
  listAllContentRows(workspaceId: string, limit = 100): any[] {
    return this.listThreads(workspaceId, { limit }).map((t) => this.toContentRow(t));
  }

  insertContent(row: any): void {
    this.insertThread({
      id: row.id, workspace_id: row.workspace_id,
      title: row.title ?? '', body: row.body ?? '', mode: row.mode ?? 'original',
      status: row.status ?? 'draft', revision: row.revision ?? '',
      parent_id: row.parent_id ?? '', source_id: row.source_id ?? '',
      source_origin: row.source_id ? 'source' : 'manual',
      created_at: row.created_at, updated_at: row.updated_at,
    });
  }

  updateContent(id: string, patch: { title?: string; body?: string; status?: string; revision?: string }): void {
    const t = this.getThread(id);
    if (!t) return;
    const p: Partial<ThreadRow> = {};
    if (patch.title !== undefined) p.title = patch.title;
    if (patch.body !== undefined) p.body = patch.body;
    if (patch.status !== undefined) p.status = patch.status;
    if (patch.revision !== undefined) p.revision = patch.revision;
    this.patchThread(id, null, p);
  }

  contentBody(workspaceId: string, id: string): string | undefined {
    return this.getContent(workspaceId, id)?.body;
  }

  countContents(workspaceId: string): number {
    return this.db.get<{ n: number }>(
      "SELECT COUNT(*) n FROM content_threads WHERE workspace_id = ? AND (deleted_at = '' OR deleted_at IS NULL) AND (body <> '' OR title <> '')",
      workspaceId,
    )!.n;
  }

  private toContentRow(t: ThreadRow): any {
    return {
      id: t.id, workspace_id: t.workspace_id, title: t.title, body: t.body,
      mode: t.mode, status: t.status, revision: t.revision, parent_id: t.parent_id,
      source_id: t.source_id, created_at: t.created_at, updated_at: t.updated_at,
    };
  }

  // ---------------------------------------------------------------------------
  // 兼容层：production_jobs（→ content_threads.video + script）
  // video JSON 直接存旧 JobRow 全字段，保证还原无损
  // ---------------------------------------------------------------------------

  listProductionJobs(workspaceId: string, limit = 100): any[] {
    return this.listThreads(workspaceId, { limit })
      .map((t) => this.readJson<any>(t, 'video'))
      .filter((v: any) => v && v.id)
      .sort((a: any, b: any) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
      .slice(0, limit);
  }

  getProductionJob(workspaceId: string, id: string): any | undefined {
    // job id 可能等于 thread id，也可能存在 video JSON 里
    const direct = this.getThreadIn(workspaceId, id);
    if (direct) {
      const v = this.readJson<any>(direct, 'video');
      if (v?.id === id) return v;
    }
    const row = this.db.get<ThreadRow>(
      'SELECT * FROM content_threads WHERE workspace_id = ? AND video LIKE ? LIMIT 1',
      workspaceId, `%"id":"${id}"%`,
    );
    if (!row) return undefined;
    const v = this.readJson<any>(row, 'video');
    return v?.id === id ? v : undefined;
  }

  findProductionJob(id: string, workspaceId?: string): any | undefined {
    return workspaceId ? this.getProductionJob(workspaceId, id) : this.getProductionJobAnywhere(id);
  }

  private getProductionJobAnywhere(id: string): any | undefined {
    const direct = this.getThread(id);
    if (direct) {
      const v = this.readJson<any>(direct, 'video');
      if (v?.id === id) return v;
    }
    const row = this.db.get<ThreadRow>('SELECT * FROM content_threads WHERE video LIKE ? LIMIT 1', `%"id":"${id}"%`);
    if (!row) return undefined;
    const v = this.readJson<any>(row, 'video');
    return v?.id === id ? v : undefined;
  }

  insertProductionJob(row: any): void {
    const sourceId = String(row.source_id ?? '').trim();
    const threadId = this.ensureThread(row.workspace_id, { sourceId, threadId: row.id, title: row.title ?? '' });
    const t = this.getThread(threadId)!;
    const video = { ...row, id: row.id, workspace_id: row.workspace_id };
    const patch: Partial<ThreadRow> = { video: JSON.stringify(video), updated_at: row.created_at || now() };
    if (row.script) patch.script = row.script;
    if (row.title && !t.title) patch.title = row.title;
    this.patchThread(threadId, null, patch);
  }

  patchProductionJob(workspaceId: string, id: string, patch: Record<string, any>): void {
    const row = this.getProductionJob(workspaceId, id);
    if (!row) return;
    const threadId = this.threadIdOfVideo(workspaceId, id);
    if (!threadId) return;
    const merged = { ...row, ...patch, updated_at: now() };
    const tp: Partial<ThreadRow> = { video: JSON.stringify(merged) };
    if (merged.script !== undefined) tp.script = String(merged.script);
    this.patchThread(threadId, workspaceId, tp);
  }

  private threadIdOfVideo(workspaceId: string, jobId: string): string | undefined {
    const direct = this.getThreadIn(workspaceId, jobId);
    if (direct && this.readJson<any>(direct, 'video')?.id === jobId) return direct.id;
    const row = this.db.get<ThreadRow>(
      'SELECT * FROM content_threads WHERE workspace_id = ? AND video LIKE ? LIMIT 1',
      workspaceId, `%"id":"${jobId}"%`,
    );
    return row?.id;
  }

  removeProductionJob(workspaceId: string, id: string): void {
    const threadId = this.threadIdOfVideo(workspaceId, id);
    if (!threadId) return;
    this.patchThread(threadId, workspaceId, { video: '{}' });
  }

  staleProductionJobs(): Array<{ id: string; workspace_id: string; output_name: string }> {
    return this.listAllThreadsRaw()
      .map((t) => ({ t, v: this.readJson<any>(t, 'video') }))
      .filter(({ v }) => v?.id && (v.status === 'running' || v.status === 'queued'))
      .map(({ t, v }) => ({ id: v.id, workspace_id: t.workspace_id, output_name: v.output_name ?? '' }));
  }

  /** production video JSON 里某字段的引用计数（数字人/音色删除前拦引用） */
  countProductionBy(field: string, value: string): number {
    let n = 0;
    for (const t of this.listAllThreadsRaw()) {
      const v = this.readJson<any>(t, 'video');
      if (v?.id && String(v[field] ?? '') === String(value ?? '')) n += 1;
    }
    return n;
  }

  private listAllThreadsRaw(): ThreadRow[] {
    return this.db.all<ThreadRow>('SELECT * FROM content_threads');
  }

  /** 发布源解析：production 任务需 status=success */
  productionAsPublishSource(workspaceId: string, id: string): any | undefined {
    const job = this.getProductionJob(workspaceId, id);
    return job?.status === 'success' ? job : undefined;
  }

  // ---------------------------------------------------------------------------
  // 兼容层：cover_projects（→ content_threads.cover）
  // ---------------------------------------------------------------------------

  listCovers(workspaceId: string, limit = 30): any[] {
    return this.listThreads(workspaceId, { limit })
      .map((t) => ({ t, c: this.readJson<any>(t, 'cover') }))
      .filter(({ c }) => c?.id || (c?.images && c.images.length))
      .sort((a, b) => String(b.c.created_at ?? b.t.updated_at).localeCompare(String(a.c.created_at ?? a.t.updated_at)))
      .slice(0, limit)
      .map(({ t, c }) => ({ id: c.id || t.id, workspace_id: workspaceId, payload: JSON.stringify(c.payload ?? c.meta ?? {}), images: JSON.stringify(c.images ?? []), created_at: c.created_at ?? t.updated_at }));
  }

  insertCover(row: any): void {
    // 挂到已有内容线（cover job 的 content_id），避免用封面 project id 建孤立线；
    // 没有 content_id 时回退用 project id，兼容旧调用。
    const sourceId = String(row.content_id ?? row.source_id ?? '').trim();
    const threadId = this.ensureThread(row.workspace_id, { sourceId, threadId: row.id, title: row.title ?? '' });
    let payload: any = {};
    let images: any[] = [];
    try { payload = JSON.parse(row.payload || '{}'); } catch { /* ignore */ }
    try { images = JSON.parse(row.images || '[]'); } catch { /* ignore */ }
    const cover: any = {
      id: row.id, payload, images,
      created_at: row.created_at || now(),
    };
    // running/queued/failed 中间态由 cover.service 显式写入，供 calcCover 判进度
    if (row.status) cover.status = row.status;
    if (row.job_id) cover.job_id = row.job_id;
    if (row.error) cover.error = row.error;
    if (sourceId) cover.source_id = sourceId;
    this.writeJson(threadId, row.workspace_id, 'cover', cover);
  }

  /** 就地更新一条封面记录的中间态（running/success/failed），保持挂线不变 */
  updateCover(workspaceId: string | null, coverId: string, patch: Record<string, any>): void {
    const threads = workspaceId ? this.listThreads(workspaceId, { limit: 500 }) : this.listAllThreadsRaw();
    for (const t of threads) {
      const cover = this.readJson<any>(t, 'cover');
      if (cover?.id !== coverId) continue;
      Object.assign(cover, patch, { updated_at: now() });
      this.writeJson(t.id, t.workspace_id ?? workspaceId, 'cover', cover);
      return;
    }
  }

  // ---------------------------------------------------------------------------
  // 兼容层：repurpose_outputs（→ content_threads.repurpose[]）
  // ---------------------------------------------------------------------------

  listRepurpose(workspaceId: string, limit = 200): any[] {
    const out: any[] = [];
    for (const t of this.listThreads(workspaceId, { limit })) {
      for (const item of this.readJson<any[]>(t, 'repurpose')) {
        if (item?.id) out.push(item);
      }
    }
    return out.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))).slice(0, limit);
  }

  findRepurpose(id: string, workspaceId?: string): any | undefined {
    const threads = workspaceId ? this.listThreads(workspaceId, { limit: 200 }) : this.listAllThreadsRaw();
    for (const t of threads) {
      const item = this.readJson<any[]>(t, 'repurpose').find((r: any) => r.id === id);
      if (item) return item;
    }
    return undefined;
  }

  insertRepurpose(row: any): void {
    const threadId = this.ensureThread(row.workspace_id, { sourceId: row.content_id, threadId: row.id });
    const t = this.getThread(threadId)!;
    const items = this.readJson<any[]>(t, 'repurpose');
    if (!items.some((r: any) => r.id === row.id)) items.push(row);
    this.writeJson(threadId, row.workspace_id, 'repurpose', items);
  }

  updateRepurposeTheme(id: string, workspaceId: string, theme: string): void {
    for (const t of this.listThreads(workspaceId, { limit: 200 })) {
      const items = this.readJson<any[]>(t, 'repurpose');
      const item = items.find((r: any) => r.id === id);
      if (item) { item.theme = theme; this.writeJson(t.id, workspaceId, 'repurpose', items); return; }
    }
  }

  countRepurpose(workspaceId: string): number {
    let n = 0;
    for (const t of this.listThreads(workspaceId, { limit: 200 })) n += this.readJson<any[]>(t, 'repurpose').length;
    return n;
  }

  // ---------------------------------------------------------------------------
  // 兼容层：publish_jobs / publish_job_items（→ content_threads.publish.jobs[].platforms[]）
  // ---------------------------------------------------------------------------

  insertPublishJob(row: any, items: any[]): void {
    const sourceId = String(row.source_id ?? '').trim();
    const threadId = this.ensureThread(row.workspace_id, { sourceId, threadId: row.id });
    const t = this.getThread(threadId)!;
    const pub = this.readJson<any>(t, 'publish');
    pub.jobs = pub.jobs ?? [];
    if (!pub.jobs.some((j: any) => j.id === row.id)) {
      pub.jobs.push({ ...row, platforms: items });
    }
    this.writeJson(threadId, row.workspace_id, 'publish', pub);
  }

  private findPublishJob(workspaceId: string | undefined, jobId: string): { thread: ThreadRow; pub: any; job: any } | undefined {
    const threads = workspaceId ? this.listThreads(workspaceId, { limit: 200 }) : this.listAllThreadsRaw();
    for (const t of threads) {
      const pub = this.readJson<any>(t, 'publish');
      const job = (pub.jobs ?? []).find((j: any) => j.id === jobId);
      if (job) return { thread: t, pub, job };
    }
    return undefined;
  }

  getPublishJob(workspaceId: string, id: string): any | undefined {
    return this.findPublishJob(workspaceId, id)?.job;
  }

  updatePublishJob(workspaceId: string | null, id: string, patch: Record<string, any>): void {
    const found = this.findPublishJob(workspaceId ?? undefined, id);
    if (!found) return;
    Object.assign(found.job, patch, { updated_at: now() });
    this.writeJson(found.thread.id, found.thread.workspace_id, 'publish', found.pub);
  }

  /** P1：发布回执有 success 时，标记该线 distribute 已完成（auto_live 口径） */
  markDistributedByJob(workspaceId: string | null, jobId: string): void {
    const found = this.findPublishJob(workspaceId ?? undefined, jobId);
    if (!found) return;
    const pub = this.readJson<any>(found.thread, 'publish');
    const hasSuccess = (pub.jobs ?? []).some((j: any) =>
      ['success', 'done', 'partial'].includes(j.status) && (j.platforms ?? []).some((p: any) => p.status === 'success'));
    if (!hasSuccess) return;
    // 写回主表触发 recomputeProgress；distribute 判据只读 publish JSON，无需额外字段
    this.writeJson(found.thread.id, found.thread.workspace_id, 'publish', pub);
  }

  updatePublishItem(workspaceId: string, jobId: string, itemId: string, patch: Record<string, any>): void {
    const found = this.findPublishJob(workspaceId, jobId);
    if (!found) return;
    const item = (found.job.platforms ?? []).find((i: any) => i.id === itemId);
    if (item) { Object.assign(item, patch, { updated_at: now() }); this.writeJson(found.thread.id, workspaceId, 'publish', found.pub); }
  }

  publishItems(jobId: string, workspaceId?: string): any[] {
    const found = this.findPublishJob(workspaceId, jobId);
    return found?.job.platforms ?? [];
  }

  listPublishJobs(workspaceId: string, limit = 50): any[] {
    const out: any[] = [];
    for (const t of this.listThreads(workspaceId, { limit })) {
      for (const j of this.readJson<any>(t, 'publish').jobs ?? []) out.push(j);
    }
    return out.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))).slice(0, limit);
  }

  listPublishItemsByWorkspace(workspaceId: string): any[] {
    const out: any[] = [];
    for (const j of this.listPublishJobs(workspaceId, 200)) {
      for (const i of j.platforms ?? []) out.push(i);
    }
    return out;
  }

  coverCandidates(workspaceId: string, limit = 30): Array<{ payload: string; images: string }> {
    return this.listCovers(workspaceId, limit).map((c) => ({ payload: c.payload, images: c.images }));
  }

  // ---------------------------------------------------------------------------
  // 兼容层：review_posts（→ content_threads.review[]）
  // ---------------------------------------------------------------------------

  countReviews(accountId: string): number {
    let n = 0;
    for (const t of this.listAllThreadsRaw()) {
      n += this.readJson<any[]>(t, 'review').filter((r: any) => r.account_id === accountId).length;
    }
    return n;
  }

  removeReviewsByAccount(accountId: string): void {
    for (const t of this.listAllThreadsRaw()) {
      const items = this.readJson<any[]>(t, 'review');
      const kept = items.filter((r: any) => r.account_id !== accountId);
      if (kept.length !== items.length) this.writeJson(t.id, t.workspace_id, 'review', kept);
    }
  }

  /** 标题规范化：去空白/标点/大小写/全半角，用于「已发布作品」按标题挂线 */
  private normalizeTitle(title: string): string {
    return String(title ?? '')
      .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)) // 全角→半角
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]/gu, ''); // 去空白与标点/符号
  }

  /** 按标题在工作台内找一条内容线（精确匹配规范化标题，其次包含匹配） */
  findThreadByTitle(workspaceId: string, title: string): string | undefined {
    const needle = this.normalizeTitle(title);
    if (!needle) return undefined;
    // 排除「纯复盘孤立线」：这类线由未关联复盘自建（threadId === review.id 且 linked=false），
    // 若参与标题匹配，下一次导入同标题作品会误挂到上一次遗留的孤立线上（e2e 二次运行即触发）。
    const threads = this.listThreads(workspaceId, { limit: 500 }).filter((t) => {
      const reviews = this.readJson<any[]>(t, 'review');
      return !reviews.some((r) => r.linked === false && r.threadId === t.id);
    });
    const exact = threads.find((t) => this.normalizeTitle(t.title ?? '') === needle);
    if (exact) return exact.id;
    const contains = threads.find((t) => {
      const n = this.normalizeTitle(t.title ?? '');
      return n.length >= 4 && (n.includes(needle) || needle.includes(n));
    });
    return contains?.id;
  }

  insertReview(row: any): void {
    // 优先显式 threadId；否则按标题匹配已有线；都不中才用复盘 id 建孤立线（记 linked=false）
    let threadId = String(row.threadId ?? '').trim();
    let linked = true;
    if (!threadId && row.workspace_id && row.title) {
      threadId = this.findThreadByTitle(row.workspace_id, row.title) ?? '';
    }
    if (!threadId) {
      threadId = row.id;
      linked = false;
    }
    const stored = { ...row, linked, threadId };
    const t = this.getThread(threadId) ?? this.getThread(this.ensureThread(row.workspace_id, { threadId, title: row.title ?? '' }))!;
    const items = this.readJson<any[]>(t, 'review');
    if (!items.some((r: any) => r.id === row.id)) items.push(stored);
    this.writeJson(t.id, t.workspace_id ?? row.workspace_id, 'review', items);
  }

  /** 手动把一条复盘绑定到指定内容线 */
  moveReview(reviewId: string, toThreadId: string, workspaceId: string): boolean {
    let from: ThreadRow | undefined;
    for (const t of this.listAllThreadsRaw()) {
      if (this.readJson<any[]>(t, 'review').some((r: any) => r.id === reviewId)) { from = t; break; }
    }
    const target = this.getThread(toThreadId);
    if (!from || !target || from.id === target.id) return false;
    const items = this.readJson<any[]>(from, 'review');
    const moved = items.find((r: any) => r.id === reviewId);
    if (!moved) return false;
    moved.threadId = target.id;
    moved.linked = true;
    this.writeJson(from.id, from.workspace_id, 'review', items.filter((r: any) => r.id !== reviewId));
    const targetItems = this.readJson<any[]>(target, 'review');
    if (!targetItems.some((r: any) => r.id === reviewId)) targetItems.push(moved);
    this.writeJson(target.id, target.workspace_id, 'review', targetItems);
    return true;
  }

  listReviews(accountIds: string[]): any[] {
    const set = new Set(accountIds);
    const out: any[] = [];
    for (const t of this.listAllThreadsRaw()) {
      for (const r of this.readJson<any[]>(t, 'review')) {
        if (set.has(r.account_id)) out.push({ ...r, threadId: r.threadId ?? t.id, linked: r.linked ?? true });
      }
    }
    return out.sort((a, b) => String(b.published_at ?? '').localeCompare(String(a.published_at ?? '')));
  }

  // ---------------------------------------------------------------------------
  // 工作台清理/统计
  // ---------------------------------------------------------------------------

  deleteWorkspaceThreads(workspaceId: string): void {
    this.db.run('DELETE FROM content_progress WHERE workspace_id = ?', workspaceId);
    this.db.run('DELETE FROM content_threads WHERE workspace_id = ?', workspaceId);
  }

  countWorkspaceArtifacts(workspaceId: string): { contents: number; covers: number; repurposes: number } {
    return { contents: this.countContents(workspaceId), covers: this.listCovers(workspaceId, 200).length, repurposes: this.countRepurpose(workspaceId) };
  }

  // ---------------------------------------------------------------------------
  // progress：判据与投影
  // ---------------------------------------------------------------------------

  private fileExistsIn(workspaceId: string, dir: 'production' | 'publish', name: string): boolean {
    if (!name) return false;
    const base = path.resolve(__dirname, '../../data', dir, workspaceId);
    const f = path.join(base, path.basename(name));
    try { return fs.existsSync(f) && fs.statSync(f).isFile() && fs.statSync(f).size > 0; }
    catch { return false; }
  }

  /** 工作台开启的段集（缺键按开启，与前端 stageEnabled() 一致） */
  enabledStages(workspaceId: string): Set<StageKey> {
    let raw: Record<string, boolean> = {};
    try {
      const row = this.db.get<{ stage_enabled: string }>(
        'SELECT stage_enabled FROM workspace_settings WHERE workspace_id = ?', workspaceId,
      );
      if (row?.stage_enabled) raw = JSON.parse(row.stage_enabled);
    } catch { /* 老库没设置行，全部按开启 */ }
    return new Set(ALL_STAGES.filter((k) => raw[k] !== false));
  }

  /** 纯计算：按主表产物 + 磁盘文件算出一条线 7 段的期望进度行（不写库，供重算与漂移检测共用） */
  private expectedProgressRows(t: ThreadRow): ProgressRow[] {
    const enabled = this.enabledStages(t.workspace_id);
    const cells: Record<StageKey, ProgressRow> = {
      sources: this.calcSources(t),
      writing: this.calcWriting(t),
      production: this.calcProduction(t),
      cover: this.calcCover(t),
      repurpose: this.calcRepurpose(t),
      distribute: this.calcDistribute(t),
      review: this.calcReview(t),
    };
    return ALL_STAGES.map((key) => {
      const row = cells[key];
      // 工作台关闭的段：记 skipped 供对账，展示层过滤（§3.2）
      if (!enabled.has(key)) {
        row.state = 'skipped'; row.skipped = 1; row.evidence = ''; row.blocker = '';
      } else {
        // 可选段用户显式跳过：重算时保持 skipped，不被覆盖
        const prev = this.db.get<{ skipped: number }>(
          'SELECT skipped FROM content_progress WHERE content_id = ? AND stage = ?', t.id, key,
        );
        if (prev?.skipped && key === 'repurpose') { row.state = 'skipped'; row.skipped = 1; }
      }
      return row;
    });
  }

  /** 唯一判据入口：按主表产物 + 磁盘文件重算一条线的 7 段，写入 content_progress */
  recomputeProgress(contentId: string): void {
    const t = this.getThread(contentId);
    if (!t) return;
    for (const row of this.expectedProgressRows(t)) {
      this.db.run(
        `INSERT INTO content_progress (content_id,workspace_id,stage,state,evidence,blocker,checks,job_id,skipped,stale,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(content_id,stage) DO UPDATE SET
           state=excluded.state, evidence=excluded.evidence, blocker=excluded.blocker,
           checks=excluded.checks, job_id=excluded.job_id, skipped=excluded.skipped,
           stale=excluded.stale, updated_at=excluded.updated_at`,
        row.content_id, row.workspace_id, row.stage, row.state, row.evidence,
        row.blocker, row.checks, row.job_id, row.skipped, row.stale, row.updated_at,
      );
    }
  }

  /** 只读漂移检测：期望进度行 vs 现有 content_progress，不一致计数（P2-② 健康检查） */
  countProgressDrift(workspaceId?: string): number {
    const threads = workspaceId ? this.listThreads(workspaceId, { limit: 500, includeArchived: true, includeTrash: true }) : this.listAllThreadsRaw();
    let drift = 0;
    for (const t of threads) {
      const actual = new Map<string, ProgressRow>();
      for (const p of this.db.all<ProgressRow>('SELECT * FROM content_progress WHERE content_id = ?', t.id)) {
        actual.set(p.stage, p);
      }
      for (const expected of this.expectedProgressRows(t)) {
        const cur = actual.get(expected.stage);
        if (!cur || this.progressFingerprint(cur) !== this.progressFingerprint(expected)) drift += 1;
        if (cur) actual.delete(expected.stage);
      }
      drift += actual.size; // 多余的进度行也算漂移
    }
    return drift;
  }

  /**
   * 启动时/接口触发：全量对齐进度表。
   * 返回真正发生漂移并修复的条数（对比重算前后的 state/evidence/blocker/checks/job_id/skipped/stale），
   * 供 content_progress_drift 健康检查使用（P2-②：不再无条件 +1）。
   */
  reconcile(): { fixed: number; drift: number } {
    const before = new Map<string, string>();
    for (const p of this.db.all<ProgressRow>('SELECT * FROM content_progress')) {
      before.set(`${p.content_id}:${p.stage}`, this.progressFingerprint(p));
    }
    for (const t of this.listAllThreadsRaw()) this.recomputeProgress(t.id);
    let fixed = 0;
    for (const p of this.db.all<ProgressRow>('SELECT * FROM content_progress')) {
      const key = `${p.content_id}:${p.stage}`;
      if (before.get(key) !== this.progressFingerprint(p)) fixed += 1;
    }
    return { fixed, drift: fixed };
  }

  private progressFingerprint(p: ProgressRow): string {
    return [p.state, p.evidence, p.blocker, p.checks, p.job_id, p.skipped, p.stale].join('|');
  }

  getProgress(contentId: string): ProgressRow[] {
    return this.db.all<ProgressRow>('SELECT * FROM content_progress WHERE content_id = ?', contentId);
  }

  private baseRow(t: ThreadRow, stage: StageKey): ProgressRow {
    return {
      content_id: t.id, workspace_id: t.workspace_id, stage, state: 'todo',
      evidence: '', blocker: '', checks: '[]', job_id: '', skipped: 0, stale: 0, updated_at: now(),
    };
  }

  private calcSources(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'sources');
    const origin = String(t.source_origin ?? '');
    const src = String(t.source_id ?? '');
    const titleOk = !!String(t.title ?? '').trim();
    const originOk = origin === 'source' || origin === 'manual';
    const srcOk = !!src && (this.db.get('SELECT id FROM sources WHERE id = ?', src) !== undefined || src.startsWith('topic:'));
    const checks = [
      { label: '立项来源（素材/原创/改写）', ok: originOk },
      { label: '关联素材或选题', ok: srcOk },
      { label: '已有标题', ok: titleOk },
    ];
    r.checks = JSON.stringify(checks);
    if (originOk || srcOk || titleOk) {
      r.state = 'done';
      r.evidence = originOk ? (origin === 'source' ? '素材立项' : '原创/改写立项') : (srcOk ? '选题/素材立项' : '标题立项');
    } else {
      r.blocker = '还差：立项（选素材或写标题）';
    }
    return r;
  }

  private calcWriting(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'writing');
    const bodyLen = String(t.body ?? '').length;
    const final = t.status === 'final';
    const lenOk = bodyLen >= 20;
    r.checks = JSON.stringify([
      { label: '已定稿', ok: final },
      { label: '正文 ≥ 20 字', ok: lenOk },
    ]);
    if (final && lenOk) { r.state = 'done'; r.evidence = `定稿${t.revision ? ` ${t.revision}` : ''}`; }
    else if (bodyLen > 0) { r.state = 'todo'; r.blocker = '还是草稿，未定稿'; r.stale = 1; }
    else r.blocker = '还差：成稿';
    return r;
  }

  private calcProduction(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'production');
    const v = this.readJson<any>(t, 'video');
    if (!v || !v.status) { r.blocker = '还没有成片渲染任务'; return r; }
    r.job_id = String(v.job_id ?? v.id ?? '');
    const fileOk = this.fileExistsIn(t.workspace_id, 'production', String(v.output_name ?? ''));
    if (v.status === 'success' && fileOk) {
      r.state = 'done'; r.evidence = `成片 ${v.output_name}`; return r;
    }
    if (v.status === 'running' || v.status === 'queued') {
      r.state = 'running'; r.evidence = `渲染中 ${v.progress ?? 0}%`; return r;
    }
    if (v.last_failed?.output_name && this.fileExistsIn(t.workspace_id, 'production', v.last_failed.output_name)) {
      r.state = 'done'; r.stale = 1; r.evidence = `已有成片 ${v.last_failed.output_name}；最近一次重跑失败（${v.error ?? ''}）`; return r;
    }
    r.state = 'failed'; r.blocker = v.error && String(v.error).trim() ? String(v.error).slice(0, 120) : '渲染产物未落盘';
    return r;
  }

  private calcCover(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'cover');
    const c = this.readJson<any>(t, 'cover');
    const images: any[] = c?.images ?? [];
    const real = images.filter((im) => im && im.placeholder !== true && (im.file || im.url));
    const fileOk = real.some((im) => im.file ? this.fileExistsIn(t.workspace_id, 'publish', im.file) : !!im.url);
    r.checks = JSON.stringify([
      { label: '至少一张非占位图', ok: real.length > 0 },
      { label: '封面文件存在', ok: fileOk },
    ]);
    if (real.length && fileOk) { r.state = 'done'; r.evidence = `封面 ${real.length} 张`; }
    else if (['running', 'queued'].includes(c?.status)) { r.state = 'running'; r.evidence = '封面生成中'; }
    else if (c?.status === 'failed') { r.state = 'failed'; r.blocker = c.error || '封面生成失败'; }
    else if (images.length && !real.length) r.blocker = '封面仍是占位图，未实际生成';
    else r.blocker = '还差：封面';
    return r;
  }

  private calcRepurpose(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'repurpose');
    const items = this.readJson<any[]>(t, 'repurpose');
    if (items.length) { r.state = 'done'; r.evidence = `一稿多吃 ${items.length} 份`; }
    else r.blocker = '还差：一稿多吃（可跳过）';
    return r;
  }

  private calcDistribute(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'distribute');
    const pub = this.readJson<any>(t, 'publish');
    const jobs: any[] = pub?.jobs ?? [];
    // 真实回执 reportItems() 的 job.status 是 done/partial/sent/failed/pending，从不写 'success'；
    // 兼容旧数据里的 'success'，以「至少一个平台 success」为发布成功的唯一真相。
    const ok = jobs.some((j) => ['success', 'done', 'partial'].includes(j.status)
      && (j.platforms ?? []).some((p: any) => p.status === 'success'));
    const running = jobs.some((j) => j.status === 'running' || j.status === 'queued' || j.status === 'sent');
    if (ok) { r.state = 'done'; r.evidence = '已发布成功'; }
    else if (running) { r.state = 'running'; r.evidence = '发布中'; }
    else r.blocker = jobs.length ? '发布未成功' : '还差：发布';
    return r;
  }

  private calcReview(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'review');
    // 只统计真正关联到本线的复盘；孤立线（linked=false）不误算完成
    const items = this.readJson<any[]>(t, 'review').filter((x: any) => x.linked !== false);
    if (items.length) { r.state = 'done'; r.evidence = `复盘 ${items.length} 条`; }
    else r.blocker = '还差：复盘数据导入';
    return r;
  }

  // 供 pipeline service 用的 skip（可选段显式跳过）
  markSkipped(contentId: string, workspaceId: string, stage: StageKey, skipped: boolean): void {
    this.db.run(
      `UPDATE content_progress SET state=?, skipped=?, updated_at=? WHERE content_id=? AND workspace_id=? AND stage=?`,
      skipped ? 'skipped' : 'todo', skipped ? 1 : 0, now(), contentId, workspaceId, stage,
    );
    if (!skipped) this.recomputeProgress(contentId);
  }
}
