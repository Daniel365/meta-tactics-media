import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException,
  OnModuleInit, Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { RealtimeService } from '../realtime/realtime.service';
import { AssistantService, type AssistantPrincipal } from './assistant.service';
import { AgentPlanner } from './agent-planner';
import {
  aggregateBatchStatus, goalProgress, nextRunAt, normalizeAutonomyLevel,
  normalizeMemoryLayer, parseScheduleSpeech, scheduleDue, scheduleTemplatePlan,
  verifyRunOutcome,
} from './agent-policy';
import { toolRegistry } from './assistant-policy';
import { runtimeConfigString } from '../config-center/runtime-config';
import { AnalysisService } from '../analysis/analysis.service';

const now = () => new Date().toISOString();
const uid = () => randomUUID().replace(/-/g, '');
const safeJson = (v: unknown): any => {
  try { return typeof v === 'string' ? JSON.parse(v || '{}') : (v ?? {}); } catch { return {}; }
};

/**
 * 个人 Agent 服务层（P0 合并大脑身体 + P1 主动性 + P2 闭环后端）：
 * 单一主对话落库、今日聚合、多委托任务、收件箱统一待办、分层记忆、
 * 周期目标、定时委托模板、授权策略与全局暂停、复盘回写与主动建议。
 * 真相源仍是 assistant run/step/confirmation/event；本层不另起状态机。
 * 主动行为只进收件箱不直接花钱；定时委托预批准预算封顶、发布永不默认全自动。
 */
@Injectable()
export class PersonalAgentService implements OnModuleInit {
  constructor(
    private readonly db: StorageService,
    private readonly assistant: AssistantService,
    private readonly planner: AgentPlanner,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly analysis?: AnalysisService,
  ) {}

  onModuleInit() {
    this.assistant.ensureTables();
    this.realtime?.registerTask({
      id: 'agent-schedules', title: '个人 Agent 定时委托',
      intervalMs: 60_000, enabled: true,
      run: () => this.runDueSchedules(),
    });
  }

  private principal(req: any): AssistantPrincipal {
    return this.assistant.principalFromReq('user', req);
  }
  principalFromReq(req: any) { return this.principal(req); }

  /* ---------------- 主对话 / 消息入口 ---------------- */

  private mainConversation(ownerId: string, workspaceId = ''): string {
    const row: any = this.db.get(
      `SELECT id FROM assistant_conversations WHERE surface='user' AND owner_id=?
       ORDER BY created_at ASC LIMIT 1`, ownerId);
    if (row) return String(row.id);
    const id = uid();
    this.db.run(
      `INSERT INTO assistant_conversations (id,surface,owner_id,workspace_id,title,created_at,updated_at)
       VALUES (?,'user',?,?,'我的 Agent',?,?)`, id, ownerId, workspaceId, now(), now());
    return id;
  }

  private appendMessage(
    ownerId: string, role: string, content: string,
    opts: { workspace_id?: string; run_id?: string; payload?: any } = {},
  ): string {
    const id = uid();
    this.db.run(
      `INSERT INTO assistant_messages
         (id,conversation_id,surface,owner_id,workspace_id,role,content,run_id,payload_json,created_at)
       VALUES (?,?,'user',?,?,?,?,?,?,?)`,
      id, this.mainConversation(ownerId, opts.workspace_id ?? ''), ownerId,
      opts.workspace_id ?? '', role, String(content ?? '').slice(0, 8000),
      opts.run_id ?? '', JSON.stringify(opts.payload ?? {}), now());
    return id;
  }

  /**
   * POST /api/agent/messages：自然语言委托入口，后端分流（Planner 规则→模型→兜底）。
   * 直答不建 run；委托建 run 并绑 thread/source/autonomy/budget，报价后端重算。
   */
  async postMessage(req: any, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const message = String(body?.message ?? body?.content ?? body?.goal ?? '').trim();
    if (!message) throw new BadRequestException('message 必填');
    const workspaceId = String(body?.workspace_id ?? body?.workspaceId ?? '').trim();
    const threadId = String(body?.thread_id ?? body?.threadId ?? body?.content_id ?? '').trim();
    // 对话式默认：说一句话就半自动跑到待发布（确认一次报价，发布前再问）；
    // 用户保存过自主等级偏好则用保存的；显式传 companion 才逐阶段确认。
    const savedRow: any = this.db.get(
      'SELECT autonomy_level FROM assistant_agent_state WHERE owner_id=?', principal.id);
    const autonomy = body?.autonomy_level ?? body?.autonomyLevel ?? body?.mode
      ? normalizeAutonomyLevel(body?.autonomy_level ?? body?.autonomyLevel, body?.mode)
      : savedRow?.autonomy_level
        ? normalizeAutonomyLevel(savedRow.autonomy_level)
        : 'semi_auto';
    this.appendMessage(principal.id, 'user', message, { workspace_id: workspaceId });

    // 对话式操作：记住/忘掉/查进度靠说话，不走管理页
    const remember = message.match(/^(?:记住|记一下|以后记住|帮我记住)[:：\s]*(.+)$/s);
    if (remember && remember[1].trim().length >= 2) {
      const value = remember[1].trim().slice(0, 500);
      this.assistant.createMemory(principal, {
        scope: 'preference', layer: 'preference', source: 'explicit',
        key: value.slice(0, 40), value, workspaceId,
      });
      const answer = `记住了：${value}。以后做内容我会按这个来，想改随时跟我说。`;
      this.appendMessage(principal.id, 'assistant', answer, { workspace_id: workspaceId });
      return { kind: 'answer', answer, plan_source: 'chat_memory', intent: 'remember', run: null, quote: null };
    }
    const forget = message.match(/^(?:忘掉|别记了?|删掉记忆)[:：\s]*(.+)$/s);
    if (forget && forget[1].trim().length >= 2) {
      const kw = forget[1].trim();
      const hits = this.assistant.listMemory(principal, { workspaceId })
        .filter((m: any) => String(m.key).includes(kw) || JSON.stringify(m.value).includes(kw));
      for (const m of hits) this.assistant.deleteMemory(principal, m.id);
      const answer = hits.length ? `好，已经忘掉 ${hits.length} 条相关记忆。` : '没找到相关的记忆，不用删。';
      this.appendMessage(principal.id, 'assistant', answer, { workspace_id: workspaceId });
      return { kind: 'answer', answer, plan_source: 'chat_memory', intent: 'forget', run: null, quote: null };
    }
    if (/^(做到哪|进度|好了吗|怎么样了|现在什么情况)/.test(message)) {
      const tasks = this.listTasks(principal, { limit: 5 }).tasks;
      const active = tasks.filter((t: any) => !['completed', 'failed', 'cancelled'].includes(t.status));
      const answer = active.length
        ? `有 ${active.length} 件在做：${active.map((t: any) => `「${t.goal}」${t.status === 'awaiting_approval' ? '等你确认' : '进行中'}`).join('；')}。`
        : tasks.length ? `最近一件「${tasks[0].goal}」已经${tasks[0].status === 'completed' ? '做完了，在对话里点产物就能看' : '结束了'}，现在没在跑的活。`
        : '现在没在跑的活，交代一句我就开做。';
      this.appendMessage(principal.id, 'assistant', answer, { workspace_id: workspaceId });
      return { kind: 'answer', answer, plan_source: 'chat_status', intent: 'status', run: null, quote: null };
    }

    // 用户授权分析一句话触发：先出确认卡（范围+报价+预算护栏），确认才跑，
    // 产物回同一对话；授权未开明示去画像页亲手开，助手不替用户开授权。
    if (this.analysis && /(分析一下|帮我分析|该写什么|我的画像|行动简报|选题简报)/.test(message)
      && !/(分析这篇|分析这个链接|拆解)/.test(message)) {
      const deep = /深度|蒸馏/.test(message);
      const budget = typeof body?.budget_credits === 'number' ? body.budget_credits : 20;
      const result = this.analysis.assistantTrigger(principal.id, {
        mode: deep ? 'deep' : 'basic', workspace_id: workspaceId, budget_credits: budget,
      });
      this.appendMessage(principal.id, 'assistant', result.answer, {
        workspace_id: workspaceId,
        payload: { kind: result.kind, confirmation: result.confirmation },
      });
      return {
        kind: 'answer', answer: result.answer, plan_source: 'analysis_workflow',
        intent: 'analysis', run: null, quote: result.confirmation?.quote ?? null,
        confirmation: result.confirmation,
      };
    }

    // 定时活靠说话：建/停/开/列，不进即时委托
    const speech = parseScheduleSpeech(message);
    if (speech) {
      const answer = this.handleScheduleSpeech(req, principal, speech, workspaceId);
      this.appendMessage(principal.id, 'assistant', answer, {
        workspace_id: workspaceId, payload: { kind: 'schedule', action: speech.action },
      });
      return { kind: 'answer', answer, plan_source: 'chat_schedule', intent: `schedule_${speech.action}`, run: null, quote: null };
    }

    // Planner 真消费记忆（身份/目标/偏好层）+ 目标 + 技能
    const memories = this.assistant.listMemory(principal, { workspaceId })
      .map((m: any) => ({ layer: m.layer, key: m.key, value: m.value }));
    const goals = this.listGoals(principal).goals;
    const bal: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', principal.id);
    const plan = await this.planner.plan(message, {
      workspace_id: workspaceId, thread_id: threadId,
      title: String(body?.title ?? ''), stage: String(body?.stage ?? ''),
      memories, goals, balance_credits: Number(bal?.credits ?? 0),
      skill_ids: Array.isArray(body?.skill_ids) ? body.skill_ids.map(String) : [],
    });
    if (!plan.steps.length) {
      const answer = plan.answer || '我先记下了。给我一句明确委托，我就能从选题推进到待发布。';
      this.appendMessage(principal.id, 'assistant', answer, {
        workspace_id: workspaceId, payload: { plan_source: plan.plan_source },
      });
      return {
        kind: 'answer', answer, plan_source: plan.plan_source, intent: plan.intent,
        run: null, quote: null,
      };
    }
    const created: any = await this.assistant.createRun(principal, {
      goal: plan.goal, steps: plan.steps, workspace_id: workspaceId || undefined,
      thread_id: threadId || undefined, source: 'manual',
      autonomy_level: autonomy, plan_source: plan.plan_source,
      budget_credits: body?.budget_credits ?? body?.budgetCredits,
      publishPreauth: body?.publish_preauth ?? body?.publishPreauth,
    });
    const run = created.run;
    const reply = run.status === 'awaiting_approval'
      ? `好，我来做「${plan.goal}」。预计 ${created.quote.total_credits} 积分，确认后${autonomy === 'companion' ? '我每一步先问你' : '我自己跑到待发布'}，发布前再问你。`
      : run.status === 'awaiting_clarify'
        ? '还差几个关键信息，回答下面的问题我继续做。'
        : `好，我开始做「${plan.goal}」（预计 ${created.quote.total_credits} 积分），做到待发布停下等你确认发布。`;
    this.appendMessage(principal.id, 'assistant', reply, {
      workspace_id: workspaceId, run_id: run.id,
      payload: { plan_source: plan.plan_source, quote_credits: created.quote.total_credits },
    });
    return {
      kind: 'run', answer: reply, plan_source: plan.plan_source, intent: plan.intent,
      validation_errors: plan.validation_errors,
      ...created,
    };
  }

  conversation(req: any, query: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    this.reconcileRunFinalMessages(principal.id);
    const limit = Math.max(1, Math.min(200, Math.floor(Number(query?.limit) || 50)));
    const before = String(query?.before ?? '');
    const rows = before
      ? this.db.all<any>(
        `SELECT * FROM assistant_messages WHERE surface='user' AND owner_id=? AND created_at<?
         ORDER BY created_at DESC LIMIT ${limit}`, principal.id, before)
      : this.db.all<any>(
        `SELECT * FROM assistant_messages WHERE surface='user' AND owner_id=?
         ORDER BY created_at DESC LIMIT ${limit}`, principal.id);
    return {
      messages: rows.reverse().map((r) => {
        const payload = safeJson(r.payload_json);
        // 分析确认卡刷新后仍显已处理状态，不重复出批准按钮
        if (payload?.kind === 'analysis_confirmation' && payload?.confirmation?.id) {
          try {
            const conf: any = this.db.get(
              'SELECT status FROM analysis_confirmations WHERE id=? AND owner_id=?',
              payload.confirmation.id, principal.id);
            if (conf) payload.confirmation = { ...payload.confirmation, status: conf.status };
          } catch { /* 表未建时保持原 payload */ }
        }
        return {
          id: r.id, role: r.role, content: r.content, run_id: r.run_id || null,
          workspace_id: r.workspace_id, payload, created_at: r.created_at,
        };
      }),
      agent: this.agentState(principal.id),
    };
  }

  /** run 完成/失败回到同一段对话：终态 run 若无完成消息，补一条（幂等） */
  private reconcileRunFinalMessages(ownerId: string) {
    try {
      const runs = this.db.all<any>(
        `SELECT id,goal,status,workspace_id FROM assistant_runs
         WHERE surface='user' AND owner_id=? AND status IN ('completed','failed','cancelled')
         ORDER BY created_at DESC LIMIT 20`, ownerId);
      for (const r of runs) {
        const exists = this.db.get<any>(
          `SELECT id FROM assistant_messages WHERE owner_id=? AND run_id=?
           AND payload_json LIKE '%"kind":"run_final"%' LIMIT 1`, ownerId, r.id);
        if (exists) continue;
        const spent = this.assistant.spentCredits(r.id);
        const steps = this.db.all<any>(
          'SELECT tool,status,result_json FROM assistant_steps WHERE run_id=? ORDER BY seq ASC', r.id)
          .map((x) => ({ tool: x.tool, status: x.status, result: safeJson(x.result_json) }));
        const verification = verifyRunOutcome(steps);
        const levelText = verification.level === 'full' ? '验收通过'
          : verification.level === 'degraded' ? '做完了（有降级，卡片里标明）'
          : verification.level === 'partial' ? '做完了（部分/跳过，卡片里标明）' : '验收未通过';
        const text = r.status === 'completed'
          ? `「${r.goal}」${levelText}，花了 ${spent} 积分，产物在上面卡片里点开就能看，发布前等你确认。`
          : r.status === 'cancelled'
            ? `「${r.goal}」已停下。`
            : `「${r.goal}」没做成${verification.missing.length ? `，缺：${verification.missing.join('、')}` : ''}；说一句「重试」或换个说法我再试。`;
        this.appendMessage(ownerId, 'assistant', text, {
          workspace_id: r.workspace_id ?? '', run_id: r.id,
          payload: { kind: 'run_final', status: r.status, outcome_level: verification.level, verification, spent_credits: spent },
        });
        this.db.run(
          'UPDATE assistant_schedules SET last_result=?,updated_at=? WHERE last_run_id=?',
          `${r.status}:${verification.level}`, now(), r.id);
      }
    } catch { /* 对账失败不阻断对话读取 */ }
  }

  /* ---------------- 今日 / 任务 ---------------- */

  today(req: any) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    this.generateSuggestions(principal);
    const inbox = this.listInbox(principal, { status: 'pending', limit: 20 }).items;
    const tasks = this.listTasks(principal, { limit: 20 }).tasks;
    const running = tasks.filter((t: any) =>
      ['running', 'waiting_external', 'awaiting_client', 'awaiting_step_confirmation', 'awaiting_approval', 'awaiting_clarify']
        .includes(t.status));
    const goals = this.listGoals(principal).goals;
    const bal: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', principal.id);
    return {
      needs_attention: inbox,
      in_progress: running,
      suggestions: inbox.filter((i: any) => ['suggestion', 'goal_gap', 'event_suggestion'].includes(i.type)).slice(0, 3),
      goals,
      balance_credits: Number(bal?.credits ?? 0),
      spent_today_credits: this.assistant.spentTodayCredits(principal.id),
      agent: this.agentState(principal.id),
      tool_registry: toolRegistry('user'),
    };
  }

  listTasks(principal: AssistantPrincipal, opts: { limit?: number; status?: string } = {}) {
    this.assistant.ensureTables();
    const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));
    const runs = this.db.all<any>(
      `SELECT * FROM assistant_runs WHERE surface='user' AND owner_id=?
       ORDER BY created_at DESC LIMIT ${limit}`, principal.id);
    const tasks = runs
      .filter((r) => !opts.status || r.status === opts.status)
      .map((r) => {
        const { publish_preauth_json: _j, ...rest } = r;
        const pending = this.db.get<any>(
          `SELECT COUNT(*) AS n FROM assistant_confirmations
           WHERE run_id=? AND status='pending'`, r.id);
        return {
          ...rest,
          spent_credits: this.assistant.spentCredits(r.id),
          pending_confirmations: Number(pending?.n ?? 0),
        };
      });
    return { tasks };
  }

  async getTask(req: any, id: string, detail: string = 'detail') {
    const principal = this.principal(req);
    return this.assistant.getRun(principal, id, detail === 'summary' ? 'summary' : 'detail');
  }
  async cancelTask(req: any, id: string) {
    return this.assistant.cancelRun(this.principal(req), id);
  }
  async pauseTask(req: any, id: string) {
    return this.assistant.pauseRun(this.principal(req), id);
  }
  async retryTask(req: any, id: string) {
    return this.assistant.retryRun(this.principal(req), id);
  }
  async clientResult(req: any, id: string, body: any = {}) {
    const principal = this.principal(req);
    const stepId = String(body?.step_id ?? body?.stepId ?? '');
    if (!stepId) throw new BadRequestException('step_id 必填');
    return this.assistant.submitClientResult(principal, id, stepId, body);
  }

  /* ---------------- 收件箱 ---------------- */

  listInbox(principal: AssistantPrincipal, opts: { status?: string; limit?: number } = {}) {
    this.assistant.ensureTables();
    const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));
    const status = opts.status ?? 'pending';
    const rows = this.db.all<any>(
      `SELECT * FROM assistant_inbox_items WHERE owner_id=? AND (?='' OR status=?)
       ORDER BY created_at DESC LIMIT ${limit}`, principal.id, status, status);
    return {
      items: rows.map((r) => ({
        ...r, action: safeJson(r.action_json), action_json: undefined,
      })),
      pending_count: Number(this.db.get<any>(
        "SELECT COUNT(*) AS n FROM assistant_inbox_items WHERE owner_id=? AND status='pending'",
        principal.id)?.n ?? 0),
    };
  }

  async decideInbox(req: any, id: string, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const item: any = this.db.get(
      'SELECT * FROM assistant_inbox_items WHERE id=? AND owner_id=?', id, principal.id);
    if (!item) throw new NotFoundException('收件箱条目不存在');
    if (item.status !== 'pending') return { ok: false, already_handled: true, item };
    const decision = String(body?.decision ?? (body?.approved === true ? 'approve'
      : body?.approved === false ? 'reject' : 'dismiss'));
    let result: any = null;
    if (item.target_type === 'confirmation' && item.target_id) {
      if (body?.answers) {
        result = await this.assistant.answerClarification(principal, item.target_id, body);
      } else {
        result = await this.assistant.decideConfirmation(principal, item.target_id, {
          ...body, approved: decision === 'approve',
        });
      }
    } else if (item.type === 'memory_candidate' && item.target_id) {
      if (decision === 'approve') {
        this.db.run(
          "UPDATE assistant_memories SET status='active',updated_at=? WHERE id=? AND owner_id=?",
          now(), item.target_id, principal.id);
        result = { memory_id: item.target_id, status: 'active' };
      } else {
        this.db.run('DELETE FROM assistant_memories WHERE id=? AND owner_id=? AND status=\'candidate\'',
          item.target_id, principal.id);
        result = { memory_id: item.target_id, status: 'rejected_deleted' };
      }
    } else if (['suggestion', 'goal_gap', 'event_suggestion'].includes(item.type)
      && decision === 'approve') {
      // 建议一键委托：走消息入口重新规划报价，不直接花钱（预算卡/授权把关）
      const action = safeJson(item.action_json);
      result = await this.postMessage(req, {
        message: String(action.message ?? item.title),
        workspace_id: item.workspace_id || undefined,
        autonomy_level: action.autonomy_level ?? 'semi_auto',
        budget_credits: action.budget_credits ?? item.quote_credits ?? undefined,
      });
    } else if (item.type === 'task_failed' && decision === 'approve' && item.run_id) {
      result = await this.assistant.retryRun(principal, item.run_id);
    }
    this.db.run(
      `UPDATE assistant_inbox_items SET status='handled',decided_by=?,decided_at=?,updated_at=?
       WHERE id=? AND status='pending'`, principal.id, now(), now(), id);
    return { ok: true, decision, result };
  }

  /** 主动建议生成：目标缺口/草稿闲置只进收件箱带理由报价，不直接花钱 */
  generateSuggestions(principal: AssistantPrincipal) {
    if (this.assistant.agentPaused(principal.id)) return { generated: 0, paused: true };
    let generated = 0;
    for (const g of this.listGoals(principal).goals) {
      if (g.progress?.behind && g.progress.remaining > 0) {
        const id = this.assistant.addInboxItem({
          owner_id: principal.id, workspace_id: g.workspace_id ?? '',
          type: 'goal_gap', title: `目标缺口：${g.title} 还差 ${g.progress.remaining} 条`,
          reason: `周期还剩 ${g.progress.days_left ?? '?'} 天，建议现在委托备稿到待发布`,
          target_type: 'goal', target_id: g.id,
          action: { message: `半自动把「${g.title}」相关选题从选题跑到待发布`, autonomy_level: 'semi_auto' },
          dedupe_key: `goal_gap:${g.id}:${new Date().toISOString().slice(0, 10)}`,
        });
        if (id) generated++;
      }
    }
    // 草稿闲置：有稿无成片且 3 天未更新的内容线
    try {
      if (this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='content_threads'")) {
        const ws = this.db.all<any>(
          'SELECT workspace_id FROM members WHERE user_id=?', principal.id).map((r) => r.workspace_id);
        for (const workspaceId of ws.slice(0, 5)) {
          const stale = this.db.all<any>(
            `SELECT id,title FROM content_threads WHERE workspace_id=?
             AND body<>'' AND (video='{}' OR video='')
             AND updated_at < datetime('now','-3 day')
             AND (deleted_at='' OR deleted_at IS NULL) LIMIT 3`, workspaceId);
          for (const t of stale) {
            const id = this.assistant.addInboxItem({
              owner_id: principal.id, workspace_id: workspaceId,
              type: 'event_suggestion', title: `草稿闲置：《${String(t.title ?? '').slice(0, 40)}》`,
              reason: '成稿已闲置 3 天以上且未成片，建议委托推进到待发布',
              target_type: 'thread', target_id: t.id,
              action: { message: `半自动把《${t.title}》推进到待发布`, autonomy_level: 'semi_auto' },
              dedupe_key: `stale_draft:${t.id}:${new Date().toISOString().slice(0, 10)}`,
            });
            if (id) generated++;
          }
        }
      }
    } catch { /* 建议生成失败不阻断今日页 */ }
    return { generated };
  }

  /* ---------------- 记忆 / 目标 ---------------- */

  listMemories(req: any, query: any = {}) {
    const principal = this.principal(req);
    return {
      memories: this.assistant.listMemory(principal, {
        workspaceId: query?.workspace_id ?? query?.workspaceId,
        scope: query?.scope, status: query?.status, layer: query?.layer,
      }),
    };
  }
  createMemory(req: any, body: any = {}) {
    const principal = this.principal(req);
    // 本接口是用户在记忆页显式创建：前端/验收传的来源标记（manual、frontend_verify 等）
    // 统一归一为 explicit，不因标记名不同被拒；推测类来源原样保留，仍只能进候选记忆
    // 经收件箱确认（不偷学），校验规则由后端 normalizeMemoryInput 定。
    const rawSource = String(body?.source ?? '').trim();
    const source = ['explicit', 'confirmation', 'inferred', 'review', 'schedule', 'proactive']
      .includes(rawSource) ? rawSource : 'explicit';
    return this.assistant.createMemory(principal, {
      ...body,
      source,
      workspaceId: body?.workspace_id ?? body?.workspaceId,
      layer: normalizeMemoryLayer(body?.layer, body?.scope),
    });
  }
  updateMemory(req: any, id: string, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const row: any = this.db.get(
      'SELECT * FROM assistant_memories WHERE id=? AND surface=? AND owner_id=?',
      id, principal.surface, principal.id);
    if (!row) throw new NotFoundException('记忆不存在');
    const value = body?.value !== undefined ? body.value
      : body?.content !== undefined ? body.content : safeJson(row.value_json);
    this.db.run(
      `UPDATE assistant_memories SET value_json=?,layer=?,status=?,confidence=?,updated_at=?
       WHERE id=?`,
      JSON.stringify(value), normalizeMemoryLayer(body?.layer ?? row.layer, row.scope),
      body?.status === 'candidate' ? 'candidate' : 'active',
      Math.max(0, Math.min(1, Number(body?.confidence ?? row.confidence ?? 1) || 0)),
      now(), id);
    return { ok: true, memories: this.assistant.listMemory(principal, { status: body?.status }) };
  }
  deleteMemory(req: any, id: string) {
    return this.assistant.deleteMemory(this.principal(req), id);
  }

  listGoals(principal: AssistantPrincipal) {
    this.assistant.ensureTables();
    const rows = this.db.all<any>(
      `SELECT * FROM assistant_goals WHERE owner_id=? AND status='active'
       ORDER BY created_at DESC`, principal.id);
    return {
      goals: rows.map((r) => ({
        ...r,
        progress: goalProgress({
          target_count: r.target_count, current_count: r.current_count, period_end: r.period_end,
        }),
      })),
    };
  }
  createGoal(req: any, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const title = String(body?.title ?? '').trim();
    if (!title) throw new BadRequestException('title 必填');
    const target = Math.max(0, Math.floor(Number(body?.target_count ?? body?.targetCount) || 0));
    const period = ['weekly', 'monthly', 'quarterly', 'once'].includes(String(body?.period ?? ''))
      ? String(body.period) : 'weekly';
    const start = body?.period_start ? new Date(body.period_start) : new Date();
    const days = period === 'weekly' ? 7 : period === 'monthly' ? 30 : period === 'quarterly' ? 90 : 7;
    const end = body?.period_end ? new Date(body.period_end)
      : new Date(start.getTime() + days * 864e5);
    const id = uid();
    this.db.run(
      `INSERT INTO assistant_goals
         (id,owner_id,workspace_id,title,layer,period,target_count,current_count,platform,period_start,period_end,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,'active',?,?)`,
      id, principal.id, String(body?.workspace_id ?? ''), title.slice(0, 200),
      String(body?.layer ?? 'period'), period, target,
      Math.max(0, Math.floor(Number(body?.current_count) || 0)),
      String(body?.platform ?? ''), start.toISOString(), end.toISOString(), now(), now());
    return { ok: true, goals: this.listGoals(principal).goals };
  }
  updateGoal(req: any, id: string, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const row: any = this.db.get(
      'SELECT * FROM assistant_goals WHERE id=? AND owner_id=?', id, principal.id);
    if (!row) throw new NotFoundException('目标不存在');
    this.db.run(
      `UPDATE assistant_goals SET title=?,target_count=?,current_count=?,platform=?,status=?,updated_at=?
       WHERE id=?`,
      String(body?.title ?? row.title).slice(0, 200),
      Math.max(0, Math.floor(Number(body?.target_count ?? row.target_count) || 0)),
      Math.max(0, Math.floor(Number(body?.current_count ?? row.current_count) || 0)),
      String(body?.platform ?? row.platform ?? ''),
      ['active', 'done', 'archived'].includes(String(body?.status ?? '')) ? body.status : row.status,
      now(), id);
    return { ok: true, goals: this.listGoals(principal).goals };
  }

  /* ---------------- 定时委托 ---------------- */

  listSchedules(principal: AssistantPrincipal) {
    this.assistant.ensureTables();
    return {
      schedules: this.db.all<any>(
        'SELECT * FROM assistant_schedules WHERE owner_id=? ORDER BY created_at DESC', principal.id)
        .map((r) => ({ ...r, enabled: !!r.enabled, next_run_at: r.enabled ? nextRunAt({ cadence: r.cadence, time: r.time, weekday: r.weekday, last_run_date: r.last_run_date ?? '', now: new Date() }) : null })),
    };
  }
  createSchedule(req: any, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const template = ['daily_briefing', 'weekly_review', 'scheduled_draft', 'topic_watch']
      .includes(String(body?.template ?? '')) ? String(body.template) : 'daily_briefing';
    const time = String(body?.time ?? '08:30').trim();
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) throw new BadRequestException('time 需为 HH:MM');
    const id = uid();
    this.db.run(
      `INSERT INTO assistant_schedules
         (id,owner_id,workspace_id,template,title,keyword,cadence,time,weekday,budget_credits,autonomy_level,enabled,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, principal.id, String(body?.workspace_id ?? ''), template,
      String(body?.title ?? '').slice(0, 100), String(body?.keyword ?? '').slice(0, 100),
      body?.cadence === 'weekly' || template === 'weekly_review' ? 'weekly' : 'daily',
      time, body?.weekday === undefined || body?.weekday === null ? null
        : Math.max(0, Math.min(6, Math.floor(Number(body.weekday) || 0))),
      Math.max(0, Math.floor(Number(body?.budget_credits ?? body?.budgetCredits) || 0)),
      normalizeAutonomyLevel(body?.autonomy_level ?? 'semi_auto'),
      body?.enabled === false ? 0 : 1, now(), now());
    return { ok: true, schedules: this.listSchedules(principal).schedules };
  }
  updateSchedule(req: any, id: string, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const row: any = this.db.get(
      'SELECT * FROM assistant_schedules WHERE id=? AND owner_id=?', id, principal.id);
    if (!row) throw new NotFoundException('定时委托不存在');
    this.db.run(
      `UPDATE assistant_schedules SET enabled=?,time=?,budget_credits=?,autonomy_level=?,keyword=?,updated_at=?
       WHERE id=?`,
      body?.enabled === undefined ? row.enabled : body.enabled ? 1 : 0,
      String(body?.time ?? row.time),
      Math.max(0, Math.floor(Number(body?.budget_credits ?? row.budget_credits) || 0)),
      normalizeAutonomyLevel(body?.autonomy_level ?? row.autonomy_level),
      String(body?.keyword ?? row.keyword ?? '').slice(0, 100), now(), id);
    return { ok: true, schedules: this.listSchedules(principal).schedules };
  }

  /** 对话定时：建/停/开/列，回复报清下次运行与预算封顶 */
  private handleScheduleSpeech(req: any, principal: AssistantPrincipal, speech: any, workspaceId: string): string {
    const fmtNext = (r: any) => {
      const n = nextRunAt({ cadence: r.cadence, time: r.time, weekday: r.weekday, last_run_date: r.last_run_date ?? '', now: new Date() });
      return n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '待定';
    };
    if (speech.action === 'list') {
      const list = this.listSchedules(principal).schedules;
      if (!list.length) return '现在没有定时活。跟我说一句「每天早上8点半给我10个健身选题」我就建好。';
      return `有 ${list.length} 个定时：${list.map((r: any) => `「${r.title || r.keyword || r.template}」${r.cadence === 'weekly' ? '每周' : '每天'} ${r.time}${r.enabled ? `，下次 ${fmtNext(r)}` : '（已停）'}`).join('；')}。`;
    }
    if (speech.action === 'stop' || speech.action === 'start') {
      const list = this.listSchedules(principal).schedules
        .filter((r: any) => speech.action === 'stop' ? r.enabled : !r.enabled);
      if (!list.length) return speech.action === 'stop' ? '没有正在跑的定时，不用停。' : '没有停着的定时。';
      for (const r of list) this.updateSchedule(req, r.id, { enabled: speech.action === 'start' });
      return speech.action === 'stop'
        ? `好，已停掉 ${list.length} 个定时，不会再自动跑。`
        : `好，已开启 ${list.length} 个定时，下次 ${fmtNext(list[0])}。`;
    }
    const budget = speech.budget_credits ?? (speech.template === 'scheduled_draft' ? 50 : 20);
    const created = this.createSchedule(req, {
      template: speech.template, title: speech.goal || '定时委托', keyword: speech.goal,
      cadence: speech.cadence, time: speech.time, weekday: speech.weekday,
      budget_credits: budget, workspace_id: workspaceId,
    });
    const r = created.schedules[0];
    return `好，定时建好了：${speech.cadence === 'weekly' ? '每周' : '每天'} ${speech.time} 做「${speech.goal || '定时委托'}」，单次预算封顶 ${budget} 积分，下次运行 ${fmtNext(r)}。到点我做完会把结果带回这段对话并验收，发布前仍等你确认；说「停掉定时」随时停。`;
  }

  /** 到点建 run：预批准预算封顶（schedule 本身即服务端授权），免打扰顺延，全局暂停不跑 */
  async runDueSchedules(nowDate = new Date()) {
    this.assistant.ensureTables();
    const rows = this.db.all<any>('SELECT * FROM assistant_schedules WHERE enabled=1');
    let ran = 0;
    for (const r of rows) {
      if (this.assistant.agentPaused(r.owner_id)) continue;
      const due = scheduleDue({
        enabled: !!r.enabled, cadence: r.cadence, time: r.time, weekday: r.weekday,
        last_run_date: r.last_run_date ?? '',
        quiet_start: runtimeConfigString('agent.quiet_start', '23:00'),
        quiet_end: runtimeConfigString('agent.quiet_end', '08:00'),
        now: nowDate,
      });
      if (!due.due) continue;
      // 先抢占再建 run，防崩溃/多实例重复触发重复扣费
      this.db.run(
        `UPDATE assistant_schedules SET last_run_date=?,updated_at=? WHERE id=? AND (last_run_date IS NULL OR last_run_date<>?)`,
        due.today, now(), r.id, due.today);
      const claimed: any = this.db.get('SELECT last_run_date FROM assistant_schedules WHERE id=?', r.id);
      if (claimed?.last_run_date !== due.today) continue;
      const plan = scheduleTemplatePlan(r.template, r.keyword || r.title);
      try {
        const created: any = await this.assistant.createRun(
          { surface: 'user', id: r.owner_id },
          {
            goal: plan.goal, steps: plan.steps,
            workspace_id: r.workspace_id || undefined, source: 'schedule',
            autonomy_level: normalizeAutonomyLevel(r.autonomy_level),
            plan_source: `schedule_${r.template}`,
            budget_credits: r.budget_credits,
          },
          { server_authorized: true, budget_cap_credits: Math.max(0, Number(r.budget_credits) || 0) },
        );
        this.db.run(
          `UPDATE assistant_schedules SET last_run_date=?,last_run_id=?,last_result=?,updated_at=? WHERE id=?`,
          due.today, created.run.id, created.run.status, now(), r.id);
        this.appendMessage(r.owner_id, 'assistant',
          created.run.status === 'awaiting_approval'
            ? `定时活「${plan.goal}」到点了，预计 ${created.quote?.total_credits ?? 0} 积分超过封顶 ${r.budget_credits}，等你批准预算我再做。`
            : `定时活「${plan.goal}」到点了，我开始做，做完带结果回来验收。`,
          { workspace_id: r.workspace_id ?? '', run_id: created.run.id, payload: { kind: 'schedule_started', schedule_id: r.id } });
        this.assistant.addInboxItem({
          owner_id: r.owner_id, workspace_id: r.workspace_id ?? '',
          type: 'schedule_result', title: created.run.status === 'awaiting_approval' ? `定时委托等你批准预算：${plan.goal}` : `定时委托已启动：${plan.goal}`,
          reason: `预算封顶 ${r.budget_credits} 积分，状态 ${created.run.status}`,
          target_type: 'run', target_id: created.run.id, run_id: created.run.id,
          action: { open: 'task' }, quote_credits: created.quote?.total_credits ?? 0,
          dedupe_key: `schedule:${r.id}:${due.today}`,
        });
        ran++;
      } catch (e: any) {
        // 失败回滚抢占以便下个周期重试，并回对话明示（不静默）
        this.db.run(
          'UPDATE assistant_schedules SET last_run_date=?,last_result=?,updated_at=? WHERE id=?',
          r.last_run_date ?? '', `failed:${String(e?.message ?? e).slice(0, 200)}`, now(), r.id);
        this.appendMessage(r.owner_id, 'assistant',
          `定时活「${plan.goal}」这次没启动成：${String(e?.message ?? e).slice(0, 120)}。未扣费，下个周期我再试。`,
          { workspace_id: r.workspace_id ?? '', payload: { kind: 'schedule_failed', schedule_id: r.id } });
      }
    }
    return { ran };
  }

  /* ---------------- 授权 / 暂停 / 状态 ---------------- */

  agentState(ownerId: string) {
    this.assistant.ensureTables();
    const r: any = this.db.get('SELECT * FROM assistant_agent_state WHERE owner_id=?', ownerId);
    return {
      paused: !!r?.paused,
      autonomy_level: normalizeAutonomyLevel(r?.autonomy_level),
      agent_name: String(r?.agent_name ?? '梦媒搭档'),
    };
  }

  getAuthorizations(req: any) {
    const principal = this.principal(req);
    return {
      authorizations: this.assistant.listAuthorizations(principal.id),
      agent: this.agentState(principal.id),
      spent_today_credits: this.assistant.spentTodayCredits(principal.id),
    };
  }

  putAuthorizations(req: any, body: any = {}) {
    const principal = this.principal(req);
    this.assistant.ensureTables();
    const list = Array.isArray(body?.authorizations) ? body.authorizations : [body];
    const out: any[] = [];
    for (const raw of list.slice(0, 20)) {
      const action = String(raw?.action_type ?? raw?.actionType ?? 'run_pipeline');
      if (action === 'publish') {
        throw new BadRequestException('发布永不默认全自动，不能建 publish 长期授权；请逐条确认或本 run 预授权');
      }
      if (!['spend', 'run_pipeline', 'schedule', 'proactive'].includes(action)) {
        throw new BadRequestException(`action_type 不支持：${action}`);
      }
      const id = raw?.id ? String(raw.id) : uid();
      const existing: any = this.db.get(
        'SELECT id FROM assistant_authorizations WHERE id=? AND owner_id=?', id, principal.id);
      const values = [
        principal.id, action, String(raw?.object_scope ?? ''),
        raw?.budget_cap_credits === undefined || raw?.budget_cap_credits === null
          ? null : Math.max(0, Math.floor(Number(raw.budget_cap_credits) || 0)),
        raw?.daily_cap_credits === undefined || raw?.daily_cap_credits === null
          ? Math.max(0, Math.floor(this.assistant.cfgNumber('agent.daily_spend_cap_credits', 300)))
          : Math.max(0, Math.floor(Number(raw.daily_cap_credits) || 0)),
        normalizeAutonomyLevel(raw?.autonomy_level ?? 'semi_auto'),
        raw?.enabled === false ? 0 : 1,
        raw?.expires_at ?? null,
        raw?.revoked === true ? now() : null,
      ];
      if (existing) {
        this.db.run(
          `UPDATE assistant_authorizations SET action_type=?,object_scope=?,budget_cap_credits=?,
             daily_cap_credits=?,autonomy_level=?,enabled=?,expires_at=?,revoked_at=?,updated_at=?
           WHERE id=? AND owner_id=?`,
          values[1], values[2], values[3], values[4], values[5], values[6], values[7], values[8],
          now(), id, principal.id);
      } else {
        this.db.run(
          `INSERT INTO assistant_authorizations
             (id,owner_id,action_type,object_scope,budget_cap_credits,daily_cap_credits,autonomy_level,enabled,expires_at,revoked_at,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          id, ...values, now(), now());
      }
      out.push(id);
    }
    if (body?.autonomy_level || body?.agent_name) {
      const state = this.agentState(principal.id);
      this.db.run(
        `INSERT INTO assistant_agent_state (owner_id,paused,autonomy_level,agent_name,updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(owner_id) DO UPDATE SET autonomy_level=excluded.autonomy_level,
           agent_name=excluded.agent_name,updated_at=excluded.updated_at`,
        principal.id, state.paused ? 1 : 0,
        normalizeAutonomyLevel(body?.autonomy_level ?? state.autonomy_level),
        String(body?.agent_name ?? state.agent_name).slice(0, 40), now());
    }
    return { ok: true, ids: out, ...this.getAuthorizations(req) };
  }

  pause(req: any, body: any = {}) {
    const principal = this.principal(req);
    const paused = body?.paused !== false;
    this.assistant.setAgentPaused(principal.id, paused);
    return { ok: true, paused, agent: this.agentState(principal.id) };
  }

  /* ---------------- P2 闭环：复盘回写 + 下周计划建议 ---------------- */

  async reviewWriteback(req: any, body: any = {}) {
    const principal = this.principal(req);
    const workspaceId = String(body?.workspace_id ?? body?.workspaceId ?? '');
    // 复盘只读 run（专家真调模型），结论以候选记忆回写偏好，确认后生效
    const created: any = await this.assistant.createRun(principal, {
      goal: '复盘并给出下周计划建议',
      steps: [
        { tool: 'user.review', args: { days: Math.max(1, Math.min(90, Number(body?.days) || 7)) } },
        { tool: 'expert.review_analyst', args: { days: Math.max(1, Math.min(90, Number(body?.days) || 7)) } },
      ],
      workspace_id: workspaceId || undefined, source: 'manual',
      autonomy_level: 'semi_auto', plan_source: 'review_writeback',
    }, { server_authorized: true, budget_cap_credits: 0 });
    const run = created.run;
    const expertStep = (run.steps ?? []).find((s: any) => s.tool === 'expert.review_analyst');
    const recommendations: string[] = expertStep?.result?.recommendations ?? [];
    let candidate: any = null;
    if (recommendations.length) {
      candidate = this.assistant.createMemory(principal, {
        scope: 'preference', layer: 'preference', status: 'candidate',
        source: 'review', confidence: 0.6,
        key: `review_preference_${new Date().toISOString().slice(0, 10)}`,
        value: { recommendations, run_id: run.id },
        workspaceId,
      });
    }
    const nextWeek = {
      suggestions: recommendations.map((r: string) => ({
        title: r, reason: '来自复盘专家建议，确认后可一键委托',
        action: { message: `半自动按复盘建议推进：${r}`, autonomy_level: 'semi_auto' },
      })),
      candidate_memory_id: candidate?.memory?.id ?? null,
      note: '偏好回写为候选记忆，收件箱确认后才生效（不偷学）',
    };
    if (recommendations.length) {
      this.assistant.addInboxItem({
        owner_id: principal.id, workspace_id: workspaceId,
        type: 'suggestion', title: '下周计划建议已生成',
        reason: recommendations[0],
        target_type: 'run', target_id: run.id, run_id: run.id,
        action: nextWeek.suggestions[0]?.action ?? {},
        dedupe_key: `review_next_week:${run.id}`,
      });
    }
    return { ok: true, run, next_week_plan: nextWeek };
  }

  /** 批量聚合状态（供任务页/收件箱复用，子 run 终态决定） */
  batchStatus(itemRunStatuses: string[]): string {
    return aggregateBatchStatus(itemRunStatuses);
  }
}
