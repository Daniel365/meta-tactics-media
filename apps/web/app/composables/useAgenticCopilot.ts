/**
 * @deprecated 旧 Copilot 前端 tool loop：保留兼容一版，不再默认挂载/走此路径。
 * 默认入口统一「我的 Agent」（stores/agent.ts → POST /api/agent/messages 后端分流）。
 *
 * Agentic Copilot 单例 store（P0+P1）
 *
 * 发送话术 → POST /copilot/agent/run → 逐个 dispatch tool_calls 到 Action Registry
 * → 结果作为 tool_result POST /copilot/agent/:planId/result → 循环直到 completed。
 * 后端接口尚未联调时，前端内置 mock planner 保证 UI 闭环可演示。
 *
 * P0 改造（按 docs/COPILOT_INPUT_RESEARCH.md §5）：
 * - phase 四态（idle/submitted/streaming/stopped）驱动「发送/停止同位」
 * - queue 两数组串行化：飞行中不禁用输入框，提交进队列，drainQueue 单飞消费
 * - turn 化：每次提交一个 CopilotTurn，步骤按 turnId 归属，结论由 buildOutcome 生成
 * - 接住后端早已返回的 `steps`（= plan.history）与 `plan.steps`（带 params）→ 零后端改动
 * - 没有 reasoning 数据源：state.reasoning 恒为空，L4 层不渲染、不占位
 */
import { computed, reactive, watch } from 'vue';
import { copilotIsOpen, openCopilot as openLegacyCopilot, closeCopilot as closeLegacyCopilot } from './useCopilot';
import {
  COPILOT_ACTIONS,
  isAgentActionType,
  type AgentActionType,
  type ClarifyOption,
  type CopilotActionResult,
  type CopilotVoiceBridge,
  registerCopilotVoiceBridge,
} from './copilotActions';
import { registerSourcesFilterBridge, unregisterSourcesFilterBridge, normalizeSourcesFilterPatch } from './useSourcesFilter';
import { resolveCopyText } from './copilotCopyText';


export type AgenticCopilotMode = 'chat' | 'commands';
export type AgenticCopilotMessageRole = 'user' | 'assistant' | 'tool';
export interface AgenticCopilotMessage {
  id: string;
  role: AgenticCopilotMessageRole;
  content: string;
  at: number;
  /** clarify 消息携带可点击卡片 */
  options?: ClarifyOption[];
  question?: string;
  context?: string;
  /** 该消息已经回填的选项（用户点击后） */
  choice?: string;
  pending?: boolean;
  /* ---- 消息版本模型（docs/COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md §4.2）---- */
  /** 父消息 id：编辑重发/重新生成时指向来源 */
  parentId?: string;
  /** 版本号，从 1 起 */
  version?: number;
  /** 重新生成时指向被重试的消息 id */
  retryOf?: string;
  /** 编辑态标记 */
  editing?: boolean;
  /** 软删除标记（有子版本时保留分支数据，P2 恢复用） */
  deleted?: boolean;
  /** 编辑时间 */
  editedAt?: number;
}

export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'compensated' | 'skipped';

export interface CopilotStepEvent {
  id: string;
  turnId?: string;
  planId: string;
  stepId: string;
  action: AgentActionType;
  status: StepStatus;
  message: string;
  at: number;
  /** 前端计时：running 时写入，终态写入 endedAt */
  startedAt?: number;
  endedAt?: number;
  /** 参数摘要（来自后端 plan.steps[].params，一行截断） */
  paramsSummary?: string;
  params?: Record<string, any>;
  /** 没有 compensation 的动作不可逆 */
  irreversible?: boolean;
}

export interface PlanOutcome {
  summary: string;
  changed: Array<{ label: string; detail?: string }>;
  links: Array<{ label: string; to: string; query?: Record<string, string> }>;
  undoable: boolean;
  failed?: boolean;
  errorText?: string;
}

/** 输入区四态：idle → submitted → streaming → idle/stopped */
export type ComposerPhase = 'idle' | 'submitted' | 'streaming' | 'stopped';

export interface QueuedTurn {
  id: string;
  text: string;
  at: number;
  status: 'queued' | 'sending';
  /** true = 插到队首（⌘/Ctrl+Enter 的「立即打断并排队」语义） */
  steer?: boolean;
  /** 编辑重发/重新生成的版本元数据，随队列串行消费透传 */
  meta?: TurnMeta;
}

export type TurnStatus =
  | 'planning'
  | 'executing'
  | 'awaiting_confirm'
  | 'awaiting_clarify'
  | 'completed'
  | 'failed'
  | 'compensating'
  | 'stopped';

export interface CopilotTurn {
  id: string;
  planId: string | null;
  userText: string;
  startedAt: number;
  endedAt?: number;
  status: TurnStatus;
  steps: CopilotStepEvent[];
  outcome?: PlanOutcome;
  stopReason?: 'user' | 'error' | 'timeout';
  /** 后端 assistantText（有则作为结论正文） */
  assistantText?: string;
  /** 澄清卡片（attached per turn） */
  clarify?: { question: string; context?: string; options: ClarifyOption[]; choice?: string; pending?: boolean };
  /** 工具调用次数 */
  toolCalls?: number;
  /* ---- 消息版本模型（docs/COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md §4.2）---- */
  /** 用户消息 id（= 该 turn 对应的 user message） */
  messageId?: string;
  /** 父 turn id：编辑重发/重新生成时指向来源 turn */
  parentId?: string;
  /** 版本号，从 1 起 */
  version?: number;
  /** 重新生成时指向被重试的 turn/message id */
  retryOf?: string;
  /** 编辑态标记 */
  editing?: boolean;
  /** 软删除标记（有子版本时保留分支数据） */
  deleted?: boolean;
  /** 编辑时间 */
  editedAt?: number;
}

export interface PendingClarify {
  planId: string;
  toolCallId: string;
  question: string;
  context?: string;
  options: ClarifyOption[];
  turnId?: string;
}

export interface PendingConfirm {
  planId: string;
  toolCallId: string;
  action: AgentActionType;
  title: string;
  detail: string;
  params: Record<string, any>;
  turnId?: string;
}

interface ModelToolCall {
  id: string;
  type?: 'function';
  function?: { name?: string; arguments?: string | Record<string, any> };
  name?: string;
  params?: Record<string, any>;
  arguments?: string | Record<string, any>;
}

/** 后端 StepEvent（apps/api/src/agentic/schema.ts） */
interface BackendStepEvent {
  planId?: string;
  stepId?: string;
  action?: string;
  status?: string;
  message?: string;
  at?: number;
}

/** 后端 AgentAction（带 params / compensation） */
interface BackendPlanStep {
  id?: string;
  type?: string;
  params?: Record<string, any>;
  compensation?: unknown;
  confirmRequired?: boolean;
}

interface AgentRunResponse {
  planId?: string;
  plan_id?: string;
  plan?: { planId?: string; steps?: BackendPlanStep[]; status?: string };
  tool_calls?: ModelToolCall[];
  toolCalls?: ModelToolCall[];
  assistantText?: string;
  assistant_text?: string;
  status?: string;
  done?: boolean;
  /** AgentRunOutput.steps = plan.history：后端早已返回，前端此前没声明 */
  steps?: BackendStepEvent[];
}

interface AgenticState {
  open: boolean;
  mode: AgenticCopilotMode;
  planId: string;
  messages: AgenticCopilotMessage[];
  steps: CopilotStepEvent[];
  /** turn 化线程（UI 的主数据源） */
  turns: CopilotTurn[];
  activeTurnId: string;
  /** 当前 turn 的结论卡 */
  outcome: PlanOutcome | null;
  /** 思考链：无数据源，恒为空数组 → L4 不渲染 */
  reasoning: string[];
  queue: QueuedTurn[];
  phase: ComposerPhase;
  currentAction: string;
  clarifyOptions: ClarifyOption[];
  awaitingConfirm: PendingConfirm | null;
  loading: boolean;
  stopped: boolean;
  error: string;
  input: string;
  /**
   * 输入区下拉里选的模型 key；'' = 跟随「设置 › 模型路由 › 智能体规划」的继承链。
   * 只对下一轮生效，不改后端路由配置——那是设置页的事，这里只是本轮临时覆盖。
   */
  modelKey: string;
}

const STAGE_TITLES: Record<string, string> = {
  '/today': '今天从哪开始', '/sources': '选题', '/writing': '成稿', '/library': '素材库',
  '/production': '成片', '/cover': '封面', '/repurpose': '一稿多吃', '/publish': '复盘',
  '/tasks': '任务与成果', '/billing': '会员与积分', '/referral': '邀请奖励',
  '/settings': '设置', '/help': '帮助', '/styles': 'IP 风格',
};

const ACTION_LABELS: Record<AgentActionType, string> = {
  navigate: '跳转页面', setFilter: '设置筛选', searchTopics: '搜索选题', selectTopic: '选择选题',
  collect: '采集热点', saveSource: '保存素材', generateDraft: '生成成稿', saveDraft: '保存稿件',
  newDraft: '新建稿件', importMaterials: '导入素材', refresh: '刷新页面', toggleTheme: '切换主题',
  copyUrl: '复制链接', voiceStart: '启动语音', voiceStop: '停止语音', clarify: '澄清需求',
  notify: '发送提示',
};

export function stepLabel(action: AgentActionType | string): string {
  return ACTION_LABELS[action as AgentActionType] ?? String(action ?? '未知动作');
}

/** 耗时格式：`12 秒` / `1 分 20 秒`；停止态不显示（由调用方决定） */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} 秒`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分`;
}

/** 步骤状态 → 图标色；供 StepRow 复用 */
export function stepStatusTone(status: StepStatus): string {
  return ({
    running: 'text-primary',
    succeeded: 'text-success',
    failed: 'text-destructive',
    compensated: 'text-amber-500',
    skipped: 'text-muted-foreground',
    pending: 'text-muted-foreground/70',
  } as Record<StepStatus, string>)[status] ?? 'text-muted-foreground/70';
}

export function copilotStageTitle(path: string): string {
  if (STAGE_TITLES[path]) return STAGE_TITLES[path];
  const prefix = Object.keys(STAGE_TITLES).sort((a, b) => b.length - a.length).find((p) => path.startsWith(`${p}/`));
  return (prefix ? STAGE_TITLES[prefix] : '') ?? '';
}

const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const now = () => Date.now();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;

const state = reactive<AgenticState>({
  open: false,
  mode: 'chat',
  planId: '',
  messages: [],
  steps: [],
  turns: [],
  activeTurnId: '',
  outcome: null,
  reasoning: [],
  queue: [],
  phase: 'idle',
  currentAction: '',
  clarifyOptions: [],
  awaitingConfirm: null,
  loading: false,
  stopped: false,
  error: '',
  input: '',
  modelKey: '',
});

// 与旧 useCopilot 全局入口（Cmd/Ctrl+K、顶栏/悬浮按钮）双向同步。
// 旧 store 只当“打开信号”，新 store 才是真实状态。
watch(copilotIsOpen, (open) => {
  if (open && !state.open) {
    state.open = true;
    state.mode = 'chat';
    state.error = '';
  } else if (!open && state.open && state.mode === 'chat') {
    state.open = false;
  }
});

let seq = 0;
const nextMessageId = () => `msg-${++seq}`;
const ui = {
  notify: (text: string) => {
    try { (useToast().value as any[]).push({ id: Date.now(), text }); } catch { /* noop */ }
  },
};

/**
 * Nuxt composable 依赖 setup 上下文，而 tool 循环在 await 之后执行会丢失上下文。
 * 首次在组件 setup 内调用 useAgenticCopilot() 时捕获 api / workspace ref 供后续复用。
 */
let cachedApi: any = null;
let cachedWorkspace: any = null;
function captureNuxtContext() {
  try { if (!cachedApi) cachedApi = useApi(); } catch { /* noop */ }
  try { if (!cachedWorkspace) cachedWorkspace = useWorkspace(); } catch { /* noop */ }
}

function value(v: unknown): string {
  return String(v ?? '').trim();
}

function normalizeToolCall(call: ModelToolCall): { id: string; name: string; params: Record<string, any> } | null {
  const id = value(call?.id) || uid('call');
  const name = value(call?.function?.name ?? call?.name);
  let params = call?.params ?? call?.arguments ?? call?.function?.arguments ?? {};
  if (typeof params === 'string') {
    try { params = JSON.parse(params); } catch { params = {}; }
  }
  if (!isAgentActionType(name)) return null;
  return { id, name, params: params && typeof params === 'object' ? params : {} };
}

function parseToolCalls(res: AgentRunResponse): Array<{ id: string; name: AgentActionType; params: Record<string, any> }> {
  const calls = res?.tool_calls ?? res?.toolCalls ?? [];
  return (Array.isArray(calls) ? calls : []).map(normalizeToolCall).filter(Boolean) as Array<{ id: string; name: AgentActionType; params: Record<string, any> }>;
}

/* ------------------------------------------------------------------ *
 * turn / step 归属
 * ------------------------------------------------------------------ */

const openTurns = new Map<string, CopilotTurn>();
const TERMINAL_STATUS: StepStatus[] = ['succeeded', 'failed', 'compensated', 'skipped'];

function currentTurn(): CopilotTurn | null {
  if (!state.activeTurnId) return null;
  return openTurns.get(state.activeTurnId)
    ?? [...state.turns].reverse().find((t) => t.id === state.activeTurnId)
    ?? null;
}

interface TurnMeta {
  messageId?: string;
  parentId?: string;
  version?: number;
  retryOf?: string;
  editedAt?: number;
}

function beginTurn(userText: string, meta: TurnMeta = {}): CopilotTurn {
  // 必须是 reactive 对象：openTurns / currentTurn() 持有的是这里返回的引用，
  // 若用裸对象，经 Map 拿到的 turn 与 state.turns 里的 proxy 不是同一个，
  // turn.status / turn.steps[i].status 的写入不会触发依赖，
  // 结果就是「数据已 completed，L1 文案仍停在 正在规划…」。
  const messageId = meta.messageId ?? nextMessageId();
  const turn = reactive<CopilotTurn>({
    id: uid('turn'),
    planId: null,
    userText,
    startedAt: now(),
    status: 'planning',
    steps: [],
    toolCalls: 0,
    messageId,
    parentId: meta.parentId,
    version: meta.version ?? 1,
    retryOf: meta.retryOf,
    editedAt: meta.editedAt,
  });
  state.turns.push(turn);
  if (state.turns.length > 60) state.turns.splice(0, state.turns.length - 60);
  openTurns.set(turn.id, turn);
  state.activeTurnId = turn.id;
  state.outcome = null;
  state.reasoning = [];
  return turn;
}

function finishTurn(turn: CopilotTurn, status: TurnStatus, reason?: 'user' | 'error' | 'timeout') {
  turn.status = status;
  turn.endedAt = now();
  if (reason) turn.stopReason = reason;
  turn.outcome = buildOutcome(turn);
  openTurns.delete(turn.id);
  if (state.activeTurnId === turn.id) {
    state.activeTurnId = '';
    state.outcome = turn.outcome;
  }
}

function summarizeParams(params?: Record<string, any>): string | undefined {
  if (!params || typeof params !== 'object') return undefined;
  let text = '';
  try { text = JSON.stringify(params); } catch { return undefined; }
  if (!text || text === '{}') return undefined;
  return text.length > 72 ? `${text.slice(0, 72)}…` : text;
}

/** 幂等 upsert：同一 stepId 只保留一条；终态不被后端 pending 快照回退 */
function upsertStep(input: Partial<CopilotStepEvent> & { stepId: string }) {
  const turn = currentTurn();
  const target = turn
    ? turn.steps.find((s) => s.stepId === input.stepId)
    : [...state.steps].reverse().find((s) => s.stepId === input.stepId);

  const status = (input.status ?? 'pending') as StepStatus;
  if (target) {
    if (!(TERMINAL_STATUS.includes(target.status) && !TERMINAL_STATUS.includes(status))) {
      target.status = status;
    }
    if (input.message) target.message = input.message;
    if (input.action) target.action = input.action;
    if (input.params) target.params = input.params;
    if (input.paramsSummary) target.paramsSummary = input.paramsSummary;
    if (typeof input.irreversible === 'boolean') target.irreversible = input.irreversible;
    if (status === 'running' && !target.startedAt) target.startedAt = now();
    if (TERMINAL_STATUS.includes(status) && !target.endedAt) target.endedAt = now();
    return;
  }

  const step = reactive<CopilotStepEvent>({
    id: uid('step'),
    turnId: turn?.id,
    planId: input.planId ?? state.planId,
    stepId: input.stepId,
    action: (input.action ?? 'notify') as AgentActionType,
    status,
    message: input.message ?? '',
    at: input.at ?? now(),
    startedAt: status === 'running' ? now() : undefined,
    endedAt: TERMINAL_STATUS.includes(status) ? now() : undefined,
    paramsSummary: input.paramsSummary,
    params: input.params,
    irreversible: input.irreversible,
  });
  if (turn) turn.steps.push(step);
  state.steps.push(step);
  if (state.steps.length > 200) state.steps.splice(0, state.steps.length - 200);
}

function pushStep(stepId: string, action: AgentActionType, status: StepStatus, message: string) {
  upsertStep({ stepId, action, status, message, planId: state.planId });
}

/** 把后端 AgentRunOutput 的 steps + plan.steps 合并进当前 turn（零后端改动） */
function mergeResponseSteps(res: AgentRunResponse) {
  const planned = Array.isArray(res?.plan?.steps) ? res.plan!.steps! : [];
  const byId = new Map<string, BackendPlanStep>();
  planned.forEach((s) => { if (s?.id) byId.set(String(s.id), s); });

  const list = Array.isArray(res?.steps) ? res.steps : [];
  list.forEach((s) => {
    const stepId = value(s?.stepId);
    if (!stepId) return;
    const plan = byId.get(stepId);
    const plannedType = plan?.type && isAgentActionType(plan.type) ? plan.type : undefined;
    const stepAction = isAgentActionType(value(s?.action)) ? (value(s?.action) as AgentActionType) : undefined;
    upsertStep({
      stepId,
      planId: value(s?.planId) || state.planId,
      action: (stepAction ?? plannedType ?? 'notify') as AgentActionType,
      status: (value(s?.status) || 'pending') as StepStatus,
      message: value(s?.message),
      at: Number(s?.at) || now(),
      params: plan?.params,
      paramsSummary: summarizeParams(plan?.params),
      irreversible: plan ? !plan.compensation : undefined,
    });
  });
}

/** 由 turn 的终态步骤构造结论卡（替代旧的「任务已执行完毕。」） */
export function buildOutcome(turn: CopilotTurn): PlanOutcome {
  const succeeded = turn.steps.filter((s) => s.status === 'succeeded');
  const failed = turn.steps.filter((s) => s.status === 'failed');
  const compensated = turn.steps.filter((s) => s.status === 'compensated');
  const links: Array<{ label: string; to: string }> = [];
  const pushLink = (to: string, label: string, query?: Record<string, string>) => {
    if (!links.some((l) => l.to === to && JSON.stringify(l.query ?? {}) === JSON.stringify(query ?? {}))) {
      links.push({ label, to, query });
    }
  };
  succeeded.forEach((s) => {
    if (s.action === 'setFilter' || s.action === 'searchTopics' || s.action === 'selectTopic') pushLink('/sources', '打开选题页');
    if (s.action === 'generateDraft' || s.action === 'saveDraft' || s.action === 'newDraft') pushLink('/writing', '打开成稿页');
    if (s.action === 'importMaterials' || s.action === 'saveSource') pushLink('/library', '打开素材库');
    if (s.action === 'produceVideo') {
      // 动作执行器把深链与 ids 落在 window 上（步骤本身只存摘要），结果卡据此复用同一条深链
      const last = typeof window !== 'undefined' ? (window as any).__METADREAM_COPILOT_LAST_PRODUCE__ : null;
      const deepLink = typeof window !== 'undefined' ? String((window as any).__METADREAM_COPILOT_LAST_DEEP_LINK__ ?? '') : '';
      const data = last ?? (s as any).result?.data ?? (s as any).data;
      const query: Record<string, string> = {};
      if (data?.jobId) query.job = String(data.jobId);
      if (data?.contentId) query.content = String(data.contentId);
      if (data?.topicId) query.topic = String(data.topicId);
      if (data?.title) query.title = String(data.title);
      query.source = data?.contentId ? 'content' : data?.topicId ? 'topic' : 'sentence';
      const to = deepLink || `/production?${new URLSearchParams(query).toString()}`;
      pushLink(to.split('?')[0], '查看成片', Object.fromEntries(new URLSearchParams(to.split('?')[1] ?? '')));
    }
  });

  const changed = succeeded.slice(0, 6).map((s) => ({
    label: stepLabel(s.action),
    detail: s.paramsSummary,
  }));

  const first = failed[0];
  if (first) {
    return {
      summary: `执行失败：${stepLabel(first.action)} 未完成`,
      changed,
      links,
      undoable: compensated.length > 0,
      failed: true,
      errorText: first.message,
    };
  }

  if (turn.status === 'stopped') {
    return {
      summary: `已停止 · 完成 ${succeeded.length} 个操作`,
      changed,
      links,
      undoable: false,
    };
  }

  // 整轮在「下单/规划」阶段就失败（steps 里没有 failed 行）时，也要读出失败与原因
  if (turn.status === 'failed') {
    return {
      summary: '执行失败：本轮没有产生可执行的步骤',
      changed,
      links,
      undoable: false,
      failed: true,
      errorText: state.error || '请求未成功返回计划',
    };
  }

  const summary = turn.assistantText
    ? turn.assistantText
    : succeeded.length
      ? `已完成 ${succeeded.length} 个操作：${succeeded.slice(0, 3).map((s) => stepLabel(s.action)).join('、')}${succeeded.length > 3 ? ' 等' : ''}`
      : '没有需要执行的操作。';

  return {
    summary,
    changed,
    links,
    undoable: succeeded.length > 0 && succeeded.every((s) => !s.irreversible),
  };
}

/* ------------------------------------------------------------------ *
 * 页面上下文 & mock planner
 * ------------------------------------------------------------------ */

/** 当前页面上下文，由 sources.vue / topbar 等注册后供动作执行器使用 */
const pageContext = {
  topics: [] as any[],
  selectedTopic: null as any,
  workspaceId: '',
  routePath: '',
};

/**
 * 后端不可用时的**诚实失败**，不再伪造计划。
 *
 * 改造前这里会降级到 mockPlan 造一个假 planId（`plan-<ts36>-<rand>`）并返回本地 tool_calls。
 * 后端其实早就联调好了，于是这个兜底只剩副作用：
 *   1) 网络抖动 / 后端未起时，用户看到的是一串本地假步骤，而不是「后端连不上」；
 *   2) 假 planId 在 result 阶段必然 404（或再次网络失败），抛出的原始英文
 *      `Failed to fetch` 被当成错误文案渲染到结论卡——正是这次要修的那个报错。
 * 现在把真实原因原样抛出：`useApi` 已把 HTTP 非 2xx 包成中文「请求失败（500）」，
 * 只有 fetch 自身的 TypeError 仍是英文，这里统一翻成可读文案。
 */
function explainRunError(error: any): Error {
  const status = Number(error?.status ?? 0);
  if (status) {
    const err = new Error(`副驾后端返回 ${status}${error?.message ? `：${error.message}` : ''}`);
    (err as any).status = status;
    return err;
  }
  // fetch 抛出的 TypeError：后端没起、代理挂了、或页面正在整页跳转把请求打断
  const raw = value(error?.message);
  return new Error(
    raw.includes('Failed to fetch') || raw.includes('NetworkError') || raw.includes('Load failed')
      ? '连不上副驾后端（请求被中断或后端未启动），请检查 API 服务后重试'
      : raw || '副驾请求失败',
  );
}

async function requestRun(api: any, body: Record<string, any>): Promise<AgentRunResponse> {
  try {
    const res = await api.post('/copilot/agent/run', body);
    return res as AgentRunResponse;
  } catch (error: any) {
    throw explainRunError(error);
  }
}

async function requestResult(api: any, planId: string, body: Record<string, any>): Promise<AgentRunResponse> {
  try {
    const res = await api.post(`/copilot/agent/${encodeURIComponent(planId)}/result`, body);
    return res as AgentRunResponse;
  } catch (error: any) {
    throw explainRunError(error);
  }
}

function pushAssistant(content: string, extra: Partial<AgenticCopilotMessage> = {}) {
  state.messages.push({ id: nextMessageId(), role: 'assistant', content, at: now(), ...extra });
}

/** 执行单个已注册动作；clarify/confirm 返回 deferred，暂停循环等待用户响应 */
async function executeCall(call: { id: string; name: AgentActionType; params: Record<string, any> }): Promise<CopilotActionResult> {
  const def = COPILOT_ACTIONS[call.name];
  state.currentAction = call.name;
  pushStep(call.id, call.name, 'running', `正在执行 ${call.name}…`);
  const turn = currentTurn();
  if (turn) turn.status = 'executing';
  try {
    const ctx = {
      api: cachedApi ?? useApi(),
      workspaceId: pageContext.workspaceId || cachedWorkspace?.value?.id || useWorkspace()?.value?.id || '',
      routePath: pageContext.routePath || useRoute()?.path || '/',
      ui,
    };
    let result = await def.run(call.params, ctx);
    if (!result || typeof result !== 'object') result = { ok: false, error: '动作没有返回有效结果' };
    setStepStatus(call.id, result.ok ? 'succeeded' : 'failed', result.ok ? `${call.name} 执行完成` : `失败：${result.error ?? '未知错误'}`);
    return result;
  } catch (error: any) {
    const message = error?.message ?? '执行异常';
    setStepStatus(call.id, 'failed', `${call.name} 失败：${message}`);
    return { ok: false, error: message };
  } finally {
    state.currentAction = '';
  }
}

function setStepStatus(stepId: string, status: StepStatus, message?: string) {
  upsertStep({ stepId, status, message: message ?? '' });
}

type LoopResult = 'done' | 'await_confirm' | 'await_clarify' | 'stopped' | 'error';

/** 调用 agent/run 或 result 返回的 tool_calls，直到 done 或达到 maxSteps */
async function runLoop(api: any, first: AgentRunResponse): Promise<LoopResult> {
  let response = first;
  let round = 0;
  while (!state.stopped && round++ < 8) {
    mergeResponseSteps(response);
    const calls = parseToolCalls(response);
    if (!calls.length) break;
    const turn = currentTurn();
    if (turn) turn.toolCalls = (turn.toolCalls ?? 0) + calls.length;
    for (const call of calls) {
      if (state.stopped) return 'stopped';
      if (response.status === 'awaiting_confirm' || COPILOT_ACTIONS[call.name].confirmRequired) {
        state.awaitingConfirm = {
          planId: state.planId,
          toolCallId: call.id,
          action: call.name,
          title: call.name === 'collect' ? '开始采集热点？' : '确认执行成稿？',
          detail: call.name === 'collect' ? '采集会消耗积分，确认后继续执行。' : '成稿会占用生成额度并跳转到成稿页。',
          params: clone(call.params),
          turnId: turn?.id,
        };
        pushStep(call.id, call.name, 'pending', `${call.name} 等待用户确认`);
        if (turn) turn.status = 'awaiting_confirm';
        return 'await_confirm';
      }
      const result = await executeCall(call);
      if (result.clarify) {
        state.clarifyOptions = result.clarify.options;
        const pending: PendingClarify = {
          planId: state.planId,
          toolCallId: call.id,
          question: result.clarify.question,
          context: result.clarify.context,
          options: clone(result.clarify.options),
          turnId: turn?.id,
        };
        (state as any).pendingClarify = pending;
        setStepStatus(call.id, 'pending', '等待用户选择澄清选项');
        if (turn) {
          turn.status = 'awaiting_clarify';
          turn.clarify = {
            question: result.clarify.question,
            context: result.clarify.context,
            options: clone(result.clarify.options),
            pending: true,
          };
        }
        pushAssistant(result.clarify.question, { options: clone(result.clarify.options), question: result.clarify.question, context: result.clarify.context, pending: true });
        return 'await_clarify';
      }
      const toolResult = {
        ok: result.ok,
        data: result.data ?? null,
        error: result.error,
        stepStatus: result.ok ? 'succeeded' : 'failed',
      };
      state.messages.push({
        id: nextMessageId(),
        role: 'tool',
        content: JSON.stringify(toolResult),
        at: now(),
      });
      try {
        response = await requestResult(api, state.planId, {
          tool_call_id: call.id,
          toolCallId: call.id,
          results: [{ tool_call_id: call.id, content: JSON.stringify(toolResult) }],
          message: JSON.stringify(toolResult),
        });
      } catch (error: any) {
        state.error = value(error?.message) || '结果回填失败';
        return 'error';
      }
      if (response.status === 'completed' || response.done) return 'done';
    }
  }
  return state.stopped ? 'stopped' : 'done';
}

/* ------------------------------------------------------------------ *
 * 单 turn 执行 + 队列串行消费
 * ------------------------------------------------------------------ */

function resolveRoutePath(injected?: string): string {
  try { return injected ?? (useRoute()?.path ?? '/'); } catch { return injected ?? pageContext.routePath ?? '/'; }
}

async function runTurn(text: string, injected?: { api?: any; routePath?: string; turnMeta?: TurnMeta }): Promise<void> {
  const api = injected?.api ?? cachedApi ?? useApi();
  const turn = beginTurn(text, injected?.turnMeta ?? {});
  state.messages.push({
    id: turn.messageId!,
    role: 'user',
    content: text,
    at: now(),
    parentId: turn.parentId,
    version: turn.version,
    retryOf: turn.retryOf,
    editedAt: turn.editedAt,
  });
  state.loading = true;
  state.stopped = false;
  state.phase = 'submitted';
  state.error = '';
  state.clarifyOptions = [];
  state.awaitingConfirm = null;

  let loopResult: LoopResult = 'done';
  try {
    const response = await requestRun(api, {
      message: text,
      route: resolveRoutePath(injected?.routePath),
      history: state.messages.slice(-12).map((m) => ({ role: m.role, content: m.content })),
      // 用户在输入区选的模型；空串不带这个字段，后端走 'agentic' 路由继承链。
      ...(state.modelKey ? { modelKey: state.modelKey } : {}),
    });
    // 不再用 uid('plan') 兜底：编出一个前端本地 planId，后续回填必然「planId 不存在」，
    // 用户看到的就是一轮假的失败。后端没给 planId 就是后端问题，如实报错。
    const planId = value(response.planId ?? response.plan_id);
    if (!planId) throw new Error('副驾后端没有返回 planId');
    state.planId = planId;
    turn.planId = state.planId;
    state.phase = 'streaming';
    turn.status = 'executing';
    mergeResponseSteps(response);
    const assistantText = value(response.assistantText ?? response.assistant_text);
    if (assistantText) {
      turn.assistantText = assistantText;
      pushAssistant(assistantText);
    }
    loopResult = await runLoop(api, response);
  } catch (error: any) {
    state.error = value(error?.message) || 'Agent 请求失败';
    pushAssistant(`执行失败：${state.error}`);
    finishTurn(turn, 'failed', 'error');
    return;
  } finally {
    state.loading = false;
  }

  if (loopResult === 'await_confirm' || loopResult === 'await_clarify') {
    // 暂停：turn 保持未完成，state.activeTurnId 指向它，等待用户作答后续跑
    state.phase = 'idle';
    return;
  }
  if (loopResult === 'stopped') {
    markStopped(turn);
    state.phase = 'stopped';
    return;
  }
  if (loopResult === 'error') {
    finishTurn(turn, 'failed', 'error');
    state.phase = 'idle';
    return;
  }
  finishTurn(turn, 'completed');
  state.phase = 'idle';
}

/** 停止：保留已生成内容 + 已输入草稿，pending/running 步标 skipped，不显示耗时 */
function markStopped(turn: CopilotTurn) {
  turn.steps.forEach((s) => {
    if (s.status === 'running' || s.status === 'pending') {
      s.status = 'skipped';
      s.message = s.message || '已跳过';
      s.endedAt = s.endedAt ?? now();
    }
  });
  finishTurn(turn, 'stopped', 'user');
}

let draining = false;

async function drainQueue(injected?: { api?: any; routePath?: string }) {
  if (draining) return;
  draining = true;
  try {
    while (state.queue.length) {
      if (state.stopped) break;
      const next = state.queue[0];
      if (!next) break;
      state.queue = state.queue.filter((q) => q.id !== next.id);
      await runTurn(next.text, injected);
      if (state.stopped) break;
    }
  } finally {
    draining = false;
    if (!state.loading && state.phase !== 'stopped' && state.phase !== 'submitted') state.phase = 'idle';
  }
}

/** 提交：飞行中入队（输入框不禁用），空闲则直接开跑 */
interface QueuedTurnMeta extends TurnMeta {
  messageId?: string;
}

async function submit(text?: string, opts?: { steer?: boolean; injected?: { api?: any; routePath?: string; turnMeta?: TurnMeta } }) {
  const message = value(text ?? state.input);
  if (!message) return;
  state.input = '';
  state.error = '';
  const busy = state.loading || draining || state.phase === 'submitted' || state.phase === 'streaming';
  if (busy) {
    const item: QueuedTurn = {
      id: uid('q'), text: message, at: now(), status: 'queued', steer: opts?.steer,
      ...(opts?.injected?.turnMeta ? { meta: opts.injected.turnMeta as QueuedTurnMeta } : {}),
    };
    if (opts?.steer) state.queue.unshift(item);
    else state.queue.push(item);
    ui.notify(`已排队（${state.queue.length} 条）`);
    return;
  }
  state.stopped = false;
  await drainQueueWith(message, opts?.injected);
}

async function drainQueueWith(first: string, injected?: { api?: any; routePath?: string; turnMeta?: TurnMeta }) {
  if (draining) {
    state.queue.push({ id: uid('q'), text: first, at: now(), status: 'queued', ...(injected?.turnMeta ? { meta: injected.turnMeta as QueuedTurnMeta } : {}) });
    return;
  }
  draining = true;
  try {
    await runTurn(first, injected);
    while (state.queue.length && !state.stopped) {
      const next = state.queue[0];
      if (!next) break;
      // 不立即从队列移除：改成 sending 态，UI 才能显示「发送中…」并禁用编辑/删除
      // （文档 §6 第 3 条验收）。跑完再移除。
      next.status = 'sending';
      await runTurn(next.text, { api: injected?.api, routePath: injected?.routePath, turnMeta: (next as any).meta });
      state.queue = state.queue.filter((q) => q.id !== next.id);
    }
  } finally {
    draining = false;
    if (!state.loading && state.phase !== 'stopped') state.phase = 'idle';
  }
}

/** 删除一条排队项；已开始发送的不可删（DSH 'queue.removeFailed'） */
function removeQueued(id: string): boolean {
  const item = state.queue.find((q) => q.id === id);
  if (!item || item.status === 'sending') return false;
  state.queue = state.queue.filter((q) => q.id !== id);
  return true;
}

/** 编辑排队项文本；已开始发送的不可编辑（DSH 'queue.editFailed'） */
function editQueued(id: string, text: string): boolean {
  const item = state.queue.find((q) => q.id === id);
  if (!item || item.status === 'sending') return false;
  item.text = String(text ?? '');
  return true;
}

/** 把某条排队项提到队首并立刻发送（停止态下也用它恢复） */
async function sendQueuedNow(id: string, injected?: { api?: any; routePath?: string }) {
  const item = state.queue.find((q) => q.id === id);
  if (!item) return;
  state.queue = [item, ...state.queue.filter((q) => q.id !== id)];
  state.stopped = false;
  state.phase = 'idle';
  if (!draining) await drainQueue(injected);
}

function abortTurn() {
  state.stopped = true;
  state.awaitingConfirm = null;
  state.clarifyOptions = [];
  state.loading = false;
  const turn = currentTurn();
  if (turn) markStopped(turn);
  state.phase = 'stopped';
  pushAssistant('计划已停止。已完成的操作不会被自动回滚。');
}

/* ------------------------------------------------------------------ *
 * 对外 composable
 * ------------------------------------------------------------------ */

export function useAgenticCopilot() {
  const api = useApi();
  captureNuxtContext();
  const queuedCount = computed(() => state.queue.length);
  const activeTurn = computed(() => [...state.turns].reverse().find((t) => t.id === state.activeTurnId) ?? null);
  const lastTurn = computed(() => state.turns[state.turns.length - 1] ?? null);
  const busy = computed(() => state.loading || !!state.awaitingConfirm || state.clarifyOptions.length > 0);
  /** 输入区可发送（idle 且无草稿外的门禁；运行中也可提交 → 入队） */
  const canSubmit = computed(() => state.input.trim().length > 0);

  return {
    state,
    isOpen: computed(() => state.open),
    mode: computed(() => state.mode),
    planId: computed(() => state.planId),
    messages: computed(() => state.messages),
    steps: computed(() => state.steps),
    turns: computed(() => state.turns),
    activeTurn,
    lastTurn,
    queue: computed(() => state.queue),
    queuedCount,
    phase: computed(() => state.phase),
    outcome: computed(() => state.outcome),
    reasoning: computed(() => state.reasoning),
    currentAction: computed(() => state.currentAction),
    clarifyOptions: computed(() => state.clarifyOptions),
    awaitingConfirm: computed(() => state.awaitingConfirm),
    loading: computed(() => state.loading),
    busy,
    canSubmit,
    open: (nextMode: AgenticCopilotMode = 'chat') => {
      state.open = true;
      if (nextMode) state.mode = nextMode;
      state.error = '';
      if (!copilotIsOpen.value) openLegacyCopilot(nextMode);
    },
    close: () => {
      state.open = false;
      if (copilotIsOpen.value) closeLegacyCopilot();
    },
    toggle: (nextMode: AgenticCopilotMode = 'chat') => {
      if (state.open && state.mode === nextMode) {
        state.open = false;
        if (copilotIsOpen.value) closeLegacyCopilot();
      } else {
        state.open = true;
        state.mode = nextMode;
        state.error = '';
        if (!copilotIsOpen.value) openLegacyCopilot(nextMode);
      }
    },
    setMode: (nextMode: AgenticCopilotMode) => { state.mode = nextMode; },
    /** 输入区的模型选择：'' = 跟随「智能体规划」路由继承链 */
    modelKey: computed(() => state.modelKey),
    setModel: (key: string) => { state.modelKey = value(key); },
    clearConversation: () => {
      state.messages = [];
      state.steps = [];
      state.turns = [];
      state.planId = '';
      state.activeTurnId = '';
      state.outcome = null;
      state.queue = [];
      state.phase = 'idle';
      state.clarifyOptions = [];
      state.awaitingConfirm = null;
      state.error = '';
      openTurns.clear();
    },
    /** 旧 API 名保留：现在等于 submit（忙则入队） */
    send: async (text?: string) => submit(text, { injected: { api } }),
    submit: async (text?: string, opts?: { steer?: boolean; turnMeta?: TurnMeta }) => submit(text, { ...opts, injected: { api, turnMeta: opts?.turnMeta } }),
    submitQueued: (text: string) => submit(text, { steer: true, injected: { api } }),
    drainQueue: () => drainQueue({ api }),
    removeQueued,
    editQueued,
    sendQueuedNow: (id: string) => sendQueuedNow(id, { api }),
    abortTurn,

    /* ---------- 消息操作（docs/COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md §4.2）---------- */

    /** 复制消息文本：clipboard API 优先，失败回退 execCommand；toast「已复制」 */
    copyMessage: async (rawId: string): Promise<boolean> => {
      // 三种 id 来源都要能解析，否则助手回复永远复制不出来：
      //   msg-N                常规消息（用户消息的 id 就是 turn.messageId，形如 msg-12）
      //   assistant-<turnId>   CopilotTurnBlock 用 'assistant-' + turn.id 合成助手消息 id
      //   turn-xxx             直接传 turn.id
      // 旧实现去掉 'assistant-' 后得到 turn.id，却只在 state.messages（id 全是 msg-N）和
      // turns.messageId（也是 msg-N）里找，必然落空 → 静默 return false，用户以为复制坏了。
      // 解析逻辑抽到 copilotCopyText.ts 的纯函数里，便于单测覆盖三种 id 形态。
      const resolved = resolveCopyText(rawId, state.messages, state.turns);
      if (!resolved.text) {
        // 不再静默失败：告诉用户为什么，而不是让按钮看起来没反应
        ui.notify(resolved.reason ?? '这条内容还没生成完，暂时没有可复制的文字');
        return false;
      }
      const text = resolved.text;
      try {
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        ui.notify('已复制');
        return true;
      } catch {
        // clipboard 被权限拒绝时回退 execCommand
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          ui.notify('已复制');
          return true;
        } catch {
          state.error = '复制失败';
          return false;
        }
      }
    },

    /** 删除消息：从 turns/messages 移除；有子版本（parentId 指向它）则保留分支数据并软删除 */
    deleteMessage: (rawId: string): boolean => {
      // 助手操作条传来的 id 形如 assistant-<turnId>，归一到该 turn 的用户消息
      const normalized = rawId.startsWith('assistant-') ? rawId.slice('assistant-'.length) : rawId;
      const messageId = normalized;
      const turn = state.turns.find((t) => t.messageId === messageId || t.id === messageId);
      const msg = state.messages.find((m) => m.id === messageId);
      if (!turn && !msg) return false;
      const hasChildren = state.turns.some((t) => t.parentId === messageId || t.parentId === turn?.id);
      if (hasChildren) {
        if (msg) { msg.deleted = true; msg.editing = false; }
        if (turn) { turn.deleted = true; turn.editing = false; }
      } else {
        if (turn) {
          state.turns = state.turns.filter((t) => t.id !== turn.id);
          openTurns.delete(turn.id);
          if (state.activeTurnId === turn.id) state.activeTurnId = '';
        }
        state.messages = state.messages.filter((m) => m.id !== messageId && m.parentId !== messageId);
      }
      ui.notify('已删除');
      return true;
    },

    /** 编辑后重发：编辑用户消息，以新 version + parentId 走现有 submit 通道重发 */
    editAndResend: async (messageId: string, nextText: string, opts?: { steer?: boolean }): Promise<boolean> => {
      const text = value(nextText);
      if (!text) return false;
      const source = state.turns.find((t) => t.messageId === messageId || t.id === messageId)
        ?? state.messages.find((m) => m.id === messageId);
      if (!source) return false;
      const sourceTurn = state.turns.find((t) => t.messageId === messageId || t.id === messageId);
      const siblings = state.turns.filter((t) => t.parentId === messageId || t.parentId === sourceTurn?.id || t.messageId === messageId);
      const nextVersion = Math.max(source.version ?? 1, ...siblings.map((t) => t.version ?? 1)) + 1;
      const nowAt = now();
      if ('userText' in source && sourceTurn) {
        sourceTurn.editing = false;
        sourceTurn.editedAt = nowAt;
      } else {
        const m = source as AgenticCopilotMessage;
        m.editing = false;
        m.editedAt = nowAt;
      }
      await submit(text, {
        steer: opts?.steer,
        injected: {
          api,
          turnMeta: {
            messageId: nextMessageId(),
            parentId: messageId,
            version: nextVersion,
            editedAt: nowAt,
          },
        },
      });
      ui.notify(`已编辑并重新发送（v${nextVersion}）`);
      return true;
    },

    /** 重新发送：基于该消息重新 submit，生成新 version，parentId 指向旧消息 */
    resendMessage: async (messageId: string, opts?: { steer?: boolean }): Promise<boolean> => {
      const turn = state.turns.find((t) => t.messageId === messageId || t.id === messageId);
      const msg = state.messages.find((m) => m.id === messageId);
      const text = turn?.userText ?? msg?.content ?? '';
      if (!text) return false;
      const siblings = state.turns.filter((t) => t.messageId === messageId || t.parentId === messageId || t.parentId === turn?.id);
      const nextVersion = Math.max(turn?.version ?? msg?.version ?? 1, ...siblings.map((t) => t.version ?? 1)) + 1;
      await submit(text, {
        steer: opts?.steer,
        injected: {
          api,
          turnMeta: { messageId: nextMessageId(), parentId: messageId, version: nextVersion },
        },
      });
      ui.notify(`已重新发送（v${nextVersion}）`);
      return true;
    },

    /** 重新生成：助手消息重跑，保留旧版本，retryOf 指向被重试消息 */
    regenerateMessage: async (messageId: string, opts?: { steer?: boolean; modification?: { tone?: string; length?: string } }): Promise<boolean> => {
      // 工具栏传 assistant-<turnId>，先归一，否则永远落到「最后一轮」重生成错对象
      const normalized = messageId.startsWith('assistant-') ? messageId.slice('assistant-'.length) : messageId;
      const turn = state.turns.find((t) => t.id === normalized || t.messageId === normalized || t.messageId === messageId);
      if (!turn) return false;
      const text = turn.userText;
      if (!text) return false;
      const mod = opts?.modification;
      const suffix = mod
        ? `（重新生成：${[mod.tone && `语气=${mod.tone}`, mod.length && `长度=${mod.length}`].filter(Boolean).join('，')}）`
        : '';
      const siblings = state.turns.filter((t) => t.parentId === turn.id || t.messageId === turn.messageId);
      const nextVersion = Math.max(turn.version ?? 1, ...siblings.map((t) => t.version ?? 1)) + 1;
      await submit(`${text}${suffix}`, {
        steer: opts?.steer,
        injected: {
          api,
          turnMeta: { messageId: nextMessageId(), parentId: turn.messageId ?? turn.id, retryOf: messageId, version: nextVersion },
        },
      });
      ui.notify(`已重新生成（v${nextVersion}）`);
      return true;
    },

    /** 编辑态开关（P0 内联编辑用） */
    setMessageEditing: (rawId: string, editing: boolean): void => {
      const messageId = rawId.startsWith('assistant-') ? rawId.slice('assistant-'.length) : rawId;
      const turn = state.turns.find((t) => t.messageId === messageId || t.id === messageId);
      if (turn) turn.editing = editing;
      const msg = state.messages.find((m) => m.id === messageId);
      if (msg) msg.editing = editing;
    },

    answerClarify: async (choiceId: string) => {
      const pending = (state as any).pendingClarify as PendingClarify | undefined;
      if (!pending) return;
      const choice = pending.options.find((o) => o.id === choiceId);
      if (!choice) return;
      state.clarifyOptions = [];
      (state as any).pendingClarify = undefined;
      if (pending.turnId) state.activeTurnId = pending.turnId;
      const resumeTurn = currentTurn();
      if (resumeTurn?.clarify) {
        resumeTurn.clarify.pending = false;
        resumeTurn.clarify.choice = choice.id;
      }
      const last = [...state.messages].reverse().find((m) => m.pending && m.options?.some((o) => o.id === choiceId));
      if (last) { last.pending = false; last.choice = choice.id; }
      const content = JSON.stringify({ ok: true, choice: choice.id, label: choice.label });
      state.messages.push({ id: nextMessageId(), role: 'tool', content, at: now() });
      ui.notify(`已选择：${choice.label}`);
      state.loading = true;
      state.stopped = false;
      state.phase = 'streaming';
      try {
        const response = await requestResult(api, pending.planId, {
          tool_call_id: pending.toolCallId,
          results: [{ tool_call_id: pending.toolCallId, content }],
          message: content,
        });
        const loopResult = await runLoop(api, response);
        if (resumeTurn) {
          if (loopResult === 'await_confirm' || loopResult === 'await_clarify') {
            state.phase = 'idle';
          } else if (loopResult === 'stopped') {
            markStopped(resumeTurn);
            state.phase = 'stopped';
          } else {
            finishTurn(resumeTurn, loopResult === 'error' ? 'failed' : 'completed');
            state.phase = 'idle';
          }
        }
      } catch (error: any) {
        state.error = value(error?.message) || '澄清结果回填失败';
        if (resumeTurn) finishTurn(resumeTurn, 'failed', 'error');
        state.phase = 'idle';
      } finally {
        state.loading = false;
        if (!draining && state.phase !== 'stopped' && !state.awaitingConfirm && !state.clarifyOptions.length) {
          void drainQueue({ api });
        }
      }
    },
    confirmAction: async (confirmed: boolean) => {
      const pending = state.awaitingConfirm;
      if (!pending) return;
      state.awaitingConfirm = null;
      if (pending.turnId) state.activeTurnId = pending.turnId;
      const resumeTurn = currentTurn();
      if (!confirmed) {
        const content = JSON.stringify({ ok: false, error: '用户取消执行', confirmed: false });
        state.messages.push({ id: nextMessageId(), role: 'tool', content, at: now() });
        setStepStatus(pending.toolCallId, 'skipped', '用户取消了操作');
        pushAssistant('已取消该操作。');
        // 取消也必须回填给后端，否则 plan 永远挂在 awaiting_confirm 上：
        // 用户下次发消息时 saga 仍认为上一轮在等确认，新指令会被卡住。
        try {
          await requestResult(api, pending.planId, {
            tool_call_id: pending.toolCallId,
            results: [{ tool_call_id: pending.toolCallId, content, confirmed: false }],
            message: content,
            confirm: { tool_call_id: pending.toolCallId, approved: false },
          });
        } catch {
          // 回填失败不影响本地收尾：用户看到的是「已取消」，plan 过期由后端兜底
        }
        if (resumeTurn) finishTurn(resumeTurn, 'completed');
        state.phase = 'idle';
        void drainQueue({ api });
        return;
      }
      state.loading = true;
      state.stopped = false;
      state.phase = 'streaming';
      try {
        const result = await executeCall({ id: pending.toolCallId, name: pending.action, params: pending.params });
        // confirmed: true 必须回填：saga 用 result.confirmed 判定二次确认是否通过，
        // 缺这个字段它会认为「用户还没确认」而继续挂起，后续步骤（如 produceVideo）永远不执行。
        const content = JSON.stringify({ ok: result.ok, data: result.data ?? null, error: result.error, confirmed: true });
        state.messages.push({ id: nextMessageId(), role: 'tool', content, at: now() });
        const response = await requestResult(api, pending.planId, {
          tool_call_id: pending.toolCallId,
          results: [{ tool_call_id: pending.toolCallId, content, confirmed: true }],
          message: content,
          confirm: { tool_call_id: pending.toolCallId, approved: true },
        });
        const loopResult = await runLoop(api, response);
        if (resumeTurn) {
          if (loopResult === 'await_confirm' || loopResult === 'await_clarify') state.phase = 'idle';
          else if (loopResult === 'stopped') { markStopped(resumeTurn); state.phase = 'stopped'; }
          else { finishTurn(resumeTurn, loopResult === 'error' ? 'failed' : 'completed'); state.phase = 'idle'; }
        }
      } catch (error: any) {
        state.error = value(error?.message) || '确认执行失败';
        if (resumeTurn) finishTurn(resumeTurn, 'failed', 'error');
        state.phase = 'idle';
      } finally {
        state.loading = false;
        if (!draining && state.phase !== 'stopped' && !state.awaitingConfirm && !state.clarifyOptions.length) {
          void drainQueue({ api });
        }
      }
    },
    /** 旧 API 名保留（面板停止按钮历史调用点） */
    stopPlan: () => abortTurn(),
    submitQueuedNow: (id: string) => sendQueuedNow(id, { api }),
    /** 供 sources.vue 注册页面数据；返回桥接注销函数 */
    registerPageBridge: (bridge: {
      topics?: () => any[];
      selectTopic?: (id: string) => void;
      workspaceId?: () => string;
      routePath?: () => string;
    }) => {
      if (bridge.topics) pageContext.topics = bridge.topics();
      if (bridge.workspaceId) pageContext.workspaceId = bridge.workspaceId();
      if (bridge.routePath) pageContext.routePath = bridge.routePath();
      const filterBridge = (params: Record<string, any>) => {
        const patch = normalizeSourcesFilterPatch(params);
        Object.assign((bridge as any).filters?.value ?? {}, patch);
      };
      if ((bridge as any).filters) {
        registerSourcesFilterBridge(filterBridge);
        return () => unregisterSourcesFilterBridge(filterBridge);
      }
      return () => {};
    },
  };
}

/** 顶层入口：无 setup 上下文处打开/切换/关闭副驾 */
export const agenticCopilotIsOpen = computed(() => state.open);
export const agenticCopilotPhase = computed(() => state.phase);
export const agenticCopilotQueue = computed(() => state.queue);
export function openAgenticCopilot(mode: AgenticCopilotMode = 'chat') {
  state.open = true;
  state.mode = mode;
  state.error = '';
  if (!copilotIsOpen.value) openLegacyCopilot(mode);
}
export function closeAgenticCopilot() {
  state.open = false;
  if (copilotIsOpen.value) closeLegacyCopilot();
}
export function toggleAgenticCopilot(mode: AgenticCopilotMode = 'chat') {
  if (state.open && state.mode === mode) closeAgenticCopilot();
  else openAgenticCopilot(mode);
}

/** 顶层输入框写入：语音转文本等无 setup 上下文处回填输入框 */
export function setAgenticCopilotInput(text: string) {
  state.input = String(text ?? '');
  state.open = true;
  state.mode = 'chat';
  if (!copilotIsOpen.value) openLegacyCopilot('chat');
}

/** 顶层发送：语音转文本后走统一 submit（忙则入队） */
export async function sendAgenticCopilot(text?: string, injected?: { api?: any; routePath?: string }) {
  const message = value(text ?? state.input);
  if (!message) return;
  captureNuxtContext();
  await submit(message, { injected: injected ?? { api: cachedApi } });
}

/** 全局语音：由 AppTopbar 注册真实 Web Speech 实现（桥接实体住在 copilotActions 单例里） */
let voiceBridge: CopilotVoiceBridge | null = null;
export function registerAgenticVoiceBridge(bridge: CopilotVoiceBridge | null) {
  voiceBridge = bridge;
  registerCopilotVoiceBridge(bridge);
}
export async function startCopilotVoice(opts?: { lang?: string; continuous?: boolean }): Promise<string> {
  if (!voiceBridge) return '';
  return await voiceBridge.start(opts);
}
export async function stopCopilotVoice(): Promise<string> {
  if (!voiceBridge) return '';
  return await voiceBridge.stop();
}
