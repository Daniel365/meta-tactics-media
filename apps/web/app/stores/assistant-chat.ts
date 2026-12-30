import { defineStore } from 'pinia';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * 对话式 AI 助手 store（2026-12-27 定版，替代五页签工作台 store）。
 * 形态就是一个对话：用户说话，助手执行；过程折叠在对话里，确认卡内嵌，
 * 产物可点。没有今日/任务/记忆/收件箱管理面——记忆、目标、定时、预算
 * 都在对话里说（后端 Planner/工具/确认/预算闸门不变）。
 * 真相源是后端 /api/agent/messages + conversation + tasks/:id（run 落库），
 * 切页/刷新回来对话与进行中的活都在。价格与权限后端定，前端不算价。
 */

export const RUN_STATUS_LABELS: Record<string, string> = {
  awaiting_approval: '等你批准预算',
  awaiting_step_confirmation: '等你确认下一步',
  awaiting_clarify: '等你回答',
  awaiting_clarification: '等你回答',
  awaiting_client: '正在打开页面',
  running: '正在做',
  waiting_external: '等生成完成',
  paused: '已暂停',
  completed: '做完了 · 待发布',
  cancelled: '已取消',
  failed: '没做成',
  failed_final: '没做成',
  pending: '排队中',
  succeeded: '完成',
  skipped: '跳过',
};
export const runStatusLabel = (s?: string) => RUN_STATUS_LABELS[String(s ?? '')] ?? '处理中';

export const TOOL_LABELS: Record<string, string> = {
  'user.context': '看上下文',
  'user.assets': '查资产',
  'user.quote': '报价',
  'user.topics': '选题',
  'user.draft': '成稿',
  'user.production': '成片',
  'user.cover': '封面',
  'user.repurpose': '一稿多吃',
  'user.publish_preview': '待发布预览',
  'user.publish': '发布',
  'user.review': '复盘',
};
export const toolLabel = (tool?: string, title?: string) =>
  String(title || '').trim() || TOOL_LABELS[String(tool ?? '')] || String(tool ?? '一步');

const RUNNING = new Set([
  'running', 'waiting_external', 'awaiting_client',
  'awaiting_step_confirmation', 'awaiting_approval', 'awaiting_clarify', 'awaiting_clarification',
]);
const TERMINAL = new Set(['completed', 'cancelled', 'failed', 'failed_final']);
export const isRunRunning = (s?: string) => RUNNING.has(String(s ?? ''));
export const isRunTerminal = (s?: string) => TERMINAL.has(String(s ?? ''));
export const isRunWaitingUser = (s?: string) =>
  ['awaiting_approval', 'awaiting_step_confirmation', 'awaiting_clarify', 'awaiting_clarification'].includes(String(s ?? ''));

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

export function normalizeRun(raw: any): any | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = raw.run && typeof raw.run === 'object' ? raw.run : raw;
  const id = String(run.id ?? raw.id ?? '');
  if (!id) return null;
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : Array.isArray(run.steps) ? run.steps : [];
  const confRaw = Array.isArray(raw.confirmations) ? raw.confirmations
    : Array.isArray(run.confirmations) ? run.confirmations
      : raw.confirmation ? [raw.confirmation] : [];
  const artRaw = Array.isArray(raw.artifacts) ? raw.artifacts : Array.isArray(run.artifacts) ? run.artifacts : [];
  const threadId = String(run.thread_id ?? run.threadId ?? '');
  return {
    id,
    goal: String(run.goal ?? run.title ?? ''),
    status: String(run.status ?? 'running'),
    thread_id: threadId,
    budget_credits: run.budget_credits ?? run.budgetCredits ?? null,
    total_credits: num(run.total_credits ?? run.totalCredits),
    spent_credits: num(run.spent_credits ?? raw.spent_credits),
    quote: raw.quote ?? run.quote ?? null,
    created_at: String(run.created_at ?? ''),
    steps: stepsRaw.map((s: any, i: number) => ({
      id: String(s.id ?? s.step_id ?? `${id}-step-${i}`),
      idx: num(s.idx ?? s.index, i),
      tool: String(s.tool ?? s.name ?? ''),
      title: toolLabel(s.tool ?? s.name, s.title),
      status: String(s.status ?? 'pending'),
      credits: num(s.credits),
      tool_kind: String(s.tool_kind ?? s.toolKind ?? ''),
      args: parseJson(s.args ?? s.args_json),
      error: String(s.error ?? s.error_message ?? ''),
    })).sort((a: any, b: any) => a.idx - b.idx),
    confirmations: confRaw.filter(Boolean).map((c: any) => ({
      id: String(c.id ?? ''),
      type: String(c.type ?? 'generic'),
      title: String(c.title ?? ''),
      status: String(c.status ?? 'pending'),
      version: num(c.version, 1),
      payload: parseJson(c.payload ?? c.payload_json),
    })).filter((c: any) => c.id),
    artifacts: artRaw.map((a: any, i: number) => ({
      id: String(a.id ?? `${id}-artifact-${i}`),
      kind: String(a.kind ?? a.type ?? ''),
      summary: String(a.summary ?? a.title ?? a.kind ?? '产物'),
      href: artifactHref(a, threadId),
    })),
  };
}

let offEvents: Array<() => void> = [];
let pollTimer: ReturnType<typeof setInterval> | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
const prevStatus = new Map<string, string>();
let firstSync = true;

export const useAssistantChatStore = defineStore('assistant-chat', {
  state: () => ({
    started: false,
    workspace_id: '',
    loaded: false,
    error: '',
    messages: [] as any[],
    runs: {} as Record<string, any>,
    draft: '',
    sending_count: 0,
    busy_keys: [] as string[],
    revision: 0,
  }),
  getters: {
    runList: (s) => Object.values(s.runs).sort((a: any, b: any) =>
      String(a.created_at).localeCompare(String(b.created_at))),
    activeRuns(): any[] { return this.runList.filter((r: any) => isRunRunning(r.status)); },
    waitingRuns(): any[] { return this.runList.filter((r: any) => isRunWaitingUser(r.status)); },
    /** 对话里没挂消息的进行中活（定时/别处发起），在对话底部露出来，不另开任务页 */
    unlinkedActiveRuns(s): any[] {
      const linked = new Set(s.messages.map((m: any) => String(m.run_id ?? '')).filter(Boolean));
      return Object.values(s.runs).filter((r: any) => isRunRunning(r.status) && !linked.has(r.id));
    },
    pillText(): string {
      if (this.waitingRuns.length) return '等你确认 · 点开看看';
      const active = this.activeRuns;
      if (active.length) {
        const step = active[0].steps?.find((s: any) => ['running', 'waiting_external'].includes(s.status));
        return step ? `正在${step.title}…` : '正在做…';
      }
      if (this.sending_count) return '正在想…';
      return 'AI 助手 · 说一句话交给我';
    },
    isBusy: (s) => (key: string) => s.busy_keys.includes(key),
  },
  actions: {
    start(workspaceId = '') {
      if (import.meta.server) return;
      if (workspaceId) this.workspace_id = workspaceId;
      if (this.started) { void this.refresh(); return; }
      this.started = true;
      const realtime = useRealtimeStore();
      const onEvent = () => this.scheduleRefresh();
      offEvents = [
        realtime.on('assistant:event', onEvent),
        realtime.on('agent:step', onEvent),
        realtime.onResync(() => { void this.refresh(); }),
      ];
      pollTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (this.activeRuns.length) void this.refreshRuns();
      }, 4000);
      void this.refresh();
    },
    reset() {
      for (const off of offEvents) off();
      offEvents = [];
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = null;
      prevStatus.clear();
      firstSync = true;
      this.$reset();
    },
    scheduleRefresh() {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => { refreshTimer = null; void this.refresh(); }, 400);
    },
    setBusy(key: string, on: boolean) {
      this.busy_keys = on ? [...new Set([...this.busy_keys, key])] : this.busy_keys.filter((k) => k !== key);
    },
    async runBusy<T>(key: string, fn: () => Promise<T>): Promise<T> {
      this.setBusy(key, true);
      try { return await fn(); } finally { this.setBusy(key, false); }
    },
    upsertRun(raw: any) {
      const detail = normalizeRun(raw);
      if (!detail) return null;
      const prev = prevStatus.get(detail.id);
      if (!firstSync && prev && isRunRunning(prev) && isRunTerminal(detail.status)) {
        try {
          notify(detail.status === 'completed'
            ? `AI 助手做完了，已到待发布：${detail.goal}`
            : `AI 助手${runStatusLabel(detail.status)}：${detail.goal}`);
        } catch { /* noop */ }
      }
      prevStatus.set(detail.id, detail.status);
      this.runs = { ...this.runs, [detail.id]: detail };
      void this.executeClientSteps(detail);
      return detail;
    },
    async refresh() {
      if (import.meta.server) return;
      try {
        const data = await useApi().get<any>('/agent/conversation?limit=100');
        this.messages = Array.isArray(data?.messages) ? data.messages : [];
        this.loaded = true;
        await this.refreshRuns();
        this.revision += 1;
      } catch { /* 未登录/离线时保持空对话，不报错刷屏 */ }
    },
    async refreshRuns() {
      const linked = [...new Set(this.messages.map((m: any) => String(m.run_id ?? '')).filter(Boolean))].slice(-12);
      let active: string[] = [];
      try {
        const data = await useApi().get<any>('/agent/tasks?limit=20');
        const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
        active = tasks.filter((t: any) => isRunRunning(t.status)).map((t: any) => String(t.id));
        for (const t of tasks) {
          if (!this.runs[String(t.id)] && isRunRunning(t.status)) this.upsertRun(t);
        }
      } catch { /* noop */ }
      const ids = [...new Set([...linked, ...active])];
      await Promise.allSettled(ids.map((id) => this.refreshRun(id)));
      firstSync = false;
    },
    async refreshRun(id: string) {
      const data = await useApi().get<any>(`/agent/tasks/${encodeURIComponent(id)}`);
      return this.upsertRun(data);
    },
    /** 说一句话：后端自己判断是直答还是开干，前端不分流、不选模式、不报价 */
    async send(text?: string, context: { thread_id?: string; title?: string; stage?: string } = {}) {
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
          thread_id: context.thread_id || undefined,
          title: context.title || undefined,
          stage: context.stage || undefined,
        });
        if (data?.run?.id) this.upsertRun(data);
        await this.refresh();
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
    async decide(conf: any, approved: boolean, budgetCredits?: number) {
      return this.runBusy(`confirm:${conf.id}`, async () => {
        const data = await useApi().post<any>(`/assistant/confirmations/${encodeURIComponent(conf.id)}/decide`, {
          approved,
          version: conf.version,
          ...(budgetCredits !== undefined ? { budget_credits: budgetCredits } : {}),
        });
        await this.refresh();
        return data;
      });
    },
    /** 分析确认卡批准/取消：接后端 decide 接口，批准后等运行终态再刷新对话（简报回对话） */
    async decideAnalysis(conf: any, approved: boolean) {
      return this.runBusy(`analysis-confirm:${conf.id}`, async () => {
        const data = await useApi().post<any>(
          `/analysis/assistant/confirmations/${encodeURIComponent(conf.id)}/decide`,
          { approved, budget_credits: conf.budget_credits });
        if (approved && data?.run?.id && data.run.status === 'running') {
          for (let i = 0; i < 45; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            try {
              const runs = await useApi().get<any>('/analysis/runs?limit=3');
              const run = (runs?.runs ?? []).find((r: any) => r.id === data.run.id);
              if (run && run.status !== 'running') { data.run = run; break; }
            } catch { break; }
          }
        }
        await this.refresh();
        return data;
      });
    },
    async answer(conf: any, answers: Record<string, string>) {
      return this.runBusy(`confirm:${conf.id}`, async () => {
        const data = await useApi().post<any>(`/assistant/confirmations/${encodeURIComponent(conf.id)}/answer`, {
          answers, version: conf.version,
        });
        await this.refresh();
        return data;
      });
    },
    async runAction(id: string, action: 'cancel' | 'pause' | 'retry') {
      return this.runBusy(`run:${action}:${id}`, async () => {
        const data = await useApi().post<any>(`/agent/tasks/${encodeURIComponent(id)}/${action}`, {});
        await this.refresh();
        return data;
      });
    },
    /** client 工具只执行已知安全的导航，未知不假成功 */
    async executeClientSteps(detail: any) {
      const steps = (detail?.steps ?? []).filter((s: any) =>
        s.status === 'awaiting_client' || (s.tool_kind === 'client' && s.status === 'running'));
      for (const step of steps) {
        const href = String(step.args?.href ?? step.args?.url ?? step.args?.path ?? '');
        if (!href.startsWith('/') || !/(navigate|open|goto)/.test(String(step.tool ?? ''))) continue;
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
  },
});
