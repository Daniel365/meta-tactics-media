import { Injectable, Optional } from '@nestjs/common';
import { DomainEventsService } from '../common/domain-events';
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
  constructor(
    private readonly db: StorageService,
    @Optional() private readonly events?: DomainEventsService,
  ) {}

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

  /**
   * 写动作自动加入素材库：流水线/一稿多吃/成稿/成片等按 source_id 取素材时，
   * 未在素材库的补 saved=1（saved_from='write_action'）；已在库不刷新时间/来源。
   * sourceId 不是 sources 行（如 content_id）时 UPDATE 自然无命中，防御式吞错。
   */
  markSourceSaved(workspaceId: string, sourceId: string): void {
    const sid = String(sourceId ?? '').trim();
    if (!sid || !workspaceId) return;
    try {
      this.db.run(
        "UPDATE sources SET saved=1, saved_at=?, saved_from='write_action'"
        + ' WHERE id=? AND workspace_id=? AND COALESCE(saved,0)=0',
        now(), sid, workspaceId,
      );
    } catch { /* sources 表/列未就绪时不阻断写动作 */ }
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
    if (row.source_id) this.markSourceSaved(row.workspace_id, row.source_id);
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
    // 流水线 completeSource/createFromHandoff 走 patchThread 写 source_id，同样自动加入
    if (patch.source_id) {
      const ws = workspaceId ?? this.getThread(id)?.workspace_id ?? '';
      this.markSourceSaved(ws, patch.source_id);
    }
  }

  /** 归档/还原/删除（软删） */
  setThreadFlags(id: string, workspaceId: string, flags: { archivedAt?: string; deletedAt?: string }): void {
    const patch: Partial<ThreadRow> = {};
    if (flags.archivedAt !== undefined) patch.archived_at = flags.archivedAt;
    if (flags.deletedAt !== undefined) patch.deleted_at = flags.deletedAt;
    this.patchThread(id, workspaceId, patch);
  }

  removeThread(id: string, workspaceId: string): void {
    this.ensureDraftTable();
    this.ensureVersionTable();
    this.db.run('DELETE FROM content_versions WHERE content_id = ? AND workspace_id = ?', id, workspaceId);
    this.db.run('DELETE FROM content_drafts WHERE content_id = ? AND workspace_id = ?', id, workspaceId);
    this.db.run('DELETE FROM content_progress WHERE content_id = ? AND workspace_id = ?', id, workspaceId);
    this.db.run('DELETE FROM content_threads WHERE id = ? AND workspace_id = ?', id, workspaceId);
  }

  // ---------------------------------------------------------------------------
  // 成稿草稿（跨设备同步，B5）
  // 现有 JSON 列（video/cover/publish…）都有各自语义，没有空闲列可借；
  // 单独一张小表：一行 = 一条线的成稿表单状态。建表走幂等 CREATE，
  // 首次读写时惰性执行，老库无需单独迁移脚本（storage SCHEMA 未改）。
  // ---------------------------------------------------------------------------

  private draftTableReady = false;

  private ensureDraftTable(): void {
    if (this.draftTableReady) return;
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS content_drafts (
         content_id   TEXT PRIMARY KEY,
         workspace_id TEXT NOT NULL,
         payload      TEXT NOT NULL DEFAULT '{}',
         updated_at   TEXT NOT NULL
       );
       CREATE INDEX IF NOT EXISTS idx_cd_ws ON content_drafts(workspace_id);`,
    );
    this.draftTableReady = true;
  }

  getWritingDraft(workspaceId: string, contentId: string): { payload: string; updated_at: string } | undefined {
    this.ensureDraftTable();
    return this.db.get<{ payload: string; updated_at: string }>(
      'SELECT payload, updated_at FROM content_drafts WHERE content_id = ? AND workspace_id = ?',
      contentId, workspaceId,
    );
  }

  /** 只接受不旧于已存版本的写入，避免离线旧设备上线后覆盖新草稿；返回落库后的行 */
  putWritingDraft(workspaceId: string, contentId: string, payload: string, updatedAt: string) {
    this.ensureDraftTable();
    this.db.run(
      `INSERT INTO content_drafts (content_id, workspace_id, payload, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(content_id) DO UPDATE SET
         workspace_id = excluded.workspace_id, payload = excluded.payload, updated_at = excluded.updated_at
       WHERE excluded.updated_at >= content_drafts.updated_at`,
      contentId, workspaceId, payload, updatedAt,
    );
    return this.getWritingDraft(workspaceId, contentId);
  }

  // ---------------------------------------------------------------------------
  // 稿件版本（#11 历史稿件版本语义）
  // 现状：content_threads 一行只有当前 title/body，revision 只是时间戳字符串，
  // 定稿/重新生成都直接覆盖，旧稿不留存——现有表承载不了版本列表，必须加表。
  // content_versions：一行 = 某条线在某次保存时的标题/正文快照。
  // 建表走幂等 CREATE 惰性执行（同 B5 content_drafts），并登记 storage SCHEMA。
  // 快照挂在仓库层 insertContent/updateContent：生成落库与定稿保存都经此，
  // writing.service 无需改动；标题+正文与上一版相同则不重复记。
  // ---------------------------------------------------------------------------

  private versionTableReady = false;

  private ensureVersionTable(): void {
    if (this.versionTableReady) return;
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS content_versions (
         id           TEXT PRIMARY KEY,
         content_id   TEXT NOT NULL,
         workspace_id TEXT NOT NULL,
         version_no   INTEGER NOT NULL,
         title        TEXT NOT NULL DEFAULT '',
         body         TEXT NOT NULL DEFAULT '',
         status       TEXT NOT NULL DEFAULT 'draft',
         label        TEXT NOT NULL DEFAULT '',
         created_at   TEXT NOT NULL
       );
       CREATE INDEX IF NOT EXISTS idx_cv_content ON content_versions(content_id, version_no DESC);
       CREATE INDEX IF NOT EXISTS idx_cv_ws ON content_versions(workspace_id);`,
    );
    this.versionTableReady = true;
  }

  /** 每条线保留的版本上限，超出删最旧，避免长稿反复定稿无限膨胀 */
  private static VERSION_KEEP = 50;

  /**
   * 记一版快照。正文为空不记（空线/纯标题立项不是稿件版本）；
   * 与最新一版标题+正文完全相同不记（重复点定稿、静默定稿不产生噪音版本）。
   * 返回落库的版本行（去重命中时返回已有最新版），未记返回 undefined。
   */
  recordContentVersion(
    workspaceId: string,
    contentId: string,
    snap: { title?: string; body?: string; status?: string; label?: string },
  ): any | undefined {
    const body = String(snap.body ?? '');
    if (!body.trim()) return undefined;
    this.ensureVersionTable();
    const latest = this.db.get<any>(
      'SELECT * FROM content_versions WHERE content_id = ? AND workspace_id = ? ORDER BY version_no DESC LIMIT 1',
      contentId, workspaceId,
    );
    const title = String(snap.title ?? '');
    if (latest && latest.title === title && latest.body === body) return latest;
    const versionNo = Number(latest?.version_no ?? 0) + 1;
    const row = {
      id: uid(), content_id: contentId, workspace_id: workspaceId,
      version_no: versionNo, title, body,
      status: String(snap.status ?? 'draft'),
      label: String(snap.label ?? ''),
      created_at: now(),
    };
    this.db.run(
      `INSERT INTO content_versions (id,content_id,workspace_id,version_no,title,body,status,label,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      row.id, row.content_id, row.workspace_id, row.version_no,
      row.title, row.body, row.status, row.label, row.created_at,
    );
    // 只保留最近 VERSION_KEEP 版
    this.db.run(
      `DELETE FROM content_versions WHERE content_id = ? AND workspace_id = ? AND version_no <= ?`,
      contentId, workspaceId, versionNo - ContentRepository.VERSION_KEEP,
    );
    return row;
  }

  /**
   * 本流水线版本列表（新→旧）。线不存在/不属于该工作台返回 undefined。
   * 补录：上线前已有的稿子没有版本行，或当前稿经 patchThread 等旁路改过
   * 与最新版不一致时，把当前稿补记一版，保证列表第一条就是「当前稿」、
   * 老稿子打开历史抽屉不至于空列表。补录幂等（recordContentVersion 去重）。
   */
  listContentVersions(workspaceId: string, contentId: string, limit = 50): any[] | undefined {
    const t = this.getThreadIn(workspaceId, contentId);
    if (!t) return undefined;
    this.ensureVersionTable();
    if (String(t.body ?? '').trim()) {
      this.recordContentVersion(workspaceId, contentId, {
        title: t.title, body: t.body, status: t.status,
        label: t.status === 'final' ? '定稿' : '当前稿',
      });
    }
    const n = Math.min(Math.max(limit, 1), ContentRepository.VERSION_KEEP);
    return this.db.all<any>(
      `SELECT * FROM content_versions WHERE content_id = ? AND workspace_id = ?
       ORDER BY version_no DESC LIMIT ${n}`,
      contentId, workspaceId,
    ).map((v) => ({
      ...v,
      chars: String(v.body ?? '').length,
      is_current: v.title === t.title && v.body === t.body,
    }));
  }

  /**
   * 找/建一条线：写入侧统一入口。
   * 优先按 sourceId（内容 id / 素材 id）挂到已有线；否则按显式 threadId；再否则按 workspace 最近线；最后新建。
   */
  /**
   * 新建一条空流水线线：无来源、无标题、source_origin 留空，calcSources 判未完成，停在「选题」段。
   * 供 /pipeline/create 使用；后续成稿/成片写入时按 content_id 复用同一条线。
   */
  createBlankThread(workspaceId: string, title = ''): string {
    const id = uid();
    this.insertThread({
      id, workspace_id: workspaceId,
      source_id: '', source_origin: '', title,
    });
    return id;
  }

  ensureThread(workspaceId: string, opts: { sourceId?: string; threadId?: string; title?: string; sourceOrigin?: string } = {}): string {
    const sourceId = String(opts.sourceId ?? '').trim();
    const threadId = String(opts.threadId ?? '').trim();
    // 复用已有线时也要自动加入（新建线由 insertThread 再兜一层，幂等不刷新）
    if (sourceId) this.markSourceSaved(workspaceId, sourceId);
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
    // 生成落库即记一版（#11），之后定稿/再生成各记一版，历史抽屉按线查
    this.recordContentVersion(row.workspace_id, row.id, {
      title: row.title ?? '', body: row.body ?? '',
      status: row.status ?? 'draft',
      label: row.status === 'final' ? '定稿' : '生成稿',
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
    // 定稿保存（saveRevision）与复用空线再生成都走这里：落库后按新值记一版。
    // 只改 status/revision、标题正文没变时 recordContentVersion 内部去重。
    const next = this.getThread(id);
    if (next) {
      this.recordContentVersion(next.workspace_id, id, {
        title: next.title, body: next.body, status: next.status,
        label: next.status === 'final' ? '定稿' : '生成稿',
      });
    }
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

  /**
   * 成片列表（兼容旧 production_jobs 读法）。
   * 不带 contentId：全工作台扫描（进度中心、账号弹窗等全局场景沿用）。
   * 带 contentId：只读该内容线的 video（含 runs 历史展开），供创作页「当前线产物区」使用。
   */
  listProductionJobs(workspaceId: string, limit = 100, contentId?: string): any[] {
    const t = contentId ? this.getThreadIn(workspaceId, contentId) : undefined;
    if (contentId) {
      if (!t) return [];
      const v = this.readJson<any>(t, 'video');
      return this.expandVideoRuns(v, t.id).sort((a: any, b: any) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    }
    return this.listThreads(workspaceId, { limit })
      .filter((t) => !t.deleted_at)
      .flatMap((t) => this.expandVideoRuns(this.readJson<any>(t, 'video'), t.id))
      .sort((a: any, b: any) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
      .slice(0, limit);
  }

  /**
   * video JSON → 展平任务列表。新形态：顶层=当前生效任务，runs[]=历史尝试（最近在前）；
   * 旧数据（只有顶层、无 runs）：当成单条 [顶层] 处理；顶层与 runs 同 id 时只取一条（以 runs 里的最新状态为准）。
   */
  private expandVideoRuns(v: any, threadId: string): any[] {
    if (!v || typeof v !== 'object') return [];
    const runs: any[] = Array.isArray(v.runs) ? v.runs.filter((r: any) => r?.id) : [];
    const id = String(v.id ?? '');
    const hasTop = !!id && (v.status || v.output_name || runs.length === 0);
    const { runs: _drop, ...top } = v;
    const out: any[] = [];
    // 顶层是完整 JobRow（含 avatar/script 等），runs 是精简历史：同 id 用「顶层 + run 最新状态」合并
    for (const r of runs) {
      if (hasTop && r.id === id) out.push({ ...top, ...r, content_id: threadId });
      else out.push(this.runAsJob(r, threadId));
    }
    if (hasTop && !runs.some((r) => r.id === id)) out.push({ ...top, content_id: threadId });
    return out.filter((x) => x && x.id);
  }

  /** runs[] 里的一条精简 run → 旧 JobRow 兼容形状（含 id/status/output_name/result 等） */
  private runAsJob(r: any, threadId: string): any {
    return {
      ...r,
      id: r.id,
      workspace_id: r.workspace_id,
      content_id: threadId,
      status: r.status,
      progress: Number(r.progress ?? (r.status === 'success' ? 100 : 0)),
      error: r.error ?? '',
      result: typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? null),
      created_at: r.created_at ?? '',
      updated_at: r.updated_at ?? r.created_at ?? '',
    };
  }

  /** 顶层 video JSON 规整为带 runs 的形态（顶层字段优先，runs 追加/合并当前条） */
  private withVideoRun(video: any, row: any): any {
    const next = { ...video, ...row, updated_at: row.updated_at ?? row.created_at ?? now() };
    delete next.runs;
    const prevRuns: any[] = Array.isArray(video?.runs) ? video.runs : [];
    const run = {
      id: next.id, status: next.status, progress: next.progress, output_name: next.output_name,
      srt_name: next.srt_name, error: next.error, result: next.result, ratio: next.ratio,
      resolution: next.resolution, model: next.model, voice: next.voice, title: next.title,
      duration: next.duration, created_at: next.created_at, updated_at: next.updated_at,
    };
    const idx = prevRuns.findIndex((r) => r.id === run.id);
    const runs = idx >= 0
      ? prevRuns.map((r, i) => (i === idx ? { ...r, ...run } : r))
      : [...prevRuns, run];
    runs.sort((a: any, b: any) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    next.runs = runs.slice(0, 20);
    return next;
  }

  getProductionJob(workspaceId: string, id: string): any | undefined {
    // job id 可能等于 thread id，也可能存在 video JSON 顶层或其 runs[] 历史里
    const direct = this.getThreadIn(workspaceId, id);
    if (direct) {
      const v = this.readJson<any>(direct, 'video');
      if (v?.id === id) return { ...v, content_id: v.content_id || direct.id };
    }
    const row = this.db.get<ThreadRow>(
      'SELECT * FROM content_threads WHERE workspace_id = ? AND video LIKE ? LIMIT 1',
      workspaceId, `%"id":"${id}"%`,
    );
    if (!row) return undefined;
    return this.pickVideoJob(this.readJson<any>(row, 'video'), id, row.id);
  }

  /** 在一个 video JSON 里找指定任务：顶层匹配返回顶层，否则找 runs[] 里的历史 run（展开成兼容 JobRow） */
  private pickVideoJob(v: any, id: string, threadId = ''): any | undefined {
    if (!v || typeof v !== 'object') return undefined;
    if (v.id === id) return { ...v, content_id: v.content_id || threadId };
    const run = Array.isArray(v.runs) ? v.runs.find((r: any) => r?.id === id) : undefined;
    if (!run) return undefined;
    const base = v.id ? this.runAsJob(v, threadId) : {};
    return { ...base, ...this.runAsJob(run, threadId) };
  }

  findProductionJob(id: string, workspaceId?: string): any | undefined {
    return workspaceId ? this.getProductionJob(workspaceId, id) : this.getProductionJobAnywhere(id);
  }

  private getProductionJobAnywhere(id: string): any | undefined {
    const direct = this.getThread(id);
    if (direct) {
      const v = this.readJson<any>(direct, 'video');
      if (v?.id === id) return { ...v, content_id: v.content_id || direct.id };
    }
    const row = this.db.get<ThreadRow>('SELECT * FROM content_threads WHERE video LIKE ? LIMIT 1', `%"id":"${id}"%`);
    if (!row) return undefined;
    return this.pickVideoJob(this.readJson<any>(row, 'video'), id, row.id);
  }

  insertProductionJob(row: any): void {
    const sourceId = String(row.source_id ?? '').trim();
    const threadId = this.ensureThread(row.workspace_id, { sourceId, threadId: row.id, title: row.title ?? '' });
    const t = this.getThread(threadId)!;
    const prev = this.readJson<any>(t, 'video');
    const video = this.withVideoRun(prev, {
      ...row, id: row.id, workspace_id: row.workspace_id, content_id: threadId,
    });
    const patch: Partial<ThreadRow> = { video: JSON.stringify(video), updated_at: row.created_at || now() };
    if (row.script) patch.script = row.script;
    if (row.title && !t.title) patch.title = row.title;
    this.patchThread(threadId, null, patch);
    this.events?.emit('job.updated', {
      jobId: row.id, workspaceId: row.workspace_id, kind: 'production',
      status: row.status ?? 'queued', stage: row.stage ?? '', progress: row.progress ?? 0,
      contentId: threadId, label: '成片',
    });
  }

  patchProductionJob(workspaceId: string, id: string, patch: Record<string, any>): void {
    const row = this.getProductionJob(workspaceId, id);
    if (!row) return;
    const threadId = this.threadIdOfVideo(workspaceId, id);
    if (!threadId) return;
    const t = this.getThread(threadId);
    const cur = t ? this.readJson<any>(t, 'video') : {};
    const merged = { ...row, ...patch, updated_at: now() };
    let video: any;
    if (cur?.id === id) {
      // 更新的是当前生效任务：顶层更新，runs[] 里同 id 同步
      video = this.withVideoRun(cur, merged);
    } else {
      // 更新的是历史 run：只改 runs[] 里那一条，顶层不动（不把旧任务抬成当前）
      const runs = (Array.isArray(cur?.runs) ? cur.runs : []).map((r: any) =>
        r.id === id ? { ...r, ...patch, updated_at: merged.updated_at } : r,
      );
      video = { ...cur, runs };
    }
    const tp: Partial<ThreadRow> = { video: JSON.stringify(video) };
    if (merged.script !== undefined) tp.script = String(merged.script);
    this.patchThread(threadId, workspaceId, tp);
    this.events?.emit('job.updated', {
      jobId: id, workspaceId, kind: 'production',
      status: merged.status ?? '', stage: merged.stage ?? '', progress: merged.progress ?? null,
      contentId: threadId, label: '成片',
    });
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
    const t = this.getThread(threadId);
    const cur = t ? this.readJson<any>(t, 'video') : {};
    const runs = (Array.isArray(cur?.runs) ? cur.runs : []).filter((r: any) => r.id !== id);
    // 顶层不是被删的这条：保留顶层，只把 runs 里的对应历史去掉
    if (cur?.id !== id) {
      if (runs.length || cur?.id) {
        this.patchThread(threadId, workspaceId, { video: JSON.stringify({ ...cur, runs }) });
      }
      return;
    }
    // 删的是当前生效任务：顶层回落到最近一条 success（没有则最近一条），无记录则清空
    const next = runs.find((r: any) => r.status === 'success') ?? runs[0];
    const video = next ? this.withVideoRun({ runs }, next) : {};
    this.patchThread(threadId, workspaceId, { video: JSON.stringify(video) });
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

  /**
   * 封面列表（兼容旧 cover_projects 读法，展平为按 run 的批次行）。
   * - 不带 contentId：全工作台扫描（发布取候选等全局场景沿用）；
   * - 带 contentId：只读该内容线的 cover（含 runs 历史，最多 20 次生成）。
   * 每行：{ id(project_id), run_id, workspace_id, content_id, payload, images, status, created_at }
   */
  listCovers(workspaceId: string, limit = 30, contentId?: string): any[] {
    if (contentId) {
      const t = this.getThreadIn(workspaceId, contentId);
      if (!t) return [];
      return this.expandCoverRuns(this.readJson<any>(t, 'cover'), t.id);
    }
    const rows: any[] = [];
    for (const t of this.listThreads(workspaceId, { limit: 200 })) {
      const c = this.readJson<any>(t, 'cover');
      if (!c || (!c.id && !(c.images && c.images.length) && !(c.runs && c.runs.length))) continue;
      rows.push(...this.expandCoverRuns(c, t.id));
    }
    rows.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    return rows.slice(0, limit);
  }

  /** cover JSON → 按 run 展平（新→旧）。旧数据（无 runs）把顶层对象当作单个 run。 */
  private expandCoverRuns(c: any, threadId: string): any[] {
    if (!c || typeof c !== 'object') return [];
    const out: any[] = [];
    const pushRun = (r: any, fallback: any = {}) => {
      const payload = r?.payload ?? fallback.payload ?? {};
      const images = Array.isArray(r?.images) ? r.images : (fallback.images ?? []);
      const projectId = String(r?.project_id ?? r?.id ?? fallback.id ?? threadId);
      const runId = String(r?.run_id ?? r?.id ?? projectId);
      out.push({
        id: projectId,
        run_id: runId,
        workspace_id: c.workspace_id ?? '',
        content_id: threadId,
        payload: JSON.stringify(payload),
        images: JSON.stringify(images),
        status: r?.status ?? fallback.status ?? '',
        error: r?.error ?? fallback.error ?? '',
        created_at: r?.created_at ?? fallback.created_at ?? '',
      });
    };
    const runs: any[] = Array.isArray(c.runs) ? c.runs : [];
    if (runs.length) {
      // 顶层是当前生效批次：同 id 的 run 用顶层覆盖（顶层字段最全）
      const topId = String(c.run_id ?? c.id ?? '');
      for (const r of runs) {
        const rid = String(r?.run_id ?? r?.id ?? '');
        pushRun(rid && rid === topId ? { ...r, ...c, run_id: rid } : r, c);
      }
      if (topId && !runs.some((r: any) => String(r?.run_id ?? r?.id ?? '') === topId)) {
        pushRun({ ...c, run_id: topId }, c);
      }
    } else if (c.id || (c.images && c.images.length)) {
      pushRun({ ...c, run_id: String(c.run_id ?? c.id ?? threadId) }, c);
    }
    return out.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))).slice(0, 20);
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
    const t = this.getThread(threadId)!;
    const prev = this.readJson<any>(t, 'cover');
    const nowTs = row.created_at || now();
    const cover: any = {
      id: row.id, run_id: row.id, payload, images,
      created_at: nowTs, updated_at: nowTs,
    };
    // running/queued/failed 中间态由 cover.service 显式写入，供 calcCover 判进度
    if (row.status) cover.status = row.status;
    if (row.job_id) cover.job_id = row.job_id;
    if (row.error) cover.error = row.error;
    if (sourceId) cover.source_id = sourceId;
    cover.content_id = threadId;
    // runs 历史：新批次插到最前，旧批次原样保留（不重排）
    const prevRuns: any[] = Array.isArray(prev?.runs) ? prev.runs : [];
    cover.runs = [this.coverRunOf(cover), ...prevRuns].slice(0, 20);
    this.writeJson(threadId, row.workspace_id, 'cover', cover);
  }

  private coverRunOf(cover: any): any {
    return {
      id: cover.id, run_id: cover.run_id ?? cover.id, status: cover.status ?? '',
      payload: cover.payload ?? {}, images: Array.isArray(cover.images) ? cover.images : [],
      job_id: cover.job_id, error: cover.error ?? '',
      created_at: cover.created_at ?? '', updated_at: cover.updated_at ?? cover.created_at ?? '',
    };
  }

  /** 就地更新一条封面记录（中间态/结果），同步更新顶层与 runs[] 里对应的 run */
  updateCover(workspaceId: string | null, coverId: string, patch: Record<string, any>): void {
    const threads = workspaceId ? this.listThreads(workspaceId, { limit: 500 }) : this.listAllThreadsRaw();
    for (const t of threads) {
      const cover = this.readJson<any>(t, 'cover');
      if (!cover || (cover?.id !== coverId && !(cover.runs ?? []).some((r: any) => r?.id === coverId))) continue;
      const ts = now();
      const prevRuns: any[] = Array.isArray(cover.runs) ? cover.runs : [];
      if (cover.id === coverId) {
        Object.assign(cover, patch, { updated_at: ts });
        const cur = this.coverRunOf(cover);
        const idx = prevRuns.findIndex((r) => r.id === coverId);
        cover.runs = idx >= 0 ? prevRuns.map((r, i) => (i === idx ? { ...r, ...cur } : r)) : [cur, ...prevRuns];
        cover.runs = cover.runs.slice(0, 20);
      } else {
        // 历史批次的回调（理论上不出现）：只更新 runs 里那条
        cover.runs = prevRuns.map((r) => (r.id === coverId ? { ...r, ...patch, updated_at: ts } : r));
      }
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
    const threadId = this.ensureThread(row.workspace_id, { sourceId: row.source_id || row.content_id, threadId: row.id, title: row.title ?? '' });
    const t = this.getThread(threadId)!;
    const items = this.readJson<any[]>(t, 'repurpose');
    const idx = items.findIndex((r: any) => r.id === row.id);
    // 同 id 重复插入视为 upsert（generating 占位 → 终态覆盖），不产生重复产物
    if (idx >= 0) items[idx] = { ...items[idx], ...row };
    else items.push(row);
    this.writeJson(threadId, row.workspace_id, 'repurpose', items);
  }

  /** 按 id 更新产物字段（工作台隔离）；找不到返回 false。 */
  updateRepurpose(id: string, workspaceId: string, patch: Record<string, any>): boolean {
    for (const t of this.listThreads(workspaceId, { limit: 200 })) {
      const items = this.readJson<any[]>(t, 'repurpose');
      const item = items.find((r: any) => r.id === id);
      if (item) {
        Object.assign(item, patch);
        this.writeJson(t.id, workspaceId, 'repurpose', items);
        return true;
      }
    }
    return false;
  }

  /** 按 id 删除产物（工作台隔离）；找不到返回 false。 */
  deleteRepurpose(id: string, workspaceId: string): boolean {
    for (const t of this.listThreads(workspaceId, { limit: 200 })) {
      const items = this.readJson<any[]>(t, 'repurpose');
      const idx = items.findIndex((r: any) => r.id === id);
      if (idx >= 0) {
        items.splice(idx, 1);
        this.writeJson(t.id, workspaceId, 'repurpose', items);
        return true;
      }
    }
    return false;
  }

  updateRepurposeTheme(id: string, workspaceId: string, theme: string): void {
    this.updateRepurpose(id, workspaceId, { theme });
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
    this.events?.emit('job.updated', {
      jobId: row.id, workspaceId: row.workspace_id, kind: 'publish',
      status: row.status ?? 'pending', contentId: threadId, label: '发布',
    });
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
    this.events?.emit('job.updated', {
      jobId: id, workspaceId: found.thread.workspace_id, kind: 'publish',
      status: found.job.status ?? '', contentId: found.thread.id, label: '发布',
    });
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
    this.ensureDraftTable();
    this.ensureVersionTable();
    this.db.run('DELETE FROM content_versions WHERE workspace_id = ?', workspaceId);
    this.db.run('DELETE FROM content_drafts WHERE workspace_id = ?', workspaceId);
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
    const before = new Map(
      this.db.all<ProgressRow>('SELECT * FROM content_progress WHERE content_id = ?', contentId)
        .map((p) => [p.stage, this.progressFingerprint(p)]),
    );
    const rows = this.expectedProgressRows(t);
    for (const row of rows) {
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
    // 只有真变化才推 pipeline:updated，避免每次重算刷屏
    const changedRows = rows.filter((r) => before.get(r.stage) !== this.progressFingerprint(r));
    if (changedRows.length) {
      this.events?.emit('pipeline.updated', {
        contentId, workspaceId: t.workspace_id,
        step: changedRows.map((r) => r.stage).join(','),
        status: changedRows.map((r) => r.state).join(','),
      });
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
    if (!v || (!v.status && !v.id)) { r.blocker = '还没有成片渲染任务'; return r; }
    const runs: any[] = [
      ...(Array.isArray(v.runs) ? v.runs : []),
      ...(v.id && !(v.runs ?? []).some((x: any) => x.id === v.id) ? [v] : []),
    ];
    const fileOk = (name: any) => this.fileExistsIn(t.workspace_id, 'production', String(name ?? ''));
    const topId = String(v.id ?? '');
    const success = runs.find((x: any) => x?.status === 'success' && fileOk(x.output_name));
    // 1) 当前生效任务成功且有文件 → done
    if (v.status === 'success' && fileOk(v.output_name)) {
      r.state = 'done'; r.job_id = String(v.job_id ?? v.id ?? ''); r.evidence = `成片 ${v.output_name}`; return r;
    }
    // 2) 当前任务仍在跑：running（不因旧成功误报；跑完再按成功/失败落判）
    if (v.status === 'running' || v.status === 'queued') {
      r.state = 'running'; r.job_id = String(v.job_id ?? v.id ?? ''); r.evidence = `渲染中 ${v.progress ?? 0}%`; return r;
    }
    // 3) 当前任务失败，但历史 / last_failed 里有成功产物 → done + stale（重跑不降级）
    const legacyOk = v.last_failed?.output_name ? fileOk(v.last_failed.output_name) : false;
    if (success) {
      r.state = 'done'; r.stale = 1; r.job_id = String(success.id ?? '');
      r.evidence = `已有成片 ${success.output_name}；最近一次重跑未成功${v.error ? `（${String(v.error).slice(0, 80)}）` : ''}`;
      return r;
    }
    if (legacyOk) {
      r.state = 'done'; r.stale = 1;
      r.evidence = `已有成片 ${v.last_failed.output_name}；最近一次重跑失败（${v.error ?? ''}）`;
      return r;
    }
    // 4) 失败且无旧产物
    r.job_id = String(v.job_id ?? v.id ?? '');
    r.state = 'failed'; r.blocker = v.error && String(v.error).trim() ? String(v.error).slice(0, 120) : '渲染产物未落盘';
    return r;
  }

  /** 封面批次里是否至少一张真实图（非占位且文件/URL 存在） */
  private coverHasRealImage(workspaceId: string, c: any): number {
    const images: any[] = Array.isArray(c?.images) ? c.images : [];
    const real = images.filter((im) => im && im.placeholder !== true && (im.file || im.url));
    const ok = real.filter((im) => im.file ? this.fileExistsIn(workspaceId, 'publish', im.file) : !!im.url);
    return ok.length;
  }

  private calcCover(t: ThreadRow): ProgressRow {
    const r = this.baseRow(t, 'cover');
    const c = this.readJson<any>(t, 'cover');
    const images: any[] = c?.images ?? [];
    const runs: any[] = Array.isArray(c?.runs) ? c.runs : [];
    const realCount = this.coverHasRealImage(t.workspace_id, c);
    const runOk = runs.find((x: any) => x?.status !== 'failed' && this.coverHasRealImage(t.workspace_id, x) > 0);
    const real = images.filter((im) => im && im.placeholder !== true && (im.file || im.url));
    r.checks = JSON.stringify([
      { label: '至少一张非占位图', ok: real.length > 0 || !!runOk },
      { label: '封面文件存在', ok: realCount > 0 },
    ]);
    // 1) 当前批次已有真实图 → done
    if (realCount > 0) { r.state = 'done'; r.evidence = `封面 ${realCount} 张`; return r; }
    // 2) 当前批次在跑 → running
    if (['running', 'queued'].includes(c?.status)) { r.state = 'running'; r.evidence = '封面生成中'; return r; }
    // 3) 当前批次失败，但历史有成功批次 → done + stale（不降级）
    if (runOk) {
      r.state = 'done'; r.stale = 1;
      r.evidence = `已有封面 ${this.coverHasRealImage(t.workspace_id, runOk)} 张；最近一次生成未成功${c?.error ? `（${String(c.error).slice(0, 80)}）` : ''}`;
      return r;
    }
    if (c?.status === 'failed') { r.state = 'failed'; r.blocker = c.error || '封面生成失败'; return r; }
    if (images.length && !real.length) r.blocker = '封面仍是占位图，未实际生成';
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
