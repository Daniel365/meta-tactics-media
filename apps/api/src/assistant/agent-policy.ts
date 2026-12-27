/**
 * 个人 Agent 纯策略层（无 Nest 依赖，可单测）。
 * 自主等级 / 授权匹配 / 定时委托到期 / 目标进度 / 批量聚合 / Planner 规则与模型输出解析。
 * 后端定流程、定价格、定权限：前端与模型给的预算/价格/结果一律不作依据。
 */
import type { PlanStepInput } from './assistant-policy';

export type AutonomyLevel = 'companion' | 'semi_auto' | 'full_auto';
export type AgentSource = 'manual' | 'schedule' | 'event' | 'goal' | 'batch' | 'api';
export type MemoryLayer = 'identity' | 'goal' | 'preference' | 'fact' | 'session';
export type ScheduleTemplate = 'daily_briefing' | 'weekly_review' | 'scheduled_draft' | 'topic_watch';

export function normalizeAutonomyLevel(raw: unknown, mode?: unknown): AutonomyLevel {
  const v = String(raw ?? '').trim();
  if (v === 'semi_auto' || v === 'semi' || v === 'half_auto') return 'semi_auto';
  if (v === 'full_auto' || v === 'full' || v === 'auto') return 'full_auto';
  if (v === 'companion' || v === 'guided') return 'companion';
  // 旧 mode=one_shot 等价半自动（预算内连跑、关键点停），不再等于自授全自动
  if (String(mode ?? '') === 'one_shot') return 'semi_auto';
  return 'companion';
}

/** 自主等级 → 旧状态机 mode（companion 逐阶段确认；semi/full 预算内连跑） */
export function modeForAutonomy(level: AutonomyLevel): 'companion' | 'one_shot' {
  return level === 'companion' ? 'companion' : 'one_shot';
}

export interface AuthorizationRule {
  id?: string;
  action_type: string; // spend | run_pipeline | publish | schedule | proactive
  object_scope?: string; // '' / '*' = 全部；否则平台或对象 id
  budget_cap_credits?: number | null; // 单 run 上限
  daily_cap_credits?: number | null; // 单日上限
  autonomy_level?: string;
  enabled?: boolean | number;
  expires_at?: string | null;
  revoked_at?: string | null;
}

/**
 * 服务端授权判定：one_shot/半自动/全自动自动连跑必须命中一条未过期、未撤销、
 * 预算与单日封顶都够的授权；请求参数自带 budget 不构成授权。
 * 发布永不靠 spend 授权放行（publish 需逐条确认或本 run 预授权，另行判定）。
 */
export function authorizationDecision(input: {
  rules: AuthorizationRule[];
  action_type: string;
  object_scope?: string;
  total_credits: number;
  spent_today_credits: number;
  autonomy_level: AutonomyLevel;
  now?: Date;
}): { allowed: boolean; reason: string; rule_id: string | null; budget_cap_credits: number | null } {
  const nowMs = (input.now ?? new Date()).getTime();
  if (input.action_type === 'publish') {
    return { allowed: false, reason: 'publish_never_default_auto', rule_id: null, budget_cap_credits: null };
  }
  const levelRank = { companion: 0, semi_auto: 1, full_auto: 2 } as const;
  let sawRule = false;
  for (const r of input.rules ?? []) {
    if (r.action_type !== input.action_type) continue;
    if (r.enabled === false || r.enabled === 0) continue;
    if (r.revoked_at) continue;
    if (r.expires_at && new Date(r.expires_at).getTime() <= nowMs) continue;
    const scope = String(r.object_scope ?? '').trim();
    if (scope && scope !== '*' && scope !== String(input.object_scope ?? '')) continue;
    const ruleLevel = normalizeAutonomyLevel(r.autonomy_level ?? 'semi_auto');
    if (levelRank[ruleLevel] < levelRank[input.autonomy_level]) continue;
    sawRule = true;
    const cap = r.budget_cap_credits === null || r.budget_cap_credits === undefined
      ? null : Math.max(0, Math.floor(Number(r.budget_cap_credits) || 0));
    if (cap !== null && input.total_credits > cap) continue;
    const daily = r.daily_cap_credits === null || r.daily_cap_credits === undefined
      ? null : Math.max(0, Math.floor(Number(r.daily_cap_credits) || 0));
    if (daily !== null && input.spent_today_credits + input.total_credits > daily) continue;
    return {
      allowed: true, reason: 'server_authorization_matched',
      rule_id: r.id ? String(r.id) : null,
      budget_cap_credits: cap ?? input.total_credits,
    };
  }
  return {
    allowed: false,
    reason: sawRule ? 'authorization_cap_exceeded' : 'no_server_authorization',
    rule_id: null, budget_cap_credits: null,
  };
}

/** 半自动关键点：单步花费超阈值停卡；全自动只受预算/单日封顶与发布闸门约束 */
export function stepNeedsConfirmation(input: {
  autonomy_level: AutonomyLevel;
  tool: string;
  risk: string;
  credits: number;
  semi_auto_threshold_credits: number;
}): { stop: boolean; reason: string } {
  if (input.tool === 'user.publish') return { stop: true, reason: 'publish_always_confirm_or_preauth' };
  if (input.risk === 'high') return { stop: true, reason: 'high_risk_never_preauthorized' };
  if (input.autonomy_level === 'companion') return { stop: true, reason: 'companion_step_confirmation' };
  if (input.autonomy_level === 'semi_auto'
    && input.credits > Math.max(0, input.semi_auto_threshold_credits)) {
    return { stop: true, reason: 'semi_auto_step_threshold_exceeded' };
  }
  return { stop: false, reason: 'within_autonomy' };
}

/* ---------------- Planner：确定性规则先行 ---------------- */

export interface PlannerRuleResult {
  plan_source: 'rule_pipeline' | 'rule_one_shot_video' | 'rule_topics' | 'rule_draft' | 'rule_review' | 'rule_repurpose' | 'rule_answer';
  intent: string;
  goal: string;
  steps: PlanStepInput[];
  answer?: string;
}

const cleanGoal = (raw: string) => {
  const quoted = raw.match(/[『「“"]([^』」”"]{2,60})[』」”"]/);
  if (quoted) return quoted[1].trim();
  return raw
  .replace(/^(帮我|请|麻烦|给我|我想|我要|能不能|可以)\s*/g, '')
  .replace(/^(半自动|全自动|陪跑)\s*(把|将)?\s*/g, '')
  .replace(/\s*从选题.*$/g, '')
  .replace(/\s*(跑到待发布|做到待发布|到待发布|全流程|一条龙).*$/g, '')
  .replace(/[，,、]?\s*(半自动|全自动|陪跑|一步到位|自动跑|自动推进|跑到待发布|到待发布|不要发布|先不要发布|别发布)\s*/g, ' ')
  .replace(/\s+/g, ' ').trim();
};

/**
 * 确定性规则规划（移植 agentic 一句话成片/复合意图思路，输出 assistant 工具）：
 * 命中结构稳定的委托直接出计划；不命中返回 null 交模型规划，再不命中规则兜底。
 * 自动化目标：选题→成稿→成片→封面→一稿多吃→发布预览（待发布），发布步默认不进计划。
 */
export function rulePlan(message: string, ctx: { thread_id?: string; title?: string } = {}): PlannerRuleResult | null {
  const raw = String(message ?? '').trim();
  if (!raw) return null;
  const q = raw;
  const wantPublish = /(发布到|发到|推送到|正式发布|直接发布)/.test(q) && !/(不要发布|别发布|先不发|待发布|预览)/.test(q);
  const pipeline = /(全流程|整条|一条龙|从选题|选题.*(成稿|成片|待发布)|自动.*(跑|推进|做)|跑到待发布|做到待发布|委托)/.test(q);
  const video = /(成片|出片|做.{0,6}视频|生成.{0,4}视频|剪.{0,4}条|来.{0,4}条片|短视频)/.test(q);
  const draft = /(成稿|写稿|写文案|写一篇|写个稿|口播稿)/.test(q);
  const topics = /(选题|热点|找话题|搜话题|采集|低粉爆款|热搜)/.test(q);
  const cover = /(封面)/.test(q);
  const repurpose = /(一稿多吃|小红书版|公众号版|多平台版|图卡|长文版)/.test(q);
  const review = /(复盘|数据怎么样|播放.*(怎么样|如何)|下周.*(计划|选题))/.test(q);
  const question = /(怎么|如何|为什么|是什么|能不能|介绍一下|你能做什么|有哪些功能)/.test(q) && !pipeline && !video;

  const titleGuess = cleanGoal(q
    .replace(/(帮我|请)?\s*(做成|做|生成|剪成|剪|弄成|来)?\s*(一)?\s*(条|个)?\s*(短视频|视频|片子|成片|片)\s*[。.!！]?$/g, '')
    .replace(/(从选题开始|全流程|一条龙|自动跑到待发布|跑到待发布|做到待发布|半自动|全自动|一步到位)/g, ''))
    .slice(0, 120);
  const goal = titleGuess || String(ctx.title ?? '').trim() || q.slice(0, 120);

  if (question && !topics && !draft && !review) {
    return {
      plan_source: 'rule_answer', intent: 'answer', goal, steps: [],
      answer: '我是你的内容搭档：可以委托我从选题自动推进到待发布（成稿/成片/封面/一稿多吃），预算封顶、关键点停卡，发布前一定等你确认。直接说一句委托就行，例如「半自动把『AI 工具避坑』从选题跑到待发布」。',
    };
  }
  if (review && !pipeline && !video && !draft) {
    return {
      plan_source: 'rule_review', intent: 'review', goal,
      steps: [{ tool: 'user.review', args: { days: 7 } }, { tool: 'expert.review_analyst', args: { days: 7, goal } }],
    };
  }
  if (pipeline || (topics && (draft || video)) || (video && draft)) {
    const steps: PlanStepInput[] = [
      { tool: 'user.topics', args: { keyword: goal } },
      { tool: 'user.draft', args: { title: goal } },
      { tool: 'user.production', args: {} },
      { tool: 'user.cover', args: { title: goal } },
    ];
    if (repurpose || /公众号|小红书/.test(q)) {
      steps.push({ tool: 'user.repurpose', args: { format: /小红书/.test(q) ? 'xiaohongshu' : 'wechat' } });
    }
    steps.push({ tool: 'user.publish_preview', args: {} });
    if (wantPublish) steps.push({ tool: 'user.publish', args: {} });
    return { plan_source: 'rule_pipeline', intent: 'pipeline_to_ready', goal, steps };
  }
  if (video) {
    // 一句话成片：内容主张直接成稿→成片→封面→待发布，不先找选题
    const steps: PlanStepInput[] = [
      { tool: 'user.draft', args: { title: goal, goals: ['更适合口播', '开头 3 秒抓人', '60 秒内讲完'] } },
      { tool: 'user.production', args: {} },
      { tool: 'user.cover', args: { title: goal } },
      { tool: 'user.publish_preview', args: {} },
    ];
    if (wantPublish) steps.push({ tool: 'user.publish', args: {} });
    return { plan_source: 'rule_one_shot_video', intent: 'composite_video', goal, steps };
  }
  if (repurpose && !draft) {
    return {
      plan_source: 'rule_repurpose', intent: 'repurpose', goal,
      steps: [{ tool: 'user.repurpose', args: { format: /小红书/.test(q) ? 'xiaohongshu' : 'wechat' } }],
    };
  }
  if (draft || cover) {
    const steps: PlanStepInput[] = [];
    if (draft) steps.push({ tool: 'user.draft', args: { title: goal } });
    if (cover) steps.push({ tool: 'user.cover', args: { title: goal } });
    if (draft && cover) steps.push({ tool: 'user.publish_preview', args: {} });
    return { plan_source: 'rule_draft', intent: 'draft', goal, steps };
  }
  if (topics) {
    return {
      plan_source: 'rule_topics', intent: 'topics', goal,
      steps: [
        { tool: 'user.topics', args: { keyword: goal } },
        { tool: 'expert.topic_planner', args: { keyword: goal, goal } },
      ],
    };
  }
  return null;
}

/** 规则兜底：模型不可用/输出非法时，仍给一条可执行的待发布流水线（不冒充模型规划） */
export function fallbackPlan(message: string): PlannerRuleResult {
  const goal = cleanGoal(String(message ?? '')).slice(0, 120) || '未命名委托';
  return {
    plan_source: 'rule_pipeline', intent: 'pipeline_to_ready', goal,
    steps: [
      { tool: 'user.topics', args: { keyword: goal } },
      { tool: 'user.draft', args: { title: goal } },
      { tool: 'user.production', args: {} },
      { tool: 'user.cover', args: { title: goal } },
      { tool: 'user.publish_preview', args: {} },
    ],
  };
}

/** 解析模型 JSON 规划：只收 {steps:[{tool,args}],goal?,answer?}，工具白名单由调用方校验 */
export function parseModelPlan(text: string): { goal: string; steps: PlanStepInput[]; answer: string } | null {
  let s = String(text ?? '').trim();
  if (!s) return null;
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let obj: any = null;
  try { obj = JSON.parse(s); } catch {
    const first = s.search(/[{[]/);
    const last = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    if (first < 0 || last <= first) return null;
    try { obj = JSON.parse(s.slice(first, last + 1)); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object') return null;
  const rawSteps = Array.isArray(obj.steps) ? obj.steps
    : Array.isArray(obj.tool_calls) ? obj.tool_calls.map((c: any) => ({
      tool: c?.function?.name ?? c?.name ?? c?.tool,
      args: typeof c?.function?.arguments === 'string'
        ? safeParse(c.function.arguments) : (c?.args ?? c?.arguments ?? {}),
    })) : [];
  const steps: PlanStepInput[] = rawSteps.slice(0, 12)
    .map((x: any) => ({
      tool: String(x?.tool ?? x?.name ?? '').trim(),
      args: (x?.args && typeof x.args === 'object' && !Array.isArray(x.args)) ? x.args : {},
    }))
    .filter((x: PlanStepInput) => x.tool);
  return {
    goal: String(obj.goal ?? '').trim().slice(0, 200),
    steps,
    answer: String(obj.answer ?? '').trim().slice(0, 4000),
  };
}
function safeParse(v: string): Record<string, unknown> {
  try { const o = JSON.parse(v || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

/* ---------------- 定时委托 / 免打扰 ---------------- */

export function inQuietHours(now: Date, quietStart: string, quietEnd: string): boolean {
  const parse = (v: string) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const s = parse(quietStart); const e = parse(quietEnd);
  if (s === null || e === null || s === e) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

/** 定时委托到期判定：daily 每天、weekly 每周指定星期；免打扰时段顺延不丢 */
export function scheduleDue(input: {
  enabled: boolean;
  cadence: string; // daily | weekly
  time: string; // HH:MM
  weekday?: number | null; // 0-6，weekly 用
  last_run_date: string;
  quiet_start?: string;
  quiet_end?: string;
  now: Date;
}): { due: boolean; reason: string; today: string } {
  const p = (n: number) => String(n).padStart(2, '0');
  const today = `${input.now.getFullYear()}-${p(input.now.getMonth() + 1)}-${p(input.now.getDate())}`;
  if (!input.enabled) return { due: false, reason: 'disabled', today };
  if (input.last_run_date === today) return { due: false, reason: 'already_ran_today', today };
  if (input.cadence === 'weekly' && input.weekday !== null && input.weekday !== undefined
    && input.now.getDay() !== Number(input.weekday)) {
    return { due: false, reason: 'not_weekday', today };
  }
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(input.time ?? '').trim());
  if (!m) return { due: false, reason: 'invalid_time', today };
  const hhmm = `${p(input.now.getHours())}:${p(input.now.getMinutes())}`;
  if (hhmm < m[0]) return { due: false, reason: 'not_due', today };
  if (inQuietHours(input.now, input.quiet_start ?? '', input.quiet_end ?? '')) {
    return { due: false, reason: 'quiet_hours', today };
  }
  return { due: true, reason: 'due', today };
}

/** 定时模板 → 委托计划（只读简报/复盘不花钱；备稿走流水线到待发布） */
export function scheduleTemplatePlan(template: string, keyword = ''): { goal: string; steps: PlanStepInput[] } {
  const kw = String(keyword ?? '').trim();
  switch (template) {
    case 'weekly_review':
      return {
        goal: '每周复盘与下周计划建议',
        steps: [{ tool: 'user.review', args: { days: 7 } }, { tool: 'expert.review_analyst', args: { days: 7 } }],
      };
    case 'scheduled_draft': {
      const goal = kw || '定时备稿';
      return {
        goal,
        steps: [
          { tool: 'user.topics', args: { keyword: goal } },
          { tool: 'user.draft', args: { title: goal } },
          { tool: 'user.production', args: {} },
          { tool: 'user.cover', args: { title: goal } },
          { tool: 'user.publish_preview', args: {} },
        ],
      };
    }
    case 'topic_watch':
      return {
        goal: kw || '热点盯守',
        steps: [{ tool: 'user.topics', args: { keyword: kw, mode: 'hot' } },
          { tool: 'expert.topic_planner', args: { keyword: kw } }],
      };
    case 'daily_briefing':
    default:
      return {
        goal: kw ? `每日选题简报：${kw}` : '每日选题简报',
        steps: [{ tool: 'user.topics', args: { keyword: kw, mode: kw ? 'rules' : 'hot' } },
          { tool: 'expert.topic_planner', args: { keyword: kw } }],
      };
  }
}

/* ---------------- 目标 / 批量 / 记忆 ---------------- */

export function goalProgress(input: {
  target_count: number; current_count: number; period_end?: string | null; now?: Date;
}): { percent: number; remaining: number; days_left: number | null; behind: boolean } {
  const target = Math.max(0, Math.floor(Number(input.target_count) || 0));
  const current = Math.max(0, Math.floor(Number(input.current_count) || 0));
  const remaining = Math.max(0, target - current);
  const percent = target > 0 ? Math.min(100, Math.round((current / target) * 100)) : 0;
  let daysLeft: number | null = null;
  if (input.period_end) {
    const end = new Date(input.period_end).getTime();
    if (Number.isFinite(end)) daysLeft = Math.ceil((end - (input.now ?? new Date()).getTime()) / 864e5);
  }
  return { percent, remaining, days_left: daysLeft, behind: remaining > 0 && daysLeft !== null && daysLeft <= 2 };
}

/** 批量状态由子 run 终态聚合，禁止建完 run 就报 completed */
export function aggregateBatchStatus(itemStatuses: string[]): string {
  if (!itemStatuses.length) return 'awaiting_approval';
  const terminalOk = ['completed'];
  const terminalBad = ['failed', 'cancelled'];
  const waiting = ['awaiting_approval', 'awaiting_clarify', 'awaiting_step_confirmation', 'awaiting_client'];
  if (itemStatuses.every((s) => terminalOk.includes(s))) return 'completed';
  if (itemStatuses.every((s) => terminalBad.includes(s))) return 'failed';
  if (itemStatuses.every((s) => [...terminalOk, ...terminalBad].includes(s))) return 'partial';
  if (itemStatuses.some((s) => waiting.includes(s))) return 'awaiting_confirmation';
  return 'running';
}

export function normalizeMemoryLayer(raw: unknown, scope?: unknown): MemoryLayer {
  const v = String(raw ?? '').trim();
  if (['identity', 'goal', 'preference', 'fact', 'session'].includes(v)) return v as MemoryLayer;
  return String(scope ?? '') === 'preference' ? 'preference' : 'fact';
}

/** client 工具回填验真分级：导航类可自报，写操作必须回查业务真相 */
export function clientVerificationKind(tool: string): 'self_report' | 'verify_write' {
  return ['client.navigate', 'client.set_filter', 'client.toggle_theme', 'client.copy_url', 'client.refresh']
    .includes(tool) ? 'self_report' : 'verify_write';
}
