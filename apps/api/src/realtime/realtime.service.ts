import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { DomainEventsService } from '../common/domain-events';
import {
  DEFAULT_ADMIN_SESSION_HOURS, USER_SESSION_TTL_MS, normalizeSessionCandidates,
  sessionCandidates, sessionRenewal, writeSessionCookie, type SessionInput,
} from '../common/session-cookie';

/**
 * Socket.IO 实时层（3101 唯一投递通道，见《元弈-Socket.IO登录态与定时器收拢技术实现文档》）。
 *
 * - namespace /user（cookie metadream_sid）与 /admin（cookie metadream_admin_sid）强绑定主体，
 *   旧名 sid/admin_sid 仅 DB 有效才认（与网关同名互顶的兼容迁移，见 common/session-cookie），
 *   握手与 HTTP 共用同一套 DB 会话校验（过期/禁用/must_change_password），
 *   无有效会话直接拒绝，绝不降级 guest；跨 namespace 用错 cookie 同样拒绝。
 * - /ticket 是唯一匿名通道：只许 watch 一次性扫码票据房间，票据短 TTL、
 *   单次兑换，匿名连接拿不到任何业务数据。
 * - 推送只带「发生了什么」（id/status/reason），权威数据客户端重拉 HTTP；
 *   重要事件先落库（notifications / jobs / orders），socket 只做加速投递，
 *   断线漏推靠重连补拉 + 60s 对账兜底。
 * - Scheduler Registry：后端定时器统一注册到这里，单一 1s tick 驱动到期检查，
 *   状态落 scheduler_tasks 表，管理端可见/可启停/可立即跑。
 * - Redis adapter 为预留开关（realtime.redis_enabled，默认关）：单实例 SQLite
 *   部署不上 Redis；开启且配了 realtime.redis_url 才动态加载 adapter，
 *   加载失败只告警回落单实例，不拖垮进程。
 */

/** 风控 rule 代码人话化（通知不露内部代码与原始主体 ID） */
function riskKindLabel(code: unknown): string {
  const raw = String(code ?? '').trim();
  const metrics: Record<string, string> = {
    real_fetches: '真实采集次数异常偏高', cache_miss_rate: '缓存未命中率异常偏高',
    cache_hit_rate: '缓存命中率异常偏低', calls: '调用次数异常偏高',
    cached_calls: '缓存调用次数异常偏高', calls_per_min: '每分钟调用次数异常偏高',
    cost_fen: '采集成本异常偏高', keywords: '关键词数量异常偏高',
  };
  const actions: Record<string, string> = {
    observe: '建议观察', throttle_collect: '建议限流采集', throttle: '建议限流',
    ban_user: '建议封禁账号', ban_account: '建议封禁账号', ban_ip: '建议禁止该 IP 采集',
    warn: '提醒', ban_suggest: '建议封禁（待确认）',
  };
  if (!raw) return '异常消耗';
  if (actions[raw]) return actions[raw];
  const m = /^(\d+)(m|h|d)\.([a-z0-9_]+)$/i.exec(raw);
  if (m) return `近 ${m[1]} ${m[2] === 'm' ? '分钟' : m[2] === 'h' ? '小时' : '天'}${metrics[m[3]] ?? '采集消耗异常偏高'}`;
  if (metrics[raw]) return metrics[raw];
  return /^[a-z0-9_.:-]+$/i.test(raw) ? '异常消耗' : raw;
}

export type PrincipalKind = 'user' | 'admin';

export interface Principal {
  kind: PrincipalKind;
  id: string;
  sessionId: string;
  expiresAt: string;
  mustChangePassword?: boolean;
  /** 会话来自旧名 cookie（待 HTTP 响应补写新名迁移） */
  legacyCookie?: boolean;
}

export interface SchedulerTaskDef {
  id: string;
  title: string;
  /** 检查间隔（ms）：到期才真正执行 run，run 内部可再按自身配置决定是否干活 */
  intervalMs: number;
  /** 默认启用；管理端可启停（落库覆盖） */
  enabled?: boolean;
  run: (trigger: 'schedule' | 'manual') => Promise<unknown> | unknown;
}

interface ConnInfo {
  socketId: string;
  kind: PrincipalKind;
  principalId: string;
  sessionId: string;
  ip: string;
  ua: string;
  connectedAt: string;
  lastSeenAt: string;
  workspaceId?: string;
}

const now = () => new Date().toISOString();
const uid = () => randomUUID().replace(/-/g, '');

@Injectable()
export class RealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private io: any = null;
  private tableReady = false;
  /** principalKey(user:id/admin:id) -> socketId 集合 */
  private readonly byPrincipal = new Map<string, Set<string>>();
  private readonly conns = new Map<string, ConnInfo>();
  /** 单 IP 建连速率窗口 */
  private readonly ipWindow = new Map<string, number[]>();
  private readonly tasks = new Map<string, SchedulerTaskDef & { running: boolean; nextAt: number; failures: number }>();
  private readonly pendingTasks: SchedulerTaskDef[] = [];
  private tickTimer: NodeJS.Timeout | null = null;
  private presenceTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly events?: DomainEventsService,
  ) {
    this.subscribeDomainEvents();
  }

  onModuleInit() {
    this.ensureTables();
    for (const def of this.pendingTasks.splice(0)) this.registerTask(def);
    // 单一 tick 驱动全部调度任务（1s 精度），不再散落 setInterval
    this.tickTimer = setInterval(() => { void this.schedulerTick(); }, 1000);
    this.tickTimer.unref?.();
    // 在线心跳清理：lastSeen 超 90s 的连接记录清掉（活性靠引擎 ping/pong）
    this.presenceTimer = setInterval(() => this.prunePresence(), 30_000);
    this.presenceTimer.unref?.();
  }

  onModuleDestroy() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    try { this.io?.close?.(); } catch { /* 关闭失败不阻塞退出 */ }
  }

  private get dbReady() {
    try { return !!this.db?.db; } catch { return false; }
  }

  ensureTables() {
    if (!this.dbReady || this.tableReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        principal_type TEXT NOT NULL,
        principal_id TEXT NOT NULL,
        level TEXT DEFAULT 'info',
        title TEXT DEFAULT '',
        body TEXT DEFAULT '',
        ref_type TEXT DEFAULT '',
        ref_id TEXT DEFAULT '',
        read_at TEXT,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_principal
        ON notifications(principal_type, principal_id, read_at, created_at DESC);
      CREATE TABLE IF NOT EXISTS scheduler_tasks (
        id TEXT PRIMARY KEY,
        title TEXT DEFAULT '',
        interval_ms INTEGER DEFAULT 60000,
        enabled INTEGER DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT DEFAULT '',
        last_error TEXT DEFAULT '',
        last_duration_ms INTEGER,
        next_run_at TEXT,
        run_count INTEGER DEFAULT 0,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS login_tickets (
        id TEXT PRIMARY KEY,
        kind TEXT DEFAULT 'wechat_login',
        status TEXT DEFAULT 'pending',
        user_id TEXT DEFAULT '',
        created_at TEXT,
        expires_at TEXT,
        confirmed_at TEXT,
        used_at TEXT
      );
    `);
    this.tableReady = true;
  }

  /* ------------------------------ 配置 ------------------------------ */

  private cfgNumber(key: string, fallback: number): number {
    try {
      const n = this.config?.getNumber(key, fallback) ?? fallback;
      return Number.isFinite(n) && n > 0 ? n : fallback;
    } catch { return fallback; }
  }
  private cfgBool(key: string, fallback: boolean): boolean {
    try { return this.config?.getBool(key, fallback) ?? fallback; } catch { return fallback; }
  }
  private cfgString(key: string, fallback = ''): string {
    try { return (this.config?.getString(key, fallback) ?? fallback).trim(); } catch { return fallback; }
  }

  /** CORS/Origin 白名单：本机任意端口 + 配置中心 realtime.cors_origins（逗号分隔） */
  private originAllowed(origin: string): boolean {
    if (!origin) return true; // 非浏览器客户端无 Origin，靠 cookie 会话本身鉴权
    try {
      const u = new URL(origin);
      if (['localhost', '127.0.0.1', '::1'].includes(u.hostname)) return true;
      const extra = this.cfgString('realtime.cors_origins').split(',').map((s) => s.trim()).filter(Boolean);
      return extra.includes(origin) || extra.includes(u.origin);
    } catch {
      return false;
    }
  }

  /* ------------------------------ 会话校验（与 HTTP 同口径） ------------------------------ */

  /**
   * 用户会话：sessions 表 + users 未禁用/未删除（同 AuthService.realUserId）。
   * 候选新名优先、旧名仅 DB 有效才认；滑动续期剩余不足 30 天一半时延 DB，
   * 有 res 时补写新名 cookie（Socket 握手无 res，至少延 DB）。
   */
  resolveUserSession(sid?: SessionInput, res?: any): Principal | null {
    if (!this.dbReady) return null;
    for (const candidate of normalizeSessionCandidates(sid, 'user')) {
      const row = this.db.get<{ user_id: string; expires_at: string }>(
        'SELECT user_id,expires_at FROM sessions WHERE sid = ?', candidate.value,
      );
      if (!row) continue;
      if (row.expires_at && row.expires_at <= now()) {
        this.db.run('DELETE FROM sessions WHERE sid = ?', candidate.value);
        continue;
      }
      const user = this.db.get(
        "SELECT id FROM users WHERE id = ? AND COALESCE(status,'active') NOT IN ('disabled','deleted')",
        row.user_id,
      );
      if (!user) continue;
      const renewal = sessionRenewal(row.expires_at, USER_SESSION_TTL_MS);
      if (renewal.renew) {
        this.db.run('UPDATE sessions SET expires_at = ? WHERE sid = ?', renewal.expiresAt, candidate.value);
      }
      if (res && (candidate.legacy || renewal.renew)) {
        writeSessionCookie(res, 'user', candidate.value, USER_SESSION_TTL_MS);
      }
      return {
        kind: 'user', id: row.user_id, sessionId: candidate.value,
        expiresAt: renewal.expiresAt, legacyCookie: candidate.legacy,
      };
    }
    return null;
  }

  /**
   * 管理员会话：admin_sessions + admin_users active（同 AdminService.resolveSession）。
   * 候选新名优先、旧名仅 DB 有效才认；滑动续期剩余不足配置时长（默认 12h）
   * 一半时延 DB，有 res 时补写新名 cookie（Socket 握手无 res，至少延 DB）。
   */
  resolveAdminSession(sid?: SessionInput, res?: any): Principal | null {
    if (!this.dbReady) return null;
    const ttlMs = this.cfgNumber('security.admin_session_hours', DEFAULT_ADMIN_SESSION_HOURS) * 3600 * 1000;
    for (const candidate of normalizeSessionCandidates(sid, 'admin')) {
      const session = this.db.get<{ admin_id: string; expires_at: string }>(
        'SELECT admin_id,expires_at FROM admin_sessions WHERE sid = ?', candidate.value,
      );
      if (!session) continue;
      if (session.expires_at && session.expires_at <= now()) {
        this.db.run('DELETE FROM admin_sessions WHERE sid = ?', candidate.value);
        continue;
      }
      const row = this.db.get<{ id: string; status: string; must_change_password: number }>(
        'SELECT id,status,must_change_password FROM admin_users WHERE id = ?', session.admin_id,
      );
      if (!row || row.status !== 'active') continue;
      const renewal = sessionRenewal(session.expires_at, ttlMs);
      if (renewal.renew) {
        this.db.run('UPDATE admin_sessions SET expires_at = ? WHERE sid = ?', renewal.expiresAt, candidate.value);
      }
      if (res && (candidate.legacy || renewal.renew)) {
        writeSessionCookie(res, 'admin', candidate.value, ttlMs);
      }
      return {
        kind: 'admin', id: row.id, sessionId: candidate.value, expiresAt: renewal.expiresAt,
        mustChangePassword: !!row.must_change_password, legacyCookie: candidate.legacy,
      };
    }
    return null;
  }

  /* ------------------------------ 挂载 Socket.IO ------------------------------ */

  attach(httpServer: any) {
    if (this.io) return this.io;
    // 动态 require：依赖未装时 API 本体仍可启动并明示实时层不可用，不假装
    let Server: any;
    try {
      Server = require('socket.io').Server;
    } catch (e) {
      this.logger.error(`socket.io 未安装，实时层未启用：${(e as Error).message}`);
      return null;
    }
    this.io = new Server(httpServer, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      pingInterval: 25_000,
      pingTimeout: 20_000,
      maxHttpBufferSize: 1024 * 1024,
      cors: {
        origin: (origin: string, cb: (err: Error | null, ok?: boolean) => void) =>
          cb(null, this.originAllowed(origin ?? '')),
        credentials: true,
      },
    });
    void this.maybeRedisAdapter();
    this.setupNamespace('user');
    this.setupNamespace('admin');
    this.setupTicketNamespace();
    this.logger.log('socket.io 已挂载：/user(metadream_sid) /admin(metadream_admin_sid) /ticket(匿名票据)');
    return this.io;
  }

  /** Redis adapter 预留开关：默认关；开启需 realtime.redis_url，失败回落单实例 */
  private async maybeRedisAdapter() {
    if (!this.cfgBool('realtime.redis_enabled', false)) return;
    const url = this.cfgString('realtime.redis_url');
    if (!url) {
      this.logger.warn('realtime.redis_enabled 已开但未配 realtime.redis_url，保持单实例');
      return;
    }
    try {
      const { createAdapter } = require('@socket.io/redis-adapter');
      const { createClient } = require('redis');
      const pub = createClient({ url });
      const sub = pub.duplicate();
      await Promise.all([pub.connect(), sub.connect()]);
      this.io.adapter(createAdapter(pub, sub));
      this.logger.log('socket.io Redis adapter 已启用（多实例模式）');
    } catch (e) {
      this.logger.error(`Redis adapter 启用失败，回落单实例：${(e as Error).message}`);
    }
  }

  private setupNamespace(kind: PrincipalKind) {
    const nsp = this.io.of(`/${kind}`);
    nsp.use((socket: any, next: (err?: Error) => void) => {
      try {
        const headers = socket.handshake?.headers ?? {};
        if (!this.originAllowed(String(headers.origin ?? ''))) {
          return next(new Error('origin_not_allowed'));
        }
        const ip = String(socket.handshake?.address ?? '');
        if (!this.ipRateOk(ip)) return next(new Error('rate_limited'));
        // 握手无 res 可补写 cookie：新名优先、旧名 DB 有效才认，续期至少延 DB，
        // 新名迁移靠后续 HTTP status/me/通知响应补写（不清旧名以免踢网关）。
        const candidates = sessionCandidates(String(headers.cookie ?? ''), kind);
        const principal = kind === 'user' ? this.resolveUserSession(candidates) : this.resolveAdminSession(candidates);
        if (!principal) return next(new Error('unauthorized'));
        if (principal.mustChangePassword) return next(new Error('must_change_password'));
        const limit = Math.floor(this.cfgNumber('realtime.max_connections_per_principal', 10));
        const existing = this.byPrincipal.get(`${kind}:${principal.id}`)?.size ?? 0;
        if (existing >= limit) return next(new Error('too_many_connections'));
        socket.data.principal = principal;
        socket.data.ip = ip;
        socket.data.ua = String(headers['user-agent'] ?? '').slice(0, 200);
        next();
      } catch (e) {
        next(new Error('unauthorized'));
      }
    });
    nsp.on('connection', (socket: any) => this.onConnection(kind, socket));
  }

  private ipRateOk(ip: string): boolean {
    const limit = Math.floor(this.cfgNumber('realtime.max_connects_per_ip_per_minute', 120));
    const t = Date.now();
    const arr = (this.ipWindow.get(ip) ?? []).filter((x) => t - x < 60_000);
    arr.push(t);
    this.ipWindow.set(ip, arr);
    return arr.length <= limit;
  }

  private onConnection(kind: PrincipalKind, socket: any) {
    const principal: Principal = socket.data.principal;
    const key = `${kind}:${principal.id}`;
    if (!this.byPrincipal.has(key)) this.byPrincipal.set(key, new Set());
    this.byPrincipal.get(key)!.add(socket.id);
    this.conns.set(socket.id, {
      socketId: socket.id, kind, principalId: principal.id, sessionId: principal.sessionId,
      ip: socket.data.ip ?? '', ua: socket.data.ua ?? '',
      connectedAt: now(), lastSeenAt: now(),
    });
    socket.join(`principal:${kind}:${principal.id}`);
    socket.join(`surface:${kind}`);
    if (kind === 'user') {
      // 加入其全部工作台房间：job/pipeline 事件按 workspace 投递
      try {
        const rows = this.db.all<{ workspace_id: string }>(
          'SELECT workspace_id FROM members WHERE user_id = ?', principal.id,
        );
        for (const r of rows) socket.join(`workspace:${r.workspace_id}`);
      } catch { /* members 表异常不阻断连接 */ }
    }
    // 连接即推：会话有效期、未读数、进行中任务快照（替代首屏轮询）
    socket.emit('auth:session:extended', { expiresAt: principal.expiresAt });
    socket.emit('notification:unread', { count: this.unreadCount(kind, principal.id) });
    if (kind === 'user') socket.emit('job:snapshot', { jobs: this.runningJobsForUser(principal.id) });
    this.broadcastPresence(kind, principal.id, true);

    socket.on('workspace:switch', (payload: any, ack?: (r: any) => void) => {
      const workspaceId = String(payload?.workspaceId ?? '');
      const member = kind === 'user' && workspaceId
        ? this.db.get('SELECT id FROM members WHERE user_id = ? AND workspace_id = ?', principal.id, workspaceId)
        : null;
      if (!member) { ack?.({ ok: false, error: 'not_member' }); return; }
      socket.join(`workspace:${workspaceId}`);
      const conn = this.conns.get(socket.id);
      if (conn) conn.workspaceId = workspaceId;
      ack?.({ ok: true, workspaceId });
    });
    socket.on('presence:ping', () => {
      const conn = this.conns.get(socket.id);
      if (conn) conn.lastSeenAt = now();
    });
    socket.on('disconnect', () => {
      this.byPrincipal.get(key)?.delete(socket.id);
      if (this.byPrincipal.get(key)?.size === 0) this.byPrincipal.delete(key);
      this.conns.delete(socket.id);
      if (!this.byPrincipal.has(key)) this.broadcastPresence(kind, principal.id, false);
    });
  }

  private broadcastPresence(kind: PrincipalKind, principalId: string, online: boolean) {
    // 在线状态只推管理端，不进 user namespace
    this.io?.of('/admin')?.emit('presence:changed', { kind, principalId, online, at: now() });
  }

  private prunePresence() {
    const cutoff = Date.now() - 90_000;
    for (const [socketId, conn] of this.conns) {
      if (new Date(conn.lastSeenAt).getTime() < cutoff && !this.io?.of(`/${conn.kind}`)?.sockets?.has(socketId)) {
        this.conns.delete(socketId);
        this.byPrincipal.get(`${conn.kind}:${conn.principalId}`)?.delete(socketId);
      }
    }
  }

  /* ------------------------------ 匿名票据通道 ------------------------------ */

  private setupTicketNamespace() {
    const nsp = this.io.of('/ticket');
    nsp.use((socket: any, next: (err?: Error) => void) => {
      const headers = socket.handshake?.headers ?? {};
      if (!this.originAllowed(String(headers.origin ?? ''))) return next(new Error('origin_not_allowed'));
      if (!this.ipRateOk(String(socket.handshake?.address ?? ''))) return next(new Error('rate_limited'));
      next();
    });
    nsp.on('connection', (socket: any) => {
      socket.on('ticket:watch', (payload: any, ack?: (r: any) => void) => {
        const ticket = String(payload?.ticket ?? '');
        const row = this.ticketStatus(ticket);
        if (!row) { ack?.({ ok: false, error: 'ticket_not_found' }); return; }
        socket.join(`ticket:${ticket}`);
        // 订阅即推当前状态，防「确认发生在订阅前」的竞态
        socket.emit('ticket:status', { ticket, status: row.status });
        ack?.({ ok: true, status: row.status });
      });
    });
  }

  createTicket(kind = 'wechat_login'): { ticket: string; expires_in: number } {
    this.ensureTables();
    const ticket = randomBytes(18).toString('hex');
    const ttlSec = 300;
    this.db.run(
      'INSERT INTO login_tickets (id,kind,status,created_at,expires_at) VALUES (?,?,?,?,?)',
      ticket, kind, 'pending', now(), new Date(Date.now() + ttlSec * 1000).toISOString(),
    );
    return { ticket, expires_in: ttlSec };
  }

  ticketStatus(ticket: string): { status: string; user_id: string } | null {
    this.ensureTables();
    if (!ticket) return null;
    const row = this.db.get<any>('SELECT * FROM login_tickets WHERE id = ?', ticket);
    if (!row) return null;
    if (row.status === 'pending' && row.expires_at <= now()) {
      this.db.run("UPDATE login_tickets SET status='expired' WHERE id = ?", ticket);
      row.status = 'expired';
      this.emitTicket(ticket, 'expired');
    }
    return { status: row.status, user_id: row.user_id ?? '' };
  }

  confirmTicket(ticket: string, userId: string): boolean {
    this.ensureTables();
    const row = this.db.get<any>('SELECT * FROM login_tickets WHERE id = ?', ticket);
    if (!row || row.status !== 'pending' || row.expires_at <= now()) return false;
    this.db.run(
      "UPDATE login_tickets SET status='confirmed', user_id=?, confirmed_at=? WHERE id=?",
      userId, now(), ticket,
    );
    this.emitTicket(ticket, 'confirmed');
    return true;
  }

  /** 单次兑换：确认后换会话，兑换即 used，防重放 */
  consumeTicket(ticket: string): string {
    this.ensureTables();
    const row = this.db.get<any>('SELECT * FROM login_tickets WHERE id = ?', ticket);
    if (!row || row.status !== 'confirmed' || row.expires_at <= now() || !row.user_id) return '';
    this.db.run("UPDATE login_tickets SET status='used', used_at=? WHERE id=? AND status='confirmed'", now(), ticket);
    this.emitTicket(ticket, 'used');
    return String(row.user_id);
  }

  private emitTicket(ticket: string, status: string) {
    this.io?.of('/ticket')?.to(`ticket:${ticket}`)?.emit('ticket:status', { ticket, status });
  }

  /* ------------------------------ 投递 API（Realtime Bus） ------------------------------ */

  emitToPrincipal(kind: PrincipalKind, principalId: string, event: string, payload: Record<string, any>) {
    this.io?.of(`/${kind}`)?.to(`principal:${kind}:${principalId}`)?.emit(event, { ...payload, at: now() });
  }

  emitToWorkspace(workspaceId: string, event: string, payload: Record<string, any>) {
    if (!workspaceId) return;
    this.io?.of('/user')?.to(`workspace:${workspaceId}`)?.emit(event, { ...payload, at: now() });
  }

  broadcastSurface(kind: PrincipalKind, event: string, payload: Record<string, any>) {
    this.io?.of(`/${kind}`)?.to(`surface:${kind}`)?.emit(event, { ...payload, at: now() });
  }

  /** 撤销即断：先推 revoked 再服务端主动断开（双保险，不靠客户端自觉） */
  revokePrincipal(kind: PrincipalKind, principalId: string, reason: string, exceptSessionId = '') {
    const key = `${kind}:${principalId}`;
    const socketIds = [...(this.byPrincipal.get(key) ?? [])];
    for (const socketId of socketIds) {
      const conn = this.conns.get(socketId);
      if (exceptSessionId && conn?.sessionId === exceptSessionId) continue;
      const socket = this.io?.of(`/${kind}`)?.sockets?.get(socketId);
      if (socket) {
        socket.emit('auth:session:revoked', { reason });
        socket.disconnect(true);
      }
    }
    this.broadcastPresence(kind, principalId, false);
  }

  revokeSession(kind: PrincipalKind, sessionId: string, reason: string) {
    for (const conn of [...this.conns.values()]) {
      if (conn.kind !== kind || conn.sessionId !== sessionId) continue;
      const socket = this.io?.of(`/${kind}`)?.sockets?.get(conn.socketId);
      if (socket) {
        socket.emit('auth:session:revoked', { reason });
        socket.disconnect(true);
      }
    }
  }

  /* ------------------------------ 在线与设备 ------------------------------ */

  presence() {
    const byPrincipal: Record<string, { kind: PrincipalKind; principalId: string; connections: number; lastSeenAt: string }> = {};
    for (const conn of this.conns.values()) {
      const key = `${conn.kind}:${conn.principalId}`;
      byPrincipal[key] ??= { kind: conn.kind, principalId: conn.principalId, connections: 0, lastSeenAt: conn.lastSeenAt };
      byPrincipal[key].connections += 1;
      if (conn.lastSeenAt > byPrincipal[key].lastSeenAt) byPrincipal[key].lastSeenAt = conn.lastSeenAt;
    }
    return {
      total_connections: this.conns.size,
      online_users: Object.values(byPrincipal).filter((p) => p.kind === 'user').length,
      online_admins: Object.values(byPrincipal).filter((p) => p.kind === 'admin').length,
      principals: Object.values(byPrincipal),
      devices: [...this.conns.values()].map((c) => ({
        socket_id: c.socketId, kind: c.kind, principal_id: c.principalId,
        ip: c.ip, ua: c.ua, connected_at: c.connectedAt, last_seen_at: c.lastSeenAt,
        workspace_id: c.workspaceId ?? '',
        // sessionId 不出参：设备列表不需要会话凭证本身
      })),
    };
  }

  isOnline(kind: PrincipalKind, principalId: string): boolean {
    return (this.byPrincipal.get(`${kind}:${principalId}`)?.size ?? 0) > 0;
  }

  /** 管理员踢下线：删 DB 会话 + 断 socket。kind=user 踢全部会话，admin 同理 */
  kickPrincipal(kind: PrincipalKind, principalId: string, reason = 'admin_kick') {
    this.ensureTables();
    if (kind === 'user') this.db.run('DELETE FROM sessions WHERE user_id = ?', principalId);
    else this.db.run('DELETE FROM admin_sessions WHERE admin_id = ?', principalId);
    this.revokePrincipal(kind, principalId, reason);
    return { ok: true, kind, principal_id: principalId };
  }

  /* ------------------------------ 通知（落库 + 推送） ------------------------------ */

  notify(kind: PrincipalKind, principalId: string, input: { level?: string; title: string; body?: string; refType?: string; refId?: string }) {
    this.ensureTables();
    if (!principalId) return null;
    const id = uid();
    this.db.run(
      'INSERT INTO notifications (id,principal_type,principal_id,level,title,body,ref_type,ref_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, kind, principalId, input.level ?? 'info', input.title, input.body ?? '',
      input.refType ?? '', input.refId ?? '', now(),
    );
    this.emitToPrincipal(kind, principalId, 'notification:new', {
      id, level: input.level ?? 'info', title: input.title, refType: input.refType ?? '', refId: input.refId ?? '',
    });
    this.emitToPrincipal(kind, principalId, 'notification:unread', { count: this.unreadCount(kind, principalId) });
    return id;
  }

  notifyAllAdmins(input: { level?: string; title: string; body?: string; refType?: string; refId?: string }) {
    try {
      const admins = this.db.all<{ id: string }>("SELECT id FROM admin_users WHERE status='active'");
      for (const a of admins) this.notify('admin', a.id, input);
    } catch { /* admin_users 未就绪时跳过，事件本身仍广播 */ }
    this.broadcastSurface('admin', 'notification:new', { title: input.title, level: input.level ?? 'info' });
  }

  unreadCount(kind: PrincipalKind, principalId: string): number {
    try {
      this.ensureTables();
      return this.db.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM notifications WHERE principal_type=? AND principal_id=? AND read_at IS NULL',
        kind, principalId,
      )?.n ?? 0;
    } catch { return 0; }
  }

  listNotifications(kind: PrincipalKind, principalId: string, limit = 50) {
    this.ensureTables();
    const items = this.db.all(
      `SELECT id,level,title,body,ref_type,ref_id,read_at,created_at FROM notifications
       WHERE principal_type=? AND principal_id=? ORDER BY created_at DESC LIMIT ?`,
      kind, principalId, Math.min(100, Math.max(1, limit)),
    );
    return { items, unread: this.unreadCount(kind, principalId) };
  }

  markNotificationsRead(kind: PrincipalKind, principalId: string, ids?: string[]) {
    this.ensureTables();
    if (ids?.length) {
      const marks = ids.map(() => '?').join(',');
      this.db.run(
        `UPDATE notifications SET read_at=? WHERE principal_type=? AND principal_id=? AND id IN (${marks})`,
        now(), kind, principalId, ...ids,
      );
    } else {
      this.db.run(
        'UPDATE notifications SET read_at=? WHERE principal_type=? AND principal_id=? AND read_at IS NULL',
        now(), kind, principalId,
      );
    }
    const unread = this.unreadCount(kind, principalId);
    this.emitToPrincipal(kind, principalId, 'notification:unread', { count: unread });
    return { ok: true, unread };
  }

  /* ------------------------------ 进行中任务快照 ------------------------------ */

  runningJobsForUser(userId: string) {
    try {
      const rows = this.db.all<any>(
        `SELECT j.id,j.workspace_id,j.type,j.status,j.created_at FROM jobs j
         JOIN members m ON m.workspace_id = j.workspace_id AND m.user_id = ?
         WHERE j.status IN ('queued','running') ORDER BY j.created_at DESC LIMIT 50`,
        userId,
      );
      return rows.map((r) => ({ jobId: r.id, workspaceId: r.workspace_id, kind: r.type, status: r.status, createdAt: r.created_at }));
    } catch { return []; }
  }

  /* ------------------------------ Scheduler Registry ------------------------------ */

  registerTask(def: SchedulerTaskDef) {
    if (!this.dbReady) { this.pendingTasks.push(def); return; }
    this.ensureTables();
    const existing = this.db.get<any>('SELECT * FROM scheduler_tasks WHERE id = ?', def.id);
    const enabled = existing ? !!existing.enabled : def.enabled !== false;
    this.db.run(
      `INSERT INTO scheduler_tasks (id,title,interval_ms,enabled,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, interval_ms=excluded.interval_ms, updated_at=excluded.updated_at`,
      def.id, def.title, def.intervalMs, enabled ? 1 : 0, now(),
    );
    this.tasks.set(def.id, {
      ...def, running: false, failures: 0,
      // 首次到期 = 注册后一个间隔；需要启动即跑的任务自己在 run 内判到期
      nextAt: Date.now() + Math.min(def.intervalMs, 60_000),
    });
    this.logger.log(`调度任务已注册：${def.id}（${def.title}，每 ${Math.round(def.intervalMs / 1000)}s 检查，${enabled ? '启用' : '停用'}）`);
  }

  private async schedulerTick() {
    const t = Date.now();
    for (const task of this.tasks.values()) {
      if (task.running || t < task.nextAt) continue;
      const row = this.db.get<any>('SELECT enabled FROM scheduler_tasks WHERE id = ?', task.id);
      if (row && !row.enabled) { task.nextAt = t + task.intervalMs; continue; }
      void this.runTask(task.id, 'schedule');
    }
  }

  async runTask(id: string, trigger: 'schedule' | 'manual' = 'manual') {
    const task = this.tasks.get(id);
    if (!task) return { ok: false, error: 'task_not_registered' };
    if (task.running) return { ok: false, error: 'already_running' };
    task.running = true;
    const started = Date.now();
    this.broadcastSurface('admin', 'scheduler:task', { taskId: id, status: 'running' });
    try {
      const result = await task.run(trigger);
      const duration = Date.now() - started;
      task.failures = 0;
      task.nextAt = Date.now() + task.intervalMs;
      this.db.run(
        `UPDATE scheduler_tasks SET last_run_at=?, last_status='ok', last_error='',
         last_duration_ms=?, next_run_at=?, run_count=run_count+1, updated_at=? WHERE id=?`,
        now(), duration, new Date(task.nextAt).toISOString(), now(), id,
      );
      this.broadcastSurface('admin', 'scheduler:task', { taskId: id, status: 'ok', durationMs: duration });
      return { ok: true, duration_ms: duration, result: result ?? null };
    } catch (e) {
      const duration = Date.now() - started;
      task.failures += 1;
      // 失败退避：间隔 × 2^失败次数，上限 1 小时
      const backoff = Math.min(task.intervalMs * 2 ** Math.min(task.failures, 6), 3600_000);
      task.nextAt = Date.now() + backoff;
      const message = (e as Error).message ?? String(e);
      this.db.run(
        `UPDATE scheduler_tasks SET last_run_at=?, last_status='error', last_error=?,
         last_duration_ms=?, next_run_at=?, run_count=run_count+1, updated_at=? WHERE id=?`,
        now(), message.slice(0, 500), duration, new Date(task.nextAt).toISOString(), now(), id,
      );
      this.broadcastSurface('admin', 'scheduler:task', { taskId: id, status: 'error', error: message });
      this.logger.warn(`调度任务 ${id} 失败（第 ${task.failures} 次，退避 ${Math.round(backoff / 1000)}s）：${message}`);
      return { ok: false, error: message, duration_ms: duration };
    } finally {
      task.running = false;
    }
  }

  setTaskEnabled(id: string, enabled: boolean) {
    this.ensureTables();
    this.db.run('UPDATE scheduler_tasks SET enabled=?, updated_at=? WHERE id=?', enabled ? 1 : 0, now(), id);
    const task = this.tasks.get(id);
    if (task && enabled) task.nextAt = Math.min(task.nextAt, Date.now() + 1000);
    this.broadcastSurface('admin', 'scheduler:task', { taskId: id, status: enabled ? 'enabled' : 'disabled' });
    return { ok: true, id, enabled };
  }

  listTasks() {
    this.ensureTables();
    const rows = this.db.all<any>('SELECT * FROM scheduler_tasks ORDER BY id');
    return rows.map((r) => ({
      id: r.id, title: r.title, interval_ms: r.interval_ms, enabled: !!r.enabled,
      running: !!this.tasks.get(r.id)?.running,
      registered: this.tasks.has(r.id),
      last_run_at: r.last_run_at, last_status: r.last_status, last_error: r.last_error,
      last_duration_ms: r.last_duration_ms, next_run_at: r.next_run_at, run_count: r.run_count,
    }));
  }

  /* ------------------------------ 领域事件订阅 ------------------------------ */

  private subscribeDomainEvents() {
    if (!this.events) return;
    const on = (name: string, fn: (p: any) => void) =>
      this.events!.on(name, (p) => { try { fn(p); } catch (e) { this.logger.warn(`${name} 投递失败：${(e as Error).message}`); } });

    // 会话撤销：所有撤销入口统一发此事件（登出/改密/重置/禁用/封禁）
    on('auth.session.revoked', (p) => {
      const kind: PrincipalKind = p.kind === 'admin' ? 'admin' : 'user';
      if (p.sessionId) this.revokeSession(kind, String(p.sessionId), String(p.reason ?? 'revoked'));
      else if (p.principalId) this.revokePrincipal(kind, String(p.principalId), String(p.reason ?? 'revoked'), String(p.exceptSessionId ?? ''));
    });
    on('job.updated', (p) => {
      const payload = {
        jobId: p.jobId, kind: p.kind ?? '', status: p.status ?? '',
        stage: p.stage ?? '', progress: p.progress ?? null, workspaceId: p.workspaceId ?? '',
        contentId: p.contentId ?? '',
      };
      if (p.workspaceId) this.emitToWorkspace(String(p.workspaceId), 'job:updated', payload);
      if (p.userId) this.emitToPrincipal('user', String(p.userId), 'job:updated', payload);
      this.broadcastSurface('admin', 'job:updated', payload);
      if (['success', 'failed', 'cancelled'].includes(String(p.status)) && p.workspaceId) {
        const owner = this.db.get<{ owner_id: string }>('SELECT owner_id FROM workspaces WHERE id = ?', p.workspaceId);
        if (owner?.owner_id) {
          this.notify('user', owner.owner_id, {
            level: p.status === 'success' ? 'success' : 'error',
            title: `${p.label || '任务'}${p.status === 'success' ? '已完成' : p.status === 'cancelled' ? '已取消' : '失败'}`,
            refType: 'job', refId: String(p.jobId ?? ''),
          });
        }
      }
    });
    on('pipeline.updated', (p) => {
      const payload = { contentId: p.contentId ?? '', workspaceId: p.workspaceId ?? '', step: p.step ?? '', status: p.status ?? '' };
      if (p.workspaceId) this.emitToWorkspace(String(p.workspaceId), 'pipeline:updated', payload);
    });
    on('order.fulfilled', (p) => {
      if (p.userId) {
        this.emitToPrincipal('user', String(p.userId), 'order:updated', { orderId: p.orderId ?? '', orderNo: p.orderNo ?? '', status: 'paid' });
        // 契约 1.2 收银台事件：payload 只给定位，前端收到后必须调 get_order 确认
        this.emitToPrincipal('user', String(p.userId), 'payment.order_updated', {
          contract_version: '1.2', app_code: 'metadream',
          biz_order_no: p.orderNo ?? '', status: 'paid',
          updated_at: new Date().toISOString(),
        });
        this.emitToPrincipal('user', String(p.userId), 'account:updated', { reason: 'order_paid' });
        this.notify('user', String(p.userId), { level: 'success', title: '支付成功，权益已到账', refType: 'order', refId: String(p.orderId ?? '') });
      }
      this.broadcastSurface('admin', 'order:updated', { orderId: p.orderId ?? '', status: 'paid' });
    });
    on('order.refunded', (p) => {
      if (p.userId) {
        this.emitToPrincipal('user', String(p.userId), 'order:updated', { orderId: p.orderId ?? '', orderNo: p.orderNo ?? '', status: 'refunded' });
        this.emitToPrincipal('user', String(p.userId), 'payment.order_updated', {
          contract_version: '1.2', app_code: 'metadream',
          biz_order_no: p.orderNo ?? '', status: 'refunded',
          updated_at: new Date().toISOString(),
        });
        this.emitToPrincipal('user', String(p.userId), 'account:updated', { reason: 'order_refunded' });
        this.notify('user', String(p.userId), { level: 'info', title: '退款已处理', refType: 'order', refId: String(p.orderId ?? '') });
      }
      this.broadcastSurface('admin', 'order:updated', { orderId: p.orderId ?? '', status: 'refunded' });
    });
    on('account.updated', (p) => {
      if (p.userId) this.emitToPrincipal('user', String(p.userId), 'account:updated', { reason: p.reason ?? 'updated' });
    });
    on('catalog.updated', (p) => {
      this.broadcastSurface('admin', 'catalog:updated', { scope: p.scope ?? 'gateway' });
      this.broadcastSurface('user', 'catalog:updated', { scope: p.scope ?? 'gateway' });
    });
    on('risk.signal', (p) => {
      const label = riskKindLabel(p.kind || p.level);
      this.broadcastSurface('admin', 'risk:signal', { level: p.level ?? 'warn', kind: label, alertId: p.alertId ?? '' });
      this.notifyAllAdmins({
        level: p.level === 'ban_suggest' ? 'error' : 'warn',
        title: `风控信号：${label}`,
        body: '采集消耗出现异常，请到后台「风控告警」查看处理。',
        refType: 'risk_alert', refId: String(p.alertId ?? ''),
      });
    });
    on('agent.step', (p) => {
      // 3103 真增量经 3101 转发：step 事件推给发起用户
      if (p.userId) this.emitToPrincipal('user', String(p.userId), 'agent:step', {
        planId: p.planId ?? '', name: p.name ?? '', ok: p.ok ?? true,
      });
    });
  }
}
