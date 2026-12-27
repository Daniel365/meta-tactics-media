import { defineStore } from 'pinia';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * 个人 Agent 全局 store：与 pipelines store 并列单例。
 * 真相源是后端 /api/agent/*（run/step/confirmation/event 落库），
 * 本 store 只做会话/任务/收件箱/记忆/目标/定时/授权的缓存与对账恢复；
 * socket 只作失效信号，断线/刷新一律 HTTP 重拉。价格与权限后端定，前端不算价。
 */

export type AgentTab = 'today' | 'chat' | 'tasks' | 'memory' | 'inbox';
export type AutonomyLevel = 'companion' | 'semi_auto' | 'full_auto';

export const AUTONOMY_OPTIONS: Array<{ key: AutonomyLevel; label: string; hint: string }> = [
  { key: 'companion', label: '陪跑', hint: '每步执行前确认' },
  { key: 'semi_auto', label: '半自动', hint: '预算内连跑到待发布，发布等你确认' },
  { key: 'full_auto', label: '全自动限额', hint: '限额内自动备稿到待发布，发布仍确认' },
];

export const AGENT_STATUS_LABELS: Record<string, string> = {
  awaiting_approval: '待批准预算',
  awaiting_step_confirmation: '待确认下一步',
  awaiting_clarify: '待回答',
  awaiting_clarification: '待回答',
  awaiting_client: '待前端执行',
  running: '正在做',
  waiting_external: '等待生成完成',
  paused: '已暂停',
  completed: '已到待发布 / 已完成',
  cancelled: '已取消',
  failed: '失败待重试',
  failed_final: '失败待重试',
  pending: '待执行',
  succeeded: '已完成',
  skipped: '已跳过',
  approved: '已批准',
  rejected: '已拒绝',
  expired: '已过期',
  handled: '已处理',
};
export const agentStatusLabel = (s?: string) => AGENT_STATUS_LABELS[String(s ?? '')] ?? String(s ?? '未知状态');

export const AGENT_TOOL_LABELS: Record<string, string> = {
  'user.context': '读取上下文',
  'user.assets': '查询资产',
  'user.quote': '后端报价',
  'user.topics': '选题',
  'user.draft': '成稿',
  'user.production': '成片',
  'user.cover': '封面',
  'user.repurpose': '一稿多吃',
  'user.publish_preview': '待发布预览',
  'user.publish': '发布',
  'user.review': '复盘',
};
export const agentToolLabel = (tool?: string, title?: string) =>
  String(title || '').trim() || AGENT_TOOL_LABELS[String(tool ?? '')] || String(tool ?? '步骤');

export const INBOX_TYPE_LABELS: Record<string, string> = {
  confirmation: '待确认',
  budget_approval: '待批准预算',
  step_confirmation: '待确认下一步',
  publish_confirmation: '待确认发布',
  clarification: '待回答',
  task_failed: '失败待重试',
  memory_candidate: '候选记忆',
  suggestion: '建议',
  goal_gap: '目标缺口',
  event_suggestion: '建议',
  schedule_result: '定时委托',
  task_completed: '已完成',
  announcement: '公告',
};
export const inboxTypeLabel = (t?: string) => INBOX_TYPE_LABELS[String(t ?? '')] ?? '待处理';

const RUNNING = new Set([
  'running', 'waiting_external', 'awaiting_client',
  'awaiting_step_confirmation', 'awaiting_approval', 'awaiting_clarify', 'awaiting_clarification',
]);
const TERMINAL = new Set(['completed', 'cancelled', 'failed', 'failed_final']);
export const isAgentRunning = (s?: string) => RUNNING.has(String(s ?? ''));
export const isAgentTerminal = (s?: string) => TERMINAL.has(String(s ?? ''));

const parseJson = (v: any): any => {
  if (v && typeof v === 'object') return v;
  if (typeof v === 'string' && v.trim()) {
    try { return JSON.parse(v); } catch { return {}; }
  }
  return {};
};
const num = (v: any, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
export const fmtAgentTime = (v?: string) => String(v ?? '').replace('T', ' ').slice(0, 16);

export function artifactHref(a: any, threadId = ''): string {
  const href = String(a?.href ?? a?.url ?? '').trim();
  if (href.startsWith('/')) return href;
  const kind = String(a?.kind ?? a?.type ?? '');
  const ref = String(a?.ref_id ?? a?.refId ?? '');
  const content = threadId ? `?content=${encodeURIComponent(threadId)}` : '';
  if (/topic|source/.test(kind)) return `/sources${content}`;
  if (/draft|writing|article/.test(kind)) return `/writing${content}`;
  if (/production|video/.test(kind)) return `/production${content}`;
  if (/cover/.test(kind)) return `/cover${content}`;
  if (/repurpose|card|note/.test(kind)) return ref ? `/records?output=${encodeURIComponent(ref)}` : `/records${content}`;
  if (/publish|distribute/.test(kind)) return `/distribute${content}`;
  if (/review/.test(kind)) return '/publish';
  return content ? `/today${content}` : '';
}

export function normalizeTaskDetail(raw: any): any | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = raw.run && typeof raw.run === 'object' ? raw.run : raw;
  const id = String(run.id ?? raw.id ?? '');
  if (!id) return null;
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : Array.isArray(run.steps) ? run.steps : [];
  const confRaw = Array.isArray(raw.confirmations) ? raw.confirmations
    : Array.isArray(run.confirmations) ? run.confirmations
      : raw.confirmation ? [raw.confirmation] : [];
  const artRaw = Array.isArray(raw.artifacts) ? raw.artifacts : Array.isArray(run.artifacts) ? run.artifacts : [];
  const eventsRaw = Array.isArray(raw.events) ? raw.events : Array.isArray(run.events) ? run.events : [];
  const threadId = String(run.thread_id ?? run.threadId ?? '');
  return {
    ...run,
    id,
    goal: String(run.goal ?? run.title ?? ''),
    status: String(run.status ?? 'running'),
    thread_id: threadId,
    workspace_id: String(run.workspace_id ?? run.workspaceId ?? ''),
    autonomy_level: String(run.autonomy_level ?? run.autonomyLevel ?? ''),
    source: String(run.source ?? 'manual'),
    budget_credits: run.budget_credits ?? run.budgetCredits ?? null,
    total_credits: num(run.total_credits ?? run.totalCredits),
    spent_credits: num(run.spent_credits ?? raw.spent_credits),
    current_step: num(run.current_step ?? run.currentStep),
    quote: raw.quote ?? run.quote ?? null,
    steps: stepsRaw.map((s: any, i: number) => ({
      ...s,
      id: String(s.id ?? s.step_id ?? `${id}-step-${i}`),
      idx: num(s.idx ?? s.index, i),
      tool: String(s.tool ?? s.name ?? ''),
      title: agentToolLabel(s.tool ?? s.name, s.title),
      status: String(s.status ?? 'pending'),
      credits: num(s.credits),
      tool_kind: String(s.tool_kind ?? s.toolKind ?? ''),
      args: parseJson(s.args ?? s.args_json),
      result: (s.result ?? s.result_json) ? parseJson(s.result ?? s.result_json) : null,
      error: String(s.error ?? s.error_message ?? ''),
    })).sort((a: any, b: any) => a.idx - b.idx),
    confirmations: confRaw.filter(Boolean).map((c: any) => ({
      ...c,
      id: String(c.id ?? ''),
      type: String(c.type ?? 'generic'),
      title: String(c.title ?? ''),
      status: String(c.status ?? 'pending'),
      version: num(c.version, 1),
      payload: parseJson(c.payload ?? c.payload_json),
    })).filter((c: any) => c.id),
    artifacts: artRaw.map((a: any, i: number) => ({
      ...a,
      id: String(a.id ?? `${id}-artifact-${i}`),
      kind: String(a.kind ?? a.type ?? ''),
      ref_id: String(a.ref_id ?? a.refId ?? ''),
      summary: String(a.summary ?? a.title ?? a.kind ?? '产物'),
      href: artifactHref(a, threadId),
    })),
    events: eventsRaw.map((e: any, i: number) => ({
      ...e,
      id: String(e.id ?? `${id}-event-${i}`),
      seq: num(e.seq, i),
      type: String(e.type ?? e.event_type ?? ''),
      payload: parseJson(e.payload ?? e.payload_json),
      created_at: String(e.created_at ?? ''),
    })).sort((a: any, b: any) => a.seq - b.seq),
  };
}

let offEvents: Array<() => void> = [];
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let scheduleTimer: ReturnType<typeof setTimeout> | null = null;
const inflight = new Map<string, Promise<any>>();
const prevTaskStatus = new Map<string, string>();
let firstTaskSync = true;

export const useAgentStore = defineStore('agent', {
  state: () => ({
    started: false,
    workspace_id: '',
    loading: false,
    error: '',
    notice: '',
    today: null as any,
    messages: [] as any[],
    tasks: [] as any[],
    task_details: {} as Record<string, any>,
    inbox: [] as any[],
    pending_count: 0,
    memories: [] as any[],
    goals: [] as any[],
    schedules: [] as any[],
    authorizations: [] as any[],
    announcements: [] as any[],
    agent: { paused: false, autonomy_level: 'semi_auto', agent_name: '梦媒搭档' } as any,
    balance_credits: 0,
    spent_today_credits: 0,
    autonomy_level: 'semi_auto' as AutonomyLevel,
    draft: '',
    sending_count: 0,
    busy_keys: [] as string[],
    context: null as null | { thread_id: string; title: string; stage: string; href: string },
    context_dismissed_thread_id: '',
    tracked: {} as Record<string, { run_id: string; label: string; started_at: number }>,
    completed_notices: [] as Array<{ run_id: string; label: string; status: string; at: number }>,
    last_sync_at: '',
    revision: 0,
  }),
  getters: {
    pendingInbox: (s) => s.inbox.filter((i: any) => i.status === 'pending'),
    runningTasks: (s) => s.tasks.filter((t: any) => isAgentRunning(t.status)),
    runningCount(): number { return this.runningTasks.length; },
    needsAttention: (s) => (Array.isArray(s.today?.needs_attention) ? s.today.needs_attention : s.inbox.filter((i: any) => i.status === 'pending')),
    suggestions: (s) => (Array.isArray(s.today?.suggestions) ? s.today.suggestions : []),
    isBusy: (s) => (key: string) => s.busy_keys.includes(key),
    candidateMemories: (s) => s.memories.filter((m: any) => m.status === 'candidate'),
    activeMemories: (s) => s.memories.filter((m: any) => m.status !== 'candidate'),
  },
  actions: {
    /* ---------- 生命周期：app.vue 单例启停，与 pipelines 并列 ---------- */
    start(workspaceId = '') {
      if (import.meta.server) return;
      if (this.started && this.workspace_id === workspaceId) return;
      this.workspace_id = workspaceId || this.workspace_id;
      if (!this.started) {
        this.started = true;
        const realtime = useRealtimeStore();
        const onEvent = () => this.scheduleRefresh();
        offEvents = [
          realtime.on('assistant:event', onEvent),
          realtime.on('agent:step', onEvent),
          realtime.on('notification:new', onEvent),
          realtime.onResync(() => { void this.refreshAll(); }),
        ];
        reconcileTimer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void this.refreshAll(false);
        }, 30_000);
      }
      void this.refreshAll();
    },
    reset() {
      for (const off of offEvents) off();
      offEvents = [];
      if (reconcileTimer) clearInterval(reconcileTimer);
      reconcileTimer = null;
      if (scheduleTimer) clearTimeout(scheduleTimer);
      scheduleTimer = null;
      inflight.clear();
      prevTaskStatus.clear();
      firstTaskSync = true;
      this.$reset();
    },
    scheduleRefresh() {
      if (scheduleTimer) return;
      scheduleTimer = setTimeout(() => { scheduleTimer = null; void this.refreshAll(false); }, 400);
    },
    dedupe<T>(scope: string, fn: () => Promise<T>): Promise<T> {
      const hit = inflight.get(scope);
      if (hit) return hit as Promise<T>;
      const p = fn().finally(() => { if (inflight.get(scope) === p) inflight.delete(scope); });
      inflight.set(scope, p);
      return p;
    },
    setBusy(key: string, on: boolean) {
      this.busy_keys = on
        ? [...new Set([...this.busy_keys, key])]
        : this.busy_keys.filter((k) => k !== key);
    },
    async runBusy<T>(key: string, fn: () => Promise<T>): Promise<T> {
      this.setBusy(key, true);
      try { return await fn(); } finally { this.setBusy(key, false); }
    },
    setContext(ctx: { thread_id: string; title?: string; stage?: string; href?: string } | null) {
      if (!ctx?.thread_id) { this.context = null; return; }
      if (this.context_dismissed_thread_id === ctx.thread_id && this.context?.thread_id !== ctx.thread_id) return;
      this.context = {
        thread_id: ctx.thread_id,
        title: String(ctx.title ?? ''),
        stage: String(ctx.stage ?? ''),
        href: String(ctx.href ?? ''),
      };
    },
    clearContext() {
      if (this.context?.thread_id) this.context_dismissed_thread_id = this.context.thread_id;
      this.context = null;
    },
    trackRun(runId: string, label = '') {
      if (!runId) return;
      this.tracked = { ...this.tracked, [runId]: { run_id: runId, label, started_at: Date.now() } };
    },

    /* ---------- 对账恢复：刷新/切页/重连都以 HTTP 为准，不抢未保存编辑 ---------- */
    async refreshAll(showLoading = true) {
      if (import.meta.server) return;
      return this.dedupe('agent:all', async () => {
        if (showLoading && !this.today) this.loading = true;
        try {
          await Promise.allSettled([
            this.refreshToday(), this.refreshConversation(), this.refreshTasks(),
            this.refreshInbox(), this.refreshMemories(), this.refreshGoals(),
            this.refreshSchedules(), this.refreshAuthorizations(), this.refreshAnnouncements(),
          ]);
          this.last_sync_at = new Date().toISOString();
          this.revision += 1;
        } finally {
          this.loading = false;
        }
      });
    },
    async refreshToday() {
      const data = await useApi().get<any>('/agent/today');
      this.today = data;
      if (data?.agent) this.agent = { ...this.agent, ...data.agent };
      this.balance_credits = num(data?.balance_credits, this.balance_credits);
      this.spent_today_credits = num(data?.spent_today_credits, this.spent_today_credits);
      if (Array.isArray(data?.goals)) this.goals = data.goals;
      return data;
    },
    async refreshConversation() {
      const data = await useApi().get<any>('/agent/conversation?limit=100');
      this.messages = Array.isArray(data?.messages) ? data.messages : [];
      if (data?.agent) this.agent = { ...this.agent, ...data.agent };
      return data;
    },
    async refreshTasks() {
      const data = await useApi().get<any>('/agent/tasks?limit=50');
      const next = Array.isArray(data?.tasks) ? data.tasks : [];
      for (const t of next) {
        const prev = prevTaskStatus.get(String(t.id));
        if (!firstTaskSync && prev && isAgentRunning(prev) && isAgentTerminal(t.status)) {
          const label = String(t.goal ?? '委托');
          this.completed_notices = [
            { run_id: String(t.id), label, status: String(t.status), at: Date.now() },
            ...this.completed_notices,
          ].slice(0, 10);
          try { notify(t.status === 'completed' ? `Agent 已推进到待发布：${label}` : `Agent 任务${agentStatusLabel(t.status)}：${label}`); } catch { /* noop */ }
        }
        prevTaskStatus.set(String(t.id), String(t.status));
        if (isAgentRunning(t.status)) this.trackRun(String(t.id), String(t.goal ?? ''));
      }
      firstTaskSync = false;
      this.tasks = next;
      return data;
    },
    async refreshTaskDetail(id: string) {
      const data = await useApi().get<any>(`/agent/tasks/${encodeURIComponent(id)}`);
      const detail = normalizeTaskDetail(data);
      if (detail) {
        this.task_details = { ...this.task_details, [id]: detail };
        this.trackRun(id, detail.goal);
        await this.executeClientSteps(detail);
      }
      return detail;
    },
    async refreshInbox() {
      const data = await useApi().get<any>('/agent/inbox?status=pending&limit=50');
      this.inbox = Array.isArray(data?.items) ? data.items : [];
      this.pending_count = num(data?.pending_count, this.inbox.length);
      return data;
    },
    async refreshMemories() {
      const ws = this.workspace_id ? `?workspace_id=${encodeURIComponent(this.workspace_id)}` : '';
      const data = await useApi().get<any>(`/agent/memories${ws}`);
      const list = Array.isArray(data?.memories) ? data.memories : Array.isArray(data) ? data : [];
      this.memories = list.map((m: any) => ({
        ...m,
        value: m.value ?? parseJson(m.value_json ?? m.content),
        layer: String(m.layer ?? m.scope ?? 'preference'),
        status: String(m.status ?? 'active'),
      }));
      return data;
    },
    async refreshGoals() {
      const data = await useApi().get<any>('/agent/goals');
      this.goals = Array.isArray(data?.goals) ? data.goals : [];
      return data;
    },
    async refreshSchedules() {
      const data = await useApi().get<any>('/agent/schedules');
      this.schedules = Array.isArray(data?.schedules) ? data.schedules : [];
      return data;
    },
    async refreshAuthorizations() {
      const data = await useApi().get<any>('/agent/authorizations');
      this.authorizations = Array.isArray(data?.authorizations) ? data.authorizations : [];
      if (data?.agent) {
        this.agent = { ...this.agent, ...data.agent };
        if (data.agent.autonomy_level) this.autonomy_level = data.agent.autonomy_level;
      }
      this.spent_today_credits = num(data?.spent_today_credits, this.spent_today_credits);
      return data;
    },
    async refreshAnnouncements() {
      if (!this.workspace_id) return null;
      try {
        const data = await useApi().get<any>(`/workspaces/${encodeURIComponent(this.workspace_id)}/announcements`);
        this.announcements = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      } catch { this.announcements = []; }
      return this.announcements;
    },

    /* ---------- 对话：统一走后端分流，删前端正则 ---------- */
    async sendMessage(text?: string, opts: { autonomy_level?: AutonomyLevel } = {}) {
      const message = String(text ?? this.draft).trim();
      if (!message) return null;
      if (text === undefined) this.draft = '';
      this.sending_count += 1;
      this.error = '';
      const optimisticId = `local-${Date.now()}-${Math.random()}`;
      this.messages = [...this.messages, {
        id: optimisticId, role: 'user', content: message, run_id: null,
        created_at: new Date().toISOString(), payload: {},
      }];
      try {
        const data = await useApi().post<any>('/agent/messages', {
          message,
          workspace_id: this.workspace_id || undefined,
          thread_id: this.context?.thread_id || undefined,
          title: this.context?.title || undefined,
          stage: this.context?.stage || undefined,
          autonomy_level: opts.autonomy_level ?? this.autonomy_level,
        });
        const runId = String(data?.run?.id ?? data?.run_id ?? '');
        if (runId) {
          this.trackRun(runId, message);
          const detail = normalizeTaskDetail(data);
          if (detail) this.task_details = { ...this.task_details, [runId]: detail };
        }
        this.notice = String(data?.answer ?? '');
        await Promise.allSettled([this.refreshConversation(), this.refreshTasks(), this.refreshInbox(), this.refreshToday()]);
        if (runId) await this.refreshTaskDetail(runId).catch(() => null);
        return data;
      } catch (e: any) {
        this.error = e?.message ?? '发送失败';
        this.messages = this.messages.filter((m: any) => m.id !== optimisticId);
        if (text === undefined && !this.draft) this.draft = message;
        throw e;
      } finally {
        this.sending_count = Math.max(0, this.sending_count - 1);
      }
    },

    /* ---------- 任务动作 ---------- */
    async taskAction(id: string, action: 'cancel' | 'pause' | 'retry') {
      return this.runBusy(`task:${action}:${id}`, async () => {
        const data = await useApi().post<any>(`/agent/tasks/${encodeURIComponent(id)}/${action}`, {});
        await Promise.allSettled([this.refreshTasks(), this.refreshInbox(), this.refreshToday()]);
        await this.refreshTaskDetail(id).catch(() => null);
        return data;
      });
    },
    /** client 工具回填验真：只执行已知安全的导航类，未知不假成功、留待人工 */
    async executeClientSteps(detail: any) {
      const steps = (detail?.steps ?? []).filter((s: any) =>
        s.status === 'awaiting_client' || (s.tool_kind === 'client' && s.status === 'running'));
      for (const step of steps) {
        const href = String(step.args?.href ?? step.args?.url ?? step.args?.path ?? '');
        const tool = String(step.tool ?? '');
        if (!href.startsWith('/') || !/(navigate|open|goto)/.test(tool)) continue;
        try {
          await navigateTo(href);
          await useApi().post(`/agent/tasks/${encodeURIComponent(detail.id)}/client-result`, {
            step_id: step.id, ok: true, result: { href, navigated: true },
          });
        } catch (e: any) {
          await useApi().post(`/agent/tasks/${encodeURIComponent(detail.id)}/client-result`, {
            step_id: step.id, ok: false, error: String(e?.message ?? '导航失败'),
          }).catch(() => null);
        }
      }
    },
    async decideConfirmation(conf: any, approved: boolean, budgetCredits?: number) {
      return this.runBusy(`confirm:${conf.id}`, async () => {
        const inboxItem = this.inbox.find((i: any) => String(i.target_id ?? '') === String(conf.id));
        let data: any;
        if (inboxItem) {
          data = await useApi().post<any>(`/agent/inbox/${encodeURIComponent(inboxItem.id)}/decide`, {
            decision: approved ? 'approve' : 'reject',
            approved,
            version: conf.version,
            ...(budgetCredits !== undefined ? { budget_credits: budgetCredits, budgetCredits } : {}),
          });
        } else {
          data = await useApi().post<any>(`/assistant/confirmations/${encodeURIComponent(conf.id)}/decide`, {
            approved,
            version: conf.version,
            ...(budgetCredits !== undefined ? { budget_credits: budgetCredits, budgetCredits } : {}),
          });
        }
        await Promise.allSettled([this.refreshTasks(), this.refreshInbox(), this.refreshToday(), this.refreshConversation()]);
        return data;
      });
    },
    async answerClarification(conf: any, answers: Record<string, string>) {
      return this.runBusy(`confirm:${conf.id}`, async () => {
        const inboxItem = this.inbox.find((i: any) => String(i.target_id ?? '') === String(conf.id));
        let data: any;
        if (inboxItem) {
          data = await useApi().post<any>(`/agent/inbox/${encodeURIComponent(inboxItem.id)}/decide`, {
            decision: 'approve', answers, version: conf.version,
          });
        } else {
          data = await useApi().post<any>(`/assistant/confirmations/${encodeURIComponent(conf.id)}/answer`, {
            answers, version: conf.version,
          });
        }
        await Promise.allSettled([this.refreshTasks(), this.refreshInbox(), this.refreshToday(), this.refreshConversation()]);
        return data;
      });
    },

    /* ---------- 收件箱就地处理 ---------- */
    async decideInbox(item: any, decision: 'approve' | 'reject' | 'dismiss', extra: Record<string, any> = {}) {
      return this.runBusy(`inbox:${item.id}`, async () => {
        const data = await useApi().post<any>(`/agent/inbox/${encodeURIComponent(item.id)}/decide`, {
          decision,
          approved: decision === 'approve',
          ...extra,
        });
        await Promise.allSettled([
          this.refreshInbox(), this.refreshTasks(), this.refreshToday(),
          this.refreshMemories(), this.refreshConversation(),
        ]);
        const runId = String(item.run_id ?? data?.result?.run?.id ?? '');
        if (runId) await this.refreshTaskDetail(runId).catch(() => null);
        return data;
      });
    },

    /* ---------- 记忆 / 目标 ---------- */
    async createMemory(body: Record<string, any>) {
      const data = await useApi().post<any>('/agent/memories', {
        workspace_id: this.workspace_id || undefined, ...body,
      });
      await this.refreshMemories();
      return data;
    },
    async updateMemory(id: string, body: Record<string, any>) {
      const api: any = useApi();
      const data = api.patch
        ? await api.patch(`/agent/memories/${encodeURIComponent(id)}`, body)
        : await fetch(`${useRuntimeConfig().public.apiBase}/agent/memories/${encodeURIComponent(id)}`, {
          method: 'PATCH', credentials: 'include',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }).then(async (r) => { if (!r.ok) throw new Error(`保存失败（${r.status}）`); return r.json(); });
      await Promise.allSettled([this.refreshMemories(), this.refreshInbox()]);
      return data;
    },
    async deleteMemory(id: string) {
      const data = await useApi().del<any>(`/agent/memories/${encodeURIComponent(id)}`);
      await Promise.allSettled([this.refreshMemories(), this.refreshInbox()]);
      return data;
    },
    async createGoal(body: Record<string, any>) {
      const data = await useApi().post<any>('/agent/goals', {
        workspace_id: this.workspace_id || undefined, ...body,
      });
      await Promise.allSettled([this.refreshGoals(), this.refreshToday()]);
      return data;
    },
    async updateGoal(id: string, body: Record<string, any>) {
      const api: any = useApi();
      const data = await api.patch(`/agent/goals/${encodeURIComponent(id)}`, body);
      await Promise.allSettled([this.refreshGoals(), this.refreshToday()]);
      return data;
    },

    /* ---------- 定时委托 / 授权 / 全局暂停 ---------- */
    async createSchedule(body: Record<string, any>) {
      const data = await useApi().post<any>('/agent/schedules', {
        workspace_id: this.workspace_id || undefined, ...body,
      });
      await this.refreshSchedules();
      return data;
    },
    async updateSchedule(id: string, body: Record<string, any>) {
      const api: any = useApi();
      const data = await api.patch(`/agent/schedules/${encodeURIComponent(id)}`, body);
      await this.refreshSchedules();
      return data;
    },
    async saveAuthorizations(body: Record<string, any>) {
      const data = await useApi().put<any>('/agent/authorizations', body);
      await this.refreshAuthorizations();
      return data;
    },
    async setPaused(paused: boolean) {
      return this.runBusy('agent:pause', async () => {
        const data = await useApi().post<any>('/agent/pause', { paused });
        if (data?.agent) this.agent = { ...this.agent, ...data.agent };
        else this.agent = { ...this.agent, paused };
        await Promise.allSettled([this.refreshToday(), this.refreshAuthorizations()]);
        return data;
      });
    },
    async reviewWriteback() {
      return this.runBusy('agent:review', async () => {
        const data = await useApi().post<any>('/agent/review/writeback', {
          workspace_id: this.workspace_id || undefined, days: 7,
        });
        await Promise.allSettled([this.refreshInbox(), this.refreshMemories(), this.refreshTasks()]);
        return data;
      });
    },
  },
});
