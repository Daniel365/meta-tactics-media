import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { AdminService, type AdminInfo } from '../admin/admin.service';
import { requestJson } from '../common/net';
import { DomainEventsService } from '../common/domain-events';
import { USER_SESSION_TTL_MS, sessionCandidates, sessionRenewal } from '../common/session-cookie';
import { RealtimeService } from '../realtime/realtime.service';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

export type RiskLevel = 'warn' | 'throttle' | 'ban_suggest';
export type RiskAlertStatus = 'pending' | 'handled' | 'ignored';
export type PunishmentType = 'ban_account' | 'ip_blacklist' | 'throttle_account' | 'throttle_ip';

/** risk_punishments.params_json 结构（落库时写入，读取时按此解析） */
export interface PunishmentParams {
  /** 限流处罚：每小时允许的采集尝试次数 */
  limit_per_hour?: number | null;
  /** 处罚时长（小时） */
  duration_hours?: number | null;
}

const LEVELS: RiskLevel[] = ['warn', 'throttle', 'ban_suggest'];

/**
 * 风控处罚接收（平台侧）。
 *
 * 定版口径（George 2026-12-22）：
 * - 采集对用户免费，消耗异常由网关风控报警，George 在后台处理；
 * - 自动处罚只做限流级：throttle 级信号自动限流（账号/IP）并告警待确认；
 * - ban_suggest 只告警，封禁账号 / IP 禁接口必须管理员在后台二次确认；
 * - 信号两路入站：定时（默认 1 分钟）/手动拉取网关
 *   GET /api/v1/risk/events?since=<cursor>&limit=100（internal key，
 *   配置中心 gateway.base_url / gateway.api_key；首次不传 since，
 *   之后回传 next_cursor 数字 seq，游标持久化 risk_sync_state.last_cursor），
 *   以及可选 webhook POST /api/risk/webhook
 *   {type:"collect_risk_event",event:{...}}，头 X-Risk-Event-Id /
 *   X-Risk-Timestamp / X-Risk-Signature=sha256=HMAC(secret,"<ts>.<body>")，
 *   secret 配置中心 risk.webhook_secret，未配置拒绝接收。
 *
 * 契约字段（网关定版）：event_id,seq,level(warn|throttle|ban_suggest),rule,
 * subject_type,account_id,key_id,workspace_id,user_id,ip,endpoint,platform,scene,
 * metrics{calls,real_fetches,cost_fen,keywords,cached_calls,cache_miss_rate,
 * calls_per_min,window_minutes,hit_value,hit_limit},
 * suggested_action(observe|throttle_collect|ban_user|ban_ip|ban_account),
 * status,throttle_until,created_at。别名字段仍容错。
 * event_id 唯一幂等：重复拉取/webhook 重投不重复落库、不重复自动限流。
 */
@Injectable()
export class RiskService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RiskService.name);
  private tableReady = false;
  private syncing = false;
  private lastSyncAttemptAt = 0;

  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly adminService?: AdminService,
    @Optional() private readonly events?: DomainEventsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    try {
      this.ensureTables();
    } catch (e) {
      this.logger.warn(`risk_* 表初始化延后: ${(e as Error).message}`);
    }
    // 定时拉取收拢进 Scheduler Registry（状态落 DB，管理端可见/可启停）
    this.realtime?.registerTask({
      id: 'risk-sync', title: '风控信号同步', intervalMs: 60_000,
      run: () => this.maybeAutoSync(),
    });
  }

  onModuleDestroy() {}

  private get dbReady() {
    try { return !!this.db?.db; } catch { return false; }
  }

  ensureTables() {
    if (!this.dbReady || this.tableReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS risk_alerts (
        id TEXT PRIMARY KEY,
        event_id TEXT UNIQUE,
        seq INTEGER,
        level TEXT,
        rule TEXT DEFAULT '',
        subject_type TEXT DEFAULT '',
        key_id TEXT DEFAULT '',
        endpoint TEXT DEFAULT '',
        platform TEXT DEFAULT '',
        scene TEXT DEFAULT '',
        throttle_until TEXT,
        status TEXT DEFAULT 'pending',
        source TEXT DEFAULT 'pull',
        account_id TEXT DEFAULT '',
        workspace_id TEXT DEFAULT '',
        user_id TEXT DEFAULT '',
        user_label TEXT DEFAULT '',
        ip TEXT DEFAULT '',
        metrics_json TEXT DEFAULT '{}',
        suggested_action TEXT DEFAULT '',
        auto_action TEXT DEFAULT '',
        raw_json TEXT DEFAULT '{}',
        event_created_at TEXT,
        received_at TEXT,
        handled_by TEXT DEFAULT '',
        handled_at TEXT,
        handle_note TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_risk_alerts_status ON risk_alerts(status, received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_risk_alerts_level ON risk_alerts(level, status);
      CREATE TABLE IF NOT EXISTS risk_punishments (
        id TEXT PRIMARY KEY,
        alert_id TEXT DEFAULT '',
        type TEXT,
        target_user_id TEXT DEFAULT '',
        target_ip TEXT DEFAULT '',
        workspace_id TEXT DEFAULT '',
        status TEXT DEFAULT 'active',
        reason TEXT DEFAULT '',
        params_json TEXT DEFAULT '{}',
        created_by TEXT DEFAULT '',
        created_at TEXT,
        expires_at TEXT,
        lifted_by TEXT DEFAULT '',
        lifted_at TEXT,
        lift_reason TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_risk_punish_status ON risk_punishments(status, type);
      CREATE INDEX IF NOT EXISTS idx_risk_punish_user ON risk_punishments(target_user_id, status);
      CREATE INDEX IF NOT EXISTS idx_risk_punish_ip ON risk_punishments(target_ip, status);
      CREATE TABLE IF NOT EXISTS collect_usage_log (
        id TEXT PRIMARY KEY,
        workspace_id TEXT DEFAULT '',
        user_id TEXT DEFAULT '',
        ip TEXT DEFAULT '',
        mode TEXT DEFAULT 'rules',
        status TEXT DEFAULT 'started',
        cache_hits INTEGER DEFAULT 0,
        gateway_calls INTEGER DEFAULT 0,
        fetched INTEGER DEFAULT 0,
        added INTEGER DEFAULT 0,
        updated INTEGER DEFAULT 0,
        cost_fen INTEGER,
        created_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_collect_usage_ws ON collect_usage_log(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_collect_usage_user ON collect_usage_log(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_collect_usage_ip ON collect_usage_log(ip, created_at DESC);
      CREATE TABLE IF NOT EXISTS risk_sync_state (
        key TEXT PRIMARY KEY,
        value TEXT DEFAULT '',
        updated_at TEXT
      );
    `);
    // 存量表补列（契约字段后加时不丢旧告警）
    const cols = new Set(
      (this.db.db.prepare('PRAGMA table_info(risk_alerts)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    for (const [col, def] of [
      ['seq', 'INTEGER'], ['rule', "TEXT DEFAULT ''"], ['subject_type', "TEXT DEFAULT ''"],
      ['key_id', "TEXT DEFAULT ''"], ['endpoint', "TEXT DEFAULT ''"],
      ['platform', "TEXT DEFAULT ''"], ['scene', "TEXT DEFAULT ''"], ['throttle_until', 'TEXT'],
    ] as Array<[string, string]>) {
      if (!cols.has(col)) this.db.db.exec(`ALTER TABLE risk_alerts ADD COLUMN ${col} ${def}`);
    }
    this.tableReady = true;
  }

  /* ------------------------------ 配置 ------------------------------ */

  private cfgString(key: string, fallback = ''): string {
    try { return (this.config?.getString(key, fallback) ?? fallback).trim(); } catch { return fallback; }
  }
  private cfgNumber(key: string, fallback: number): number {
    try {
      const n = this.config?.getNumber(key, fallback) ?? fallback;
      return Number.isFinite(n) ? n : fallback;
    } catch { return fallback; }
  }
  private cfgBool(key: string, fallback: boolean): boolean {
    try { return this.config?.getBool(key, fallback) ?? fallback; } catch { return fallback; }
  }

  /** 接收处罚开关（默认开）：关时只记告警不处罚，见 config risk.enforcement_enabled */
  enforcementEnabled(): boolean {
    return this.cfgBool('risk.enforcement_enabled', true);
  }

  private requireEnforcement(action: string) {
    if (!this.enforcementEnabled()) {
      throw new BadRequestException(
        `接收处罚开关已关闭（risk.enforcement_enabled=false）：当前只记录告警不处罚，${action}已禁用。请在后台风控页或配置中心开启后再操作。`,
      );
    }
  }

  /** 后台开关切换：写配置中心（版本留痕）+ 审计 */
  setEnforcement(admin: AdminInfo, body: any = {}) {
    this.requireConfirm(body, '切换接收处罚开关');
    if (typeof body.enabled !== 'boolean') throw new BadRequestException('enabled 必须是布尔值');
    if (!this.config) throw new BadRequestException('配置中心未就绪');
    const before = this.enforcementEnabled();
    const reason = String(body.reason ?? '').trim() || '后台风控页切换接收处罚开关';
    this.config.set('risk.enforcement_enabled', body.enabled, admin.username || admin.id, reason);
    this.audit(admin, 'risk:enforcement_toggle', 'risk.enforcement_enabled', { from: before, to: body.enabled, reason });
    return { ok: true, enforcement_enabled: body.enabled };
  }

  private gatewayConfig() {
    const baseUrl = this.cfgString('gateway.base_url').replace(/\/+$/, '');
    const apiKey = this.cfgString('gateway.api_key');
    return { baseUrl, apiKey, configured: !!baseUrl && !!apiKey };
  }

  /** 网关风控事件拉取地址：base_url 口径容错（…/api、…/api/v1、裸根地址都认） */
  private riskEventsUrl(cursor: string): string {
    const { baseUrl } = this.gatewayConfig();
    const path = baseUrl.endsWith('/api/v1')
      ? '/risk/events'
      : baseUrl.endsWith('/api')
        ? '/v1/risk/events'
        : '/api/v1/risk/events';
    // 契约：首次不传 since，之后 since=<next_cursor 数字 seq>，limit=100
    const qs = cursor ? `?since=${encodeURIComponent(cursor)}&limit=100` : '?limit=100';
    return `${baseUrl}${path}${qs}`;
  }

  /* ------------------------------ 同步状态 ------------------------------ */

  private getState(key: string): string {
    this.ensureTables();
    return this.db.get('SELECT value FROM risk_sync_state WHERE key=?', key)?.value ?? '';
  }
  private setState(key: string, value: string) {
    this.ensureTables();
    this.db.run(
      `INSERT INTO risk_sync_state (key,value,updated_at) VALUES (?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      key, value, now(),
    );
  }

  syncStatus() {
    if (!this.dbReady) return { configured: false };
    this.ensureTables();
    const gw = this.gatewayConfig();
    return {
      configured: gw.configured,
      sync_enabled: this.cfgBool('risk.sync_enabled', true),
      sync_interval_minutes: this.cfgNumber('risk.sync_interval_minutes', 1),
      webhook_configured: !!this.cfgString('risk.webhook_secret'),
      enforcement_enabled: this.enforcementEnabled(),
      auto_throttle_enabled: this.cfgBool('risk.auto_throttle_enabled', true),
      last_cursor: this.getState('last_cursor') || this.getState('last_since') || null,
      last_since: this.getState('last_cursor') || this.getState('last_since') || null,
      last_sync_at: this.getState('last_sync_at') || null,
      last_sync_result: this.getState('last_sync_result') || null,
      last_error: this.getState('last_error') || null,
    };
  }

  private async maybeAutoSync() {
    if (!this.cfgBool('risk.sync_enabled', true)) return;
    const interval = this.cfgNumber('risk.sync_interval_minutes', 1);
    if (!(interval > 0) || this.syncing) return;
    if (Date.now() - this.lastSyncAttemptAt < interval * 60_000) return;
    if (!this.gatewayConfig().configured) return;
    this.lastSyncAttemptAt = Date.now();
    try {
      await this.syncFromGateway(null);
    } catch (e) {
      this.logger.warn(`风控事件定时拉取失败: ${(e as Error).message}`);
    }
  }

  /**
   * 拉取网关风控事件并幂等落库。admin 为 null 表示定时任务（审计记 system）。
   * 网关未配置 / 接口未上线时明确报错，不假装同步成功。
   */
  async syncFromGateway(admin: AdminInfo | null) {
    this.ensureTables();
    const gw = this.gatewayConfig();
    if (!gw.configured) {
      throw new BadRequestException('网关未配置：请在配置中心填写 gateway.base_url 与 gateway.api_key 后再同步风控事件');
    }
    if (this.syncing) throw new BadRequestException('风控事件同步进行中，请稍后再试');
    this.syncing = true;
    this.lastSyncAttemptAt = Date.now();
    try {
      // 游标持久化：last_cursor 存 next_cursor 数字 seq；兼容旧 last_since（仅数字才认）
      let cursor = this.getState('last_cursor');
      if (!cursor) {
        const legacy = this.getState('last_since');
        cursor = /^\d+$/.test(legacy) ? legacy : '';
      }
      const startCursor = cursor;
      let fetched = 0;
      let inserted = 0;
      let duplicated = 0;
      let autoThrottled = 0;
      // limit=100 一页；满页继续翻（最多 10 页防死循环），游标逐页落盘
      for (let pageNo = 0; pageNo < 10; pageNo++) {
        const url = this.riskEventsUrl(cursor);
        const { status, data } = await requestJson(url, {
          headers: { 'X-API-KEY': gw.apiKey, Authorization: `Bearer ${gw.apiKey}` },
          timeoutMs: 15_000,
        });
        if (status < 200 || status >= 300 || data?.error) {
          const msg = data?.error?.message ?? data?.error?.code ?? `HTTP ${status}`;
          throw new BadRequestException(`网关风控事件拉取失败：${msg}（GET /api/v1/risk/events）`);
        }
        const events = extractEvents(data);
        fetched += events.length;
        let maxSeq = cursor;
        for (const ev of events) {
          const r = this.ingestEvent(ev, 'pull');
          if (r.inserted) inserted++; else duplicated++;
          if (r.auto_throttled) autoThrottled++;
          const seq = Number(ev?.seq);
          if (Number.isFinite(seq) && seq > (Number(maxSeq) || 0)) maxSeq = String(seq);
        }
        const nextCursor = String(data?.next_cursor ?? data?.next_since ?? data?.cursor ?? '') || maxSeq;
        if (nextCursor && nextCursor !== cursor) {
          cursor = nextCursor;
          this.setState('last_cursor', cursor);
          this.setState('last_since', cursor);
        }
        if (events.length < 100) break;
      }
      this.setState('last_sync_at', now());
      this.setState('last_sync_result', `拉取 ${fetched} 条，新增 ${inserted}，重复 ${duplicated}，自动限流 ${autoThrottled}，游标 ${cursor || '无'}`);
      this.setState('last_error', '');
      this.audit(admin, 'risk:sync', 'gateway', { fetched, inserted, duplicated, auto_throttled: autoThrottled, since: startCursor || null, next_cursor: cursor || null });
      return { ok: true, fetched, inserted, duplicated, auto_throttled: autoThrottled, since: cursor || null, next_cursor: cursor || null };
    } catch (e) {
      this.setState('last_error', (e as Error).message);
      if (e instanceof HttpException) throw e;
      throw new BadRequestException(`网关风控事件拉取失败：${(e as Error).message}（GET /api/v1/risk/events）`);
    } finally {
      this.syncing = false;
    }
  }

  /* ------------------------------ webhook ------------------------------ */

  /**
   * webhook 接收（可选，网关契约）：body {type:"collect_risk_event",event:{...}}，
   * 头 X-Risk-Event-Id / X-Risk-Timestamp / X-Risk-Signature，
   * 签名 sha256=HMAC(secret, "<ts>.<body>")。兼容旧口径 HMAC(secret, body)。
   * secret 未配置直接拒绝（503），签名不对 401——不裸奔收信号。
   */
  handleWebhook(rawBody: Buffer | undefined, headers: Record<string, any>, body: any) {
    const secret = this.cfgString('risk.webhook_secret');
    if (!secret) {
      throw new HttpException('风控 webhook 未配置 secret（配置中心 risk.webhook_secret），拒绝接收', HttpStatus.SERVICE_UNAVAILABLE);
    }
    const given = String(headers?.['x-risk-signature'] ?? headers?.['x-signature'] ?? '')
      .trim().replace(/^sha256=/i, '');
    if (!given || !rawBody?.length) throw new UnauthorizedException('缺少风控 webhook 签名');
    const ts = String(headers?.['x-risk-timestamp'] ?? '').trim();
    const candidates = ts
      ? [createHmac('sha256', secret).update(`${ts}.`).update(rawBody).digest('hex')]
      : [createHmac('sha256', secret).update(rawBody).digest('hex')];
    const a = Buffer.from(given.toLowerCase());
    const ok = candidates.some((expected) => {
      const b = Buffer.from(expected);
      return a.length === b.length && timingSafeEqual(a, b);
    });
    if (!ok) throw new UnauthorizedException('风控 webhook 签名校验失败');
    const events = extractEvents(body);
    if (!events.length) throw new BadRequestException('webhook body 无风控事件（期望单条事件或 {events:[...]}）');
    let inserted = 0;
    let duplicated = 0;
    let autoThrottled = 0;
    for (const ev of events) {
      const r = this.ingestEvent(ev, 'webhook');
      if (r.inserted) inserted++; else duplicated++;
      if (r.auto_throttled) autoThrottled++;
    }
    return { ok: true, received: events.length, inserted, duplicated, auto_throttled: autoThrottled };
  }

  /* ------------------------------ 事件落库 ------------------------------ */

  /**
   * 幂等落库一条风控事件。throttle 级且开启自动限流时立即限流
   * （账号优先、IP 兜底，两者都有则都限），告警仍 pending 待管理员确认；
   * ban_suggest / warn 只告警，绝不自动封禁。
   */
  ingestEvent(raw: any, source: 'pull' | 'webhook'): { inserted: boolean; auto_throttled: boolean; alert_id?: string } {
    this.ensureTables();
    const ev = normalizeEvent(raw);
    if (!ev.event_id) {
      // 无 event_id 的事件用内容哈希兜底幂等，避免重投刷屏
      ev.event_id = `hash:${createHmac('sha256', 'risk-event').update(JSON.stringify(raw ?? {})).digest('hex').slice(0, 32)}`;
    }
    const existing = this.db.get('SELECT id FROM risk_alerts WHERE event_id=?', ev.event_id);
    if (existing) return { inserted: false, auto_throttled: false, alert_id: existing.id };

    const resolved = this.resolveTarget(ev);
    const alertId = uid();
    let autoAction = '';
    let autoThrottled = false;
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO risk_alerts
           (id,event_id,seq,level,rule,subject_type,key_id,endpoint,platform,scene,throttle_until,
            status,source,account_id,workspace_id,user_id,user_label,ip,
            metrics_json,suggested_action,auto_action,raw_json,event_created_at,received_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        alertId, ev.event_id, ev.seq, ev.level, ev.rule, ev.subject_type, ev.key_id,
        ev.endpoint, ev.platform, ev.scene, ev.throttle_until || null,
        'pending', source,
        ev.account_id, resolved.workspace_id || ev.workspace_id, resolved.user_id,
        resolved.user_label, ev.ip,
        JSON.stringify(ev.metrics ?? {}), ev.suggested_action, '',
        JSON.stringify(raw ?? {}), ev.created_at || null, now(),
      );
      if ((ev.level === 'throttle' || ev.suggested_action === 'throttle_collect') && ev.level !== 'ban_suggest' && !this.enforcementEnabled()) {
        autoAction = '接收处罚开关已关闭：仅记录告警，未自动限流';
        this.db.run('UPDATE risk_alerts SET auto_action=? WHERE id=?', autoAction, alertId);
      } else if ((ev.level === 'throttle' || ev.suggested_action === 'throttle_collect') && ev.level !== 'ban_suggest' && this.cfgBool('risk.auto_throttle_enabled', true)) {
        const limit = pickPositiveInt(ev.metrics?.limit_per_hour ?? ev.metrics?.throttle_limit_per_hour)
          ?? Math.max(1, Math.round(this.cfgNumber('risk.throttle_limit_per_hour', 10)));
        const untilMs = ev.throttle_until ? new Date(ev.throttle_until).getTime() : NaN;
        const hours = (Number.isFinite(untilMs) && untilMs > Date.now()
          ? Math.max(1, Math.ceil((untilMs - Date.now()) / 3600_000))
          : null)
          ?? pickPositiveInt(ev.metrics?.duration_hours ?? ev.metrics?.throttle_duration_hours)
          ?? Math.max(1, Math.round(this.cfgNumber('risk.throttle_duration_hours', 24)));
        const parts: string[] = [];
        if (resolved.user_id) {
          this.createPunishment({
            alertId, type: 'throttle_account', userId: resolved.user_id, ip: '',
            workspaceId: resolved.workspace_id, reason: '网关 throttle 信号自动限流（待管理员确认）',
            createdBy: 'system:auto', limitPerHour: limit, durationHours: hours,
          });
          parts.push(`账号限流 ${limit} 次/小时 · ${hours} 小时`);
        }
        if (ev.ip) {
          this.createPunishment({
            alertId, type: 'throttle_ip', userId: '', ip: ev.ip,
            workspaceId: resolved.workspace_id, reason: '网关 throttle 信号自动限流（待管理员确认）',
            createdBy: 'system:auto', limitPerHour: limit, durationHours: hours,
          });
          parts.push(`IP 限流 ${limit} 次/小时 · ${hours} 小时`);
        }
        if (parts.length) {
          autoThrottled = true;
          autoAction = `已自动限流：${parts.join('；')}`;
          this.db.run('UPDATE risk_alerts SET auto_action=? WHERE id=?', autoAction, alertId);
        } else {
          autoAction = 'throttle 信号无可限流的账号/IP 标识，未自动处罚，待管理员处理';
          this.db.run('UPDATE risk_alerts SET auto_action=? WHERE id=?', autoAction, alertId);
        }
      }
    });
    this.logger.warn(
      `风控告警[${ev.level}] event=${ev.event_id} user=${resolved.user_id || '-'} ws=${resolved.workspace_id || ev.workspace_id || '-'} ip=${ev.ip || '-'}${autoAction ? ` ${autoAction}` : ''}`,
    );
    // 新信号实时推管理端 + 落通知（未读角标），不再等刷新
    this.events?.emit('risk.signal', { level: ev.level, kind: ev.rule || ev.suggested_action, alertId });
    return { inserted: true, auto_throttled: autoThrottled, alert_id: alertId };
  }

  /** 标识解析：user_id 直查 → email 查 → workspace 的 owner/member → account_id 试 users/workspaces */
  private resolveTarget(ev: { account_id: string; workspace_id: string; user_id: string; email: string }) {
    let userId = '';
    let workspaceId = ev.workspace_id || '';
    const userById = (id: string) => (id ? this.db.get('SELECT id,email,name,status FROM users WHERE id=?', id) : undefined);
    let user = userById(ev.user_id) ?? userById(ev.account_id);
    if (!user && ev.email) user = this.db.get('SELECT id,email,name,status FROM users WHERE email=?', ev.email);
    if (!workspaceId && ev.account_id) {
      const ws = this.db.get('SELECT id,owner_id FROM workspaces WHERE id=?', ev.account_id);
      if (ws) workspaceId = ws.id;
    }
    if (!user && workspaceId) {
      const ws = this.db.get('SELECT id,owner_id FROM workspaces WHERE id=?', workspaceId);
      if (ws?.owner_id) user = userById(ws.owner_id);
      if (!user) {
        const member = this.db.get(
          'SELECT user_id FROM members WHERE workspace_id=? ORDER BY CASE WHEN role=\'owner\' THEN 0 ELSE 1 END LIMIT 1',
          workspaceId,
        );
        if (member?.user_id) user = userById(member.user_id);
      }
    }
    if (user) userId = user.id;
    const userLabel = user ? (user.email || user.name || user.id) : (ev.email || ev.account_id || ev.user_id || '');
    return { user_id: userId, workspace_id: workspaceId, user_label: userLabel, user: user ?? null };
  }

  /* ------------------------------ 处罚 ------------------------------ */

  private createPunishment(p: {
    alertId: string; type: PunishmentType; userId: string; ip: string; workspaceId: string;
    reason: string; createdBy: string; limitPerHour?: number; durationHours?: number;
  }): string {
    const id = uid();
    const expiresAt = p.durationHours && p.durationHours > 0
      ? new Date(Date.now() + p.durationHours * 3600_000).toISOString()
      : null;
    // 同目标同类型已有生效处罚时先解除旧的，避免叠加出多条互相打架
    this.db.run(
      `UPDATE risk_punishments SET status='lifted', lifted_by=?, lifted_at=?, lift_reason='被新处罚替代'
       WHERE status='active' AND type=? AND target_user_id=? AND target_ip=?`,
      p.createdBy, now(), p.type, p.userId || '', p.ip || '',
    );
    this.db.run(
      `INSERT INTO risk_punishments
         (id,alert_id,type,target_user_id,target_ip,workspace_id,status,reason,params_json,created_by,created_at,expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, p.alertId || '', p.type, p.userId || '', p.ip || '', p.workspaceId || '',
      'active', p.reason || '', JSON.stringify({ limit_per_hour: p.limitPerHour ?? null, duration_hours: p.durationHours ?? null }),
      p.createdBy, now(), expiresAt,
    );
    return id;
  }

  /** 生效中处罚（顺手把过期 throttle/ip 置 lifted；封禁默认无期限、不过期） */
  private activePunishments(where = '', ...params: any[]) {
    this.ensureTables();
    this.db.run(
      `UPDATE risk_punishments SET status='lifted', lifted_by='system:auto', lifted_at=?, lift_reason='到期自动解除'
       WHERE status='active' AND expires_at IS NOT NULL AND expires_at<=?`,
      now(), now(),
    );
    return this.db.all(
      `SELECT * FROM risk_punishments WHERE status='active' ${where} ORDER BY created_at DESC`,
      ...params,
    );
  }

  private requireAlert(id: string) {
    this.ensureTables();
    const row = this.db.get('SELECT * FROM risk_alerts WHERE id=?', id);
    if (!row) throw new NotFoundException('风控告警不存在');
    return row;
  }

  private markHandled(alertId: string, admin: AdminInfo, note: string, status: RiskAlertStatus = 'handled') {
    this.db.run(
      'UPDATE risk_alerts SET status=?, handled_by=?, handled_at=?, handle_note=? WHERE id=?',
      status, admin.username || admin.id, now(), note || '', alertId,
    );
  }

  private requireConfirm(body: any, action: string) {
    if (body?.confirm !== true) {
      throw new BadRequestException(`${action}需管理员二次确认（confirm=true）`);
    }
  }

  /** 一键封禁账号：禁用用户 + 清全部会话。仅 risk:ban 权限（控制器把关），不自动触发 */
  banAccount(admin: AdminInfo, alertId: string, body: any = {}) {
    this.requireEnforcement('封禁账号');
    this.requireConfirm(body, '封禁账号');
    const alert = this.requireAlert(alertId);
    const resolved = this.resolveTarget({
      account_id: alert.account_id ?? '', workspace_id: alert.workspace_id ?? '',
      user_id: alert.user_id ?? '', email: '',
    });
    const userId = String(body.user_id ?? '').trim() || resolved.user_id;
    if (!userId) throw new BadRequestException('该告警未解析到平台账号，无法封禁；请先核对网关标识或改用 IP 禁止');
    const user = this.db.get('SELECT id,email,name,status FROM users WHERE id=?', userId);
    if (!user) throw new NotFoundException('目标用户不存在');
    if (user.status === 'deleted') throw new BadRequestException('该账号已删除，无需封禁');
    const reason = String(body.reason ?? '').trim() || '风控告警封禁';
    const durationHours = pickPositiveInt(body.duration_hours) ?? undefined;
    let punishmentId = '';
    this.db.tx(() => {
      this.db.run("UPDATE users SET status='disabled' WHERE id=?", userId);
      this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
      punishmentId = this.createPunishment({
        alertId, type: 'ban_account', userId, ip: '', workspaceId: alert.workspace_id ?? '',
        reason, createdBy: admin.username || admin.id, durationHours,
      });
      this.markHandled(alertId, admin, `已封禁账号 ${user.email || userId}：${reason}`);
    });
    this.events?.emit('auth.session.revoked', { kind: 'user', principalId: userId, reason: 'banned' });
    this.audit(admin, 'risk:ban_account', userId, { alert_id: alertId, email: user.email ?? null, reason, duration_hours: durationHours ?? null });
    return { ok: true, punishment_id: punishmentId, user_id: userId, status: 'disabled' };
  }

  /** IP 禁止访问采集接口（黑名单，采集守卫拦截） */
  blacklistIp(admin: AdminInfo, alertId: string, body: any = {}) {
    this.requireEnforcement('IP 禁止访问采集接口');
    this.requireConfirm(body, 'IP 禁止访问采集接口');
    const alert = this.requireAlert(alertId);
    const ip = normalizeIp(String(body.ip ?? '').trim() || String(alert.ip ?? ''));
    if (!ip) throw new BadRequestException('该告警无 IP 标识，请填写要禁止的 IP');
    const reason = String(body.reason ?? '').trim() || '风控告警 IP 禁止采集';
    const durationHours = pickPositiveInt(body.duration_hours) ?? undefined;
    let punishmentId = '';
    this.db.tx(() => {
      punishmentId = this.createPunishment({
        alertId, type: 'ip_blacklist', userId: '', ip, workspaceId: alert.workspace_id ?? '',
        reason, createdBy: admin.username || admin.id, durationHours,
      });
      this.markHandled(alertId, admin, `已禁止 IP ${ip} 访问采集接口：${reason}`);
    });
    this.audit(admin, 'risk:ip_blacklist', ip, { alert_id: alertId, reason, duration_hours: durationHours ?? null });
    return { ok: true, punishment_id: punishmentId, ip };
  }

  /** 手动限流：scope=account|ip|both，默认 both（有哪个限哪个） */
  throttle(admin: AdminInfo, alertId: string, body: any = {}) {
    this.requireEnforcement('限流');
    this.requireConfirm(body, '限流');
    const alert = this.requireAlert(alertId);
    const scope = ['account', 'ip', 'both'].includes(body.scope) ? body.scope : 'both';
    const limit = pickPositiveInt(body.limit_per_hour)
      ?? Math.max(1, Math.round(this.cfgNumber('risk.throttle_limit_per_hour', 10)));
    const hours = pickPositiveInt(body.duration_hours)
      ?? Math.max(1, Math.round(this.cfgNumber('risk.throttle_duration_hours', 24)));
    const reason = String(body.reason ?? '').trim() || '风控告警手动限流';
    const resolved = this.resolveTarget({
      account_id: alert.account_id ?? '', workspace_id: alert.workspace_id ?? '',
      user_id: alert.user_id ?? '', email: '',
    });
    const ip = normalizeIp(String(body.ip ?? '').trim() || String(alert.ip ?? ''));
    const ids: string[] = [];
    this.db.tx(() => {
      if ((scope === 'account' || scope === 'both') && resolved.user_id) {
        ids.push(this.createPunishment({
          alertId, type: 'throttle_account', userId: resolved.user_id, ip: '',
          workspaceId: alert.workspace_id ?? '', reason,
          createdBy: admin.username || admin.id, limitPerHour: limit, durationHours: hours,
        }));
      }
      if ((scope === 'ip' || scope === 'both') && ip) {
        ids.push(this.createPunishment({
          alertId, type: 'throttle_ip', userId: '', ip,
          workspaceId: alert.workspace_id ?? '', reason,
          createdBy: admin.username || admin.id, limitPerHour: limit, durationHours: hours,
        }));
      }
      if (!ids.length) throw new BadRequestException('该告警无可限流的账号/IP 标识');
      this.markHandled(alertId, admin, `已限流 ${limit} 次/小时 · ${hours} 小时：${reason}`);
    });
    this.audit(admin, 'risk:throttle', alertId, { scope, limit_per_hour: limit, duration_hours: hours, reason, user_id: resolved.user_id || null, ip: ip || null });
    return { ok: true, punishment_ids: ids, limit_per_hour: limit, duration_hours: hours };
  }

  ignore(admin: AdminInfo, alertId: string, body: any = {}) {
    this.requireAlert(alertId);
    const reason = String(body.reason ?? '').trim();
    this.markHandled(alertId, admin, reason ? `已忽略：${reason}` : '已忽略', 'ignored');
    this.audit(admin, 'risk:ignore', alertId, { reason });
    return { ok: true, id: alertId, status: 'ignored' };
  }

  markAlertHandled(admin: AdminInfo, alertId: string, body: any = {}) {
    this.requireAlert(alertId);
    const note = String(body.note ?? body.reason ?? '').trim() || '已处理';
    this.markHandled(alertId, admin, note, 'handled');
    this.audit(admin, 'risk:handled', alertId, { note });
    return { ok: true, id: alertId, status: 'handled' };
  }

  /** 解除处罚：封禁解除时恢复账号（仅当仍为 disabled）；IP/限流直接失效 */
  liftPunishment(admin: AdminInfo, punishmentId: string, body: any = {}) {
    this.requireConfirm(body, '解除处罚');
    this.ensureTables();
    const row = this.db.get('SELECT * FROM risk_punishments WHERE id=?', punishmentId);
    if (!row) throw new NotFoundException('处罚记录不存在');
    if (row.status !== 'active') throw new BadRequestException('该处罚已解除');
    const reason = String(body.reason ?? '').trim() || '管理员解除';
    this.db.tx(() => {
      this.db.run(
        "UPDATE risk_punishments SET status='lifted', lifted_by=?, lifted_at=?, lift_reason=? WHERE id=?",
        admin.username || admin.id, now(), reason, punishmentId,
      );
      if (row.type === 'ban_account' && row.target_user_id) {
        this.db.run("UPDATE users SET status='active' WHERE id=? AND status='disabled'", row.target_user_id);
      }
    });
    this.audit(admin, 'risk:lift', punishmentId, { type: row.type, user_id: row.target_user_id || null, ip: row.target_ip || null, reason });
    return { ok: true, id: punishmentId, status: 'lifted' };
  }

  /* ------------------------------ 查询 ------------------------------ */

  pendingCount(): number {
    if (!this.dbReady) return 0;
    try {
      this.ensureTables();
      return Number(this.db.get("SELECT COUNT(*) AS n FROM risk_alerts WHERE status='pending'")?.n ?? 0);
    } catch { return 0; }
  }

  listAlerts(query: any = {}) {
    this.ensureTables();
    const page = Math.max(1, Math.round(Number(query.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.round(Number(query.page_size) || 20)));
    const where: string[] = [];
    const params: any[] = [];
    if (query.status) { where.push('status=?'); params.push(String(query.status)); }
    if (query.level) { where.push('level=?'); params.push(String(query.level)); }
    if (query.q) {
      where.push('(user_label LIKE ? OR ip LIKE ? OR account_id LIKE ? OR workspace_id LIKE ? OR event_id LIKE ?)');
      const like = `%${String(query.q).trim()}%`;
      params.push(like, like, like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(this.db.get(`SELECT COUNT(*) AS n FROM risk_alerts ${whereSql}`, ...params)?.n ?? 0);
    const items = this.db.all(
      `SELECT * FROM risk_alerts ${whereSql} ORDER BY received_at DESC LIMIT ? OFFSET ?`,
      ...params, pageSize, (page - 1) * pageSize,
    ).map((r) => this.presentAlert(r));
    const counts = {
      pending: this.pendingCount(),
      pending_ban_suggest: Number(this.db.get(
        "SELECT COUNT(*) AS n FROM risk_alerts WHERE status='pending' AND level='ban_suggest'",
      )?.n ?? 0),
      pending_throttle: Number(this.db.get(
        "SELECT COUNT(*) AS n FROM risk_alerts WHERE status='pending' AND level='throttle'",
      )?.n ?? 0),
      active_punishments: this.activePunishments().length,
    };
    return {
      items, total, page, page_size: pageSize, counts,
      sync: this.syncStatus(),
      usage: this.usageSummary(),
    };
  }

  alertDetail(id: string) {
    const alert = this.requireAlert(id);
    const resolved = this.resolveTarget({
      account_id: alert.account_id ?? '', workspace_id: alert.workspace_id ?? '',
      user_id: alert.user_id ?? '', email: '',
    });
    const punishments = this.db.all(
      'SELECT * FROM risk_punishments WHERE alert_id=? ORDER BY created_at DESC', id,
    ).map(presentPunishment);
    const activeForTarget = this.activePunishments(
      'AND ((target_user_id<>? AND target_user_id=?) OR (target_ip<>? AND target_ip=?))',
      '', resolved.user_id || '', '', alert.ip || '',
    ).map(presentPunishment);
    return {
      alert: this.presentAlert(alert),
      user: resolved.user
        ? { id: resolved.user.id, email: resolved.user.email ?? null, name: resolved.user.name ?? null, status: resolved.user.status ?? 'active' }
        : null,
      workspace_id: resolved.workspace_id || alert.workspace_id || null,
      punishments,
      active_punishments: activeForTarget,
    };
  }

  listPunishments(query: any = {}) {
    this.ensureTables();
    const status = String(query.status ?? 'active');
    // 先扫过期再查，保证 active 口径真实
    this.activePunishments();
    const rows = status === 'all'
      ? this.db.all('SELECT * FROM risk_punishments ORDER BY created_at DESC LIMIT 200')
      : this.db.all('SELECT * FROM risk_punishments WHERE status=? ORDER BY created_at DESC LIMIT 200', status);
    return { items: rows.map(presentPunishment), total: rows.length };
  }

  private presentAlert(r: any) {
    return {
      id: r.id,
      event_id: r.event_id,
      seq: r.seq ?? null,
      level: r.level,
      rule: r.rule || null,
      subject_type: r.subject_type || null,
      key_id: r.key_id || null,
      endpoint: r.endpoint || null,
      platform: r.platform || null,
      scene: r.scene || null,
      throttle_until: r.throttle_until ?? null,
      status: r.status,
      source: r.source,
      account_id: r.account_id || null,
      workspace_id: r.workspace_id || null,
      user_id: r.user_id || null,
      user_label: r.user_label || null,
      ip: r.ip || null,
      metrics: parseJson(r.metrics_json, {}),
      suggested_action: r.suggested_action || null,
      auto_action: r.auto_action || null,
      event_created_at: r.event_created_at,
      received_at: r.received_at,
      handled_by: r.handled_by || null,
      handled_at: r.handled_at,
      handle_note: r.handle_note || null,
    };
  }

  /* ------------------------------ 采集拦截与用量 ------------------------------ */

  /** 请求 IP：默认取 socket IP；开启 risk.trust_forwarded_for 才信 X-Forwarded-For 首段 */
  clientIp(req: any): string {
    if (this.cfgBool('risk.trust_forwarded_for', false)) {
      const xff = String(req?.headers?.['x-forwarded-for'] ?? '').split(',')[0]?.trim();
      if (xff) return normalizeIp(xff);
    }
    return normalizeIp(String(req?.ip ?? req?.socket?.remoteAddress ?? ''));
  }

  /** metadream_sid cookie（旧名 sid 仅 DB 有效才认）→ 用户 id（禁用/删除视为无）；无会话回落工作台 owner 仅用于用量归属 */
  userIdForRequest(req: any, workspaceId: string): string {
    this.ensureTables();
    for (const candidate of sessionCandidates(req, 'user')) {
      const session = this.db.get('SELECT user_id,expires_at FROM sessions WHERE sid=?', candidate.value);
      if (!session || (session.expires_at && session.expires_at <= now())) continue;
      const user = this.db.get(
        "SELECT id FROM users WHERE id=? AND COALESCE(status,'active') NOT IN ('disabled','deleted')",
        session.user_id,
      );
      if (!user) continue;
      // 无 res 路径：滑动续期至少延 DB（cookie 补写靠 status/me/通知响应）
      const renewal = sessionRenewal(session.expires_at, USER_SESSION_TTL_MS);
      if (renewal.renew) {
        this.db.run('UPDATE sessions SET expires_at=? WHERE sid=?', renewal.expiresAt, candidate.value);
      }
      return user.id;
    }
    if (workspaceId) {
      const ws = this.db.get('SELECT owner_id FROM workspaces WHERE id=?', workspaceId);
      if (ws?.owner_id) return ws.owner_id;
    }
    return '';
  }

  /**
   * 采集接口拦截（守卫调用）：IP 黑名单直接 403；账号/IP 限流按
   * collect_usage_log 近 1 小时尝试次数计数，超限 429。
   * countAttempt=false 时只查黑名单（报价等只读采集接口不占限流额度）。
   */
  assertCollectAllowed(req: any, workspaceId: string, countAttempt: boolean) {
    if (!this.dbReady) return;
    // 接收处罚开关关闭：只记录告警不处罚，存量处罚暂不拦截采集接口
    if (!this.enforcementEnabled()) return;
    this.ensureTables();
    const ip = this.clientIp(req);
    const userId = this.userIdForRequest(req, workspaceId);
    const active = this.activePunishments();
    const banned = active.find((p) => p.type === 'ip_blacklist' && ip && p.target_ip === ip);
    if (banned) {
      throw new ForbiddenException('该 IP 已被禁止访问采集接口，如有疑问请联系管理员');
    }
    if (!countAttempt) return;
    const since = new Date(Date.now() - 3600_000).toISOString();
    for (const p of active) {
      const params = parseJson<PunishmentParams>(p.params_json, {});
      const limit = pickPositiveInt(params.limit_per_hour) ?? 10;
      if (p.type === 'throttle_account' && userId && p.target_user_id === userId) {
        const n = Number(this.db.get(
          'SELECT COUNT(*) AS n FROM collect_usage_log WHERE user_id=? AND created_at>=?',
          userId, since,
        )?.n ?? 0);
        if (n >= limit) {
          throw new HttpException(`采集频率受限：账号限流 ${limit} 次/小时，请稍后再试`, HttpStatus.TOO_MANY_REQUESTS);
        }
      }
      if (p.type === 'throttle_ip' && ip && p.target_ip === ip) {
        const n = Number(this.db.get(
          'SELECT COUNT(*) AS n FROM collect_usage_log WHERE ip=? AND created_at>=?',
          ip, since,
        )?.n ?? 0);
        if (n >= limit) {
          throw new HttpException(`采集频率受限：IP 限流 ${limit} 次/小时，请稍后再试`, HttpStatus.TOO_MANY_REQUESTS);
        }
      }
    }
  }

  /** 采集尝试记账（免费，只记用量/成本账供运维与风控计数，不入积分账本） */
  recordCollectAttempt(workspaceId: string, userId: string, ip: string, mode: string): string {
    if (!this.dbReady) return '';
    try {
      this.ensureTables();
      const id = uid();
      this.db.run(
        `INSERT INTO collect_usage_log (id,workspace_id,user_id,ip,mode,status,created_at)
         VALUES (?,?,?,?,?,'started',?)`,
        id, workspaceId || '', userId || '', normalizeIp(ip || ''), mode || 'rules', now(),
      );
      return id;
    } catch (e) {
      this.logger.warn(`采集用量记账失败: ${(e as Error).message}`);
      return '';
    }
  }

  finishCollectAttempt(id: string, stats: {
    cache_hits?: number; gateway_calls?: number; fetched?: number;
    added?: number; updated?: number; cost_fen?: number | null; status?: string;
  }) {
    if (!id || !this.dbReady) return;
    try {
      this.ensureTables();
      this.db.run(
        `UPDATE collect_usage_log SET status=?, cache_hits=?, gateway_calls=?, fetched=?,
           added=?, updated=?, cost_fen=?, finished_at=? WHERE id=?`,
        stats.status ?? 'done',
        Math.round(Number(stats.cache_hits ?? 0)) || 0,
        Math.round(Number(stats.gateway_calls ?? 0)) || 0,
        Math.round(Number(stats.fetched ?? 0)) || 0,
        Math.round(Number(stats.added ?? 0)) || 0,
        Math.round(Number(stats.updated ?? 0)) || 0,
        stats.cost_fen === null || stats.cost_fen === undefined ? null : Math.round(Number(stats.cost_fen)) || 0,
        now(), id,
      );
    } catch (e) {
      this.logger.warn(`采集用量收尾失败: ${(e as Error).message}`);
    }
  }

  /** 运维用量汇总：今日/近 7 天采集次数、缓存命中、网关真调用（成本账口径） */
  usageSummary() {
    if (!this.dbReady) return null;
    try {
      this.ensureTables();
      const agg = (since: string) => {
        const r = this.db.get(
          `SELECT COUNT(*) AS attempts, COALESCE(SUM(cache_hits),0) AS cache_hits,
                  COALESCE(SUM(gateway_calls),0) AS gateway_calls,
                  COALESCE(SUM(added),0) AS added, COALESCE(SUM(cost_fen),0) AS cost_fen
           FROM collect_usage_log WHERE created_at>=?`,
          since,
        ) ?? {};
        return {
          attempts: Number(r.attempts ?? 0),
          cache_hits: Number(r.cache_hits ?? 0),
          gateway_calls: Number(r.gateway_calls ?? 0),
          added: Number(r.added ?? 0),
          cost_fen: Number(r.cost_fen ?? 0),
        };
      };
      const today = `${now().slice(0, 10)}T00:00:00.000Z`;
      const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
      const top = this.db.all(
        `SELECT workspace_id, user_id, COUNT(*) AS attempts, COALESCE(SUM(gateway_calls),0) AS gateway_calls
         FROM collect_usage_log WHERE created_at>=?
         GROUP BY workspace_id, user_id ORDER BY attempts DESC LIMIT 5`,
        weekAgo,
      );
      return { today: agg(today), last_7d: agg(weekAgo), top_workspaces_7d: top };
    } catch {
      return null;
    }
  }

  private audit(admin: AdminInfo | null, action: string, target: string, detail: unknown) {
    try {
      this.adminService?.audit(admin?.id ?? 'system', action, target, detail);
    } catch { /* 审计失败不拖垮主操作 */ }
  }
}

/* ------------------------------ helpers ------------------------------ */

function parseJson<T = any>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw as T;
  try { return JSON.parse(String(raw)) as T; } catch { return fallback; }
}

function pickPositiveInt(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

export function normalizeIp(ip: string): string {
  let v = String(ip ?? '').trim();
  if (v.startsWith('::ffff:')) v = v.slice(7);
  if (v === '::1') v = '127.0.0.1';
  return v.slice(0, 64);
}


/** 响应容错：数组 / {events} / {data} / {items} / 单条事件对象 */
export function extractEvents(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const key of ['events', 'data', 'items', 'alerts']) {
    if (Array.isArray(data[key])) return data[key];
  }
  // webhook 契约：{type:"collect_risk_event", event:{...}}
  if (data.event && typeof data.event === 'object') return [data.event];
  if (data.event_id || data.level || data.id) return [data];
  return [];
}

/** 契约归一：别名字段容错，未知 level 按 warn 落库（不丢信号） */
export function normalizeEvent(raw: any) {
  const ev = raw && typeof raw === 'object' ? raw : {};
  const str = (...keys: string[]) => {
    for (const k of keys) {
      const v = ev[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  };
  const levelRaw = str('level', 'severity', 'risk_level').toLowerCase();
  const level: RiskLevel = (LEVELS as string[]).includes(levelRaw) ? (levelRaw as RiskLevel) : 'warn';
  const metrics = ev.metrics && typeof ev.metrics === 'object' ? ev.metrics : {};
  const seqNum = Number(ev.seq);
  return {
    event_id: str('event_id', 'id', 'eventId'),
    seq: Number.isFinite(seqNum) ? Math.round(seqNum) : null,
    level,
    rule: str('rule', 'rule_code'),
    subject_type: str('subject_type', 'subjectType'),
    key_id: str('key_id', 'keyId'),
    endpoint: str('endpoint'),
    platform: str('platform'),
    scene: str('scene'),
    throttle_until: str('throttle_until', 'throttleUntil'),
    account_id: str('account_id', 'account', 'accountId', 'gateway_account_id'),
    workspace_id: str('workspace_id', 'workspace', 'workspaceId'),
    user_id: str('user_id', 'user', 'userId', 'platform_user_id'),
    email: str('email', 'user_email'),
    ip: normalizeIp(str('ip', 'client_ip', 'remote_ip', 'source_ip')),
    metrics,
    suggested_action: str('suggested_action', 'suggestion', 'action', 'recommended_action'),
    created_at: str('created_at', 'event_created_at', 'occurred_at', 'timestamp'),
  };
}

function presentPunishment(r: any) {
  const params = parseJson<PunishmentParams>(r.params_json, {});
  return {
    id: r.id,
    alert_id: r.alert_id || null,
    type: r.type,
    target_user_id: r.target_user_id || null,
    target_ip: r.target_ip || null,
    workspace_id: r.workspace_id || null,
    status: r.status,
    reason: r.reason || null,
    limit_per_hour: params.limit_per_hour ?? null,
    duration_hours: params.duration_hours ?? null,
    created_by: r.created_by || null,
    created_at: r.created_at,
    expires_at: r.expires_at,
    lifted_by: r.lifted_by || null,
    lifted_at: r.lifted_at,
    lift_reason: r.lift_reason || null,
  };
}
