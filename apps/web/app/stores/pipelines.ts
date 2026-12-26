import { defineStore } from 'pinia';
import { useRealtimeStore } from '~/stores/realtime';
import { STAGE_HREF, STAGE_LABEL, type PipelineData, type PipelineSummary, type StageKey } from '~/types/pipeline';

/**
 * 全局多流水线任务 store（唯一真相源在 HTTP，socket 只作失效信号）。
 *
 * 为什么放 store 而不是页面 / KeepAlive：
 * - 页面切走即卸载，页面级 runningTasks / pollJob 回调写的是已卸载的 ref，完成回填必丢；
 * - KeepAlive 会让页面 watcher/定时器在后台继续活，放大重复请求，且刷新仍丢；
 * - Pinia 随 app 存活：任务登记、等待、完成产物缓存、终态通知都归这里，
 *   页面只订阅自己关心的 key 并回填，回来时从缓存/服务端重拉，不抢未保存编辑。
 *
 * 覆盖面：pipeline 多线（data/summary）+ 统一任务聚合
 * （library / jobs / production / publish 四源归一化）+ 通用 waitForJob
 * + 业务任务登记 track（当前一稿多吃，封面/采集/解析/发布回执按同一 API 迁移）。
 * 刷新收口：in-flight 合并 + 事件 400ms 合并窗口 + generation 作废旧工作台响应，
 * 全站只一套 60s 对账定时器，不再每组件各刷一遍。
 */

export type TaskSource = 'library' | 'job' | 'production' | 'publish';

export interface UnifiedTask {
  key: string;
  source: TaskSource;
  id: string | number;
  type: string;
  name: string;
  status: string;
  progress: number | null;
  createdAt?: string;
  updatedAt?: string;
  threadId?: string;
  outputId?: string;
  stage?: StageKey;
  href?: string;
  cancellable: boolean;
}

export interface TrackedTask {
  /** 业务 key，如 repurpose:card_note:xiaohongshu；同 key 只跟踪一个 */
  key: string;
  workspace_id: string;
  kind: string;
  label: string;
  job_id?: string;
  output_id?: string;
  /** 母稿：已确认稿件走 content_id，解析保存文章走 source_id，二选一，不混填 */
  content_id?: string;
  source_id?: string;
  form?: string;
  platform?: string;
  href?: string;
  started_at: number;
  /** 登记表内部唯一 id（业务 key + 产物/母稿）：同形态平台多母稿并发不互相覆盖 */
  track_id?: string;
}

export interface CompletedEntry {
  key: string;
  workspace_id: string;
  kind: string;
  label: string;
  job_id?: string;
  output_id?: string;
  content_id?: string;
  source_id?: string;
  form?: string;
  platform?: string;
  /** 完成时刻拉到的产物快照；页面回填时优先按 output_id 重拉最新版（含后续编辑） */
  output?: any;
  job?: any;
  revision: number;
  completed_at: number;
  /** 缓存表内部唯一 id：同 key 多母稿完成产物并存，页面按母稿挑，不静默丢 */
  entry_id: string;
  /** 已被页面回填/显式打开消费的时间；消费后不再覆盖正在看的产物 */
  consumed_at?: number;
}

export interface WaitJobOptions<T = any> {
  interval?: number;
  maxAttempts?: number;
  immediate?: boolean;
  onSuccess?: (job: T) => void | Promise<void>;
  onFailure?: (job: T) => void | Promise<void>;
  onTimeout?: () => void;
}

const RUNNING = new Set(['queued', 'running', 'processing', 'pending', 'sent']);
const TERMINAL = new Set(['success', 'failed', 'cancelled', 'done', 'partial', 'error']);
export const isTaskRunning = (status?: string) => RUNNING.has(String(status ?? ''));
export const isTaskTerminal = (status?: string) => TERMINAL.has(String(status ?? ''));

const KIND_LABEL: Record<string, string> = {
  import: '导入素材', analysis: '成稿分析', render: '成片渲染', writing: '成稿',
  writing_variants: '成稿 · 三版', deep_article: '一稿多吃', transcription: '口播转写',
  knowledge_analysis: '成稿分析', collection: '素材采集', production: '成片渲染',
  cover: '封面渲染', publish: '发布', review: '复盘',
};

/* ---------- 模块级单例（不进响应式）：订阅 / 定时器 / 在途请求 / 等待者 ---------- */
let offEvents: Array<() => void> = [];
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let scheduleTimer: ReturnType<typeof setTimeout> | null = null;
const inflight = new Map<string, Promise<any>>();
const waiters = new Map<string, Set<{ check: () => Promise<void> }>>();
const prevStatuses = new Map<string, string>();
const notifiedKeys = new Set<string>();
let firstTasksSync = true;

export const usePipelinesStore = defineStore('pipelines', {
  state: () => ({
    workspaceId: '' as string,
    generation: 0,
    currentThreadId: '' as string,
    data: null as PipelineData | null,
    summary: null as PipelineSummary | null,
    tasks: [] as UnifiedTask[],
    jobs: [] as any[],
    prodJobs: [] as any[],
    publishJobs: [] as any[],
    loading: false,
    error: '',
    lastSyncAt: '' as string,
    /** 业务任务登记表（跨页存活） */
    tracked: {} as Record<string, TrackedTask>,
    /** 提交瞬间防重复（原页面 submittingKeys） */
    submitting: [] as string[],
    /** 完成产物缓存：key -> entry，revision 递增触发页面回填 watch */
    completed: {} as Record<string, CompletedEntry>,
    revision: 0,
  }),
  getters: {
    runningTasks: (s) => s.tasks.filter((t) => isTaskRunning(t.status)),
    finishedTasks: (s) => s.tasks.filter((t) => !isTaskRunning(t.status)).slice(0, 20),
    runningCount(): number { return this.runningTasks.length; },
    trackedList: (s) => Object.values(s.tracked),
    isTracked: (s) => (key: string) => Object.values(s.tracked).some((t) => t.key === key) || s.submitting.includes(key),
  },
  actions: {
    /* ---------- 生命周期：app.vue 单例启停（照 realtime 范式） ---------- */
    start(workspaceId: string) {
      if (import.meta.server || !workspaceId) return;
      if (this.workspaceId === workspaceId && offEvents.length) return;
      this.reset(workspaceId);
      const realtime = useRealtimeStore();
      const onEvent = (p: any) => {
        if (p?.workspaceId && String(p.workspaceId) !== this.workspaceId) return;
        // job 事件先唤醒对应等待者（终态回拉详情），再合并刷新聚合视图
        if (p?.jobId) this.wakeWaiters(String(p.jobId));
        this.scheduleRefresh();
      };
      offEvents = [
        realtime.on('job:updated', onEvent),
        realtime.on('pipeline:updated', onEvent),
        realtime.on('job:snapshot', () => this.scheduleRefresh()),
        realtime.onResync(() => this.scheduleRefresh(true)),
      ];
      reconcileTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        void this.refreshAll();
      }, 60_000);
      void this.refreshAll();
      void this.restoreRepurposeTasks();
    },
    reset(workspaceId = '') {
      for (const off of offEvents) off();
      offEvents = [];
      if (reconcileTimer) clearInterval(reconcileTimer);
      reconcileTimer = null;
      if (scheduleTimer) clearTimeout(scheduleTimer);
      scheduleTimer = null;
      inflight.clear();
      prevStatuses.clear();
      firstTasksSync = true;
      this.generation += 1;
      this.workspaceId = workspaceId;
      this.data = null;
      this.summary = null;
      this.tasks = [];
      this.jobs = [];
      this.prodJobs = [];
      this.publishJobs = [];
      this.tracked = {};
      this.submitting = [];
      this.completed = {};
      this.error = '';
    },
    setCurrentThread(threadId: string) {
      if (this.currentThreadId === threadId) return;
      this.currentThreadId = threadId;
      void this.refreshSummary();
    },

    /* ---------- 刷新收口：合并 + 防旧台覆盖 ---------- */
    scheduleRefresh(immediate = false) {
      if (immediate) { void this.refreshAll(); return; }
      if (scheduleTimer) return;
      scheduleTimer = setTimeout(() => { scheduleTimer = null; void this.refreshAll(); }, 400);
    },
    dedupe<T>(scope: string, fn: () => Promise<T>): Promise<T> {
      const hit = inflight.get(scope);
      if (hit) return hit as Promise<T>;
      const p = fn().finally(() => { if (inflight.get(scope) === p) inflight.delete(scope); });
      inflight.set(scope, p);
      return p;
    },
    async refreshAll() {
      if (!this.workspaceId) return;
      await Promise.all([this.refreshPipeline(), this.refreshSummary(), this.refreshTasks()]);
      this.lastSyncAt = new Date().toISOString();
    },
    async refreshPipeline() {
      const ws = this.workspaceId; const gen = this.generation;
      if (!ws) return;
      return this.dedupe(`pipeline:${ws}`, async () => {
        if (!this.data) this.loading = true;
        try {
          const next = await useApi().get<PipelineData>(`/workspaces/${ws}/pipeline`);
          if (gen === this.generation && ws === this.workspaceId) { this.data = next; this.error = ''; }
        } catch (e: any) {
          if (gen === this.generation) this.error = e?.message ?? '加载流水线失败';
        } finally { this.loading = false; }
      });
    },
    async refreshSummary() {
      const ws = this.workspaceId; const gen = this.generation; const threadId = this.currentThreadId;
      if (!ws) return;
      return this.dedupe(`summary:${ws}:${threadId}`, async () => {
        const qs = threadId ? `?threadId=${encodeURIComponent(threadId)}` : '';
        try {
          const next = await useApi().get<PipelineSummary>(`/workspaces/${ws}/pipeline/summary${qs}`);
          if (gen === this.generation && ws === this.workspaceId && threadId === this.currentThreadId) this.summary = next;
        } catch { /* 沿用上次数据，不阻塞任务列表 */ }
      });
    },
    async refreshTasks() {
      const ws = this.workspaceId; const gen = this.generation;
      if (!ws) return;
      return this.dedupe(`tasks:${ws}`, async () => {
        const api = useApi();
        const [lib, jbs, prods, pubs] = await Promise.all([
          api.get<any[]>(`/workspaces/${ws}/library/tasks`).catch(() => []),
          api.get<any[]>(`/workspaces/${ws}/jobs`).catch(() => []),
          api.get<any[]>(`/workspaces/${ws}/production/jobs`).catch(() => []),
          api.get<any[]>(`/workspaces/${ws}/publish/jobs?limit=30`).catch(() => []),
        ]);
        if (gen !== this.generation || ws !== this.workspaceId) return;
        this.jobs = Array.isArray(jbs) ? jbs : [];
        this.prodJobs = Array.isArray(prods) ? prods : [];
        this.publishJobs = Array.isArray(pubs) ? pubs : [];
        const next = this.normalizeTasks(lib, this.jobs, this.prodJobs, this.publishJobs);
        this.tasks = next;
        // 对账唤醒等待者：断线漏推时靠聚合列表发现终态
        for (const j of this.jobs) if (isTaskTerminal(j.status)) this.wakeWaiters(String(j.id));
        await this.handleTransitions(next);
      });
    },
    normalizeTasks(lib: any[], jbs: any[], prods: any[], pubs: any[]): UnifiedTask[] {
      const out: UnifiedTask[] = [];
      for (const t of Array.isArray(lib) ? lib : []) {
        out.push({ key: `lib:${t.id}`, source: 'library', id: t.id, type: t.type ?? 'import', name: t.name || '素材任务', status: t.status, progress: typeof t.progress === 'number' ? t.progress : null, createdAt: t.createdAt, updatedAt: t.updatedAt ?? t.createdAt, cancellable: true });
      }
      for (const j of jbs) {
        const type = String(j.type ?? 'writing');
        const stage: StageKey | undefined = type === 'cover' ? 'cover'
          : type === 'deep_article' ? 'repurpose'
          : ['writing', 'writing_variants'].includes(type) ? 'writing'
          : type === 'collection' || type === 'transcription' ? 'sources' : undefined;
        const threadId = j.payload?.contentId ?? j.payload?.content_id ?? j.result?.content_id ?? j.result?.contentId;
        const outputId = j.payload?.outputId ?? j.payload?.output_id ?? j.result?.output_id;
        out.push({
          key: `job:${j.id}`, source: 'job', id: j.id, type,
          name: j.label || j.payload?.__label || KIND_LABEL[type] || type,
          status: j.status, progress: null, createdAt: j.created_at,
          updatedAt: j.finished_at || j.created_at, cancellable: true,
          threadId: threadId ? String(threadId) : undefined,
          outputId: outputId ? String(outputId) : undefined, stage,
        });
      }
      for (const p of prods) {
        const raw = p.content_id ?? (String(p.source_id ?? '').startsWith('content:') ? String(p.source_id).slice(8) : p.source_id);
        out.push({ key: `prod:${p.id}`, source: 'production', id: p.id, type: 'production', name: p.title || '成片渲染', status: p.status, progress: typeof p.progress === 'number' ? p.progress : null, createdAt: p.created_at, updatedAt: p.updated_at || p.created_at, cancellable: false, threadId: raw ? String(raw) : undefined, stage: 'production' });
      }
      for (const p of pubs) {
        const raw = p.content_id ?? p.payload?.content_id ?? p.payload?.contentId;
        out.push({ key: `pub:${p.id}`, source: 'publish', id: p.id, type: 'publish', name: p.title || '发布', status: p.status, progress: null, createdAt: p.created_at, updatedAt: p.updated_at || p.created_at, cancellable: false, threadId: raw ? String(raw) : undefined, stage: 'distribute' });
      }
      for (const t of out) {
        t.href = t.stage === 'repurpose' && t.outputId
          ? `/repurpose?output=${encodeURIComponent(t.outputId)}${t.threadId ? `&content=${encodeURIComponent(t.threadId)}` : ''}&from=progress`
          : t.threadId && t.stage ? `${STAGE_HREF[t.stage]}?content=${encodeURIComponent(t.threadId)}&from=progress`
          : t.stage ? STAGE_HREF[t.stage] : '';
      }
      return out.sort((a, b) => {
        const ra = isTaskRunning(a.status) ? 1 : 0;
        const rb = isTaskRunning(b.status) ? 1 : 0;
        if (ra !== rb) return rb - ra;
        return (Date.parse(b.updatedAt || b.createdAt || '') || 0) - (Date.parse(a.updatedAt || a.createdAt || '') || 0);
      });
    },
    /** 终态联动：以 pipeline stage.state 判完成，只提示一次；已登记业务任务由 track 自己通知，不双响 */
    async handleTransitions(next: UnifiedTask[]) {
      const transitions = firstTasksSync ? [] : next.filter((t) => {
        const prev = prevStatuses.get(t.key);
        return prev && isTaskRunning(prev) && !isTaskRunning(t.status);
      });
      firstTasksSync = false;
      for (const t of next) prevStatuses.set(t.key, t.status);
      if (!transitions.length) return;
      await Promise.all([this.refreshPipeline(), this.refreshSummary()]);
      const trackedJobIds = new Set(Object.values(this.tracked).map((t) => t.job_id).filter(Boolean));
      for (const t of transitions) {
        if (t.source === 'job' && trackedJobIds.has(String(t.id))) continue;
        const noteKey = `${this.workspaceId}:${t.key}:${t.status}`;
        if (notifiedKeys.has(noteKey)) continue;
        notifiedKeys.add(noteKey);
        const thread = this.data?.active.find((x) => x.threadId === t.threadId);
        const stage = t.stage && thread?.stages?.[t.stage];
        const title = thread?.title ?? t.name;
        if (stage?.state === 'done') notify(`《${title}》${STAGE_LABEL[t.stage!]}完成 ✓`);
        else if (stage?.state === 'failed') notify(`《${title}》这一步没完成：${stage.blocker || '看进度中心'}`);
        else if (t.status === 'success' || t.status === 'done' || t.status === 'partial') notify(`《${title}》任务结束了，去看看`);
        else if (t.status === 'failed' || t.status === 'error') notify(`《${title}》任务失败，看进度中心`);
      }
    },
    async cancelTask(task: UnifiedTask) {
      const ws = this.workspaceId;
      if (!ws) return;
      try {
        if (task.source === 'library') await useApi().post(`/workspaces/${ws}/library/tasks/${task.id}/cancel`, {});
        else if (task.source === 'job') await useApi().post(`/workspaces/${ws}/jobs/${task.id}/cancel`, {});
      } catch { /* 静默刷新即可 */ }
      await this.refreshTasks();
    },

    /* ---------- 通用等待：store 持有等待者，切页不丢（pollJob 的新底座） ---------- */
    wakeWaiters(jobId: string) {
      for (const w of waiters.get(jobId) ?? []) void w.check();
    },
    async waitForJob<T = any>(workspaceId: string, jobId: string, options: WaitJobOptions<T> = {}): Promise<T | null> {
      const api = useApi();
      const deadline = Date.now() + Math.max((options.interval ?? 400) * (options.maxAttempts ?? 60), 60_000);
      const fetchJob = async (): Promise<T | null> => {
        try { return await api.get<T>(`/workspaces/${workspaceId}/jobs/${jobId}`); } catch { return null; }
      };
      const settle = async (job: T | null) => {
        const status = (job as any)?.status;
        if (status === 'success') { await options.onSuccess?.(job as T); return true; }
        if (status === 'failed' || status === 'cancelled') { await options.onFailure?.(job as T); return true; }
        return false;
      };
      if (options.immediate) {
        const job = await fetchJob();
        if (await settle(job)) return job;
      }
      return await new Promise<T | null>((resolve) => {
        let finished = false;
        const finish = (job: T | null) => {
          if (finished) return;
          finished = true;
          waiters.get(jobId)?.delete(waiter);
          clearTimeout(timeout);
          resolve(job);
        };
        const waiter = {
          check: async () => {
            if (finished) return;
            const job = await fetchJob();
            if (await settle(job)) finish(job);
          },
        };
        if (!waiters.has(jobId)) waiters.set(jobId, new Set());
        waiters.get(jobId)!.add(waiter);
        const timeout = setTimeout(() => {
          (options.onTimeout ?? (() => notify('生成超时，可在任务与成果里查看')))();
          finish(null);
        }, Math.max(0, deadline - Date.now()));
        void waiter.check(); // 订阅前可能已终态，防竞态
      });
    },

    /* ---------- 业务任务登记：完成产物进缓存，页面回来回填 ---------- */
    beginSubmit(key: string) { if (!this.submitting.includes(key)) this.submitting = [...this.submitting, key]; },
    endSubmit(key: string) { this.submitting = this.submitting.filter((k) => k !== key); },
    track(task: TrackedTask) {
      // 同业务 key（形态+平台）可有多母稿并发：登记表按 track_id 区分，
      // 只对同一产物/同一任务去重，绝不因 key 已存在就静默丢掉新任务。
      const trackId = task.track_id
        ?? `${task.key}#${task.output_id || (task.job_id ? `job:${task.job_id}` : `${task.content_id || task.source_id || ''}:${task.started_at}`)}`;
      if (this.tracked[trackId]) return;
      const entry = { ...task, track_id: trackId };
      this.tracked = { ...this.tracked, [trackId]: entry };
      void this.watchTracked(entry);
    },
    untrack(trackId: string) {
      const next = { ...this.tracked };
      delete next[trackId];
      this.tracked = next;
    },
    async watchTracked(task: TrackedTask) {
      const gen = this.generation;
      try {
        if (task.job_id) {
          await this.waitForJob(task.workspace_id, task.job_id, {
            interval: 1000, maxAttempts: 420,
            onSuccess: async (job: any) => {
              const outId = job.result?.output_id ?? job.result?.id ?? task.output_id;
              const output = outId
                ? await useApi().get(`/workspaces/${task.workspace_id}/repurpose/${outId}`).catch(() => null)
                : job.result?.repurpose ?? job.result;
              this.completeTracked(task, output, job);
              notify(`${task.label}已生成 · 消耗 ${job.credits ?? 0} 积分`);
            },
            onFailure: (job: any) => notify(`${task.label}生成失败，积分已退回${job?.error ? `：${job.error}` : ''}`),
            onTimeout: () => notify(`${task.label}生成超时，可在生成记录里查看`),
          });
        } else if (task.output_id) {
          // 刷新恢复的任务无 job_id：store 内轮询产物状态（切页不停，旧实现绑 pageAlive 会停）
          for (let i = 0; i < 200 && gen === this.generation; i++) {
            await new Promise((r) => setTimeout(r, 3000));
            const output: any = await useApi().get(`/workspaces/${task.workspace_id}/repurpose/${task.output_id}`).catch(() => null);
            if (!output || output.status === 'generating') continue;
            if (output.status === 'failed') notify(`${task.label}生成失败，积分已退回${output.error ? `：${output.error}` : ''}`);
            else { this.completeTracked(task, output, null); notify(`${task.label}已生成`); }
            break;
          }
        }
      } finally {
        if (gen === this.generation) this.untrack(task.track_id ?? task.key);
        this.scheduleRefresh();
      }
    },
    completeTracked(task: TrackedTask, output: any, job: any) {
      this.revision += 1;
      const outputId = output?.id ?? task.output_id;
      const entryId = `${task.key}#${outputId || `rev:${this.revision}`}`;
      this.completed = {
        ...this.completed,
        [entryId]: {
          key: task.key, workspace_id: task.workspace_id, kind: task.kind, label: task.label,
          job_id: task.job_id, output_id: outputId,
          // 母稿归属优先取任务登记，产物行字段兜底；空串按无母稿处理，不冒充命中
          content_id: task.content_id || output?.content_id || undefined,
          source_id: task.source_id || output?.source_id || undefined,
          form: task.form, platform: task.platform,
          output, job, revision: this.revision, completed_at: Date.now(),
          entry_id: entryId,
        },
      };
    },
    /** 页面回填/显式打开后标记消费：缓存只进不出会让旧产物覆盖正在看的产物 */
    consumeCompleted(entryIds: string[]) {
      if (!entryIds.length) return;
      const next = { ...this.completed };
      let changed = false;
      for (const id of entryIds) {
        if (next[id] && !next[id].consumed_at) {
          next[id] = { ...next[id], consumed_at: Date.now() };
          changed = true;
        }
      }
      if (changed) this.completed = next;
    },
    /** 同步完成的任务也进缓存，页面回填路径统一 */
    completeSync(task: TrackedTask, output: any) { this.completeTracked(task, output, null); },
    /** 刷新/重进后恢复一稿多吃生成中任务（产物 status=generating 为真源） */
    async restoreRepurposeTasks() {
      const ws = this.workspaceId;
      if (!ws) return;
      try {
        const rows: any = await useApi().get(`/workspaces/${ws}/repurpose?status=generating&limit=20`);
        const list = Array.isArray(rows) ? rows : rows?.items ?? [];
        for (const r of list) {
          const form = r.form === 'rich_article' ? 'rich_article' : 'card_note';
          const platform = String(r.platform ?? r.format ?? '');
          if (!platform) continue;
          const key = `repurpose:${form}:${platform}`;
          this.track({
            key, workspace_id: ws, kind: 'deep_article',
            label: `${platform === 'wechat' ? '公众号' : platform === 'xiaohongshu' ? '小红书' : platform}${form === 'card_note' ? '图卡笔记' : '富文本长文'}`,
            output_id: r.id,
            // source_id 母稿的 content_id 是空串：两个都登记（空串转 undefined），
            // 回填守卫才能按解析文章母稿核对，不再对任何母稿放行。
            // 同 key 多条 generating 靠 track_id（带 output_id）并存，全部恢复。
            content_id: r.content_id || r.payload?.content_id || undefined,
            source_id: r.source_id || r.payload?.source_id || undefined,
            form, platform, started_at: Date.now(),
          });
        }
      } catch { /* 恢复失败不挡页面，记录页仍可见状态 */ }
    },

    /* ---------- pipeline 写操作（usePipeline 薄封装转调） ---------- */
    async pipelineAction(path: string, body: Record<string, any> = {}) {
      const res: any = await useApi().post(`/workspaces/${this.workspaceId}/pipeline${path}`, body);
      await Promise.all([this.refreshPipeline(), this.refreshSummary()]);
      return res;
    },
    async createPipeline(title = ''): Promise<string> {
      const res = await this.pipelineAction('/create', { title });
      return String(res?.threadId ?? '');
    },
    async completeSource(dto: { threadId?: string; sourceId?: string; title?: string }): Promise<string> {
      const res = await this.pipelineAction('/complete-source', {
        threadId: dto.threadId || undefined, sourceId: dto.sourceId || undefined, title: dto.title || undefined,
      });
      return String(res?.threadId ?? '');
    },
    async focusPipeline(threadId: string) { await this.pipelineAction('/focus', { threadId }); },
    async skipStage(threadId: string, stage: StageKey) { await this.pipelineAction(`/${encodeURIComponent(threadId)}/skip`, { stage }); },
    async archivePipeline(threadId: string) { await this.pipelineAction(`/${encodeURIComponent(threadId)}/archive`); },
    async restorePipeline(threadId: string) { await this.pipelineAction(`/${encodeURIComponent(threadId)}/restore`); },
    async removePipeline(threadId: string) { await this.pipelineAction(`/${encodeURIComponent(threadId)}/delete`); },
    async batchPipeline(action: 'archive' | 'restore' | 'delete', threadIds: string[]) { await this.pipelineAction('/batch', { action, threadIds }); },
    async reconcilePipeline() { await this.pipelineAction('/reconcile'); },
  },
});
