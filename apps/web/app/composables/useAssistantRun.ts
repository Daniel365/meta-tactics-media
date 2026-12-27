import { computed, reactive } from 'vue';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * AI 助手 run（P0）前端状态：陪跑 companion / 一步到位 one_shot。
 * 后端契约（字段防御解析，兼容扁平 run 与 {run,...} 两种返回）：
 *   POST /assistant/runs {goal,mode,budgetCredits?} -> {run,quote,confirmation}
 *   GET  /assistant/runs/:id -> run + steps[] + confirmations[](pending) + artifacts[]
 *   POST /assistant/runs/:id/steps/:stepId/confirm {approved}
 *   POST /assistant/confirmations/:id/decide {approved,version,budgetCredits?}
 *   POST /assistant/confirmations/:id/answer {answers,version}（澄清；未就绪时明示错误）
 *   POST /assistant/runs/:id/cancel
 *   Socket assistant:event 推送；断线重连（onResync）重拉快照。
 * 价格只展示后端报价，前端不算价、不作支付依据。
 */
export type AssistantMode = 'companion' | 'one_shot';

/** 发布预授权（P1）：默认关闭、仅本次运行有效，不跨运行、不作默认勾选 */
export interface PublishPreauth {
  platforms: string[];
  accountIds: string[];
  windowStart: string;
  windowEnd: string;
}

export interface AssistantStep {
  id: string;
  idx: number;
  tool: string;
  title: string;
  status: string;
  credits: number;
  risk: string;
  confirmRequired: boolean;
  /** 专家子 agent 标识（后端 step.subagent/agent/role，缺省按工具映射展示） */
  subagent: string;
  args: Record<string, any>;
  result: Record<string, any> | null;
}
export interface AssistantConfirmation {
  id: string;
  type: string;
  title: string;
  status: string;
  version: number;
  payload: Record<string, any>;
}
export interface AssistantArtifact {
  id: string;
  kind: string;
  refId: string;
  summary: string;
}
export interface AssistantRun {
  id: string;
  goal: string;
  mode: AssistantMode;
  status: string;
  budgetCredits: number | null;
  totalCredits: number;
  currentStep: number;
  steps: AssistantStep[];
  confirmations: AssistantConfirmation[];
  artifacts: AssistantArtifact[];
}
export interface AssistantQuote {
  totalCredits: number;
  steps: Array<{ tool: string; title: string; credits: number; breakdown: Array<{ label: string; credits: number }> }>;
}

export const ASSISTANT_TOOL_LABELS: Record<string, string> = {
  'user.context': '读取上下文（工作台/余额/资产）',
  'user.assets': '查询数字人/音色/技能/模型资产',
  'user.quote': '后端重算报价',
  'user.topics': '选题候选（采集免费）',
  'user.draft': '生成成稿',
  'user.production': '生成成片',
  'user.cover': '生成封面',
  'user.publish_preview': '发布预览（只预览不发布）',
  'admin.inspect': '只读巡检（服务/任务/账本聚合）',
  'admin.failures': '失败任务研判（聚合）',
  'admin.credits_scan': '积分异常扫描与退分提议清单',
  'admin.refund_execute': '确认后宿主执行退分并回读账本',
};
export const assistantToolLabel = (tool: string) => ASSISTANT_TOOL_LABELS[tool] ?? tool ?? '未知工具';

/** 五专家（agent-as-tool）展示名；步骤徽标优先后端 subagent，缺省按工具归属映射 */
export const ASSISTANT_EXPERT_LABELS: Record<string, string> = {
  topic: '选题策划', topics: '选题策划', 'topic-planner': '选题策划',
  writer: '编剧', script: '编剧', screenwriter: '编剧',
  visual: '视觉导演', director: '视觉导演', 'visual-director': '视觉导演',
  distribution: '分发运营', publish: '分发运营', operator: '分发运营',
  review: '复盘分析', analyst: '复盘分析',
};
const TOOL_EXPERT: Record<string, string> = {
  'user.topics': '选题策划', 'user.draft': '编剧',
  'user.production': '视觉导演', 'user.cover': '视觉导演',
  'user.publish_preview': '分发运营', 'user.publish': '分发运营',
  'user.repurpose': '分发运营', 'user.review': '复盘分析',
};
export function assistantExpertLabel(step: Pick<AssistantStep, 'tool' | 'subagent'>): string {
  const raw = String(step.subagent ?? '').trim();
  if (raw) return ASSISTANT_EXPERT_LABELS[raw] ?? ASSISTANT_EXPERT_LABELS[raw.toLowerCase()] ?? raw;
  return TOOL_EXPERT[step.tool] ?? '主助手';
}

export const ASSISTANT_STATUS_LABELS: Record<string, string> = {
  awaiting_approval: '待批准整单预算',
  awaiting_step_confirmation: '待逐阶段确认',
  awaiting_clarification: '待回答澄清问题',
  running: '执行中',
  waiting_external: '等待业务任务完成',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败',
  pending: '待执行',
  succeeded: '已完成',
  skipped: '已跳过',
  failed_final: '失败',
  approved: '已批准',
  rejected: '已拒绝',
  expired: '已过期',
};
export const assistantStatusLabel = (s: string) => ASSISTANT_STATUS_LABELS[s] ?? s ?? '未知状态';

const TERMINAL = new Set(['completed', 'cancelled', 'failed']);
export const isAssistantTerminal = (s: string) => TERMINAL.has(s);

function parseJson(v: unknown): Record<string, any> {
  if (v && typeof v === 'object') return v as Record<string, any>;
  if (typeof v === 'string' && v.trim()) {
    try { const p = JSON.parse(v); return p && typeof p === 'object' ? p : {}; } catch { return {}; }
  }
  return {};
}
const num = (v: unknown, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

export function normalizeAssistantRun(raw: any): AssistantRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const run = raw.run && typeof raw.run === 'object' ? raw.run : raw;
  const id = String(run.id ?? raw.runId ?? '');
  if (!id) return null;
  const stepsRaw: any[] = Array.isArray(raw.steps) ? raw.steps : Array.isArray(run.steps) ? run.steps : [];
  const confRaw: any[] = Array.isArray(raw.confirmations) ? raw.confirmations
    : Array.isArray(run.confirmations) ? run.confirmations
    : raw.confirmation ? [raw.confirmation] : [];
  const artRaw: any[] = Array.isArray(raw.artifacts) ? raw.artifacts : Array.isArray(run.artifacts) ? run.artifacts : [];
  return {
    id,
    goal: String(run.goal ?? ''),
    mode: run.mode === 'one_shot' ? 'one_shot' : 'companion',
    status: String(run.status ?? 'running'),
    budgetCredits: run.budgetCredits ?? run.budget_credits ?? null,
    totalCredits: num(run.totalCredits ?? run.total_credits),
    currentStep: num(run.currentStep ?? run.current_step),
    steps: stepsRaw.map((s: any, i: number) => ({
      id: String(s.id ?? s.stepId ?? `${id}-step-${i}`),
      idx: num(s.idx ?? s.index, i),
      tool: String(s.tool ?? s.name ?? ''),
      title: String(s.title ?? '') || assistantToolLabel(String(s.tool ?? s.name ?? '')),
      status: String(s.status ?? 'pending'),
      credits: num(s.credits),
      risk: String(s.risk ?? ''),
      // DB 步骤行不带 confirmRequired：写/扣费工具（risk 非 read）默认需逐阶段确认
      confirmRequired: typeof s.confirmRequired === 'boolean' ? s.confirmRequired : String(s.risk ?? '') !== '' && String(s.risk) !== 'read',
      subagent: String(s.subagent ?? s.agent ?? s.role ?? parseJson(s.args ?? s.args_json).subagent ?? ''),
      args: parseJson(s.args ?? s.args_json),
      result: (s.result ?? s.result_json) ? parseJson(s.result ?? s.result_json) : null,
    })).sort((a, b) => a.idx - b.idx),
    confirmations: confRaw.filter(Boolean).map((c: any) => ({
      id: String(c.id ?? ''),
      type: String(c.type ?? 'generic'),
      title: String(c.title ?? ''),
      status: String(c.status ?? 'pending'),
      version: num(c.version, 1),
      payload: parseJson(c.payload ?? c.payload_json),
    })).filter((c) => c.id && c.status === 'pending'),
    artifacts: artRaw.map((a: any, i: number) => ({
      id: String(a.id ?? `${id}-artifact-${i}`),
      kind: String(a.kind ?? a.type ?? ''),
      refId: String(a.refId ?? a.ref_id ?? ''),
      summary: String(a.summary ?? a.title ?? ''),
    })),
  };
}

export function normalizeAssistantQuote(raw: any): AssistantQuote | null {
  const q = raw?.quote ?? raw;
  if (!q || typeof q !== 'object' || !('totalCredits' in q || 'total_credits' in q || Array.isArray(q.steps))) return null;
  return {
    totalCredits: num(q.totalCredits ?? q.total_credits),
    steps: (Array.isArray(q.steps) ? q.steps : []).map((s: any) => ({
      tool: String(s.tool ?? ''),
      title: String(s.title ?? '') || assistantToolLabel(String(s.tool ?? '')),
      credits: num(s.credits),
      breakdown: (Array.isArray(s.breakdown) ? s.breakdown : []).map((b: any) => ({
        label: String(b.label ?? ''), credits: num(b.credits),
      })),
    })),
  };
}

interface State {
  mode: AssistantMode;
  goal: string;
  budgetInput: string;
  run: AssistantRun | null;
  quote: AssistantQuote | null;
  busy: string;
  error: string;
  notice: string;
  /** 发布预授权表单（默认关闭；开启后须选平台/账号/时间窗才可提交） */
  publishEnabled: boolean;
  publishPlatforms: string[];
  publishAccountIds: string[];
  publishWindowStart: string;
  publishWindowEnd: string;
}
const state = reactive<State>({
  mode: 'companion', goal: '', budgetInput: '',
  run: null, quote: null, busy: '', error: '', notice: '',
  publishEnabled: false, publishPlatforms: [], publishAccountIds: [],
  publishWindowStart: '', publishWindowEnd: '',
});

/** 组装 publishPreauth：未开启返回 undefined（不带字段）；开启但不完整直接抛错明示，不静默降级 */
function buildPublishPreauth(): PublishPreauth | undefined {
  if (!state.publishEnabled) return undefined;
  if (!state.publishPlatforms.length) throw new Error('已开启发布预授权：请至少选择一个发布平台');
  if (!state.publishAccountIds.length) throw new Error('已开启发布预授权：请至少选择一个发布账号');
  const start = new Date(state.publishWindowStart);
  const end = new Date(state.publishWindowEnd);
  if (!state.publishWindowStart || Number.isNaN(start.getTime())) throw new Error('已开启发布预授权：请填写授权开始时间');
  if (!state.publishWindowEnd || Number.isNaN(end.getTime())) throw new Error('已开启发布预授权：请填写授权结束时间');
  if (end.getTime() <= start.getTime()) throw new Error('发布预授权时间窗无效：结束时间须晚于开始时间');
  return {
    platforms: [...state.publishPlatforms],
    accountIds: [...state.publishAccountIds],
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
  };
}

let cachedApi: any = null;
let subscribed = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function errText(e: any, prefix: string): string {
  const status = e?.status ? `（${e.status}）` : '';
  return `${prefix}${status}：${e?.message ?? '未知错误'}`;
}

async function refresh() {
  if (!state.run?.id || !cachedApi) return;
  try {
    const data = await cachedApi.get(`/assistant/runs/${encodeURIComponent(state.run.id)}`);
    const run = normalizeAssistantRun(data);
    if (run) state.run = run;
  } catch (e: any) {
    state.error = errText(e, '刷新助手进度失败');
  }
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(); }, 250);
}

function ensureSubscribed() {
  if (subscribed || import.meta.server) return;
  subscribed = true;
  try {
    const realtime = useRealtimeStore();
    realtime.on('assistant:event', (p: any) => {
      const runId = String(p?.runId ?? p?.run_id ?? p?.payload?.runId ?? '');
      if (!state.run || !runId || runId === state.run.id) scheduleRefresh();
    });
    // 断线重连后漏推事件以 HTTP 快照为准
    realtime.onResync(() => { void refresh(); });
  } catch { /* realtime 未就绪时靠手动刷新/操作回包，不静默假装已连接 */ }
}

async function applyResult(data: any, okNotice = '') {
  const run = normalizeAssistantRun(data);
  if (run) state.run = run;
  const quote = normalizeAssistantQuote(data);
  if (quote) state.quote = quote;
  if (data?.alreadyDecided) {
    state.notice = '这张确认卡已在其他端处理，已刷新最新状态。';
    await refresh();
    return;
  }
  if (data?.paused === 'budget_exceeded') {
    state.notice = '已暂停：整单积分超过已批准预算，需重新批准预算后继续。';
    await refresh();
    return;
  }
  if (okNotice) state.notice = okNotice;
  // 回包可能只带部分字段，再拉一次快照对齐 steps/confirmations/artifacts
  if (state.run?.id) await refresh();
}

export function useAssistantRun() {
  try { if (!cachedApi) cachedApi = useApi(); } catch { /* setup 外调用时下方动作会明示 */ }
  ensureSubscribed();

  const api = () => {
    if (!cachedApi) { try { cachedApi = useApi(); } catch { /* noop */ } }
    if (!cachedApi) throw new Error('接口未就绪，请刷新页面后重试');
    return cachedApi;
  };
  const runAction = async (busy: string, prefix: string, fn: () => Promise<void>) => {
    if (state.busy) return;
    state.busy = busy;
    state.error = '';
    state.notice = '';
    try { await fn(); } catch (e: any) { state.error = errText(e, prefix); }
    finally { state.busy = ''; }
  };

  const createRun = () => runAction('create', '创建助手任务失败', async () => {
    const goal = state.goal.trim();
    if (!goal) throw new Error('先填写目标');
    const budget = state.budgetInput.trim() === '' ? undefined : Math.max(0, Math.floor(Number(state.budgetInput) || 0));
    const publishPreauth = buildPublishPreauth();
    const data = await api().post('/assistant/runs', {
      goal, mode: state.mode,
      ...(budget !== undefined ? { budgetCredits: budget } : {}),
      ...(publishPreauth ? { publishPreauth } : {}),
    });
    await applyResult(data, state.mode === 'one_shot'
      ? '一步到位：批准预算后连续执行，超预算会暂停。'
      : '陪跑模式：每一步动手前先问你。'); 
    if (!state.run) throw new Error('后端未返回 run，已停止（不假成功）');
  });

  const decideConfirmation = (conf: AssistantConfirmation, approved: boolean, budgetCredits?: number) =>
      runAction(`decide:${conf.id}`, approved ? '批准失败' : '拒绝失败', async () => {
        // 计划批准时可一并带发布预授权（默认关闭；拒绝时不带）
        const publishPreauth = approved ? buildPublishPreauth() : undefined;
        const data = await api().post(`/assistant/confirmations/${encodeURIComponent(conf.id)}/decide`, {
          approved, version: conf.version,
          ...(budgetCredits !== undefined ? { budgetCredits } : {}),
          ...(publishPreauth ? { publishPreauth } : {}),
        });
        await applyResult(data, approved ? '已批准，助手继续执行。' : '已拒绝，本次计划已取消。');
      });

  const confirmStep = (step: AssistantStep, approved: boolean) =>
      runAction(`step:${step.id}`, approved ? '批准本阶段失败' : '跳过本阶段失败', async () => {
        if (!state.run) throw new Error('当前没有进行中的助手任务');
        const data = await api().post(
          `/assistant/runs/${encodeURIComponent(state.run.id)}/steps/${encodeURIComponent(step.id)}/confirm`,
          { approved },
        );
        await applyResult(data, approved ? `已批准「${step.title}」，等待业务任务完成。` : `已跳过「${step.title}」。`);
      });

  const cancelRun = () => runAction('cancel', '取消助手任务失败', async () => {
      if (!state.run) return;
      const data = await api().post(`/assistant/runs/${encodeURIComponent(state.run.id)}/cancel`, {});
      await applyResult(data, '已取消，后续步骤全部跳过。');
    });

  /**
   * 对话入口分流：流水线意图与进行中任务的自然回复由助手内核接，
   * 其余话术返回 false 交回 Agent 对话。确定性规则，不猜价格与权限。
   */
  const handleChat = async (raw: string): Promise<boolean> => {
    const text = raw.trim();
    if (!text) return false;
    const run = state.run;
    const active = !!run && !isAssistantTerminal(run.status);
    const approveWords = /^(批准|批准这一步|批准整单|继续|好|好的|可以|确认)[。！!]?$/;
    if (active && run) {
      if (approveWords.test(text)) {
        if (run.status === 'awaiting_step_confirmation') {
          const step = run.steps.find((s) => s.status === 'pending' && s.confirmRequired && s.idx === run.currentStep);
          if (step) { await confirmStep(step, true); return true; }
        }
        if (run.status === 'awaiting_approval') {
          const conf = run.confirmations.find((c) => c.type === 'budget_approval') ?? run.confirmations[0];
          if (conf) { await decideConfirmation(conf, true, run.totalCredits || undefined); return true; }
        }
        return false;
      }
      if (/^(跳过|跳过这一步)[。！!]?$/.test(text) && run.status === 'awaiting_step_confirmation') {
        const step = run.steps.find((s) => s.status === 'pending' && s.confirmRequired && s.idx === run.currentStep);
        if (step) { await confirmStep(step, false); return true; }
        return false;
      }
      if (/^(取消|取消任务|停下)[。！!]?$/.test(text)) { await cancelRun(); return true; }
    }
    const explicit = /(一步到位|陪跑)/.test(text);
    const pipeline = explicit
      || /(做|制作|生成|来一期|来一条).{0,16}(短视频|视频)/.test(text)
      || /从选题.{0,12}(成片|发布)/.test(text)
      || /选题.{0,8}成稿.{0,8}成片/.test(text)
      || /整条流水线/.test(text);
    if (!pipeline) return false;
    if (!explicit && /^(找|搜索|打开|带我去|查看|看看)/.test(text)) return false;
    if (active) {
      state.notice = '已经有一条在做了，先把它做完或回复「取消」，再开始新的。';
      return true;
    }
    state.mode = text.includes('一步到位') ? 'one_shot' : 'companion';
    state.goal = text;
    const budgetMatch = text.match(/预算\s*(\d+)\s*(积分)?/);
    state.budgetInput = budgetMatch ? budgetMatch[1] : '';
    // 对话新建一律不带上次发布预授权，默认关闭
    state.publishEnabled = false; state.publishPlatforms = []; state.publishAccountIds = [];
    state.publishWindowStart = ''; state.publishWindowEnd = '';
    await createRun();
    return true;
  };

  return {
    state,
    mode: computed(() => state.mode),
    run: computed(() => state.run),
    quote: computed(() => state.quote),
    busy: computed(() => state.busy),
    error: computed(() => state.error),
    notice: computed(() => state.notice),
    setMode: (m: AssistantMode) => { state.mode = m; },
    refresh,
    reset: () => {
      state.run = null; state.quote = null; state.error = ''; state.notice = '';
      // 预授权仅本次运行：新建任务一律回到默认关闭，不沿用上次勾选
      state.publishEnabled = false; state.publishPlatforms = []; state.publishAccountIds = [];
      state.publishWindowStart = ''; state.publishWindowEnd = '';
    },
    createRun,
    handleChat,
    decideConfirmation,

    answerClarification: (conf: AssistantConfirmation, answers: Record<string, string>) =>
      runAction(`answer:${conf.id}`, '提交澄清回答失败（未提交成功）', async () => {
        const data = await api().post(`/assistant/confirmations/${encodeURIComponent(conf.id)}/answer`, {
          answers, version: conf.version,
        });
        await applyResult(data, '已提交回答，助手按你的选择继续。');
      }),
    confirmStep,

    cancelRun,

  };
}

/** 参数摘要：一行人话，截断长值，不展示对象原文 */
export function assistantArgsSummary(args: Record<string, any>): string {
  const entries = Object.entries(args ?? {}).filter(([, v]) => v !== '' && v !== null && v !== undefined);
  if (!entries.length) return '无参数';
  const label: Record<string, string> = {
    keyword: '关键词', title: '标题', workspaceId: '工作台', proposalId: '提议', userId: '用户',
  };
  return entries.slice(0, 4).map(([k, v]) => {
    const text = typeof v === 'object' ? '（结构化参数）' : String(v);
    return `${label[k] ?? k}：${text.length > 40 ? `${text.slice(0, 40)}…` : text}`;
  }).join(' · ');
}
