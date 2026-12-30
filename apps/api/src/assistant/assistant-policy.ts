import { quote } from '../common/pricing';

/**
 * AI 助手 P0 内核 · 纯策略层（无 Nest 依赖，可单测/eval 直接 import）。
 * 单一工具注册表：用户端与管理端共用契约格式、surface 强隔离；
 * 模型/前端给出的工具名与价格一律不信任，后端按注册表校验、按 pricing 重算。
 */
export type AssistantSurface = 'user' | 'admin';
export type ToolRisk = 'read' | 'low' | 'medium' | 'high';

export type ToolKind = 'server' | 'client' | 'expert' | 'proposal';

export interface AssistantToolDef {
  name: string;
  surface: AssistantSurface;
  title: string;
  risk: ToolRisk;
  /** 统一工具契约（个人 Agent 注册表）：四类 + schema/报价/幂等/超时/失败语义 */
  tool_kind?: ToolKind;
  input_schema?: Record<string, string>;
  output_schema?: Record<string, string>;
  quote_kind?: string;
  idempotency?: string;
  timeout_ms?: number;
  failure_semantics?: string;
  /** 写操作/扣费/高风险必须经确认卡；read 自动执行 */
  confirmRequired: boolean;
  /** 报价 kind（pricing.quote），无则不扣费 */
  quoteKind?: string;
  requiredArgs: string[];
  /** P1 子 agent-as-tool 元数据：专家只读/生成建议，不写业务、不发布、不扣费 */
  kind?: 'tool' | 'expert' | 'publish';
  expertId?: string;
  role?: string;
  description?: string;
  inputSchema?: Record<string, string>;
  outputSchema?: Record<string, string>;
  costCredits?: number;
  readOnly?: boolean;
}

export const ASSISTANT_TOOLS: AssistantToolDef[] = [
  // 用户端陪跑：选题→成稿→成片→封面→发布预览（发布默认只做不发）
  { name: 'user.context', surface: 'user', title: '读取上下文（工作台/余额/资产）', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'user.assets', surface: 'user', title: '查询数字人/音色/技能/模型资产', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'user.quote', surface: 'user', title: '后端重算报价', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'user.topics', surface: 'user', title: '选题候选（采集免费）', risk: 'low', confirmRequired: true, quoteKind: 'collection', requiredArgs: [] },
  { name: 'user.draft', surface: 'user', title: '生成成稿', risk: 'medium', confirmRequired: true, quoteKind: 'writing', requiredArgs: ['title'] },
  { name: 'user.production', surface: 'user', title: '生成成片', risk: 'medium', confirmRequired: true, quoteKind: 'production', requiredArgs: [] },
  { name: 'user.cover', surface: 'user', title: '生成封面', risk: 'medium', confirmRequired: true, quoteKind: 'video_cover', requiredArgs: [] },
  { name: 'user.publish_preview', surface: 'user', title: '发布预览（只预览不发布）', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'user.repurpose', surface: 'user', title: '一稿多吃（生成多平台产物）', risk: 'medium', confirmRequired: true, quoteKind: 'deep_article', requiredArgs: [] },
  { name: 'user.review', surface: 'user', title: '复盘只读（指标/账号/日历）', risk: 'read', confirmRequired: false, requiredArgs: [] },
  // 知识库对接 P0：查 ima/Obsidian/飞书（只读）、导入进选题池、导出回存（写操作确认）
  { name: 'knowledge_search', surface: 'user', title: '查我的知识库（ima/Obsidian/飞书）', risk: 'read', confirmRequired: false, requiredArgs: ['query'], input_schema: { provider: 'obsidian|feishu|ima（可空=查全部个人索引）', query: 'string', limit: 'number?' }, output_schema: { items: 'array' } },
  { name: 'knowledge_import', surface: 'user', title: '把知识条目导入选题池/素材库', risk: 'low', confirmRequired: true, requiredArgs: ['provider'], input_schema: { provider: 'obsidian|feishu|ima', external_id: 'string?', save_to_library: 'boolean?' }, output_schema: { source_id: 'string', saved: 'boolean' } },
  { name: 'knowledge_export', surface: 'user', title: '存到 Obsidian/发到飞书/存 ima', risk: 'low', confirmRequired: true, requiredArgs: ['provider', 'title'], input_schema: { provider: 'obsidian|feishu|ima', title: 'string', content_markdown: 'string?', source_id: 'string?' }, output_schema: { external_id: 'string', url: 'string?', path: 'string?' } },
  // P1 真发布：高风险，默认必停确认卡；仅本 run 发布预授权全匹配才免二次确认（见 publishPreauthDecision）
  { name: 'user.publish', surface: 'user', title: '发布到平台（需确认或本次预授权）', risk: 'high', confirmRequired: true, requiredArgs: [], kind: 'publish', costCredits: 0 },
  // P1 子 agent-as-tools：五专家只读/生成建议，不直接写业务、不发布、不扣费
  { name: 'expert.topic_planner', surface: 'user', title: '选题策划专家', risk: 'read', confirmRequired: false, requiredArgs: [], kind: 'expert', expertId: 'topic_planner', role: '选题策划', description: '热点证据、角度、受众匹配建议', inputSchema: { keyword: 'string?', goal: 'string?', audience: 'string?' }, outputSchema: { angles: 'string[]', evidence: 'string[]', audienceFit: 'string', recommendations: 'string[]' }, costCredits: 0, readOnly: true },
  { name: 'expert.scriptwriter', surface: 'user', title: '编剧专家', risk: 'read', confirmRequired: false, requiredArgs: [], kind: 'expert', expertId: 'scriptwriter', role: '编剧', description: '钩子、结构、口播节奏、合规建议', inputSchema: { title: 'string?', script: 'string?' }, outputSchema: { hook: 'string', structure: 'string[]', pacing: 'string', compliance: 'string[]' }, costCredits: 0, readOnly: true },
  { name: 'expert.visual_director', surface: 'user', title: '视觉导演专家', risk: 'read', confirmRequired: false, requiredArgs: [], kind: 'expert', expertId: 'visual_director', role: '视觉导演', description: '数字人、音色、分镜、封面建议', inputSchema: { title: 'string?', avatar_id: 'string?', voice: 'string?' }, outputSchema: { avatar: 'string', voice: 'string', storyboard: 'string[]', cover: 'string' }, costCredits: 0, readOnly: true },
  { name: 'expert.distribution_operator', surface: 'user', title: '分发运营专家', risk: 'read', confirmRequired: false, requiredArgs: [], kind: 'expert', expertId: 'distribution_operator', role: '分发运营', description: '平台适配、标题、话题、发布时间建议（不发布）', inputSchema: { title: 'string?', platforms: 'string[]?' }, outputSchema: { platformTips: 'object[]', title: 'string', tags: 'string[]', timing: 'string' }, costCredits: 0, readOnly: true },
  { name: 'expert.review_analyst', surface: 'user', title: '复盘分析专家', risk: 'read', confirmRequired: false, requiredArgs: [], kind: 'expert', expertId: 'review_analyst', role: '复盘分析', description: '数据归因、下一轮假设建议', inputSchema: { days: 'number?' }, outputSchema: { findings: 'string[]', hypotheses: 'string[]', nextActions: 'string[]' }, costCredits: 0, readOnly: true },
  // client 工具：下发前端执行，回填须后端验真（导航类可自报，写操作回查业务真相）
  { name: 'client.navigate', surface: 'user', title: '前端导航到页面', risk: 'read', confirmRequired: false, requiredArgs: ['path'], tool_kind: 'client', input_schema: { path: 'string' }, output_schema: { path: 'string' } },
  { name: 'client.set_filter', surface: 'user', title: '前端设置选题筛选', risk: 'read', confirmRequired: false, requiredArgs: [], tool_kind: 'client', input_schema: { platforms: 'string[]?', keyword: 'string?' }, output_schema: { applied: 'boolean' } },
  { name: 'client.toggle_theme', surface: 'user', title: '前端切换亮暗主题', risk: 'read', confirmRequired: false, requiredArgs: [], tool_kind: 'client', input_schema: { theme: 'string?' }, output_schema: { theme: 'string' } },
  { name: 'client.copy_url', surface: 'user', title: '前端复制链接', risk: 'read', confirmRequired: false, requiredArgs: [], tool_kind: 'client', input_schema: { url: 'string?' }, output_schema: { copied: 'boolean' } },
  { name: 'client.save_topic', surface: 'user', title: '前端加入素材库（回查验真）', risk: 'low', confirmRequired: true, requiredArgs: ['source_id'], tool_kind: 'client', input_schema: { source_id: 'string' }, output_schema: { source_id: 'string', saved: 'boolean' } },
  // proposal 工具：只生成确认卡提议，批准后宿主执行，永不直写
  { name: 'proposal.config_change', surface: 'user', title: '配置变更提议（确认后宿主执行）', risk: 'medium', confirmRequired: true, requiredArgs: [], tool_kind: 'proposal', input_schema: { key: 'string?', value: 'unknown?' }, output_schema: { proposal_id: 'string' } },
  { name: 'proposal.plugin_invocation', surface: 'user', title: '插件工具提议（逐项确认权限）', risk: 'medium', confirmRequired: true, requiredArgs: ['plugin_tool_id'], tool_kind: 'proposal', input_schema: { plugin_tool_id: 'string' }, output_schema: { invocation_id: 'string' } },
  { name: 'proposal.memory_candidate', surface: 'user', title: '候选记忆提议（确认后写入）', risk: 'low', confirmRequired: true, requiredArgs: [], tool_kind: 'proposal', input_schema: { key: 'string?', value: 'unknown?' }, output_schema: { memory_id: 'string' } },
  // 管理端：只读巡检/研判 + 退分提议闭环（高风险永不预授权）
  { name: 'admin.inspect', surface: 'admin', title: '只读巡检（服务/任务/账本聚合）', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'admin.failures', surface: 'admin', title: '失败任务研判（聚合）', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'admin.credits_scan', surface: 'admin', title: '积分异常扫描与退分提议清单', risk: 'read', confirmRequired: false, requiredArgs: [] },
  { name: 'admin.refund_execute', surface: 'admin', title: '确认后宿主执行退分并回读账本', risk: 'high', confirmRequired: true, requiredArgs: ['proposalId'] },
];

export function toolFor(surface: AssistantSurface, name: string): AssistantToolDef | null {
  return ASSISTANT_TOOLS.find((t) => t.surface === surface && t.name === name) ?? null;
}

/** 工具种类归一：expert/publish 旧 kind 映射到四类契约 */
export function toolKindOf(tool: AssistantToolDef): ToolKind {
  if (tool.tool_kind) return tool.tool_kind;
  if (tool.kind === 'expert' || tool.name.startsWith('expert.')) return 'expert';
  if (tool.name.startsWith('client.')) return 'client';
  if (tool.name.startsWith('proposal.') || tool.name === 'admin.refund_execute') return 'proposal';
  return 'server';
}

/** 对外注册表契约（字段全下划线）：新工具接入只登记此契约，不改 Kernel */
export function toolContract(tool: AssistantToolDef) {
  const kind = toolKindOf(tool);
  return {
    name: tool.name,
    surface: tool.surface,
    title: tool.title,
    tool_kind: kind,
    risk: tool.risk,
    confirm_required: tool.confirmRequired,
    input_schema: tool.input_schema ?? tool.inputSchema
      ?? Object.fromEntries(tool.requiredArgs.map((k) => [k, 'string'])),
    output_schema: tool.output_schema ?? tool.outputSchema ?? { summary: 'string', ref_id: 'string?' },
    quote_kind: tool.quote_kind ?? tool.quoteKind ?? null,
    idempotency: tool.idempotency
      ?? (kind === 'server' ? 'step_idempotency_key_plus_attempt' : kind === 'client' ? 'client_result_once_cas' : 'confirmation_cas_args_hash'),
    timeout_ms: tool.timeout_ms ?? (kind === 'expert' ? 60_000 : kind === 'client' ? 120_000 : 900_000),
    failure_semantics: tool.failure_semantics
      ?? (kind === 'proposal' ? 'rejected_or_expired_no_write'
        : kind === 'client' ? 'unverified_or_timeout_failed_retryable'
        : 'failed_final_retryable_no_fake_success'),
    read_only: tool.readOnly ?? tool.risk === 'read',
  };
}

export function toolRegistry(surface: AssistantSurface) {
  return ASSISTANT_TOOLS.filter((t) => t.surface === surface).map(toolContract);
}

/** 校验模型/前端提出的工具调用：表外工具、跨 surface、缺参一律拒绝（防注入越权） */
export function validateToolCall(
  surface: AssistantSurface,
  name: string,
  args: Record<string, unknown> = {},
): { ok: true; tool: AssistantToolDef } | { ok: false; error: string } {
  const tool = toolFor(surface, String(name ?? ''));
  if (!tool) return { ok: false as const, error: `工具不在 ${surface} 注册表内或越权：${String(name ?? '')}` };
  for (const key of tool.requiredArgs) {
    if (args[key] === undefined || args[key] === null || String(args[key]).trim() === '') {
      return { ok: false as const, error: `${tool.name} 缺少必填参数 ${key}` };
    }
  }
  return { ok: true as const, tool };
}

export interface PlanStepInput { tool: string; args?: Record<string, unknown> }
export interface PricedStep extends PlanStepInput { title: string; risk: ToolRisk; confirmRequired: boolean; credits: number; breakdown: { label: string; credits: number }[] }

/** 整单报价：后端按 pricing 重算，忽略前端/模型传入的任何价格字段 */
export function pricePlan(surface: AssistantSurface, steps: PlanStepInput[], member = false) {
  const priced: PricedStep[] = [];
  for (const step of steps) {
    const v = validateToolCall(surface, step.tool, step.args ?? {});
    if (v.ok === false) return { ok: false as const, error: v.error };
    // 报价参数归一：与业务服务实际扣费口径对齐，避免预算闸门按低估价放行
    // （成片 avatar_id→avatar、三版口播 variants→rewrite_variants、一稿多吃缺省 3 张配图）。
    const rawArgs = step.args ?? {};
    const quoteArgs: Record<string, unknown> = { ...rawArgs };
    let quoteKind = v.tool.quoteKind;
    if (step.tool === 'user.production' && (rawArgs.avatar_id || rawArgs.avatar)) quoteArgs.avatar = true;
    if (step.tool === 'user.draft' && rawArgs.variants) quoteKind = 'rewrite_variants';
    if (step.tool === 'user.repurpose' && quoteArgs.images === undefined) {
      quoteArgs.images = String(rawArgs.format ?? '') === 'xiaohongshu' ? 0 : 3;
    }
    const q = quoteKind ? quote(quoteKind, quoteArgs, member) : { credits: 0, breakdown: [] };
    priced.push({
      tool: step.tool, args: step.args ?? {}, title: v.tool.title, risk: v.tool.risk,
      confirmRequired: v.tool.confirmRequired, credits: q.credits, breakdown: q.breakdown,
    });
  }
  return { ok: true as const, steps: priced, totalCredits: priced.reduce((s, x) => s + x.credits, 0) };
}

/** 预算闸门：批准预算内放行，超预算暂停等新确认（编排本身不单独收费） */
export function budgetGate(totalCredits: number, approvedBudget: number | null | undefined) {
  if (approvedBudget === null || approvedBudget === undefined) {
    return { allowed: false, reason: 'awaiting_budget_approval' as const };
  }
  if (totalCredits > approvedBudget) return { allowed: false, reason: 'budget_exceeded' as const };
  return { allowed: true, reason: 'within_budget' as const };
}

/** 默认陪跑计划（新用户默认陪跑；发布只预览） */
export function defaultCompanionPlan(title: string): PlanStepInput[] {
  return [
    { tool: 'user.topics', args: { keyword: title } },
    { tool: 'user.draft', args: { title } },
    { tool: 'user.production', args: {} },
    { tool: 'user.cover', args: { title } },
    { tool: 'user.publish_preview', args: {} },
  ];
}

/* ---------------- 一步到位 / 陪跑推进判定 ---------------- */

export type AssistantMode = 'companion' | 'one_shot';

/**
 * 写步骤是否可免逐个确认自动执行：
 * - companion：永远逐阶段确认（read 步骤不走这里，confirmRequired=false 直接执行）；
 * - one_shot：整单预算已批准且本步在预算内才自动连续执行；
 * - 高风险（high，如退分）永不预授权；发布类工具永不自动（publish_preview 只预览，本身是 read）。
 */
export function autoExecuteDecision(input: {
  mode: string;
  tool: AssistantToolDef;
  budgetApproved: boolean;
  withinBudget: boolean;
  args?: Record<string, unknown>;
  /** P1：后端按本 run 预授权重算的判定（前端自报 allowed 不算数，调用方必须传后端判定） */
  publishPreauth?: { allowed: boolean; reason: string };
}): { auto: boolean; reason: string } {
  const { tool } = input;
  if (!tool.confirmRequired) return { auto: true, reason: 'read_no_confirm' };
  if (tool.name === 'user.publish') {
    // 发布默认只做不发：无预授权/不匹配/过期/跨 run 一律停确认卡；
    // 仅平台+账号+时间窗全匹配（后端判定）才免二次确认。显式要求确认时仍停。
    if (input.args?.requireConfirmation === true) return { auto: false, reason: 'explicit_confirmation_requested' };
    if (input.publishPreauth?.allowed) return { auto: true, reason: 'publish_preauth_matched' };
    return { auto: false, reason: input.publishPreauth?.reason ?? 'publish_no_preauth' };
  }
  if (tool.risk === 'high') return { auto: false, reason: 'high_risk_never_preauthorized' };
  if (tool.name.includes('publish') && tool.name !== 'user.publish_preview') {
    return { auto: false, reason: 'publish_never_auto' };
  }
  if (input.args?.requireConfirmation === true) return { auto: false, reason: 'explicit_confirmation_requested' };
  if (input.mode !== 'one_shot') return { auto: false, reason: 'companion_step_confirmation' };
  if (!input.budgetApproved) return { auto: false, reason: 'awaiting_budget_approval' };
  if (!input.withinBudget) return { auto: false, reason: 'budget_exceeded' };
  return { auto: true, reason: 'one_shot_within_approved_budget' };
}

/* ---------------- 澄清合并（最多 3 个结构化问题，一张卡问完） ---------------- */

export interface ClarificationOption { value: string; label: string; recommended?: boolean }
export interface ClarificationQuestion {
  key: string;
  question: string;
  options: ClarificationOption[];
  allowFreeText: boolean;
  required: boolean;
}

const blank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';

/**
 * 先做可推导槽位的自动回填（goal/title/keyword 互通），只把真缺的关键槽位
 * 合并成一张澄清卡的问题。绝不臆造 id：content_id/proposalId 等只能由用户提供，
 * 选项只来自真实数据（如用户自己的工作台列表，由调用方传入）。
 */
export function normalizePlanSlots(goal: string, steps: PlanStepInput[]): { goal: string; steps: PlanStepInput[] } {
  const out = steps.map((s) => ({ tool: s.tool, args: { ...(s.args ?? {}) } }));
  const draft = out.find((s) => s.tool === 'user.draft');
  const topics = out.find((s) => s.tool === 'user.topics');
  const cover = out.find((s) => s.tool === 'user.cover');
  const title = String(draft?.args?.title ?? cover?.args?.title ?? '').trim();
  const keyword = String(topics?.args?.keyword ?? '').trim();
  const resolvedGoal = String(goal ?? '').trim() || title || keyword;
  if (draft && blank(draft.args?.title) && resolvedGoal) draft.args!.title = resolvedGoal;
  if (topics && blank(topics.args?.keyword) && resolvedGoal) topics.args!.keyword = resolvedGoal;
  if (cover && blank(cover.args?.title) && resolvedGoal) cover.args!.title = resolvedGoal;
  return { goal: resolvedGoal, steps: out };
}

export function detectClarification(input: {
  surface: AssistantSurface;
  goal: string;
  steps: PlanStepInput[];
  workspaceId?: string;
  /** 用户真实工作台（多于 1 个且未指定时才问；value 必须是真实 id） */
  workspaces?: { id: string; name: string }[];
}): ClarificationQuestion[] {
  const questions: ClarificationQuestion[] = [];
  const { goal, steps } = normalizePlanSlots(input.goal, input.steps);
  const has = (tool: string) => steps.some((s) => s.tool === tool);
  const argOf = (tool: string, key: string) => steps.find((s) => s.tool === tool)?.args?.[key];

  if (input.surface === 'user') {
    const needsTopic = has('user.topics') || has('user.draft') || has('user.cover') || has('user.production');
    if (!goal && needsTopic) {
      questions.push({
        key: 'title',
        question: '这条内容想讲什么主题？给一句话主题或标题即可。',
        options: [],
        allowFreeText: true,
        required: true,
      });
    }
    if (has('user.repurpose')) {
      if (blank(argOf('user.repurpose', 'format'))) {
        questions.push({
          key: 'format',
          question: '一稿多吃要生成哪个平台的产物？',
          options: [
            { value: 'wechat', label: '公众号长文', recommended: true },
            { value: 'xiaohongshu', label: '小红书图卡' },
          ],
          allowFreeText: true,
          required: true,
        });
      }
      const hasDraftBefore = steps.findIndex((s) => s.tool === 'user.draft')
        < steps.findIndex((s) => s.tool === 'user.repurpose')
        && has('user.draft');
      if (blank(argOf('user.repurpose', 'content_id')) && !hasDraftBefore) {
        questions.push({
          key: 'content_id',
          question: '一稿多吃需要一篇母稿：请提供已有稿件的 ID，或先在计划里加一步生成成稿。',
          options: [],
          allowFreeText: true,
          required: true,
        });
      }
    }
    const hasWrite = steps.some((s) => {
      const t = toolFor('user', s.tool);
      return !!t && t.confirmRequired;
    });
    if (hasWrite && blank(input.workspaceId) && (input.workspaces?.length ?? 0) > 1) {
      questions.push({
        key: 'workspaceId',
        question: '这次创作放在哪个工作台？',
        options: (input.workspaces ?? []).slice(0, 6).map((w, i) => ({
          value: w.id, label: w.name || w.id, recommended: i === 0,
        })),
        allowFreeText: false,
        required: true,
      });
    }
  } else {
    // 管理端：只问计划里真缺的必填参数（如退分提议 id），不臆造
    for (const step of steps) {
      const tool = toolFor('admin', step.tool);
      if (!tool) continue;
      for (const key of tool.requiredArgs) {
        if (blank(step.args?.[key]) && !questions.some((q) => q.key === key)) {
          questions.push({
            key,
            question: `${tool.title} 需要参数 ${key}，请提供。`,
            options: [],
            allowFreeText: true,
            required: true,
          });
        }
      }
    }
  }
  return questions.slice(0, 3);
}

/** 校验澄清答案：必填不可空；不允许自由文本时必须是选项之一。返回错误文案或 null。 */
export function validateClarificationAnswers(
  questions: ClarificationQuestion[],
  answers: Record<string, unknown>,
): string | null {
  for (const q of questions) {
    const v = answers?.[q.key];
    if (blank(v)) {
      if (q.required) return `请回答「${q.question}」`;
      continue;
    }
    if (!q.allowFreeText && q.options.length && !q.options.some((o) => o.value === String(v))) {
      return `「${q.key}」的答案不在可选项内`;
    }
  }
  return null;
}

/** 把澄清答案回填到计划参数（纯函数）：title/keyword 互通，format/content_id/proposalId 落到对应步骤。 */
export function applyClarificationAnswers(
  goal: string,
  steps: PlanStepInput[],
  answers: Record<string, unknown>,
): { goal: string; steps: PlanStepInput[]; workspaceId?: string } {
  const out = steps.map((s) => ({ tool: s.tool, args: { ...(s.args ?? {}) } }));
  let resolvedGoal = String(goal ?? '').trim();
  const title = String(answers?.title ?? answers?.goal ?? '').trim();
  if (title) resolvedGoal = resolvedGoal || title;
  const keyword = String(answers?.keyword ?? '').trim();
  for (const step of out) {
    if (step.tool === 'user.draft' && title) step.args!.title = title;
    if (step.tool === 'user.cover' && title && blank(step.args?.title)) step.args!.title = title;
    if (step.tool === 'user.topics' && (keyword || title)) step.args!.keyword = keyword || title;
    if (step.tool === 'user.repurpose') {
      if (!blank(answers?.format)) step.args!.format = String(answers.format).trim();
      if (!blank(answers?.content_id)) step.args!.content_id = String(answers.content_id).trim();
    }
    // 管理端必填参数（如 proposalId）回填到缺该参数的步骤
    for (const [k, v] of Object.entries(answers ?? {})) {
      if (['title', 'goal', 'keyword', 'format', 'content_id', 'workspaceId'].includes(k)) continue;
      if (blank(step.args?.[k]) && !blank(v)) step.args![k] = typeof v === 'string' ? v.trim() : v;
    }
  }
  const normalized = normalizePlanSlots(resolvedGoal, out);
  return {
    goal: normalized.goal,
    steps: normalized.steps,
    workspaceId: blank(answers?.workspaceId) ? undefined : String(answers.workspaceId).trim(),
  };
}

/* ---------------- 异步终态精确唤醒匹配 ---------------- */

export interface ExternalRef { kind: string; refId: string }

/**
 * 终态事件只唤醒 ref 精确匹配的 waiting_external 步骤：
 * 无 ref 的事件一律不唤醒（旧实现取任意 waiting 步骤会串单）；
 * kind 兼容：jobs 任务 kind=job，成片 kind=production（事件 kind 字段为 production），
 * pipeline 事件只认 kind=pipeline 的引用。
 */
export function matchExternalRef(
  stored: ExternalRef | null | undefined,
  event: { kind: string; refId?: string; jobKind?: string },
): boolean {
  if (!stored?.refId || !event.refId) return false;
  if (String(stored.refId) !== String(event.refId)) return false;
  if (stored.kind === 'job') return event.kind === 'job' && event.jobKind !== 'production';
  if (stored.kind === 'production') {
    return (event.kind === 'job' && event.jobKind === 'production') || event.kind === 'production';
  }
  if (stored.kind === 'publish') {
    return (event.kind === 'job' && event.jobKind === 'publish') || event.kind === 'publish';
  }
  return stored.kind === event.kind;
}


/* ---------------- P1 发布本次预授权（仅本 run，默认不预授权） ---------------- */

export interface PublishPreauth {
  runId: string;
  platforms: string[];
  accountIds: string[];
  windowStart: string;
  windowEnd: string;
  grantedAt: string;
  grantedBy: string;
}

const strList = (v: unknown): string[] => Array.isArray(v)
  ? [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, 20)
  : [];

/**
 * 归一化前端传入的 publishPreauth：未传/传 null = 不预授权（默认）；
 * 传了就必须平台+账号+时间窗齐全合法，否则抛错明示（不静默降级成半预授权）。
 * runId/grantedBy 只认后端（session+本 run），前端自报一律忽略。
 */
export function normalizePublishPreauth(
  input: unknown, runId: string, grantedBy: string,
): PublishPreauth | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('publishPreauth 必须是对象');
  const raw = input as Record<string, unknown>;
  const platforms = strList(raw.platforms);
  const accountIds = strList(raw.accountIds ?? raw.account_ids);
  const windowStart = String(raw.windowStart ?? raw.window_start ?? '').trim();
  const windowEnd = String(raw.windowEnd ?? raw.window_end ?? '').trim();
  if (!platforms.length) throw new Error('publishPreauth.platforms 必填（预授权必须限定平台）');
  if (!accountIds.length) throw new Error('publishPreauth.accountIds 必填（预授权必须限定账号）');
  const startMs = Date.parse(windowStart);
  const endMs = Date.parse(windowEnd);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new Error('publishPreauth.windowStart/windowEnd 必须是合法时间');
  }
  if (endMs <= startMs) throw new Error('publishPreauth 时间窗结束必须晚于开始');
  if (endMs - startMs > 7 * 24 * 3600 * 1000) throw new Error('publishPreauth 时间窗最长 7 天（本次预授权，不做长期授权）');
  return {
    runId, platforms, accountIds,
    windowStart: new Date(startMs).toISOString(),
    windowEnd: new Date(endMs).toISOString(),
    grantedAt: new Date().toISOString(), grantedBy,
  };
}

/** 发布步骤有效参数：步骤未指定平台/账号时用预授权限定值（按构造全匹配）；指定了就按指定值校验 */
export function effectivePublishArgs(
  args: Record<string, unknown> = {}, preauth?: PublishPreauth | null,
): { platforms: string[]; accountIds: string[]; scheduledAt: string } {
  const platforms = strList(args.platforms);
  const accountIds = strList(args.accountIds ?? args.account_ids
    ?? (args.accountId ? [args.accountId] : args.account_id ? [args.account_id] : []));
  return {
    platforms: platforms.length ? platforms : [...(preauth?.platforms ?? [])],
    accountIds: accountIds.length ? accountIds : [...(preauth?.accountIds ?? [])],
    scheduledAt: String(args.scheduledAt ?? args.scheduled_at ?? args.publishAt ?? '').trim(),
  };
}

/**
 * 预授权放行判定（后端重算）：仅当本 run + 平台子集 + 账号子集 + 时间窗内
 * （有 scheduledAt 按它、无则按当前时刻）全匹配才 allowed；其余一律停确认卡。
 */
export function publishPreauthDecision(input: {
  preauth?: PublishPreauth | null;
  runId: string;
  platforms: string[];
  accountIds: string[];
  scheduledAt?: string;
  nowMs?: number;
}): { allowed: boolean; reason: string } {
  const { preauth } = input;
  if (!preauth) return { allowed: false, reason: 'publish_no_preauth' };
  if (preauth.runId !== input.runId) return { allowed: false, reason: 'publish_preauth_cross_run' };
  const platforms = strList(input.platforms);
  const accountIds = strList(input.accountIds);
  if (!platforms.length) return { allowed: false, reason: 'publish_preauth_platform_missing' };
  if (!accountIds.length) return { allowed: false, reason: 'publish_preauth_account_missing' };
  if (!platforms.every((x) => preauth.platforms.includes(x))) {
    return { allowed: false, reason: 'publish_preauth_platform_mismatch' };
  }
  if (!accountIds.every((x) => preauth.accountIds.includes(x))) {
    return { allowed: false, reason: 'publish_preauth_account_mismatch' };
  }
  const atMs = input.scheduledAt ? Date.parse(input.scheduledAt) : (input.nowMs ?? Date.now());
  if (!Number.isFinite(atMs)) return { allowed: false, reason: 'publish_preauth_time_invalid' };
  if (atMs < Date.parse(preauth.windowStart)) return { allowed: false, reason: 'publish_preauth_window_not_started' };
  if (atMs > Date.parse(preauth.windowEnd)) return { allowed: false, reason: 'publish_preauth_expired' };
  return { allowed: true, reason: 'publish_preauth_matched' };
}

/* ---------------- P1 项目记忆（显式写入，不偷学） ---------------- */

export type MemoryScope = 'project' | 'preference';
export interface AssistantMemoryRecord {
  id: string; surface: string; ownerId: string; workspaceId: string;
  scope: MemoryScope; key: string; value: unknown; source: string;
  expiresAt: string | null; createdAt: string; updatedAt: string;
  layer?: string; confidence?: number; status?: string;
  workspace_id?: string; owner_id?: string; expires_at?: string | null;
  created_at?: string; updated_at?: string; last_used_at?: string | null;
}

/** 记忆写入归一化：只接受显式来源；采集/稿件/技能等自动来源一律拒绝（禁止偷学） */
export function normalizeMemoryInput(input: any): {
  scope: MemoryScope; key: string; value: unknown; source: string;
  workspaceId: string; expiresAt: string | null;
} {
  const scope = String(input?.scope ?? 'project').trim();
  if (scope !== 'project' && scope !== 'preference') throw new Error('scope 只能是 project 或 preference');
  // 前端自由文本契约 {scope,content} 兼容：content 作 value，key 按内容哈希派生
  // （同内容重复添加幂等更新、不同内容互不覆盖）；结构化写入仍走 {key,value}
  const content = typeof input?.content === 'string' ? input.content.trim() : '';
  const value = input?.value !== undefined ? input.value : content || undefined;
  let key = String(input?.key ?? '').trim();
  if (!key && content) {
    let h = 5381;
    for (let i = 0; i < content.length; i++) h = ((h << 5) + h + content.charCodeAt(i)) >>> 0;
    key = `note_${h.toString(36)}_${content.length}`;
  }
  if (!key || key.length > 80 || /[\s]/.test(key)) throw new Error('key 必填、≤80 字符且不含空白（或传 content 自由文本）');
  if (value === undefined) throw new Error('value 必填（或传 content 自由文本）');
  if (JSON.stringify(value).length > 8192) throw new Error('value 过大（≤8KB）');
  const source = String(input?.source ?? 'explicit').trim() || 'explicit';
  // 推测/复盘来源只许进候选记忆（收件箱确认后才生效），不偷学直写 active
  const candidateOnly = ['inferred', 'review', 'schedule', 'proactive'].includes(source);
  if (!['explicit', 'confirmation'].includes(source) && !candidateOnly) {
    throw new Error(`记忆来源 ${source} 不允许自动写入：仅显式设置或确认卡可写（不偷学）`);
  }
  if (candidateOnly && input?.status !== 'candidate') {
    throw new Error(`记忆来源 ${source} 只能写候选记忆（status=candidate），确认后才生效`);
  }
  let expiresAt: string | null = null;
  const rawExpires = input?.expiresAt ?? input?.expires_at;
  if (rawExpires !== undefined && rawExpires !== null && String(rawExpires).trim() !== '') {
    const ms = Date.parse(String(rawExpires));
    if (!Number.isFinite(ms)) throw new Error('expiresAt 必须是合法时间');
    if (ms <= Date.now()) throw new Error('expiresAt 必须在未来');
    expiresAt = new Date(ms).toISOString();
  }
  return {
    scope, key, value, source,
    workspaceId: String(input?.workspaceId ?? input?.workspace_id ?? '').trim(),
    expiresAt,
  };
}

/** 记忆可见性：surface+owner 强隔离；workspace 记忆仅同工作台（或未指定工作台时本人全部）可见；过期不可见 */
export function memoryVisibleTo(
  memory: AssistantMemoryRecord,
  principal: { surface: string; id: string },
  workspaceId = '',
  nowMs = Date.now(),
): boolean {
  if (memory.surface !== principal.surface || memory.ownerId !== principal.id) return false;
  if (memory.expiresAt && Date.parse(memory.expiresAt) <= nowMs) return false;
  if (workspaceId && memory.workspaceId && memory.workspaceId !== workspaceId) return false;
  return true;
}

/* ---------------- P1 子 agent-as-tools ---------------- */

export interface SubagentDef {
  id: string; tool: string; tools: string[]; name: string; role: string; title: string; description: string;
  surface: AssistantSurface; readOnly: true; costCredits: 0;
  inputSchema: Record<string, string>; outputSchema: Record<string, string>;
}

export const ASSISTANT_SUBAGENTS: SubagentDef[] = ASSISTANT_TOOLS
  .filter((t) => t.kind === 'expert')
  .map((t) => ({
    id: t.expertId!, tool: t.name, tools: [t.name], name: t.title, role: t.role!, title: t.title,
    description: t.description ?? '', surface: t.surface,
    readOnly: true as const, costCredits: 0 as const,
    inputSchema: t.inputSchema ?? {}, outputSchema: t.outputSchema ?? {},
  }));

/**
 * 专家越权检查：专家只能产出建议，参数里引用管理员工具/跨 surface/发布/写业务
 * 一律拒绝。返回错误文案或 null。主助手调度专家时与专家执行前都查。
 */
export function expertToolViolation(args: Record<string, unknown> = {}): string | null {
  const refs = [args.tool, args.requestedTool, args.callTool, args.delegateTool]
    .map((x) => String(x ?? '').trim()).filter(Boolean);
  for (const ref of refs) {
    if (ref.startsWith('admin.')) return `专家不能调用管理员工具：${ref}`;
    if (ref === 'user.publish') return '专家不能发布：发布只能由主助手经确认/预授权执行';
    const def = ASSISTANT_TOOLS.find((t) => t.name === ref);
    if (def && def.confirmRequired) return `专家不能直接执行写工具：${ref}（只能给建议）`;
    if (!def) return `专家引用的工具不在注册表内：${ref}`;
  }
  if (String(args.surface ?? '').trim() === 'admin') return '专家不能越 surface 到管理端';
  return null;
}

/** 确认卡参数摘要：只透出可展示的标量/短数组，截断长文本，不回显密钥类字段。 */
export function summarizeParams(args: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (/key|secret|token|password/i.test(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'string') out[k] = v.length > 80 ? `${v.slice(0, 80)}…` : v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 5).map((x) => (typeof x === 'string' ? x.slice(0, 40) : x));
  }
  return out;
}

/** 记忆管理权（删除）：仅本人同 surface，过期记忆本人仍可删；他人一律不可见/不可删 */
export function canManageMemory(
  memory: Pick<AssistantMemoryRecord, 'surface' | 'ownerId'>,
  principal: { surface: string; id: string },
): boolean {
  return memory.surface === principal.surface && memory.ownerId === principal.id;
}
