import {
  BadRequestException, ConflictException, ForbiddenException, HttpException,
  Injectable, Logger, NotFoundException, OnModuleInit, Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { AssistantService } from '../assistant/assistant.service';
import { RealtimeService } from '../realtime/realtime.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { BillingService } from '../billing/billing.service';
import { aggregateBatchStatus } from '../assistant/agent-policy';
import {
  mediaUnderstandingDecision, quoteBatch, seqIntegrity,
  topicScheduleDue, validatePluginToolManifest,
} from './assistant-p2-policy';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/**
 * AI 助手 P2（梦媒侧新增模块，不改 P0/P1 assistant 文件）：
 * 插件工具开放注册、批量量产、定时选题、语音/图像理解入口、trace/多实例预留。
 * 约束：后端定流程/价格/权限；批量整单预算封顶、失败单条隔离；
 * 定时选题只读已有素材不自动发布；媒体理解有上游才真调、未配明示；
 * 高风险永不预授权，插件不执行任意代码。
 */
@Injectable()
export class AssistantP2Service implements OnModuleInit {
  private readonly logger = new Logger(AssistantP2Service.name);
  private tableReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly assistant: AssistantService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly billing?: BillingService,
  ) {}

  onModuleInit() {
    this.ensureTables();
    // 定时选题：调度注册表每分钟检查，到期只读已有素材生成建议，不自动发布/不采集扣费
    this.realtime?.registerTask({
      id: 'assistant-topic-schedule',
      title: '助手定时选题（只读）',
      intervalMs: 60_000,
      enabled: true,
      run: () => this.runDueTopicSchedules(),
    });
  }

  ensureTables() {
    if (this.tableReady) return;
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS assistant_plugin_tools (
          id TEXT PRIMARY KEY, surface TEXT NOT NULL, owner_id TEXT NOT NULL,
          manifest_json TEXT NOT NULL, enabled INTEGER DEFAULT 0,
          created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_plugin_invocations (
          id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, surface TEXT NOT NULL,
          owner_id TEXT NOT NULL, status TEXT DEFAULT 'pending',
          payload_json TEXT DEFAULT '{}', version INTEGER DEFAULT 1,
          decided_by TEXT DEFAULT '', decided_at TEXT, created_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_batches (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace_id TEXT DEFAULT '',
          status TEXT DEFAULT 'awaiting_approval', total_credits INTEGER DEFAULT 0,
          budget_credits INTEGER, cap_credits INTEGER DEFAULT 0,
          created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_batch_items (
          id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, idx INTEGER NOT NULL,
          title TEXT NOT NULL, credits INTEGER DEFAULT 0,
          status TEXT DEFAULT 'pending', run_id TEXT DEFAULT '', error TEXT DEFAULT '',
          created_at TEXT, updated_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_assistant_batch_items ON assistant_batch_items(batch_id, idx);
        CREATE TABLE IF NOT EXISTS assistant_topic_schedules (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace_id TEXT DEFAULT '',
          keyword TEXT NOT NULL, time TEXT DEFAULT '08:30', enabled INTEGER DEFAULT 1,
          last_run_date TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_topic_suggestions (
          id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, owner_id TEXT NOT NULL,
          workspace_id TEXT DEFAULT '', title TEXT NOT NULL, source TEXT DEFAULT '',
          created_at TEXT);
        CREATE TABLE IF NOT EXISTS assistant_media_requests (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL,
          ref_id TEXT DEFAULT '', status TEXT DEFAULT '', message TEXT DEFAULT '',
          created_at TEXT);
      `);
      this.tableReady = true;
    } catch { /* DB 未就绪时下次重试 */ }
  }

  private cfgNumber(key: string, fallback: number): number {
    try { return this.config?.getNumber(key, fallback) ?? fallback; } catch { return fallback; }
  }
  private cfgBool(key: string, fallback: boolean): boolean {
    try { return this.config?.getBool(key, fallback) ?? fallback; } catch { return fallback; }
  }
  private cfgString(key: string, fallback = ''): string {
    try { return this.config?.getString(key, fallback) ?? fallback; } catch { return fallback; }
  }
  private countSafe(sql: string, ...args: any[]): number {
    try { return Number(this.db.get<any>(sql, ...args)?.n ?? 0); } catch { return 0; }
  }
  private tableExists(name: string): boolean {
    try { return !!this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name); }
    catch { return false; }
  }

  /* ---------------- 插件工具开放注册 ---------------- */

  registerPluginTool(principal: any, rawManifest: any) {
    this.ensureTables();
    const v = validatePluginToolManifest(rawManifest);
    if (v.ok === false) throw new BadRequestException(v.error);
    if (v.manifest.surface !== principal.surface) {
      throw new ForbiddenException(`插件工具 surface=${v.manifest.surface} 与当前 ${principal.surface} 不匹配（隔离）`);
    }
    if (this.db.get('SELECT id FROM assistant_plugin_tools WHERE id=?', v.manifest.id)) {
      throw new ConflictException(`插件工具已注册：${v.manifest.id}`);
    }
    this.db.run(
      'INSERT INTO assistant_plugin_tools (id,surface,owner_id,manifest_json,enabled,created_at,updated_at) VALUES (?,?,?,?,0,?,?)',
      v.manifest.id, principal.surface, principal.id, JSON.stringify(v.manifest), now(), now());
    return { ...v.manifest, enabled: false, note: '默认关闭；启用需显式确认权限' };
  }

  listPluginTools(principal: any) {
    this.ensureTables();
    // owner 校验：只看自己注册的插件工具，不串他人
    return this.db.all<any>(
      'SELECT * FROM assistant_plugin_tools WHERE surface=? AND owner_id=? ORDER BY created_at',
      principal.surface, principal.id)
      .map((r) => ({
        ...JSON.parse(r.manifest_json), enabled: !!r.enabled, owner_id: r.owner_id,
        permissions: JSON.parse(r.manifest_json).permissions ?? [],
      }));
  }

  private ownedPluginTool(principal: any, id: string) {
    const row = this.db.get<any>(
      'SELECT * FROM assistant_plugin_tools WHERE id=? AND surface=? AND owner_id=?',
      id, principal.surface, principal.id);
    if (!row) throw new NotFoundException('插件工具不存在或不属于当前用户');
    return row;
  }

  setPluginToolEnabled(principal: any, id: string, body: any = {}) {
    this.ensureTables();
    const row = this.ownedPluginTool(principal, id);
    const enabled = body?.enabled === true;
    if (enabled) {
      // 权限声明逐项确认：confirm_permissions 必须覆盖 manifest 全部权限
      const manifest = JSON.parse(row.manifest_json);
      const confirmed: string[] = Array.isArray(body?.confirm_permissions)
        ? body.confirm_permissions.map(String)
        : Array.isArray(body?.confirmPermissions) ? body.confirmPermissions.map(String) : [];
      const missing = (manifest.permissions ?? []).filter((p: string) => !confirmed.includes(p));
      if (body?.confirmPermissions !== true && missing.length) {
        throw new BadRequestException(
          `启用插件工具需逐项确认权限，缺少：${missing.join(', ')}（confirm_permissions 数组）`);
      }
    }
    this.db.run('UPDATE assistant_plugin_tools SET enabled=?, updated_at=? WHERE id=?',
      enabled ? 1 : 0, now(), id);
    return { id, enabled, decided_by: principal.id };
  }

  async invokePluginTool(principal: any, id: string, args: any = {}, workspaceId = '') {
    this.ensureTables();
    const row = this.ownedPluginTool(principal, id);
    if (!row.enabled) throw new ForbiddenException('插件工具默认关闭，未启用不能调用');
    const manifest = JSON.parse(row.manifest_json);
    if (manifest.risk !== 'read') {
      const invocationId = uid();
      this.db.run(
        `INSERT INTO assistant_plugin_invocations
         (id,tool_id,surface,owner_id,status,payload_json,version,created_at)
         VALUES (?,?,?,?,?,?,1,?)`,
        invocationId, id, principal.surface, principal.id, 'pending',
        JSON.stringify({ goal: String(args?.goal ?? manifest.name), preauth: false }), now());
      return {
        status: 'awaiting_confirmation', executed: false, invocationId,
        note: '非只读插件工具只生成提议，确认后由宿主执行；高风险永不预授权',
      };
    }
    // 成本扣费：manifest 自报成本经后端封顶后走账本扣费（幂等 reference），余额不足明示
    const costCap = Math.max(0, Math.floor(this.cfgNumber('assistant.plugin_tool_cost_cap_credits', 50)));
    const cost = Math.max(0, Math.floor(Number(manifest.costCredits ?? manifest.cost_credits ?? 0) || 0));
    if (cost > costCap) {
      throw new BadRequestException(`插件工具成本 ${cost} 超过后端封顶 ${costCap} 积分，拒绝调用`);
    }
    const invocationId = uid();
    let balanceAfter: number | null = null;
    if (cost > 0) {
      if (!this.billing) throw new Error('计费服务未注入，插件工具未执行（不假成功）');
      const bal: any = this.db.get('SELECT credits FROM balances WHERE user_id=?', principal.id);
      if (Number(bal?.credits ?? 0) < cost) {
        const err: any = new BadRequestException(
          `积分不足：插件工具需 ${cost} 积分，余额 ${Number(bal?.credits ?? 0)}`);
        err.status = 402;
        throw err;
      }
      balanceAfter = this.billing.charge(
        'plugin_tool', `插件工具 ${manifest.name}`, cost,
        `plugin_tool:${invocationId}`, workspaceId, principal.id,
        { plugin_tool_id: id, cost_credits: cost, cap_credits: costCap });
    }
    this.db.run(
      `INSERT INTO assistant_plugin_invocations
       (id,tool_id,surface,owner_id,status,payload_json,version,created_at)
       VALUES (?,?,?,?,?,?,1,?)`,
      invocationId, id, principal.surface, principal.id, 'completed',
      JSON.stringify({ cost_credits: cost, balance_after: balanceAfter }), now());
    // 只读内置 handler：复用助手 ContextPack，不执行任意代码
    const context = this.assistant.contextPack(principal, workspaceId);
    const result = manifest.handler === 'user.context' ? context
      : manifest.handler === 'user.assets' ? (context as any).assets ?? context
      : manifest.handler === 'user.quote' ? (context as any).pricing ?? context
      : manifest.handler === 'user.review' ? (context as any).aggregates ?? context
      : context;
    return {
      status: 'completed', executed: true, handler: manifest.handler,
      invocation_id: invocationId,
      cost_credits: cost, costCredits: cost, balance_after: balanceAfter, result,
    };
  }

  decidePluginInvocation(principal: any, invocationId: string, body: any = {}) {
    this.ensureTables();
    const approved = body?.approved === true;
    const version = Math.floor(Number(body?.version) || 0);
    const r = this.db.run(
      `UPDATE assistant_plugin_invocations
       SET status=?, decided_by=?, decided_at=?, version=version+1
       WHERE id=? AND surface=? AND owner_id=? AND status='pending' AND (?=0 OR version=?)`,
      approved ? 'approved' : 'rejected', principal.id, now(), invocationId,
      principal.surface, principal.id, version, version) as any;
    if (!r?.changes) throw new ConflictException('提议已被处理或版本已变化（CAS 先到先得）');
    return {
      invocationId, approved, executed: false,
      note: approved ? '提议已批准；助手不直接执行，请在宿主页面完成' : '提议已拒绝，未执行',
    };
  }

  /* ---------------- 批量量产 ---------------- */

  createBatch(principal: any, body: any = {}) {
    this.ensureTables();
    if (principal.surface !== 'user') throw new ForbiddenException('批量量产仅用户端');
    const titles: string[] = Array.isArray(body?.titles) ? body.titles
      : Array.isArray(body?.topics) ? body.topics.map((t: any) => t?.title ?? t) : [];
    const capCredits = Math.max(1, Math.floor(this.cfgNumber('assistant.batch_cap_credits', 500)));
    const maxItems = Math.max(1, Math.min(50, Math.floor(this.cfgNumber('assistant.batch_max_items', 20))));
    const member = (() => {
      try {
        const bal: any = this.db.get('SELECT member_sku,member_expires_at FROM balances WHERE user_id=?', principal.id);
        return !!(bal?.member_sku && (!bal.member_expires_at || bal.member_expires_at > now()));
      } catch { return false; }
    })();
    const quote = quoteBatch({
      titles, member, budgetCredits: body?.budget_credits ?? body?.budgetCredits, capCredits, maxItems,
    });
    if (quote.ok === false) throw new BadRequestException(quote.error);
    const batchId = uid();
    const workspaceId = String(body?.workspace_id ?? body?.workspaceId ?? '');
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO assistant_batches
         (id,owner_id,workspace_id,status,total_credits,budget_credits,cap_credits,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        batchId, principal.id, workspaceId,
        quote.allowed ? 'approved' : 'awaiting_approval',
        quote.totalCredits, quote.budgetCredits, quote.capCredits, now(), now());
      quote.items.forEach((item, idx) => {
        this.db.run(
          `INSERT INTO assistant_batch_items
           (id,batch_id,idx,title,credits,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
          uid(), batchId, idx, item.title, item.credits, 'pending', now(), now());
      });
    });
    return { batch: this.getBatch(principal, batchId), quote };
  }

  getBatch(principal: any, batchId: string) {
    this.ensureTables();
    const b = this.db.get<any>(
      'SELECT * FROM assistant_batches WHERE id=? AND owner_id=?', batchId, principal.id);
    if (!b) throw new NotFoundException('批次不存在或不属于当前用户');
    const items = this.db.all<any>(
      'SELECT * FROM assistant_batch_items WHERE batch_id=? ORDER BY idx', batchId)
      .map((i) => ({
        id: i.id, idx: i.idx, title: i.title, credits: i.credits,
        status: i.status, runId: i.run_id || null, error: i.error || null,
      }));
    // 子 run 终态聚合：建完 run 不等于批次完成（修假 completed）
    const runStatuses = items.map((i) => {
      if (!i.runId) return i.status === 'failed' ? 'failed' : 'pending';
      const run: any = this.db.get('SELECT status FROM assistant_runs WHERE id=?', i.runId);
      return run ? String(run.status) : 'failed';
    });
    const aggregated = b.status === 'awaiting_approval' ? b.status
      : aggregateBatchStatus(runStatuses);
    if (aggregated !== b.status && b.status !== 'awaiting_approval') {
      this.db.run('UPDATE assistant_batches SET status=?,updated_at=? WHERE id=?',
        aggregated, now(), batchId);
      b.status = aggregated;
    }
    const done = runStatuses.filter((st) => ['completed', 'failed', 'cancelled'].includes(st)).length;
    return {
      id: b.id, status: b.status, workspaceId: b.workspace_id,
      totalCredits: b.total_credits, budgetCredits: b.budget_credits, capCredits: b.cap_credits,
      progress: { total: items.length, done, failed: runStatuses.filter((st) => ['failed', 'cancelled'].includes(st)).length, run_statuses: runStatuses },
      items, createdAt: b.created_at, updatedAt: b.updated_at,
    };
  }

  listBatches(principal: any) {
    this.ensureTables();
    return this.db.all<any>(
      'SELECT id FROM assistant_batches WHERE owner_id=? ORDER BY created_at DESC LIMIT 50', principal.id)
      .map((r) => this.getBatch(principal, r.id));
  }

  /**
   * 启动批次：整单预算已批准才逐条建陪跑 run（每条预算=该条后端报价）；
   * 单条失败只标记该条，不拖垮整批；发布仍走各 run 的确认/预授权口径。
   */
  async startBatch(principal: any, batchId: string, body: any = {}) {
    this.ensureTables();
    const batch = this.getBatch(principal, batchId);
    if (batch.status === 'awaiting_approval') {
      const budget = Math.max(0, Math.floor(Number(body?.budget_credits ?? body?.budgetCredits) || 0));
      if (body?.approved !== true || budget < batch.totalCredits || batch.totalCredits > batch.capCredits) {
        throw new ConflictException(
          `整单未批准：总价 ${batch.totalCredits} 积分，封顶 ${batch.capCredits}，需 approved=true 且 budgetCredits>=总价`);
      }
      this.db.run(
        "UPDATE assistant_batches SET status='approved', budget_credits=?, updated_at=? WHERE id=? AND status='awaiting_approval'",
        budget, now(), batchId);
    } else if (batch.status !== 'approved') {
      throw new ConflictException(`批次状态 ${batch.status} 不能启动`);
    }
    this.db.run("UPDATE assistant_batches SET status='running', updated_at=? WHERE id=?", now(), batchId);
    for (const item of batch.items) {
      if (item.status !== 'pending') continue;
      try {
        const created: any = await this.assistant.createRun(principal, {
          goal: item.title,
          workspace_id: batch.workspaceId || undefined,
          autonomy_level: 'semi_auto', source: 'batch', plan_source: 'batch',
          budget_credits: item.credits,
        }, { server_authorized: true, budget_cap_credits: item.credits });
        this.db.run(
          "UPDATE assistant_batch_items SET status='created', run_id=?, updated_at=? WHERE id=?",
          created?.run?.id ?? '', now(), item.id);
      } catch (e) {
        // 失败单条隔离：记录错误继续下一条
        this.db.run(
          "UPDATE assistant_batch_items SET status='failed', error=?, updated_at=? WHERE id=?",
          String((e as Error)?.message ?? e).slice(0, 500), now(), item.id);
      }
    }
    // 不假 completed：批次状态由子 run 终态聚合（getBatch 内刷新）
    return this.getBatch(principal, batchId);
  }

  /* ---------------- 定时选题（只读，不自动发布） ---------------- */

  createTopicSchedule(principal: any, body: any = {}) {
    this.ensureTables();
    const keyword = String(body?.keyword ?? '').trim();
    if (!keyword) throw new BadRequestException('keyword 必填');
    const time = String(body?.time ?? '08:30').trim();
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) throw new BadRequestException('time 需为 HH:MM');
    const id = uid();
    this.db.run(
      `INSERT INTO assistant_topic_schedules
       (id,owner_id,workspace_id,keyword,time,enabled,last_run_date,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      id, principal.id, String(body?.workspaceId ?? ''), keyword.slice(0, 100), time,
      body?.enabled === false ? 0 : 1, '', now(), now());
    return this.getTopicSchedule(principal, id);
  }

  getTopicSchedule(principal: any, id: string) {
    const r = this.db.get<any>(
      'SELECT * FROM assistant_topic_schedules WHERE id=? AND owner_id=?', id, principal.id);
    if (!r) throw new NotFoundException('定时选题不存在');
    return {
      id: r.id, keyword: r.keyword, time: r.time, enabled: !!r.enabled,
      workspaceId: r.workspace_id, lastRunDate: r.last_run_date,
      suggestions: this.db.all<any>(
        'SELECT * FROM assistant_topic_suggestions WHERE schedule_id=? ORDER BY created_at DESC LIMIT 20', id)
        .map((s) => ({ id: s.id, title: s.title, source: s.source, createdAt: s.created_at })),
    };
  }

  listTopicSchedules(principal: any) {
    this.ensureTables();
    return this.db.all<any>(
      'SELECT id FROM assistant_topic_schedules WHERE owner_id=? ORDER BY created_at DESC', principal.id)
      .map((r) => this.getTopicSchedule(principal, r.id));
  }

  setTopicScheduleEnabled(principal: any, id: string, enabled: boolean) {
    this.getTopicSchedule(principal, id);
    this.db.run('UPDATE assistant_topic_schedules SET enabled=?, updated_at=? WHERE id=?',
      enabled ? 1 : 0, now(), id);
    return this.getTopicSchedule(principal, id);
  }

  /** 到期只读生成建议：只查已有素材标题，不采集、不扣费、不发布 */
  runDueTopicSchedules(nowDate = new Date()) {
    this.ensureTables();
    if (!this.cfgBool('assistant.topic_schedule_enabled', true)) {
      return { skipped: true, reason: 'topic_schedule_disabled' };
    }
    const rows = this.db.all<any>('SELECT * FROM assistant_topic_schedules WHERE enabled=1');
    let ran = 0;
    let suggested = 0;
    for (const r of rows) {
      const due = topicScheduleDue({
        enabled: !!r.enabled, time: r.time, lastRunDate: r.last_run_date ?? '', now: nowDate,
      });
      if (!due.due) continue;
      ran += 1;
      const titles = this.readonlyTopicTitles(r.workspace_id, r.keyword);
      for (const title of titles) {
        this.db.run(
          `INSERT INTO assistant_topic_suggestions
           (id,schedule_id,owner_id,workspace_id,title,source,created_at) VALUES (?,?,?,?,?,?,?)`,
          uid(), r.id, r.owner_id, r.workspace_id, title, 'existing_sources_readonly', now());
        suggested += 1;
      }
      this.db.run(
        'UPDATE assistant_topic_schedules SET last_run_date=?, updated_at=? WHERE id=?',
        due.today, now(), r.id);
    }
    return { ran, suggested, publish: false, note: '只读已有素材生成建议，未采集扣费、未自动发布' };
  }

  private readonlyTopicTitles(workspaceId: string, keyword: string): string[] {
    if (!this.tableExists('sources')) return [];
    try {
      const rows = workspaceId
        ? this.db.all<any>(
          `SELECT title FROM sources WHERE workspace_id=? AND title LIKE ?
           ORDER BY created_at DESC LIMIT 10`, workspaceId, `%${keyword}%`)
        : this.db.all<any>(
          'SELECT title FROM sources WHERE title LIKE ? ORDER BY created_at DESC LIMIT 10',
          `%${keyword}%`);
      const titles = rows.map((r) => String(r.title ?? '').trim()).filter(Boolean);
      if (titles.length) return [...new Set(titles)].slice(0, 5);
      // 无匹配素材时明示空建议，不编造选题
      return [];
    } catch { return []; }
  }

  /* ---------------- 语音 / 图像理解入口 ---------------- */

  mediaCapabilities() {
    const visionConfigured = this.visionModelConfigured();
    return {
      voice: {
        available: true,
        path: 'intake 转写记录（已有真路径）',
        note: '先经素材导入上传音视频，完成后以 intakeId 取转写；未完成不假成功',
      },
      image: {
        available: visionConfigured,
        configured: visionConfigured,
        note: visionConfigured
          ? '已检测到启用的视觉模型行；调用仍需图片引用'
          : '未配置可用的视觉理解模型上游，图像理解不可用（不假成功）',
      },
    };
  }

  private visionModelConfigured(): boolean {
    if (!this.tableExists('llm_models')) return false;
    // kind=image 是生成模型，不等于视觉理解；只认显式 vision/understanding 标记
    return this.countSafe(
      `SELECT COUNT(*) AS n FROM llm_models
       WHERE COALESCE(enabled,1)=1 AND (kind IN ('vision','understanding')
         OR kinds LIKE '%vision%' OR capability LIKE '%vision%')`) > 0;
  }

  async mediaUnderstand(principal: any, body: any = {}) {
    this.ensureTables();
    const kind = String(body?.kind ?? '').trim();
    const refId = String(body?.intakeId ?? body?.refId ?? '').trim();
    let intake: any = null;
    if (kind === 'voice' && refId && this.tableExists('intake_records')) {
      intake = this.db.get<any>('SELECT * FROM intake_records WHERE id=?', refId);
      // 工作台隔离：记录不属于本人工作台时按不存在处理
      if (intake?.workspace_id) {
        const member = this.db.get(
          'SELECT id FROM members WHERE user_id=? AND workspace_id=?', principal.id, intake.workspace_id);
        if (!member) intake = null;
      }
    }
    const decision = mediaUnderstandingDecision({
      kind,
      intakeStatus: intake?.status ?? null,
      visionModelConfigured: this.visionModelConfigured(),
    });
    const record = (status: string, message: string) => {
      try {
        this.db.run(
          'INSERT INTO assistant_media_requests (id,owner_id,kind,ref_id,status,message,created_at) VALUES (?,?,?,?,?,?,?)',
          uid(), principal.id, kind, refId, status, message.slice(0, 500), now());
      } catch { /* 审计表异常不掩盖主结果 */ }
    };
    if (decision.action === 'return_transcript') {
      let transcript = '';
      if (intake?.source_id && this.tableExists('sources')) {
        const src: any = this.db.get('SELECT * FROM sources WHERE id=?', intake.source_id);
        transcript = String(src?.fulltext ?? src?.content ?? src?.transcript ?? src?.body ?? '');
      }
      record('completed', decision.message);
      return {
        kind, status: 'completed', source: 'intake_transcription',
        intakeId: refId, chars: intake?.chars ?? transcript.length,
        transcript: transcript.slice(0, 20000),
        note: transcript ? undefined : '转写已完成但正文不在素材行内，请到素材详情查看全文',
      };
    }
    if (decision.action === 'await_transcript') {
      record('pending', decision.message);
      return { kind, status: intake.status, intakeId: refId, message: decision.message };
    }
    record('not_configured', decision.message);
    // 未配上游/无真路径：501 明示，绝不假成功
    throw new HttpException(
      { code: 'MEDIA_UNDERSTANDING_NOT_CONFIGURED', message: decision.message }, 501);
  }

  /* ---------------- trace / 多实例预留 ---------------- */

  traceStatus(principal: any, runId?: string) {
    const base: any = {
      surface: principal.surface,
      redis_adapter: {
        enabled: this.cfgBool('realtime.redis_enabled', false),
        url_configured: !!this.cfgString('realtime.redis_url'),
        note: '默认关；单实例不启用，多实例开启并填地址后重启生效',
      },
      event_contract: 'assistant_events(run_id, seq) 单调递增，断线按 since 补拉',
    };
    if (runId) {
      const run: any = this.assistant.getRun(principal, runId);
      const events: any[] = this.assistant.eventsSince(principal, runId, 0);
      base.run = {
        id: run?.id ?? runId,
        status: run?.status,
        ...seqIntegrity(events.map((e) => Number(e.seq))),
      };
    }
    return base;
  }

  context(principal: any) {
    this.ensureTables();
    return {
      principal: { surface: principal.surface, id: principal.id },
      plugin_tools: this.listPluginTools(principal),
      batch: {
        capCredits: Math.floor(this.cfgNumber('assistant.batch_cap_credits', 500)),
        maxItems: Math.floor(this.cfgNumber('assistant.batch_max_items', 20)),
      },
      media: this.mediaCapabilities(),
      policy: { high_risk_preauth: false, plugin_default_enabled: false, topic_schedule_publish: false },
    };
  }
}
