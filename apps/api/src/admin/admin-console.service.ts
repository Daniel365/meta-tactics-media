import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { CONFIG_SCHEMAS } from '../config-center/config-schemas';
import { BillingService } from '../billing/billing.service';
import {
  PaymentChannelConfigService,
  checkoutKindDef,
  isAdapterSupported,
} from '../payment/payment-channel-config.service';
import { ReferralService } from '../referral/referral.service';
import { AdminService, normalizeAdminEmail, type AdminInfo } from './admin.service';
import { DomainEventsService } from '../common/domain-events';
import { RealtimeService } from '../realtime/realtime.service';
import { isMember } from '../common/pricing';
import { evaluateBenefitsCore, resolveTier } from '../common/entitlements';
import {
  ensureGatewayTables, fetchInternalCost, mergeCostRevenue, syncGatewayCatalog,
} from '../common/gateway-catalog';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const todayUtc = () => now().slice(0, 10);

/* ------------------------------ 通用 helpers ------------------------------ */

export function maskEmail(email?: string | null): string | null {
  const v = String(email ?? '').trim();
  if (!v) return null;
  const at = v.indexOf('@');
  if (at <= 0) return `${v.slice(0, 1)}***`;
  const local = v.slice(0, at);
  return `${local.slice(0, 1)}${'*'.repeat(Math.min(3, Math.max(1, local.length - 1)))}${v.slice(at)}`;
}

function parseJson<T = any>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function requireInt(value: unknown, label: string, min = 0): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw new BadRequestException(`${label} 必须是 >= ${min} 的整数`);
  }
  return n;
}

function optionalInt(value: unknown, label: string, min = 0): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requireInt(value, label, min);
}

function pageParams(query: any = {}) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(Number(query.page_size ?? query.pageSize) || 20)));
  return { page, page_size: pageSize, offset: (page - 1) * pageSize };
}

function paged<T>(items: T[], total: number, p: { page: number; page_size: number }) {
  return { items, total, page: p.page, page_size: p.page_size };
}

/** LIKE 参数转义，避免用户输入 %/_ 变成通配 */
function likeParam(q: string) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** scrypt 密码摘要：salt:hash(64B hex)，与 admin.service / auth 同格式 */
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

/** 密码入参校验（只校验长度，原文永不入审计/响应） */
function requirePassword(value: unknown): string {
  const password = String(value ?? '');
  if (password.length < 6) throw new BadRequestException('密码至少 6 位');
  return password;
}

/** 布尔标记入参：接受 true/false、1/0、'1'/'0'/'true'/'false'，未传用 fallback */
function parseBoolFlag(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  throw new BadRequestException('布尔字段只能是 true/false 或 1/0');
}

/* ------------------------------ 看板周期 ------------------------------ */

export type DashboardRange = 'today' | '7d' | '30d';

/** UTC 日期加减天（入参/出参 YYYY-MM-DD） */
export function shiftDay(day: string, deltaDays: number): string {
  const t = new Date(`${day}T00:00:00Z`).getTime() + deltaDays * 864e5;
  return new Date(t).toISOString().slice(0, 10);
}

/** [from,to] 闭区间逐日列举（UTC），from>to 时返回空数组 */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = shiftDay(d, 1)) days.push(d);
  return days;
}

/**
 * 看板周期：today=今日 1 天、7d=含今日近 7 天、30d=含今日近 30 天；
 * 上一周期为紧邻本期之前的等长区间（环比口径）。非法 range 抛 400。
 */
export function dashboardPeriod(range: string, today: string) {
  const days = range === 'today' ? 1 : range === '7d' ? 7 : range === '30d' ? 30 : 0;
  if (!days) {
    throw new BadRequestException('range 只能是 today / 7d / 30d');
  }
  const to = today;
  const from = shiftDay(to, -(days - 1));
  const prevTo = shiftDay(from, -1);
  const prevFrom = shiftDay(prevTo, -(days - 1));
  return {
    range: range as DashboardRange, days, from, to,
    prev_from: prevFrom, prev_to: prevTo,
  };
}

/** 环比：上期为 0 时 delta_ratio=null（前端显示「上期为 0」，不报无穷大） */
export function metricDelta(value: number, prev: number) {
  const v = Math.round(Number(value ?? 0)) || 0;
  const p = Math.round(Number(prev ?? 0)) || 0;
  return {
    value: v,
    prev: p,
    delta: v - p,
    delta_ratio: p !== 0 ? Number(((v - p) / Math.abs(p)).toFixed(4)) : null,
  };
}

/* ------------------------------ 权益 ------------------------------ */

export const BENEFIT_TYPES = [
  { type: 'discount', label: '折扣/固定价', value_kinds: ['fixed_price', 'percent_off', 'amount_off'] },
  { type: 'credits_grant', label: '赠送积分', value_kinds: ['credits'] },
  { type: 'priority', label: '排队优先级', value_kinds: ['level'] },
  { type: 'quota', label: '免费额度', value_kinds: ['daily_quota', 'monthly_quota'] },
  { type: 'feature_access', label: '全库供给', value_kinds: ['full_library'] },
] as const;

function presentBenefit(row: any, boundSkus: string[] = [], latestVersion: any = null) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    value_kind: row.value_kind,
    config: parseJson(row.config_json, {}),
    enabled: row.enabled === 1 || row.enabled === true,
    sort_order: row.sort_order ?? 0,
    bound_product_skus: boundSkus,
    latest_version: latestVersion
      ? {
          id: latestVersion.id,
          version: latestVersion.version,
          published_by: latestVersion.published_by,
          published_at: latestVersion.published_at,
          note: latestVersion.note ?? '',
        }
      : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * 权益求值：给定用户，算出当前生效权益与关键功能有效价。
 * - 会员有效时取其 member_sku 绑定的启用模板；
 * - 默认档每日免费额度（code=default_daily_quota）对所有人生效；
 * - 有效价先取 feature_prices 会员价/基础价，再被 discount 模板覆盖
 *   （fixed 固定价 / percent_off 比例 / amount_off 立减，下限 0）。
 * 供后台自检与后续 pricing 接入复用；表未就绪时回落空权益不抛错。
 */
export function evaluateBenefits(db: StorageService, userId: string) {
  // 核心求值在 common/entitlements（扣分表有效价 + feature_access 全库 +
  // 月额度剩余）；此处保留导出签名供后台自检与旧调用方复用。
  const core = evaluateBenefitsCore(db, userId);
  return {
    ...core,
    benefits: core.benefits.map((b) => ({ ...b, bound_product_skus: [] as string[], latest_version: null })),
  };
}

/**
 * 后台管理控制台业务：概览/用户/商品/权益/扣分表/订单/流水/分佣结算/
 * 兑换码/公告/审计/meta-tactics-gateway 网关资产/用户资产/支付自检。
 * 路由与权限点在 admin-console.controller.ts；写操作在此统一记审计。
 * 金额一律整数分，积分整数；邮箱等敏感字段出参前打码。
 */
@Injectable()
export class AdminConsoleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AdminConsoleService.name);

  constructor(
    private readonly db: StorageService,
    private readonly adminService: AdminService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly billing?: BillingService,
    @Optional() private readonly referral?: ReferralService,
    @Optional() private readonly events?: DomainEventsService,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly paymentChannels?: PaymentChannelConfigService,
  ) {}

  private syncRunning = false;
  private lastAutoSyncAt = 0;

  /**
   * 网关目录定时同步骨架：配置 gateway.sync_enabled（默认关）+
   * gateway.sync_interval_minutes（默认 5 分钟）。每分钟检查一次是否到期，
   * ETag 增量同步，未配置/失败只记日志不拖垮进程。
   */
  onModuleInit() {
    // 目录同步收拢进 Scheduler Registry（每分钟检查到期，状态落 DB）
    this.realtime?.registerTask({
      id: 'gateway-catalog-sync', title: '网关目录同步', intervalMs: 60_000,
      run: () => this.maybeAutoSync(),
    });
  }

  onModuleDestroy() {}

  private async maybeAutoSync() {
    let enabled = false;
    let intervalMinutes = 5;
    try {
      enabled = this.config?.getBool('gateway.sync_enabled') ?? false;
      intervalMinutes = this.config?.getNumber('gateway.sync_interval_minutes') ?? 5;
    } catch { /* 配置未就绪按关闭处理 */ }
    if (!enabled || !(intervalMinutes > 0) || this.syncRunning) return;
    if (Date.now() - this.lastAutoSyncAt < intervalMinutes * 60_000) return;
    this.lastAutoSyncAt = Date.now();
    this.syncRunning = true;
    try {
      const systemAdmin = {
        id: 'system', username: 'system', email: null, role_code: 'system',
        status: 'active', must_change_password: false, last_login_at: null, created_at: null,
      } as AdminInfo;
      await this.syncGatewayAssets(systemAdmin);
    } finally {
      this.syncRunning = false;
    }
  }

  /** 网关连接配置（动态配置中心，密钥只用于请求头、永不回参） */
  private gatewayConfig() {
    let baseUrl = '';
    let apiKey = '';
    try {
      baseUrl = (this.config?.getString('gateway.base_url') ?? '').trim().replace(/\/+$/, '');
      apiKey = (this.config?.getString('gateway.api_key') ?? '').trim();
    } catch { /* 配置中心未就绪按未配置处理 */ }
    return { baseUrl, apiKey, configured: !!baseUrl && !!apiKey };
  }

  private audit(admin: AdminInfo, action: string, target: string, detail: unknown = '') {
    this.adminService.audit(admin.id, action, target, detail);
  }

  evaluateBenefits(userId: string) {
    return evaluateBenefits(this.db, userId);
  }

  /* ------------------------------ 概览 ------------------------------ */

  /**
   * 概览看板。query.range = today | 7d | 30d（默认 7d），UTC 日期口径
   * （与订单 paid_at / 各表 created_at 的 ISO 日期一致）。
   * - period：本期 [from,to] 与上一等长周期 [prev_from,prev_to]，供环比；
   * - metrics：本期值 + 上期值 + 差值 + 环比（上期为 0 时 delta_ratio=null，
   *   前端显示「上期为 0」而不是无穷大）；金额整数分、积分/计数整数；
   * - trend：本期按日序列（缺日补零），各列求和与 metrics 本期值对账一致；
   * - order_status：本期创建订单按状态分布（已知状态补零，未知状态原样
   *   附在后面不吞），count 求和 = 本期创建订单数；
   * - commission_states：佣金三态为当前存量快照（非本期流量），与
   *   metrics.commission（本期新增佣金）口径不同，前端须分别标注；
   * - todos：待办真实计数（待审核资产/待结算佣金/支付未配置/退款中/
   *   7 天内到期会员），带下钻 href 与 severity，前端置顶展示；
   * - recent_orders / recent_audit：最近动态（邮箱打码、审计不回 detail）。
   * 兼容字段 today/total/members/commissions/channels/trend_14d 保留，
   * channels 改为本期口径（ratio 分母为本期净收入）。
   * 成本 vs 收入复用 GET /admin/cost-comparison?from&to（网关 internal
   * 成本），前端以 period.from/to 调用，两边收入口径一致可对账。
   */
  dashboard(query: any = {}) {
    this.referral?.unfreezeDue();
    const range = String(query.range ?? '7d').trim() || '7d';
    const period = dashboardPeriod(range, todayUtc());
    const { from, to, prev_from: prevFrom, prev_to: prevTo } = period;
    const paidStatuses = "status IN ('paid','partial_refunded','refunded')";
    const int = (v: unknown) => Math.round(Number(v ?? 0)) || 0;

    const revenue = (where: string, ...params: any[]) => {
      const r = this.db.get(
        `SELECT COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS net_fen,
                COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)),0) AS gross_fen,
                COALESCE(SUM(COALESCE(refund_fen,0)),0) AS refund_fen,
                COUNT(*) AS orders
         FROM orders WHERE ${paidStatuses} ${where}`,
        ...params,
      ) ?? {};
      return {
        net_fen: int(r.net_fen), gross_fen: int(r.gross_fen),
        refund_fen: int(r.refund_fen), orders: int(r.orders),
      };
    };
    const paidBetween = (a: string, b: string) =>
      revenue('AND substr(paid_at,1,10) BETWEEN ? AND ?', a, b);
    const countBetween = (sql: string, a: string, b: string) =>
      int(this.db.get(sql, a, b)?.n);
    const creditsBetween = (a: string, b: string) => {
      const r = this.db.get(
        `SELECT COALESCE(SUM(CASE WHEN delta>0 THEN delta ELSE 0 END),0) AS issued,
                COALESCE(SUM(CASE WHEN delta<0 THEN -delta ELSE 0 END),0) AS consumed
         FROM ledger WHERE substr(created_at,1,10) BETWEEN ? AND ?`,
        a, b,
      ) ?? {};
      return { issued: int(r.issued), consumed: int(r.consumed) };
    };
    const commissionBetween = (a: string, b: string) => {
      const r = this.db.get(
        `SELECT COALESCE(SUM(amount_fen),0) AS fen, COUNT(*) AS n FROM commissions
         WHERE substr(created_at,1,10) BETWEEN ? AND ?`,
        a, b,
      ) ?? {};
      return { fen: int(r.fen), n: int(r.n) };
    };

    const cur = paidBetween(from, to);
    const prev = paidBetween(prevFrom, prevTo);
    const curCredits = creditsBetween(from, to);
    const prevCredits = creditsBetween(prevFrom, prevTo);
    const curCommission = commissionBetween(from, to);
    const prevCommission = commissionBetween(prevFrom, prevTo);
    const newUsersSql =
      'SELECT COUNT(*) AS n FROM users WHERE substr(created_at,1,10) BETWEEN ? AND ?';
    const createdOrdersSql =
      'SELECT COUNT(*) AS n FROM orders WHERE substr(created_at,1,10) BETWEEN ? AND ?';
    // 期内开通/续费会员人次（membership_history 有 started_at 才能环比；
    // 当前有效会员是存量快照，单独放在 members.active 不做环比）
    const memberStartsSql =
      'SELECT COUNT(*) AS n FROM membership_history WHERE substr(started_at,1,10) BETWEEN ? AND ?';

    const metrics = {
      revenue: metricDelta(cur.net_fen, prev.net_fen),
      gross_revenue: metricDelta(cur.gross_fen, prev.gross_fen),
      refund: metricDelta(cur.refund_fen, prev.refund_fen),
      paid_orders: metricDelta(cur.orders, prev.orders),
      created_orders: metricDelta(
        countBetween(createdOrdersSql, from, to),
        countBetween(createdOrdersSql, prevFrom, prevTo),
      ),
      new_users: metricDelta(
        countBetween(newUsersSql, from, to),
        countBetween(newUsersSql, prevFrom, prevTo),
      ),
      member_starts: metricDelta(
        countBetween(memberStartsSql, from, to),
        countBetween(memberStartsSql, prevFrom, prevTo),
      ),
      credits_issued: metricDelta(curCredits.issued, prevCredits.issued),
      credits_consumed: metricDelta(curCredits.consumed, prevCredits.consumed),
      commission: metricDelta(curCommission.fen, prevCommission.fen),
    };

    // 按日趋势（本期，缺日补零）；每列求和须与 metrics 本期值一致
    const days = eachDay(from, to);
    const byDay = (rows: any[]) => new Map(rows.map((r) => [r.day, r]));
    const revByDay = byDay(this.db.all(
      `SELECT substr(paid_at,1,10) AS day, COUNT(*) AS orders,
              COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS net_fen,
              COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)),0) AS gross_fen,
              COALESCE(SUM(COALESCE(refund_fen,0)),0) AS refund_fen
       FROM orders WHERE ${paidStatuses}
         AND substr(paid_at,1,10) BETWEEN ? AND ? GROUP BY day`,
      from, to,
    ));
    const createdByDay = byDay(this.db.all(
      `SELECT substr(created_at,1,10) AS day, COUNT(*) AS n FROM orders
       WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day`,
      from, to,
    ));
    const usersByDay = byDay(this.db.all(
      `SELECT substr(created_at,1,10) AS day, COUNT(*) AS n FROM users
       WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day`,
      from, to,
    ));
    const ledgerByDay = byDay(this.db.all(
      `SELECT substr(created_at,1,10) AS day,
              COALESCE(SUM(CASE WHEN delta>0 THEN delta ELSE 0 END),0) AS issued,
              COALESCE(SUM(CASE WHEN delta<0 THEN -delta ELSE 0 END),0) AS consumed
       FROM ledger WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day`,
      from, to,
    ));
    const commissionByDay = byDay(this.db.all(
      `SELECT substr(created_at,1,10) AS day,
              COALESCE(SUM(amount_fen),0) AS fen, COUNT(*) AS n FROM commissions
       WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day`,
      from, to,
    ));
    const trend = days.map((day) => ({
      date: day,
      revenue_fen: int(revByDay.get(day)?.net_fen),
      gross_fen: int(revByDay.get(day)?.gross_fen),
      refund_fen: int(revByDay.get(day)?.refund_fen),
      paid_orders: int(revByDay.get(day)?.orders),
      created_orders: int(createdByDay.get(day)?.n),
      new_users: int(usersByDay.get(day)?.n),
      credits_issued: int(ledgerByDay.get(day)?.issued),
      credits_consumed: int(ledgerByDay.get(day)?.consumed),
      commission_fen: int(commissionByDay.get(day)?.fen),
    }));

    // 订单状态分布（本期创建）：已知状态补零保持顺序，未知状态附后不吞
    const statusRows = this.db.all(
      `SELECT COALESCE(status,'unknown') AS status, COUNT(*) AS n,
              COALESCE(SUM(COALESCE(payable_fen,amount_fen,0)),0) AS amount_fen
       FROM orders WHERE substr(created_at,1,10) BETWEEN ? AND ?
       GROUP BY COALESCE(status,'unknown')`,
      from, to,
    );
    const statusTotal = statusRows.reduce((sum, r) => sum + int(r.n), 0);
    const knownStatuses = [
      'pending', 'paid', 'refunding', 'partial_refunded', 'refunded', 'closed', 'failed',
    ];
    const statusMap = new Map(statusRows.map((r) => [String(r.status), r]));
    const orderStatus = [
      ...knownStatuses,
      ...statusRows.map((r) => String(r.status)).filter((s) => !knownStatuses.includes(s)),
    ].map((status) => {
      const row = statusMap.get(status);
      const count = int(row?.n);
      return {
        status,
        count,
        amount_fen: int(row?.amount_fen),
        ratio: statusTotal > 0 ? Number((count / statusTotal).toFixed(4)) : 0,
      };
    });

    // 佣金三态存量快照（+ reversed 单列，前端三态条外注明）
    const commissionState = (status: string) => {
      const r = this.db.get(
        'SELECT COALESCE(SUM(amount_fen),0) AS fen, COUNT(*) AS n FROM commissions WHERE status=?',
        status,
      ) ?? {};
      return { status, fen: int(r.fen), count: int(r.n) };
    };
    const commissionStatesRaw = ['frozen', 'available', 'settled', 'reversed']
      .map(commissionState);
    const commissionStateTotalFen = commissionStatesRaw
      .filter((s) => s.status !== 'reversed')
      .reduce((sum, s) => sum + Math.max(0, s.fen), 0);
    const commissionStates = commissionStatesRaw.map((s) => ({
      ...s,
      ratio: commissionStateTotalFen > 0 && s.status !== 'reversed'
        ? Number((Math.max(0, s.fen) / commissionStateTotalFen).toFixed(4))
        : 0,
    }));

    const members = this.db.get(
      `SELECT
         SUM(CASE WHEN member_sku IS NOT NULL AND (member_expires_at IS NULL OR member_expires_at > ?) THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN member_sku IS NOT NULL AND member_expires_at > ? AND member_expires_at <= ? THEN 1 ELSE 0 END) AS expiring_7d
       FROM balances`,
      now(), now(), new Date(Date.now() + 7 * 864e5).toISOString(),
    );

    /* ------------------------------ 待办 ------------------------------ */
    const pendingAssets = int(this.db.get(
      "SELECT COUNT(*) AS n FROM user_assets WHERE status='pending'",
    )?.n);
    const unsettled = this.db.get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS fen FROM commissions
       WHERE status='available' AND settlement_batch_id IS NULL`,
    ) ?? {};
    const pendingSettlements = this.db.get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_fen),0) AS fen FROM settlement_batches
       WHERE status IN ('pending_approval','approved')`,
    ) ?? {};
    // 退款待处理：待审退款申请（payment_refund_requests pending）为准，
    // 表未建/无申请时回落 status='refunding' 订单信号；终态不计入待办
    let refunding: any = null;
    try {
      refunding = this.db.get(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS fen
         FROM payment_refund_requests WHERE status='pending'`,
      );
      if (!refunding || int(refunding.n) === 0) refunding = null;
    } catch { refunding = null; }
    if (!refunding) {
      refunding = this.db.get(
        `SELECT COUNT(*) AS n,
                COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS fen
         FROM orders WHERE status='refunding'`,
      ) ?? {};
    }
    const payment = this.paymentReadiness();
    const expiring7d = int(members?.expiring_7d);
    // 风控未处理告警（risk_alerts 由风控模块建表，未就绪时按 0 不拖垮看板）
    let riskPending = 0;
    let riskBanSuggest = 0;
    try {
      riskPending = int(this.db.get(
        "SELECT COUNT(*) AS n FROM risk_alerts WHERE status='pending'",
      )?.n);
      riskBanSuggest = int(this.db.get(
        "SELECT COUNT(*) AS n FROM risk_alerts WHERE status='pending' AND level='ban_suggest'",
      )?.n);
    } catch { /* 风控表未建：待办不显示假数 */ }
    const todos = [
      {
        key: 'risk_alerts', label: '风控告警待处理', count: riskPending,
        amount_fen: null as number | null,
        severity: riskBanSuggest > 0 ? 'action' : riskPending > 0 ? 'warn' : 'ok',
        href: '/risk-alerts?status=pending',
        detail: riskPending > 0
          ? `网关风控信号未处理 ${riskPending} 条，其中建议封禁 ${riskBanSuggest} 条（封禁需管理员确认，自动处罚仅限流）`
          : '无未处理风控告警',
      },
      {
        key: 'pending_assets', label: '待审核资产', count: pendingAssets,
        amount_fen: null as number | null,
        severity: pendingAssets > 0 ? 'action' : 'ok',
        href: '/user-assets?status=pending',
        detail: pendingAssets > 0 ? '用户上传形象/音色等待审核，通过后才可使用' : '审核队列已清空',
      },
      {
        key: 'pending_settlement',
        label: '待结算佣金',
        count: int(unsettled.n) + int(pendingSettlements.n),
        amount_fen: int(unsettled.fen) + int(pendingSettlements.fen),
        severity: int(unsettled.n) + int(pendingSettlements.n) > 0 ? 'action' : 'ok',
        href: '/referral?tab=settlements',
        detail: `可结算未建批 ${int(unsettled.n)} 笔（${int(unsettled.fen)} 分）`
          + ` · 待审批/待打款批次 ${int(pendingSettlements.n)} 个（${int(pendingSettlements.fen)} 分）`,
      },
      {
        key: 'payment_unconfigured', label: '支付未配置',
        count: payment.channels.filter((c) => !c.ready).length,
        amount_fen: null as number | null,
        severity: payment.ready_count === 0 ? 'action'
          : payment.ready_count < payment.channels.length ? 'warn' : 'ok',
        href: '/payment',
        detail: payment.channels
          .map((c) => `${c.channel === 'wechat' ? '微信' : '支付宝'}${c.ready ? '已就绪'
            : !c.enabled ? '未启用' : `缺 ${c.missing.length} 项必填`}`)
          .join(' · ')
          + (payment.payment_enabled ? ' · 真实支付已开启' : ' · 真实支付已关闭（不可新下单）')
          + (payment.mock_enabled ? ' · 模拟支付已开启（仅开发联调）' : '')
          + (payment.mock_warning ? ' · 警告：生产模拟支付配置已被强制关闭' : ''),
      },
      {
        key: 'pending_refunds', label: '退款待处理', count: int(refunding.n),
        amount_fen: int(refunding.fen),
        severity: int(refunding.n) > 0 ? 'action' : 'ok',
        href: '/orders?status=refunding',
        detail: int(refunding.n) > 0
          ? '有用户退款申请待审核，在订单页审核执行或驳回'
          : '无待审退款申请',
      },
      {
        key: 'expiring_members', label: '7 天内到期会员', count: expiring7d,
        amount_fen: null as number | null,
        severity: expiring7d > 0 ? 'warn' : 'ok',
        href: '/users',
        detail: expiring7d > 0 ? '会员即将到期，可考虑续费触达' : '近期无会员到期',
      },
    ];

    const recentOrders = this.db.all(
      `SELECT o.*, u.email AS user_email, p.label AS product_label
       FROM orders o
       LEFT JOIN users u ON u.id = o.user_id
       LEFT JOIN products p ON p.sku = o.sku
       ORDER BY o.created_at DESC LIMIT 8`,
    ).map((o) => ({ ...this.presentOrder(o), product_label: o.product_label ?? null }));
    const recentAudit = this.db.all(
      `SELECT a.id, a.action, a.target, a.created_at, u.username AS admin_username
       FROM admin_audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id
       ORDER BY a.created_at DESC LIMIT 8`,
    ).map((r) => ({
      id: r.id, action: r.action, target: r.target,
      admin_username: r.admin_username ?? null, created_at: r.created_at,
    }));

    /* --------------------------- 兼容字段 --------------------------- */
    const today = todayUtc();
    const todayRev = revenue('AND substr(paid_at,1,10)=?', today);
    const totalRev = revenue('');
    const creditsAll = (where: string, ...params: any[]) => {
      const r = this.db.get(
        `SELECT COALESCE(SUM(CASE WHEN delta>0 THEN delta ELSE 0 END),0) AS issued,
                COALESCE(SUM(CASE WHEN delta<0 THEN -delta ELSE 0 END),0) AS consumed
         FROM ledger ${where}`,
        ...params,
      ) ?? {};
      return { issued: int(r.issued), consumed: int(r.consumed) };
    };
    const channels = this.db.all(
      `SELECT COALESCE(channel,'unknown') AS channel, COUNT(*) AS orders,
              COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS net_fen
       FROM orders WHERE ${paidStatuses}
         AND substr(paid_at,1,10) BETWEEN ? AND ?
       GROUP BY COALESCE(channel,'unknown') ORDER BY net_fen DESC`,
      from, to,
    ).map((c) => ({
      channel: c.channel, orders: int(c.orders), net_fen: int(c.net_fen),
      ratio: cur.net_fen > 0 ? Number((int(c.net_fen) / cur.net_fen).toFixed(4)) : 0,
    }));
    // trend_14d 兼容旧前端：固定近 14 天，不随 range 变
    const trend14From = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
    const rev14 = byDay(this.db.all(
      `SELECT substr(paid_at,1,10) AS day, COUNT(*) AS orders,
              COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS net_fen
       FROM orders WHERE ${paidStatuses} AND substr(paid_at,1,10) >= ? GROUP BY day`,
      trend14From,
    ));
    const ledger14 = byDay(this.db.all(
      `SELECT substr(created_at,1,10) AS day,
              COALESCE(SUM(CASE WHEN delta>0 THEN delta ELSE 0 END),0) AS issued,
              COALESCE(SUM(CASE WHEN delta<0 THEN -delta ELSE 0 END),0) AS consumed
       FROM ledger WHERE substr(created_at,1,10) >= ? GROUP BY day`,
      trend14From,
    ));

    return {
      period: { ...period, timezone: 'UTC', generated_at: now() },
      metrics,
      trend,
      order_status: orderStatus,
      order_status_total: statusTotal,
      commission_states: commissionStates,
      todos,
      payment,
      recent_orders: recentOrders,
      recent_audit: recentAudit,
      today: {
        date: today,
        revenue_fen: todayRev.net_fen,
        gross_fen: todayRev.gross_fen,
        refund_fen: todayRev.refund_fen,
        orders: todayRev.orders,
        credits: creditsAll('WHERE substr(created_at,1,10)=?', today),
        new_users: int(this.db.get(
          'SELECT COUNT(*) AS n FROM users WHERE substr(created_at,1,10)=?', today,
        )?.n),
      },
      total: {
        revenue_fen: totalRev.net_fen,
        gross_fen: totalRev.gross_fen,
        refund_fen: totalRev.refund_fen,
        orders: totalRev.orders,
        users: int(this.db.get('SELECT COUNT(*) AS n FROM users')?.n),
        credits: creditsAll(''),
      },
      members: { active: int(members?.active), expiring_7d: expiring7d },
      commissions: {
        frozen: commissionStates[0],
        available: commissionStates[1],
        settled: commissionStates[2],
      },
      channels,
      trend_14d: eachDay(trend14From, today).map((day) => ({
        date: day,
        revenue_fen: int(rev14.get(day)?.net_fen),
        orders: int(rev14.get(day)?.orders),
        credits_issued: int(ledger14.get(day)?.issued),
        credits_consumed: int(ledger14.get(day)?.consumed),
      })),
    };
  }

  /**
   * 支付渠道就绪度（只读，不回任何敏感值）：渠道启用且必填配置齐全才算
   * ready；missing 只回配置键名。配置中心未就绪时按未配置处理不抛错。
   */
  private paymentReadiness() {
    const getString = (key: string) => {
      try {
        return (this.paymentChannels?.getString(key) ?? this.config?.getString(key) ?? '').trim();
      } catch {
        return '';
      }
    };
    const getBool = (key: string) => {
      try {
        return this.paymentChannels?.getBool(key) ?? this.config?.getBool(key) ?? false;
      } catch {
        return false;
      }
    };
    const general = (() => {
      try { return this.paymentChannels?.generalSettings(); } catch { return undefined; }
    })();
    const paymentEnabled = general?.payment_enabled ?? getBool('payment_enabled');
    const channels = (['wechat', 'alipay'] as const).map((channel) => {
      const state = this.paymentChannels?.getChannel(channel) ?? null;
      const def = checkoutKindDef(channel, state?.row.checkout_kind);
      const requiredFields = def?.required_fields
        ?? CONFIG_SCHEMAS.filter((x) => x.component === `payment.${channel}` && x.required)
          .map((x) => x.key.split('.').slice(2).join('.'));
      const missing = requiredFields
        .filter((field) => !getString(`payment.${channel}.${field}`))
        .map((field) => `payment.${channel}.${field}`);
      const enabled = getBool(`payment.${channel}.enabled`);
      const checkoutSupported = !!def?.supported;
      return {
        channel, enabled, configured: missing.length === 0, missing,
        checkout_supported: checkoutSupported,
        // ready = 总开关 + 渠道启用 + 必填齐全 + 结算接通（与收银台 gate 同口径）
        ready: paymentEnabled && enabled && missing.length === 0 && checkoutSupported,
      };
    });
    return {
      channels,
      ready_count: channels.filter((c) => c.ready).length,
      payment_enabled: paymentEnabled,
      mock_enabled: general?.payment_mock_enabled
        ?? (process.env.NODE_ENV !== 'production' && getBool('payment_mock_enabled')),
      mock_warning: general?.payment_mock_warning ?? null,
      summary: general?.summary
        ?? `真实：${paymentEnabled ? '开' : '关'} · 模拟：${process.env.NODE_ENV !== 'production' && getBool('payment_mock_enabled') ? '开' : '关'}`,
    };
  }

  /* ------------------------------ 用户 ------------------------------ */

  private presentUser(row: any) {
    return {
      id: row.id,
      email: maskEmail(row.email),
      name: row.name ?? null,
      status: row.status ?? 'active',
      created_at: row.created_at,
      credits: row.credits ?? 0,
      member_sku: row.member_sku ?? null,
      member_expires_at: row.member_expires_at ?? null,
      is_member: isMember({ sku: row.member_sku, expires_at: row.member_expires_at }),
    };
  }

  listUsers(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push("(u.id LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')");
      params.push(likeParam(q), likeParam(q), likeParam(q));
    }
    const status = String(query.status ?? '').trim();
    if (status === 'all') {
      // 含已删除，不加状态过滤
    } else if (status) {
      clauses.push("COALESCE(u.status,'active') = ?");
      params.push(status);
    } else {
      clauses.push("COALESCE(u.status,'active') != 'deleted'");
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = this.db.get(`SELECT COUNT(*) AS n FROM users u ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT u.*, b.credits, b.member_sku, b.member_expires_at
       FROM users u LEFT JOIN balances b ON b.user_id = u.id
       ${where} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    );
    return paged(rows.map((r) => this.presentUser(r)), total, p);
  }

  private requireUser(userId: string) {
    const row = this.db.get(
      `SELECT u.*, b.credits, b.member_sku, b.member_expires_at, b.member_started_at,
              b.frozen_credits, b.total_topup, b.total_spent
       FROM users u LEFT JOIN balances b ON b.user_id = u.id WHERE u.id = ?`,
      userId,
    );
    if (!row) throw new NotFoundException('用户不存在');
    return row;
  }

  userDetail(userId: string) {
    const row = this.requireUser(userId);
    const inviter = this.db.get(
      `SELECT r.inviter_id, r.bound_at, u.email AS inviter_email
       FROM referrals r LEFT JOIN users u ON u.id = r.inviter_id
       WHERE r.invitee_id = ?`,
      userId,
    );
    return {
      // 详情给管理员完整邮箱供编辑；列表仍打码
      user: { ...this.presentUser(row), email_full: row.email ?? null },
      balance: {
        credits: row.credits ?? 0,
        frozen_credits: row.frozen_credits ?? 0,
        total_topup: row.total_topup ?? 0,
        total_spent: row.total_spent ?? 0,
        member_sku: row.member_sku ?? null,
        member_started_at: row.member_started_at ?? null,
        member_expires_at: row.member_expires_at ?? null,
      },
      membership_history: this.db.all(
        'SELECT * FROM membership_history WHERE user_id=? ORDER BY created_at DESC LIMIT 20',
        userId,
      ),
      orders: this.db.all(
        'SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 20',
        userId,
      ).map((o) => this.presentOrder(o)),
      ledger: this.db.all(
        'SELECT * FROM ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 50',
        userId,
      ),
      referral: {
        inviter: inviter
          ? { id: inviter.inviter_id, email: maskEmail(inviter.inviter_email), bound_at: inviter.bound_at }
          : null,
        invited_count: this.db.get(
          'SELECT COUNT(*) AS n FROM referrals WHERE inviter_id=?', userId,
        )?.n ?? 0,
        code: this.db.get('SELECT code FROM referral_codes WHERE user_id=?', userId)?.code ?? null,
      },
      benefits: evaluateBenefits(this.db, userId),
    };
  }

  setUserStatus(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireUser(userId);
    const status = String(body.status ?? '').trim();
    if (!['active', 'disabled'].includes(status)) {
      throw new BadRequestException('status 只能是 active / disabled');
    }
    this.db.run('UPDATE users SET status=? WHERE id=?', status, userId);
    if (status === 'disabled') {
      this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
      this.events?.emit('auth.session.revoked', { kind: 'user', principalId: userId, reason: 'disabled' });
    }
    this.audit(admin, 'users:status', userId, {
      from: row.status ?? 'active', to: status, reason: body.reason ?? '',
    });
    return { ok: true, id: userId, status };
  }

  adjustUserCredits(admin: AdminInfo, userId: string, body: any = {}) {
    this.requireUser(userId);
    const delta = requireInt(body.delta, 'delta', Number.MIN_SAFE_INTEGER);
    if (delta === 0) throw new BadRequestException('delta 不能为 0');
    if (!this.billing) throw new BadRequestException('积分组件未就绪');
    const before = this.billing.balance(userId).credits ?? 0;
    // 走 BillingService.grant 记账本 kind=admin_adjust；余额不扣成负数，
    // 实际到账以 applied_delta 为准（负数超额时小于请求值）
    const balance = this.billing.grant(
      userId, delta, 'admin_adjust',
      `后台调账 ${delta > 0 ? '+' : ''}${delta} 积分${body.reason ? `：${body.reason}` : ''}`,
      `admin_adjust:${uid()}`,
    );
    const applied = balance - before;
    this.events?.emit('account.updated', { userId, reason: 'credits_adjust' });
    this.audit(admin, 'users:credits_adjust', userId, {
      delta, applied_delta: applied, balance_after: balance, reason: body.reason ?? '',
    });
    return { ok: true, id: userId, delta, applied_delta: applied, balance };
  }

  grantMembership(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireUser(userId);
    const sku = String(body.sku ?? '').trim();
    const days = requireInt(body.days, 'days', 1);
    const product = this.db.get('SELECT * FROM products WHERE sku=?', sku);
    if (!product) throw new NotFoundException('商品不存在');
    if (product.kind !== 'membership') {
      throw new BadRequestException('该商品不是会员套餐，不能开通会员');
    }
    const ts = now();
    const currentExp = row.member_expires_at ? new Date(row.member_expires_at).getTime() : 0;
    const active = currentExp > Date.now();
    const base = active ? new Date(currentExp) : new Date();
    base.setDate(base.getDate() + days);
    const expiresAt = base.toISOString();
    this.db.tx(() => {
      if (!this.db.get('SELECT user_id FROM balances WHERE user_id=?', userId)) {
        this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,0)', userId);
      }
      this.db.run(
        'UPDATE balances SET member_sku=?, member_expires_at=?, member_started_at=? WHERE user_id=?',
        sku, expiresAt, active ? (row.member_started_at ?? ts) : ts, userId,
      );
      this.db.run(
        `INSERT INTO membership_history (id,user_id,sku,order_id,started_at,expires_at,source,created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        uid(), userId, sku, null, ts, expiresAt, 'admin_grant', ts,
      );
    });
    this.events?.emit('account.updated', { userId, reason: 'membership_grant' });
    this.audit(admin, 'users:membership_grant', userId, {
      sku, days, expires_at: expiresAt, reason: body.reason ?? '',
    });
    // 手动开通只给会员时长，不自动发商品积分（发分走 credits 调账接口）
    return { ok: true, id: userId, sku, days, member_expires_at: expiresAt, credits_granted: 0 };
  }

  /* ------------------------- 前台用户 CRUD ------------------------- */

  private presentUserFull(userId: string) {
    const row = this.requireUser(userId);
    return { ...this.presentUser(row), email_full: row.email ?? null };
  }

  private parseUserStatus(value: unknown, fallback: string): string {
    if (value === undefined || value === null || value === '') return fallback;
    const status = String(value).trim();
    if (!['active', 'disabled'].includes(status)) {
      throw new BadRequestException('status 只能是 active / disabled（删除走删除接口）');
    }
    return status;
  }

  /**
   * 新建前台用户。users.email 无唯一约束，此处防重复：同邮箱存在未删除
   * 用户直接拒绝；同邮箱是已删除用户则恢复该行（更新密码/姓名/状态，
   * 保留原 id 与资产），避免同一邮箱多行。建 balances 行（0 积分）。
   */
  createUser(admin: AdminInfo, body: any = {}) {
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new BadRequestException('请输入有效的邮箱地址');
    const password = requirePassword(body.password);
    const name = String(body.name ?? '').trim() || email.split('@')[0];
    const status = this.parseUserStatus(body.status, 'active');
    const existing = this.db.get(
      'SELECT * FROM users WHERE email = ? COLLATE NOCASE ORDER BY created_at DESC LIMIT 1',
      email,
    );
    if (existing && (existing.status ?? 'active') !== 'deleted') {
      throw new BadRequestException('该邮箱已被使用');
    }
    let userId: string;
    let restored = false;
    this.db.tx(() => {
      if (existing) {
        userId = existing.id;
        restored = true;
        this.db.run(
          'UPDATE users SET email=?, password_hash=?, name=?, status=? WHERE id=?',
          email, hashPassword(password), name, status, userId,
        );
      } else {
        userId = `u_${randomBytes(10).toString('hex')}`;
        this.db.run(
          'INSERT INTO users (id,email,password_hash,name,wechat_openid,status,created_at) VALUES (?,?,?,?,?,?,?)',
          userId, email, hashPassword(password), name, null, status, now(),
        );
      }
      if (!this.db.get('SELECT user_id FROM balances WHERE user_id=?', userId)) {
        this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,0)', userId);
      }
      // 后台建号同步建个人工作台，与前台邮箱注册一致，否则新用户登录无工作台
      if (!this.db.get('SELECT id FROM workspaces WHERE owner_id=? LIMIT 1', userId)) {
        const wid = `w_${randomBytes(12).toString('hex')}`;
        const ts = now();
        this.db.run(
          'INSERT INTO workspaces (id,name,track,theme,owner_id,created_at) VALUES (?,?,?,?,?,?)',
          wid, `${name} 的工作台`, 'AI自媒体', 'plum', userId, ts,
        );
        this.db.run(
          'INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)',
          `m_${randomBytes(10).toString('hex')}`, wid, userId, 'owner',
        );
        this.db.run('INSERT INTO profiles (workspace_id) VALUES (?)', wid);
        this.db.run('INSERT INTO editorial_profiles (workspace_id) VALUES (?)', wid);
        this.db.run(
          'INSERT INTO workspace_settings (workspace_id,template,updated_at) VALUES (?,?,?)',
          wid, 'ai_media', ts,
        );
      }
    });
    this.audit(admin, 'users:create', userId!, {
      email: maskEmail(email), name, status, restored,
    });
    return { ok: true, id: userId!, restored, user: this.presentUserFull(userId!) };
  }

  updateUser(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireUser(userId);
    const fields: Record<string, unknown> = {};
    const changes: Record<string, unknown> = {};
    if (body.email !== undefined) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) throw new BadRequestException('请输入有效的邮箱地址');
      const clash = this.db.get(
        'SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ? LIMIT 1',
        email, userId,
      );
      if (clash) throw new BadRequestException('该邮箱已被使用');
      fields.email = email;
      changes.email = { from: maskEmail(row.email), to: maskEmail(email) };
    }
    if (body.name !== undefined) {
      const name = String(body.name ?? '').trim() || null;
      fields.name = name;
      changes.name = { from: row.name ?? null, to: name };
    }
    if (body.status !== undefined) {
      const status = this.parseUserStatus(body.status, row.status ?? 'active');
      fields.status = status;
      changes.status = { from: row.status ?? 'active', to: status };
    }
    const keys = Object.keys(fields);
    if (keys.length) {
      this.db.run(
        `UPDATE users SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`,
        ...keys.map((k) => fields[k]), userId,
      );
    }
    if (fields.status === 'disabled') {
      this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
      this.events?.emit('auth.session.revoked', { kind: 'user', principalId: userId, reason: 'disabled' });
    }
    this.audit(admin, 'users:update', userId, changes);
    return { ok: true, id: userId, user: this.presentUserFull(userId) };
  }

  resetUserPassword(admin: AdminInfo, userId: string, body: any = {}) {
    this.requireUser(userId);
    const password = requirePassword(body.password);
    this.db.run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(password), userId);
    this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
    this.events?.emit('auth.session.revoked', { kind: 'user', principalId: userId, reason: 'password_reset' });
    // 审计只记动作与原因，永不记密码
    this.audit(admin, 'users:reset_password', userId, { reason: body.reason ?? '' });
    return { ok: true, id: userId };
  }

  /** 软删前台用户：status='deleted'，数据保留；恢复走 status/update 改回 active */
  deleteUser(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireUser(userId);
    const from = row.status ?? 'active';
    if (from !== 'deleted') {
      this.db.run("UPDATE users SET status='deleted' WHERE id=?", userId);
      this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
      this.events?.emit('auth.session.revoked', { kind: 'user', principalId: userId, reason: 'deleted' });
    }
    this.audit(admin, 'users:delete', userId, { from, reason: body.reason ?? '' });
    return { ok: true, id: userId, status: 'deleted' };
  }

  /* ------------------------------ 系统用户 ------------------------------ */

  private presentSystemUser(row: any) {
    return {
      id: row.id,
      username: row.username,
      email: row.email ?? null,
      role_code: row.role_code,
      role_name: row.role_name ?? null,
      status: row.status ?? 'active',
      must_change_password: row.must_change_password === 1 || row.must_change_password === true,
      last_login_at: row.last_login_at ?? null,
      created_at: row.created_at ?? null,
    };
  }

  private systemUserRow(userId: string) {
    return this.db.get(
      `SELECT au.*, r.name AS role_name
       FROM admin_users au LEFT JOIN admin_roles r ON r.code = au.role_code
       WHERE au.id = ?`,
      userId,
    );
  }

  private requireSystemUser(userId: string) {
    const row = this.systemUserRow(userId);
    if (!row) throw new NotFoundException('系统用户不存在');
    return row;
  }

  private requireRole(roleCode: unknown): string {
    const code = String(roleCode ?? '').trim();
    if (!code) throw new BadRequestException('role_code 必填');
    if (!this.db.get('SELECT code FROM admin_roles WHERE code=?', code)) {
      throw new BadRequestException(`角色不存在：${code}`);
    }
    return code;
  }

  private parseSystemUsername(value: unknown): string {
    const username = String(value ?? '').trim();
    if (!username || username.length > 64 || /\s/.test(username)) {
      throw new BadRequestException('用户名不能为空、不能含空格、最多 64 位');
    }
    return username;
  }

  /**
   * 系统用户安全护栏：不能禁用/删除/降级自己；不能禁用/删除/降级
   * 最后一个 active super_admin（避免后台无人能进）。
   * action: disable | delete | downgrade
   */
  private guardSystemUser(admin: AdminInfo, row: any, action: 'disable' | 'delete' | 'downgrade') {
    const label = action === 'disable' ? '禁用' : action === 'delete' ? '删除' : '降级';
    if (row.id === admin.id) {
      throw new BadRequestException(`不能${label}自己的账号`);
    }
    if (row.role_code === 'super_admin' && (row.status ?? 'active') === 'active') {
      const n = this.db.get(
        "SELECT COUNT(*) AS n FROM admin_users WHERE role_code='super_admin' AND COALESCE(status,'active')='active'",
      )?.n ?? 0;
      if (n <= 1) {
        throw new BadRequestException(`不能${label}最后一个超级管理员`);
      }
    }
  }

  listSystemUsers(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push("(au.id LIKE ? ESCAPE '\\' OR au.username LIKE ? ESCAPE '\\' OR COALESCE(au.email,'') LIKE ? ESCAPE '\\')");
      params.push(likeParam(q), likeParam(q), likeParam(q));
    }
    const status = String(query.status ?? '').trim();
    if (status === 'all') {
      // 含已删除
    } else if (status) {
      clauses.push("COALESCE(au.status,'active') = ?");
      params.push(status);
    } else {
      clauses.push("COALESCE(au.status,'active') != 'deleted'");
    }
    const roleCode = String(query.role_code ?? '').trim();
    if (roleCode) {
      clauses.push('au.role_code = ?');
      params.push(roleCode);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = this.db.get(`SELECT COUNT(*) AS n FROM admin_users au ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT au.*, r.name AS role_name
       FROM admin_users au LEFT JOIN admin_roles r ON r.code = au.role_code
       ${where} ORDER BY au.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    );
    const roles = this.db.all(
      `SELECT code, name, description FROM admin_roles
       ORDER BY CASE code WHEN 'super_admin' THEN 0 WHEN 'operator' THEN 1 WHEN 'finance' THEN 2 ELSE 3 END, code`,
    ).map((r) => ({ code: r.code, name: r.name, description: r.description ?? '' }));
    return { ...paged(rows.map((r) => this.presentSystemUser(r)), total, p), roles };
  }

  /**
   * 新建系统用户。admin_users.username 有唯一约束：同名未删除拒绝；
   * 同名已删除则恢复该行（更新密码/角色/状态，清旧会话）。
   * must_change_password 未传默认 1（管理员代建，首次登录改密）。
   */
  createSystemUser(admin: AdminInfo, body: any = {}) {
    const username = this.parseSystemUsername(body.username);
    const email = normalizeAdminEmail(body.email);
    const password = requirePassword(body.password);
    const roleCode = this.requireRole(body.role_code);
    const status = this.parseUserStatus(body.status, 'active');
    const mustChange = parseBoolFlag(body.must_change_password, true) ? 1 : 0;
    const existing = this.db.get(
      'SELECT * FROM admin_users WHERE username = ? COLLATE NOCASE LIMIT 1',
      username,
    );
    if (existing && (existing.status ?? 'active') !== 'deleted') {
      throw new BadRequestException('该用户名已被使用');
    }
    if (email) {
      const emailClash = this.db.get(
        "SELECT id FROM admin_users WHERE email = ? COLLATE NOCASE AND COALESCE(status,'active') != 'deleted' LIMIT 1",
        email,
      );
      if (emailClash && (!existing || emailClash.id !== existing.id)) {
        throw new BadRequestException('该邮箱已被其他系统用户使用');
      }
    }
    let userId: string;
    let restored = false;
    this.db.tx(() => {
      if (existing) {
        userId = existing.id;
        restored = true;
        this.db.run(
          `UPDATE admin_users
           SET username=?, email=?, password_hash=?, role_code=?, status=?, must_change_password=?, last_login_at=NULL
           WHERE id=?`,
          username, email, hashPassword(password), roleCode, status, mustChange, userId,
        );
        this.db.run('DELETE FROM admin_sessions WHERE admin_id=?', userId);
      } else {
        userId = randomUUID();
        this.db.run(
          `INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,last_login_at,created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          userId, username, email, hashPassword(password), roleCode, status, mustChange, null, now(),
        );
      }
    });
    this.audit(admin, 'system_users:create', userId!, {
      username, email, role_code: roleCode, status, must_change_password: mustChange === 1, restored,
    });
    return {
      ok: true, id: userId!, restored,
      user: this.presentSystemUser(this.requireSystemUser(userId!)),
    };
  }

  updateSystemUser(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireSystemUser(userId);
    const fields: Record<string, unknown> = {};
    const changes: Record<string, unknown> = {};
    if (body.username !== undefined) {
      const username = this.parseSystemUsername(body.username);
      const clash = this.db.get(
        'SELECT id FROM admin_users WHERE username = ? COLLATE NOCASE AND id != ? LIMIT 1',
        username, userId,
      );
      if (clash) throw new BadRequestException('该用户名已被使用');
      fields.username = username;
      changes.username = { from: row.username, to: username };
    }
    if (body.email !== undefined) {
      const email = normalizeAdminEmail(body.email);
      if (email) {
        const clash = this.db.get(
          "SELECT id FROM admin_users WHERE email = ? COLLATE NOCASE AND id != ? AND COALESCE(status,'active') != 'deleted' LIMIT 1",
          email, userId,
        );
        if (clash) throw new BadRequestException('该邮箱已被其他系统用户使用');
      }
      fields.email = email;
      changes.email = { from: row.email ?? null, to: email };
    }
    if (body.role_code !== undefined) {
      const roleCode = this.requireRole(body.role_code);
      if (roleCode !== row.role_code) {
        // 降级自己 / 降级最后一个超管拦截（自己改自己角色一律拦截）
        if (userId === admin.id) throw new BadRequestException('不能修改自己的角色');
        if (row.role_code === 'super_admin' && roleCode !== 'super_admin') {
          this.guardSystemUser(admin, row, 'downgrade');
        }
      }
      fields.role_code = roleCode;
      changes.role_code = { from: row.role_code, to: roleCode };
    }
    if (body.status !== undefined) {
      const status = this.parseUserStatus(body.status, row.status ?? 'active');
      if (status === 'disabled' && (row.status ?? 'active') !== 'disabled') {
        this.guardSystemUser(admin, row, 'disable');
      }
      fields.status = status;
      changes.status = { from: row.status ?? 'active', to: status };
    }
    if (body.must_change_password !== undefined) {
      const mustChange = parseBoolFlag(body.must_change_password, false) ? 1 : 0;
      fields.must_change_password = mustChange;
      changes.must_change_password = {
        from: row.must_change_password === 1, to: mustChange === 1,
      };
    }
    const keys = Object.keys(fields);
    if (keys.length) {
      this.db.tx(() => {
        this.db.run(
          `UPDATE admin_users SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`,
          ...keys.map((k) => fields[k]), userId,
        );
        // 禁用即踢会话，避免重新启用后旧会话复活
        if (fields.status === 'disabled') {
          this.db.run('DELETE FROM admin_sessions WHERE admin_id=?', userId);
        }
      });
    }
    if (fields.status === 'disabled') this.events?.emit('auth.session.revoked', { kind: 'admin', principalId: userId, reason: 'disabled' });
    this.audit(admin, 'system_users:update', userId, changes);
    return { ok: true, id: userId, user: this.presentSystemUser(this.requireSystemUser(userId)) };
  }

  resetSystemUserPassword(admin: AdminInfo, userId: string, body: any = {}) {
    this.requireSystemUser(userId);
    const password = requirePassword(body.password);
    const mustChange = parseBoolFlag(body.must_change_password, true) ? 1 : 0;
    this.db.tx(() => {
      this.db.run(
        'UPDATE admin_users SET password_hash=?, must_change_password=? WHERE id=?',
        hashPassword(password), mustChange, userId,
      );
      // 重置后踢掉目标旧会话（重置自己时保留当前登录，避免自踢）
      if (userId !== admin.id) {
        this.db.run('DELETE FROM admin_sessions WHERE admin_id=?', userId);
      }
    });
    this.audit(admin, 'system_users:reset_password', userId, {
      must_change_password: mustChange === 1, reason: body.reason ?? '',
    });
    return { ok: true, id: userId, must_change_password: mustChange === 1 };
  }

  setSystemUserStatus(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireSystemUser(userId);
    const status = String(body.status ?? '').trim();
    if (!['active', 'disabled'].includes(status)) {
      throw new BadRequestException('status 只能是 active / disabled');
    }
    if (status === 'disabled' && (row.status ?? 'active') !== 'disabled') {
      this.guardSystemUser(admin, row, 'disable');
    }
    this.db.tx(() => {
      this.db.run('UPDATE admin_users SET status=? WHERE id=?', status, userId);
      if (status === 'disabled') {
        this.db.run('DELETE FROM admin_sessions WHERE admin_id=?', userId);
      }
    });
    if (status === 'disabled') this.events?.emit('auth.session.revoked', { kind: 'admin', principalId: userId, reason: 'disabled' });
    this.audit(admin, 'system_users:status', userId, {
      from: row.status ?? 'active', to: status, reason: body.reason ?? '',
    });
    return { ok: true, id: userId, status };
  }

  /** 软删系统用户：status='deleted' 并清全部会话 */
  deleteSystemUser(admin: AdminInfo, userId: string, body: any = {}) {
    const row = this.requireSystemUser(userId);
    const from = row.status ?? 'active';
    if (from !== 'deleted') {
      this.guardSystemUser(admin, row, 'delete');
      this.db.tx(() => {
        this.db.run("UPDATE admin_users SET status='deleted' WHERE id=?", userId);
        this.db.run('DELETE FROM admin_sessions WHERE admin_id=?', userId);
      });
    }
    this.events?.emit('auth.session.revoked', { kind: 'admin', principalId: userId, reason: 'deleted' });
    this.audit(admin, 'system_users:delete', userId, {
      username: row.username, from, reason: body.reason ?? '',
    });
    return { ok: true, id: userId, status: 'deleted' };
  }

  /* ------------------------------ 商品 ------------------------------ */

  private presentProduct(row: any) {
    const benefitIds = this.db.all(
      'SELECT benefit_id FROM product_benefits WHERE product_sku=? ORDER BY sort_order',
      row.sku,
    ).map((r) => r.benefit_id);
    return {
      sku: row.sku,
      kind: row.kind,
      label: row.label,
      amount_fen: row.amount_fen,
      original_amount_fen: row.original_amount_fen ?? null,
      description: row.description ?? '',
      credits: row.credits,
      days: row.days,
      enabled: row.enabled === 1,
      sort_order: row.sort_order ?? 0,
      badge: row.badge ?? '',
      highlight: row.highlight === 1,
      benefit_ids: benefitIds,
    };
  }

  listProducts() {
    return {
      items: this.db.all('SELECT * FROM products ORDER BY sort_order, sku')
        .map((r) => this.presentProduct(r)),
    };
  }

  private productFields(body: any, partial: boolean) {
    const fields: Record<string, unknown> = {};
    const set = (key: string, value: unknown) => {
      if (value !== undefined) fields[key] = value;
    };
    if (!partial || body.kind !== undefined) {
      const kind = String(body.kind ?? '').trim();
      if (!['membership', 'credits'].includes(kind)) {
        throw new BadRequestException('kind 只能是 membership / credits');
      }
      set('kind', kind);
    }
    if (!partial || body.label !== undefined) {
      const label = String(body.label ?? '').trim();
      if (!label) throw new BadRequestException('label 不能为空');
      set('label', label);
    }
    set('amount_fen', optionalInt(body.amount_fen, 'amount_fen'));
    if (!partial && fields.amount_fen === undefined) {
      throw new BadRequestException('amount_fen 必填（整数分）');
    }
    set('original_amount_fen',
      body.original_amount_fen === null ? null : optionalInt(body.original_amount_fen, 'original_amount_fen'));
    set('credits', optionalInt(body.credits, 'credits'));
    set('days', optionalInt(body.days, 'days'));
    set('sort_order', optionalInt(body.sort_order, 'sort_order', Number.MIN_SAFE_INTEGER));
    if (body.description !== undefined) set('description', String(body.description ?? ''));
    if (body.badge !== undefined) set('badge', String(body.badge ?? ''));
    if (body.highlight !== undefined) set('highlight', body.highlight ? 1 : 0);
    if (body.enabled !== undefined) set('enabled', body.enabled ? 1 : 0);
    return fields;
  }

  createProduct(admin: AdminInfo, body: any = {}) {
    const sku = String(body.sku ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(sku)) {
      throw new BadRequestException('sku 只能是字母/数字/下划线/连字符，1~64 位');
    }
    if (this.db.get('SELECT sku FROM products WHERE sku=?', sku)) {
      throw new BadRequestException(`sku 已存在：${sku}`);
    }
    const f = this.productFields(body, false);
    this.db.run(
      `INSERT INTO products (sku,kind,label,amount_fen,original_amount_fen,description,credits,days,enabled,sort_order,badge,highlight)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      sku, f.kind, f.label, f.amount_fen, f.original_amount_fen ?? null, f.description ?? '',
      f.credits ?? 0, f.days ?? 0, f.enabled ?? 1, f.sort_order ?? 0, f.badge ?? '', f.highlight ?? 0,
    );
    this.audit(admin, 'products:create', sku, f);
    return { ok: true, product: this.presentProduct(this.db.get('SELECT * FROM products WHERE sku=?', sku)) };
  }

  updateProduct(admin: AdminInfo, sku: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM products WHERE sku=?', sku);
    if (!row) throw new NotFoundException('商品不存在');
    const f = this.productFields(body, true);
    const keys = Object.keys(f);
    if (keys.length) {
      this.db.run(
        `UPDATE products SET ${keys.map((k) => `${k}=?`).join(',')} WHERE sku=?`,
        ...keys.map((k) => f[k]), sku,
      );
    }
    this.audit(admin, 'products:update', sku, f);
    return { ok: true, product: this.presentProduct(this.db.get('SELECT * FROM products WHERE sku=?', sku)) };
  }

  toggleProduct(admin: AdminInfo, sku: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM products WHERE sku=?', sku);
    if (!row) throw new NotFoundException('商品不存在');
    const enabled = body.enabled !== undefined ? !!body.enabled : row.enabled !== 1;
    this.db.run('UPDATE products SET enabled=? WHERE sku=?', enabled ? 1 : 0, sku);
    this.audit(admin, 'products:toggle', sku, { enabled });
    return { ok: true, sku, enabled };
  }

  /* ------------------------------ 权益 ------------------------------ */

  listBenefits() {
    const templates = this.db.all(
      'SELECT * FROM benefit_templates ORDER BY sort_order, code',
    ).map((t) => {
      const bound = this.db.all(
        'SELECT product_sku FROM product_benefits WHERE benefit_id=? ORDER BY sort_order',
        t.id,
      ).map((r) => r.product_sku);
      const latest = this.db.get(
        'SELECT * FROM benefit_template_versions WHERE template_id=? ORDER BY version DESC LIMIT 1',
        t.id,
      );
      return presentBenefit(t, bound, latest);
    });
    const bindings = this.db.all(
      'SELECT product_sku, benefit_id FROM product_benefits ORDER BY product_sku, sort_order',
    );
    const byProduct = new Map<string, string[]>();
    for (const b of bindings) {
      if (!byProduct.has(b.product_sku)) byProduct.set(b.product_sku, []);
      byProduct.get(b.product_sku)!.push(b.benefit_id);
    }
    return {
      types: BENEFIT_TYPES,
      templates,
      bindings: [...byProduct.entries()].map(([product_sku, benefit_ids]) => ({ product_sku, benefit_ids })),
    };
  }

  private benefitFields(body: any, partial: boolean) {
    const fields: Record<string, unknown> = {};
    if (!partial || body.name !== undefined) {
      const name = String(body.name ?? '').trim();
      if (!name) throw new BadRequestException('name 不能为空');
      fields.name = name;
    }
    if (!partial || body.type !== undefined) {
      const type = String(body.type ?? '').trim();
      if (!BENEFIT_TYPES.some((t) => t.type === type)) {
        throw new BadRequestException(
          `type 只能是 ${BENEFIT_TYPES.map((t) => t.type).join(' / ')}`,
        );
      }
      fields.type = type;
    }
    if (body.value_kind !== undefined) fields.value_kind = String(body.value_kind ?? '');
    if (body.config !== undefined) {
      if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
        throw new BadRequestException('config 必须是对象');
      }
      fields.config_json = JSON.stringify(body.config);
    }
    if (body.enabled !== undefined) fields.enabled = body.enabled ? 1 : 0;
    const sort = optionalInt(body.sort_order, 'sort_order', Number.MIN_SAFE_INTEGER);
    if (sort !== undefined) fields.sort_order = sort;
    return fields;
  }

  createBenefit(admin: AdminInfo, body: any = {}) {
    const code = String(body.code ?? '').trim();
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(code)) {
      throw new BadRequestException('code 只能是小写字母开头的小写字母/数字/下划线');
    }
    if (this.db.get('SELECT id FROM benefit_templates WHERE code=?', code)) {
      throw new BadRequestException(`code 已存在：${code}`);
    }
    const f = this.benefitFields(body, false);
    const id = uid();
    const ts = now();
    this.db.run(
      `INSERT INTO benefit_templates (id,code,name,type,value_kind,config_json,enabled,sort_order,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id, code, f.name, f.type, f.value_kind ?? '', f.config_json ?? '{}',
      f.enabled ?? 1, f.sort_order ?? 0, ts, ts,
    );
    this.audit(admin, 'benefits:create', code, { id, type: f.type });
    return { ok: true, benefit: presentBenefit(this.db.get('SELECT * FROM benefit_templates WHERE id=?', id)) };
  }

  private requireBenefit(id: string) {
    const row = this.db.get(
      'SELECT * FROM benefit_templates WHERE id=? OR code=?', id, id,
    );
    if (!row) throw new NotFoundException('权益模板不存在');
    return row;
  }

  updateBenefit(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.requireBenefit(id);
    const f = this.benefitFields(body, true);
    // code 是求值与种子引用的稳定标识，不允许改名
    const keys = Object.keys(f);
    if (keys.length) {
      this.db.run(
        `UPDATE benefit_templates SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`,
        ...keys.map((k) => f[k]), now(), row.id,
      );
    }
    this.audit(admin, 'benefits:update', row.code, f);
    return { ok: true, benefit: presentBenefit(this.db.get('SELECT * FROM benefit_templates WHERE id=?', row.id)) };
  }

  /**
   * 发布权益：把模板当前配置 + 绑定商品快照成新版本。
   * body.product_skus 给出时，该权益的绑定替换为这组商品（校验存在）；
   * 不给则沿用现有绑定只打版本快照。
   */
  publishBenefit(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.requireBenefit(id);
    let productSkus: string[];
    if (Array.isArray(body.product_skus)) {
      productSkus = [...new Set<string>(body.product_skus.map((s: any) => String(s).trim()).filter(Boolean))];
      for (const sku of productSkus) {
        if (!this.db.get('SELECT sku FROM products WHERE sku=?', sku)) {
          throw new BadRequestException(`商品不存在：${sku}`);
        }
      }
    } else {
      productSkus = this.db.all(
        'SELECT product_sku FROM product_benefits WHERE benefit_id=? ORDER BY sort_order',
        row.id,
      ).map((r) => r.product_sku);
    }
    const snapshot = {
      template: {
        code: row.code, name: row.name, type: row.type,
        value_kind: row.value_kind, config: parseJson(row.config_json, {}),
        enabled: row.enabled === 1, sort_order: row.sort_order ?? 0,
      },
      product_skus: productSkus,
    };
    let version = 0;
    let versionId = '';
    this.db.tx(() => {
      if (Array.isArray(body.product_skus)) {
        this.db.run('DELETE FROM product_benefits WHERE benefit_id=?', row.id);
        productSkus.forEach((sku, i) => {
          this.db.run(
            'INSERT INTO product_benefits (product_sku,benefit_id,sort_order) VALUES (?,?,?)',
            sku, row.id, (i + 1) * 10,
          );
        });
      }
      version = (this.db.get(
        'SELECT COALESCE(MAX(version),0) AS v FROM benefit_template_versions WHERE template_id=?',
        row.id,
      )?.v ?? 0) + 1;
      versionId = uid();
      this.db.run(
        `INSERT INTO benefit_template_versions (id,template_id,version,config_json,published_by,published_at,note)
         VALUES (?,?,?,?,?,?,?)`,
        versionId, row.id, version, JSON.stringify(snapshot),
        admin.username, now(), String(body.note ?? ''),
      );
      this.db.run('UPDATE benefit_templates SET updated_at=? WHERE id=?', now(), row.id);
    });
    this.audit(admin, 'benefits:publish', row.code, {
      version, product_skus: productSkus, note: body.note ?? '',
    });
    return { ok: true, id: row.id, code: row.code, version, version_id: versionId, product_skus: productSkus };
  }

  benefitVersions(id: string) {
    const row = this.requireBenefit(id);
    return {
      id: row.id,
      code: row.code,
      versions: this.db.all(
        'SELECT * FROM benefit_template_versions WHERE template_id=? ORDER BY version DESC',
        row.id,
      ).map((v) => ({
        id: v.id,
        version: v.version,
        snapshot: parseJson(v.config_json, {}),
        published_by: v.published_by,
        published_at: v.published_at,
        note: v.note ?? '',
      })),
    };
  }

  /** 回滚到已发布版本：恢复模板配置与绑定，并生成一个新版本记录回滚动作 */
  rollbackBenefit(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.requireBenefit(id);
    const versionId = String(body.version_id ?? '').trim();
    const versionNo = optionalInt(body.version, 'version', 1);
    const target = versionId
      ? this.db.get('SELECT * FROM benefit_template_versions WHERE id=? AND template_id=?', versionId, row.id)
      : versionNo !== undefined
        ? this.db.get(
            'SELECT * FROM benefit_template_versions WHERE template_id=? AND version=?', row.id, versionNo,
          )
        : null;
    if (!target) throw new NotFoundException('目标版本不存在（传 version_id 或 version）');
    const snapshot = parseJson(target.config_json, {}) as any;
    const tpl = snapshot.template ?? {};
    const productSkus: string[] = Array.isArray(snapshot.product_skus) ? snapshot.product_skus : [];
    let newVersion = 0;
    this.db.tx(() => {
      this.db.run(
        `UPDATE benefit_templates
         SET name=?, type=?, value_kind=?, config_json=?, enabled=?, sort_order=?, updated_at=?
         WHERE id=?`,
        tpl.name ?? row.name, tpl.type ?? row.type, tpl.value_kind ?? row.value_kind,
        JSON.stringify(tpl.config ?? {}), tpl.enabled === false ? 0 : 1,
        tpl.sort_order ?? row.sort_order ?? 0, now(), row.id,
      );
      this.db.run('DELETE FROM product_benefits WHERE benefit_id=?', row.id);
      productSkus.forEach((sku, i) => {
        // 快照里的商品可能已被删，跳过不存在的绑定
        if (this.db.get('SELECT sku FROM products WHERE sku=?', sku)) {
          this.db.run(
            'INSERT INTO product_benefits (product_sku,benefit_id,sort_order) VALUES (?,?,?)',
            sku, row.id, (i + 1) * 10,
          );
        }
      });
      newVersion = (this.db.get(
        'SELECT COALESCE(MAX(version),0) AS v FROM benefit_template_versions WHERE template_id=?',
        row.id,
      )?.v ?? 0) + 1;
      this.db.run(
        `INSERT INTO benefit_template_versions (id,template_id,version,config_json,published_by,published_at,note)
         VALUES (?,?,?,?,?,?,?)`,
        uid(), row.id, newVersion, target.config_json,
        admin.username, now(), `rollback to v${target.version}`,
      );
    });
    this.audit(admin, 'benefits:rollback', row.code, {
      to_version: target.version, new_version: newVersion,
    });
    return {
      ok: true, id: row.id, code: row.code,
      rolled_back_to: target.version, version: newVersion, product_skus: productSkus,
    };
  }

  setProductBenefits(admin: AdminInfo, sku: string, body: any = {}) {
    if (!this.db.get('SELECT sku FROM products WHERE sku=?', sku)) {
      throw new NotFoundException('商品不存在');
    }
    if (!Array.isArray(body.benefit_ids)) {
      throw new BadRequestException('benefit_ids 必须是数组');
    }
    const ids = [...new Set<string>(body.benefit_ids.map((s: any) => String(s).trim()).filter(Boolean))];
    const resolved = ids.map((id) => this.requireBenefit(id).id);
    this.db.tx(() => {
      this.db.run('DELETE FROM product_benefits WHERE product_sku=?', sku);
      resolved.forEach((benefitId, i) => {
        this.db.run(
          'INSERT INTO product_benefits (product_sku,benefit_id,sort_order) VALUES (?,?,?)',
          sku, benefitId, (i + 1) * 10,
        );
      });
    });
    this.audit(admin, 'products:benefits', sku, { benefit_ids: resolved });
    return { ok: true, sku, benefit_ids: resolved };
  }

  /* ------------------------------ 扣分表 ------------------------------ */

  listFeaturePrices() {
    return {
      items: this.db.all('SELECT * FROM feature_prices ORDER BY sort_order, feature_key')
        .map((r) => ({
          feature_key: r.feature_key,
          label: r.label,
          base_price: r.base_price,
          member_price: r.member_price,
          unit: r.unit,
          formula: parseJson(r.formula_json, {}),
          refund_on_fail: r.refund_on_fail === 1,
          show_in_table: r.show_in_table === 1,
          sort_order: r.sort_order ?? 0,
          enabled: r.enabled === 1,
        })),
    };
  }

  updateFeaturePrice(admin: AdminInfo, key: string, body: any = {}) {
    let row = this.db.get('SELECT * FROM feature_prices WHERE feature_key=?', key);
    if (!row) {
      // 技能商品 skill:<id> / 增值项 addon:<key> 首次定价时建行（默认免费无行）
      if (!/^(skill|addon):.+/.test(key)) throw new NotFoundException('扣分项不存在');
      this.db.run(
        `INSERT INTO feature_prices (feature_key,label,base_price,member_price,unit,formula_json,refund_on_fail,show_in_table,sort_order,enabled)
         VALUES (?,?,0,NULL,'次','{}',1,1,?,1)`,
        key, String(body.label ?? key), key.startsWith('skill:') ? 200 : 300,
      );
      row = this.db.get('SELECT * FROM feature_prices WHERE feature_key=?', key);
    }
    const fields: Record<string, unknown> = {};
    const base = optionalInt(body.base_price ?? body.normal_credits ?? body.normal_price, 'base_price');
    if (base !== undefined) fields.base_price = base;
    if (body.member_price === null || body.member_credits === null) fields.member_price = null;
    else {
      const member = optionalInt(body.member_price ?? body.member_credits, 'member_price');
      if (member !== undefined) fields.member_price = member;
    }
    if (body.label !== undefined) fields.label = String(body.label ?? '');
    if (body.unit !== undefined) fields.unit = String(body.unit ?? '');
    if (body.formula !== undefined) {
      if (!body.formula || typeof body.formula !== 'object' || Array.isArray(body.formula)) {
        throw new BadRequestException('formula 必须是对象');
      }
      fields.formula_json = JSON.stringify(body.formula);
    }
    if (body.refund_on_fail !== undefined) fields.refund_on_fail = body.refund_on_fail ? 1 : 0;
    if (body.show_in_table !== undefined) fields.show_in_table = body.show_in_table ? 1 : 0;
    if (body.enabled !== undefined) fields.enabled = body.enabled ? 1 : 0;
    const sort = optionalInt(body.sort_order, 'sort_order', Number.MIN_SAFE_INTEGER);
    if (sort !== undefined) fields.sort_order = sort;
    const keys = Object.keys(fields);
    if (keys.length) {
      this.db.run(
        `UPDATE feature_prices SET ${keys.map((k) => `${k}=?`).join(',')} WHERE feature_key=?`,
        ...keys.map((k) => fields[k]), key,
      );
    }
    this.audit(admin, 'prices:update', key, fields);
    return {
      ok: true,
      item: this.listFeaturePrices().items.find((i) => i.feature_key === key),
    };
  }

  /* ------------------------------ 订单 / 流水 ------------------------------ */

  /**
   * 订单商品映射：建单快照 snapshot_json 优先（事后改套餐不影响存量订单展示），
   * 快照缺失时 fallback 到 products 表 join 的当前商品信息（product_* 别名列），
   * 再缺失时按 source 推断 kind、sku 充当名称。info_source 标明信息来源供后台核对。
   */
  private presentOrder(o: any) {
    const snapshot = parseJson(o.snapshot_json, {}) as Record<string, any>;
    const hasSnapshot = Boolean(snapshot.label ?? snapshot.name ?? snapshot.kind);
    const productKind =
      snapshot.kind ??
      o.product_kind_current ??
      (o.source === 'membership' ? 'membership' : o.source === 'credits_topup' ? 'credits' : null);
    const product = {
      sku: snapshot.sku ?? o.sku ?? null,
      name: snapshot.label ?? snapshot.name ?? o.product_label ?? o.sku ?? null,
      kind: productKind,
      credits: snapshot.credits ?? o.credits ?? o.product_credits ?? null,
      days: snapshot.days ?? o.product_days ?? null,
      amount_fen: snapshot.amount_fen ?? o.product_amount_fen ?? o.amount_fen ?? null,
      description: o.product_description ?? '',
      info_source: hasSnapshot ? 'snapshot' : o.product_label ? 'product' : 'sku',
    };
    return {
      id: o.id,
      order_no: o.order_no ?? o.id,
      user_id: o.user_id,
      user_email: o.user_email !== undefined ? maskEmail(o.user_email) : undefined,
      sku: o.sku,
      product,
      product_name: product.name,
      product_kind: product.kind,
      source: o.source ?? null,
      type: o.type ?? 'normal',
      amount_fen: o.amount_fen,
      payable_fen: o.payable_fen ?? o.amount_fen,
      paid_fen: o.paid_fen ?? null,
      discount_fen: o.discount_fen ?? 0,
      refund_fen: o.refund_fen ?? 0,
      credits: o.credits,
      status: o.status,
      channel: o.channel ?? null,
      channel_trade_no: o.channel_trade_no ?? null,
      inviter_id: o.inviter_id ?? null,
      inviter_email: o.inviter_email !== undefined ? maskEmail(o.inviter_email) : undefined,
      fulfillment_status: o.fulfilled_at
        ? 'fulfilled'
        : ['paid', 'refunding', 'partial_refunded', 'refunded'].includes(o.status)
          ? 'pending_fulfillment'
          : 'unfulfilled',
      snapshot,
      created_at: o.created_at,
      paid_at: o.paid_at ?? null,
      closed_at: o.closed_at ?? null,
      expires_at: o.expires_at ?? null,
      fulfilled_at: o.fulfilled_at ?? null,
      refund_request: (() => {
        if (o.status !== 'refunding') return null;
        try {
          const r = this.db.get(
            `SELECT id,amount_fen,reason,status,requested_at FROM payment_refund_requests
             WHERE order_id=? AND status='pending' ORDER BY requested_at DESC LIMIT 1`,
            o.id,
          );
          return r ?? null;
        } catch { return null; }
      })(),
    };
  }

  /** 订单列表/详情共用 join：用户、邀请人、products 当前商品（快照缺失时 fallback） */
  private static ORDER_FROM =
    'FROM orders o LEFT JOIN users u ON u.id = o.user_id ' +
    'LEFT JOIN users inv ON inv.id = o.inviter_id ' +
    'LEFT JOIN products p ON p.sku = o.sku';
  private static ORDER_SELECT =
    'o.*, u.email AS user_email, inv.email AS inviter_email, ' +
    'p.label AS product_label, p.kind AS product_kind_current, ' +
    'p.credits AS product_credits, p.days AS product_days, ' +
    'p.amount_fen AS product_amount_fen, p.description AS product_description';

  listOrders(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    for (const [param, column] of [
      ['source', 'o.source'], ['channel', 'o.channel'], ['status', 'o.status'],
    ] as Array<[string, string]>) {
      if (query[param]) {
        clauses.push(`${column} = ?`);
        params.push(String(query[param]));
      }
    }
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push(
        "(o.id LIKE ? ESCAPE '\\' OR o.order_no LIKE ? ESCAPE '\\' OR o.user_id LIKE ? ESCAPE '\\' OR o.sku LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR p.label LIKE ? ESCAPE '\\')",
      );
      params.push(likeParam(q), likeParam(q), likeParam(q), likeParam(q), likeParam(q), likeParam(q));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = AdminConsoleService.ORDER_FROM;
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT ${AdminConsoleService.ORDER_SELECT} ${from} ${where}
       ORDER BY o.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    );
    return paged(rows.map((r) => this.presentOrder(r)), total, p);
  }

  orderDetail(id: string) {
    const row = this.db.get(
      `SELECT ${AdminConsoleService.ORDER_SELECT} ${AdminConsoleService.ORDER_FROM}
       WHERE o.id=? OR o.order_no=?`,
      id, id,
    );
    if (!row) throw new NotFoundException('订单不存在');
    return {
      order: this.presentOrder(row),
      commissions: this.db.all(
        'SELECT * FROM commissions WHERE order_id=? ORDER BY created_at', row.id,
      ),
      payment_events: this.db.all(
        `SELECT id,order_no,channel,event_type,verified,created_at
         FROM payment_events WHERE order_no=? ORDER BY created_at DESC LIMIT 20`,
        row.order_no ?? row.id,
      ),
    };
  }

  async refundOrder(admin: AdminInfo, id: string, body: any = {}) {
    if (!this.billing) throw new BadRequestException('订单组件未就绪');
    const amountFen = body.amount_fen === undefined || body.amount_fen === null
      ? undefined
      : requireInt(body.amount_fen, 'amount_fen', 1);
    const result = await this.billing.adminRefundOrder(id, {
      amount_fen: amountFen,
      reason: body.reason ?? '',
    }, admin.username);
    this.audit(admin, 'orders:refund', id, {
      refund_no: result.refund_no, refund_fen: result.refund_fen,
      status: result.status, reason: body.reason ?? '',
      refund_request_id: result.refund_request_id ?? null,
      mode: result.direct ? 'admin_direct' : 'review_approved',
    });
    return { ok: true, ...result };
  }

  /** 驳回待审退款申请（订单恢复申请前状态），审计留痕 */
  rejectRefundOrder(admin: AdminInfo, id: string, body: any = {}) {
    if (!this.billing) throw new BadRequestException('订单组件未就绪');
    const result = this.billing.adminRejectRefund(id, { reason: body.reason ?? '' }, admin.username);
    this.audit(admin, 'orders:refund-reject', id, {
      refund_request_id: result.refund_request_id, refund_fen: result.refund_fen,
      status: result.status, reason: body.reason ?? '',
    });
    return { ok: true, ...result };
  }

  closeOrder(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM orders WHERE id=? OR order_no=?', id, id);
    if (!row) throw new NotFoundException('订单不存在');
    if (row.status !== 'pending') {
      throw new BadRequestException(`订单状态为 ${row.status}，只有 pending 可关单`);
    }
    this.db.run(
      "UPDATE orders SET status='closed', closed_at=? WHERE id=? AND status='pending'",
      now(), row.id,
    );
    this.audit(admin, 'orders:close', row.order_no ?? row.id, { reason: body.reason ?? '' });
    return { ok: true, id: row.id, order_no: row.order_no ?? row.id, status: 'closed' };
  }

  listLedger(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.kind) {
      clauses.push('l.kind = ?');
      params.push(String(query.kind));
    }
    if (query.user_id) {
      clauses.push('l.user_id = ?');
      params.push(String(query.user_id));
    }
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push(
        "(l.label LIKE ? ESCAPE '\\' OR l.reference LIKE ? ESCAPE '\\' OR l.user_id LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')",
      );
      params.push(likeParam(q), likeParam(q), likeParam(q), likeParam(q));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = 'FROM ledger l LEFT JOIN users u ON u.id = l.user_id';
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT l.*, u.email AS user_email ${from} ${where}
       ORDER BY l.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    ).map((r) => ({ ...r, user_email: maskEmail(r.user_email) }));
    // 类型筛选计数：全量按 kind 聚合（不受当前筛选影响），前端与 LEDGER_KIND_OPTIONS 合并展示
    const kinds = this.db.all(
      'SELECT kind, COUNT(*) AS n, COALESCE(SUM(delta),0) AS delta_sum FROM ledger GROUP BY kind ORDER BY n DESC',
    );
    return { ...paged(rows, total, p), kinds };
  }

  /* ------------------------------ 邀请分佣 / 结算 ------------------------------ */

  referralOverview() {
    this.referral?.unfreezeDue();
    const cfg = (key: string, fallback: number) => {
      try {
        return this.config?.getNumber(key) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const byStatus = this.db.all(
      `SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS fen
       FROM commissions GROUP BY status`,
    );
    const summary: Record<string, { count: number; fen: number }> = {};
    for (const s of ['frozen', 'available', 'settled', 'reversed']) {
      const row = byStatus.find((r) => r.status === s);
      summary[s] = { count: row?.n ?? 0, fen: row?.fen ?? 0 };
    }
    const locked = this.db.get(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS fen FROM commissions
       WHERE status='available' AND settlement_batch_id IS NOT NULL`,
    );
    return {
      rules: {
        first_rate: cfg('referral.first_rate', 0.2),
        repeat_rate: cfg('referral.repeat_rate', 0.1),
        repeat_window_days: cfg('referral.repeat_window_days', 90),
        freeze_days: cfg('referral.freeze_days', 15),
        settlement_day: cfg('referral.settlement_day', 10),
        min_settlement_fen: cfg('referral.min_settlement_fen', 100),
        invite_bonus_credits: cfg('referral.invite_bonus_credits', 300),
        invite_bonus_enabled: (() => {
          try {
            return this.config?.getBool('referral.invite_bonus_enabled') ?? true;
          } catch {
            return true;
          }
        })(),
      },
      summary,
      locked_in_settlement: { count: locked?.n ?? 0, fen: locked?.fen ?? 0 },
      referrals: this.db.get('SELECT COUNT(*) AS n FROM referrals')?.n ?? 0,
      referral_codes: this.db.get('SELECT COUNT(*) AS n FROM referral_codes')?.n ?? 0,
      settlements: this.db.all(
        'SELECT * FROM settlement_batches ORDER BY created_at DESC LIMIT 10',
      ),
    };
  }

  listCommissions(query: any = {}) {
    this.referral?.unfreezeDue();
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.status) {
      clauses.push('c.status = ?');
      params.push(String(query.status));
    }
    if (query.inviter_id) {
      clauses.push('c.inviter_id = ?');
      params.push(String(query.inviter_id));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = `FROM commissions c
      LEFT JOIN users u ON u.id = c.inviter_id
      LEFT JOIN orders o ON o.id = c.order_id`;
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT c.*, u.email AS inviter_email, o.order_no ${from} ${where}
       ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    ).map((r) => ({
      ...r,
      inviter_email: maskEmail(r.inviter_email),
      rule_snapshot: parseJson(r.rule_snapshot_json, {}),
      rule_snapshot_json: undefined,
    }));
    return paged(rows, total, p);
  }

  listSettlements(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.status) {
      clauses.push('status = ?');
      params.push(String(query.status));
    }
    if (query.period) {
      clauses.push('period = ?');
      params.push(String(query.period));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = this.db.get(
      `SELECT COUNT(*) AS n FROM settlement_batches ${where}`, ...params,
    )?.n ?? 0;
    const rows = this.db.all(
      `SELECT * FROM settlement_batches ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    );
    return paged(rows, total, p);
  }

  /**
   * 建结算批次：汇总全部 available 且未锁定的佣金（含负数冲回），
   * 以 settlement_batch_id 锁定，状态保持 available 直到打款置 settled。
   */
  createSettlement(admin: AdminInfo, body: any = {}) {
    this.referral?.unfreezeDue();
    const period = String(body.period ?? '').trim() || todayUtc().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(period)) {
      throw new BadRequestException('period 格式应为 YYYY-MM');
    }
    let batch: any = null;
    this.db.tx(() => {
      const agg = this.db.get(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount_fen),0) AS fen FROM commissions
         WHERE status='available' AND settlement_batch_id IS NULL`,
      );
      if (!agg || agg.n === 0) throw new BadRequestException('没有可结算佣金');
      if (agg.fen <= 0) {
        throw new BadRequestException('可结算佣金净额 <= 0（含冲回抵扣），暂不能建批次');
      }
      const id = uid();
      this.db.run(
        `INSERT INTO settlement_batches
           (id,period,total_fen,commission_count,status,created_by,created_at)
         VALUES (?,?,?,?,?,?,?)`,
        id, period, agg.fen, agg.n, 'pending_approval', admin.username, now(),
      );
      this.db.run(
        `UPDATE commissions SET settlement_batch_id=?
         WHERE status='available' AND settlement_batch_id IS NULL`,
        id,
      );
      batch = this.db.get('SELECT * FROM settlement_batches WHERE id=?', id);
    });
    let minFen = 100;
    try {
      minFen = this.config?.getNumber('referral.min_settlement_fen') ?? 100;
    } catch { /* 配置缺失用默认 */ }
    this.audit(admin, 'referral:settlement_create', batch.id, {
      period, total_fen: batch.total_fen, commission_count: batch.commission_count,
    });
    return {
      ok: true,
      batch,
      below_min_settlement: batch.total_fen < minFen,
      min_settlement_fen: minFen,
    };
  }

  private requireSettlement(id: string) {
    const row = this.db.get('SELECT * FROM settlement_batches WHERE id=?', id);
    if (!row) throw new NotFoundException('结算批次不存在');
    return row;
  }

  approveSettlement(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.requireSettlement(id);
    if (row.status !== 'pending_approval') {
      throw new BadRequestException(`批次状态为 ${row.status}，只有 pending_approval 可审批`);
    }
    this.db.run(
      "UPDATE settlement_batches SET status='approved', approved_by=? WHERE id=?",
      admin.username, id,
    );
    this.audit(admin, 'referral:settlement_approve', id, {
      period: row.period, total_fen: row.total_fen, reason: body.reason ?? '',
    });
    return { ok: true, batch: this.requireSettlement(id) };
  }

  /** 打款确认：批次置 paid，锁定佣金逐条置 settled 并记 settled_amount_fen */
  payoutSettlement(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.requireSettlement(id);
    if (row.status !== 'approved') {
      throw new BadRequestException(`批次状态为 ${row.status}，只有 approved 可打款`);
    }
    const method = String(body.method ?? '').trim();
    const ref = String(body.ref ?? '').trim();
    if (!method) throw new BadRequestException('method（打款方式）不能为空');
    const ts = now();
    let settledCount = 0;
    this.db.tx(() => {
      const fresh = this.requireSettlement(id);
      if (fresh.status !== 'approved') {
        throw new BadRequestException(`批次状态为 ${fresh.status}，不能重复打款`);
      }
      const res: any = this.db.run(
        `UPDATE commissions
         SET status='settled', settled_at=?, settled_amount_fen=amount_fen
         WHERE settlement_batch_id=? AND status='available'`,
        ts, id,
      );
      settledCount = Number(res?.changes ?? 0);
      this.db.run(
        `UPDATE settlement_batches
         SET status='paid', paid_at=?, payout_method=?, payout_ref=? WHERE id=?`,
        ts, method, ref, id,
      );
    });
    this.audit(admin, 'referral:settlement_payout', id, {
      period: row.period, total_fen: row.total_fen, method, ref,
      settled_count: settledCount, reason: body.reason ?? '',
    });
    return { ok: true, batch: this.requireSettlement(id), settled_count: settledCount };
  }

  /* ------------------------------ 兑换码 ------------------------------ */

  private presentCouponBatch(row: any) {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      value: row.value,
      credits: row.type === 'credits' ? row.value : null,
      days: ['membership', 'membership_days', 'member_days'].includes(row.type) ? row.value : null,
      total_count: row.total_count,
      used_count: row.used_count ?? 0,
      valid_from: row.valid_from,
      valid_to: row.valid_to,
      status: row.status,
      created_at: row.created_at,
    };
  }

  listCouponBatches(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.status) {
      clauses.push('status = ?');
      params.push(String(query.status));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = this.db.get(
      `SELECT COUNT(*) AS n FROM coupon_batches ${where}`, ...params,
    )?.n ?? 0;
    const rows = this.db.all(
      `SELECT * FROM coupon_batches ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    );
    return paged(rows.map((r) => this.presentCouponBatch(r)), total, p);
  }

  createCouponBatch(admin: AdminInfo, body: any = {}) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new BadRequestException('name 不能为空');
    const rawType = String(body.type ?? '').trim();
    // 兼容后台表单：membership + days / credits + credits；canonical 存 membership
    const type = ['membership_days', 'member_days'].includes(rawType) ? 'membership' : rawType;
    if (!['credits', 'membership', 'discount'].includes(type)) {
      throw new BadRequestException('type 只能是 credits（积分）/ membership（会员天数）/ discount（折扣，value 为分）');
    }
    const value = requireInt(
      body.value ?? (type === 'credits' ? body.credits : type === 'membership' ? body.days : undefined),
      'value', 1,
    );
    const count = requireInt(body.count, 'count', 1);
    if (count > 10000) throw new BadRequestException('单批最多生成 10000 个兑换码');
    const validDays = body.valid_days === undefined
      ? 30
      : requireInt(body.valid_days, 'valid_days', 0);
    const ts = now();
    const validTo = body.expires_at
      ? new Date(body.expires_at).toISOString()
      : validDays > 0
        ? new Date(Date.now() + validDays * 864e5).toISOString()
        : null;
    if (body.expires_at && Number.isNaN(new Date(body.expires_at).getTime())) {
      throw new BadRequestException('expires_at 不是合法时间');
    }
    const batchId = uid();
    // 去掉易混字符的码表；MD-XXXX-XXXX-XXXX，唯一性靠 DB UNIQUE + 重试
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const genCode = () => {
      const bytes = randomBytes(12);
      const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
      return `MD-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
    };
    const codes: string[] = [];
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO coupon_batches (id,name,type,value,total_count,used_count,valid_from,valid_to,status,created_at)
         VALUES (?,?,?,?,?,0,?,?,?,?)`,
        batchId, name, type, value, count, ts, validTo, 'active', ts,
      );
      for (let i = 0; i < count; i++) {
        let inserted = false;
        for (let attempt = 0; attempt < 10 && !inserted; attempt++) {
          const code = genCode();
          try {
            this.db.run(
              `INSERT INTO coupons (id,batch_id,code,status,user_id,used_at,expires_at,created_at)
               VALUES (?,?,?,'unused',NULL,NULL,?,?)`,
              uid(), batchId, code, validTo, ts,
            );
            codes.push(code);
            inserted = true;
          } catch (e: any) {
            if (!String(e?.message ?? '').includes('UNIQUE')) throw e;
          }
        }
        if (!inserted) throw new BadRequestException('兑换码生成冲突，请重试');
      }
    });
    this.audit(admin, 'coupons:batch_create', batchId, { name, type, value, count, valid_days: validDays });
    return {
      ok: true,
      batch: this.presentCouponBatch(
        this.db.get('SELECT * FROM coupon_batches WHERE id=?', batchId),
      ),
      codes: codes.slice(0, 100),
      codes_truncated: codes.length > 100,
    };
  }

  disableCouponBatch(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM coupon_batches WHERE id=?', id);
    if (!row) throw new NotFoundException('兑换码批次不存在');
    this.db.tx(() => {
      this.db.run("UPDATE coupon_batches SET status='disabled' WHERE id=?", id);
      this.db.run(
        "UPDATE coupons SET status='disabled' WHERE batch_id=? AND status='unused'", id,
      );
    });
    this.audit(admin, 'coupons:batch_disable', id, { reason: body.reason ?? '' });
    return { ok: true, id, status: 'disabled' };
  }

  listCoupons(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.batch_id) {
      clauses.push('c.batch_id = ?');
      params.push(String(query.batch_id));
    }
    if (query.status) {
      clauses.push('c.status = ?');
      params.push(String(query.status));
    }
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push("(c.code LIKE ? ESCAPE '\\')");
      params.push(likeParam(q));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = 'FROM coupons c LEFT JOIN users u ON u.id = c.user_id';
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT c.*, u.email AS user_email ${from} ${where}
       ORDER BY c.created_at DESC, c.code LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    ).map((r) => ({ ...r, user_email: maskEmail(r.user_email) }));
    return paged(rows, total, p);
  }

  /* ------------------------------ 公告 ------------------------------ */

  private presentAnnouncement(row: any) {
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      level: row.level ?? 'info',
      enabled: row.enabled === null || row.enabled === undefined ? true : row.enabled === 1,
      created_at: row.created_at,
      updated_at: row.updated_at ?? row.created_at,
    };
  }

  listAnnouncements(query: any = {}) {
    const p = pageParams(query);
    const total = this.db.get('SELECT COUNT(*) AS n FROM announcements')?.n ?? 0;
    const rows = this.db.all(
      'SELECT * FROM announcements ORDER BY created_at DESC LIMIT ? OFFSET ?',
      p.page_size, p.offset,
    );
    return paged(rows.map((r) => this.presentAnnouncement(r)), total, p);
  }

  createAnnouncement(admin: AdminInfo, body: any = {}) {
    const title = String(body.title ?? '').trim();
    if (!title) throw new BadRequestException('title 不能为空');
    const id = uid();
    const ts = now();
    this.db.run(
      `INSERT INTO announcements (id,title,body,level,enabled,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?)`,
      id, title, String(body.body ?? ''), String(body.level ?? 'info'),
      body.enabled === false ? 0 : 1, ts, ts,
    );
    this.audit(admin, 'announcements:create', id, { title });
    return {
      ok: true,
      announcement: this.presentAnnouncement(
        this.db.get('SELECT * FROM announcements WHERE id=?', id),
      ),
    };
  }

  updateAnnouncement(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM announcements WHERE id=?', id);
    if (!row) throw new NotFoundException('公告不存在');
    const fields: Record<string, unknown> = {};
    if (body.title !== undefined) {
      const title = String(body.title ?? '').trim();
      if (!title) throw new BadRequestException('title 不能为空');
      fields.title = title;
    }
    if (body.body !== undefined) fields.body = String(body.body ?? '');
    if (body.level !== undefined) fields.level = String(body.level ?? 'info');
    if (body.enabled !== undefined) fields.enabled = body.enabled ? 1 : 0;
    const keys = Object.keys(fields);
    if (keys.length) {
      this.db.run(
        `UPDATE announcements SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`,
        ...keys.map((k) => fields[k]), now(), id,
      );
    }
    this.audit(admin, 'announcements:update', id, fields);
    return {
      ok: true,
      announcement: this.presentAnnouncement(
        this.db.get('SELECT * FROM announcements WHERE id=?', id),
      ),
    };
  }

  deleteAnnouncement(admin: AdminInfo, id: string) {
    const row = this.db.get('SELECT * FROM announcements WHERE id=?', id);
    if (!row) throw new NotFoundException('公告不存在');
    this.db.run('DELETE FROM announcements WHERE id=?', id);
    this.audit(admin, 'announcements:delete', id, { title: row.title });
    return { ok: true, id, deleted: true };
  }

  /* ------------------------------ 审计 ------------------------------ */

  listAuditLogs(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.action) {
      clauses.push('a.action = ?');
      params.push(String(query.action));
    }
    const q = String(query.q ?? '').trim();
    if (q) {
      clauses.push(
        "(a.target LIKE ? ESCAPE '\\' OR a.detail LIKE ? ESCAPE '\\' OR a.action LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')",
      );
      params.push(likeParam(q), likeParam(q), likeParam(q), likeParam(q));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = 'FROM admin_audit_logs a LEFT JOIN admin_users u ON u.id = a.admin_id';
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT a.*, u.username AS admin_username ${from} ${where}
       ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    ).map((r) => ({ ...r, detail: parseJson(r.detail, r.detail ?? '') }));
    return paged(rows, total, p);
  }

  /* --------------------- meta-tactics-gateway 网关资产 --------------------- */

  listGatewayAssets(query: any = {}) {
    try { ensureGatewayTables(this.db); } catch { /* 老库补列失败不阻塞列表 */ }
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.kind) {
      clauses.push('kind = ?');
      params.push(String(query.kind));
    }
    if (query.status) {
      clauses.push('status = ?');
      params.push(String(query.status));
    }
    if (query.basic !== undefined && query.basic !== '') {
      clauses.push('COALESCE(basic,0) = ?');
      params.push(query.basic === true || query.basic === '1' || query.basic === 'true' ? 1 : 0);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const items = this.db.all(
      `SELECT * FROM gateway_assets ${where} ORDER BY kind, name, external_id`,
      ...params,
    ).map((r) => {
      const capabilities = parseJson(r.capabilities_json, {});
      const meta = parseJson(r.meta_json, {});
      return {
        id: r.id,
        kind: r.kind,
        // gender 顶层透出（数字人/音色男/女筛选）：capabilities 优先，meta 兜底，未标注为空串
        gender: (capabilities as any)?.gender ?? (meta as any)?.gender ?? '',
        external_id: r.external_id,
        asset_id: r.external_id,
        name: r.name,
        provider: r.provider ?? null,
        capabilities,
        status: r.status,
        stale: r.status === 'stale',
        stale_since: r.stale_since ?? null,
        multiplier: Number(r.multiplier ?? (capabilities as any)?.multiplier ?? 1) || 1,
        flagship: (Number(r.multiplier ?? 1) || 1) >= 2,
        cost_hint_fen: r.cost_hint_fen ?? null,
        basic: r.basic === 1 || (capabilities as any)?.tier === 'basic',
        preview_url: r.preview_url ?? null,
        meta,
        synced_at: r.synced_at,
      };
    });
    let syncState: any[] = [];
    try {
      syncState = this.db.all('SELECT endpoint,kind,version,generated_at,last_checked_at,last_synced_at,last_status,last_error,item_count FROM gateway_sync_state ORDER BY endpoint');
    } catch { /* 同步状态表未就绪 */ }
    const { configured } = this.gatewayConfig();
    const lastSynced = syncState.map((x) => x.last_synced_at).filter(Boolean).sort().pop() ?? null;
    return {
      configured,
      items,
      total: items.length,
      sync: {
        last_sync_at: lastSynced,
        status: configured ? (syncState.some((x) => x.last_status === 'error') ? 'error' : lastSynced ? 'synced' : 'never') : 'unconfigured',
        endpoints: syncState,
      },
    };
  }

  /**
   * 同步 meta-tactics-gateway 资产目录（真实契约）：
   * GET /v1/models、/v1/voices、/v1/digital-humans，X-API-KEY + Bearer 鉴权，
   * {items,version,generated_at} + ETag 增量（304 不更新）、消失标 stale 不删、
   * multiplier/cost_hint_fen/basic/preview/meta 落表。未配置返回明确状态不抛错。
   */
  async syncGatewayAssets(admin: AdminInfo) {
    const { baseUrl, apiKey, configured } = this.gatewayConfig();
    if (!configured) {
      const missing = [
        ...(!baseUrl ? ['gateway.base_url'] : []),
        ...(!apiKey ? ['gateway.api_key'] : []),
      ];
      this.audit(admin, 'gateway:sync', 'meta-tactics-gateway', { configured: false, missing });
      return {
        ok: false,
        configured: false,
        status: 'unconfigured',
        message: `meta-tactics-gateway 未配置（缺 ${missing.join('、')}），请在配置中心填写网关地址与密钥后重试`,
        missing,
        synced: 0,
        results: [],
      };
    }
    const { ok, synced, results } = await syncGatewayCatalog(this.db, { baseUrl, apiKey });
    // 目录有变化实时推两端刷新选择器（304 无变化不推）
    if (ok && synced > 0) this.events?.emit('catalog.updated', { scope: 'gateway' });
    const notModified = results.filter((r) => r.not_modified).length;
    const stale = results.reduce((sum, r) => sum + (r.stale_count ?? 0), 0);
    for (const r of results) {
      if (!r.ok) this.logger.warn(`gateway sync ${r.endpoint} failed: ${r.error}`);
    }
    this.audit(admin, 'gateway:sync', 'meta-tactics-gateway', {
      configured: true, ok, synced, not_modified: notModified, stale,
      results: results.map((r) => ({ endpoint: r.endpoint, ok: r.ok, count: r.count, not_modified: !!r.not_modified })),
    });
    return {
      ok,
      configured: true,
      status: ok ? (notModified === results.length ? 'not_modified' : 'synced') : 'failed',
      message: ok
        ? notModified === results.length
          ? '网关目录无变化（ETag 304），本地目录保持不变'
          : `已从 meta-tactics-gateway 同步 ${synced} 项资产${stale ? `，${stale} 项已标 stale` : ''}`
        : 'meta-tactics-gateway 目录接口全部拉取失败，详见 results',
      synced,
      not_modified: notModified,
      stale,
      results,
    };
  }

  /**
   * 成本对照：本项目收入（订单 paid 净额 = 实付 - 退款，整数分）vs
   * 网关 GET /v1/cost/internal 内部成本，按日对照毛利与成本占比。
   * 网关未配置/拉取失败时明确状态、成本列为 null（不报错、不谎报 0 成本）。
   */
  async costComparison(query: any = {}) {
    const today = todayUtc();
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(query.to ?? '')) ? String(query.to) : today;
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(query.from ?? ''))
      ? String(query.from)
      : new Date(new Date(`${to}T00:00:00Z`).getTime() - 29 * 864e5).toISOString().slice(0, 10);
    if (from > to) {
      throw new BadRequestException('from 不能晚于 to（YYYY-MM-DD）');
    }
    const revenueRows = this.db.all(
      `SELECT substr(paid_at,1,10) AS date,
              COALESCE(SUM(COALESCE(paid_fen,amount_fen,0)-COALESCE(refund_fen,0)),0) AS revenue_fen,
              COUNT(*) AS orders
       FROM orders
       WHERE status IN ('paid','partial_refunded','refunded')
         AND substr(paid_at,1,10) >= ? AND substr(paid_at,1,10) <= ?
       GROUP BY substr(paid_at,1,10)`,
      from, to,
    );
    const { baseUrl, apiKey, configured } = this.gatewayConfig();
    if (!configured) {
      const missing = [
        ...(!baseUrl ? ['gateway.base_url'] : []),
        ...(!apiKey ? ['gateway.api_key'] : []),
      ];
      return {
        configured: false,
        status: 'unconfigured',
        message: `meta-tactics-gateway 未配置（缺 ${missing.join('、')}），仅展示本项目收入，内部成本暂不可对照`,
        missing,
        generated_at: null,
        ...mergeCostRevenue(revenueRows, null, from, to),
      };
    }
    try {
      const cost = await fetchInternalCost({ baseUrl, apiKey, from, to });
      return {
        configured: true,
        status: 'ok',
        message: '内部调用网关免费，成本为网关 internal 口径，仅作运营对照',
        generated_at: cost.generated_at,
        total_cost_fen: cost.total_cost_fen,
        ...mergeCostRevenue(revenueRows, cost.items, from, to),
      };
    } catch (e: any) {
      const message = e?.name === 'AbortError' ? '网关成本接口请求超时（8s）' : String(e?.message ?? e);
      this.logger.warn(`gateway cost fetch failed: ${message}`);
      return {
        configured: true,
        status: 'error',
        message: `网关内部成本拉取失败：${message}；仅展示本项目收入`,
        generated_at: null,
        ...mergeCostRevenue(revenueRows, null, from, to),
      };
    }
  }

  listGatewayMappings() {
    try { ensureGatewayTables(this.db); } catch { /* 老库补列失败不阻塞 */ }
    return {
      items: this.db.all('SELECT * FROM gateway_scene_mappings ORDER BY scene')
        .map((r) => {
          const tier = resolveTier(this.db, r.scene, r.default_external_id);
          return {
            scene: r.scene,
            asset_kind: r.asset_kind,
            default_external_id: r.default_external_id ?? null,
            asset_id: r.default_external_id ?? null,
            allowlist: parseJson(r.allowlist_json, []),
            pricing: parseJson(r.pricing_json, {}),
            // 档位系数：tier_coefficient 为后台覆盖值（null=自动推导），
            // effective_tier_coefficient 为当前生效值（旗舰 multiplier>=2 默认 2）
            tier_coefficient: r.tier_coefficient ?? null,
            effective_tier_coefficient: tier.coefficient,
            multiplier: tier.multiplier,
            flagship: tier.flagship,
            tier_source: tier.source,
            updated_at: r.updated_at,
          };
        }),
    };
  }

  updateGatewayMapping(admin: AdminInfo, scene: string, body: any = {}) {
    try { ensureGatewayTables(this.db); } catch { /* 补列失败时下方 SQL 会明确报错 */ }
    const cleanScene = String(scene ?? '').trim();
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(cleanScene)) {
      throw new BadRequestException('scene 只能是小写字母开头的标识');
    }
    const existing = this.db.get(
      'SELECT * FROM gateway_scene_mappings WHERE scene=?', cleanScene,
    );
    const assetKind = body.asset_kind !== undefined
      ? String(body.asset_kind ?? '').trim()
      : (existing?.asset_kind ?? 'model');
    if (!['model', 'voice', 'digital_human'].includes(assetKind)) {
      throw new BadRequestException('asset_kind 只能是 model / voice / digital_human');
    }
    const allowlist = body.allowlist !== undefined
      ? body.allowlist
      : parseJson(existing?.allowlist_json, []);
    if (!Array.isArray(allowlist)) throw new BadRequestException('allowlist 必须是数组');
    const pricing = body.pricing !== undefined
      ? body.pricing
      : parseJson(existing?.pricing_json, {});
    if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) {
      throw new BadRequestException('pricing 必须是对象');
    }
    // 兼容后台旧字段 asset_id
    const rawDefaultId = body.default_external_id !== undefined ? body.default_external_id : body.asset_id;
    const defaultId = rawDefaultId !== undefined
      ? (rawDefaultId === null || rawDefaultId === '' ? null : String(rawDefaultId))
      : (existing?.default_external_id ?? null);
    // 档位系数：null/'' 清除覆盖回自动推导；数字须在 (0, 10]
    let tierCoefficient: number | null = existing?.tier_coefficient ?? null;
    if (body.tier_coefficient !== undefined) {
      if (body.tier_coefficient === null || body.tier_coefficient === '') {
        tierCoefficient = null;
      } else {
        const n = Number(body.tier_coefficient);
        if (!Number.isFinite(n) || n <= 0 || n > 10) {
          throw new BadRequestException('tier_coefficient 必须是 (0, 10] 的数字，或 null 清除覆盖');
        }
        tierCoefficient = n;
      }
    }
    this.db.run(
      `INSERT INTO gateway_scene_mappings (scene,asset_kind,default_external_id,allowlist_json,pricing_json,updated_at,tier_coefficient)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(scene) DO UPDATE SET
         asset_kind=excluded.asset_kind,
         default_external_id=excluded.default_external_id,
         allowlist_json=excluded.allowlist_json,
         pricing_json=excluded.pricing_json,
         updated_at=excluded.updated_at,
         tier_coefficient=excluded.tier_coefficient`,
      cleanScene, assetKind, defaultId,
      JSON.stringify(allowlist), JSON.stringify(pricing), now(), tierCoefficient,
    );
    this.audit(admin, 'gateway:mapping_update', cleanScene, {
      asset_kind: assetKind, default_external_id: defaultId, tier_coefficient: tierCoefficient,
    });
    return {
      ok: true,
      mapping: this.listGatewayMappings().items.find((m) => m.scene === cleanScene),
    };
  }

  /* ------------------------------ 用户资产 ------------------------------ */

  listUserAssets(query: any = {}) {
    const p = pageParams(query);
    const clauses: string[] = [];
    const params: any[] = [];
    if (query.status) {
      clauses.push('a.status = ?');
      params.push(String(query.status));
    }
    if (query.kind) {
      clauses.push('a.kind = ?');
      params.push(String(query.kind));
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const from = 'FROM user_assets a LEFT JOIN users u ON u.id = a.owner_id';
    const total = this.db.get(`SELECT COUNT(*) AS n ${from} ${where}`, ...params)?.n ?? 0;
    const rows = this.db.all(
      `SELECT a.*, u.email AS owner_email ${from} ${where}
       ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      ...params, p.page_size, p.offset,
    ).map((r) => ({
      id: r.id,
      owner_id: r.owner_id,
      owner_email: maskEmail(r.owner_email),
      kind: r.kind,
      name: r.name,
      file_refs: parseJson(r.file_refs_json, []),
      status: r.status,
      consent: parseJson(r.consent_json, {}),
      review: parseJson(r.review_json, {}),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
    return paged(rows, total, p);
  }

  reviewUserAsset(admin: AdminInfo, id: string, body: any = {}) {
    const row = this.db.get('SELECT * FROM user_assets WHERE id=?', id);
    if (!row) throw new NotFoundException('用户资产不存在');
    const action = String(body.action ?? '').trim();
    const statusByAction: Record<string, string> = {
      approve: 'approved',
      reject: 'rejected',
      disable: 'disabled',
    };
    const status = statusByAction[action];
    if (!status) {
      throw new BadRequestException('action 只能是 approve / reject / disable');
    }
    const review = {
      ...parseJson(row.review_json, {}),
      action,
      reason: body.reason ?? '',
      reviewed_by: admin.username,
      reviewed_at: now(),
    };
    this.db.run(
      'UPDATE user_assets SET status=?, review_json=?, updated_at=? WHERE id=?',
      status, JSON.stringify(review), now(), id,
    );
    this.audit(admin, 'assets:review', id, {
      action, status, owner_id: row.owner_id, reason: body.reason ?? '',
    });
    return { ok: true, id, status, review };
  }

  /* ------------------------------ 支付自检 ------------------------------ */

  /**
   * 支付渠道配置自检（只读，不下单不扣款）：必填项完整性、渠道启用、
   * 回调地址格式逐项返回。敏感值只报是否已填，永不回明文/掩码外信息。
   */
  paymentSelfCheck(admin: AdminInfo, body: any = {}) {
    const channel = String(body.channel ?? '').trim();
    if (channel !== 'mock' && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(channel)) {
      throw new BadRequestException('channel 须为渠道 channel_type（字母/数字/下划线/连字符）或 mock');
    }
    const checks: Array<{ key: string; label: string; ok: boolean; detail: string }> = [];
    // 渠道参数读专用表优先、旧配置中心键双读回落（与下单适配器同口径）；
    // 通用项（mock/site.domain）仍走配置中心
    const getString = (key: string) => {
      try {
        return (this.paymentChannels?.getString(key) ?? this.config?.getString(key) ?? '').trim();
      } catch {
        return '';
      }
    };
    const getBool = (key: string) => {
      try {
        return this.paymentChannels?.getBool(key) ?? this.config?.getBool(key) ?? false;
      } catch {
        return false;
      }
    };
    const general = (() => {
      try { return this.paymentChannels?.generalSettings(); } catch { return undefined; }
    })();
    const mockWarning = general?.payment_mock_warning ?? null;
    if (channel === 'mock') {
      const enabled = general?.payment_mock_enabled
        ?? (process.env.NODE_ENV !== 'production' && getBool('payment_mock_enabled'));
      checks.push({
        key: 'payment_mock_enabled', label: '模拟支付（仅开发联调）',
        ok: enabled && !mockWarning,
        detail: mockWarning
          ?? (enabled ? '已开启（开发模拟，不产生真实扣款、不计邀请分佣）' : '未开启'),
      });
    } else {
      const paymentEnabled = general?.payment_enabled ?? getBool('payment_enabled');
      checks.push({
        key: 'payment_enabled', label: '启用真实支付', ok: paymentEnabled,
        detail: paymentEnabled
          ? '真实支付总开关已开启'
          : '真实支付总开关已关闭：真实渠道不可新下单（已支付履约/退款不受影响）',
      });
      if (mockWarning) {
        checks.push({
          key: 'payment_mock_enabled', label: '模拟支付（仅开发联调）', ok: false,
          detail: mockWarning,
        });
      }
      const state = this.paymentChannels?.getChannel(channel) ?? null;
      checks.push({
        key: `channels.${channel}`, label: '渠道配置行', ok: !!state,
        detail: state ? '专用表已有该渠道' : '专用表无此渠道，请先在支付配置新增',
      });
      const supported = isAdapterSupported(channel);
      checks.push({
        key: `channels.${channel}.adapter`, label: '运行时适配器', ok: supported,
        detail: supported ? '已有适配器实现' : '无适配器：仅维护配置，不可下单、不展示',
      });
      const checkoutDef = checkoutKindDef(channel, state?.row.checkout_kind);
      if (supported) {
        checks.push({
          key: `channels.${channel}.checkout`, label: '结算方式',
          ok: !!checkoutDef?.supported,
          detail: checkoutDef
            ? checkoutDef.supported
              ? `${checkoutDef.label}已接通，收银台${checkoutDef.mode === 'qr' ? '展示二维码' : '跳转支付页面'}`
              : `${checkoutDef.label}暂未接通，不可下单：${checkoutDef.scene_note}`
            : '结算方式与渠道不匹配，请在支付配置重新选择',
        });
      }
      const enabled = getBool(`payment.${channel}.enabled`);
      checks.push({
        key: `payment.${channel}.enabled`, label: '渠道启用', ok: enabled,
        detail: enabled ? '已启用' : '未启用，下单页不展示该渠道',
      });
      for (const schema of CONFIG_SCHEMAS) {
        if (schema.component !== `payment.${channel}`) continue;
        // 必填随结算方式变（如手机网站同步返回必填、当面付不要求）
        const field = schema.key.split('.').slice(2).join('.');
        const required = checkoutDef ? checkoutDef.required_fields.includes(field) : !!schema.required;
        if (!required) continue;
        const value = getString(schema.key);
        checks.push({
          key: schema.key, label: schema.label, ok: !!value,
          detail: value ? '已填写' : '未填写（必填）',
        });
      }
      const notifyUrl = getString(`payment.${channel}.notify_url`);
      if (notifyUrl) {
        let urlOk = false;
        let detail = '';
        try {
          const url = new URL(notifyUrl);
          urlOk = url.protocol === 'https:';
          detail = urlOk
            ? (url.pathname.includes(`/api/payments/${channel}/notify`)
              ? 'HTTPS 且路径指向本系统回调'
              : `HTTPS，但路径未包含 /api/payments/${channel}/notify，请确认`)
            : '回调地址必须是公网 HTTPS';
          if (urlOk && !url.pathname.includes(`/api/payments/${channel}/notify`)) {
            urlOk = false;
          }
        } catch {
          detail = '不是合法 URL';
        }
        checks.push({
          key: `payment.${channel}.notify_url:format`, label: '回调地址格式',
          ok: urlOk, detail,
        });
      }
      if (channel === 'wechat') {
        const apiV3Key = getString('payment.wechat.api_v3_key');
        if (apiV3Key) {
          checks.push({
            key: 'payment.wechat.api_v3_key:length', label: 'APIv3 密钥长度',
            ok: Buffer.byteLength(apiV3Key, 'utf8') === 32,
            detail: Buffer.byteLength(apiV3Key, 'utf8') === 32
              ? '32 字节，符合要求'
              : '须为 32 字节',
          });
        }
      }
      const privateKey = getString(`payment.${channel}.private_key`);
      if (privateKey) {
        const looksPem = privateKey.includes('PRIVATE KEY') || privateKey.length > 200;
        checks.push({
          key: `payment.${channel}.private_key:format`, label: '私钥格式',
          ok: looksPem,
          detail: looksPem ? '形似 PEM/长 base64 私钥' : '长度过短，疑似未填完整私钥',
        });
      }
    }
    const siteDomain = getString('site.domain');
    let domainOk = false;
    try {
      domainOk = !!new URL(siteDomain).host;
    } catch { /* 非法域名 */ }
    checks.push({
      key: 'site.domain', label: '站点域名', ok: domainOk,
      detail: domainOk ? siteDomain : '未配置合法站点域名',
    });
    const ok = checks.every((c) => c.ok);
    this.audit(admin, 'payment:self_check', channel, {
      ok, failed: checks.filter((c) => !c.ok).map((c) => c.key),
    });
    return {
      ok,
      channel,
      checks,
      note: '配置自检只校验完整性与格式，未真实下单、未扣款；商户参数正确性需联调验证',
    };
  }
}
