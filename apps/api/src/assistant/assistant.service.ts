import {
  BadRequestException, ForbiddenException, Injectable, NotFoundException,
  OnModuleInit, Optional, UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { RealtimeService } from '../realtime/realtime.service';
import { DomainEventsService } from '../common/domain-events';
import { isMember } from '../common/pricing';
import { sessionCandidates } from '../common/session-cookie';
import { WritingService } from '../writing/writing.service';
import { CoverService } from '../cover/cover.service';
import { ProductionService } from '../production/production.service';
import { SourcesService } from '../sources/sources.service';
import { RepurposeService } from '../repurpose/repurpose.service';
import { ReviewService } from '../review/review.service';
import { JobsService } from '../tasks/jobs.service';
import { PublishService } from '../publish/publish.service';
import { AiService } from '../common/ai.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { runtimeConfigBool, runtimeConfigNumber, runtimeConfigValue } from '../config-center/runtime-config';
import {
  authorizationDecision, clientVerificationKind, modeForAutonomy, normalizeAutonomyLevel,
  normalizeMemoryLayer, stepNeedsConfirmation, verifyRunOutcome, type AutonomyLevel,
} from './agent-policy';
import {
  ASSISTANT_SUBAGENTS, ASSISTANT_TOOLS, AssistantMemoryRecord, AssistantSurface,
  ClarificationQuestion, PlanStepInput, PublishPreauth,
  applyClarificationAnswers, autoExecuteDecision, budgetGate, canManageMemory,
  defaultCompanionPlan, detectClarification, effectivePublishArgs, expertToolViolation,
  matchExternalRef, memoryVisibleTo, normalizeMemoryInput, normalizePlanSlots,
  normalizePublishPreauth, pricePlan, publishPreauthDecision,
  summarizeParams, toolFor, toolKindOf, toolRegistry, validateClarificationAnswers, validateToolCall,
} from './assistant-policy';

/**
 * AI 助手 P0 内核（用户陪跑/一步到位 + 管理只读/退分闭环，两套隔离、底层共用）。
 * - 身份只认 metadream_sid/metadream_admin_sid 真实会话（旧名仅 DB 有效才认），请求体 userId 一律忽略；
 * - run/step/confirmation/artifact/event 落库，断线重连拉快照+按 seq 补事件；
 * - 整单计划后端重算报价，预算一次批准，超预算暂停；确认卡 CAS 先到先得；
 * - 陪跑真生成：确认写步骤后真正调用现有业务服务（选题采集/成稿/成片/封面/
 *   一稿多吃），扣费走业务服务后端重算+幂等键，同步完成才 succeeded，
 *   异步 job 落 waiting_external 并记录 ref，终态按 ref 精确唤醒对应 step，
 *   成功自动推进下一步，失败 failed_final 且可重试；建 job/打开页面不报完成；
 * - 一步到位：mode=one_shot 且整单预算已批准时写步骤预算内自动连续执行，
 *   超预算/高风险/发布仍停；companion 逐阶段确认；publish_preview 只预览；
 * - 澄清合并：缺关键槽位时一张 clarification 卡问完（最多 3 个结构化问题），
 *   回答 CAS 先到先得，回填计划参数后重新报价再推进；
 * - 取消真取消：状态机落库+广播+尽量取消外部 job/成片，后续步骤不再执行；
 * - 管理高风险永不预授权：退分先 dry-run，确认后宿主执行并回读账本，幂等防重退；
 * - 编排不单独收费；记忆不偷学（仅显式偏好接口）。
 * P1 用户侧：发布本次预授权（仅本 run、默认不预授权、全匹配才免二次确认，
 *   真接 PublishService，未就绪明示失败）+ 项目记忆显式 API（隔离/可查可删/
 *   ContextPack 注入）+ 子 agent-as-tools 五专家（只读建议、步骤记录角色摘要）。
 * 3103 Python agent 降为 sidecar：主状态机/权限/计价/工具执行都在本服务。
 */
const now = () => new Date().toISOString();
const uid = () => randomUUID().replace(/-/g, '');
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v ?? {})).digest('hex');
const TERMINAL_OK = ['success', 'succeeded', 'completed'];
const TERMINAL_BAD = ['failed', 'cancelled', 'error'];

export interface AssistantPrincipal { surface: AssistantSurface; id: string }

interface StepOutcome {
  /** 异步外部任务引用；有值则 step=waiting_external，终态事件按 ref 精确唤醒 */
  externalRef?: { kind: string; refId: string };
  artifactKind: string;
  artifactRefId: string;
  summary: string;
  /** 业务服务后端重算的实际扣费（积分）；只读/免费为 0 */
  actualCredits: number;
  result: Record<string, any>;
}

@Injectable()
export class AssistantService implements OnModuleInit {
  private tableReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly events?: DomainEventsService,
    @Optional() private readonly writing?: WritingService,
    @Optional() private readonly cover?: CoverService,
    @Optional() private readonly production?: ProductionService,
    @Optional() private readonly sources?: SourcesService,
    @Optional() private readonly repurpose?: RepurposeService,
    @Optional() private readonly review?: ReviewService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly publish?: PublishService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly knowledge?: KnowledgeService,
  ) {}

  onModuleInit() {
    this.ensureTables();
    // 异步任务终态唤醒：只唤醒 ref 精确匹配的 waiting_external 步骤
    const wake = (kind: string) => (p: Record<string, any>) => {
      void this.onExternalTerminal(kind, p).catch(() => { /* 唤醒失败不拖垮业务事件 */ });
    };
    this.events?.on('job.updated', wake('job'));
    this.events?.on('pipeline.updated', wake('pipeline'));
    // 启动扫描对账 + 每分钟租约回收/等待对账（单实例自有状态机，无 Redis）
    setTimeout(() => { void this.recoverStaleSteps().catch(() => {}); }, 3000).unref?.();
    this.realtime.registerTask?.({
      id: 'agent-step-recovery', title: '个人 Agent 步骤租约回收与对账',
      intervalMs: 60_000, enabled: true,
      run: () => this.recoverStaleSteps(),
    });
  }

  ensureTables() {
    if (this.tableReady) return;
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS assistant_conversations (
          id TEXT PRIMARY KEY, surface TEXT, owner_id TEXT, workspace_id TEXT DEFAULT '',
          title TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_runs (
          id TEXT PRIMARY KEY, conversation_id TEXT, surface TEXT, owner_id TEXT,
          workspace_id TEXT DEFAULT '', goal TEXT DEFAULT '', mode TEXT DEFAULT 'companion',
          status TEXT DEFAULT 'awaiting_approval', budget_credits INTEGER,
          total_credits INTEGER DEFAULT 0, current_step INTEGER DEFAULT 0,
          created_at TEXT, updated_at TEXT, cancelled_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_steps (
          id TEXT PRIMARY KEY, run_id TEXT, idx INTEGER, tool TEXT, args_json TEXT DEFAULT '{}',
          args_hash TEXT, risk TEXT, credits INTEGER DEFAULT 0, status TEXT DEFAULT 'pending',
          idempotency_key TEXT, result_json TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_confirmations (
          id TEXT PRIMARY KEY, run_id TEXT, surface TEXT, owner_id TEXT, type TEXT,
          title TEXT DEFAULT '', payload_json TEXT DEFAULT '{}', args_hash TEXT,
          status TEXT DEFAULT 'pending', version INTEGER DEFAULT 1,
          decided_by TEXT DEFAULT '', decided_at TEXT, expires_at TEXT, created_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_artifacts (
          id TEXT PRIMARY KEY, run_id TEXT, step_id TEXT DEFAULT '', kind TEXT,
          ref_id TEXT DEFAULT '', summary TEXT DEFAULT '', created_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_events (
          id TEXT PRIMARY KEY, run_id TEXT, seq INTEGER, type TEXT,
          payload_json TEXT DEFAULT '{}', created_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_assistant_events_run ON assistant_events(run_id, seq);
        CREATE INDEX IF NOT EXISTS idx_assistant_runs_owner ON assistant_runs(surface, owner_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS assistant_preferences (
          id TEXT PRIMARY KEY, surface TEXT, owner_id TEXT, key TEXT, value_json TEXT DEFAULT '{}',
          source TEXT DEFAULT 'explicit', created_at TEXT, updated_at TEXT,
          UNIQUE(surface, owner_id, key));
        CREATE TABLE IF NOT EXISTS assistant_memories (
          id TEXT PRIMARY KEY, surface TEXT, owner_id TEXT, workspace_id TEXT DEFAULT '',
          scope TEXT DEFAULT 'project', key TEXT, value_json TEXT DEFAULT '{}',
          source TEXT DEFAULT 'explicit', expires_at TEXT,
          created_at TEXT, updated_at TEXT,
          UNIQUE(surface, owner_id, workspace_id, scope, key));
        CREATE INDEX IF NOT EXISTS idx_assistant_memories_owner
          ON assistant_memories(surface, owner_id, workspace_id, scope);
      `);
      // P1 增量列（旧库迁移）：run 本次发布预授权、step 子 agent 角色与结果摘要
      const addCol = (table: string, col: string, ddl: string) => {
        const cols = this.db.all<any>(`PRAGMA table_info(${table})`).map((c) => String(c.name));
        if (cols.length && !cols.includes(col)) this.db.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      };
      addCol('assistant_runs', 'publish_preauth_json', "publish_preauth_json TEXT DEFAULT ''");
      addCol('assistant_steps', 'subagent_role', "subagent_role TEXT DEFAULT ''");
      addCol('assistant_steps', 'result_summary', "result_summary TEXT DEFAULT ''");
      // 个人 Agent 化增量列：run 绑内容线/来源/自主等级/已花，step 种类/租约/尝试
      addCol('assistant_runs', 'thread_id', "thread_id TEXT DEFAULT ''");
      addCol('assistant_runs', 'source', "source TEXT DEFAULT 'manual'");
      addCol('assistant_runs', 'autonomy_level', "autonomy_level TEXT DEFAULT 'companion'");
      addCol('assistant_runs', 'spent_credits', 'spent_credits INTEGER DEFAULT 0');
      addCol('assistant_runs', 'plan_source', "plan_source TEXT DEFAULT ''");
      addCol('assistant_runs', 'authorization_id', "authorization_id TEXT DEFAULT ''");
      addCol('assistant_steps', 'tool_kind', "tool_kind TEXT DEFAULT 'server'");
      addCol('assistant_steps', 'lease_until', 'lease_until TEXT');
      addCol('assistant_steps', 'attempt', 'attempt INTEGER DEFAULT 1');
      addCol('assistant_artifacts', 'href', "href TEXT DEFAULT ''");
      addCol('assistant_memories', 'layer', "layer TEXT DEFAULT 'fact'");
      addCol('assistant_memories', 'confidence', 'confidence REAL DEFAULT 1');
      addCol('assistant_memories', 'status', "status TEXT DEFAULT 'active'");
      addCol('assistant_memories', 'last_used_at', 'last_used_at TEXT');
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS assistant_messages (
          id TEXT PRIMARY KEY, conversation_id TEXT DEFAULT '', surface TEXT DEFAULT 'user',
          owner_id TEXT, workspace_id TEXT DEFAULT '', role TEXT, content TEXT DEFAULT '',
          run_id TEXT DEFAULT '', payload_json TEXT DEFAULT '{}', created_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_assistant_messages_owner
          ON assistant_messages(surface, owner_id, created_at);
        CREATE TABLE IF NOT EXISTS assistant_goals (
          id TEXT PRIMARY KEY, owner_id TEXT, workspace_id TEXT DEFAULT '',
          title TEXT, layer TEXT DEFAULT 'period', period TEXT DEFAULT 'weekly',
          target_count INTEGER DEFAULT 0, current_count INTEGER DEFAULT 0,
          platform TEXT DEFAULT '', period_start TEXT, period_end TEXT,
          status TEXT DEFAULT 'active', created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_schedules (
          id TEXT PRIMARY KEY, owner_id TEXT, workspace_id TEXT DEFAULT '',
          template TEXT DEFAULT 'daily_briefing', title TEXT DEFAULT '', keyword TEXT DEFAULT '',
          cadence TEXT DEFAULT 'daily', time TEXT DEFAULT '08:30', weekday INTEGER,
          budget_credits INTEGER DEFAULT 0, autonomy_level TEXT DEFAULT 'semi_auto',
          enabled INTEGER DEFAULT 1, last_run_date TEXT DEFAULT '', last_run_id TEXT DEFAULT '',
          last_result TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_inbox_items (
          id TEXT PRIMARY KEY, owner_id TEXT, workspace_id TEXT DEFAULT '',
          type TEXT, title TEXT DEFAULT '', reason TEXT DEFAULT '',
          target_type TEXT DEFAULT '', target_id TEXT DEFAULT '', run_id TEXT DEFAULT '',
          action_json TEXT DEFAULT '{}', quote_credits INTEGER DEFAULT 0,
          status TEXT DEFAULT 'pending', dedupe_key TEXT DEFAULT '',
          decided_by TEXT DEFAULT '', decided_at TEXT, created_at TEXT, updated_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_assistant_inbox_owner
          ON assistant_inbox_items(owner_id, status, created_at DESC);
        CREATE TABLE IF NOT EXISTS assistant_authorizations (
          id TEXT PRIMARY KEY, owner_id TEXT, action_type TEXT, object_scope TEXT DEFAULT '',
          budget_cap_credits INTEGER, daily_cap_credits INTEGER,
          autonomy_level TEXT DEFAULT 'semi_auto', enabled INTEGER DEFAULT 1,
          expires_at TEXT, revoked_at TEXT, created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_agent_state (
          owner_id TEXT PRIMARY KEY, paused INTEGER DEFAULT 0,
          autonomy_level TEXT DEFAULT 'companion', agent_name TEXT DEFAULT '梦媒搭档',
          updated_at TEXT);
      `);
      // 事件 seq 唯一约束（存量重复先去重保留最早一条，再建唯一索引）
      try {
        this.db.db.exec(`DELETE FROM assistant_events WHERE rowid NOT IN
          (SELECT MIN(rowid) FROM assistant_events GROUP BY run_id, seq)`);
        this.db.db.exec(
          'CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_events_run_seq ON assistant_events(run_id, seq)');
      } catch { /* 唯一索引建失败不阻断，emitEvent 仍做冲突重试 */ }
      // 记忆合并：preferences → memories(layer=preference)，幂等不覆盖新值
      try {
        this.db.db.exec(`INSERT OR IGNORE INTO assistant_memories
          (id,surface,owner_id,workspace_id,scope,key,value_json,source,layer,confidence,status,created_at,updated_at)
          SELECT id,surface,owner_id,'','preference',key,value_json,source,'preference',1,'active',created_at,updated_at
          FROM assistant_preferences`);
      } catch { /* 旧表缺失时跳过 */ }
      this.tableReady = true;
    } catch { /* DB 未就绪时下次调用重试 */ }
  }

  /* ---------------- 身份（真实 principal，surface 隔离） ---------------- */

  principalFromReq(surface: AssistantSurface, req: any, res?: any): AssistantPrincipal {
    const p = surface === 'user'
      ? this.realtime.resolveUserSession(sessionCandidates(req, 'user'), res)
      : this.realtime.resolveAdminSession(sessionCandidates(req, 'admin'), res);
    if (!p) throw new UnauthorizedException('请先登录');
    if (p.mustChangePassword) throw new ForbiddenException('首次登录必须先修改初始密码');
    return { surface, id: p.id };
  }

  private assertWorkspaceMember(userId: string, workspaceId: string) {
    if (!workspaceId) return;
    const row = this.db.get('SELECT id FROM members WHERE user_id=? AND workspace_id=?', userId, workspaceId);
    if (!row) throw new ForbiddenException('无权访问该工作台');
  }

  private userWorkspaces(userId: string): { id: string; name: string }[] {
    try {
      return this.db.all<any>(
        `SELECT w.id,w.name FROM workspaces w JOIN members m ON m.workspace_id=w.id
         WHERE m.user_id=? ORDER BY w.created_at`, userId,
      ).map((w) => ({ id: String(w.id), name: String(w.name ?? '') }));
    } catch { return []; }
  }

  /**
   * 写步骤执行前解析工作台：run 指定优先（校验成员），未指定且只有一个工作台
   * 时用它；多个工作台未指定应在建单时走澄清，执行时仍缺则明确失败不乱选。
   */
  private resolveWorkspace(principal: AssistantPrincipal, run: any): string {
    const specified = String(run?.workspace_id ?? '').trim();
    if (specified) {
      this.assertWorkspaceMember(principal.id, specified);
      return specified;
    }
    const list = this.userWorkspaces(principal.id);
    if (list.length === 1) return list[0].id;
    if (!list.length) throw new BadRequestException('还没有工作台，请先创建工作台再让助手生成');
    throw new BadRequestException('未指定工作台且有多个工作台，请先回答澄清卡选择工作台');
  }

  private tableExists(name: string): boolean {
    try {
      return !!this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name);
    } catch { return false; }
  }
  private countSafe(sql: string, ...args: any[]): number {
    try { return Number(this.db.get<any>(sql, ...args)?.n ?? 0); } catch { return 0; }
  }
  private memberOf(userId: string): boolean {
    const bal: any = this.db.get(
      'SELECT member_sku,member_expires_at FROM balances WHERE user_id=?', userId);
    return isMember(bal ? { sku: bal.member_sku, expires_at: bal.member_expires_at } : null);
  }

  /* ---------------- 个人 Agent：授权 / 暂停 / 收件箱（服务端策略） ---------------- */

  cfgNumber(key: string, fallback: number): number {
    const n = Number(runtimeConfigValue(key));
    return Number.isFinite(n) ? n : fallback;
  }
  cfgBool(key: string, fallback: boolean): boolean {
    return runtimeConfigBool(key, fallback);
  }

  agentPaused(ownerId: string): boolean {
    this.ensureTables();
    try {
      const r: any = this.db.get('SELECT paused FROM assistant_agent_state WHERE owner_id=?', ownerId);
      return !!r?.paused;
    } catch { return false; }
  }

  setAgentPaused(ownerId: string, paused: boolean) {
    this.ensureTables();
    this.db.run(
      `INSERT INTO assistant_agent_state (owner_id,paused,updated_at) VALUES (?,?,?)
       ON CONFLICT(owner_id) DO UPDATE SET paused=excluded.paused,updated_at=excluded.updated_at`,
      ownerId, paused ? 1 : 0, now());
    return { paused };
  }

  listAuthorizations(ownerId: string) {
    this.ensureTables();
    try {
      return this.db.all<any>(
        'SELECT * FROM assistant_authorizations WHERE owner_id=? ORDER BY created_at DESC', ownerId)
        .map((r) => ({ ...r, enabled: !!r.enabled && !r.revoked_at }));
    } catch { return []; }
  }

  /** 今日已花（本用户全部 run 的实际花费，按 run 创建日归集） */
  spentTodayCredits(ownerId: string): number {
    try {
      const rows = this.db.all<any>(
        `SELECT id FROM assistant_runs WHERE surface='user' AND owner_id=?
         AND date(created_at)=date('now','localtime')`, ownerId);
      return rows.reduce((sum, r) => sum + this.spentCredits(r.id), 0);
    } catch { return 0; }
  }

  /** 收件箱统一待办写入（dedupe_key 防重复刷屏；只进收件箱不直接花钱） */
  addInboxItem(input: {
    owner_id: string; workspace_id?: string; type: string; title: string; reason?: string;
    target_type?: string; target_id?: string; run_id?: string;
    action?: Record<string, any>; quote_credits?: number; dedupe_key?: string;
  }): string {
    this.ensureTables();
    try {
      if (input.dedupe_key) {
        const dup: any = this.db.get(
          "SELECT id FROM assistant_inbox_items WHERE owner_id=? AND dedupe_key=? AND status='pending'",
          input.owner_id, input.dedupe_key);
        if (dup) return String(dup.id);
      }
      const id = uid();
      this.db.run(
        `INSERT INTO assistant_inbox_items
         (id,owner_id,workspace_id,type,title,reason,target_type,target_id,run_id,action_json,quote_credits,status,dedupe_key,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
        id, input.owner_id, input.workspace_id ?? '', input.type, input.title.slice(0, 200),
        String(input.reason ?? '').slice(0, 1000), input.target_type ?? '', input.target_id ?? '',
        input.run_id ?? '', JSON.stringify(input.action ?? {}),
        Math.max(0, Math.floor(Number(input.quote_credits) || 0)),
        input.dedupe_key ?? '', now(), now());
      this.realtime.emitToPrincipal?.('user', input.owner_id, 'agent:inbox', { id, type: input.type });
      return id;
    } catch { return ''; }
  }
  /* ---------------- ContextPack ---------------- */

  contextPack(principal: AssistantPrincipal, workspaceId = '') {
    this.ensureTables();
    if (principal.surface === 'admin') {
      return {
        principal: { surface: 'admin', id: principal.id },
        aggregates: {
          users: this.countSafe('SELECT COUNT(*) AS n FROM users'),
          runningJobs: this.countSafe("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"),
          failedJobs24h: this.countSafe(
            "SELECT COUNT(*) AS n FROM jobs WHERE status='failed' AND created_at>=datetime('now','-1 day')"),
          pendingProposals: this.tableExists('admin_plugin_proposals')
            ? this.countSafe("SELECT COUNT(*) AS n FROM admin_plugin_proposals WHERE status='pending'") : 0,
        },
        tools: ASSISTANT_TOOLS.filter((t) => t.surface === 'admin'),
        // 专家与项目记忆只属用户端，管理端不注入用户记忆、不调度用户专家
        subagents: [], memory: [], projectMemory: {},
      };
    }
    this.assertWorkspaceMember(principal.id, workspaceId);
    const bal: any = this.db.get(
      'SELECT credits,member_sku,member_expires_at FROM balances WHERE user_id=?', principal.id);
    const workspaces = this.db.all(
      `SELECT w.id,w.name,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id
       WHERE m.user_id=? ORDER BY w.created_at`, principal.id);
    // 资产计数按 owner 修正：平台共享（workspace 空）+ 本人工作台；模型平台 + 本人 BYOK
    const wsIds = (workspaces as any[]).map((w) => String(w.id));
    const wsPh = wsIds.length ? wsIds.map(() => '?').join(',') : "''";
    const assetCount = (tables: string[]) => {
      for (const t of tables) if (this.tableExists(t)) return this.countSafe(`SELECT COUNT(*) AS n FROM ${t}`);
      return 0;
    };
    const ownedAssets = {
      digitalHumans: this.tableExists('digital_humans')
        ? this.countSafe(
          `SELECT COUNT(*) AS n FROM digital_humans WHERE workspace_id='' OR workspace_id IN (${wsPh})`, ...wsIds)
        : assetCount(['avatars']),
      voices: this.tableExists('tts_voices')
        ? this.countSafe(
          `SELECT COUNT(*) AS n FROM tts_voices WHERE workspace_id='' OR workspace_id IN (${wsPh})`, ...wsIds)
        : assetCount(['voices']),
      skills: this.tableExists('skills')
        ? this.countSafe(
          `SELECT COUNT(*) AS n FROM skills WHERE COALESCE(owner_workspace_id,'')='' OR owner_workspace_id IN (${wsPh})`, ...wsIds)
        : assetCount(['user_skills']),
      models: this.tableExists('llm_models')
        ? this.countSafe(
          `SELECT COUNT(*) AS n FROM llm_models WHERE owner_type='platform' OR (owner_type='user' AND owner_user_id=?)`,
          principal.id)
        : assetCount(['models']),
    };
    return {
      principal: { surface: 'user', id: principal.id },
      workspaceId: workspaceId || (workspaces[0] as any)?.id || '',
      workspaces,
      account: {
        balance: Number(bal?.credits ?? 0),
        member: isMember(bal ? { sku: bal.member_sku, expires_at: bal.member_expires_at } : null),
      },
      assets: ownedAssets,
      tool_registry: toolRegistry('user'),
      runningJobs: this.realtime.runningJobsForUser(principal.id),
      preferences: this.listPreferences(principal),
      // P1 项目记忆注入：仅本人显式记忆（账号定位/受众/风格/禁用词/默认项），按工作台过滤
      memory: this.listMemory(principal, { workspaceId }),
      projectMemory: this.projectMemorySummary(principal, workspaceId),
      subagents: ASSISTANT_SUBAGENTS,
      tools: ASSISTANT_TOOLS.filter((t) => t.surface === 'user'),
      defaults: {
        mode: 'companion', publish: 'preview_only_unless_preauthorized',
        publishPreauthDefault: false, orchestrationFee: 0,
      },
    };
  }

  /* ---------------- 偏好（记忆不偷学：仅显式写入，可查可删） ---------------- */

  listPreferences(principal: AssistantPrincipal) {
    this.ensureTables();
    try {
      return this.db.all(
        'SELECT key,value_json,source,updated_at FROM assistant_preferences WHERE surface=? AND owner_id=?',
        principal.surface, principal.id,
      ).map((r: any) => ({ key: r.key, value: safeJson(r.value_json), source: r.source, updatedAt: r.updated_at }));
    } catch { return []; }
  }

  setPreference(principal: AssistantPrincipal, key: string, value: unknown) {
    this.ensureTables();
    const k = String(key ?? '').trim();
    if (!k) throw new BadRequestException('key 必填');
    this.db.run(
      `INSERT INTO assistant_preferences (id,surface,owner_id,key,value_json,source,created_at,updated_at)
       VALUES (?,?,?,?,?,'explicit',?,?)
       ON CONFLICT(surface,owner_id,key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
      uid(), principal.surface, principal.id, k, JSON.stringify(value ?? {}), now(), now(),
    );
    // 记忆合并：偏好同步进 memories 分层（layer=preference），Planner 只消费一份记忆
    try {
      this.db.run(
        `INSERT INTO assistant_memories
           (id,surface,owner_id,workspace_id,scope,key,value_json,source,layer,confidence,status,created_at,updated_at)
         VALUES (?,?,?,'','preference',?,?,'explicit','preference',1,'active',?,?)
         ON CONFLICT(surface,owner_id,workspace_id,scope,key) DO UPDATE SET
           value_json=excluded.value_json,layer='preference',status='active',updated_at=excluded.updated_at`,
        uid(), principal.surface, principal.id, k, JSON.stringify(value ?? {}), now(), now());
    } catch { /* 合并失败不阻断偏好写入 */ }
    return { ok: true, preferences: this.listPreferences(principal) };
  }

  deletePreference(principal: AssistantPrincipal, key: string) {
    this.ensureTables();
    this.db.run('DELETE FROM assistant_preferences WHERE surface=? AND owner_id=? AND key=?',
      principal.surface, principal.id, String(key ?? ''));
    return { ok: true, preferences: this.listPreferences(principal) };
  }

  /* ---------------- P1 项目记忆（显式 API / 确认卡写入，不偷学） ---------------- */

  private presentMemory(r: any): AssistantMemoryRecord & { content: string } {
    const value = safeJson(r.value_json);
    return {
      id: String(r.id), surface: String(r.surface), ownerId: String(r.owner_id),
      workspaceId: String(r.workspace_id ?? ''), scope: r.scope === 'preference' ? 'preference' : 'project',
      // content 与前端自由文本契约对齐：字符串 value 原样回显，结构化 value 不冒充文本
      key: String(r.key), value, content: typeof value === 'string' ? value : '',
      source: String(r.source ?? 'explicit'),
      layer: normalizeMemoryLayer(r.layer, r.scope),
      confidence: Number(r.confidence ?? 1),
      status: r.status === 'candidate' ? 'candidate' : 'active',
      workspace_id: String(r.workspace_id ?? ''), owner_id: String(r.owner_id),
      expiresAt: r.expires_at ?? null, expires_at: r.expires_at ?? null,
      createdAt: String(r.created_at ?? ''), created_at: String(r.created_at ?? ''),
      updatedAt: String(r.updated_at ?? ''), updated_at: String(r.updated_at ?? ''),
      last_used_at: r.last_used_at ?? null,
    };
  }

  listMemory(principal: AssistantPrincipal, opts: { workspaceId?: string; scope?: string; status?: string; layer?: string } = {}) {
    this.ensureTables();
    const workspaceId = String(opts.workspaceId ?? '').trim();
    if (workspaceId && principal.surface === 'user') this.assertWorkspaceMember(principal.id, workspaceId);
    try {
      return this.db.all<any>(
        'SELECT * FROM assistant_memories WHERE surface=? AND owner_id=? ORDER BY scope,key',
        principal.surface, principal.id,
      ).map((r) => this.presentMemory(r))
        .filter((m) => memoryVisibleTo(m, principal, workspaceId))
        .filter((m) => !opts.scope || m.scope === opts.scope)
        .filter((m) => (opts.status ? (m as any).status === opts.status : (m as any).status === 'active'))
        .filter((m) => !opts.layer || (m as any).layer === opts.layer);
    } catch { return []; }
  }

  /** ContextPack 用的项目记忆摘要：已知键归一（定位/受众/风格/禁用词/默认项）+ 全部键值 */
  private projectMemorySummary(principal: AssistantPrincipal, workspaceId = '') {
    const memories = this.listMemory(principal, { workspaceId });
    const byKey: Record<string, unknown> = {};
    for (const m of memories) byKey[m.key] = m.value;
    const pick = (...keys: string[]) => keys.map((k) => byKey[k]).find((v) => v !== undefined) ?? null;
    return {
      positioning: pick('positioning', 'account_positioning', 'accountPositioning'),
      audience: pick('audience', 'target_audience'),
      style: pick('style', 'tone', 'writing_style'),
      bannedWords: pick('banned_words', 'bannedWords', 'forbidden_words', '禁用词') ?? [],
      defaults: pick('defaults', 'default_options') ?? {},
      entries: byKey,
    };
  }

  createMemory(principal: AssistantPrincipal, input: any = {}, forcedSource?: string) {
    this.ensureTables();
    let normalized;
    try {
      normalized = normalizeMemoryInput(forcedSource ? { ...input, source: forcedSource } : input);
    } catch (e: any) { throw new BadRequestException(String(e?.message ?? e)); }
    if (normalized.workspaceId && principal.surface === 'user') {
      this.assertWorkspaceMember(principal.id, normalized.workspaceId);
    }
    const existing: any = this.db.get(
      `SELECT id FROM assistant_memories
       WHERE surface=? AND owner_id=? AND workspace_id=? AND scope=? AND key=?`,
      principal.surface, principal.id, normalized.workspaceId, normalized.scope, normalized.key);
    const id = existing?.id ?? uid();
    const layer = normalizeMemoryLayer((input as any)?.layer, normalized.scope);
    const status = (input as any)?.status === 'candidate' ? 'candidate' : 'active';
    const confidence = Math.max(0, Math.min(1, Number((input as any)?.confidence ?? 1) || 0));
    this.db.run(
      `INSERT INTO assistant_memories
         (id,surface,owner_id,workspace_id,scope,key,value_json,source,expires_at,layer,confidence,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(surface,owner_id,workspace_id,scope,key) DO UPDATE SET
         value_json=excluded.value_json,source=excluded.source,
         expires_at=excluded.expires_at,layer=excluded.layer,
         confidence=excluded.confidence,status=excluded.status,updated_at=excluded.updated_at`,
      id, principal.surface, principal.id, normalized.workspaceId, normalized.scope,
      normalized.key, JSON.stringify(normalized.value ?? {}), normalized.source,
      normalized.expiresAt, layer, confidence, status, now(), now());
    if (status === 'candidate' && principal.surface === 'user') {
      this.addInboxItem({
        owner_id: principal.id, workspace_id: normalized.workspaceId,
        type: 'memory_candidate', title: `候选记忆：${normalized.key}`,
        reason: '推测记忆需你确认后才生效', target_type: 'memory', target_id: id,
        action: { decide: 'approve_or_reject' }, dedupe_key: `memory_candidate:${id}`,
      });
    }
    const memory = this.presentMemory(this.db.get('SELECT * FROM assistant_memories WHERE id=?', id));
    return { ok: true, memory, memories: this.listMemory(principal, { workspaceId: normalized.workspaceId }) };
  }

  deleteMemory(principal: AssistantPrincipal, id: string) {
    this.ensureTables();
    const row: any = this.db.get('SELECT * FROM assistant_memories WHERE id=?', String(id ?? ''));
    // 跨 owner 与不存在同口径 404，不泄露他人记忆存在性
    if (!row || !canManageMemory(this.presentMemory(row), principal)) {
      throw new NotFoundException('记忆不存在');
    }
    this.db.run('DELETE FROM assistant_memories WHERE id=? AND surface=? AND owner_id=?',
      row.id, principal.surface, principal.id);
    return { ok: true, deleted: String(row.id), memories: this.listMemory(principal) };
  }

  /** 确认卡附带记忆写入：仅用户端、批准后、source 强制 confirmation（校验在消费卡之前做） */
  private memoryInputsFromBody(body: any): any[] {
    const list = Array.isArray(body?.memories) ? body.memories
      : body?.memory && typeof body.memory === 'object' ? [body.memory] : [];
    return list.slice(0, 10);
  }

  private validateMemoryInputs(principal: AssistantPrincipal, body: any) {
    for (const input of this.memoryInputsFromBody(body)) {
      try { normalizeMemoryInput({ ...input, source: 'confirmation' }); }
      catch (e: any) { throw new BadRequestException(String(e?.message ?? e)); }
      const ws = String(input?.workspaceId ?? input?.workspace_id ?? '').trim();
      if (ws && principal.surface === 'user') this.assertWorkspaceMember(principal.id, ws);
    }
  }

  private writeMemoryFromConfirmation(principal: AssistantPrincipal, runId: string, body: any) {
    if (principal.surface !== 'user') return;
    for (const input of this.memoryInputsFromBody(body)) {
      const out = this.createMemory(principal, input, 'confirmation');
      this.emitEvent(principal, runId, 'memory.written', {
        memoryId: out.memory.id, scope: out.memory.scope, key: out.memory.key, source: 'confirmation',
      });
    }
  }

  listSubagents(principal: AssistantPrincipal) {
    if (principal.surface !== 'user') throw new ForbiddenException('专家仅用户端');
    return { subagents: ASSISTANT_SUBAGENTS };
  }

  /* ---------------- run / plan / 报价 / 预算 / 澄清 ---------------- */

  /** 确认卡 steps 摘要（前端契约：title/steps/credits/budget/params） */
  private stepSummaries(steps: { tool: string; args?: any; credits?: number }[]) {
    return steps.map((s, idx) => {
      const tool = toolFor('user', s.tool) ?? toolFor('admin', s.tool);
      return {
        idx,
        tool: s.tool,
        title: tool?.title ?? s.tool,
        risk: tool?.risk ?? 'read',
        confirmRequired: tool?.confirmRequired ?? false,
        credits: Number(s.credits ?? 0),
        params: summarizeParams(s.args ?? {}),
      };
    });
  }

  private confirmationPayload(
    run: any,
    pricedSteps: { tool: string; args?: any; credits?: number }[],
    extra: Record<string, any> = {},
  ) {
    const totalCredits = pricedSteps.reduce((sum, s) => sum + Number(s.credits ?? 0), 0);
    const { params: extraParams, ...restExtra } = extra;
    return {
      title: extra.title ?? '',
      steps: this.stepSummaries(pricedSteps),
      credits: { total: totalCredits, totalCredits },
      totalCredits,
      budget: {
        approved: run?.budget_credits ?? null,
        totalCredits,
        spentCredits: extra.spentCredits ?? 0,
        projectedCredits: extra.projectedCredits ?? totalCredits,
      },
      ...restExtra,
      params: {
        goal: run?.goal ?? '',
        mode: run?.mode ?? 'companion',
        workspaceId: run?.workspace_id ?? '',
        ...(extraParams ?? {}),
      },
    };
  }

  /* ---------------- P1 发布预授权存取（仅本 run） ---------------- */

  private parsePublishPreauth(run: any): PublishPreauth | null {
    const raw = run?.publish_preauth_json;
    if (!raw) return null;
    const parsed = safeJson(raw);
    return parsed && parsed.runId ? parsed as PublishPreauth : null;
  }

  private publishPreauthSummary(preauth: PublishPreauth | null) {
    if (!preauth) return null;
    return {
      platforms: preauth.platforms, accountIds: preauth.accountIds,
      windowStart: preauth.windowStart, windowEnd: preauth.windowEnd,
      grantedAt: preauth.grantedAt, scope: 'this_run_only',
    };
  }

  /** 校验并落库预授权（null=清除/不预授权）；审计事件记录授权与清除 */
  private storePublishPreauth(
    principal: AssistantPrincipal, runId: string, input: unknown, via: string,
  ): PublishPreauth | null {
    if (principal.surface !== 'user') {
      throw new BadRequestException('管理端高风险永不预授权，不支持 publishPreauth');
    }
    let preauth: PublishPreauth | null;
    try { preauth = normalizePublishPreauth(input, runId, principal.id); }
    catch (e: any) { throw new BadRequestException(String(e?.message ?? e)); }
    this.db.run('UPDATE assistant_runs SET publish_preauth_json=?,updated_at=? WHERE id=?',
      preauth ? JSON.stringify(preauth) : '', now(), runId);
    this.emitEvent(principal, runId, preauth ? 'publish.preauth_granted' : 'publish.preauth_cleared', {
      via, ...(this.publishPreauthSummary(preauth) ?? {}),
    });
    return preauth;
  }

  /** 后端重算某 publish 步骤的预授权判定（前端自报不算数） */
  private publishDecisionForStep(run: any, args: Record<string, any>) {
    const preauth = this.parsePublishPreauth(run);
    const eff = effectivePublishArgs(args ?? {}, preauth);
    const decision = publishPreauthDecision({
      preauth, runId: String(run?.id ?? ''),
      platforms: eff.platforms, accountIds: eff.accountIds, scheduledAt: eff.scheduledAt,
    });
    return { preauth, eff, decision };
  }

  /**
   * 建委托 run。修预算自授：请求体 budget_credits 只作期望上限核对，
   * 自动连跑（semi/full/one_shot）必须命中服务端授权策略或内部已批准入口
   * （opts.server_authorized 只能由服务端代码传，HTTP 层不透传），
   * 否则预算未批准、发确认卡。陪跑逐阶段确认，预算卡批准后才连跑读步。
   */
  async createRun(
    principal: AssistantPrincipal, body: any = {},
    opts: { server_authorized?: boolean; budget_cap_credits?: number } = {},
  ) {
    this.ensureTables();
    const workspaceId = principal.surface === 'user'
      ? String(body?.workspace_id ?? body?.workspaceId ?? '') : '';
    if (workspaceId) this.assertWorkspaceMember(principal.id, workspaceId);
    const autonomyLevel: AutonomyLevel = principal.surface === 'user'
      ? normalizeAutonomyLevel(body?.autonomy_level ?? body?.autonomyLevel, body?.mode)
      : 'companion';
    const mode = modeForAutonomy(autonomyLevel);
    const source = ['manual', 'schedule', 'event', 'goal', 'batch', 'api'].includes(String(body?.source ?? ''))
      ? String(body.source) : 'manual';
    const threadId = String(body?.thread_id ?? body?.threadId ?? body?.content_id ?? '').trim();
    if (threadId && workspaceId && this.tableExists('content_threads')) {
      const th: any = this.db.get(
        'SELECT id FROM content_threads WHERE id=? AND workspace_id=?', threadId, workspaceId);
      if (!th) throw new BadRequestException('thread_id 不属于当前工作台');
    }
    // 全局暂停：停定时与主动行为；用户手动委托仍可建（确认卡把关）
    if (principal.surface === 'user' && source !== 'manual' && source !== 'api'
      && this.agentPaused(principal.id)) {
      throw new ForbiddenException('我的 Agent 已全局暂停，定时/主动委托未启动');
    }
    const rawGoal = String(body?.goal ?? body?.message ?? body?.title ?? '').trim();
    const stepsInputRaw: PlanStepInput[] = Array.isArray(body?.steps) && body.steps.length
      ? body.steps.map((s: any) => ({ tool: String(s?.tool ?? ''), args: s?.args ?? {} }))
      : principal.surface === 'user'
        ? defaultCompanionPlan(rawGoal)
        : [{ tool: 'admin.inspect', args: {} }];
    // 工具合法性先校验（表外/跨 surface 直接拒绝，不进澄清）；缺参走澄清合并
    for (const s of stepsInputRaw) {
      if (!toolFor(principal.surface, s.tool)) {
        throw new BadRequestException(`工具不在 ${principal.surface} 注册表内或越权：${s.tool}`);
      }
    }
    for (const s of stepsInputRaw) {
      if (s.tool.startsWith('expert.')) {
        const violation = expertToolViolation((s.args ?? {}) as Record<string, unknown>);
        if (violation) throw new BadRequestException(violation);
      }
    }
    // 发布预授权默认不勾选：未传即无；传了先校验（runId 落库时绑定本 run，跨 run 无效）
    if (body?.publishPreauth !== undefined && body?.publishPreauth !== null
      && principal.surface !== 'user') {
      throw new BadRequestException('管理端高风险永不预授权，不支持 publishPreauth');
    }
    if (body?.publishPreauth !== undefined && body?.publishPreauth !== null) {
      try { normalizePublishPreauth(body.publishPreauth, 'pending', principal.id); }
      catch (e: any) { throw new BadRequestException(String(e?.message ?? e)); }
    }
    const normalized = normalizePlanSlots(rawGoal, stepsInputRaw);
    const goal = normalized.goal;
    const stepsInput = normalized.steps;
    const workspaces = principal.surface === 'user' ? this.userWorkspaces(principal.id) : [];
    const questions = detectClarification({
      surface: principal.surface, goal, steps: stepsInput, workspaceId, workspaces,
    });
    const requestedBudget = (body?.budget_credits ?? body?.budgetCredits) === undefined
      || (body?.budget_credits ?? body?.budgetCredits) === null
      ? null : Math.max(0, Math.floor(Number(body?.budget_credits ?? body?.budgetCredits) || 0));
    const member = principal.surface === 'user' ? this.memberOf(principal.id) : false;

    // 澄清优先：缺关键槽位时先建 run（awaiting_clarify）+ 一张合并澄清卡，
    // 暂定报价按可报价部分估算（缺参步骤按 0 占位，回答后重新报价，不作扣费依据）。
    let pricedSteps: { tool: string; args?: any; credits: number; risk: string }[];
    let totalCredits: number;
    if (questions.length) {
      pricedSteps = stepsInput.map((s) => {
        const single = pricePlan(principal.surface, [s], member);
        return {
          tool: s.tool, args: s.args ?? {},
          credits: single.ok ? single.steps[0].credits : 0,
          risk: toolFor(principal.surface, s.tool)?.risk ?? 'read',
        };
      });
      totalCredits = pricedSteps.reduce((sum, s) => sum + s.credits, 0);
    } else {
      if (!goal && principal.surface === 'admin' && !stepsInput.length) {
        throw new BadRequestException('goal 必填');
      }
      const priced = pricePlan(principal.surface, stepsInput, member);
      if (!priced.ok) throw new BadRequestException(priced.error);
      pricedSteps = priced.steps;
      totalCredits = priced.totalCredits;
    }
    // 服务端授权判定（预算自授修复）：自动连跑需授权命中单 run/单日封顶
    let budget: number | null = null;
    let authorizationId = '';
    let authorizationReason = 'awaiting_budget_approval';
    if (principal.surface === 'admin') {
      budget = requestedBudget; // 管理端只读/退分确认卡把关，高风险永不预授权
      authorizationReason = 'admin_confirmation_gated';
    } else if (opts.server_authorized) {
      const cap = opts.budget_cap_credits !== undefined
        ? Math.max(0, Math.floor(opts.budget_cap_credits))
        : (requestedBudget ?? totalCredits);
      if (totalCredits <= cap) {
        budget = cap;
        authorizationReason = 'server_internal_approved';
      } else authorizationReason = 'server_cap_exceeded';
    } else if (autonomyLevel !== 'companion' || totalCredits === 0) {
      const decision = authorizationDecision({
        rules: this.listAuthorizations(principal.id),
        action_type: 'run_pipeline', total_credits: totalCredits,
        spent_today_credits: this.spentTodayCredits(principal.id),
        autonomy_level: autonomyLevel === 'companion' ? 'semi_auto' : autonomyLevel,
      });
      if (decision.allowed) {
        budget = Math.min(
          decision.budget_cap_credits ?? totalCredits,
          requestedBudget ?? Number.MAX_SAFE_INTEGER,
        );
        if (budget < totalCredits) { budget = null; authorizationReason = 'requested_budget_below_quote'; }
        else {
          authorizationId = decision.rule_id ?? '';
          authorizationReason = decision.reason;
        }
      } else authorizationReason = decision.reason;
      // 0 积分只读计划无需预算批准即可跑（不花钱、不对外）
      if (budget === null && totalCredits === 0) {
        budget = 0; authorizationReason = 'zero_credit_read_only';
      }
    }
    const gate = budgetGate(totalCredits, budget);
    const conversationId = uid();
    const runId = uid();
    const status = questions.length
      ? 'awaiting_clarify'
      : gate.allowed ? 'running' : 'awaiting_approval';
    // 只有一个工作台时直接落到 run，执行时不再猜
    const effectiveWorkspaceId = workspaceId
      || (principal.surface === 'user' && workspaces.length === 1 ? workspaces[0].id : '');
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO assistant_conversations (id,surface,owner_id,workspace_id,title,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        conversationId, principal.surface, principal.id, effectiveWorkspaceId,
        (goal || '待澄清').slice(0, 80), now(), now());
      this.db.run(
        `INSERT INTO assistant_runs
           (id,conversation_id,surface,owner_id,workspace_id,goal,mode,status,budget_credits,total_credits,
            thread_id,source,autonomy_level,spent_credits,plan_source,authorization_id,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        runId, conversationId, principal.surface, principal.id, effectiveWorkspaceId, goal, mode,
        status, budget, totalCredits, threadId, source, autonomyLevel, 0,
        String(body?.plan_source ?? body?.planSource ?? ''), authorizationId, now(), now());
      pricedSteps.forEach((s, idx) => {
        const tool = toolFor(principal.surface, s.tool);
        this.db.run(
          `INSERT INTO assistant_steps
             (id,run_id,idx,tool,args_json,args_hash,risk,credits,status,idempotency_key,tool_kind,attempt,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          uid(), runId, idx, s.tool, JSON.stringify(s.args ?? {}), hash(s.args),
          s.risk, s.credits, 'pending', `${runId}:${idx}:${s.tool}`,
          tool ? toolKindOf(tool) : 'server', 1, now(), now());
      });
    });
    this.emitEvent(principal, runId, 'run.started', {
      goal, mode, autonomy_level: autonomyLevel, source, thread_id: threadId,
      plan_source: String(body?.plan_source ?? body?.planSource ?? ''),
      totalCredits, budget, authorization_reason: authorizationReason,
      authorization_id: authorizationId || null,
    });
    const publishPreauth = body?.publishPreauth !== undefined && body?.publishPreauth !== null
      ? this.storePublishPreauth(principal, runId, body.publishPreauth, 'run_create')
      : null;
    const runRow: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId);
    let confirmation: any = null;
    if (questions.length) {
      confirmation = this.createConfirmation(principal, runId, 'clarification',
        '先确认几个关键信息，确认后我再继续',
        this.confirmationPayload(runRow, pricedSteps, {
          title: '先确认几个关键信息，确认后我再继续',
          kind: 'clarification',
          questions,
          publishPreauth: this.publishPreauthSummary(publishPreauth),
        }));
      this.emitEvent(principal, runId, 'clarification.requested', {
        confirmationId: confirmation.id, questions: questions.map((q) => q.key),
      });
    } else if (!gate.allowed) {
      confirmation = this.createConfirmation(principal, runId, 'budget_approval',
        `批准整单计划与预算上限 ${totalCredits} 积分？`,
        this.confirmationPayload(runRow, pricedSteps, {
          title: `批准整单计划与预算上限 ${totalCredits} 积分？`,
          kind: 'budget_approval',
          reason: gate.reason,
          publishPreauth: this.publishPreauthSummary(publishPreauth),
          publishPreauthDefault: false,
        }));
    } else {
      this.kickAdvance(principal, runId);
    }
    const balRow: any = principal.surface === 'user'
      ? this.db.get('SELECT credits FROM balances WHERE user_id=?', principal.id) : null;
    return {
      run: await this.getRun(principal, runId),
      quote: { totalCredits, total_credits: totalCredits, steps: pricedSteps },
      autonomy_level: autonomyLevel,
      authorization: { reason: authorizationReason, authorization_id: authorizationId || null },
      balance_credits: balRow ? Number(balRow.credits ?? 0) : null,
      insufficient_credits: balRow ? Number(balRow.credits ?? 0) < totalCredits : false,
      publishPreauth: this.publishPreauthSummary(publishPreauth),
      confirmation: confirmation ? this.presentConfirmation(confirmation) : null,
    };
  }

  private createConfirmation(principal: AssistantPrincipal, runId: string, type: string, title: string, payload: any) {
    const id = uid();
    const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    this.db.run(
      `INSERT INTO assistant_confirmations (id,run_id,surface,owner_id,type,title,payload_json,args_hash,status,version,expires_at,created_at)
       VALUES (?,?,?,?,?,?,?,?, 'pending',1,?,?)`,
      id, runId, principal.surface, principal.id, type, title,
      JSON.stringify(payload ?? {}), hash(payload), expires, now());
    this.emitEvent(principal, runId, 'approval.requested', { confirmationId: id, type, title });
    if (principal.surface === 'user') {
      this.addInboxItem({
        owner_id: principal.id, type: type === 'clarification' ? 'clarification' : 'confirmation',
        title, reason: '需要你确认后 Agent 才能继续',
        target_type: 'confirmation', target_id: id, run_id: runId,
        action: { decide: 'approve_or_reject', confirmation_type: type },
        quote_credits: Number(payload?.totalCredits ?? payload?.credits?.total ?? 0),
        dedupe_key: `confirmation:${id}`,
      });
    }
    return this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', id);
  }

  private presentConfirmation(c: any) {
    if (!c) return c;
    return { ...c, payload: safeJson(c.payload_json) };
  }

  /** 作废同 run 旧的待处理卡（预算重报/步骤已执行时防旧卡误触发） */
  private expirePendingConfirmations(runId: string, type: string, stepId?: string) {
    const rows = this.db.all<any>(
      "SELECT * FROM assistant_confirmations WHERE run_id=? AND type=? AND status='pending'", runId, type);
    for (const row of rows) {
      if (stepId && safeJson(row.payload_json)?.stepId !== stepId) continue;
      this.db.run(
        "UPDATE assistant_confirmations SET status='expired',version=version+1 WHERE id=? AND status='pending'", row.id);
    }
  }

  private pendingStepConfirmation(runId: string, stepId: string): any {
    const rows = this.db.all<any>(
      "SELECT * FROM assistant_confirmations WHERE run_id=? AND type='step_confirmation' AND status='pending'", runId);
    return rows.find((r) => safeJson(r.payload_json)?.stepId === stepId) ?? null;
  }

  /** 确认卡决定：CAS 先到先得，多端只有一个赢家能触发执行 */
  async decideConfirmation(principal: AssistantPrincipal, confirmationId: string, body: any = {}) {
    this.ensureTables();
    const c: any = this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', confirmationId);
    if (!c) throw new NotFoundException('确认卡不存在');
    if (c.surface !== principal.surface || c.owner_id !== principal.id) {
      throw new ForbiddenException('确认卡不属于当前身份');
    }
    // 澄清卡走回答接口语义（decide 带 answers 时等价于 answer）
    if (c.type === 'clarification') {
      if (body?.answers && typeof body.answers === 'object') {
        return this.answerClarification(principal, confirmationId, body);
      }
      if (body?.approved === false) {
        const res: any = this.db.run(
          `UPDATE assistant_confirmations SET status='rejected',decided_by=?,decided_at=?,version=version+1
           WHERE id=? AND status='pending' AND version=?`,
          principal.id, now(), confirmationId, Number(body?.version ?? c.version));
        if (!res?.changes) return { ok: false, alreadyDecided: true, confirmation: this.presentConfirmation(this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', confirmationId)) };
        this.db.run("UPDATE assistant_runs SET status='cancelled',cancelled_at=?,updated_at=? WHERE id=?", now(), now(), c.run_id);
        this.emitEvent(principal, c.run_id, 'run.cancelled', { reason: 'clarification_rejected' });
        return { ok: true, run: await this.getRun(principal, c.run_id) };
      }
      throw new BadRequestException('澄清卡请通过 answers 回答（POST confirmations/:id/answer）');
    }
    if (c.expires_at && c.expires_at <= now()) throw new BadRequestException('确认卡已过期');
    const approved = body?.approved === true;
    // 计划批准可带本次发布预授权 / 确认卡记忆：消费卡之前先校验，非法不消费
    if (approved && body?.publishPreauth !== undefined) {
      if (principal.surface !== 'user') throw new BadRequestException('管理端高风险永不预授权，不支持 publishPreauth');
      if (c.type !== 'budget_approval') throw new BadRequestException('publishPreauth 只能在计划批准（budget_approval）时授予');
      if (body.publishPreauth !== null) {
        try { normalizePublishPreauth(body.publishPreauth, c.run_id, principal.id); }
        catch (e: any) { throw new BadRequestException(String(e?.message ?? e)); }
      }
    }
    if (approved) this.validateMemoryInputs(principal, body);
    const version = Number(body?.version ?? c.version);
    const res: any = this.db.run(
      `UPDATE assistant_confirmations SET status=?,decided_by=?,decided_at=?,version=version+1
       WHERE id=? AND status='pending' AND version=?`,
      approved ? 'approved' : 'rejected', principal.id, now(), confirmationId, version);
    if (!res?.changes) {
      return { ok: false, alreadyDecided: true, confirmation: this.presentConfirmation(this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', confirmationId)) };
    }
    const payload = safeJson(c.payload_json);
    this.emitEvent(principal, c.run_id, 'approval.decided', { confirmationId, approved, type: c.type });
    try {
      this.db.run(
        `UPDATE assistant_inbox_items SET status='handled',decided_by=?,decided_at=?,updated_at=?
         WHERE target_type='confirmation' AND target_id=? AND status='pending'`,
        principal.id, now(), now(), confirmationId);
    } catch { /* 收件箱同步失败不阻断 */ }
    if (approved) this.writeMemoryFromConfirmation(principal, c.run_id, body);
    if (c.type === 'budget_approval') {
      if (approved) {
        const budget = Math.max(0, Math.floor(Number(body?.budgetCredits ?? payload?.totalCredits ?? payload?.credits?.total ?? 0)));
        const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', c.run_id);
        const gate = budgetGate(Number(run?.total_credits ?? 0), budget);
        if (!gate.allowed) {
          this.db.run("UPDATE assistant_runs SET status='awaiting_approval',budget_credits=?,updated_at=? WHERE id=?", budget, now(), c.run_id);
          this.emitEvent(principal, c.run_id, 'budget.exceeded', { totalCredits: run?.total_credits, budget });
          return { ok: true, paused: 'budget_exceeded', run: await this.getRun(principal, c.run_id) };
        }
        this.db.run("UPDATE assistant_runs SET status='running',budget_credits=?,updated_at=? WHERE id=?", budget, now(), c.run_id);
        // 计划批准时授予/清除本次预授权（未传 = 保持 run 创建时的状态，默认无）
        if (body?.publishPreauth !== undefined) {
          this.storePublishPreauth(principal, c.run_id, body.publishPreauth, 'plan_approval');
        }
        this.kickAdvance(principal, c.run_id);
      } else {
        this.db.run("UPDATE assistant_runs SET status='cancelled',cancelled_at=?,updated_at=? WHERE id=?", now(), now(), c.run_id);
        this.db.run("UPDATE assistant_steps SET status='skipped',updated_at=? WHERE run_id=? AND status IN ('pending','awaiting_confirmation')", now(), c.run_id);
      }
    }
    if (c.type === 'step_confirmation') {
      const stepId = String(payload?.stepId ?? '');
      if (stepId) {
        await this.confirmStepInternal(principal, c.run_id, stepId, approved, { fromConfirmation: true });
      }
    }
    if (c.type === 'memory_candidate' && approved) {
      const stepArgs = payload?.params?.step ?? {};
      const mem = this.createMemory(principal, {
        key: stepArgs.key || payload?.key, value: stepArgs.value ?? payload?.value,
        content: stepArgs.content ?? payload?.content, layer: stepArgs.layer ?? 'preference',
        scope: stepArgs.scope ?? 'preference', source: 'confirmation',
      }, 'confirmation');
      return { ok: true, memory: mem.memory, run: await this.getRun(principal, c.run_id) };
    }
    if (['config_change', 'plugin_invocation'].includes(c.type)) {
      // 提议批准只记录决定，宿主页面执行；不直写配置/不执行插件代码
      this.emitEvent(principal, c.run_id, 'proposal.decided', {
        confirmationId, type: c.type, approved, executed: false,
      });
      return {
        ok: true, executed: false,
        note: approved ? '提议已批准，请在宿主页面完成执行' : '提议已拒绝，未执行',
        run: await this.getRun(principal, c.run_id),
      };
    }
    if (c.type === 'refund_execute' && approved) {
      const result = this.executeRefund(principal, String(payload?.proposalId ?? ''));
      return { ok: true, refund: result, run: await this.getRun(principal, c.run_id) };
    }
    return { ok: true, run: await this.getRun(principal, c.run_id) };
  }

  /**
   * 回答澄清卡：CAS 先到先得，答案回填计划参数后重新报价，
   * 预算已批准且在预算内直接推进，否则发预算确认卡。
   */
  async answerClarification(principal: AssistantPrincipal, confirmationId: string, body: any = {}) {
    this.ensureTables();
    const c: any = this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', confirmationId);
    if (!c) throw new NotFoundException('确认卡不存在');
    if (c.type !== 'clarification') throw new BadRequestException('该确认卡不是澄清卡');
    if (c.surface !== principal.surface || c.owner_id !== principal.id) {
      throw new ForbiddenException('确认卡不属于当前身份');
    }
    if (c.expires_at && c.expires_at <= now()) throw new BadRequestException('确认卡已过期');
    const payload = safeJson(c.payload_json);
    const questions: ClarificationQuestion[] = Array.isArray(payload?.questions) ? payload.questions : [];
    const answers: Record<string, unknown> = (body?.answers && typeof body.answers === 'object')
      ? body.answers : {};
    const invalid = validateClarificationAnswers(questions, answers);
    if (invalid) throw new BadRequestException(invalid);
    this.validateMemoryInputs(principal, body);
    const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', c.run_id);
    if (!run) throw new NotFoundException('run 不存在');
    if (run.status === 'cancelled') throw new BadRequestException('run 已取消');
    const steps = this.db.all<any>('SELECT * FROM assistant_steps WHERE run_id=? ORDER BY idx', c.run_id);
    const applied = applyClarificationAnswers(
      run.goal ?? '',
      steps.map((s) => ({ tool: s.tool, args: safeJson(s.args_json) })),
      answers,
    );
    const workspaceId = applied.workspaceId ?? run.workspace_id ?? '';
    if (workspaceId && principal.surface === 'user') this.assertWorkspaceMember(principal.id, workspaceId);
    // 回填后仍缺关键槽位则不消费确认卡，让用户改答案
    const stillMissing = detectClarification({
      surface: principal.surface,
      goal: applied.goal,
      steps: applied.steps,
      workspaceId,
      workspaces: principal.surface === 'user' ? this.userWorkspaces(principal.id) : [],
    });
    if (stillMissing.length) {
      throw new BadRequestException(`还缺少：${stillMissing.map((q) => q.question).join('；')}`);
    }
    const member = principal.surface === 'user' ? this.memberOf(principal.id) : false;
    const priced = pricePlan(principal.surface, applied.steps, member);
    if (!priced.ok) throw new BadRequestException(priced.error);
    const version = Number(body?.version ?? c.version);
    const mergedPayload = { ...payload, answers };
    const res: any = this.db.run(
      `UPDATE assistant_confirmations SET status='approved',payload_json=?,decided_by=?,decided_at=?,version=version+1
       WHERE id=? AND status='pending' AND version=?`,
      JSON.stringify(mergedPayload), principal.id, now(), confirmationId, version);
    if (!res?.changes) {
      return { ok: false, alreadyDecided: true, confirmation: this.presentConfirmation(this.db.get('SELECT * FROM assistant_confirmations WHERE id=?', confirmationId)) };
    }
    this.db.tx(() => {
      priced.steps.forEach((s, idx) => {
        this.db.run(
          'UPDATE assistant_steps SET args_json=?,args_hash=?,credits=?,updated_at=? WHERE run_id=? AND idx=?',
          JSON.stringify(s.args ?? {}), hash(s.args), s.credits, now(), c.run_id, idx);
      });
      this.db.run(
        'UPDATE assistant_runs SET goal=?,workspace_id=?,total_credits=?,status=?,updated_at=? WHERE id=?',
        applied.goal, workspaceId, priced.totalCredits, 'running', now(), c.run_id);
    });
    this.writeMemoryFromConfirmation(principal, c.run_id, body);
    this.emitEvent(principal, c.run_id, 'clarification.answered', {
      confirmationId, answers: summarizeParams(answers as any), totalCredits: priced.totalCredits,
    });
    const gate = budgetGate(priced.totalCredits, run.budget_credits);
    let confirmation: any = null;
    if (!gate.allowed) {
      this.db.run("UPDATE assistant_runs SET status='awaiting_approval',updated_at=? WHERE id=?", now(), c.run_id);
      const runRow: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', c.run_id);
      confirmation = this.createConfirmation(principal, c.run_id, 'budget_approval',
        `批准整单计划与预算上限 ${priced.totalCredits} 积分？`,
        this.confirmationPayload(runRow, priced.steps, {
          title: `批准整单计划与预算上限 ${priced.totalCredits} 积分？`,
          kind: 'budget_approval',
          reason: gate.reason,
        }));
    } else {
      this.kickAdvance(principal, c.run_id);
    }
    return {
      ok: true,
      run: await this.getRun(principal, c.run_id),
      quote: { totalCredits: priced.totalCredits, steps: priced.steps },
      confirmation: confirmation ? this.presentConfirmation(confirmation) : null,
    };
  }

  /* ---------------- 推进状态机（陪跑确认 / 一步到位自动 / 精确唤醒后推进） ---------------- */

  spentCredits(runId: string): number {
    const steps = this.db.all<any>(
      "SELECT credits,result_json FROM assistant_steps WHERE run_id=? AND status IN ('succeeded','waiting_external','running')",
      runId);
    return steps.reduce((sum, s) => {
      const actual = safeJson(s.result_json)?.actualCredits;
      return sum + (Number.isFinite(Number(actual)) && actual !== undefined ? Number(actual) : Number(s.credits ?? 0));
    }, 0);
  }

  /**
   * 顺序推进：read 步骤自动执行；写步骤 companion 停在确认卡，
   * one_shot 在整单预算已批准且预算内自动连续执行；异步步骤停在
   * waiting_external，终态精确唤醒后再调用本方法推进下一步。
   * confirmedStepId 表示用户刚确认的这一步（陪跑单步确认），只放行该步。
   */
  /** 后台推进：委托/批准立即返回，流水线后台连跑（多流水线并发，进度走 socket/轮询/收件箱） */
  kickAdvance(principal: AssistantPrincipal, runId: string, confirmedStepId?: string) {
    void this.advanceRun(principal, runId, confirmedStepId).catch((e: any) => {
      try { this.emitEvent(principal, runId, 'run.advance_error', { error: String(e?.message ?? e) }); } catch { /* ignore */ }
    });
  }

  async advanceRun(principal: AssistantPrincipal, runId: string, confirmedStepId?: string) {
    const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId);
    if (!run || ['cancelled', 'completed', 'awaiting_clarify', 'paused'].includes(run.status)) return;
    const steps = this.db.all<any>('SELECT * FROM assistant_steps WHERE run_id=? ORDER BY idx', runId);
    for (const step of steps) {
      if (['succeeded', 'skipped'].includes(step.status)) continue;
      if (step.status === 'awaiting_client') {
        this.db.run("UPDATE assistant_runs SET status='awaiting_client',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
          step.idx, now(), runId);
        return;
      }
      if (step.status === 'waiting_external' || step.status === 'running') {
        this.db.run("UPDATE assistant_runs SET status='waiting_external',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
          step.idx, now(), runId);
        return;
      }
      if (step.status === 'failed_final') {
        // 采集步失败可降级续跑（存量失败单也救回），其余步失败才整单 failed
        const degraded = this.degradeTopicsStep(
          principal, run, step, safeJson(step.result_json),
          String(safeJson(step.result_json)?.error ?? '选题采集失败'));
        if (degraded === 'degraded') continue;
        if (degraded === 'waiting') return;
        this.db.run("UPDATE assistant_runs SET status='failed',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
          step.idx, now(), runId);
        return;
      }
      // pending / awaiting_confirmation：只处理顺序上的第一个未完成步骤
      const args = safeJson(step.args_json);
      const v = validateToolCall(principal.surface, step.tool, args);
      if (v.ok === false) {
        this.failStep(principal, run, step, v.error, false);
        return;
      }
      const budgetApproved = run.budget_credits !== null && run.budget_credits !== undefined;
      const gate = budgetGate(Number(run.total_credits ?? 0), run.budget_credits);
      // 发布判定后端重算：预授权仅本 run 全匹配才免二次确认，其余停卡
      const freshRun: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId) ?? run;
      const publishCheck = step.tool === 'user.publish'
        ? this.publishDecisionForStep(freshRun, args) : null;
      let decision = autoExecuteDecision({
        mode: run.mode, tool: v.tool, budgetApproved, withinBudget: gate.allowed, args,
        publishPreauth: publishCheck?.decision,
      });
      // 自主三级后端强制：半自动单步超阈值停卡；全局暂停停自动连跑（手动确认仍可）
      const autonomy = normalizeAutonomyLevel(run.autonomy_level, run.mode);
      if (decision.auto && v.tool.confirmRequired) {
        const threshold = Math.max(0, Math.floor(this.cfgNumber(
          'agent.semi_auto_step_threshold_credits', 20)));
        const stopCheck = stepNeedsConfirmation({
          autonomy_level: autonomy, tool: step.tool, risk: v.tool.risk,
          credits: Number(step.credits ?? 0), semi_auto_threshold_credits: threshold,
        });
        if (stopCheck.stop && !(step.tool === 'user.publish' && publishCheck?.decision?.allowed)) {
          decision = { auto: false, reason: stopCheck.reason };
        }
        if (principal.surface === 'user' && confirmedStepId !== step.id
          && this.agentPaused(principal.id) && String(run.source ?? 'manual') !== 'manual') {
          decision = { auto: false, reason: 'agent_paused' };
        }
      }
      const userConfirmedThis = confirmedStepId === step.id;
      if (!decision.auto && !userConfirmedThis) {
        // publish 本身 0 积分：无预授权直接停发布确认卡，不先卡预算卡
        if (step.tool !== 'user.publish' && (!budgetApproved || !gate.allowed)) {
          await this.pauseForBudget(principal, run, step, Number(run.total_credits ?? 0));
          return;
        }
        // companion 逐阶段确认 / 高风险确认：落步骤确认卡（去重）
        this.db.run(
          "UPDATE assistant_steps SET status='awaiting_confirmation',updated_at=? WHERE id=? AND status='pending'",
          now(), step.id);
        this.db.run(
          "UPDATE assistant_runs SET status='awaiting_step_confirmation',current_step=?,updated_at=? WHERE id=?",
          step.idx, now(), runId);
        const isNewConfirmation = !this.pendingStepConfirmation(runId, step.id);
        if (isNewConfirmation) {
          const allSteps = this.db.all<any>('SELECT * FROM assistant_steps WHERE run_id=? ORDER BY idx', runId);
          this.createConfirmation(principal, runId, 'step_confirmation',
            `确认执行「${v.tool.title}」？本步约 ${step.credits} 积分`,
            this.confirmationPayload(run, allSteps.map((s) => ({
              tool: s.tool, args: safeJson(s.args_json), credits: s.credits,
            })), {
              title: `确认执行「${v.tool.title}」？本步约 ${step.credits} 积分`,
              kind: 'step_confirmation',
              stepId: step.id,
              tool: step.tool,
              credits: { step: Number(step.credits ?? 0), total: Number(run.total_credits ?? 0), totalCredits: Number(run.total_credits ?? 0) },
              spentCredits: this.spentCredits(runId),
              params: { step: summarizeParams(args) },
              ...(publishCheck ? {
                publish: {
                  platforms: publishCheck.eff.platforms,
                  accountIds: publishCheck.eff.accountIds,
                  scheduledAt: publishCheck.eff.scheduledAt || null,
                  preauth: this.publishPreauthSummary(publishCheck.preauth),
                  preauthReason: publishCheck.decision.reason,
                  requiresConfirmation: true,
                },
              } : {}),
            }));
          if (publishCheck) {
            this.emitEvent(principal, runId, 'publish.preauth_not_matched', {
              stepId: step.id, reason: publishCheck.decision.reason,
              platforms: publishCheck.eff.platforms, accountIds: publishCheck.eff.accountIds,
            });
          }
        }
        this.emitEvent(principal, runId, 'step.awaiting_confirmation', {
          stepId: step.id, tool: step.tool, credits: step.credits, reason: decision.reason,
        });
        return;
      }
      const outcome = await this.executeStep(principal, freshRun, step, { userConfirmed: userConfirmedThis });
      if (outcome === 'waiting' || outcome === 'paused' || outcome === 'failed') return;
      // succeeded：继续顺序推进下一步（one_shot 连续执行，companion 在下一步确认处停）
      const fresh: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId);
      if (!fresh || fresh.status === 'cancelled') return;
      run.budget_credits = fresh.budget_credits;
      run.total_credits = fresh.total_credits;
      run.status = fresh.status;
    }
    const left = this.countSafe(
      "SELECT COUNT(*) AS n FROM assistant_steps WHERE run_id=? AND status IN ('pending','awaiting_confirmation','running','waiting_external')", runId);
    const failed = this.countSafe(
      "SELECT COUNT(*) AS n FROM assistant_steps WHERE run_id=? AND status='failed_final'", runId);
    if (!left && !failed) {
      const spent = this.spentCredits(runId);
      // 验收闸门：步骤全终态不等于完成，产物不全不报完成
      const verifySteps = this.db.all<any>(
        'SELECT tool,status,result_json FROM assistant_steps WHERE run_id=? ORDER BY idx', runId)
        .map((x) => ({ tool: x.tool, status: x.status, result: safeJson(x.result_json) }));
      const verification = verifyRunOutcome(verifySteps);
      if (!verification.ok) {
        this.db.run("UPDATE assistant_runs SET status='failed',spent_credits=?,updated_at=? WHERE id=? AND status<>'cancelled'",
          spent, now(), runId);
        this.emitEvent(principal, runId, 'run.verification_failed', {
          spentCredits: spent, spent_credits: spent, verification,
        });
        if (principal.surface === 'user') {
          this.addInboxItem({
            owner_id: principal.id, workspace_id: run.workspace_id ?? '',
            type: 'task_failed', title: `委托验收未通过：${String(run.goal ?? '').slice(0, 60)}`,
            reason: `缺：${verification.missing.join('、')}；实际花费 ${spent} 积分，可重试`,
            target_type: 'run', target_id: runId, run_id: runId,
            action: { open: 'task' }, quote_credits: spent,
            dedupe_key: `run_verification_failed:${runId}`,
          });
        }
        return;
      }
      const res: any = this.db.run(
        "UPDATE assistant_runs SET status='completed',spent_credits=?,updated_at=? WHERE id=? AND status<>'cancelled'",
        spent, now(), runId);
      if (res?.changes) {
        this.emitEvent(principal, runId, 'run.completed', {
          spentCredits: spent, spent_credits: spent,
          outcome_level: verification.level, verification,
        });
        if (principal.surface === 'user') {
          this.addInboxItem({
            owner_id: principal.id, workspace_id: run.workspace_id ?? '',
            type: 'task_completed',
            title: verification.level === 'full'
              ? `委托已验收完成：${String(run.goal ?? '').slice(0, 60)}`
              : `委托已完成（${verification.level === 'degraded' ? '有降级' : '部分/跳过'}）：${String(run.goal ?? '').slice(0, 60)}`,
            reason: `实际花费 ${spent} 积分，产物可点开检查，发布前等你确认`,
            target_type: 'run', target_id: runId, run_id: runId,
            action: { open: 'task' }, quote_credits: spent,
            dedupe_key: `run_completed:${runId}`,
          });
        }
      }
    } else if (!left && failed) {
      this.db.run("UPDATE assistant_runs SET status='failed',updated_at=? WHERE id=? AND status<>'cancelled'", now(), runId);
    }
  }

  /** 超预算暂停：作废旧预算卡，发新卡（投影总额=已花+本步实际报价+剩余计划价） */
  private async pauseForBudget(principal: AssistantPrincipal, run: any, step: any, projectedTotal: number) {
    this.db.run("UPDATE assistant_runs SET status='awaiting_approval',current_step=?,updated_at=? WHERE id=?",
      step?.idx ?? run.current_step ?? 0, now(), run.id);
    this.expirePendingConfirmations(run.id, 'budget_approval');
    const allSteps = this.db.all<any>('SELECT * FROM assistant_steps WHERE run_id=? ORDER BY idx', run.id);
    this.createConfirmation(principal, run.id, 'budget_approval',
      `预算不足：预计共需 ${projectedTotal} 积分，批准新的预算上限？`,
      this.confirmationPayload(
        { ...run, total_credits: projectedTotal },
        allSteps.map((s) => ({ tool: s.tool, args: safeJson(s.args_json), credits: s.credits })),
        {
          title: `预算不足：预计共需 ${projectedTotal} 积分，批准新的预算上限？`,
          kind: 'budget_approval',
          reason: 'budget_exceeded',
          totalCredits: projectedTotal,
          credits: { total: projectedTotal, totalCredits: projectedTotal },
          spentCredits: this.spentCredits(run.id),
          projectedCredits: projectedTotal,
        }));
    // 投影总额写回 run，预算卡批准时按新总额校验
    this.db.run('UPDATE assistant_runs SET total_credits=?,updated_at=? WHERE id=?', projectedTotal, now(), run.id);
    this.emitEvent(principal, run.id, 'budget.exceeded', {
      totalCredits: projectedTotal, budget: run.budget_credits, stepId: step?.id ?? '',
    });
  }

  /**
   * 选题采集降级：采集失败/无结果不整单 failed（采集本身免费、0 扣费）。
   * 有后续步且有可用主题（委托目标/关键词优先，其次已有选题）→ 本步明示降级完成，
   * error 保留在 result，后续成稿→成片→封面→一稿多吃→发布预览按委托主题继续；
   * 无后续步或无主题可用 → 停在 awaiting_confirmation 等用户补选题/确认重试或跳过，
   * 并进收件箱明示，不 failed_final。返回 null 表示不适用降级，走原失败路径。
   */
  private degradeTopicsStep(
    principal: AssistantPrincipal, run: any, step: any, prev: any, error: string,
    externalStatus?: string,
  ): 'degraded' | 'waiting' | null {
    if (step.tool !== 'user.topics' || principal.surface !== 'user') return null;
    const later = this.db.all<any>(
      "SELECT tool FROM assistant_steps WHERE run_id=? AND idx>? AND status IN ('pending','awaiting_confirmation') ORDER BY idx",
      run.id, step.idx);
    const args = safeJson(step.args_json);
    const goal = String(run.goal ?? '').trim();
    const keyword = String(prev?.keyword ?? args?.keyword ?? '').trim();
    let existing: any[] = [];
    try {
      if (run.workspace_id && this.tableExists('sources')) {
        existing = this.db.all<any>(
          `SELECT id,platform,title,url,likes,fans,created_at FROM sources
           WHERE workspace_id=? AND title<>'' ORDER BY created_at DESC LIMIT 5`,
          run.workspace_id);
      }
    } catch { existing = []; }
    const fallbackTitle = goal || keyword || String(existing[0]?.title ?? '').trim();
    const fallbackSource = goal || keyword ? 'delegation_goal' : 'existing_topic';
    const base = {
      ...prev, degraded: true, degrade_reason: error, error, retryable: true,
      externalStatus: externalStatus ?? prev?.externalStatus ?? null,
      actualCredits: 0, free: true, fallback_title: fallbackTitle,
      fallback_source: fallbackTitle ? fallbackSource : '',
      topics: existing, topic_ids: existing.map((t: any) => String(t.id)),
      added: 0, updated: 0,
    };
    if (!later.length || !fallbackTitle) {
      const claim: any = this.db.run(
        "UPDATE assistant_steps SET status='awaiting_confirmation',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status IN ('waiting_external','running','failed_final','pending')",
        JSON.stringify({ ...base, waiting_user: true, failedAt: now() }), now(), step.id);
      if (!claim?.changes) return 'waiting';
      this.db.run("UPDATE assistant_runs SET status='awaiting_step_confirmation',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
        step.idx, now(), run.id);
      this.addInboxItem({
        owner_id: principal.id, workspace_id: run.workspace_id ?? '', type: 'suggestion',
        title: '选题采集失败，等待你补选题',
        reason: `${error.slice(0, 200)}。请在选题池补一条选题，或确认重试/跳过采集步；委托未失败、未扣费。`,
        target_type: 'step', target_id: step.id, run_id: run.id,
        action: { retry: true, skip: true }, dedupe_key: `topics_waiting:${step.id}`,
      });
      this.emitEvent(principal, run.id, 'step.degraded_waiting', {
        stepId: step.id, tool: step.tool, error, waiting_user: true,
      });
      return 'waiting';
    }
    const claim: any = this.db.run(
      "UPDATE assistant_steps SET status='succeeded',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status IN ('waiting_external','running','failed_final','pending')",
      JSON.stringify({ ...base, finishedAt: now() }), now(), step.id);
    if (!claim?.changes) return 'degraded';
    const summary = `选题采集失败已降级（${error.slice(0, 120)}）：未扣费，改用${fallbackSource === 'existing_topic' ? '已有选题' : '委托主题'}「${fallbackTitle.slice(0, 60)}」继续成稿到待发布`;
    this.upsertArtifact(run.id, step.id, 'topics', String(prev?.refId ?? prev?.externalRef?.refId ?? ''), summary);
    try {
      this.db.run('UPDATE assistant_steps SET result_summary=? WHERE id=?', summary.slice(0, 500), step.id);
    } catch { /* 旧库列未迁移时不阻断 */ }
    this.db.run("UPDATE assistant_runs SET status='running',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
      step.idx, now(), run.id);
    this.addInboxItem({
      owner_id: principal.id, workspace_id: run.workspace_id ?? '', type: 'suggestion',
      title: '选题采集已降级，委托继续推进', reason: summary,
      target_type: 'step', target_id: step.id, run_id: run.id,
      action: { open: 'task' }, dedupe_key: `topics_degraded:${step.id}`,
    });
    this.emitEvent(principal, run.id, 'step.degraded', {
      stepId: step.id, tool: step.tool, error, fallback_title: fallbackTitle,
      fallback_source: fallbackSource, actualCredits: 0,
    });
    return 'degraded';
  }

  private inboxStepFailed(principal: AssistantPrincipal, runId: string, step: any, error: string) {
    if (principal.surface !== 'user') return;
    this.addInboxItem({
      owner_id: principal.id, type: 'task_failed',
      title: `委托步骤失败：${step.tool}`, reason: error.slice(0, 300),
      target_type: 'step', target_id: step.id, run_id: runId,
      action: { retry: true }, dedupe_key: `step_failed:${step.id}`,
    });
  }

  private failStep(principal: AssistantPrincipal, run: any, step: any, error: string, retryable: boolean) {
    const prev = safeJson(step.result_json);
    this.db.run("UPDATE assistant_steps SET status='failed_final',lease_until=NULL,result_json=?,updated_at=? WHERE id=?",
      JSON.stringify({
        ...prev, error, retryable, failedAt: now(),
        attempt: Number(prev?.attempt ?? step.attempt ?? 1),
      }), now(), step.id);
    if (principal.surface === 'user') {
      this.addInboxItem({
        owner_id: principal.id, type: 'task_failed',
        title: `委托步骤失败：${step.tool}`, reason: error.slice(0, 300),
        target_type: 'step', target_id: step.id, run_id: run.id,
        action: { retry: retryable }, dedupe_key: `step_failed:${step.id}:${Number(prev?.attempt ?? 1)}`,
      });
    }
    this.db.run("UPDATE assistant_runs SET status='failed',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
      step.idx, now(), run.id);
    this.expirePendingConfirmations(run.id, 'step_confirmation', step.id);
    this.emitEvent(principal, run.id, 'step.failed', { stepId: step.id, tool: step.tool, error, retryable });
  }

  private artifactHref(kind: string, refId: string): string {
    const q = refId ? `?content=${encodeURIComponent(refId)}` : '';
    const map: Record<string, string> = {
      topics: '/sources', draft: `/writing${q}`, production: `/production${q}`,
      cover: `/cover${q}`, repurpose: `/repurpose${q}`, publish: '/distribute',
      publish_preview: '/distribute', review: '/publish',
    };
    return map[kind] ?? '';
  }
  private upsertArtifact(runId: string, stepId: string, kind: string, refId: string, summary: string) {
    const href = this.artifactHref(kind, refId);
    const existing: any = this.db.get(
      'SELECT id FROM assistant_artifacts WHERE run_id=? AND step_id=? ORDER BY created_at DESC LIMIT 1', runId, stepId);
    if (existing) {
      this.db.run('UPDATE assistant_artifacts SET kind=?,ref_id=?,summary=?,href=? WHERE id=?',
        kind, refId, summary, href, existing.id);
      return existing.id;
    }
    const id = uid();
    this.db.run(
      'INSERT INTO assistant_artifacts (id,run_id,step_id,kind,ref_id,summary,href,created_at) VALUES (?,?,?,?,?,?,?,?)',
      id, runId, stepId, kind, refId, summary, href, now());
    return id;
  }

  /** 前序步骤产物回填：成片脚本/封面标题/一稿多吃母稿来自已成功步骤的真实结果 */
  private priorResults(runId: string, beforeIdx: number): { tool: string; result: any }[] {
    return this.db.all<any>(
      "SELECT tool,result_json FROM assistant_steps WHERE run_id=? AND idx<? AND status='succeeded' ORDER BY idx",
      runId, beforeIdx,
    ).map((s) => ({ tool: s.tool, result: safeJson(s.result_json) }));
  }

  private resolveStepArgs(run: any, step: any, args: Record<string, any>): Record<string, any> {
    const out = { ...args };
    const priors = this.priorResults(run.id, step.idx);
    const draft = [...priors].reverse().find((p) => p.tool === 'user.draft')?.result;
    const topics = [...priors].reverse().find((p) => p.tool === 'user.topics')?.result;
    if (step.tool === 'user.production') {
      if (!String(out.script ?? '').trim()) {
        out.script = String(draft?.body ?? draft?.script ?? '').trim();
      }
      if (!out.title) out.title = draft?.title ?? run.goal ?? '';
      if (!out.content_id && draft?.content_id) out.content_id = draft.content_id;
      if (!out.source_id && draft?.content_id) out.source_id = draft.content_id;
    }
    if (step.tool === 'user.cover') {
      if (!out.title) out.title = draft?.title ?? topics?.fallback_title ?? run.goal ?? '';
      if (!out.script) out.script = draft?.body ?? '';
      if (!out.content_id && draft?.content_id) out.content_id = draft.content_id;
    }
    if (step.tool === 'user.repurpose') {
      if (!out.content_id && draft?.content_id) out.content_id = draft.content_id;
      if (!out.format) out.format = 'wechat';
    }
    // 采集降级时成稿主题取降级回填的委托主题/已有选题，不因采集失败缺主题整单停摆
    if (step.tool === 'user.draft' && !out.title) out.title = topics?.fallback_title ?? run.goal ?? '';
    if (step.tool === 'user.topics' && !out.keyword) out.keyword = run.goal ?? '';
    if (step.tool === 'user.publish') {
      // 来源回填：成片优先，其次一稿多吃、成稿；平台/账号未指定时用预授权限定值
      const production = [...priors].reverse().find((x) => x.tool === 'user.production')?.result;
      const repurpose = [...priors].reverse().find((x) => x.tool === 'user.repurpose')?.result;
      if (!out.source_type && !out.source_id) {
        if (production?.refId) { out.source_type = 'production'; out.source_id = production.refId; }
        else if (repurpose?.output_id) { out.source_type = 'repurpose'; out.source_id = repurpose.output_id; }
        else if (draft?.content_id) { out.source_type = 'content'; out.source_id = draft.content_id; }
      }
      const eff = effectivePublishArgs(out, this.parsePublishPreauth(run));
      out.platforms = eff.platforms;
      out.accountIds = eff.accountIds;
      if (!out.title) out.title = draft?.title ?? run.goal ?? '';
    }
    if (step.tool.startsWith('expert.')) {
      out._priors = priors.map((x) => ({ tool: x.tool, title: x.result?.title ?? '', refId: x.result?.refId ?? x.result?.content_id ?? '' }));
      out._topics = Array.isArray(topics?.topics) ? topics.topics.slice(0, 6) : [];
      if (!out.title) out.title = draft?.title ?? run.goal ?? '';
      if (!out.keyword) out.keyword = run.goal ?? '';
      if (!out.script && draft?.body) out.script = String(draft.body).slice(0, 4000);
    }
    if (step.tool === 'user.publish_preview') {
      out._priors = priors.map((p) => ({ tool: p.tool, title: p.result?.title ?? '', refId: p.result?.refId ?? p.result?.content_id ?? p.result?.project_id ?? p.result?.output_id ?? '' }));
      out._topics = Array.isArray(topics?.topics) ? topics.topics.slice(0, 4) : [];
    }
    return out;
  }

  /**
   * 执行前按业务服务报价复核预算（业务后端重算口径，可能与计划估价不同，
   * 如技能/增值/模型倍率）：投影总额超已批准预算则暂停等新批准，绝不先扣再说。
   * 报价接口不可用/报错时返回 null，交由执行本身报错（不假装已复核）。
   */
  private preflightCredits(principal: AssistantPrincipal, run: any, step: any, args: Record<string, any>): number | null {
    try {
      const ws = principal.surface === 'user' ? this.resolveWorkspace(principal, run) : '';
      switch (step.tool) {
        case 'user.topics': return 0;
        case 'user.publish': return 0; // 发布本身不扣积分，闸门是确认/预授权
        case 'user.draft': {
          if (!this.writing) return null;
          const q = this.writing.quoteFor(this.draftDto(args), ws);
          return Number(q?.credits ?? 0);
        }
        case 'user.cover': {
          if (!this.cover) return null;
          const q = this.cover.quoteFor(ws, args);
          return Number(q?.credits ?? 0);
        }
        case 'user.production': {
          if (!this.production) return null;
          const q = this.production.quoteFor(ws, {
            avatar_id: args.avatar_id, voice: args.voice, model: args.model,
            script: args.script, skills: args.skills, addons: args.addons,
            resolution: args.resolution, subtitles: args.subtitles,
          } as any);
          return Number(q?.credits ?? 0);
        }
        case 'user.repurpose': {
          if (!this.repurpose) return null;
          const q = this.repurpose.quoteFor({ ...args, format: String(args.format ?? 'wechat'), workspaceId: ws });
          return Number(q?.credits ?? 0);
        }
        default: return 0;
      }
    } catch {
      return null;
    }
  }

  private draftDto(args: Record<string, any>) {
    return {
      mode: (['rewrite', 'original', 'continuation'].includes(args.mode) ? args.mode : 'original') as any,
      topic: String(args.topic ?? args.title ?? '').trim() || undefined,
      text: args.text ? String(args.text) : undefined,
      source_id: args.source_id ? String(args.source_id) : undefined,
      content_id: args.content_id ? String(args.content_id) : undefined,
      goals: Array.isArray(args.goals) ? args.goals : undefined,
      requirements: args.requirements ? String(args.requirements) : undefined,
      skills: Array.isArray(args.skills) ? args.skills : undefined,
      model: args.model ? String(args.model) : undefined,
      variants: args.variants === true,
    };
  }

  /**
   * 真执行一步：CAS 抢占（防重复执行/重复扣费）→ 预算复核 →
   * 调现有业务服务 → 同步 succeeded+artifact / 异步 waiting_external+ref。
   */
  private async executeStep(
    principal: AssistantPrincipal, run: any, step: any,
    opts: { userConfirmed?: boolean } = {},
  ): Promise<'succeeded' | 'waiting' | 'paused' | 'failed'> {
    const args = this.resolveStepArgs(run, step, safeJson(step.args_json));
    const tool = toolFor(principal.surface, step.tool);
    // 预算复核（写步骤）：投影 = 已花 + 本步业务报价 + 后续计划价
    // publish 本身 0 积分且已有确认/预授权闸门，不因后续步骤预算未批而误停
    if (tool?.confirmRequired && step.tool !== 'user.publish') {
      const preflight = this.preflightCredits(principal, run, step, args);
      const stepCredits = preflight ?? Number(step.credits ?? 0);
      const remaining = this.db.all<any>(
        "SELECT credits FROM assistant_steps WHERE run_id=? AND idx>? AND status IN ('pending','awaiting_confirmation')",
        run.id, step.idx,
      ).reduce((sum, s) => sum + Number(s.credits ?? 0), 0);
      const projected = this.spentCredits(run.id) + stepCredits + remaining;
      const gate = budgetGate(projected, run.budget_credits);
      if (!gate.allowed) {
        await this.pauseForBudget(principal, run, step, projected);
        return 'paused';
      }
    }
    const prev = safeJson(step.result_json);
    const attempt = Number(step.attempt ?? prev?.attempt ?? 1);
    // client 工具：下发前端执行，step 停 awaiting_client，回填验真后才推进
    if (tool && toolKindOf(tool) === 'client') {
      const claimClient: any = this.db.run(
        `UPDATE assistant_steps SET status='awaiting_client',attempt=?,lease_until=?,result_json=?,updated_at=?
         WHERE id=? AND status IN ('pending','awaiting_confirmation')`,
        attempt, new Date(Date.now() + 120_000).toISOString(),
        JSON.stringify({ ...prev, attempt, client_action: { tool: step.tool, args }, dispatched_at: now() }),
        now(), step.id);
      if (!claimClient?.changes) return 'waiting';
      this.db.run("UPDATE assistant_runs SET status='awaiting_client',current_step=?,updated_at=? WHERE id=?",
        step.idx, now(), run.id);
      this.emitEvent(principal, run.id, 'step.awaiting_client', {
        stepId: step.id, tool: step.tool, args,
        verification: clientVerificationKind(step.tool),
      });
      return 'waiting';
    }
    // proposal 工具：只生成确认卡提议，不直写；批准后由宿主/收件箱处理
    if (tool && toolKindOf(tool) === 'proposal' && step.tool !== 'admin.refund_execute') {
      const claimP: any = this.db.run(
        "UPDATE assistant_steps SET status='running',attempt=?,updated_at=? WHERE id=? AND status IN ('pending','awaiting_confirmation')",
        attempt, now(), step.id);
      if (!claimP?.changes) return 'waiting';
      const confirmation = this.createConfirmation(principal, run.id, step.tool.replace('proposal.', ''),
        `提议：${tool.title}`, this.confirmationPayload(run,
          [{ tool: step.tool, args, credits: 0 }],
          { title: `提议：${tool.title}`, kind: step.tool, stepId: step.id, params: { step: summarizeParams(args) } }));
      this.db.run(
        "UPDATE assistant_steps SET status='succeeded',lease_until=NULL,result_json=?,updated_at=? WHERE id=?",
        JSON.stringify({ proposal: true, confirmation_id: confirmation.id, executed: false, attempt, finishedAt: now() }),
        now(), step.id);
      this.upsertArtifact(run.id, step.id, 'proposal', confirmation.id, `已生成提议确认卡，未直写（${tool.title}）`);
      this.emitEvent(principal, run.id, 'step.completed', {
        stepId: step.id, tool: step.tool, proposal: true, confirmationId: confirmation.id,
      });
      return 'succeeded';
    }
    const leaseSeconds = Math.max(30, Math.floor(this.cfgNumber('agent.step_lease_seconds', 900)));
    const leaseUntil = new Date(Date.now() + leaseSeconds * 1000).toISOString();
    // CAS 抢占：只有一个执行者能把步骤从 pending/awaiting_confirmation 推到 running（带租约）
    const claim: any = this.db.run(
      "UPDATE assistant_steps SET status='running',attempt=?,lease_until=?,updated_at=? WHERE id=? AND status IN ('pending','awaiting_confirmation')",
      attempt, leaseUntil, now(), step.id);
    if (!claim?.changes) return 'waiting';
    this.expirePendingConfirmations(run.id, 'step_confirmation', step.id);
    this.db.run("UPDATE assistant_runs SET status='running',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
      step.idx, now(), run.id);
    this.emitEvent(principal, run.id, 'step.started', { stepId: step.id, tool: step.tool, attempt });
    try {
      const outcome = tool?.confirmRequired
        ? await this.executeWriteTool(principal, run, step, args, attempt, opts)
        : await this.executeReadTool(principal, run, step, args);
      const freshRun: any = this.db.get('SELECT status FROM assistant_runs WHERE id=?', run.id);
      if (freshRun?.status === 'cancelled') return 'failed';
      if (outcome.externalRef) {
        // 异步：只落 waiting_external + ref，终态事件精确唤醒前不报完成
        this.db.run("UPDATE assistant_steps SET status='waiting_external',lease_until=?,result_json=?,updated_at=? WHERE id=? AND status='running'",
          new Date(Date.now() + Math.max(60, this.cfgNumber('agent.step_lease_seconds', 900)) * 1000).toISOString(),
          JSON.stringify({
            ...outcome.result,
            externalRef: outcome.externalRef,
            jobId: outcome.externalRef.refId,
            refId: outcome.artifactRefId,
            actualCredits: outcome.actualCredits,
            attempt,
            startedAt: now(),
          }), now(), step.id);
        this.db.run("UPDATE assistant_runs SET status='waiting_external',current_step=?,updated_at=? WHERE id=?",
          step.idx, now(), run.id);
        this.upsertArtifact(run.id, step.id, outcome.artifactKind, outcome.artifactRefId, outcome.summary);
        this.emitEvent(principal, run.id, 'step.waiting_external', {
          stepId: step.id, tool: step.tool,
          externalRef: outcome.externalRef, actualCredits: outcome.actualCredits,
        });
        return 'waiting';
      }
            this.db.run("UPDATE assistant_steps SET status='succeeded',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status='running'",
        JSON.stringify({
          ...outcome.result,
          refId: outcome.artifactRefId,
          actualCredits: outcome.actualCredits,
          attempt,
          finishedAt: now(),
        }), now(), step.id);
      this.upsertArtifact(run.id, step.id, outcome.artifactKind, outcome.artifactRefId, outcome.summary);
      // 主助手步骤记录子 agent 角色与结果摘要（专家步骤）
      const subagentRole = String((outcome.result as any)?.subagent?.role ?? '');
      try {
        this.db.run('UPDATE assistant_steps SET subagent_role=?,result_summary=? WHERE id=?',
          subagentRole, outcome.summary.slice(0, 500), step.id);
      } catch { /* 旧库列未迁移时不阻断 */ }
      if (subagentRole) {
        this.emitEvent(principal, run.id, 'subagent.completed', {
          stepId: step.id, tool: step.tool, role: subagentRole, summary: outcome.summary,
        });
      }
      try {
        this.db.run('UPDATE assistant_runs SET spent_credits=?,updated_at=? WHERE id=?',
          this.spentCredits(run.id), now(), run.id);
      } catch { /* spent 同步失败不阻断 */ }
      this.emitEvent(principal, run.id, 'step.completed', {
        stepId: step.id, tool: step.tool, refId: outcome.artifactRefId, actualCredits: outcome.actualCredits,
      });
      return 'succeeded';
    } catch (e: any) {
      const message = String(e?.message ?? e ?? '执行失败');
      // 采集同步抛错同样降级续跑/停等补选题，不整单 failed
      const degraded = this.degradeTopicsStep(principal, run, step, { ...prev, attempt }, message);
      if (degraded === 'degraded') return 'succeeded';
      if (degraded === 'waiting') return 'waiting';
      this.failStep(principal, run, { ...step, result_json: JSON.stringify({ attempt }) }, message, true);
      return 'failed';
    }
  }

  /**
   * 写工具真生成：全部复用现有业务服务（扣费/幂等/退款都在业务层后端重算），
   * 助手只传意图参数 + 步骤幂等键（attempt 区分重试，防重复提交重复扣费），
   * 不传 expected_credits（价格不由助手/前端说了算，预算闸门已在执行前复核）。
   */
  private async executeWriteTool(
    principal: AssistantPrincipal, run: any, step: any, args: Record<string, any>, attempt: number,
    opts: { userConfirmed?: boolean } = {},
  ): Promise<StepOutcome> {
    const idempotencyKey = `${step.idempotency_key}:a${attempt}`.slice(0, 80);
    if (step.tool === 'admin.refund_execute') {
      const proposalId = String(args.proposalId ?? '').trim();
      if (!proposalId) throw new BadRequestException('缺少 proposalId');
      const result = this.executeRefund(principal, proposalId);
      return {
        artifactKind: 'refund', artifactRefId: proposalId,
        summary: `已退分 ${result.amount}，账本回读${result.verified || result.alreadyExecuted ? '一致' : '待核'}`,
        actualCredits: 0, result: { ...result },
      };
    }
    const ws = this.resolveWorkspace(principal, run);
    switch (step.tool) {
      case 'user.topics': {
        if (!this.sources) throw new Error('选题采集服务未注入（SourcesModule 未接线），未执行');
        const keyword = String(args.keyword ?? run.goal ?? '').trim();
        const mode = args.mode === 'hot' ? 'hot' : 'rules';
        // 采集免费；words 覆盖本次关键词（不改用户已保存的采集规则）
        const out: any = this.sources.collect(
          ws,
          { mode, words: keyword && mode === 'rules' ? [keyword] : undefined },
          { userId: principal.id },
        );
        const jobId = String(out?.job_id ?? '');
        if (!jobId) throw new Error('采集未返回任务 id，未能启动选题采集');
        return {
          externalRef: { kind: 'job', refId: jobId },
          artifactKind: 'topics', artifactRefId: jobId,
          summary: `选题采集已启动（${mode === 'hot' ? '热点' : `关键词「${keyword}」`}，采集免费），等待采集完成`,
          actualCredits: 0,
          result: { keyword, mode, free: true },
        };
      }
      case 'user.draft': {
        if (!this.writing) throw new Error('成稿服务未注入（WritingModule 未接线），未执行');
        const dto: any = { ...this.draftDto(args), idempotency_key: idempotencyKey };
        if (dto.mode === 'original' && !dto.topic) throw new BadRequestException('成稿缺少主题（title）');
        if (dto.mode === 'rewrite' && !dto.source_id && !dto.text) {
          throw new BadRequestException('改写成稿缺少原稿（source_id/text）');
        }
        const out: any = await this.writing.start(ws, dto);
        const jobId = String(out?.job_id ?? '');
        if (!jobId) throw new Error('成稿未返回任务 id，未能启动生成');
        return {
          externalRef: { kind: 'job', refId: jobId },
          artifactKind: 'draft', artifactRefId: String(out.content_id ?? jobId),
          summary: `成稿生成已启动「${dto.topic ?? ''}」，等待生成完成`,
          actualCredits: Number(out.credits ?? 0),
          result: { content_id: out.content_id ?? '', title: dto.topic ?? '', breakdown: out.breakdown ?? [] },
        };
      }
      case 'user.production': {
        if (!this.production) throw new Error('成片服务未注入（ProductionModule 未接线），未执行');
        const script = String(args.script ?? '').trim();
        if (!script) {
          throw new BadRequestException('成片缺少口播稿：请先完成成稿步骤，或在参数里提供 script');
        }
        const out: any = this.production.create(ws, {
          script,
          title: args.title ? String(args.title) : undefined,
          ratio: args.ratio, resolution: args.resolution, model: args.model,
          voice: args.voice ? String(args.voice) : undefined,
          avatar_id: args.avatar_id ? String(args.avatar_id) : undefined,
          content_id: args.content_id ? String(args.content_id) : undefined,
          source_id: args.source_id ? String(args.source_id) : undefined,
          source_type: args.content_id ? 'content' : undefined,
          skills: Array.isArray(args.skills) ? args.skills : undefined,
          subtitles: args.subtitles,
          addons: Array.isArray(args.addons) ? args.addons : undefined,
          idempotency_key: idempotencyKey,
        } as any);
        const jobId = String(out?.id ?? '');
        if (!jobId) throw new Error('成片未返回任务 id，未能启动渲染');
        const cost = Number(out?.credits?.cost ?? 0);
        return {
          externalRef: { kind: 'production', refId: jobId },
          artifactKind: 'production', artifactRefId: jobId,
          summary: `成片渲染已启动「${out.title ?? args.title ?? ''}」，等待渲染完成`,
          actualCredits: cost,
          result: {
            title: out.title ?? args.title ?? '',
            billing_mode: out.billing_mode ?? '',
            quota: out.quota ?? null,
            content_id: args.content_id ?? '',
          },
        };
      }
      case 'user.cover': {
        if (!this.cover) throw new Error('封面服务未注入（CoverModule 未接线/未导出），未执行');
        const title = String(args.title ?? run.goal ?? '').trim();
        if (!title) throw new BadRequestException('封面缺少标题（title）');
        const out: any = this.cover.start(ws, {
          ...args,
          title,
          script: args.script ?? '',
          content_id: args.content_id ?? '',
          idempotency_key: idempotencyKey,
        });
        const jobId = String(out?.job_id ?? '');
        if (!jobId) throw new Error('封面未返回任务 id，未能启动生成');
        return {
          externalRef: { kind: 'job', refId: jobId },
          artifactKind: 'cover', artifactRefId: String(out.project_id ?? jobId),
          summary: `封面生成已启动「${title}」，等待生成完成`,
          actualCredits: Number(out.credits ?? 0),
          result: { project_id: out.project_id ?? '', title, breakdown: out.breakdown ?? [] },
        };
      }
      case 'user.repurpose': {
        if (!this.repurpose) throw new Error('一稿多吃服务未注入（RepurposeModule 未接线），未执行');
        const contentId = String(args.content_id ?? '').trim();
        if (!contentId) {
          throw new BadRequestException('一稿多吃缺少母稿 content_id：请先完成成稿步骤或提供已有稿件 ID');
        }
        const out: any = await this.repurpose.start(ws, {
          ...args,
          content_id: contentId,
          format: args.format ?? 'wechat',
          idempotency_key: idempotencyKey,
        });
        const jobId = String(out?.job_id ?? '');
        if (!jobId) throw new Error('一稿多吃未返回任务 id，未能启动生成');
        return {
          externalRef: { kind: 'job', refId: jobId },
          artifactKind: 'repurpose', artifactRefId: String(out.output_id ?? jobId),
          summary: `一稿多吃已启动（${args.format ?? 'wechat'}），等待生成完成`,
          actualCredits: Number(out.credits ?? 0),
          result: { output_id: out.output_id ?? '', content_id: contentId, format: args.format ?? 'wechat' },
        };
      }
      case 'user.publish': {
        // 真发布：接现有 PublishService.createJob（预检/账号/通道都在业务层）；
        // 账号或通道未就绪明示失败，绝不假成功。放行条件：本 run 预授权全匹配
        // 或用户刚在确认卡/单步确认批准（opts.userConfirmed 由状态机传入）。
        const freshRun: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', run.id) ?? run;
        const { eff, decision } = this.publishDecisionForStep(freshRun, args);
        if (!decision.allowed && !opts.userConfirmed) {
          throw new ForbiddenException(
            `发布未获确认且预授权不匹配（${decision.reason}），已停下未发布`);
        }
        if (!this.publish) throw new Error('发布服务未注入（PublishModule 未接线），未发布');
        if (!eff.platforms.length) throw new BadRequestException('发布缺少平台（platforms），未发布');
        if (!eff.accountIds.length) throw new BadRequestException('发布缺少账号（accountIds），未发布');
        const sourceType = String(args.source_type ?? args.sourceType ?? '').trim();
        const sourceId = String(args.source_id ?? args.sourceId ?? '').trim();
        if (!sourceType || !sourceId) {
          throw new BadRequestException('发布缺少来源（source_type/source_id，且前序无成片/一稿多吃/成稿产物），未发布');
        }
        // 账号就绪与归属校验：每平台须有已绑定账号，且绑定账号须在指定 accountIds 内
        const accounts = this.publish.listAccounts(ws);
        for (const platform of eff.platforms) {
          const bound = accounts.find((a: any) => a.platform === platform);
          if (!bound) throw new BadRequestException(`发布账号未就绪：平台 ${platform} 未绑定账号，未发布`);
          if (!eff.accountIds.includes(String(bound.id)) && !eff.accountIds.includes(String(bound.account_id))) {
            throw new BadRequestException(
              `发布账号不匹配：平台 ${platform} 绑定账号不在指定 accountIds 内，未发布`);
          }
        }
        const boundIds = new Set(accounts
          .filter((a: any) => eff.platforms.includes(a.platform))
          .flatMap((a: any) => [String(a.id), String(a.account_id)].filter(Boolean)));
        const unknown = eff.accountIds.filter((id) => !boundIds.has(id));
        if (unknown.length) {
          throw new BadRequestException(`发布账号未就绪：accountIds ${unknown.join(',')} 未绑定到指定平台，未发布`);
        }
        const mode = args.mode === 'fill' ? 'fill' : 'auto';
        const overrides: Record<string, any> = {};
        if (args.title) overrides.title = String(args.title);
        if (args.content) overrides.content = String(args.content);
        if (Array.isArray(args.tags)) overrides.tags = args.tags.map(String);
        const out: any = this.publish.createJob(ws, principal.id,
          typeof args.origin === 'string' ? args.origin : undefined,
          { platforms: eff.platforms, source_type: sourceType, source_id: sourceId, mode, overrides });
        const jobId = String(out?.job?.id ?? '');
        if (!jobId) throw new Error('发布服务未返回任务 id，未能创建发布任务（未发布）');
        this.emitEvent(principal, run.id, 'publish.job_created', {
          stepId: step.id, publishJobId: jobId, platforms: eff.platforms,
          accountIds: eff.accountIds, mode,
          via: decision.allowed ? 'publish_preauth_matched' : 'user_confirmation',
          preauthReason: decision.reason,
        });
        return {
          // 发布等回执终态才 succeeded：建 job 只进 waiting_external
          externalRef: { kind: 'publish', refId: jobId },
          artifactKind: 'publish', artifactRefId: jobId,
          summary: mode === 'auto'
            ? `发布任务已创建（${eff.platforms.join('/')}，${decision.allowed ? '本次预授权放行' : '用户确认放行'}），等待浏览器扩展执行与回执，尚未确认发布成功`
            : `发布填充任务已创建（${eff.platforms.join('/')}，fill 模式只填充不自动发布），等待浏览器扩展处理`,
          actualCredits: 0,
          result: {
            publishJobId: jobId, published: false, mode,
            platforms: eff.platforms, accountIds: eff.accountIds,
            source_type: sourceType, source_id: sourceId,
            preauthMatched: decision.allowed, preauthReason: decision.reason,
            jobStatus: out?.job?.status ?? 'pending',
          },
        };
      }
      case 'knowledge_import': {
        if (!this.knowledge) throw new Error('知识库服务未注入（KnowledgeModule 未接线），未执行');
        let externalId = String(args.external_id ?? '').trim();
        if (!externalId) {
          // 前序 knowledge_search 的第一条结果作为导入对象（对话里「挑第一条进来」）
          const priors = this.db.all<any>(
            "SELECT result_json FROM assistant_steps WHERE run_id=? AND idx<? AND tool='knowledge_search' ORDER BY idx DESC LIMIT 1",
            run.id, step.idx);
          try {
            const items = JSON.parse(priors[0]?.result_json || '{}')?.items;
            externalId = String(items?.[0]?.external_id ?? '').trim();
          } catch { /* 无前序结果则下面明示报错 */ }
        }
        if (!externalId) throw new BadRequestException('导入缺少 external_id：请先让我查知识库，再挑条目导入');
        const out: any = await this.knowledge.importItem(principal.id, String(args.provider ?? ''), {
          external_id: externalId, workspace_id: ws,
          save_to_library: args.save_to_library === true,
        });
        return {
          artifactKind: 'knowledge_import', artifactRefId: String(out.source_id ?? ''),
          summary: out.saved ? '已导入素材库（来源留痕）' : '已导入选题池（来源留痕，未进素材库）',
          actualCredits: 0, result: { ...out, external_id: externalId },
        };
      }
      case 'knowledge_export': {
        if (!this.knowledge) throw new Error('知识库服务未注入（KnowledgeModule 未接线），未执行');
        const out: any = await this.knowledge.exportItem(principal.id, String(args.provider ?? ''), {
          workspace_id: ws,
          source_id: args.source_id ? String(args.source_id) : undefined,
          title: String(args.title ?? run.goal ?? ''),
          content_markdown: String(args.content_markdown ?? args.content ?? ''),
        });
        return {
          artifactKind: 'knowledge_export', artifactRefId: String(out.external_id ?? ''),
          summary: `已导出到 ${out.provider}${out.url ? `：${out.url}` : out.path ? `：${out.path}` : ''}${out.conflict ? '（冲突副本，未覆盖原文件）' : ''}`,
          actualCredits: 0, result: { ...out },
        };
      }
      default:
        throw new Error(`写执行器不支持 ${step.tool}，未执行（不假成功）`);
    }
  }

  private async executeReadTool(
    principal: AssistantPrincipal, run: any, step: any, args: Record<string, any>,
  ): Promise<StepOutcome> {
    const read = (result: Record<string, any>, summary: string, refId = ''): StepOutcome => ({
      artifactKind: step.tool, artifactRefId: refId, summary, actualCredits: 0, result,
    });
    switch (step.tool) {
      case 'user.context':
        return read(this.contextPack(principal, String(args?.workspaceId ?? run.workspace_id ?? '')) as any, '已读取上下文');
      case 'user.assets':
        return read({ assets: (this.contextPack(principal) as any).assets }, '已查询资产');
      case 'user.quote': {
        const steps = Array.isArray(args?.steps) ? args.steps : defaultCompanionPlan(String(args?.title ?? run.goal ?? ''));
        const priced = pricePlan('user', steps, this.memberOf(principal.id));
        if (!priced.ok) throw new BadRequestException(priced.error);
        return read({ totalCredits: priced.totalCredits, steps: priced.steps }, `后端重算报价 ${priced.totalCredits} 积分`);
      }
      case 'user.review': {
        if (!this.review) throw new Error('复盘服务未注入（ReviewModule 未接线），未执行');
        const ws = this.resolveWorkspace(principal, run);
        const days = Math.max(1, Math.min(90, Number(args?.days ?? 7) || 7));
        const metrics: any = this.review.metrics(ws, days);
        const accounts: any = this.review.accounts(ws);
        return read(
          { days, metrics, accounts: accounts?.accounts ?? [] },
          metrics?.empty ? '复盘只读完成：暂无复盘数据（未绑定账号或无作品）' : `复盘只读完成：近 ${days} 天指标已汇总`,
        );
      }
      case 'user.publish_preview': {
        const priors = Array.isArray(args?._priors) ? args._priors : [];
        return read({
          previewOnly: true,
          published: false,
          title: run.goal ?? '',
          artifacts: priors,
          note: '发布默认只做预览，未发布；需发布请在发布页确认账号与时间。',
        }, '发布预览已生成（只预览，未发布）');
      }
      case 'expert.topic_planner':
      case 'expert.scriptwriter':
      case 'expert.visual_director':
      case 'expert.distribution_operator':
      case 'expert.review_analyst':
        return await this.executeExpert(principal, run, step, args);
      case 'admin.inspect':
        return read({ aggregates: (this.contextPack(principal) as any).aggregates }, '只读巡检完成');
      case 'admin.failures':
        return read(this.adminFailures() as any, '失败任务研判完成');
      case 'admin.credits_scan':
        return read(this.adminCreditsScan() as any, '积分异常扫描完成（只提议不自动退）');
      case 'knowledge_search': {
        if (!this.knowledge) throw new Error('知识库服务未注入（KnowledgeModule 未接线），未执行');
        const provider = String(args.provider ?? '');
        const query = String(args.query ?? args.keyword ?? run.goal ?? '');
        // P1：先查个人索引（带出处/段落/置信度），索引无命中再回落实时搜索
        const indexed: any = await this.knowledge.searchIndex(principal.id, {
          query, limit: args.limit, ...(provider ? { provider } : {}),
        }).catch(() => null);
        const hits = Array.isArray(indexed?.items) ? indexed.items : [];
        if (hits.length) {
          const lines = hits.map((h: any, i: number) =>
            `[${i + 1}] 《${h.title}》（${h.provider} · 第 ${(h.paragraph_index ?? 0) + 1} 段 · 置信度 ${h.confidence}）${h.excerpt ? `：${String(h.excerpt).slice(0, 160)}` : '（原文片段回源失败）'}`);
          return read(
            { provider, items: hits, mode: indexed.mode, source: 'personal_index' },
            `在你的知识索引里找到 ${hits.length} 条（${indexed.mode_label}）：\n${lines.join('\n')}`,
          );
        }
        if (!provider) {
          return read(
            { provider, items: [], mode: indexed?.mode ?? 'keyword', source: 'personal_index' },
            '你的知识索引里没找到相关条目（索引为空或未命中；可在插件中心对应知识连接器勾范围建索引，或指定 ima/Obsidian/飞书实时查）',
          );
        }
        const out: any = await this.knowledge.search(principal.id, provider, { query, limit: args.limit });
        const items = Array.isArray(out?.items) ? out.items : [];
        return read(
          { provider, items, source: 'live_search' },
          items.length ? `在知识库找到 ${items.length} 条` : '知识库里没找到相关条目',
        );
      }
      default:
        throw new Error(`只读执行器不支持 ${step.tool}，未执行（不假成功）`);
    }
  }

  /**
   * 子 agent-as-tool 执行：结构化只读建议（结合 ContextPack 项目记忆与前序产物），
   * 不写业务、不发布、不扣费；参数引用管理员/写工具一律拒绝（防越权）。
   */
  private async executeExpert(
    principal: AssistantPrincipal, run: any, step: any, args: Record<string, any>,
  ): Promise<StepOutcome> {
    if (principal.surface !== 'user') throw new ForbiddenException('专家仅用户端，不能越 surface');
    const violation = expertToolViolation(args);
    if (violation) throw new ForbiddenException(violation);
    const def = ASSISTANT_SUBAGENTS.find((x) => x.tool === step.tool);
    if (!def) throw new Error(`专家不在注册表内：${step.tool}，未执行`);
    const memory = this.projectMemorySummary(principal, String(run.workspace_id ?? ''));
    const goal = String(args.goal ?? args.keyword ?? args.title ?? run.goal ?? '').trim();
    const title = String(args.title ?? run.goal ?? '').trim();
    const script = String(args.script ?? '').trim();
    const banned: string[] = Array.isArray(memory.bannedWords)
      ? memory.bannedWords.map(String) : [];
    const hitBanned = banned.filter((w) => w && (title.includes(w) || script.includes(w)));
    let output: Record<string, any> = {};
    let recommendations: string[] = [];
    switch (step.tool) {
      case 'expert.topic_planner': {
        const topics = Array.isArray(args._topics) ? args._topics : [];
        output = {
          angles: goal ? [`${goal}：反常识切入`, `${goal}：真实案例拆解`, `${goal}：避坑清单`] : [],
          evidence: topics.slice(0, 4).map((t: any) => String(t?.title ?? t?.keyword ?? t ?? '')).filter(Boolean),
          audienceFit: memory.audience
            ? `已按项目记忆受众校准：${JSON.stringify(memory.audience).slice(0, 120)}`
            : '未设置受众记忆，建议先在项目记忆里写明账号定位与受众',
          positioning: memory.positioning ?? null,
        };
        recommendations = ['优先选有热点证据且贴合账号定位的角度', '标题先给结论再给悬念'];
        break;
      }
      case 'expert.scriptwriter': {
        output = {
          hook: title ? `前 3 秒先抛结论：${title}` : '前 3 秒先抛结论或冲突',
          structure: ['钩子（结论/冲突）', '证据或案例', '方法拆解', '行动号召'],
          pacing: script
            ? `当前稿约 ${script.length} 字，建议每 15-20 秒一个信息点`
            : '暂无稿件，建议口播稿控制在 300-600 字',
          compliance: hitBanned.length
            ? [`命中禁用词：${hitBanned.join('、')}，发布前必须改掉`]
            : ['未命中项目记忆禁用词'],
          style: memory.style ?? null,
        };
        recommendations = ['钩子不要铺垫背景', '结尾只留一个行动号召'];
        break;
      }
      case 'expert.visual_director': {
        const assets = (this.contextPack(principal, String(run.workspace_id ?? '')) as any).assets;
        output = {
          avatar: args.avatar_id ? `沿用指定数字人 ${args.avatar_id}` : `从资产库选数字人（现有 ${assets?.digitalHumans ?? 0} 个），与账号定位一致优先`,
          voice: args.voice ? `沿用指定音色 ${args.voice}` : `从资产库选音色（现有 ${assets?.voices ?? 0} 个），语速与口播节奏匹配`,
          storyboard: ['开场近景抛钩子', '中段切证据/示意图', '结尾回到人物给行动号召'],
          cover: title ? `封面大字只放结论：${title.slice(0, 18)}` : '封面大字只放结论，不堆小字',
        };
        recommendations = ['封面与标题不要重复同一句话', '分镜切换跟信息点走，不为动而动'];
        break;
      }
      case 'expert.distribution_operator': {
        const platforms: string[] = Array.isArray(args.platforms) && args.platforms.length
          ? args.platforms.map(String) : ['douyin', 'xiaohongshu'];
        output = {
          platformTips: platforms.map((platform) => ({
            platform,
            tip: platform === 'xiaohongshu' ? '标题带场景词，首图给结论' : '前 3 秒钩子，标题给结论',
          })),
          title: title || goal,
          tags: goal ? [goal.slice(0, 12)] : [],
          timing: '建议在受众活跃时段发布；具体时间由用户确认，专家不直接发布',
          note: '仅建议，未发布；发布需确认卡或本次预授权',
        };
        recommendations = ['多平台标题分别适配，不要一稿同题', '发布时间避开与历史爆款撞车'];
        break;
      }
      case 'expert.review_analyst': {
        const days = Math.max(1, Math.min(90, Number(args.days ?? 7) || 7));
        let metrics: any = null;
        let note = '';
        try {
          if (this.review) metrics = this.review.metrics(this.resolveWorkspace(principal, run), days);
          else note = '复盘服务未注入，仅给方法建议';
        } catch (e: any) { note = `复盘数据暂不可用：${String(e?.message ?? e)}`; }
        output = {
          days, metrics: metrics ?? null, note,
          findings: metrics?.empty
            ? ['暂无复盘数据（未绑定账号或无作品），先完成一次发布再复盘']
            : [`近 ${days} 天指标已汇总，优先看完播与互动转化`],
          hypotheses: ['钩子强度影响完播', '发布时间影响初始流量'],
          nextActions: ['下一轮只改一个变量做对照', '复盘结论经确认后再写入项目记忆（不偷学）'],
        };
        recommendations = output.nextActions;
        break;
      }
    }
    // 专家改角色提示词真调模型（只读）：模型不可用才回落模板并明示来源，不冒充模型
    let expertSource = 'fallback_template';
    if (this.ai && this.cfgBool('agent.planner_enabled', true)) {
      try {
        const memoryText = JSON.stringify({
          positioning: memory.positioning, audience: memory.audience, style: memory.style,
        }).slice(0, 800);
        const text = await Promise.race([
          this.ai.chat(
            `目标：${goal || title}\n标题：${title}\n记忆：${memoryText}\n前序产物：${JSON.stringify(args._priors ?? []).slice(0, 600)}\n选题候选：${JSON.stringify(args._topics ?? []).slice(0, 600)}\n只输出 JSON：{"output":{},"recommendations":["..."]}`,
            `你是元弈梦媒的${def.role}专家（${def.description}）。只给只读建议，不执行、不发布、不扣费。结合用户记忆与真实前序产物，不要编造数据。`,
            'agentic' as any, [], String(run.workspace_id ?? ''), '',
            { temperature: Math.max(0.2, Math.min(0.4, this.cfgNumber('agent.planner_temperature', 0.3))) },
          ),
          new Promise<string>((_r, reject) => setTimeout(
            () => reject(new Error('expert_timeout')),
            Math.max(1000, this.cfgNumber('agent.model_timeout_ms', 20000)))),
        ]);
        const parsed = safeJson(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
        if (parsed && (parsed.output || Array.isArray(parsed.recommendations))) {
          if (parsed.output && typeof parsed.output === 'object') output = { ...output, ...parsed.output };
          if (Array.isArray(parsed.recommendations) && parsed.recommendations.length) {
            recommendations = parsed.recommendations.map(String).slice(0, 5);
          }
          expertSource = 'model';
        }
      } catch { /* 模型不可用回落模板，明示 source */ }
    }
    const summary = `${def.role}建议已生成（只读，未写业务/未发布/0 积分，来源 ${expertSource}）：${recommendations[0] ?? ''}`;
    return {
      artifactKind: step.tool, artifactRefId: '', summary, actualCredits: 0,
      result: {
        subagent: { id: def.id, role: def.role, tool: def.tool },
        input: summarizeParams(args), output, recommendations,
        readOnly: true, costCredits: 0, source: expertSource, expert_source: expertSource,
      },
    };
  }

  /**
   * 单步确认/重试（陪跑）：approved=true 真执行该步（失败步重试 attempt+1，
   * 换幂等键防业务层 alreadyCharged 误拦；已成功/等待中的步不重复执行）；
   * approved=false 跳过该步并推进下一步。
   */
  async confirmStep(principal: AssistantPrincipal, runId: string, stepId: string, approved: boolean) {
    this.ensureTables();
    const result = await this.confirmStepInternal(principal, runId, stepId, approved);
    return { ...result, run: await this.getRun(principal, runId) };
  }

  private async confirmStepInternal(
    principal: AssistantPrincipal, runId: string, stepId: string, approved: boolean,
    _opts: { fromConfirmation?: boolean } = {},
  ) {
    const run = this.ownedRun(principal, runId);
    if (run.status === 'cancelled') throw new BadRequestException('run 已取消');
    if (run.status === 'awaiting_clarify') throw new BadRequestException('请先回答澄清卡');
    const step: any = this.db.get('SELECT * FROM assistant_steps WHERE id=? AND run_id=?', stepId, runId);
    if (!step) throw new NotFoundException('步骤不存在');
    if (!approved) {
      const res: any = this.db.run(
        "UPDATE assistant_steps SET status='skipped',updated_at=? WHERE id=? AND status IN ('pending','awaiting_confirmation','failed_final')",
        now(), stepId);
      if (res?.changes) {
        this.expirePendingConfirmations(runId, 'step_confirmation', stepId);
        this.emitEvent(principal, runId, 'step.skipped', { stepId, tool: step.tool });
        this.db.run("UPDATE assistant_runs SET status='running',updated_at=? WHERE id=? AND status IN ('awaiting_step_confirmation','failed')",
          now(), runId);
        await this.advanceRun(principal, runId);
      }
      return { ok: true };
    }
    if (['succeeded', 'waiting_external', 'running', 'awaiting_client'].includes(step.status)) {
      return { ok: true, alreadyExecuted: true, status: step.status };
    }
    if (step.status === 'skipped') throw new BadRequestException('该步骤已跳过，不能再执行');
    if (step.status === 'failed_final') {
      const prev = safeJson(step.result_json);
      const attempt = Number(prev?.attempt ?? 1) + 1;
      const res: any = this.db.run(
        "UPDATE assistant_steps SET status='pending',attempt=?,lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status='failed_final'",
        attempt, JSON.stringify({ attempt, retryOf: prev?.error ?? '' }), now(), stepId);
      if (!res?.changes) return { ok: false, alreadyDecided: true };
      this.emitEvent(principal, runId, 'step.retry', { stepId, tool: step.tool, attempt });
    }
    this.db.run("UPDATE assistant_runs SET status='running',updated_at=? WHERE id=? AND status IN ('awaiting_step_confirmation','failed','awaiting_approval')",
      now(), runId);
    await this.advanceRun(principal, runId, stepId);
    const after: any = this.db.get('SELECT status FROM assistant_steps WHERE id=?', stepId);
    const runAfter: any = this.db.get('SELECT status FROM assistant_runs WHERE id=?', runId);
    if (runAfter?.status === 'awaiting_approval') {
      return { ok: false, paused: 'budget_exceeded', status: after?.status };
    }
    return { ok: after?.status !== 'failed_final', status: after?.status };
  }

  /** 取消真取消：状态机落库 + 广播 + 尽量取消外部 job/成片，后续步骤全部跳过 */
  async cancelRun(principal: AssistantPrincipal, runId: string) {
    this.ensureTables();
    const run = this.ownedRun(principal, runId);
    if (['completed', 'cancelled'].includes(run.status)) return { ok: true, run: await this.getRun(principal, runId) };
    const waiting = this.db.all<any>(
      "SELECT * FROM assistant_steps WHERE run_id=? AND status='waiting_external'", runId);
    this.db.tx(() => {
      this.db.run("UPDATE assistant_runs SET status='cancelled',cancelled_at=?,updated_at=? WHERE id=?", now(), now(), runId);
      this.db.run("UPDATE assistant_steps SET status='skipped',lease_until=NULL,updated_at=? WHERE run_id=? AND status IN ('pending','awaiting_confirmation','waiting_external','awaiting_client')", now(), runId);
      this.db.run("UPDATE assistant_confirmations SET status='expired',version=version+1 WHERE run_id=? AND status='pending'", runId);
    });
    // 外部任务尽力真取消（失败不回滚取消状态，终态事件回来也匹配不到已跳过步骤）
    for (const step of waiting) {
      const ref = safeJson(step.result_json)?.externalRef;
      if (!ref?.refId) continue;
      try {
        if (ref.kind === 'job') this.jobs?.cancel(String(ref.refId), run.workspace_id || undefined);
        if (ref.kind === 'production' && run.workspace_id) this.production?.cancel(run.workspace_id, String(ref.refId));
      } catch { /* 外部任务可能已终态 */ }
    }
    this.emitEvent(principal, runId, 'run.cancelled', {});
    return { ok: true, run: await this.getRun(principal, runId) };
  }

  /**
   * 异步终态精确唤醒：只处理 ref 与 waiting_external 步骤记录完全匹配的事件，
   * 无 ref/不匹配一律忽略（不串单）；成功回填产物并自动推进，失败 failed_final 可重试。
   */
  private async onExternalTerminal(kind: string, p: Record<string, any>) {
    const rawStatus = String(p?.status ?? '');
    const status = rawStatus === 'done' || rawStatus === 'partial' ? 'success' : rawStatus;
    if (![...TERMINAL_OK, ...TERMINAL_BAD].includes(status)) return;
    const refId = String(p?.jobId ?? p?.productionJobId ?? p?.refId ?? p?.id ?? '');
    if (!refId) return;
    this.ensureTables();
    if (!this.tableReady) return;
    const waiting = this.db.all<any>(
      `SELECT s.*,r.surface,r.owner_id,r.workspace_id,r.goal,r.mode,r.budget_credits,r.total_credits
       FROM assistant_steps s JOIN assistant_runs r ON r.id=s.run_id
       WHERE s.status='waiting_external' AND r.status<>'cancelled'`);
    for (const step of waiting) {
      const stored = safeJson(step.result_json)?.externalRef;
      if (!matchExternalRef(stored, { kind, refId, jobKind: p?.kind ? String(p.kind) : undefined })) continue;
      await this.settleExternalStep(step, status, p);
    }
  }

  /** 终态结算（事件唤醒与 getRun 对账共用）：回填真实结果/产物，推进或标失败 */
  private async settleExternalStep(step: any, status: string, p: Record<string, any> = {}) {
    const principal: AssistantPrincipal = { surface: step.surface, id: step.owner_id };
    const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', step.run_id);
    if (!run || run.status === 'cancelled') return;
    const prev = safeJson(step.result_json);
    const ref = prev?.externalRef ?? {};
    const ok = TERMINAL_OK.includes(status);
    // 以业务真相回填：jobs 表结果/错误、成片 detail、选题候选
    let jobResult: any = null;
    let jobError = '';
    if (ref.kind === 'job' && this.tableExists('jobs')) {
      const job: any = this.db.get('SELECT status,result,error,credits,refunded FROM jobs WHERE id=?', ref.refId);
      if (job) {
        jobResult = safeJson(job.result);
        jobError = String(job.error ?? '');
        if (job.refunded && prev?.actualCredits) prev.actualCredits = 0;
      }
    }
    if (!ok || status === 'cancelled') {
      let detailError = jobError;
      if (ref.kind === 'production' && this.production && run.workspace_id) {
        try { detailError = String(this.production.detail(run.workspace_id, String(ref.refId))?.error ?? detailError); } catch { /* 忽略 */ }
      }
      const error = detailError || (status === 'cancelled' ? '外部任务已取消' : '外部任务失败');
      // 采集失败降级：明示失败、0 扣费，用委托主题/已有选题继续后续步，不整单 failed
      const degraded = this.degradeTopicsStep(principal, run, step, prev, error, status);
      if (degraded === 'degraded') { await this.advanceRun(principal, step.run_id); return; }
      if (degraded === 'waiting') return;
      // CAS：只结算仍在 waiting_external 的步骤，重复终态事件不重复处理
      const claim: any = this.db.run(
        "UPDATE assistant_steps SET status='failed_final',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status='waiting_external'",
        JSON.stringify({ ...prev, error, retryable: true, externalStatus: status, failedAt: now() }),
        now(), step.id);
      if (!claim?.changes) return;
      this.db.run("UPDATE assistant_runs SET status='failed',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
        step.idx, now(), step.run_id);
      this.inboxStepFailed(principal, step.run_id, step, error);
      this.emitEvent(principal, step.run_id, 'step.failed', {
        stepId: step.id, tool: step.tool, error, retryable: true, externalStatus: status,
      });
      return;
    }
    // 采集无入库结果（partial 零新增）：明示降级用委托主题/已有选题继续，不整单 failed
    if (jobResult?.partial && step.tool === 'user.topics'
      && Number(jobResult.added ?? 0) + Number(jobResult.updated ?? 0) === 0) {
      const error = String(jobResult.reason ?? '采集未返回可用选题');
      const degraded = this.degradeTopicsStep(
        principal, run, step, { ...prev, ...jobResult }, error, status);
      if (degraded === 'degraded') { await this.advanceRun(principal, step.run_id); return; }
      if (degraded === 'waiting') return;
      const claim: any = this.db.run(
        "UPDATE assistant_steps SET status='failed_final',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status='waiting_external'",
        JSON.stringify({ ...prev, ...jobResult, error, retryable: true, externalStatus: status, failedAt: now() }),
        now(), step.id);
      if (!claim?.changes) return;
      this.db.run("UPDATE assistant_runs SET status='failed',current_step=?,updated_at=? WHERE id=? AND status<>'cancelled'",
        step.idx, now(), step.run_id);
      this.inboxStepFailed(principal, step.run_id, step, error);
      this.emitEvent(principal, step.run_id, 'step.failed', {
        stepId: step.id, tool: step.tool, error, retryable: true, externalStatus: status,
      });
      return;
    }
    const enriched: Record<string, any> = { ...prev, ...(jobResult ?? {}) };
    let summary = '';
    let artifactRefId = String(prev?.refId ?? ref.refId ?? '');
    if (step.tool === 'user.topics') {
      // 选题结算只算本次：只认本次 job 回传的 topic_ids，不读整个工作台冒充本次成果
      const topicIds: string[] = Array.isArray(jobResult?.topic_ids) ? jobResult.topic_ids.map(String)
        : Array.isArray(jobResult?.topicIds) ? jobResult.topicIds.map(String) : [];
      let topics: any[] = [];
      if (topicIds.length && this.tableExists('sources')) {
        const ph = topicIds.map(() => '?').join(',');
        topics = this.db.all<any>(
          `SELECT id,platform,title,url,likes,fans,created_at FROM sources
           WHERE workspace_id=? AND id IN (${ph}) ORDER BY likes DESC LIMIT 20`,
          run.workspace_id, ...topicIds);
      }
      enriched.topics = topics;
      enriched.topic_ids = topicIds;
      enriched.added = Number(jobResult?.added ?? 0);
      enriched.updated = Number(jobResult?.updated ?? 0);
      summary = `选题采集完成：本次新增 ${enriched.added}、更新 ${enriched.updated}，本次候选 ${topics.length} 条`;
      artifactRefId = String(ref.refId);
    } else if (step.tool === 'user.publish') {
      // 发布回执终态：done 全成功 / partial 部分成功（明示）才算结算
      let detail: any = null;
      try {
        if (this.publish && run.workspace_id) detail = this.publish.jobDetail(run.workspace_id, String(ref.refId));
      } catch { /* detail 失败以事件状态为准 */ }
      const jobStatus = String(detail?.status ?? status);
      enriched.publish_job_id = String(ref.refId);
      enriched.job_status = jobStatus;
      enriched.published = jobStatus === 'done' || jobStatus === 'success' || status === 'success';
      enriched.partial = jobStatus === 'partial';
      enriched.platforms = detail?.platforms ?? prev?.platforms ?? [];
      summary = enriched.partial
        ? `发布部分成功（回执 partial），请到发布页核对各平台结果`
        : `发布完成（回执 ${jobStatus}）`;
      artifactRefId = String(ref.refId);
    } else if (step.tool === 'user.draft') {
      if (jobResult?.content_id) enriched.content_id = jobResult.content_id;
      if (jobResult?.title) enriched.title = jobResult.title;
      if (jobResult?.body) enriched.body = String(jobResult.body).slice(0, 20000);
      summary = `成稿完成「${enriched.title ?? ''}」`;
      artifactRefId = String(enriched.content_id ?? artifactRefId);
    } else if (step.tool === 'user.cover') {
      if (jobResult?.project_id) enriched.project_id = jobResult.project_id;
      if (Array.isArray(jobResult?.images)) enriched.images = jobResult.images;
      summary = `封面完成「${prev?.title ?? ''}」${Array.isArray(jobResult?.images) ? `，${jobResult.images.length} 张` : ''}`;
      artifactRefId = String(enriched.project_id ?? artifactRefId);
    } else if (step.tool === 'user.repurpose') {
      if (jobResult?.output_id) enriched.output_id = jobResult.output_id;
      enriched.format = prev?.format ?? enriched.format ?? 'wechat';
      // 验收回查：摘要/封面提示词/发布文案以产物 payload 为准，不自报
      try {
        const oid = String(enriched.output_id ?? '');
        if (oid && this.tableExists('repurpose_outputs')) {
          const row: any = this.db.get('SELECT payload_json FROM repurpose_outputs WHERE id=?', oid);
          const payload = safeJson(row?.payload_json);
          enriched.digest = payload.digest ?? '';
          enriched.summary = payload.digest ?? '';
          enriched.caption = payload.caption ?? '';
          enriched.cover_prompt = payload.cover?.prompt ?? payload.cover_prompt ?? '';
        }
      } catch { /* 回查失败由验收层判缺项，不假成功 */ }
      summary = `一稿多吃完成（${prev?.format ?? ''}）`;
      artifactRefId = String(enriched.output_id ?? artifactRefId);
    } else if (step.tool === 'user.production') {
      let detail: any = null;
      try {
        if (this.production && run.workspace_id) detail = this.production.detail(run.workspace_id, String(ref.refId));
      } catch { /* detail 失败不阻断结算，事件状态为准 */ }
      if (detail) {
        enriched.output_url = detail.output_url ?? '';
        enriched.srt_url = detail.srt_url ?? '';
        enriched.output_name = detail.output_name ?? '';
        enriched.title = detail.title ?? enriched.title ?? '';
        if (detail.credits?.cost !== undefined) enriched.actualCredits = Number(detail.credits.cost ?? 0);
      }
      summary = `成片完成「${enriched.title ?? ''}」`;
      artifactRefId = String(ref.refId);
    } else {
      summary = `${step.tool} 完成`;
    }
    const claim: any = this.db.run(
      "UPDATE assistant_steps SET status='succeeded',lease_until=NULL,result_json=?,updated_at=? WHERE id=? AND status='waiting_external'",
      JSON.stringify({ ...enriched, refId: artifactRefId, externalStatus: status, finishedAt: now() }),
      now(), step.id);
    if (!claim?.changes) return;
    this.upsertArtifact(step.run_id, step.id, step.tool.replace(/^user\./, ''), artifactRefId, summary);
    this.db.run("UPDATE assistant_runs SET status='running',updated_at=? WHERE id=? AND status<>'cancelled'",
      now(), step.run_id);
    this.emitEvent(principal, step.run_id, 'step.completed', {
      stepId: step.id, tool: step.tool, refId: artifactRefId, summary,
    });
    await this.advanceRun(principal, step.run_id);
  }

  /** getRun 对账：事件丢失/服务重启后，按业务真相结算已终态的 waiting 步骤 */
  private async reconcileWaiting(principal: AssistantPrincipal, runId: string) {
    const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId);
    if (!run || run.status === 'cancelled') return;
    const waiting = this.db.all<any>(
      `SELECT s.*,r.surface,r.owner_id FROM assistant_steps s JOIN assistant_runs r ON r.id=s.run_id
       WHERE s.run_id=? AND s.status='waiting_external'`, runId);
    for (const step of waiting) {
      const ref = safeJson(step.result_json)?.externalRef;
      if (!ref?.refId) continue;
      try {
        if (ref.kind === 'job' && this.tableExists('jobs')) {
          const job: any = this.db.get('SELECT status FROM jobs WHERE id=?', ref.refId);
          if (job && [...TERMINAL_OK, ...TERMINAL_BAD].includes(String(job.status))) {
            await this.settleExternalStep(step, String(job.status));
          }
        } else if (ref.kind === 'production' && this.production && run.workspace_id) {
          const detail: any = this.production.detail(run.workspace_id, String(ref.refId));
          if (detail && [...TERMINAL_OK, ...TERMINAL_BAD].includes(String(detail.status))) {
            await this.settleExternalStep(step, String(detail.status));
          }
        } else if (ref.kind === 'publish' && this.publish && run.workspace_id) {
          const detail: any = this.publish.jobDetail(run.workspace_id, String(ref.refId));
          const st = String(detail?.status ?? '');
          if (st === 'done') await this.settleExternalStep(step, 'success');
          else if (st === 'partial') await this.settleExternalStep(step, 'success');
          else if (st === 'failed') await this.settleExternalStep(step, 'failed');
          // pending/sent = 等回执，不假成功
        }
      } catch { /* 对账失败不阻断快照返回 */ }
    }
  }

  /* ---------------- 快照 / 事件补拉（断线恢复） ---------------- */

  private ownedRun(principal: AssistantPrincipal, runId: string): any {
    const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', runId);
    if (!run) throw new NotFoundException('run 不存在');
    if (run.surface !== principal.surface || run.owner_id !== principal.id) {
      throw new ForbiddenException('run 不属于当前身份');
    }
    return run;
  }

  async getRun(principal: AssistantPrincipal, runId: string, detail: 'summary' | 'detail' = 'detail') {
    this.ensureTables();
    this.ownedRun(principal, runId);
    await this.reconcileWaiting(principal, runId);
    const run = this.ownedRun(principal, runId);
    const { publish_preauth_json: _preauthJson, ...runRest } = run;
    return {
      ...runRest,
      publishPreauth: this.publishPreauthSummary(this.parsePublishPreauth(run)),
      spentCredits: this.spentCredits(runId),
      spent_credits: this.spentCredits(runId),
      budget_credits: run.budget_credits ?? null,
      steps: this.db.all<any>('SELECT * FROM assistant_steps WHERE run_id=? ORDER BY idx', runId)
        .map((s) => {
          const result = s.result_json ? safeJson(s.result_json) : null;
          const slim = detail === 'summary' && result
            ? { ...result, body: undefined, topics: Array.isArray(result.topics) ? result.topics.slice(0, 3) : result.topics }
            : result;
          return {
            ...s,
            title: toolFor(run.surface, s.tool)?.title ?? s.tool,
            tool_kind: s.tool_kind || (toolFor(run.surface, s.tool) ? toolKindOf(toolFor(run.surface, s.tool)!) : 'server'),
            args: safeJson(s.args_json),
            result: slim,
          };
        }),
      confirmations: this.db.all<any>(
        "SELECT * FROM assistant_confirmations WHERE run_id=? AND status='pending' ORDER BY created_at", runId)
        .map((c) => this.presentConfirmation(c)),
      artifacts: this.db.all('SELECT * FROM assistant_artifacts WHERE run_id=? ORDER BY created_at', runId),
    };
  }

  listRuns(principal: AssistantPrincipal) {
    this.ensureTables();
    return this.db.all<any>(
      'SELECT * FROM assistant_runs WHERE surface=? AND owner_id=? ORDER BY created_at DESC LIMIT 50',
      principal.surface, principal.id,
    ).map((run) => {
      const { publish_preauth_json: _j, ...rest } = run;
      return { ...rest, publishPreauth: this.publishPreauthSummary(this.parsePublishPreauth(run)) };
    });
  }

  eventsSince(principal: AssistantPrincipal, runId: string, sinceSeq = 0) {
    this.ensureTables();
    this.ownedRun(principal, runId);
    return this.db.all(
      'SELECT seq,type,payload_json,created_at FROM assistant_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 500',
      runId, Math.max(0, Math.floor(sinceSeq) || 0),
    ).map((e: any) => ({ seq: e.seq, type: e.type, payload: safeJson(e.payload_json), at: e.created_at }));
  }

  private emitEvent(principal: AssistantPrincipal, runId: string, type: string, payload: any) {
    // seq 唯一约束下冲突重试（并发 emit 不丢事件、不重号）
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const seq = Number(this.db.get<any>(
          'SELECT COALESCE(MAX(seq),0)+1 AS n FROM assistant_events WHERE run_id=?', runId)?.n ?? 1);
        this.db.run('INSERT INTO assistant_events (id,run_id,seq,type,payload_json,created_at) VALUES (?,?,?,?,?,?)',
          uid(), runId, seq, type, JSON.stringify(payload ?? {}), now());
        this.realtime.emitToPrincipal(principal.surface, principal.id, 'assistant:event',
          { runId, seq, type, payload });
        this.realtime.emitToPrincipal(principal.surface, principal.id, 'agent:event',
          { run_id: runId, seq, type, payload });
        return;
      } catch (e: any) {
        if (!String(e?.message ?? e).includes('UNIQUE')) break;
      }
    }
    /* 事件落库失败不拖垮主流程，HTTP 快照仍为准 */
  }

  /* ---------------- 恢复 / client 验真 / 暂停重试 ---------------- */

  /** 启动与周期恢复：running 租约过期回收、waiting_external 全量对账、awaiting_client 超时回收 */
  async recoverStaleSteps() {
    this.ensureTables();
    if (!this.tableReady) return { recovered: 0, reconciled: 0 };
    let recovered = 0;
    const stale = this.db.all<any>(
      `SELECT s.*,r.surface,r.owner_id,r.workspace_id,r.goal FROM assistant_steps s
       JOIN assistant_runs r ON r.id=s.run_id
       WHERE s.status IN ('running','awaiting_client')
         AND s.lease_until IS NOT NULL AND s.lease_until < ?
         AND r.status<>'cancelled'`, now());
    for (const step of stale) {
      const principal: AssistantPrincipal = { surface: step.surface, id: step.owner_id };
      const run: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', step.run_id);
      if (!run) continue;
      this.failStep(principal, run, step,
        step.status === 'awaiting_client'
          ? '前端动作回填超时，未验真不报成功，可重试'
          : '步骤租约过期（进程中断），已回收为可重试失败', true);
      recovered++;
    }
    let reconciled = 0;
    const waitingRuns = this.db.all<any>(
      `SELECT DISTINCT s.run_id,r.surface,r.owner_id FROM assistant_steps s
       JOIN assistant_runs r ON r.id=s.run_id
       WHERE s.status='waiting_external' AND r.status<>'cancelled' LIMIT 100`);
    for (const w of waitingRuns) {
      await this.reconcileWaiting({ surface: w.surface, id: w.owner_id }, w.run_id);
      reconciled++;
    }
    return { recovered, reconciled };
  }

  /**
   * client 工具回填验真：导航类可自报（verified=false 明示）；
   * 写操作（save_topic）回查业务真相，查不到不报成功。
   */
  async submitClientResult(
    principal: AssistantPrincipal, runId: string, stepId: string, body: any = {},
  ) {
    this.ensureTables();
    const run = this.ownedRun(principal, runId);
    const step: any = this.db.get(
      'SELECT * FROM assistant_steps WHERE id=? AND run_id=?', stepId, runId);
    if (!step) throw new NotFoundException('步骤不存在');
    if (step.status !== 'awaiting_client') {
      return { ok: false, already_decided: true, status: step.status, run: await this.getRun(principal, runId) };
    }
    const args = safeJson(step.args_json);
    const claimedOk = body?.ok !== false && body?.status !== 'failed';
    const kind = clientVerificationKind(step.tool);
    let verified = false;
    let verifyNote = '';
    if (claimedOk && kind === 'verify_write') {
      if (step.tool === 'client.save_topic') {
        const sourceId = String(args.source_id ?? body?.source_id ?? '');
        const row: any = sourceId && this.tableExists('sources')
          ? this.db.get('SELECT id,saved,workspace_id FROM sources WHERE id=?', sourceId) : null;
        verified = !!row && Number(row.saved) === 1
          && (!run.workspace_id || String(row.workspace_id) === String(run.workspace_id));
        verifyNote = verified ? '已回查加入素材库（sources.saved=1）' : '回查未确认加入素材库（sources.saved≠1 或不属本工作台）';
      } else {
        verifyNote = '该 client 写操作无后端验真路径，不报成功';
      }
      if (!verified) {
        this.failStep(principal, run, step, `client 回填未验真：${verifyNote}`, true);
        return { ok: false, verified: false, note: verifyNote, run: await this.getRun(principal, runId) };
      }
    }
    if (!claimedOk) {
      this.failStep(principal, run, step,
        String(body?.error ?? '前端动作执行失败'), true);
      return { ok: false, verified: false, run: await this.getRun(principal, runId) };
    }
    const prev = safeJson(step.result_json);
    const claim: any = this.db.run(
      `UPDATE assistant_steps SET status='succeeded',lease_until=NULL,result_json=?,updated_at=?
       WHERE id=? AND status='awaiting_client'`,
      JSON.stringify({
        ...prev, client_result: body?.result ?? body ?? {}, verified,
        verification: kind, verify_note: verifyNote || '导航类自报，未做业务验真',
        finishedAt: now(),
      }), now(), stepId);
    if (!claim?.changes) return { ok: false, already_decided: true, run: await this.getRun(principal, runId) };
    this.upsertArtifact(runId, stepId, step.tool, '', `${step.tool} 前端已执行（${verified ? '已验真' : '自报'}）`);
    this.emitEvent(principal, runId, 'step.completed', {
      stepId, tool: step.tool, verified, verification: kind,
    });
    this.db.run("UPDATE assistant_runs SET status='running',updated_at=? WHERE id=? AND status='awaiting_client'",
      now(), runId);
    this.kickAdvance(principal, runId);
    return { ok: true, verified, run: await this.getRun(principal, runId) };
  }

  async pauseRun(principal: AssistantPrincipal, runId: string) {
    this.ensureTables();
    const run = this.ownedRun(principal, runId);
    if (['completed', 'cancelled'].includes(run.status)) {
      return { ok: true, run: await this.getRun(principal, runId) };
    }
    this.db.run("UPDATE assistant_runs SET status='paused',updated_at=? WHERE id=?", now(), runId);
    this.emitEvent(principal, runId, 'run.paused', {});
    return { ok: true, run: await this.getRun(principal, runId) };
  }

  async retryRun(principal: AssistantPrincipal, runId: string) {
    this.ensureTables();
    const run = this.ownedRun(principal, runId);
    const failed: any = this.db.get(
      "SELECT * FROM assistant_steps WHERE run_id=? AND status='failed_final' ORDER BY idx LIMIT 1", runId);
    this.db.run(
      "UPDATE assistant_runs SET status='running',updated_at=? WHERE id=? AND status IN ('paused','failed','awaiting_approval','awaiting_step_confirmation')",
      now(), runId);
    if (failed) return this.confirmStep(principal, runId, failed.id, true);
    this.kickAdvance(principal, runId);
    return { ok: true, run: await this.getRun(principal, runId) };
  }
  /* ---------------- 管理端：研判 / 退分闭环 ---------------- */

  adminFailures() {
    if (!this.tableExists('jobs')) return { failures: [], note: 'jobs 表未就绪' };
    try {
      return {
        failures: this.db.all(
          `SELECT type,status,COUNT(*) AS n FROM jobs
           WHERE status='failed' AND created_at>=datetime('now','-7 day')
           GROUP BY type,status ORDER BY n DESC LIMIT 20`),
      };
    } catch { return { failures: [] }; }
  }

  adminCreditsScan() {
    if (!this.tableExists('admin_plugin_proposals')) return { proposals: [], note: '提议表未就绪' };
    const proposals = this.db.all<any>(
      `SELECT id,plugin_id,action,title,detail_json,status,created_at FROM admin_plugin_proposals
       WHERE action='refund-proposal' AND status IN ('pending','approved_manual')
       ORDER BY created_at DESC LIMIT 100`,
    ).map((p) => ({ ...p, detail: safeJson(p.detail_json), detail_json: undefined }));
    return { proposals, note: '只提议不自动退；确认后宿主执行并回读账本（高风险永不预授权）' };
  }

  /** 退分 dry-run：生成确认卡（绑定 proposalId 与金额哈希），不执行 */
  async refundDryRun(principal: AssistantPrincipal, proposalId: string) {
    this.ensureTables();
    if (principal.surface !== 'admin') throw new ForbiddenException('仅管理端');
    const p: any = this.db.get('SELECT * FROM admin_plugin_proposals WHERE id=?', proposalId);
    if (!p) throw new NotFoundException('提议不存在');
    if (!['pending', 'approved_manual'].includes(p.status)) {
      throw new BadRequestException(`提议已处理（${p.status}），不可重复退分`);
    }
    const detail = safeJson(p.detail_json);
    const amount = Math.max(0, Math.floor(Number(detail?.suggestedRefund ?? 0)));
    const userId = String(detail?.userId ?? '');
    if (!userId || amount <= 0) throw new BadRequestException('提议缺少 userId/退分金额，无法执行');
    const bal: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', userId);
    const run = await this.createRun(principal, {
      goal: `退分提议 ${proposalId} dry-run`, steps: [{ tool: 'admin.inspect', args: {} }],
      budgetCredits: 0,
    });
    const runRow: any = this.db.get('SELECT * FROM assistant_runs WHERE id=?', run.run.id);
    const confirmation = this.createConfirmation(principal, run.run.id, 'refund_execute',
      `确认退 ${amount} 积分给用户 ${userId.slice(0, 12)}…？`,
      this.confirmationPayload(runRow, [{ tool: 'admin.refund_execute', args: { proposalId }, credits: 0 }], {
        title: `确认退 ${amount} 积分给用户 ${userId.slice(0, 12)}…？`,
        kind: 'refund_execute',
        proposalId, userId, amount,
        balanceBefore: Number(bal?.credits ?? 0),
        balanceAfter: Number(bal?.credits ?? 0) + amount,
      }));
    return {
      dryRun: true, proposalId, userId, amount,
      balanceBefore: Number(bal?.credits ?? 0), balanceAfter: Number(bal?.credits ?? 0) + amount,
      runId: run.run.id, confirmation: this.presentConfirmation(confirmation),
    };
  }

  /** 确认后宿主执行退分：幂等 reference 防重退，事务更新余额+账本+提议状态，回读验证 */
  executeRefund(principal: AssistantPrincipal, proposalId: string) {
    if (principal.surface !== 'admin') throw new ForbiddenException('仅管理端');
    const p: any = this.db.get('SELECT * FROM admin_plugin_proposals WHERE id=?', proposalId);
    if (!p) throw new NotFoundException('提议不存在');
    const detail = safeJson(p.detail_json);
    const amount = Math.max(0, Math.floor(Number(detail?.suggestedRefund ?? 0)));
    const userId = String(detail?.userId ?? '');
    if (!userId || amount <= 0) throw new BadRequestException('提议缺少 userId/退分金额');
    const reference = `assistant_refund:${proposalId}`;
    const existing: any = this.db.get(
      "SELECT id,delta,balance_after FROM ledger WHERE kind='refund' AND reference=?", reference);
    if (existing) {
      return { ok: true, alreadyExecuted: true, reference, amount: existing.delta, balanceAfter: existing.balance_after };
    }
    let balanceAfter = 0;
    this.db.tx(() => {
      const bal: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', userId);
      balanceAfter = Number(bal?.credits ?? 0) + amount;
      if (bal) this.db.run('UPDATE balances SET credits=? WHERE user_id=?', balanceAfter, userId);
      else this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,?)', userId, balanceAfter);
      const ws: any = this.db.get('SELECT workspace_id FROM members WHERE user_id=? ORDER BY rowid LIMIT 1', userId);
      this.db.run(
        `INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        uid(), userId, ws?.workspace_id ?? '', 'refund', reference,
        `AI助手退分（提议 ${proposalId.slice(0, 8)}，管理员确认）`, amount, balanceAfter, now());
      this.db.run(
        "UPDATE admin_plugin_proposals SET status='executed',decided_by=?,decided_at=? WHERE id=?",
        principal.id, now(), proposalId);
    });
    const readback: any = this.db.get(
      "SELECT delta,balance_after FROM ledger WHERE kind='refund' AND reference=?", reference);
    const balNow: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', userId);
    return {
      ok: true, alreadyExecuted: false, reference, amount,
      balanceAfter, readback, balanceNow: Number(balNow?.credits ?? 0),
      verified: Number(readback?.balance_after) === balanceAfter,
    };
  }
}

function safeJson(v: unknown): any {
  try { return typeof v === 'string' ? JSON.parse(v || '{}') : (v ?? {}); } catch { return {}; }
}
