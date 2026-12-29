import { ForbiddenException, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { DomainEventsService } from '../common/domain-events';
import { randomUUID } from 'node:crypto';
import { AiService } from '../common/ai.service';
import { AgentActionType, AgentPlan, ClarifyOption, IntentLabel, ModelToolCall, PlanSourceLabel } from './schema';
import { openAITools, parseToolArguments, ToolValidationError, TOOL_NAMES } from './tools.registry';
import { SagaCoordinator, StepResult } from './saga.coordinator';
import { HarnessClient } from './harness.client';
import { TtsService } from '../tts/tts.service';
import { runtimeConfigNumber } from '../config-center/runtime-config';
import {
  DEFAULT_RATIO, MODELS, PLATFORMS, SCENE_CONFIG, normalizePlatform, normalizeRatio, platformsFor, ratiosFor,
  type ModelKey, type PlatformKey, type RatioKey, type ResolutionKey,
} from '../common/catalog/catalog';

export interface AgentRunInput {
  message?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  route?: string;
  title?: string;
  userId?: string;
  workspaceId?: string;
  planId?: string;
  /**
   * 用户在副驾输入区显式选的模型 key（llm_models.key）。
   * 空 = 不覆盖，走 'agentic' 路由键的继承链（设置页里「智能体规划」那一格）。
   * 显式指定优先于路由，见 ModelRegistry.resolveExplicit。
   */
  modelKey?: string;
  /** W3C traceparent（由 controller 从入站请求头注入，用于出站链路透传） */
  traceparent?: string;
}

export interface AgentRunOutput {
  planId: string;
  plan: AgentPlan;
  tool_calls: ModelToolCall[];
  assistantText?: string;
  answer?: string;
  source: 'model' | 'fallback';
  /** 规划来源与意图标签：rule-composite=规则兜底复合意图，前端据此提示用户。 */
  planSource?: PlanSourceLabel;
  intent?: IntentLabel;
  steps: AgentPlan['history'];
  interaction?: { type: 'clarify' | 'confirm'; actionId: string; params: Record<string, unknown> };
  error?: string;
}

export interface AgentResultInput {
  planId: string;
  /** controller 从 sid 会话注入的真实用户，校验 plan 归属 */
  userId?: string;
  results?: Array<{
    tool_call_id: string;
    content?: string | Record<string, unknown>;
    ok?: boolean;
    data?: unknown;
    error?: string;
    stepStatus?: 'succeeded' | 'failed' | 'skipped';
    choice?: string;
    confirmed?: boolean;
  }>;
  clarify?: { tool_call_id?: string; choice: string };
  confirm?: { tool_call_id?: string; approved: boolean };
  message?: string;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const aliasRegExp = (alias: string, flags = 'i') => {
  const escaped = escapeRegExp(alias);
  // 单字母 / ASCII 别名用词边界，避免 x 命中 codex、dy 命中 dyson。
  return new RegExp(/^[A-Za-z0-9._+-]+$/.test(alias) ? `\\b${escaped}\\b` : escaped, flags);
};

/**
 * P0：自然语言 → 平台 key 的唯一归一点。
 * 别名 / label / key 全部取自 catalog；长别名优先、同长按 catalog order，
 * 命中后从剩余串剔除，杜绝「微信视频号」被 video channel 与 wechat 双命中。
 * 输出顺序按 catalog order 稳定排列；未知别名不产出（由调用方决定默认平台）。
 */
export function parsePlatformKeys(input: string): PlatformKey[] {
  let remaining = String(input ?? '');
  const hits = new Set<PlatformKey>();
  const candidates = PLATFORMS.flatMap((p) =>
    [p.key, p.label, p.shortLabel, ...p.aliases]
      .map((alias) => String(alias ?? '').trim())
      .filter(Boolean)
      .map((alias) => ({ alias, key: p.key, order: p.order })),
  ).sort((a, b) => b.alias.length - a.alias.length || a.order - b.order || a.alias.localeCompare(b.alias));

  for (const { alias, key } of candidates) {
    if (key === 'other') continue; // 「其他」不是可筛选平台，保留旧行为
    const re = aliasRegExp(alias);
    if (!re.test(remaining)) continue;
    hits.add(key);
    remaining = remaining.replace(re, ' ');
  }
  const order = new Map(PLATFORMS.map((p) => [p.key, p.order]));
  return [...hits].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
}

/** 关键词抽取时屏蔽平台别名；与 parsePlatformKeys 共用 catalog，不另写一份中文名表。 */
const KEYWORD_STOP_WORDS = new RegExp(
  [
    ...PLATFORMS.flatMap((p) => [p.label, p.shortLabel, p.key, ...p.aliases])
      .filter((s) => String(s ?? '').trim())
      .map((s) => (/^[A-Za-z0-9._+-]+$/.test(String(s)) ? `\\b${escapeRegExp(String(s))}\\b` : escapeRegExp(String(s)))),
    '最近', '近期', '今天', '这个月', '本月', '近\\d+天', '低粉', '爆款', '上升', '热搜',
    '选题', '热点', '素材', '筛选', '看看', '推荐', '帮我', '找', '搜', '一下', '的',
    '一个', '按', '话题', '模型', '成稿', '成片', '视频', '做成',
  ].sort((a, b) => b.length - a.length).join('|'),
  'i',
);

/**
 * 系统提示词。默认音色从 tts 音色中心取，不写死：
 * - voiceKey 填进 tool_call 示例里（模型会原样回吐成 produceVideo 的 voice 参数，必须是真实 key）
 * - voiceLabel 填进中文说明里（key 可能是 'Eddy (中文（中国大陆）)' 这种，塞进句子里很丑）
 * 用户把默认音色改成 Eddy，提示词里的话术也跟着变。
 */
const systemProtocol = (voiceKey: string, voiceLabel: string) => `你是「元弈梦媒」的全局 Agentic Copilot。你只能通过调用工具来操控应用；不要在自然语言里写「建议操作/建议导航」。

【输出协议 · 最高优先级】
1. 只输出一个严格 JSON 对象，不要 Markdown 代码块、不要解释、不要额外文字。
2. 若要执行动作：输出 {"tool_calls":[{"id":"call_<唯一id>","type":"function","function":{"name":"<tool name>","arguments":"<JSON 字符串>"}}, ...]}。
3. 若不需要动作：输出 {"answer":"<中文结论>"}。
4. 每个 tool_call.id 必须唯一；arguments 必须是合法的 JSON 字符串（不是对象）。
5. name 只能是白名单工具：${TOOL_NAMES.join(', ')}。

【中文别名与归一化规则】
- 平台：抖音→douyin、小红书→xiaohongshu、微信视频号/视频号→wechat_channels、微信公众号/微信→wechat、B站/哔哩哔哩→bilibili、快手→kuaishou、微博→weibo、知乎→zhihu、推特/X→x、YouTube/油管→youtube；参数 platforms 为 key 数组。「视频号」≠「公众号」，不得混淆。
- 时间：「最近/近期」→days='近 7 天'；「今天」→days='近 24 小时'；只输出枚举值。
- 角度：「低粉爆款/上升热点/今日热搜」直接作为 angle 值。
- 用户说「帮我找 + 平台 + 关键词 + 最近 + 角度」时，输出 navigate(/sources) + setFilter。
- 用户说「找话题→选一个→成稿」时，依次输出 searchTopics → selectTopic → generateDraft；不知道写作习惯时先输出 clarify 选项卡片（2~4 项），不要猜。
- generateDraft / collect 需要二次确认；先规划 tool_call，前端弹确认，用户确认后再执行。

【最高优先场景 · 一句话成片】
用户只要给出一句「内容主张 / 新闻 / 观点」（例如「deepseek flash 4.1 1214 它来了，听说媲美 gemini 4 neon，最强黑马」），
且意图是做成视频 / 出片 / 生成短视频 / 剪一条 / 来一条片子，**必须直接进入成片链，绝不输出产品介绍或反问**：

    generateDraft(mode='original', title=<用户那句话>, goals=['更适合口播','开头3秒抓人','60秒内'], apiOnly=true, returnBody=true)
    → produceVideo(script='{{generateDraft.body}}', title=<用户那句话>, ratio='9:16', voice='${voiceKey}', resolution=<可选，默认 auto>, model=<可选，默认 seedance-2-5>)

规则：
1. 这类请求**不要**先 navigate(/sources)、不要 searchTopics、不要 setFilter —— 用户已经给了内容，不需要再找选题。
2. 第一条 tool_call 就是 generateDraft，第二条是 produceVideo，两条同批输出，让前端依次执行。
3. produceVideo 的 script 必须写占位符 {{generateDraft.body}}，由执行器回填真实口播稿；**不要自己编稿子塞进 script**。
4. 不要输出 clarify 去问「想做哪个平台/多长」——默认 9:16、60 秒内、${voiceLabel}音色、清晰度 auto、模型 seedance-2-5；用户明确要求（如 16:9 / 480p / 720p / 1080p / Seedance 2.5 Flash / Seedance 2.0 Fast VIP）才改。
5. 只有在「用户那句话根本看不出主题」（例如只说了「来个视频」）时才 clarify。

【其它意图路由】
- 「复制/拷贝某条回复」→ 不要规划工具，直接 answer 告诉用户在消息气泡右上角点复制。
- 「提取原文/提取全文」→ answer 指路：素材库卡片上的「提取全文」按钮；不要声称自己已经在转写。
- 闲聊/问产品能力 → answer 直接答，不要塞 tool_calls。
- 完全无法判断意图时 → answer 说明你能做什么（一句话成片、找选题、写稿、成片、封面），并给一个可直接照抄的示例句，而不是只反问。`;

interface ParsedModelOutput {
  calls: ModelToolCall[];
  answer: string;
  validationErrors: string[];
  source: 'model' | 'fallback';
  planSource?: PlanSourceLabel;
  intent?: IntentLabel;
}

/**
 * P0/P1 服务端：基于现有 AiService.chat 的 JSON-only tool_calls 通道。
 * 服务端只做规划 + 校验 + plan 状态，不直接操作前端状态；前端 Action Registry 执行并通过 /result 回填。
 */
@Injectable()
export class AgenticService {
  constructor(
    private readonly ai: AiService,
    private readonly saga: SagaCoordinator,
    private readonly harness: HarnessClient,
    private readonly tts: TtsService,
    @Optional() private readonly events?: DomainEventsService,
  ) {}

  async run(input: AgentRunInput): Promise<AgentRunOutput> {
    const message = String(input?.message ?? '').trim();
    const route = String(input?.route ?? '').trim();
    const title = String(input?.title ?? '').trim();
    const history = Array.isArray(input?.history) ? input.history.slice(-12) : [];
    const userId = String(input?.userId ?? '').trim();
    if (!userId) throw new UnauthorizedException('请先登录');
    const reuseId = String(input?.planId ?? '').trim();
    if (reuseId && this.saga.exists(reuseId) && this.saga.get(reuseId)?.userId !== userId) {
      throw new ForbiddenException('plan 不属于当前用户');
    }
    // 默认音色：本次规划里所有 produceVideo 计划和提示词文案都用它
    const voiceDefault = this.tts.resolveDefault(String(input?.workspaceId ?? ''));

    const plan = (reuseId && this.saga.exists(reuseId))
      ? this.saga.get(reuseId)
      : this.saga.create(reuseId || this.newPlanId(), userId);
    const planId = plan.planId;

    // 模型：本次请求显式选的优先；否则沿用 plan 上记住的（续跑不换模型）；
    // 都没有就留空，交给 'agentic' 路由键的继承链。
    const explicitModel = String(input?.modelKey ?? '').trim();
    if (explicitModel) this.saga.setPlanModel(planId, explicitModel);
    const modelKey = explicitModel || this.saga.planModelKey(planId);

    this.saga.appendUserMessage(planId, this.buildPrompt(message, route, title, history));

    // ── 确定性前置路由：一句话成片 ────────────────────────────────────────────
    // 实测模型对「一句内容主张」会误判成「问我你能做什么」，回一段产品介绍，
    // 完全不产出 tool_calls（用户看到的就是那句固定话术）。这类请求结构极稳定、
    // 参数可完全推导，绝不能交给概率模型决定——命中就直接出确定性计划。
    const oneShot = this.detectOneShotVideo(message, history);
    if (oneShot) {
      const videoScene = SCENE_CONFIG.video;
      const oneShotRatio = oneShot.ratio ?? videoScene.defaults.ratio;
      const oneShotTools: Record<string, unknown> = {
        script: '{{generateDraft.body}}',
        title: oneShot.title,
        ratio: oneShotRatio,
        voice: voiceDefault.key,
      };
      if (oneShot.resolution) oneShotTools.resolution = oneShot.resolution;
      if (oneShot.model) oneShotTools.model = oneShot.model;
      const calls: ModelToolCall[] = [
        {
          id: `call_${randomUUID()}`,
          type: 'function',
          function: {
            name: 'generateDraft' as AgentActionType,
            arguments: JSON.stringify({
              mode: 'original',
              title: oneShot.title,
              topic: oneShot.title,
              goals: ['更适合口播', '开头 3 秒抓人', '60 秒内讲完'],
              apiOnly: true,
              returnBody: true,
            }),
          },
        },
        {
          id: `call_${randomUUID()}`,
          type: 'function',
          function: {
            name: 'produceVideo' as AgentActionType,
            arguments: JSON.stringify({
              script: '{{generateDraft.body}}',
              title: oneShot.title,
              ratio: DEFAULT_RATIO,
              voice: voiceDefault.key,
            }),
          },
        },
      ];
      const dispatched = this.saga.dispatch(planId, calls);
      this.saga.setPlanLabels(planId, { sourceLabel: 'rule-one-shot', intent: 'composite_video' });
      return {
        planId,
        plan: dispatched.plan,
        tool_calls: dispatched.tool_calls,
        assistantText: `好，按这句话出片：先生成口播稿，再渲染 ${oneShotRatio} 视频（${voiceDefault.label}音色${oneShot.resolution ? ` / ${oneShot.resolution}` : ''}${oneShot.model ? ` / ${oneShot.model}` : ''}）。稿件与渲染都需要你点一次确认。`,
        source: 'fallback',
        planSource: 'rule-one-shot',
        intent: 'composite_video',
        steps: dispatched.plan.history,
        interaction: this.interactionPayload(this.saga.pendingInteraction(planId)),
      };
    }

    // P1：优先委托 Python AI Agent 做无状态决策（tool calling + SAG2 检索）；
    // 未启用或失败时优雅降级到本地 AiService 规划（P0 规则兜底仍在）。
    const harness = await this.harness.decide({
      planId,
      userId,
      view: { route, title, workspaceId: String(input.workspaceId ?? '') },
      goal: message,
      history,
      traceparent: input.traceparent,
    });
    if (harness) {
      // 3103 决策 step 经 3101 socket 转发给发起用户（agent:step）
      for (const step of harness.toolCalls ?? []) {
        this.events?.emit('agent.step', { userId, planId, name: step.name, ok: step.ok });
      }
      const calls: ModelToolCall[] = (harness.toolCalls ?? []).map((step) => ({
        id: step.tool_call_id || `call_${randomUUID()}`,
        type: 'function' as const,
        function: {
          name: (step.name as AgentActionType) || 'notify',
          arguments: JSON.stringify(step.arguments ?? {}),
        },
      }));
      const dispatched = this.saga.dispatch(planId, calls);
      const interaction = this.saga.pendingInteraction(planId);
      const pendingNote = harness.pendingApprovalId
        ? `（待用户确认 approvalId=${harness.pendingApprovalId}）`
        : '';
      return {
        planId,
        plan: dispatched.plan,
        tool_calls: dispatched.tool_calls,
        assistantText: harness.answer || '',
        answer: calls.length ? undefined : (harness.answer || '计划执行完成'),
        source: 'model',
        planSource: 'model',
        intent: dispatched.plan.intent ?? 'general',
        steps: dispatched.plan.history,
        interaction: this.interactionPayload(interaction),
        error: harness.stopReason === 'llm_error' ? 'harness_llm_error' : (harness.stopReason === 'pending' ? pendingNote : undefined),
      };
    }

    let parsed = await this.askModel(planId, undefined, {
      ruleFallback: true,
      workspaceId: String(input?.workspaceId ?? ''),
      modelKey,
    });
    const source = parsed.source;
    const planSource: PlanSourceLabel = parsed.planSource ?? (source === 'model' ? 'model' : 'fallback-answer');
    const intent: IntentLabel = parsed.intent ?? 'general';
    this.saga.setPlanLabels(planId, { sourceLabel: planSource, intent });

    // 参数校验失败重试 1 次（把错误回灌给模型，要求重新输出严格 JSON）
    if (parsed.calls.length && parsed.validationErrors.length) {
      const retry = await this.askModel(planId, parsed.validationErrors, {
        workspaceId: String(input?.workspaceId ?? ''),
        modelKey,
      });
      if (retry.calls.length && !retry.validationErrors.length) parsed = retry;
      else parsed = { calls: [], answer: `工具参数校验失败：${parsed.validationErrors.join('；')}。请检查后重试。`, validationErrors: [], source };
    }

    const dispatched = this.saga.dispatch(planId, parsed.calls);
    const interaction = this.saga.pendingInteraction(planId);

    return {
      planId,
      plan: dispatched.plan,
      tool_calls: dispatched.tool_calls,
      assistantText: parsed.answer,
      answer: dispatched.tool_calls.length ? undefined : (parsed.answer || dispatched.answer || '计划执行完成'),
      source,
      planSource: dispatched.plan.sourceLabel ?? planSource,
      intent: dispatched.plan.intent ?? intent,
      steps: dispatched.plan.history,
      interaction: this.interactionPayload(interaction),
    };
  }

  async result(input: AgentResultInput): Promise<AgentRunOutput> {
    const planId = String(input?.planId ?? '').trim();
    if (!planId || !this.saga.exists(planId)) {
      return {
        planId,
        plan: { planId, userId: String(input?.userId ?? ''), steps: [], cursor: 0, status: 'failed', history: [] },
        tool_calls: [],
        answer: 'planId 不存在或已过期',
        source: 'fallback',
        planSource: 'fallback-answer',
        intent: 'general',
        steps: [],
        error: 'unknown_plan_id',
      };
    }

    if (!input?.userId) throw new UnauthorizedException('请先登录');
    if (this.saga.get(planId)?.userId !== input.userId) {
      throw new ForbiddenException('plan 不属于当前用户');
    }
    const results = this.normalizeResults(input);
    let outcome = this.saga.applyResults(planId, results);

    // 复合意图：searchTopics 回填后，把「选一个」clarify 的哨兵选项换成真实候选；
    // 无真实候选时保留两个哨兵，selectTopic 会因无真实 id 失败/补偿，绝不编造话题。
    const pendingClarifyId = this.saga.pendingClarifyId(planId);
    if (pendingClarifyId) {
      const real = this.saga.clarifyTopicOptions(planId, 3);
      const options: ClarifyOption[] = real.length
        ? [...real, { id: '__manual_topic_id__', label: '手动指定真实话题 id', description: '输入一个已存在的话题 id，系统不会编造。' }]
        : [
            { id: '__manual_topic_id__', label: '手动指定真实话题 id', description: '未找到真实候选，请输入已有话题 id。' },
            { id: '__cancel_topic__', label: '取消选题', description: '终止本轮成稿/成片。' },
          ];
      this.saga.setClarifyOptions(planId, pendingClarifyId, options.slice(0, 4));
    }

    let plan = this.saga.get(planId);
    let interaction = this.saga.pendingInteraction(planId);
    let calls: ModelToolCall[] = [];
    let answer = outcome.answer;
    let source: 'model' | 'fallback' = 'model';

    if (input?.message?.trim()) {
      this.saga.appendUserMessage(planId, String(input.message).trim());
    }

    if (!interaction && plan.status === 'completed') {
      // 所有步骤已回填：再调一次模型，拿最终答复或下一轮 tool_calls。
      // 沿用 run() 记在 plan 上的模型，续跑不会悄悄换回路由默认。
      const parsed = await this.askModel(planId, undefined, { modelKey: this.saga.planModelKey(planId) });
      source = parsed.source;
      answer = parsed.answer ?? answer;
      if (parsed.calls.length) {
        const dispatched = this.saga.dispatch(planId, parsed.calls);
        calls = dispatched.tool_calls;
        plan = dispatched.plan;
        interaction = this.saga.pendingInteraction(planId);
        answer = undefined;
      }
    } else if (!interaction && plan.status === 'running') {
      // 还有未执行步骤：把剩余步骤重建为 tool_calls 返回，方便无状态前端继续。
      calls = this.remainingToolCalls(plan);
    } else if (interaction?.type === 'confirm') {
      // 下一步同样需要二次确认（如一句话成片的 produceVideo）：
      // 必须把这一步下发回前端，否则 calls 恒为空，前端 runLoop 直接结束，
      // 用户看到「1 步已完成」却等不到第二张确认卡，视频永远不会开始渲染。
      calls = this.remainingToolCalls(plan);
    }

    return {
      planId,
      plan,
      tool_calls: calls,
      assistantText: answer,
      answer: calls.length ? undefined : (answer || outcome.answer || '已回填结果'),
      source,
      planSource: plan.sourceLabel ?? (source === 'model' ? 'model' : 'fallback-answer'),
      intent: plan.intent ?? 'general',
      steps: plan.history,
      interaction: this.interactionPayload(interaction),
      error: outcome.error,
    };
  }

  async confirm(planId: string, toolCallId: string, approved: boolean): Promise<AgentRunOutput> {
    const outcome = this.saga.confirm(planId, toolCallId, approved);
    return {
      planId,
      plan: outcome.plan,
      tool_calls: [],
      answer: outcome.answer,
      source: 'model',
      planSource: outcome.plan.sourceLabel ?? 'model',
      intent: outcome.plan.intent ?? 'general',
      steps: outcome.plan.history,
      error: outcome.error,
    };
  }

  private interactionPayload(interaction?: { type: 'clarify' | 'confirm'; action: { id: string; params: Record<string, unknown> } }) {
    return interaction ? { type: interaction.type, actionId: interaction.action.id, params: interaction.action.params } : undefined;
  }

  private remainingToolCalls(plan: AgentPlan): ModelToolCall[] {
    return plan.steps.slice(plan.cursor).map((action) => ({
      id: action.id,
      type: 'function',
      function: {
        name: action.type,
        arguments: JSON.stringify(action.params),
      },
    }));
  }

  private normalizeResults(input: AgentResultInput): StepResult[] {
    const out: StepResult[] = [];
    for (const r of input?.results ?? []) {
      if (!r || !r.tool_call_id) continue;
      let parsed: Record<string, unknown> = {};
      if (typeof r.content === 'string') {
        try { parsed = JSON.parse(r.content); } catch { parsed = { ok: true, data: r.content }; }
      } else if (r.content && typeof r.content === 'object') {
        parsed = r.content;
      }
      out.push({
        tool_call_id: r.tool_call_id,
        ok: r.ok ?? (parsed.ok as boolean | undefined) ?? (parsed.stepStatus !== 'failed'),
        data: r.data ?? parsed.data,
        error: r.error ?? (parsed.error as string | undefined),
        stepStatus: r.stepStatus ?? (parsed.stepStatus as StepResult['stepStatus']),
        choice: r.choice ?? (parsed.choice as string | undefined),
        confirmed: r.confirmed ?? (parsed.confirmed as boolean | undefined),
        content: typeof r.content === 'string' ? r.content : JSON.stringify({ ...parsed, ...r }),
      });
    }
    if (input?.clarify) {
      out.push({
        tool_call_id: String(input.clarify.tool_call_id ?? ''),
        ok: true,
        choice: String(input.clarify.choice),
      });
    }
    if (input?.confirm) {
      const confirmId = String(input.confirm.tool_call_id ?? '');
      // 同一个 tool_call_id 已经在 results 里回填过时，只把确认语义合并进去。
      // 若再 push 一条，applyResults 会用它覆盖 step.result —— 那条没有 data，
      // 后续 {{generateDraft.body}} 之类占位符就再也解析不出来（脚本变成字面模板 → 成片失败 → 补偿回滚）。
      const existed = out.find((r) => r.tool_call_id === confirmId);
      if (existed) {
        existed.confirmed = input.confirm.approved;
        if (!input.confirm.approved) {
          existed.ok = false;
          existed.stepStatus = 'skipped';
        }
      } else {
        out.push({
          tool_call_id: confirmId,
          ok: input.confirm.approved,
          confirmed: input.confirm.approved,
          stepStatus: input.confirm.approved ? 'succeeded' : 'skipped',
        });
      }
    }
    return out.filter((r) => !!r.tool_call_id);
  }

  private buildPrompt(message: string, route: string, title: string, history: Array<{ role: string; content: string }>): string {
    const historyText = history
      .filter((h) => h && typeof h.content === 'string' && (h.role === 'user' || h.role === 'assistant'))
      .map((h) => `${h.role === 'user' ? '用户' : '助手'}：${h.content}`)
      .join('\n');
    return [
      historyText ? `最近对话：\n${historyText}` : '',
      `当前页面：${route || '/'}${title ? `（${title}）` : ''}`,
      `用户指令：${message || '请介绍这个系统'}`,
    ].filter(Boolean).join('\n\n');
  }

  private async askModel(
    planId: string,
    correction?: string[],
    options: { ruleFallback?: boolean; workspaceId?: string; modelKey?: string } = {},
  ): Promise<ParsedModelOutput> {
    const messages = this.saga.messages(planId);
    const tail = messages.map((m) => `${m.role}${m.tool_call_id ? `(${m.tool_call_id})` : ''}：${m.content}`).join('\n');
    // 提示词里的默认音色从音色中心现取，不写死
    const voice = this.tts.resolveDefault(options.workspaceId ?? '');
    const protocol = systemProtocol(voice.key, voice.label);
    const prompt = [
      protocol,
      '\n【可用工具 schemas】\n' + JSON.stringify(openAITools()),
      '\n【对话上下文】\n' + (tail || '(无)'),
      correction?.length ? '\n【上一次输出错误，必须修正】\n' + correction.join('\n') : '',
      '\n现在输出严格 JSON：',
    ].join('\n');

    let text = '';
    try {
      // 超时不能太短：本地桥接/云端通道一次 JSON 规划实测 2.5–3.7s，
      // 6s 会把略慢一次的调用直接判死，用户看到的就是固定兜底话术。
      // 用环境变量可调，默认 20s；超过这个时长才认为通道真的挂了。
      const budget = runtimeConfigNumber('agent.model_timeout_ms', 20_000);
      text = await Promise.race([
        // modelKey 非空 = 用户在下拉里显式选的模型，直接覆盖 'agentic' 路由。
        this.ai.chat(prompt, protocol, 'agentic', [], options.workspaceId ?? '', options.modelKey),
        new Promise<string>((_resolve, reject) =>
          setTimeout(() => reject(new Error('model_timeout')), budget),
        ),
      ]);
    } catch {
      text = '';
    }

    if (!text.trim()) {
      if (options.ruleFallback) {
        const fallback = this.ruleFallbackOutput(messages);
        if (fallback) return fallback;
      }
      return { calls: [], answer: this.fallbackAnswer(messages), validationErrors: [], source: 'fallback' };
    }

    const parsed = this.parseModelJson(text);
    if (!parsed) {
      if (options.ruleFallback) {
        const fallback = this.ruleFallbackOutput(messages);
        if (fallback) return fallback;
      }
      return {
        calls: [],
        answer: this.fallbackAnswer(messages, '模型输出不是合法 JSON，已回退。'),
        validationErrors: [],
        source: 'fallback',
      };
    }

    const calls: ModelToolCall[] = [];
    const validationErrors: string[] = [];
    if (Array.isArray(parsed.tool_calls)) {
      for (let i = 0; i < parsed.tool_calls.length; i++) {
        const raw = parsed.tool_calls[i];
        const id = String(raw?.id ?? `call_${randomUUID()}`);
        const name = String(raw?.function?.name ?? '');
        const argsValue = raw?.function?.arguments ?? '{}';
        const args = typeof argsValue === 'string' ? argsValue : JSON.stringify(argsValue);
        try {
          parseToolArguments(name, args);
          calls.push({ id, type: 'function', function: { name: name as AgentActionType, arguments: args } });
        } catch (err) {
          validationErrors.push(err instanceof ToolValidationError ? err.message : String(err));
        }
      }
    }

    return {
      calls,
      answer: typeof parsed.answer === 'string' ? parsed.answer : '',
      validationErrors,
      source: 'model',
    };
  }

  /**
   * 判定「一句话成片」：用户给了一句内容主张/新闻/观点，意图是做成短视频。
   *
   * 判定条件（全部满足才命中，避免误吞普通问题）：
   *   1) 有明确的成片动词：成片/出片/做视频/做成视频/剪一条/来一条片子/生成短视频/做成短视频
   *      —— 或者用户在同一句里既给了内容主张又给了时长/竖屏这类成片参数
   *   2) 句子足够长（≥ 12 字），说明是「内容」而非「命令」；只有命令没有内容时
   *      不知道该讲什么，应交回模型去 clarify
   *   3) 不含提问语气词（怎么/如何/为什么/能不能/是什么），那些是咨询不是下单
   *
   * 命中的结果：标题取用户那句话本身（去掉成片动词尾巴），正文交给 generateDraft 生成。
   */
  private detectOneShotVideo(message: string, history: Array<{ role: string; content: string }>): { title: string; ratio?: RatioKey; resolution?: ResolutionKey; model?: ModelKey } | null {
    const raw = String(message ?? '').trim();
    if (!raw) return null;
    // 多轮里上一轮已经在走成片链时，本轮补充信息不该重新起一条计划
    const lastAssistant = [...(history ?? [])].reverse().find((h) => h && h.role === 'assistant');
    if (lastAssistant && /正在成片|已生成口播稿/.test(String(lastAssistant.content ?? ''))) return null;

    const videoVerb = /成片|出片|做.{0,6}视频|生成.{0,4}视频|剪.{0,4}条|来.{0,4}条片|弄.{0,4}条片|做成.{0,4}短视频/;
    const questionTone = /怎么|如何|为什么|能不能|可不可以|是什么|吗\?|吗？|\?$|？$/;

    const hasVerb = videoVerb.test(raw);
    // 参数型线索：用户直接给了画幅/清晰度/模型/时长/配音，等价于在下成片单
    const hasVideoParam = /竖屏|横屏|方图|9[:：]16|16[:：]9|4[:：]3|3[:：]4|1[:：]1|21[:：]9|9[:：]21|480p|720p|1080p|Seedance|Seedream|六十秒|60\s*秒|三十秒|30\s*秒|配音|音色/i.test(raw);
    if (!hasVerb && !hasVideoParam) return null;
    if (questionTone.test(raw) && !hasVerb) return null;

    // 去掉成片动词尾巴，剩下的才是「内容」。例如
    // 「deepseek flash 4.1 它来了，最强黑马，做成视频」→「deepseek flash 4.1 它来了，最强黑马」
    const title = raw
      .replace(/[，,、]?\s*(帮我|给我|请)?\s*(做成|做|生成|剪成|剪|弄成|来)?\s*(一)?\s*(条|个)?\s*(短视频|视频|片子|成片|片)\s*[。.!！]?$/g, '')
      .replace(/[，,、]\s*$/g, '')
      .trim();

    // 内容太少（只剩命令）时不知道讲什么，交回模型 clarify
    if (title.replace(/[\s\p{P}]/gu, '').length < 12) return null;
    const opts = this.parseVideoOptions(raw);
    return {
      title: title.slice(0, 120),
      ...(opts.ratio !== undefined ? { ratio: opts.ratio } : {}),
      ...(opts.resolution !== undefined ? { resolution: opts.resolution } : {}),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
    };
  }

  /**
   * 从自然语言里提取成片三件套（比例 / 清晰度 / 模型）。
   * 宽松校验：识别到但不在 SCENE_CONFIG.video 枚举里的值一律回落默认，不阻断出片。
   */
  private parseVideoOptions(text: string): { ratio?: RatioKey; resolution?: ResolutionKey; model?: ModelKey } {
    const q = String(text ?? '');
    const scene = SCENE_CONFIG.video;
    const out: { ratio?: RatioKey; resolution?: ResolutionKey; model?: ModelKey } = {};
    // 比例：按 video 场景 6 项逐一匹配（支持 9:16 / 9：16 / 9-16 / 竖屏 / 横屏 / 方图 等写法）
    const ratioCandidates: Array<[RegExp, RatioKey]> = [
      [/9[:：\-]16|竖屏|手机竖版/, '9:16'],
      [/3[:：\-]4|竖版图文|海报/, '3:4'],
      [/16[:：\-]9|横屏|宽屏/, '16:9'],
      [/4[:：\-]3|横版/, '4:3'],
      [/21[:：\-]9|超宽/, '21:9'],
      [/1[:：\-]1|方图|方形/, '1:1'],
    ];
    for (const [re, key] of ratioCandidates) {
      if (re.test(q) && scene.ratios.includes(key)) { out.ratio = key; break; }
    }
    const resMatch = q.match(/(480|720|1080)\s*p/i);
    if (resMatch) {
      const k = `${resMatch[1]}p` as ResolutionKey;
      if ((scene.resolutions.video ?? []).includes(k)) out.resolution = k;
    }
    const modelCandidates: Array<[RegExp, ModelKey]> = [
      [/seedance\s*2\.5\s*(flash|轻量)/i, 'seedance-2-5-flash'],
      [/样片模式|seedance\s*2\.5\s*sample/i, 'seedance-2-5-sample'],
      [/seedance\s*2\.5/i, 'seedance-2-5'],
      [/seedance\s*2\.0\s*mini/i, 'seedance-2-0-mini'],
      [/seedance\s*2\.0\s*fast\s*vip|2\.0\s*fast/i, 'seedance-2-0-fast-vip'],
    ];
    for (const [re, key] of modelCandidates) {
      if (re.test(q) && scene.models.includes(key)) { out.model = key; break; }
    }
    return out;
  }

  /** 从 buildPrompt 拼接的 user 消息里取出真实指令。 */
  private userInstruction(messages: Array<{ role: string; content: string }>): string {    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const raw = String(lastUser?.content ?? '');
    // user 消息是 buildPrompt 拼接的完整文本，取「用户指令：」之后的真实话术，避免路由词混入关键词。
    return (raw.match(/用户指令[：:]\s*(.+)$/m)?.[1] ?? raw).trim();
  }

  /** 意图分档：成稿/成片意图优先于纯筛选，避免复合意图被「找/选题」截断。 */
  private detectRuleIntent(q: string): IntentLabel {
    const draft = /成稿|写稿|写文案|按我的习惯|按习惯/.test(q);
    const video = /成片|做成.{0,8}视频|生成视频|出片/.test(q);
    const topic = /找|筛选|搜|看看|推荐|热点|选题|素材|话题|采集|低粉|爆款/.test(q);
    if (draft && (topic || video)) return video ? 'composite_video' : 'composite_draft';
    if (video && topic) return 'composite_video';
    if (topic) return 'topic_filter';
    return 'general';
  }

  /** 规则兜底统一出口：附带意图/来源标签，前端可区分「规则兜底」与「模型规划」。 */
  private ruleFallbackOutput(messages: Array<{ role: string; content: string }>): ParsedModelOutput | null {
    const q = this.userInstruction(messages);
    const calls = this.ruleBasedToolCalls(messages, q);
    if (!calls.length) return null;
    const intent = this.detectRuleIntent(q);
    const composite = intent === 'composite_draft' || intent === 'composite_video';
    return {
      calls,
      answer: '',
      validationErrors: [],
      source: 'fallback',
      planSource: composite ? 'rule-composite' : 'rule-filter',
      intent,
    };
  }

  /**
   * 规则式意图规划兜底：本地模型通道未就绪时，从用户话术产出结构化 tool_calls。
   * 复合意图（找话题 + 选一个 + 按习惯成稿 [+ 成片]）一次产出完整多步序列；
   * 话题 id 只用 {{clarify.choice}} 占位符，运行时由 searchTopics 的真实候选回填，绝不编造。
   */
  private ruleBasedToolCalls(messages: Array<{ role: string; content: string }>, preparsed?: string): ModelToolCall[] {
    const q = preparsed ?? this.userInstruction(messages);
    const intent = this.detectRuleIntent(q);
    // 热点分析意图（P1）：跳 /insights 带范围参数，不落选题页筛选兜底
    if (/(热点分析|看看.*热点|看一下.*热点|热点.*怎么样|这周热点|本周热点|采集结果.*怎么样)/.test(q)
      && !/(采集一批|采一批|去采集|开始采集|成片|成稿|做.{0,6}视频)/.test(q)) {
      const days = /(今天|24\s*小时)/.test(q) ? 1 : /(30\s*天|本月|这个月)/.test(q) ? 30 : 7;
      return [{
        id: `call_${randomUUID()}`, type: 'function',
        function: { name: 'navigate', arguments: JSON.stringify({ path: `/insights?days=${days}` }) },
      }] as ModelToolCall[];
    }
    if (intent === 'general') return [];

    // 平台别名由 catalog 单一来源生成；parsePlatformKeys 内部长别名优先 + 命中即剔除，
    // 因此「微信视频号」只产出 wechat_channels，不会再被「微信 / 公众号」二次命中。
    const sourceKeys = new Set(platformsFor('sources').map((p) => p.key));
    const parsed = parsePlatformKeys(q);
    const platforms: string[] = parsed.filter((key) => sourceKeys.has(key));
    // saved 是虚拟筛选项（不在 platformsFor('sources') 内），保留旧行为供 setFilter 使用。
    if (parsed.includes('saved') && !platforms.includes('saved')) platforms.push('saved');
    if (!platforms.length) platforms.push(normalizePlatform('douyin'));

    const days = /今天|近24|24小时/.test(q) ? '近 24 小时'
      : /近30|30天|这个月|本月/.test(q) ? '近 30 天'
      : /最近|近期|近7|7天|这一周|本周/.test(q) ? '近 7 天'
      : '全部';
    const angle = /低粉爆款|低粉/.test(q) ? '低粉爆款'
      : /上升热点|上升/.test(q) ? '上升热点'
      : /今日热搜|热搜/.test(q) ? '今日热搜'
      : '全部';
    const sort = /最新|最新发布/.test(q) ? 'new' : /赞粉比|爆款比/.test(q) ? 'ratio' : 'heat';

    // 关键词：优先「关键词 X / 关键词：X」，否则从英文 token 抽取（模型/话题名）。
    let keyword = '';
    const explicit = q.match(/(?:关键词|关键字)[:：\s]*([A-Za-z0-9\u4e00-\u9fa5._+#-]+)/i);
    if (explicit?.[1]) keyword = explicit[1];
    if (!keyword) {
      const tokens = q.match(/[A-Za-z][A-Za-z0-9._+#-]*/g) ?? [];
      keyword = tokens.filter((t) => !KEYWORD_STOP_WORDS.test(t)).slice(0, 3).join(' ');
    }

    const call = (name: AgentActionType, params: Record<string, unknown>): ModelToolCall => ({
      id: `call_${randomUUID()}`, type: 'function', function: { name, arguments: JSON.stringify(params) },
    });
    const calls: ModelToolCall[] = [];
    if (!/\/sources/.test(q)) calls.push(call('navigate', { path: '/sources' }));

    const filter: Record<string, unknown> = { platforms, days, angle, sort };
    if (keyword) filter.keyword = keyword;
    calls.push(call('setFilter', filter));

    if (intent !== 'composite_draft' && intent !== 'composite_video') return calls;

    // 复合意图：完整链路 searchTopics → clarify(真实候选) → selectTopic → generateDraft [→ produceVideo]。
    calls.push(call('searchTopics', { keyword: keyword || '热点', days, platforms, limit: 5 }));
    // 规划阶段不能知道真实话题 id，只放两个哨兵选项；searchTopics 回填后由 result() 换成真实候选。
    calls.push(call('clarify', {
      question: `从刚才搜到的真实话题里选一个，继续${intent === 'composite_video' ? '成稿并成片' : '按你的习惯成稿'}？`,
      options: [
        { id: '__auto_from_search__', label: '使用 searchTopics 的真实候选', description: '候选回填后这里会变成真实话题列表。' },
        { id: '__manual_topic_id__', label: '手动指定真实话题 id', description: '输入一个已存在的话题 id；系统不会编造。' },
      ],
      context: '话题候选与 id 均来自 searchTopics 的真实结果；无候选时请手动指定或取消。',
    }));
    // 真实来源：clarify 用户选择的 id → selectTopic；绝不写死话题 id。
    calls.push(call('selectTopic', {
      sourceId: '{{clarify.choice}}',
      reason: '按用户「选一个」的指令，使用澄清时选定的真实候选',
    }));
    calls.push(call('generateDraft', {
      topicId: '{{selectTopic.selected.id}}',
      mode: 'original',
      goals: ['按我的写作习惯成稿', '严格遵循工作区写作规则'],
    }));
    if (intent === 'composite_video') {
      const scene = SCENE_CONFIG.video;
      const opts = this.parseVideoOptions(q);
      // 全枚举归一：识别到的比例 ∈ video 6 项才采用，否则回落场景默认
      const detected = /(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/.exec(q);
      const normalized = detected ? normalizeRatio(`${detected[1]}:${detected[2]}`) : undefined;
      const ratio: RatioKey = opts.ratio
        ?? (normalized && scene.ratios.includes(normalized) ? normalized : scene.defaults.ratio);
      const resolution: ResolutionKey = opts.resolution ?? scene.defaults.resolution;
      const model: ModelKey = opts.model ?? scene.defaults.model;
      const params: Record<string, unknown> = {
        topicId: '{{selectTopic.selected.id}}',
        contentId: '{{generateDraft.contentId}}',
        script: '{{generateDraft.body}}',
        title: '{{generateDraft.title}}',
        mode: 'auto',
        ratio,
        resolution,
        model,
      };
      calls.push(call('produceVideo', params));
    }
    return calls;
  }

  private parseModelJson(text: string): Record<string, unknown> | null {
    let s = text.trim();
    if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    try { return JSON.parse(s) as Record<string, unknown>; } catch { /* try extract */ }
    const first = s.search(/[{[]/);
    const last = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    if (first >= 0 && last > first) {
      try { return JSON.parse(s.slice(first, last + 1)) as Record<string, unknown>; } catch { /* fallthrough */ }
    }
    return null;
  }

  /**
   * 兜底话术。原则（见 docs/AGENT_INTENT_ROUTING.md §4.4）：
   * 说清发生了什么、为什么、现在能做什么。
   * 绝不假装「我可以带你去…」——那句话会让用户以为助手真的去执行了，
   * 实际什么也没发生，是本轮三个 bug 里最误导用户的一处。
   */
  private fallbackAnswer(messages: Array<{ role: string; content: string }>, prefix = ''): string {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const q = `${lastUser?.content ?? ''}`.trim();
    // 一句话成片请求但通道不可用：要明确告知「没出片」，并给可执行替代
    if (/成片|出片|做.{0,3}视频|短视频|剪.{0,2}条|来.{0,2}条片/.test(q)) {
      return `${prefix}AI 推理通道当前不可用，这一条**没有**开始成片（没有生成稿件，也没有创建渲染任务）。你的这句话我已保留。\n可先恢复模型通道（检查 apps/api/.env 的 OPENAI_BASE_URL / OPENAI_API_KEY 与本地桥接服务），或直接去「写作」页手动写口播稿，再到「成片」页渲染。`.trim();
    }
    return `${prefix}AI 推理通道当前不可用，所以这次没有执行任何操作。\n原因是模型调用没有返回有效结果（超时或通道未配置）；你的输入已保留。\n你可以稍后重试，或直接用左侧导航进入「选题 / 写作 / 成片」手动操作。`.trim();
  }

  private newPlanId(): string {
    return `plan_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  }
}
