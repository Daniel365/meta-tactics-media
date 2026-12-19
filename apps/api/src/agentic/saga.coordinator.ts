import { Injectable, Inject, Optional, OnModuleInit } from '@nestjs/common';
import { AgentAction, AgentActionType, AgentPlan, ClarifyOption, IntentLabel, ModelToolCall, PlanSourceLabel, StepEvent } from './schema';
import { getTool, parseToolArguments, ToolValidationError } from './tools.registry';
import { PersistedPlanState, SagaStore } from './saga.store';

export interface StepResult {
  tool_call_id: string;
  ok?: boolean;
  data?: unknown;
  error?: string;
  stepStatus?: 'succeeded' | 'failed' | 'skipped';
  choice?: string;                 // clarify 用户选择
  confirmed?: boolean;             // confirmRequired 二次确认
  content?: string;                // 原始回填 JSON 字符串（兼容 OpenAI tool 消息）
}

export interface DispatchOutcome {
  plan: AgentPlan;
  tool_calls: ModelToolCall[];
  answer?: string;
  done: boolean;
  error?: string;
}

interface RuntimeStep {
  action: AgentAction;
  applied: boolean;
  confirmed: boolean;
  result?: StepResult;
}

interface PlanState {
  plan: AgentPlan;
  runtime: Map<string, RuntimeStep>;
  order: string[];                  // 步骤执行顺序（= plan.steps 顺序）
  seen: Set<string>;                // 重复 tool_call 检测签名
  messages: Array<{ role: string; content: string; tool_call_id?: string }>;
  maxSteps: number;
}

const MAX_STEPS_DEFAULT = 8;

/**
 * 文档 §7 的 Saga 编排器：
 * status: planning → running → succeeded/completed → failed → compensated（本实现用 completed/failed）
 * cursor 断点、beforeSnapshot 补偿、maxSteps=8 上限、重复 tool_call 检测、每步 StepEvent。
 * clarify / confirmRequired 挂起：awaiting_clarify / awaiting_confirm。
 * plan 存内存 Map（P2 再持久化）。
 */
@Injectable()
export class SagaCoordinator implements OnModuleInit {
  private readonly plans = new Map<string, PlanState>();

  constructor(@Optional() @Inject('SAGA_STORE') private readonly store?: SagaStore) {}

  /** 启动时从持久化后端恢复未完成的 plan（重启后前端带 planId 续跑不丢状态）。 */
  onModuleInit(): void {
    if (!this.store) return;
    for (const [planId, persisted] of this.store.loadAll()) {
      try {
        this.plans.set(planId, this.fromPersisted(persisted));
      } catch {
        // 损坏记录已被 store 层跳过或在此忽略，不影响其他 plan
      }
    }
  }

  create(planId: string, userId: string, maxSteps = MAX_STEPS_DEFAULT): AgentPlan {
    const plan: AgentPlan = {
      planId,
      userId,
      steps: [],
      cursor: 0,
      status: 'planning',
      history: [],
    };
    this.plans.set(planId, {
      plan,
      runtime: new Map(),
      order: [],
      seen: new Set(),
      messages: [],
      maxSteps,
    });
    this.persist(planId);
    return this.snapshot(planId);
  }

  get(planId: string): AgentPlan | undefined {
    const s = this.plans.get(planId);
    return s ? this.clonePlan(s.plan) : undefined;
  }

  exists(planId: string): boolean {
    return this.plans.has(planId);
  }

  /**
   * 把模型本轮 tool_calls 纳入 plan：白名单校验 + 参数校验 + 去重 + maxSteps。
   * 校验失败的调用以 failed StepEvent 记录，不进入待执行队列。
   */
  dispatch(planId: string, calls: ModelToolCall[]): DispatchOutcome {
    const state = this.require(planId);
    const accepted: ModelToolCall[] = [];

    for (const call of calls ?? []) {
      const name = String(call?.function?.name ?? '');
      const tool = getTool(name);
      const actionType = (tool?.name ?? (name as AgentActionType)) as AgentActionType;
      const stepId = String(call?.id || `call_${this.randomId()}`);

      if (call?.type !== 'function' || !tool) {
        this.emit(state, stepId, actionType, 'failed', tool ? 'tool_call.type 必须为 function' : `未注册的工具：${name}`);
        continue;
      }

      const argsRaw = this.argumentsString(call);
      let params: Record<string, unknown>;
      try {
        params = parseToolArguments(name, argsRaw);
      } catch (err) {
        const msg = err instanceof ToolValidationError ? err.message : String(err);
        this.emit(state, stepId, actionType, 'failed', `参数校验失败：${msg}`);
        continue;
      }

      // 占位符必须在下发时就回填：模型二次规划时常把 {{generateDraft.body}} 原样带回来，
      // 若不回填，这一步会带着字面模板去执行（脚本为空 → 失败 → 补偿把已生成稿件一起回滚）。
      params = this.resolvePlaceholders(state, params, undefined, undefined) as Record<string, unknown>;

      // 重复 tool_call 检测：同工具 + 同参数在 plan 内只允许出现一次。
      // 放在回填之后，才能真正识别「模型把同一步重复规划一遍」的情况。
      const signature = `${name}:${JSON.stringify(params)}`;
      if (state.seen.has(signature)) {
        this.emit(state, stepId, actionType, 'skipped', `重复 tool_call 已跳过：${name}`);
        continue;
      }
      state.seen.add(signature);

      if (state.runtime.size >= state.maxSteps) {
        this.emit(state, stepId, actionType, 'skipped', `已到达 maxSteps=${state.maxSteps} 上限，跳过该步骤`);
        continue;
      }

      const action: AgentAction = {
        id: stepId,
        type: actionType,
        params,
        confirmRequired: tool.confirmRequired,
        compensation: tool.compensation ? this.deepClone(tool.compensation) : undefined,
      };
      state.plan.steps.push(action);
      state.order.push(stepId);
      state.runtime.set(stepId, { action, applied: false, confirmed: false });
      this.emit(state, stepId, actionType, 'pending', `已规划：${name}`);
      accepted.push(call);
    }

    // 任何时刻追加步骤都要重算状态：plan 已 completed 时再规划新步骤，
    // 若不同步就会带着 'completed' 状态返回，前端认为整轮结束，新步骤永不执行。
    this.syncStatus(state);
    this.persist(planId);
    return { plan: this.snapshot(planId), tool_calls: accepted, done: false };
  }

  /** 设置规划来源/意图标签（规则兜底 vs 模型规划），随 plan 快照返回给前端。 */
  setPlanLabels(planId: string, labels: { sourceLabel?: PlanSourceLabel; intent?: IntentLabel }): void {
    const state = this.require(planId);
    if (labels.sourceLabel) state.plan.sourceLabel = labels.sourceLabel;
    if (labels.intent) state.plan.intent = labels.intent;
    this.persist(planId);
  }

  /**
   * 记录本 plan 使用的模型。挂在 plan 上而不是只当一次请求参数，
   * 这样 /result 续跑（模型再调一轮拿后续 tool_calls）仍然用同一个模型。
   */
  setPlanModel(planId: string, modelKey: string, modelLabel = ''): void {
    const state = this.require(planId);
    state.plan.modelKey = modelKey || undefined;
    state.plan.modelLabel = modelLabel || undefined;
    this.persist(planId);
  }

  /** 取本 plan 记住的模型 key；空 = 未指定，走路由继承链 */
  planModelKey(planId: string): string {
    return this.plans.get(planId)?.plan.modelKey ?? '';
  }

  /** 追加 assistant 的 tool_calls 到 JSON-only 对话上下文。 */
  appendAssistantToolCalls(planId: string, calls: ModelToolCall[]): void {
    const state = this.require(planId);
    if (calls?.length) state.messages.push({ role: 'assistant', content: JSON.stringify({ tool_calls: calls }) });
    this.persist(planId);
  }

  appendUserMessage(planId: string, content: string): void {
    this.require(planId).messages.push({ role: 'user', content });
    this.persist(planId);
  }

  /** JSON-only 对话上下文（不含 system）。 */
  messages(planId: string): Array<{ role: string; content: string; tool_call_id?: string }> {
    return JSON.parse(JSON.stringify(this.require(planId).messages));
  }

  /** 当前挂起、等待用户交互的步骤（clarify / confirm）。 */
  pendingInteraction(planId: string): { type: 'clarify' | 'confirm'; action: AgentAction } | undefined {
    const state = this.require(planId);
    const step = this.current(state);
    if (!step) return undefined;
    if (step.action.type === 'clarify' && !step.applied) return { type: 'clarify', action: step.action };
    if (step.action.confirmRequired && !step.confirmed) return { type: 'confirm', action: step.action };
    return undefined;
  }

  /** 当前挂起的 clarify 调用 id。 */
  pendingClarifyId(planId: string): string | undefined {
    const pending = this.pendingInteraction(planId);
    return pending?.type === 'clarify' ? pending.action.id : undefined;
  }

  /** 当前 cursor 指向、尚未完成的步骤。 */
  private current(state: PlanState): RuntimeStep | undefined {
    while (state.plan.cursor < state.order.length) {
      const step = state.runtime.get(state.order[state.plan.cursor]);
      if (step && !step.applied) return step;
      state.plan.cursor++; // 跳过已应用/补偿的步骤，保证断点正确
    }
    return undefined;
  }

  /**
   * 回填一个 tool_result 并推进 cursor。
   * clarify → awaiting_clarify；confirmRequired → awaiting_confirm；失败 → 逆序补偿。
   */
  applyResult(planId: string, result: StepResult): DispatchOutcome {
    const outcome = this.applyResultInner(planId, result);
    this.persist(planId);
    return outcome;
  }

  private applyResultInner(planId: string, result: StepResult): DispatchOutcome {
    const state = this.require(planId);
    const step = state.runtime.get(result.tool_call_id);
    if (!step) {
      return { plan: this.snapshot(planId), tool_calls: [], answer: '未找到对应步骤的 tool_call_id', done: false, error: 'unknown_tool_call_id' };
    }

    const msg = result.content ?? JSON.stringify(result);
    state.messages.push({ role: 'tool', tool_call_id: result.tool_call_id, content: msg });
    step.result = result;
    // 回填数据回流到后续步骤的参数占位符（如 {{searchTopics.topics[0].id}}），
    // 确保 selectTopic/produceVideo 使用真实工具结果而不是编造 id。
    this.resolveResultPlaceholders(state, result);

    // 二次确认：未确认时保持挂起，等待 /result 携带 confirmed=true/false 再回填
    if (step.action.confirmRequired && result.confirmed === undefined) {
      this.emit(state, step.action.id, step.action.type, 'running', '等待用户二次确认');
      this.syncStatus(state);
      return { plan: this.snapshot(planId), tool_calls: [], answer: '需要二次确认', done: false };
    }
    if (step.action.confirmRequired && result.confirmed === false) {
      this.emit(state, step.action.id, step.action.type, 'skipped', '用户取消确认，已跳过');
      step.applied = true;
      state.plan.cursor++;
      this.syncStatus(state);
      return { plan: this.snapshot(planId), tool_calls: [], answer: '已取消该操作', done: state.plan.status === 'completed' };
    }
    if (step.action.confirmRequired && result.confirmed === true) step.confirmed = true;

    // 绝不编造话题 id：selectTopic 拿到未解析占位符/哨兵值时直接失败并触发补偿，
    // 保证「选一个」没有真实候选时不会带着假 id 继续成稿/成片。
    if (step.action.type === 'selectTopic') {
      const sid = String(step.action.params.sourceId ?? '').trim();
      if (!sid || sid.startsWith('__') || sid.includes('{{')) {
        this.emit(state, step.action.id, step.action.type, 'failed', '未获得真实话题 id，已停止后续成稿/成片（避免编造数据）');
        return this.compensate(planId, step);
      }
    }

    const failed = result.ok === false || result.stepStatus === 'failed';

    if (step.action.type === 'clarify') {
      this.emit(state, step.action.id, step.action.type, 'succeeded', `用户已澄清：${result.choice ?? '已选择'}`);
      step.applied = true;
      state.plan.cursor++;
      this.syncStatus(state);
      return { plan: this.snapshot(planId), tool_calls: [], answer: '澄清已回填', done: state.plan.status === 'completed' };
    }

    if (failed) {
      this.emit(state, step.action.id, step.action.type, 'failed', `执行失败：${result.error ?? '未知错误'}`);
      return this.compensate(planId, step);
    }

    // 成功：记录 beforeSnapshot（当前 params 作为后续补偿输入）并推进
    this.emit(state, step.action.id, step.action.type, 'succeeded', `已完成：${step.action.type}`);
    step.applied = true;
    state.plan.cursor++;
    this.syncStatus(state);

    const done = state.plan.status === 'completed';
    return {
      plan: this.snapshot(planId),
      tool_calls: [],
      answer: done ? '计划执行完成' : undefined,
      done,
    };
  }

  /** 标记某步骤开始执行（前端已接收并准备执行）。 */
  startStep(planId: string, toolCallId: string): AgentPlan {
    const state = this.require(planId);
    const step = state.runtime.get(toolCallId);
    if (step) this.emit(state, toolCallId, step.action.type, 'running', `正在执行：${step.action.type}`);
    this.persist(planId);
    return this.snapshot(planId);
  }

  /** 显式确认（用户点击确认/取消）：保留确认语义并推进 cursor。 */
  confirm(planId: string, toolCallId: string, approved: boolean): DispatchOutcome {
    return this.applyResult(planId, {
      tool_call_id: toolCallId,
      ok: approved,
      confirmed: approved,
      stepStatus: approved ? 'succeeded' : 'skipped',
      error: approved ? undefined : '用户取消确认',
    });
  }

  /** 批量回填多个 tool_result，返回最后一次推进结果。 */
  applyResults(planId: string, results: StepResult[]): DispatchOutcome {
    let outcome: DispatchOutcome = {
      plan: this.snapshot(planId),
      tool_calls: [],
      done: false,
    };
    for (const r of results ?? []) {
      outcome = this.applyResult(planId, r);
    }
    return outcome;
  }

  /** 显式解锁（用户通过 /result 已回填时通常无需调用）。 */
  resume(planId: string): AgentPlan {
    const state = this.require(planId);
    if (state.plan.status === 'awaiting_clarify' || state.plan.status === 'awaiting_confirm') {
      state.plan.status = 'running';
    }
    this.persist(planId);
    return this.snapshot(planId);
  }

  /** 用真实候选替换规划阶段预置的 clarify 选项（候选来自 searchTopics 的 tool_result）。 */
  setClarifyOptions(planId: string, toolCallId: string, options: ClarifyOption[]): void {
    const state = this.require(planId);
    const step = state.runtime.get(toolCallId);
    if (!step || step.action.type !== 'clarify' || step.applied) return;
    step.action.params = { ...step.action.params, options };
    this.persist(planId);
  }

  /**
   * 按真实 searchTopics 结果自动生成 clarify 选项，避免编造话题 id。
   * 无候选时返回空数组，由调用方退化为「手动指定真实话题 id / 取消」二选项。
   */
  clarifyTopicOptions(planId: string, limit = 4): ClarifyOption[] {
    const state = this.require(planId);
    const step = [...state.runtime.values()]
      .reverse()
      .find((s) => s.action.type === 'searchTopics' && s.result?.data !== undefined);
    if (!step?.result?.data) return [];
    const data = step.result.data as Record<string, unknown>;
    const raw = Array.isArray(data.topics) ? data.topics : Array.isArray(data) ? data : [];
    const options: ClarifyOption[] = [];
    for (const item of raw) {
      const t = item as Record<string, unknown>;
      const id = String(t.id ?? t.sourceId ?? t.source_id ?? '').trim();
      if (!id) continue;
      const label = String(t.title ?? t.name ?? t.topic ?? id).slice(0, 40);
      options.push({
        id,
        label,
        description: String(t.reason ?? t.platform ?? t.url ?? '来自 searchTopics 的真实候选').slice(0, 80),
      });
      if (options.length >= limit) break;
    }
    return options;
  }

  /** 逆序补偿 cursor 之前已成功的步骤；无 compensation 的标记 skipped。 */
  private compensate(planId: string, failed: RuntimeStep): DispatchOutcome {
    const state = this.require(planId);
    state.plan.status = 'compensating';
    const done = state.order
      .slice(0, state.plan.cursor)
      .map((id) => state.runtime.get(id))
      .filter((s): s is RuntimeStep => !!s && s.applied && s.action.type !== 'clarify' && s.action.type !== 'notify');

    for (let i = done.length - 1; i >= 0; i--) {
      const step = done[i];
      if (step.action.compensation) {
        // 补偿参数模板（如 {{produceVideo.jobId}}）从失败步骤及前序真实回填结果解析，解析不到则保留原模板。
        const compensation = {
          ...step.action.compensation,
          params: this.resolvePlaceholders(state, step.action.compensation.params, failed.result),
        };
        this.emit(state, step.action.id, compensation.type, 'compensated', `已按补偿动作回滚：${step.action.type}（${compensation.type}）`);
        state.messages.push({
          role: 'tool',
          content: JSON.stringify({ ok: true, compensation, reason: `rollback ${step.action.type}` }),
        });
      } else {
        this.emit(state, step.action.id, step.action.type, 'skipped', `无补偿动作（${step.action.type} 不可逆）`);
      }
      step.applied = false;
    }
    state.plan.status = 'failed';
    return {
      plan: this.snapshot(planId),
      tool_calls: [],
      answer: `步骤 ${failed.action.id} 失败，已按 Saga 逆序补偿 ${done.length} 个已完成步骤。`,
      done: true,
      error: 'step_failed_compensated',
    };
  }

  /** 按 cursor 当前步骤同步 plan 状态。 */
  private syncStatus(state: PlanState): void {
    const step = this.rawCurrent(state);
    if (!step) {
      state.plan.status = 'completed';
      return;
    }
    if (!step.applied && step.action.type === 'clarify') {
      state.plan.status = 'awaiting_clarify';
      return;
    }
    if (!step.applied && step.action.confirmRequired && !step.confirmed) {
      state.plan.status = 'awaiting_confirm';
      return;
    }
    state.plan.status = 'running';
  }

  private rawCurrent(state: PlanState): RuntimeStep | undefined {
    if (state.plan.cursor >= state.order.length) return undefined;
    return state.runtime.get(state.order[state.plan.cursor]);
  }

  private require(planId: string): PlanState {
    const state = this.plans.get(planId);
    if (!state) throw new Error(`plan not found: ${planId}`);
    return state;
  }

  /** 把内存 PlanState 序列化后落盘（有 store 才生效）。 */
  private persist(planId: string): void {
    if (!this.store) return;
    const state = this.plans.get(planId);
    if (!state) return;
    const persisted: PersistedPlanState = {
      plan: this.clonePlan(state.plan),
      runtime: [...state.runtime.entries()].map(([id, r]) => [id, {
        action: r.action,
        applied: r.applied,
        confirmed: r.confirmed,
        result: r.result ? this.deepClone(r.result) : undefined,
      }]),
      order: [...state.order],
      seen: [...state.seen],
      messages: this.deepClone(state.messages),
      maxSteps: state.maxSteps,
    };
    try {
      this.store.save(planId, persisted);
    } catch {
      // 持久化失败不阻断主流程（降级为纯内存）
    }
  }

  /** 从持久化快照重建内存 PlanState。 */
  private fromPersisted(p: PersistedPlanState): PlanState {
    return {
      plan: this.deepClone(p.plan),
      runtime: new Map(
        (p.runtime ?? []).map(([id, r]) => [id, {
          action: r.action,
          applied: r.applied,
          confirmed: r.confirmed,
          result: r.result,
        }]),
      ),
      order: [...(p.order ?? [])],
      seen: new Set(p.seen ?? []),
      messages: this.deepClone(p.messages ?? []),
      maxSteps: p.maxSteps ?? MAX_STEPS_DEFAULT,
    };
  }

  private argumentsString(call: ModelToolCall): string {
    const fn = call?.function?.arguments;
    return typeof fn === 'string' ? fn : JSON.stringify(fn ?? {});
  }

  /**
   * 把一次 tool_result 的数据按工具名缓存，并回填前序步骤参数里的 {{tool.path}} 占位符。
   * 例如 searchTopics 返回 { topics: [{ id: 'src_1' }] } 后，selectTopic.sourceId
   * 的 {{searchTopics.topics[0].id}} 会被替换为真实候选 id（取不到则保留占位符，绝不编造）。
   */
  private resolveResultPlaceholders(state: PlanState, result: StepResult): void {
    const cached = state.runtime.get(result.tool_call_id);
    if (!cached) return;
    const toolName = cached.action.type;
    // clarify 的选择也作为可引用数据：{{clarify.choice}} → selectTopic.sourceId 的真实/手动话题 id。
    const raw = result.data !== undefined
      ? result.data
      : (toolName === 'clarify' && result.choice !== undefined ? { choice: result.choice } : undefined);
    if (raw === undefined) return;
    const data: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : { value: raw };
    const extra: Record<string, Record<string, unknown>> = { [toolName]: data };
    for (const step of state.runtime.values()) {
      step.action.params = this.resolvePlaceholders(state, step.action.params, undefined, extra) as Record<string, unknown>;
    }
  }

  /** 递归解析字符串中的 {{tool.path.to.value}}；extra 为本次回填的数据（优先级最高）。 */
  private resolvePlaceholders(
    state: PlanState,
    value: unknown,
    fallback?: StepResult,
    extra?: Record<string, unknown>,
  ): unknown {
    if (typeof value === 'string') {
      return value.replace(/\{\{([a-zA-Z][\w]*)((?:\.[a-zA-Z0-9_]+|\[\d+\])*)\}\}/g, (whole, tool: string, path: string) => {
        let resolved: unknown = this.toolResultData(state, tool, fallback, extra);
        if (path && resolved !== undefined && resolved !== null) {
          const segments = path.match(/\.[a-zA-Z0-9_]+|\[\d+\]/g) ?? [];
          for (const segment of segments) {
            const bracket = segment.match(/\[(\d+)\]/);
            const key = bracket ? Number(bracket[1]) : segment.slice(1);
            resolved = (resolved as Record<string, unknown> | unknown[])[key as never] as unknown;
            if (resolved === undefined || resolved === null) break;
          }
        }
        return resolved === undefined || resolved === null ? whole : String(resolved);
      });
    }
    if (Array.isArray(value)) return value.map((v) => this.resolvePlaceholders(state, v, fallback, extra));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value)) out[key] = this.resolvePlaceholders(state, v, fallback, extra);
      return out;
    }
    return value;
  }

  private toolResultData(
    state: PlanState,
    tool: string,
    fallback?: StepResult,
    extra?: Record<string, unknown>,
  ): unknown {
    if (extra && tool in extra) return extra[tool];
    if (fallback && fallback.data !== undefined && state.runtime.get(fallback.tool_call_id)?.action.type === tool) {
      return fallback.data;
    }
    const step = [...state.runtime.values()].find((s) => s.action.type === tool && s.result?.data !== undefined);
    return step?.result?.data;
  }

  private emit(state: PlanState, stepId: string, action: AgentActionType, status: StepEvent['status'], message: string): void {
    state.plan.history.push({
      planId: state.plan.planId,
      stepId,
      action,
      status,
      message,
      at: Date.now(),
    });
  }

  private snapshot(planId: string): AgentPlan {
    return this.clonePlan(this.require(planId).plan);
  }

  private clonePlan(plan: AgentPlan): AgentPlan {
    return JSON.parse(JSON.stringify(plan));
  }

  private deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
  }

  private randomId(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

/** 把 clarify 参数转成前端展示结构（保持文档 ClarifyOption 形状）。 */
export function parseClarifyOptions(params: Record<string, unknown>): ClarifyOption[] {
  return Array.isArray(params.options) ? (params.options as ClarifyOption[]) : [];
}
