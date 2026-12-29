import { Injectable } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import {
  ALL_STAGES, ContentRepository, ProgressRow, STAGE_HREF, STAGE_LABEL, StageKey, ThreadRow,
} from '../content/content.repository';

/**
 * 统一流水线读接口（docs/PIPELINE_REDESIGN.md §4）。
 * 只读 content_threads + content_progress 两张表，不现场重算、不 join 旧表。
 * 写入口（focus/skip/archive/restore/reconcile）只改设置或投影，判据仍在 recomputeProgress。
 */

export interface StageCell {
  key: StageKey;
  state: ProgressRow['state'];
  evidence?: string;
  blocker?: string;
  checks?: Array<{ label: string; ok: boolean }>;
  jobId?: string;
  href?: string;
  warning?: boolean;
  skipped?: boolean;
  stale?: boolean;
}

export interface ThreadItem {
  threadId: string;
  contentId: string;
  title: string;
  updatedAt: string;
  status: 'ok' | 'warning' | 'error';
  stages: Partial<Record<StageKey, StageCell>>;
  currentStage: StageKey | null;
  currentLabel: string;
  isCurrentDone: boolean;
  currentState: ProgressRow['state'] | null;
  stepProgress: string;
  nextAction: string;
  nextLabel: string;
  nextHref: string;
  blocker?: string;
}

const NEXT_HINT: Record<StageKey, { action: string; label: string }> = {
  sources: { action: '还没立项，先选一份素材或写个标题。', label: '去选题' },
  writing: { action: '选题已定，下一步写成稿。', label: '去成稿' },
  production: { action: '稿子已定稿，下一步做成片。', label: '去做成片' },
  cover: { action: '成片完成，下一步做封面。', label: '去做封面' },
  repurpose: { action: '封面完成，下一步一稿多吃（可跳过）。', label: '去一稿多吃' },
  distribute: { action: '内容已备齐，下一步发布。', label: '去发布' },
  review: { action: '已发布，最后做复盘。', label: '去复盘' },
};

@Injectable()
export class PipelineService {
  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
  ) {}

  private parseJson(raw: string | null | undefined, fallback: any) {
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  }

  /** 工作台开启的段集：显式回传，前端按此渲染，杜绝 7/6 错位 */
  private enabledStages(workspaceId: string): StageKey[] {
    const set = this.content.enabledStages(workspaceId);
    return ALL_STAGES.filter((k) => set.has(k));
  }

  private focusId(workspaceId: string): string {
    const row = this.db.get<{ pipeline_focus: string }>(
      'SELECT pipeline_focus FROM workspace_settings WHERE workspace_id = ?', workspaceId,
    );
    return String(row?.pipeline_focus ?? '');
  }

  private stageCell(row: ProgressRow): StageCell {
    return {
      key: row.stage,
      state: row.state,
      evidence: row.evidence || undefined,
      blocker: row.blocker || undefined,
      checks: this.parseJson(row.checks, []),
      jobId: row.job_id || undefined,
      href: `${STAGE_HREF[row.stage]}?content=${row.content_id}&from=pipeline`,
      warning: !!row.stale,
      skipped: !!row.skipped,
      stale: !!row.stale,
    };
  }

  /** 只读拼装：不重算，把进度表行拼成 ThreadItem */
  private deriveThread(t: ThreadRow, progress: ProgressRow[], enabled: StageKey[]): ThreadItem {
    const byStage = new Map<StageKey, ProgressRow>();
    for (const p of progress) byStage.set(p.stage, p);
    const stages: Partial<Record<StageKey, StageCell>> = {};
    for (const k of enabled) {
      const row = byStage.get(k);
      stages[k] = row
        ? this.stageCell(row)
        : { key: k, state: 'todo', blocker: '尚无进度记录', href: `${STAGE_HREF[k]}?content=${t.id}&from=pipeline` };
    }
    const firstOpen = enabled.find((k) => !['done', 'skipped'].includes(stages[k]!.state)) ?? null;
    const current = firstOpen;
    const cur = current ? stages[current]! : null;
    const doneCount = enabled.filter((k) => stages[k]!.state === 'done').length;
    const activeCount = enabled.filter((k) => stages[k]!.state !== 'skipped').length;
    const nextHint = current ? NEXT_HINT[current] : null;
    const hasError = enabled.some((k) => stages[k]!.state === 'failed');
    const hasWarn = enabled.some((k) => stages[k]!.stale);
    return {
      threadId: t.id,
      contentId: t.id,
      title: t.title || '(无标题)',
      updatedAt: t.updated_at,
      status: hasError ? 'error' : hasWarn ? 'warning' : 'ok',
      stages,
      currentStage: current,
      currentLabel: current ? STAGE_LABEL[current] : '已完成',
      isCurrentDone: current ? cur!.state === 'done' : true,
      currentState: cur?.state ?? null,
      stepProgress: `${doneCount}/${activeCount}`,
      nextAction: current
        ? (cur!.state === 'failed' && cur!.blocker ? `这一步没完成：${cur!.blocker}` : nextHint!.action)
        : '全部完成 ✓ 已进复盘',
      nextLabel: current ? (cur!.state === 'failed' ? `重试${STAGE_LABEL[current]}` : nextHint!.label) : '看复盘',
      nextHref: current
        ? `${STAGE_HREF[current]}?content=${t.id}&from=pipeline`
        : `${STAGE_HREF.review}?content=${t.id}&from=pipeline`,
      blocker: cur?.blocker,
    };
  }

  private itemsOf(workspaceId: string, threads: ThreadRow[]): ThreadItem[] {
    const enabled = this.enabledStages(workspaceId);
    if (!threads.length) return [];
    const ids = threads.map((t) => t.id);
    const placeholders = ids.map(() => '?').join(',');
    const progress = this.db.all<ProgressRow>(
      `SELECT * FROM content_progress WHERE content_id IN (${placeholders})`, ...ids,
    );
    const grouped = new Map<string, ProgressRow[]>();
    for (const p of progress) {
      if (!grouped.has(p.content_id)) grouped.set(p.content_id, []);
      grouped.get(p.content_id)!.push(p);
    }
    return threads.map((t) => this.deriveThread(t, grouped.get(t.id) ?? [], enabled));
  }

  /** 全量：/today 用。active + trash + focus */
  getThreads(workspaceId: string, opts: { includeReview?: boolean; archived?: boolean; limit?: number } = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const active = this.content.listThreads(workspaceId, { includeArchived: false, includeTrash: false, limit });
    // listThreads 的 include* 是「不过滤」而非「只取」：includeArchived/Trash:true 会返回全部线。
    // 回收区必须只显示真正归档或软删的线，否则恢复后 archived_at/deleted_at 清空仍留在回收区。
    const trash = this.content.listThreads(workspaceId, { includeArchived: true, includeTrash: true, limit })
      .filter((t) => !!t.archived_at || !!t.deleted_at);
    const activeItems = this.itemsOf(workspaceId, active);
    const trashItems = this.itemsOf(workspaceId, trash);

    const focus = this.focusId(workspaceId);
    const focusThreadId = focus && activeItems.some((i) => i.threadId === focus)
      ? focus
      : this.pickFocus(activeItems);

    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      stagesMeta: this.enabledStages(workspaceId).map((k) => ({ key: k, label: STAGE_LABEL[k], href: STAGE_HREF[k] })),
      enabledStages: this.enabledStages(workspaceId),
      active: activeItems,
      trash: trashItems,
      focusThreadId,
    };
  }

  /** summary 里单条线的汇总形状（focus 与 current 共用）；stages 供进度中心画段状态，不必再派生 */
  private summaryOf(item: ThreadItem | null) {
    if (!item) return null;
    const stages: Partial<Record<StageKey, ProgressRow['state']>> = {};
    for (const [k, cell] of Object.entries(item.stages)) {
      if (cell) stages[k as StageKey] = cell.state;
    }
    return {
      threadId: item.threadId,
      title: item.title,
      currentStage: item.currentStage,
      currentLabel: item.currentLabel,
      isCurrentDone: item.isCurrentDone,
      currentState: item.currentState,
      stepProgress: item.stepProgress,
      nextLabel: item.nextLabel,
      nextHref: item.nextHref,
      blocker: item.blocker,
      stages,
    };
  }

  /**
   * 轻量：顶栏进度中心每 3s 轮询用。
   * focus 保持主推线语义不变（向后兼容）；带 threadId 时新增 current 指向指定线，
   * 指定线不在 active 前 50 条时按 id 直查，查不到/不属于本工作台则 current 回落 focus。
   */
  getSummary(workspaceId: string, threadId?: string) {
    const all = this.getThreads(workspaceId, { limit: 50 });
    const focus = all.active.find((i) => i.threadId === all.focusThreadId) ?? null;
    const wanted = String(threadId ?? '').trim();
    let current: ThreadItem | null = null;
    if (wanted) {
      current = all.active.find((i) => i.threadId === wanted) ?? null;
      if (!current) {
        const t = this.content.getThreadIn(workspaceId, wanted);
        if (t && !t.deleted_at) current = this.itemsOf(workspaceId, [t])[0] ?? null;
      }
    }
    const running: Array<{ threadId: string; stage: StageKey; jobId: string; progress: number }> = [];
    const attention: ThreadItem[] = [];
    for (const item of all.active) {
      if (item.currentState === 'running') {
        running.push({
          threadId: item.threadId,
          stage: item.currentStage!,
          jobId: item.stages[item.currentStage!]?.jobId ?? '',
          progress: this.progressOf(item),
        });
      }
      if (item.status === 'error' || item.currentState === 'failed') attention.push(item);
    }
    return {
      workspaceId,
      generatedAt: all.generatedAt,
      focus: this.summaryOf(focus),
      // 未指定/指定线不存在时 current = focus，前端可无条件读 current
      current: this.summaryOf(current ?? focus),
      requestedThreadId: wanted || null,
      running,
      attention: attention.map((i) => ({
        threadId: i.threadId, title: i.title, stage: i.currentStage,
        state: i.currentState, blocker: i.blocker, href: i.nextHref,
      })),
      counts: {
        active: all.active.length,
        error: all.active.filter((i) => i.status === 'error').length,
        running: running.length,
      },
      enabledStages: all.enabledStages,
    };
  }

  private progressOf(item: ThreadItem): number {
    const ev = item.stages[item.currentStage!]?.evidence ?? '';
    const m = ev.match(/(\d+)%/);
    return m ? Number(m[1]) : 0;
  }

  /** 主推：用户钉住的优先 → 有失败/断链的排前（P2 error 汇总）→ 最靠后推进的一条
   *  自动选择时跳过已完成线（currentStage===null）：一条线走完即让位给下一条进行中的线；
   *  全完成时才回落到最新完成的一条，供顶栏显示「全部完成」汇总态。 */
  private pickFocus(items: ThreadItem[]): string | null {
    if (!items.length) return null;
    const incomplete = items.filter((i) => i.currentStage !== null);
    const pool = incomplete.length ? incomplete : items;
    const needsAttention = (i: ThreadItem) => i.status === 'error' || i.currentState === 'failed';
    const sorted = [...pool].sort((a, b) => {
      const ea = needsAttention(a) ? 1 : 0;
      const eb = needsAttention(b) ? 1 : 0;
      if (eb !== ea) return eb - ea;
      const pa = Number(a.stepProgress.split('/')[0]);
      const pb = Number(b.stepProgress.split('/')[0]);
      if (pb !== pa) return pb - pa;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return sorted[0].threadId;
  }

  /**
   * 标记「选题」段完成（与成稿页「保存定稿」同一条判据路径：只改主表字段，进度由 recomputeProgress 推）。
   * 入口：选题页抽屉点「带入成稿改写 →」。
   *
   * - 有 threadId 且线存在 → 复用该线（/today 新建的空线场景），不新建；
   * - 没有 threadId → 按 sourceId 找已有线，找不到再建一条；
   * - 把 source_id / source_origin / title 写进主表，calcSources 即判 done；
   * - 设为主推，顶栏上下文条随即停在「成稿」。
   */
  completeSource(
    workspaceId: string,
    dto: { threadId?: string; sourceId?: string; title?: string },
  ): { ok: true; threadId: string; title: string } | { ok: false; message: string } {
    const sourceId = String(dto?.sourceId ?? '').trim();
    const title = String(dto?.title ?? '').trim();
    const threadId = String(dto?.threadId ?? '').trim();

    // 只复用「还是空线」或「本来就是这条素材」的线：不覆盖一条已有稿件/别的来源的线
    let t = threadId ? this.content.getThreadIn(workspaceId, threadId) : undefined;
    if (t && t.source_id && sourceId && t.source_id !== sourceId) t = undefined;
    if (t && String(t.body ?? '').trim()) t = undefined;
    if (!t && sourceId) {
      t = this.content.listThreads(workspaceId, { limit: 200 })
        .find((x) => x.source_id === sourceId);
    }
    if (!t) {
      if (!sourceId && !title) return { ok: false, message: '缺少素材信息' };
      const id = this.content.ensureThread(workspaceId, {
        sourceId, title, sourceOrigin: sourceId ? 'source' : 'manual',
      });
      t = this.content.getThreadIn(workspaceId, id);
    }
    if (!t) return { ok: false, message: '内容线不存在' };

    const origin = String(t.source_origin ?? '') || (sourceId ? 'source' : 'manual');
    this.content.patchThread(t.id, workspaceId, {
      source_id: sourceId || t.source_id,
      source_origin: origin,
      title: title || t.title,
    });
    this.setFocus(workspaceId, t.id);
    const after = this.content.getThreadIn(workspaceId, t.id);
    return { ok: true, threadId: t.id, title: after?.title ?? title };
  }

  /**
   * 带来源标记新建流水线（七点 P2 对标拆解进流水线）：标题/来源由后端调用方算好，
   * source_origin 白名单校验，不信前端自报来源；草稿预填走既有 putDraft 白名单。
   */
  createFromHandoff(
    workspaceId: string,
    dto: { title: string; source_origin: string; source_id?: string; draft?: Record<string, any> },
  ): { ok: true; threadId: string; title: string; source_origin: string } {
    const ALLOWED_ORIGINS = new Set(['benchmark_report', 'source', 'manual']);
    const origin = ALLOWED_ORIGINS.has(String(dto?.source_origin ?? '')) ? String(dto.source_origin) : 'manual';
    const title = String(dto?.title ?? '').trim().slice(0, 160) || '未命名选题';
    const threadId = this.content.createBlankThread(workspaceId, title);
    this.content.patchThread(threadId, workspaceId, {
      source_id: String(dto?.source_id ?? ''),
      source_origin: origin,
      title,
    });
    this.setFocus(workspaceId, threadId);
    if (dto?.draft) this.putDraft(workspaceId, threadId, { draft: dto.draft, updatedAt: new Date().toISOString() });
    return { ok: true, threadId, title, source_origin: origin };
  }

  /** 新建一条空流水线并设为主推：停在「选题」段，供 /today「新建流水线」入口调用。 */
  create(workspaceId: string, title = ''): { ok: true; threadId: string } {
    const threadId = this.content.createBlankThread(workspaceId, String(title ?? '').trim());
    this.setFocus(workspaceId, threadId);
    return { ok: true, threadId };
  }

  setFocus(workspaceId: string, threadId: string) {
    this.db.run(
      'UPDATE workspace_settings SET pipeline_focus = ?, updated_at = ? WHERE workspace_id = ?',
      String(threadId ?? ''), new Date().toISOString(), workspaceId,
    );
    return { ok: true, threadId };
  }

  /** 可选段显式跳过 / 取消跳过 */
  skip(workspaceId: string, threadId: string, stage: StageKey) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    if (!ALL_STAGES.includes(stage)) return { ok: false, message: '无效的阶段' };
    const row = this.db.get<{ skipped: number }>(
      'SELECT skipped FROM content_progress WHERE content_id = ? AND stage = ?', threadId, stage,
    );
    this.content.markSkipped(threadId, workspaceId, stage, !row?.skipped);
    return { ok: true, stage, skipped: !row?.skipped };
  }

  archive(workspaceId: string, threadId: string) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    this.content.setThreadFlags(threadId, workspaceId, { archivedAt: new Date().toISOString() });
    // 归档的线不再做主推
    if (this.focusId(workspaceId) === threadId) this.setFocus(workspaceId, '');
    return { ok: true };
  }

  restore(workspaceId: string, threadId: string) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    this.content.setThreadFlags(threadId, workspaceId, { archivedAt: '', deletedAt: '' });
    return { ok: true };
  }

  /** 硬删除（回收区彻底删除）：连带清掉 progress，不碰其它表 */
  remove(workspaceId: string, threadId: string) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    this.content.removeThread(threadId, workspaceId);
    if (this.focusId(workspaceId) === threadId) this.setFocus(workspaceId, '');
    return { ok: true };
  }

  /** 批量操作：逐条走与单条相同的校验/副作用，返回成功与失败清单 */
  batch(workspaceId: string, action: 'archive' | 'restore' | 'delete', threadIds: string[]) {
    const ids = Array.from(new Set((threadIds ?? []).map((x) => String(x ?? '')).filter(Boolean)));
    const done: string[] = [];
    const failed: { threadId: string; message: string }[] = [];
    const fn = action === 'archive' ? this.archive.bind(this)
      : action === 'restore' ? this.restore.bind(this)
      : this.remove.bind(this);
    for (const threadId of ids) {
      const r = fn(workspaceId, threadId);
      if (r?.ok === false) failed.push({ threadId, message: r.message ?? '操作失败' });
      else done.push(threadId);
    }
    return { ok: true, action, done, failed, total: ids.length };
  }

  /** 启动/接口触发：按主表重算一遍进度表，返回真正修复的漂移条数（P2-②） */
  reconcile(workspaceId: string) {
    const { fixed, drift } = this.content.reconcile();
    return { ok: true, fixed, drift };
  }

  /** 健康检查：把 content_progress_drift 暴露出来，只读不动数据（P2-②） */
  health(workspaceId: string) {
    const drift = this.content.countProgressDrift(workspaceId);
    return { ok: drift === 0, content_progress_drift: drift };
  }

  // ---------------------------------------------------------------------------
  // 成稿草稿跨设备同步（B5）：只存表单状态，不碰主表产物、不触发进度重算
  // ---------------------------------------------------------------------------

  /** 草稿字段白名单 + 单字段上限：只认成稿页表单状态，防把接口当任意 JSON 存储滥用 */
  private sanitizeDraft(raw: any): Record<string, any> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const str = (v: any, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const draft: Record<string, any> = {
      mode: str(raw.mode, 32),
      sourceMode: str(raw.sourceMode, 32),
      pickedContent: str(raw.pickedContent, 128),
      draftText: str(raw.draftText, 20000),
      topic: str(raw.topic, 500),
      goal: str(raw.goal, 100),
      length: str(raw.length, 32),
      extra: str(raw.extra, 5000),
      swapCase: str(raw.swapCase, 1000),
      avoid: str(raw.avoid, 2000),
      useIp: raw.useIp === true,
      activeSkills: (Array.isArray(raw.activeSkills) ? raw.activeSkills : [])
        .filter((x: any) => typeof x === 'string').slice(0, 50).map((x: string) => x.slice(0, 128)),
    };
    // 总量兜底：白名单后仍超 64KB 直接拒（正常表单远小于此）
    if (JSON.stringify(draft).length > 64 * 1024) return null;
    return draft;
  }

  /** 客户端时间只作冲突比较：非法/明显未来时钳到服务器当前时间 */
  private draftUpdatedAt(raw: any): string {
    const t = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''));
    const nowMs = Date.now();
    if (!Number.isFinite(t) || t <= 0 || t > nowMs + 5 * 60 * 1000) return new Date(nowMs).toISOString();
    return new Date(t).toISOString();
  }

  /**
   * 本流水线版本列表（#11）：只查这条线的 content_versions，
   * 与全局 contents 列表（全部稿件）分开。线不存在返回 ok:false，
   * 前端据此回退全部稿件视图。老稿子首次查询时仓库层补录当前稿一版。
   */
  getVersions(workspaceId: string, threadId: string) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在', versions: [] };
    const rows = this.content.listContentVersions(workspaceId, threadId) ?? [];
    return {
      ok: true,
      threadId,
      contentId: threadId,
      title: t.title,
      versions: rows.map((v: any) => ({
        id: v.id,
        content_id: v.content_id,
        version_no: v.version_no,
        title: v.title,
        body: v.body,
        status: v.status,
        label: v.label,
        chars: v.chars,
        is_current: !!v.is_current,
        created_at: v.created_at,
      })),
    };
  }

  getDraft(workspaceId: string, threadId: string) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    const row = this.content.getWritingDraft(workspaceId, threadId);
    if (!row) return { ok: true, threadId, draft: null, updatedAt: null };
    return {
      ok: true, threadId,
      draft: this.parseJson(row.payload, null),
      updatedAt: row.updated_at,
    };
  }

  putDraft(workspaceId: string, threadId: string, body: any) {
    const t = this.content.getThreadIn(workspaceId, threadId);
    if (!t) return { ok: false, message: '内容线不存在' };
    // 兼容 { draft, updatedAt } 与平铺表单字段两种 body
    const draft = this.sanitizeDraft(body?.draft ?? body);
    if (!draft) return { ok: false, message: '草稿内容无效或过大' };
    const updatedAt = this.draftUpdatedAt(body?.updatedAt ?? body?.savedAt ?? body?.draft?.savedAt);
    const row = this.content.putWritingDraft(workspaceId, threadId, JSON.stringify(draft), updatedAt);
    // 旧版本写入会被仓库层挡下，返回实际落库版本供前端对齐
    return {
      ok: true, threadId,
      draft: row ? this.parseJson(row.payload, draft) : draft,
      updatedAt: row?.updated_at ?? updatedAt,
    };
  }
}
