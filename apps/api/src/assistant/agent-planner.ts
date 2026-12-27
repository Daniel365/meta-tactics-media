import { Injectable, Optional } from '@nestjs/common';
import { AiService } from '../common/ai.service';
import { SkillService } from '../skills/skill.service';
import { runtimeConfigBool, runtimeConfigNumber, runtimeConfigValue } from '../config-center/runtime-config';
import { pricePlan, toolFor, toolRegistry, validateToolCall, type PlanStepInput } from './assistant-policy';
import { fallbackPlan, parseModelPlan, rulePlan } from './agent-policy';

/**
 * Planner（agentic 大脑移植进 assistant 身体）：
 * 确定性规则先行 → 模型 JSON 规划（温度 0.2–0.4 后台可调）→ 规则兜底。
 * 输出 steps 一律经后端 validateToolCall/pricePlan 校验重算，模型价格不作依据；
 * plan_source 打标不冒充（rule_* / model / rule_fallback）。
 * 记忆真消费：身份/目标/偏好层注入规划上下文；技能经 injectPreview 注入。
 */
export interface PlannerContext {
  workspace_id?: string;
  thread_id?: string;
  title?: string;
  stage?: string;
  memories?: Array<{ layer?: string; key: string; value: unknown }>;
  goals?: Array<{ title: string; target_count?: number; current_count?: number }>;
  balance_credits?: number;
  member?: boolean;
  skill_ids?: string[];
}

export interface PlannerResult {
  plan_source: string;
  intent: string;
  goal: string;
  steps: PlanStepInput[];
  answer: string;
  quote: { total_credits: number; steps: unknown[] } | null;
  validation_errors: string[];
}

@Injectable()
export class AgentPlanner {
  constructor(
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly skills?: SkillService,
  ) {}

  private temperature(): number {
    const n = Number(runtimeConfigValue('agent.planner_temperature'));
    const v = Number.isFinite(n) ? n : 0.3;
    return Math.max(0.2, Math.min(0.4, v));
  }

  /** 校验+重算报价；非法工具剔除并记录，不整单冒充成功 */
  private validate(
    steps: PlanStepInput[], member: boolean,
  ): { steps: PlanStepInput[]; quote: PlannerResult['quote']; errors: string[] } {
    const errors: string[] = [];
    const ok: PlanStepInput[] = [];
    for (const s of steps.slice(0, 12)) {
      const v = validateToolCall('user', s.tool, (s.args ?? {}) as Record<string, unknown>);
      if (v.ok === false) { errors.push(v.error); continue; }
      // 发布步默认不进自动计划：模型擅自加 publish 时保留但靠确认卡/预授权把关，
      // 这里不剔除以免掩盖意图；advanceRun 对 publish 永不停卡放行。
      ok.push({ tool: s.tool, args: s.args ?? {} });
    }
    if (!ok.length) return { steps: [], quote: null, errors };
    const priced = pricePlan('user', ok, member);
    if (!priced.ok) return { steps: [], quote: null, errors: [...errors, priced.error] };
    return {
      steps: ok,
      quote: { total_credits: priced.totalCredits, steps: priced.steps },
      errors,
    };
  }

  async plan(message: string, ctx: PlannerContext = {}): Promise<PlannerResult> {
    const member = ctx.member === true;
    // 1) 确定性规则先行（结构稳定的委托不交给概率模型）
    const ruled = rulePlan(message, { thread_id: ctx.thread_id, title: ctx.title });
    if (ruled) {
      if (!ruled.steps.length) {
        return {
          plan_source: ruled.plan_source, intent: ruled.intent, goal: ruled.goal,
          steps: [], answer: ruled.answer ?? '', quote: null, validation_errors: [],
        };
      }
      const v = this.validate(ruled.steps, member);
      if (v.steps.length) {
        return {
          plan_source: ruled.plan_source, intent: ruled.intent, goal: ruled.goal,
          steps: v.steps, answer: '', quote: v.quote, validation_errors: v.errors,
        };
      }
    }
    // 2) 模型规划（JSON-only，记忆+技能注入，温度规划档）
    if (this.ai && runtimeConfigBool('agent.planner_enabled', true)) {
      try {
        const memoryText = (ctx.memories ?? []).slice(0, 20)
          .map((m) => `- [${m.layer ?? 'fact'}] ${m.key}: ${JSON.stringify(m.value).slice(0, 200)}`)
          .join('\n');
        const goalText = (ctx.goals ?? []).slice(0, 5)
          .map((g) => `- ${g.title}（${g.current_count ?? 0}/${g.target_count ?? 0}）`).join('\n');
        let skillText = '';
        try {
          skillText = this.skills?.injectPreview('agentic' as any, ctx.skill_ids ?? [], ctx.workspace_id ?? '') ?? '';
        } catch { skillText = ''; }
        const tools = toolRegistry('user')
          .map((t) => `${t.name}(${t.tool_kind}/${t.risk})`).join(', ');
        const system = [
          '你是元弈梦媒个人 Agent 的 Planner。只输出严格 JSON，不要 Markdown。',
          '格式：{"goal":"...","steps":[{"tool":"user.topics","args":{}}],"answer":""}',
          `可用工具（只能用这些）：${tools}`,
          '自动化目标：委托默认从选题推进到待发布（user.topics→user.draft→user.production→user.cover→user.publish_preview），不要默认加 user.publish（发布等人工确认）。',
          '不要编造 id/账号/价格；缺关键信息时 steps 留空并在 answer 里问一个问题。',
          memoryText ? `用户记忆（真消费，规划要贴合）：\n${memoryText}` : '',
          goalText ? `用户目标：\n${goalText}` : '',
          skillText,
        ].filter(Boolean).join('\n');
        const prompt = [
          ctx.title ? `当前内容线：《${ctx.title}》${ctx.stage ? `（${ctx.stage}段）` : ''}` : '',
          ctx.balance_credits !== undefined ? `余额 ${ctx.balance_credits} 积分（规划别超预算）` : '',
          `用户委托：${message}`,
        ].filter(Boolean).join('\n');
        const timeout = Math.max(1000, runtimeConfigNumber('agent.model_timeout_ms', 20000));
        const text = await Promise.race([
          this.ai.chat(prompt, system, 'agentic' as any, ctx.skill_ids ?? [],
            ctx.workspace_id ?? '', '', { temperature: this.temperature() }),
          new Promise<string>((_r, reject) =>
            setTimeout(() => reject(new Error('planner_timeout')), timeout)),
        ]);
        const parsed = parseModelPlan(text);
        if (parsed && parsed.steps.length) {
          const v = this.validate(parsed.steps, member);
          if (v.steps.length) {
            return {
              plan_source: 'model', intent: 'model_plan',
              goal: parsed.goal || message.slice(0, 120),
              steps: v.steps, answer: parsed.answer, quote: v.quote,
              validation_errors: v.errors,
            };
          }
        }
        if (parsed && parsed.answer && !parsed.steps.length) {
          return {
            plan_source: 'model', intent: 'answer', goal: parsed.goal || message.slice(0, 120),
            steps: [], answer: parsed.answer, quote: null, validation_errors: [],
          };
        }
      } catch { /* 模型不可用落规则兜底，不冒充 */ }
    }
    // 3) 规则兜底：只有像委托的话才兜底成流水线；闲聊/问答直答，绝不冒充委托花钱
    const delegationLike = /(做|写|生成|推进|跑|出|剪|改|找|采集|发布|复盘|委托|帮我|给我|来一|弄)/.test(message);
    if (!delegationLike) {
      return {
        plan_source: 'rule_answer', intent: 'answer', goal: message.slice(0, 120),
        steps: [], quote: null, validation_errors: [],
        answer: '在的。直接交代就行：找选题、成稿、成片，或者「做一条小红书+公众号，做到待发布」整条交给我。',
      };
    }
    const fb = fallbackPlan(message);
    const v = this.validate(fb.steps, member);
    return {
      plan_source: 'rule_fallback', intent: fb.intent, goal: fb.goal,
      steps: v.steps, answer: '', quote: v.quote, validation_errors: v.errors,
    };
  }
}
