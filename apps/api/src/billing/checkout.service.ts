import { HttpException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  CASHIER_CONTRACT_VERSION,
  PAY_SCHEMA_SQL,
  buildLedgerEntry,
  evaluateMockGate,
  generateMockConfirmToken,
  generatePaymentNo,
  hashEntryToken,
  isProductionEnv,
  verifyTokenHash,
  type LedgerEntryType,
  type LedgerSource,
} from 'meta-payment-core';
import {
  CashierError,
  entrySourceLabel,
  type CashierErrorCode,
  type Channel,
  type ChannelOption,
  type CloseResponse,
  type ConfirmResponse,
  type OrderResponse,
  type PendingOrderSummary,
  type QuoteResponse,
} from '@meta/payment-client';
import { StorageService } from '../storage/storage.service';
import { BillingService } from './billing.service';
import { PaymentService } from '../payment/payment.service';
import { CheckoutEntryService } from '../payment/checkout-entry.service';

/**
 * 元弈梦媒收银台适配器（契约 1.2 P2）：quote / confirm / get_order / close_order。
 *
 * - 路径 /api/billing/checkout/*（创作扣分 /billing/quote 同名不同义，不复用）；
 * - product_sku 会员/积分包、resume_order 继续支付；后端定价不信前端，
 *   前端只传 intent_type + entry_token + sku，entry_source 后端派生；
 * - quote 只报价不建单，confirm 才建业务订单 + 支付尝试（pay_payments），
 *   渠道订单号用 payment_no，回调/查单按 payment_no 反查业务订单履约；
 * - 模拟支付两阶段：confirm 建单 pending + mock_confirm_token，
 *   用户点「确认模拟支付」走 mock-confirm 才履约（真开通、不计收入/不分佣）；
 * - 真实渠道未开通/开关关闭时渠道 available=false 明示原因，
 *   confirm 再次校验拒绝，不建垃圾单、不假下单；
 * - 字段全下划线，错误走契约错误码，幂等作用域 app+user+action+key。
 */

const APP_CODE = 'metadream' as const;
const uid = () => randomUUID().replace(/-/g, '');
const nowIso = () => new Date().toISOString();

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function requestHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);
  private tablesReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
    private readonly payment: PaymentService,
    private readonly entry: CheckoutEntryService,
  ) {}

  /* ---------------- 基础设施 ---------------- */

  private fail(
    code: CashierErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ): never {
    const err = new CashierError(code, message, details);
    throw new HttpException(err.toBody(), err.http);
  }

  private ensureTables(): void {
    if (this.tablesReady) return;
    this.db.exec(PAY_SCHEMA_SQL);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS checkout_quotes (
        quote_id TEXT PRIMARY KEY,
        app_code TEXT NOT NULL,
        user_id TEXT NOT NULL,
        intent_type TEXT NOT NULL,
        sku TEXT,
        quantity INTEGER NOT NULL DEFAULT 1,
        entry_source TEXT NOT NULL DEFAULT 'unknown',
        acquisition_source TEXT NOT NULL DEFAULT 'unknown',
        subject TEXT NOT NULL,
        description TEXT,
        amount_fen INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CNY',
        snapshot_json TEXT NOT NULL DEFAULT '{}',
        snapshot_hash TEXT,
        already_owned INTEGER NOT NULL DEFAULT 0,
        pending_biz_order_no TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_checkout_quotes_user
        ON checkout_quotes (user_id, created_at);
      CREATE TABLE IF NOT EXISTS checkout_idempotency (
        app_code TEXT NOT NULL,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        response_json TEXT,
        biz_order_no TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (app_code, user_id, action, idempotency_key)
      );
    `);
    // 存量表加法迁移：只加列，不删历史字段
    this.addColumns('orders', {
      app_code: "TEXT DEFAULT 'metadream'",
      intent_type: "TEXT DEFAULT 'product_sku'",
      entry_source: "TEXT DEFAULT 'unknown'",
      acquisition_source: "TEXT DEFAULT 'unknown'",
      checkout_kind: 'TEXT',
      presentation: 'TEXT',
      payment_no: 'TEXT',
      snapshot_version: 'INTEGER DEFAULT 2',
    });
    this.addColumns('pay_payments', {
      checkout_kind: 'TEXT',
      presentation: 'TEXT',
      intent_type: 'TEXT',
      entry_source: "TEXT DEFAULT 'unknown'",
      acquisition_source: "TEXT DEFAULT 'unknown'",
      currency: "TEXT DEFAULT 'CNY'",
      mock_confirm_token_hash: 'TEXT',
      pay_params_json: 'TEXT',
      channel_error_code: 'TEXT',
    });
    this.tablesReady = true;
  }

  private addColumns(table: string, columns: Record<string, string>): void {
    try {
      const existing = new Set(
        this.db.all(`PRAGMA table_info(${table})`).map((row: any) => row.name),
      );
      for (const [name, def] of Object.entries(columns)) {
        if (!existing.has(name)) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
        }
      }
    } catch (e) {
      this.logger.warn(`[checkout] ${table} 加列失败：${(e as Error).message}`);
    }
  }

  private assertCashierEnabled(): void {
    if (!this.payment.cashierEnabled()) {
      this.fail('CASHIER_DISABLED', '收银台入口未开启，请稍后再试或联系管理员');
    }
  }

  private assertVersion(body: any): void {
    const version = String(body?.contract_version ?? '');
    if (version && Number(version.split('.')[0]) !== 1) {
      this.fail('CONTRACT_VERSION_UNSUPPORTED', '契约版本不支持，请刷新页面后重试');
    }
  }

  private idempotencyRow(userId: string, action: string, key: string): any | null {
    if (!key) return null;
    return (
      this.db.get(
        `SELECT * FROM checkout_idempotency
          WHERE app_code=? AND user_id=? AND action=? AND idempotency_key=?`,
        APP_CODE,
        userId,
        action,
        key,
      ) ?? null
    );
  }

  /** 同键同请求返回既有响应；同键不同请求冲突；无记录返回 null */
  private idempotentReplay(
    userId: string,
    action: string,
    key: string,
    request: unknown,
  ): any | null {
    const row = this.idempotencyRow(userId, action, key);
    if (!row) return null;
    if (row.request_hash !== requestHash(request)) {
      this.fail('IDEMPOTENCY_CONFLICT', '同一幂等键请求内容不同，请刷新后重试');
    }
    return row.response_json ? JSON.parse(row.response_json) : null;
  }

  private storeIdempotency(
    userId: string,
    action: string,
    key: string,
    request: unknown,
    response: unknown | null,
    bizOrderNo?: string | null,
  ): void {
    if (!key) return;
    this.db.run(
      `INSERT INTO checkout_idempotency
         (app_code,user_id,action,idempotency_key,request_hash,response_json,biz_order_no,created_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(app_code,user_id,action,idempotency_key) DO UPDATE SET
         response_json=COALESCE(excluded.response_json, checkout_idempotency.response_json),
         biz_order_no=COALESCE(excluded.biz_order_no, checkout_idempotency.biz_order_no)`,
      APP_CODE,
      userId,
      action,
      key,
      requestHash(request),
      response ? JSON.stringify(response) : null,
      bizOrderNo ?? null,
      nowIso(),
    );
  }

  private insertLedger(input: {
    entry_type: LedgerEntryType;
    order: any;
    payment_no: string;
    channel: string;
    checkout_kind: string;
    presentation: string;
    amount_fen: number;
    status_before: string;
    status_after: string;
    source: LedgerSource;
    channel_trade_no?: string | null;
    remark?: string | null;
  }): void {
    try {
      const entry = buildLedgerEntry({
        ledger_entry_id: `LE${uid().slice(0, 24).toUpperCase()}`,
        app_code: APP_CODE,
        biz_order_no: input.order.order_no ?? input.order.id,
        payment_no: input.payment_no,
        entry_type: input.entry_type,
        amount_fen: input.amount_fen,
        channel: input.channel as Channel,
        checkout_kind: input.checkout_kind,
        presentation: input.presentation,
        channel_trade_no: input.channel_trade_no ?? null,
        status_before: input.status_before,
        status_after: input.status_after,
        source: input.source,
        remark: input.remark ?? null,
      });
      this.db.run(
        `INSERT INTO pay_ledger_entries
           (ledger_entry_id,app_code,biz_order_no,payment_no,refund_no,entry_type,direction,
            amount_fen,fee_amount_fen,currency,channel,checkout_kind,presentation,
            channel_trade_no,status_before,status_after,source,request_id,operator,
            occurred_at,recorded_at,remark,reversal_of)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        entry.ledger_entry_id,
        entry.app_code,
        entry.biz_order_no,
        entry.payment_no,
        entry.refund_no,
        entry.entry_type,
        entry.direction,
        entry.amount_fen,
        entry.fee_amount_fen,
        entry.currency,
        entry.channel,
        entry.checkout_kind,
        entry.presentation,
        entry.channel_trade_no,
        entry.status_before,
        entry.status_after,
        entry.source,
        entry.request_id,
        entry.operator,
        entry.occurred_at,
        entry.recorded_at,
        entry.remark,
        entry.reversal_of,
      );
    } catch (e) {
      // 流水唯一约束挡重复入账属预期；其它失败只告警不阻断支付主流程
      this.logger.warn(`[checkout] 流水落账跳过：${(e as Error).message}`);
    }
  }

  private parseSnapshot(order: any): any {
    try {
      return JSON.parse(order?.snapshot_json || '{}');
    } catch {
      return {};
    }
  }

  private orderByBizNo(bizOrderNo: string): any | null {
    return (
      this.db.get('SELECT * FROM orders WHERE order_no = ? OR id = ?', bizOrderNo, bizOrderNo) ??
      null
    );
  }

  private ownedOrder(userId: string, bizOrderNo: string): any {
    const order = this.orderByBizNo(String(bizOrderNo ?? ''));
    // 跨用户统一 ORDER_NOT_FOUND，不泄露订单存在性
    if (!order || order.user_id !== userId) {
      this.fail('ORDER_NOT_FOUND', '订单不存在');
    }
    return order;
  }

  private pendingSummary(order: any): PendingOrderSummary {
    const snapshot = this.parseSnapshot(order);
    return {
      biz_order_no: order.order_no ?? order.id,
      intent_type: (order.intent_type ?? 'product_sku') as QuoteResponse['intent_type'],
      subject: snapshot.label ?? order.sku,
      amount_fen: order.payable_fen ?? order.amount_fen,
      currency: 'CNY',
      status: this.mapStatus(order.status),
      channel: (order.channel ?? null) as PendingOrderSummary['channel'],
      checkout_kind: (order.checkout_kind ?? null) as PendingOrderSummary['checkout_kind'],
      presentation: (order.presentation ?? null) as PendingOrderSummary['presentation'],
      expires_at: order.expires_at ?? null,
    };
  }

  private mapStatus(status: string): OrderResponse['status'] {
    if (status === 'partial_refunded') return 'partially_refunded';
    if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
      return 'closed';
    }
    return status as OrderResponse['status'];
  }

  private latestAttempt(bizOrderNo: string): any | null {
    try {
      return (
        this.db.get(
          `SELECT * FROM pay_payments WHERE app_code=? AND biz_order_no=?
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          APP_CODE,
          bizOrderNo,
        ) ?? null
      );
    } catch {
      return null;
    }
  }

  /* ---------------- Quote：只报价，不建单 ---------------- */

  quote(userId: string, body: any): QuoteResponse {
    this.ensureTables();
    this.assertVersion(body);
    this.assertCashierEnabled();
    const intent = body?.intent ?? {};
    const idempotencyKey = String(body?.idempotency_key ?? '').trim();
    if (!idempotencyKey) this.fail('REQUEST_INVALID', '缺少 idempotency_key');
    const replay = this.idempotentReplay(userId, 'quote', idempotencyKey, body);
    if (replay) return replay;

    if (intent.entry_source !== undefined || body?.entry_source !== undefined) {
      // 前端自报来源永不作判定：忽略并记审计
      this.logger.warn('[checkout] 前端传入 entry_source 已忽略（来源只由 entry_token 派生）');
    }

    let response: QuoteResponse;
    if (intent.intent_type === 'resume_order') {
      response = this.quoteResume(userId, intent);
    } else if (intent.intent_type === 'product_sku') {
      response = this.quoteProduct(userId, intent);
    } else if (
      ['balance_topup', 'paid_collection', 'paid_post'].includes(intent.intent_type)
    ) {
      this.fail('INTENT_NOT_SUPPORTED', '当前项目不支持该购买类型');
    } else {
      this.fail('INTENT_INVALID', '购买意图不合法');
    }
    this.storeIdempotency(userId, 'quote', idempotencyKey, body, response);
    return response;
  }

  private quoteProduct(userId: string, intent: any): QuoteResponse {
    const sku = String(intent.sku ?? '').trim();
    if (!sku) this.fail('INTENT_INVALID', '缺少商品标识');
    const quantity = intent.quantity === undefined ? 1 : Number(intent.quantity);
    if (quantity !== 1) {
      this.fail('INTENT_INVALID', '该商品不支持购买数量');
    }
    const product = this.db.get(
      'SELECT * FROM products WHERE sku = ? AND enabled = 1',
      sku,
    );
    if (!product) this.fail('PRODUCT_NOT_FOUND', '商品不存在或已下架');

    const derived = this.entry.derive(intent.entry_token, {
      intent_type: 'product_sku',
      subject_type: 'sku',
      subject_id: sku,
      user_id: userId,
    });

    this.billing.expireStaleOrders(userId);
    const pending = this.db.get(
      `SELECT * FROM orders
        WHERE user_id=? AND sku=? AND status='pending'
          AND (expires_at IS NULL OR expires_at > ?)
        ORDER BY created_at DESC LIMIT 1`,
      userId,
      sku,
      nowIso(),
    );

    const amountFen = Number(product.amount_fen);
    const description =
      product.kind === 'membership'
        ? `到账 ${product.credits} 积分 · 会员有效期 ${product.days} 天`
        : `到账 ${product.credits} 积分`;
    const quoteId = `q_${uid()}`;
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const snapshot = {
      sku: product.sku,
      kind: product.kind,
      label: product.label,
      amount_fen: amountFen,
      credits: product.credits,
      days: product.days,
      quantity: 1,
      snapshot_version: 2,
    };
    this.db.run(
      `INSERT INTO checkout_quotes
         (quote_id,app_code,user_id,intent_type,sku,quantity,entry_source,acquisition_source,
          subject,description,amount_fen,currency,snapshot_json,snapshot_hash,already_owned,
          pending_biz_order_no,expires_at,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      quoteId,
      APP_CODE,
      userId,
      'product_sku',
      sku,
      1,
      derived.entry_source,
      'unknown',
      product.label,
      description,
      amountFen,
      'CNY',
      JSON.stringify(snapshot),
      requestHash(snapshot),
      0,
      pending ? pending.order_no ?? pending.id : null,
      expiresAt,
      nowIso(),
    );

    return {
      contract_version: CASHIER_CONTRACT_VERSION,
      quote_id: quoteId,
      app_code: APP_CODE,
      intent_type: 'product_sku',
      entry_source: derived.entry_source,
      entry_source_label: entrySourceLabel(APP_CODE, derived.entry_source),
      subject: product.label,
      description,
      amount_fen: amountFen,
      currency: 'CNY',
      lines: [{ label: product.label, amount_fen: amountFen }],
      // 会员续费/积分复购可重复购买，梦媒不设 already_owned 拦截
      already_owned: false,
      expires_at: expiresAt,
      channels: this.payment.checkoutChannels(),
      pending_order: pending ? this.pendingSummary(pending) : null,
      resume_order: null,
    };
  }

  private quoteResume(userId: string, intent: any): QuoteResponse {
    const bizOrderNo = String(intent.biz_order_no ?? '').trim();
    if (!bizOrderNo) this.fail('INTENT_INVALID', '缺少订单号');
    this.billing.expireStaleOrders(userId);
    const order = this.ownedOrder(userId, bizOrderNo);
    this.assertResumable(order);
    const snapshot = this.parseSnapshot(order);
    const quoteId = `q_${uid()}`;
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const amountFen = order.payable_fen ?? order.amount_fen;
    this.db.run(
      `INSERT INTO checkout_quotes
         (quote_id,app_code,user_id,intent_type,sku,quantity,entry_source,acquisition_source,
          subject,description,amount_fen,currency,snapshot_json,snapshot_hash,already_owned,
          pending_biz_order_no,expires_at,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      quoteId,
      APP_CODE,
      userId,
      'resume_order',
      order.sku,
      1,
      order.entry_source ?? 'unknown',
      order.acquisition_source ?? 'unknown',
      snapshot.label ?? order.sku,
      '继续支付未完成订单',
      amountFen,
      'CNY',
      JSON.stringify(snapshot),
      requestHash(snapshot),
      0,
      order.order_no ?? order.id,
      expiresAt,
      nowIso(),
    );
    return {
      contract_version: CASHIER_CONTRACT_VERSION,
      quote_id: quoteId,
      app_code: APP_CODE,
      intent_type: 'resume_order',
      entry_source: order.entry_source ?? 'unknown',
      entry_source_label: entrySourceLabel(APP_CODE, order.entry_source ?? 'unknown'),
      subject: snapshot.label ?? order.sku,
      description: '继续支付未完成订单',
      amount_fen: amountFen,
      currency: 'CNY',
      lines: [{ label: snapshot.label ?? order.sku, amount_fen: amountFen }],
      already_owned: false,
      expires_at: expiresAt,
      channels: this.payment.checkoutChannels(),
      pending_order: null,
      resume_order: this.pendingSummary(order),
    };
  }

  private assertResumable(order: any): void {
    const status = this.mapStatus(order.status);
    if (status === 'paid') this.fail('ORDER_ALREADY_PAID', '订单已支付，无需重复付款');
    if (status === 'expired') this.fail('ORDER_EXPIRED', '订单已过期，未扣款，请重新下单');
    if (status !== 'pending') this.fail('ORDER_CLOSED', '订单已关闭，请重新下单');
    if (order.expires_at && new Date(order.expires_at).getTime() <= Date.now()) {
      this.fail('ORDER_EXPIRED', '订单已过期，未扣款，请重新下单');
    }
  }

  /* ---------------- Confirm：建单 + 支付尝试 ---------------- */

  async confirm(userId: string, body: any): Promise<ConfirmResponse> {
    this.ensureTables();
    this.assertVersion(body);
    this.assertCashierEnabled();
    const quoteId = String(body?.quote_id ?? '').trim();
    const bizOrderNo = String(body?.biz_order_no ?? '').trim();
    const channel = String(body?.channel ?? '').trim() as Channel;
    const idempotencyKey = String(body?.idempotency_key ?? '').trim();
    if (!idempotencyKey) this.fail('REQUEST_INVALID', '缺少 idempotency_key');
    if ((quoteId && bizOrderNo) || (!quoteId && !bizOrderNo)) {
      this.fail('REQUEST_INVALID', 'quote_id 与 biz_order_no 必须二选一');
    }
    if (!['wechat', 'alipay', 'mock'].includes(channel)) {
      this.fail('CHANNEL_NOT_SUPPORTED', '不支持该支付渠道');
    }
    const replay = this.idempotentReplay(userId, 'confirm', idempotencyKey, body);
    if (replay) return replay;

    // 渠道可用性先校验：不可用不建垃圾单、不生成假二维码
    const option = this.assertChannelAvailable(channel);

    let order: any;
    let entrySource = 'unknown';
    let acquisitionSource = 'unknown';
    let intentType = 'product_sku';

    if (bizOrderNo) {
      this.billing.expireStaleOrders(userId);
      order = this.ownedOrder(userId, bizOrderNo);
      this.assertResumable(order);
      entrySource = order.entry_source ?? 'unknown';
      acquisitionSource = order.acquisition_source ?? 'unknown';
      intentType = order.intent_type ?? 'product_sku';
    } else {
      const quote = this.db.get(
        'SELECT * FROM checkout_quotes WHERE quote_id = ?',
        quoteId,
      );
      if (!quote || quote.user_id !== userId || quote.app_code !== APP_CODE) {
        this.fail('QUOTE_MISMATCH', '报价不存在或不属于当前用户，请重新报价');
      }
      if (new Date(quote.expires_at).getTime() <= Date.now()) {
        this.fail('QUOTE_EXPIRED', '报价已过期，请重新确认金额');
      }
      if (quote.already_owned) this.fail('ALREADY_OWNED', '已拥有该权益，无需重复购买');
      entrySource = quote.entry_source ?? 'unknown';
      acquisitionSource = quote.acquisition_source ?? 'unknown';
      intentType = quote.intent_type;

      if (intentType === 'resume_order') {
        // resume quote 绑定原订单（pending_biz_order_no 列），确认复用原单不重定价
        order = this.ownedOrder(userId, quote.pending_biz_order_no);
        this.assertResumable(order);
      } else {

      // 同一 confirm 幂等键已建单（渠道失败重试）：复用原订单不重复建单
      const idemRow = this.idempotencyRow(userId, 'confirm', idempotencyKey);
      if (idemRow?.biz_order_no) {
        order = this.ownedOrder(userId, idemRow.biz_order_no);
        if (this.mapStatus(order.status) === 'paid') {
          return this.confirmResponse(order, this.latestAttempt(order.order_no ?? order.id), option, null);
        }
        this.assertResumable(order);
      } else {
        this.billing.expireStaleOrders(userId);
        const pending = this.db.get(
          `SELECT * FROM orders
            WHERE user_id=? AND sku=? AND status='pending'
              AND (expires_at IS NULL OR expires_at > ?)
            ORDER BY created_at DESC LIMIT 1`,
          userId,
          quote.sku,
          nowIso(),
        );
        if (pending) {
          this.fail('PENDING_ORDER_EXISTS', '已有待支付订单，请先继续支付或取消后再下单', {
            pending_order: this.pendingSummary(pending) as unknown as Record<string, unknown>,
          });
        }
        // 后端定价：金额取商品表并锁定快照，前端报价只核对不作支付依据
        const created = this.billing.createOrder(userId, {
          sku: quote.sku,
          idempotency_key: idempotencyKey,
        });
        if (created.amount !== quote.amount_fen) {
          this.fail('QUOTE_MISMATCH', '商品价格已变化，请重新报价确认');
        }
        order = this.orderByBizNo(created.order_no);
      }
      }
    }

    const bizNo = order.order_no ?? order.id;
    // 先落幂等关联：渠道下单失败后同键重试复用同一业务订单
    this.storeIdempotency(userId, 'confirm', idempotencyKey, body, null, bizNo);

    // 同渠道已有 pending 尝试且参数有效：直接回既有参数（防重复下单）
    const existingAttempt = this.latestAttempt(bizNo);
    if (
      existingAttempt &&
      existingAttempt.status === 'pending' &&
      existingAttempt.channel === channel &&
      (channel === 'mock' || existingAttempt.pay_params_json)
    ) {
      const response = await this.attemptResponse(order, existingAttempt, option);
      if (channel !== 'mock') {
        this.storeIdempotency(userId, 'confirm', idempotencyKey, body, response, bizNo);
      }
      return response;
    }

    // 换渠道/参数失效：旧 pending 尝试关闭，新建 payment_no
    if (existingAttempt && existingAttempt.status === 'pending') {
      this.db.run(
        "UPDATE pay_payments SET status='closed', updated_at=? WHERE payment_no=?",
        nowIso(),
        existingAttempt.payment_no,
      );
      this.insertLedger({
        entry_type: 'payment_closed',
        order,
        payment_no: existingAttempt.payment_no,
        channel: existingAttempt.channel,
        checkout_kind: existingAttempt.checkout_kind ?? '',
        presentation: existingAttempt.presentation ?? '',
        amount_fen: 0,
        status_before: 'pending',
        status_after: 'closed',
        source: 'system',
        remark: '换渠道或支付参数失效，旧支付尝试关闭',
      });
    }

    const attemptCount = Number(
      this.db.get(
        'SELECT COUNT(*) AS n FROM pay_payments WHERE app_code=? AND biz_order_no=?',
        APP_CODE,
        bizNo,
      )?.n ?? 0,
    );
    const paymentNo = generatePaymentNo(APP_CODE);
    const snapshot = {
      ...this.parseSnapshot(order),
      snapshot_version: 2,
      app_code: APP_CODE,
      intent_type: intentType,
      entry_source: entrySource,
      acquisition_source: acquisitionSource,
      quote_id: quoteId || null,
    };
    this.db.run(
      `UPDATE orders SET app_code=?, intent_type=?, entry_source=?, acquisition_source=?,
         channel=?, checkout_kind=?, presentation=?, payment_no=?, snapshot_version=?,
         snapshot_json=? WHERE id=?`,
      APP_CODE,
      intentType,
      entrySource,
      acquisitionSource,
      channel,
      option.checkout_kind,
      option.presentation,
      paymentNo,
      2,
      JSON.stringify(snapshot),
      order.id,
    );
    order = this.orderByBizNo(bizNo);

    this.db.run(
      `INSERT INTO pay_payments
         (payment_no,app_code,biz_order_no,channel,amount_fen,paid_amount_fen,status,
          channel_trade_no,subject,snapshot_hash,idempotency_key,expire_at,paid_at,
          created_at,updated_at,checkout_kind,presentation,intent_type,entry_source,
          acquisition_source,currency)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      paymentNo,
      APP_CODE,
      bizNo,
      channel,
      order.payable_fen ?? order.amount_fen,
      null,
      'pending',
      null,
      snapshot.label ?? order.sku,
      requestHash(snapshot),
      `${bizNo}:${channel}:${attemptCount + 1}`,
      order.expires_at ?? null,
      null,
      nowIso(),
      nowIso(),
      option.checkout_kind,
      option.presentation,
      intentType,
      entrySource,
      acquisitionSource,
      'CNY',
    );
    this.insertLedger({
      entry_type: 'payment_created',
      order,
      payment_no: paymentNo,
      channel,
      checkout_kind: option.checkout_kind,
      presentation: option.presentation,
      amount_fen: 0,
      status_before: 'pending',
      status_after: 'pending',
      source: channel === 'mock' ? 'mock' : 'system',
      remark: channel === 'mock' ? '模拟支付单创建（不计收入）' : null,
    });

    if (channel === 'mock') {
      const attempt = this.latestAttempt(bizNo);
      const response = await this.attemptResponse(order, attempt, option);
      // mock token 明文不落幂等响应；同键重试走既有尝试轮换 token
      return response;
    }

    // 真实渠道：复用既有 payOrder 下单，渠道订单号用 payment_no，
    // 透传 attach/passback_params 只放 payment_no（适配器内保证）
    try {
      const pay = await this.billing.payOrder(
        userId,
        order.id,
        { channel },
        { channel_order_no: paymentNo },
      );
      const payParams =
        option.presentation === 'qr_code'
          ? { code_url: pay.code_url }
          : { redirect_url: pay.redirect_url };
      if (
        (option.presentation === 'qr_code' && !pay.code_url) ||
        (option.presentation === 'redirect' && !pay.redirect_url)
      ) {
        throw new Error('渠道未返回支付参数');
      }
      this.db.run(
        'UPDATE pay_payments SET pay_params_json=?, updated_at=? WHERE payment_no=?',
        JSON.stringify(payParams),
        nowIso(),
        paymentNo,
      );
      const attempt = this.latestAttempt(bizNo);
      const response = this.confirmResponse(order, attempt, option, payParams);
      this.storeIdempotency(userId, 'confirm', idempotencyKey, body, response, bizNo);
      return response;
    } catch (e) {
      const message = String((e as Error).message ?? '渠道下单失败').replace(
        /^\[(wechat|alipay|payment)\]\s*/,
        '',
      );
      this.db.run(
        "UPDATE pay_payments SET status='failed', channel_error_code=?, updated_at=? WHERE payment_no=?",
        message.slice(0, 200),
        nowIso(),
        paymentNo,
      );
      this.insertLedger({
        entry_type: 'payment_failed',
        order,
        payment_no: paymentNo,
        channel,
        checkout_kind: option.checkout_kind,
        presentation: option.presentation,
        amount_fen: 0,
        status_before: 'pending',
        status_after: 'failed',
        source: 'system',
        remark: message.slice(0, 200),
      });
      this.fail('CHANNEL_CREATE_FAILED', message, { channel });
    }
  }

  private assertChannelAvailable(channel: Channel): ChannelOption {
    const options = this.payment.checkoutChannels();
    const option = options.find((o) => o.channel === channel);
    if (option?.available) return option;
    if (channel === 'mock') {
      const gate = evaluateMockGate({
        cashier_enabled: this.payment.cashierEnabled(),
        payment_mock_enabled: this.payment.mockEnabled(),
        is_production: isProductionEnv(process.env.NODE_ENV),
      });
      this.fail('CHANNEL_UNAVAILABLE', gate.unavailable_reason ?? '模拟支付未开启', {
        channel,
      });
    }
    this.fail(
      'CHANNEL_UNAVAILABLE',
      option?.unavailable_reason ?? '该支付渠道尚未开通',
      { channel, unavailable_reason: option?.unavailable_reason ?? null },
    );
  }

  private async attemptResponse(
    order: any,
    attempt: any,
    option: ChannelOption,
  ): Promise<ConfirmResponse> {
    if (!attempt) this.fail('INTERNAL_ERROR', '支付单创建失败，请稍后重试');
    if (attempt.channel === 'mock') {
      // 每次下发轮换 mock token，旧 token 立即失效；只存哈希
      const token = generateMockConfirmToken();
      this.db.run(
        'UPDATE pay_payments SET mock_confirm_token_hash=?, updated_at=? WHERE payment_no=?',
        hashEntryToken(token),
        nowIso(),
        attempt.payment_no,
      );
      this.db.run(
        'UPDATE orders SET channel=?, checkout_kind=?, presentation=?, payment_no=? WHERE id=?',
        'mock',
        'mock',
        'mock',
        attempt.payment_no,
        order.id,
      );
      return this.confirmResponse(order, attempt, option, {
        mock_confirm_token: token,
      });
    }
    const payParams = attempt.pay_params_json
      ? JSON.parse(attempt.pay_params_json)
      : null;
    return this.confirmResponse(order, attempt, option, payParams);
  }

  private confirmResponse(
    order: any,
    attempt: any,
    option: ChannelOption,
    payParams: ConfirmResponse['pay_params'],
  ): ConfirmResponse {
    const snapshot = this.parseSnapshot(order);
    return {
      contract_version: CASHIER_CONTRACT_VERSION,
      app_code: APP_CODE,
      biz_order_no: order.order_no ?? order.id,
      payment_no: attempt?.payment_no ?? order.payment_no ?? '',
      intent_type: (order.intent_type ?? 'product_sku') as QuoteResponse['intent_type'],
      entry_source: order.entry_source ?? 'unknown',
      subject: snapshot.label ?? order.sku,
      amount_fen: order.payable_fen ?? order.amount_fen,
      currency: 'CNY',
      status: this.mapStatus(order.status),
      channel: (attempt?.channel ?? option.channel) as Channel,
      checkout_kind: (attempt?.checkout_kind ?? option.checkout_kind) as ConfirmResponse['checkout_kind'],
      presentation: (attempt?.presentation ?? option.presentation) as ConfirmResponse['presentation'],
      pay_params: payParams,
      expires_at: order.expires_at ?? null,
      created_at: attempt?.created_at ?? order.created_at,
    };
  }

  /* ---------------- Mock 第二阶段（适配器内收敛） ---------------- */

  async mockConfirm(
    userId: string,
    bizOrderNo: string,
    body: any,
  ): Promise<OrderResponse> {
    this.ensureTables();
    this.assertVersion(body);
    this.assertCashierEnabled();
    const gate = evaluateMockGate({
      cashier_enabled: this.payment.cashierEnabled(),
      payment_mock_enabled: this.payment.mockEnabled(),
      is_production: isProductionEnv(process.env.NODE_ENV),
    });
    if (!gate.available) {
      this.fail('CHANNEL_UNAVAILABLE', gate.unavailable_reason ?? '模拟支付未开启', {
        channel: 'mock',
      });
    }
    this.billing.expireStaleOrders(userId);
    const order = this.ownedOrder(userId, bizOrderNo);
    if (this.mapStatus(order.status) === 'paid') {
      return this.getOrder(userId, bizOrderNo);
    }
    this.assertResumable(order);
    const attempt = this.latestAttempt(order.order_no ?? order.id);
    if (!attempt || attempt.channel !== 'mock' || attempt.status !== 'pending') {
      this.fail('CHANNEL_UNAVAILABLE', '该订单不是待确认的模拟支付订单', {
        channel: 'mock',
      });
    }
    const token = String(body?.mock_confirm_token ?? '');
    if (!verifyTokenHash(token, attempt.mock_confirm_token_hash ?? '')) {
      this.fail('REQUEST_INVALID', '模拟支付确认令牌无效，请刷新收银台后重试');
    }
    // 履约真开通（会员/积分），mock 不计邀请分佣在 Billing 履约内保证
    await this.billing.payOrder(userId, order.id, { channel: 'mock' });
    return this.getOrder(userId, bizOrderNo);
  }

  /* ---------------- Get Order / Close Order ---------------- */

  async getOrder(userId: string, bizOrderNo: string): Promise<OrderResponse> {
    this.ensureTables();
    this.billing.expireStaleOrders(userId);
    // 先按契约归属口径校验（跨用户 ORDER_NOT_FOUND），再走既有查单补单
    this.ownedOrder(userId, bizOrderNo);
    const status = await this.billing.orderStatus(userId, bizOrderNo);
    const order = this.ownedOrder(userId, bizOrderNo);
    const attempt = this.latestAttempt(order.order_no ?? order.id);
    const snapshot = this.parseSnapshot(order);
    const mapped = this.mapStatus(order.status);

    let payParams: OrderResponse['pay_params'] = null;
    if (mapped === 'pending' && attempt?.status === 'pending') {
      if (attempt.channel === 'mock') {
        const token = generateMockConfirmToken();
        this.db.run(
          'UPDATE pay_payments SET mock_confirm_token_hash=?, updated_at=? WHERE payment_no=?',
          hashEntryToken(token),
          nowIso(),
          attempt.payment_no,
        );
        payParams = { mock_confirm_token: token };
      } else if (attempt.pay_params_json) {
        payParams = JSON.parse(attempt.pay_params_json);
      }
    }

    return {
      contract_version: CASHIER_CONTRACT_VERSION,
      app_code: APP_CODE,
      biz_order_no: order.order_no ?? order.id,
      payment_no: attempt?.payment_no ?? order.payment_no ?? null,
      intent_type: (order.intent_type ?? 'product_sku') as QuoteResponse['intent_type'],
      entry_source: order.entry_source ?? 'unknown',
      entry_source_label: entrySourceLabel(APP_CODE, order.entry_source ?? 'unknown'),
      acquisition_source: order.acquisition_source ?? 'unknown',
      subject: snapshot.label ?? order.sku,
      amount_fen: order.payable_fen ?? order.amount_fen,
      paid_amount_fen: order.paid_fen ?? null,
      currency: 'CNY',
      status: mapped,
      channel: (attempt?.channel ?? order.channel ?? null) as OrderResponse['channel'],
      checkout_kind: (attempt?.checkout_kind ?? order.checkout_kind ?? null) as OrderResponse['checkout_kind'],
      presentation: (attempt?.presentation ?? order.presentation ?? null) as OrderResponse['presentation'],
      pay_params: payParams,
      paid_at: order.paid_at ?? null,
      expires_at: order.expires_at ?? null,
      channel_sync_error: (status as any)?.channel_sync_error ?? null,
      fulfillment_status:
        mapped === 'paid'
          ? order.fulfilled_at
            ? 'fulfilled'
            : 'processing'
          : 'not_started',
    };
  }

  async closeOrder(
    userId: string,
    bizOrderNo: string,
    body: any,
  ): Promise<CloseResponse> {
    this.ensureTables();
    this.assertVersion(body);
    const idempotencyKey = String(body?.idempotency_key ?? '').trim();
    if (!idempotencyKey) this.fail('REQUEST_INVALID', '缺少 idempotency_key');
    const replay = this.idempotentReplay(userId, 'close', idempotencyKey, {
      biz_order_no: bizOrderNo,
      ...body,
    });
    if (replay) return replay;

    this.billing.expireStaleOrders(userId);
    const order = this.ownedOrder(userId, bizOrderNo);
    const mapped = this.mapStatus(order.status);
    if (mapped === 'paid') {
      this.fail('ORDER_ALREADY_PAID', '订单已支付，不能取消');
    }
    if (mapped === 'closed' || mapped === 'expired') {
      const response: CloseResponse = {
        contract_version: CASHIER_CONTRACT_VERSION,
        biz_order_no: order.order_no ?? order.id,
        status: mapped,
        closed_at: order.closed_at ?? null,
      };
      this.storeIdempotency(
        userId,
        'close',
        idempotencyKey,
        { biz_order_no: bizOrderNo, ...body },
        response,
        response.biz_order_no,
      );
      return response;
    }

    const attempt = this.latestAttempt(order.order_no ?? order.id);
    // 关单前先查渠道，防用户刚付款就被误关
    if (attempt && attempt.channel !== 'mock' && attempt.status === 'pending') {
      try {
        const queried = await this.payment.queryPayment(
          attempt.channel,
          attempt.payment_no,
        );
        if (queried.status === 'paid') {
          this.billing.fulfillByOrderNo(
            attempt.payment_no,
            queried.paidFen ?? order.payable_fen ?? order.amount_fen,
            attempt.channel,
            queried.tradeNo,
          );
          this.fail('ORDER_ALREADY_PAID', '订单已支付，不能取消');
        }
        await this.payment.closePayment(attempt.channel, attempt.payment_no);
      } catch (e) {
        if (e instanceof HttpException) throw e;
        this.logger.warn(
          `[checkout] 渠道关单失败，本地保持 pending 由超时兜底：${(e as Error).message}`,
        );
        this.fail('CHANNEL_QUERY_FAILED', '渠道关单失败，请稍后重试');
      }
    }

    const closedAt = nowIso();
    this.db.run(
      "UPDATE orders SET status='closed', closed_at=? WHERE id=? AND status='pending'",
      closedAt,
      order.id,
    );
    if (attempt?.status === 'pending') {
      this.db.run(
        "UPDATE pay_payments SET status='closed', updated_at=? WHERE payment_no=?",
        closedAt,
        attempt.payment_no,
      );
      this.insertLedger({
        entry_type: 'payment_closed',
        order,
        payment_no: attempt.payment_no,
        channel: attempt.channel,
        checkout_kind: attempt.checkout_kind ?? '',
        presentation: attempt.presentation ?? '',
        amount_fen: 0,
        status_before: 'pending',
        status_after: 'closed',
        source: attempt.channel === 'mock' ? 'mock' : 'operator',
        remark: '用户显式取消订单',
      });
    }
    const response: CloseResponse = {
      contract_version: CASHIER_CONTRACT_VERSION,
      biz_order_no: order.order_no ?? order.id,
      status: 'closed',
      closed_at: closedAt,
    };
    this.storeIdempotency(
      userId,
      'close',
      idempotencyKey,
      { biz_order_no: bizOrderNo, ...body },
      response,
      response.biz_order_no,
    );
    return response;
  }
}
