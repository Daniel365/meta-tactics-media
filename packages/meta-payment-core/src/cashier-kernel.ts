/**
 * 统一收银台内核最小可测层（contract_version = "1.2"）。
 *
 * 只放纯函数与类型：模拟支付 gate、渠道可用性判定、entry_token 派生、
 * 流水账本口径、payment.* 事件 v1.2 payload 与历史驼峰归一化。
 * 落库、订单/履约、渠道下单仍归宿主与既有适配器；本层不读 env、不碰 DB，
 * 环境与开关由宿主注入，方便三项目同口径单测。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppCode } from './contract';
import { assertAmountFen } from './channel-adapter';

export const CASHIER_CONTRACT_VERSION = '1.2';

export type CashierChannel = 'wechat' | 'alipay' | 'mock';
export type CashierCheckoutKind =
  | 'wechat_native'
  | 'alipay_page'
  | 'alipay_face_to_face'
  | 'mock';
export type CashierPresentation = 'qr_code' | 'redirect' | 'mock';

/* ------------------------------------------------------------------ */
/* 环境与模拟支付 gate                                                  */
/* ------------------------------------------------------------------ */

/**
 * 生产判定 fail-closed：明确的生产值与未知非空值按生产处理；
 * 未设置视为本地开发（与三项目现有 dev 进程口径一致，NODE_ENV 未注入）。
 * 宿主若有更可靠的环境信号，应直接传 is_production 布尔覆盖。
 */
export function isProductionEnv(nodeEnv: string | undefined | null): boolean {
  const value = String(nodeEnv ?? '').trim().toLowerCase();
  if (!value) return false;
  if (['development', 'dev', 'test', 'local', 'staging', 'sandbox'].includes(value)) {
    return false;
  }
  return true;
}

export interface MockGateInput {
  cashier_enabled: boolean;
  payment_mock_enabled: boolean;
  is_production: boolean;
}

export interface GateResult {
  available: boolean;
  unavailable_reason: string | null;
}

/**
 * 模拟支付三项目统一规则：只看 cashier_enabled + payment_mock_enabled + 非生产，
 * 不要求 payment_enabled 与真实商户参数；生产强制关闭。
 */
export function evaluateMockGate(input: MockGateInput): GateResult {
  if (input.is_production) {
    return { available: false, unavailable_reason: '生产环境禁止模拟支付' };
  }
  if (!input.cashier_enabled) {
    return { available: false, unavailable_reason: '收银台入口未开启' };
  }
  if (!input.payment_mock_enabled) {
    return { available: false, unavailable_reason: '模拟支付未开启' };
  }
  return { available: true, unavailable_reason: null };
}

export interface RealChannelGateInput {
  cashier_enabled: boolean;
  payment_enabled: boolean;
  channel_enabled: boolean;
  merchant_configured: boolean;
  checkout_supported: boolean;
  /** 宿主已判定的人话阻断原因（如产品未开通），有则优先明示 */
  block_reason?: string | null;
}

/** 真实渠道可确认条件全满足才 available；任一不满足明示原因、不假下单 */
export function evaluateRealChannelGate(input: RealChannelGateInput): GateResult {
  if (!input.cashier_enabled) {
    return { available: false, unavailable_reason: '收银台入口未开启' };
  }
  if (input.block_reason) {
    return { available: false, unavailable_reason: input.block_reason };
  }
  if (!input.payment_enabled) {
    return { available: false, unavailable_reason: '真实支付尚未开启' };
  }
  if (!input.channel_enabled) {
    return { available: false, unavailable_reason: '该支付渠道未启用' };
  }
  if (!input.checkout_supported) {
    return { available: false, unavailable_reason: '该结算方式暂未接通' };
  }
  if (!input.merchant_configured) {
    return { available: false, unavailable_reason: '商户参数未配置齐全' };
  }
  return { available: true, unavailable_reason: null };
}

/** 宿主旧结算方式值 → 契约 checkout_kind / presentation */
export function normalizeCashierCheckout(
  channel: string,
  rawKind: string | null | undefined,
): { checkout_kind: CashierCheckoutKind | string; presentation: CashierPresentation | null } {
  const kind = String(rawKind ?? '').trim().toLowerCase();
  if (channel === 'mock') return { checkout_kind: 'mock', presentation: 'mock' };
  if (channel === 'wechat') {
    if (kind === 'native' || kind === 'qr' || kind === 'wechat_native' || !kind) {
      return { checkout_kind: 'wechat_native', presentation: 'qr_code' };
    }
    return { checkout_kind: `wechat_${kind}`, presentation: null };
  }
  if (channel === 'alipay') {
    if (kind === 'page' || kind === 'redirect' || kind === 'alipay_page' || !kind) {
      return { checkout_kind: 'alipay_page', presentation: 'redirect' };
    }
    if (kind === 'precreate' || kind === 'qr' || kind === 'alipay_face_to_face') {
      return { checkout_kind: 'alipay_face_to_face', presentation: 'qr_code' };
    }
    return { checkout_kind: `alipay_${kind}`, presentation: null };
  }
  return { checkout_kind: kind || channel, presentation: null };
}

/* ------------------------------------------------------------------ */
/* entry_token：服务端签发、只存哈希、派生 entry_source 不阻断支付       */
/* ------------------------------------------------------------------ */

export interface EntryContextRecord {
  token_hash: string;
  app_code: AppCode;
  entry_source: string;
  intent_type: string;
  subject_type: string;
  subject_id: string;
  user_id: string | null;
  guest_id: string | null;
  expires_at: string;
}

export function generateEntryToken(entropyHex?: string): string {
  const entropy = entropyHex ?? randomBytes(24).toString('hex');
  return `et_${entropy}`;
}

export function hashEntryToken(token: string): string {
  return createHash('sha256').update(String(token ?? ''), 'utf8').digest('hex');
}

export interface DeriveEntrySourceInput {
  app_code: AppCode;
  intent_type: string;
  subject_type: string;
  subject_id: string;
  user_id?: string | null;
  now?: Date;
}

export interface DeriveEntrySourceResult {
  entry_source: string;
  /** 非 null 表示令牌异常被忽略，宿主应写安全审计；支付不受影响 */
  audit_reason: string | null;
}

/**
 * 校验失败分级且归因永不阻断支付：缺失/过期/伪造/跨项目/跨用户/跨商品
 * 一律派生 unknown；伪造类带 audit_reason，缺失类不审计。
 */
export function deriveEntrySource(
  record: EntryContextRecord | null | undefined,
  input: DeriveEntrySourceInput,
): DeriveEntrySourceResult {
  if (!record) return { entry_source: 'unknown', audit_reason: null };
  const now = input.now ?? new Date();
  if (new Date(record.expires_at).getTime() <= now.getTime()) {
    return { entry_source: 'unknown', audit_reason: null };
  }
  if (record.app_code !== input.app_code) {
    return { entry_source: 'unknown', audit_reason: 'entry_token_app_mismatch' };
  }
  if (record.intent_type !== input.intent_type) {
    return { entry_source: 'unknown', audit_reason: 'entry_token_intent_mismatch' };
  }
  if (
    record.subject_type !== input.subject_type ||
    String(record.subject_id) !== String(input.subject_id)
  ) {
    return { entry_source: 'unknown', audit_reason: 'entry_token_subject_mismatch' };
  }
  if (record.user_id && input.user_id && record.user_id !== input.user_id) {
    return { entry_source: 'unknown', audit_reason: 'entry_token_user_mismatch' };
  }
  return { entry_source: record.entry_source || 'unknown', audit_reason: null };
}

/** mock_confirm_token 同样只存哈希、常量时间比对 */
export function generateMockConfirmToken(entropyHex?: string): string {
  return `mock_${entropyHex ?? randomBytes(24).toString('hex')}`;
}

export function verifyTokenHash(token: string, expectedHash: string): boolean {
  if (!token || !expectedHash) return false;
  const got = Buffer.from(hashEntryToken(token), 'hex');
  const expected = Buffer.from(String(expectedHash), 'hex');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/* ------------------------------------------------------------------ */
/* 流水账本 pay_ledger_entries 口径（只追加、统计从流水派生）            */
/* ------------------------------------------------------------------ */

export type LedgerEntryType =
  | 'payment_created'
  | 'payment_paid'
  | 'payment_closed'
  | 'payment_expired'
  | 'payment_failed'
  | 'refund_created'
  | 'refund_succeeded'
  | 'refund_failed'
  | 'fee_confirmed'
  | 'reversal'
  | 'reconciliation_adjustment';

export type LedgerDirection = 'income' | 'refund' | 'fee' | 'none';
export type LedgerSource =
  | 'callback'
  | 'query'
  | 'system'
  | 'operator'
  | 'mock'
  | 'reconciliation';

const LEDGER_DIRECTION: Record<LedgerEntryType, LedgerDirection> = {
  payment_created: 'none',
  payment_paid: 'income',
  payment_closed: 'none',
  payment_expired: 'none',
  payment_failed: 'none',
  refund_created: 'none',
  refund_succeeded: 'refund',
  refund_failed: 'none',
  fee_confirmed: 'fee',
  reversal: 'none',
  reconciliation_adjustment: 'none',
};

export interface LedgerEntryInput {
  ledger_entry_id: string;
  app_code: AppCode;
  biz_order_no: string;
  payment_no: string;
  refund_no?: string | null;
  entry_type: LedgerEntryType;
  amount_fen: number;
  fee_amount_fen?: number | null;
  channel: CashierChannel;
  checkout_kind: string;
  presentation: string;
  channel_trade_no?: string | null;
  status_before: string;
  status_after: string;
  source: LedgerSource;
  request_id?: string | null;
  operator?: string | null;
  occurred_at?: string;
  recorded_at?: string;
  remark?: string | null;
  /** reversal 必须指向原流水 */
  reversal_of?: string | null;
}

export interface LedgerEntry extends Required<Omit<LedgerEntryInput, 'fee_amount_fen'>> {
  direction: LedgerDirection;
  fee_amount_fen: number | null;
  currency: 'CNY';
  /** 是否计入真实收入统计：mock 流水明示记录但默认排除 */
  income_countable: boolean;
}

export function buildLedgerEntry(input: LedgerEntryInput): LedgerEntry {
  if (!input.ledger_entry_id) throw new Error('[payment] 流水缺 ledger_entry_id');
  if (!Number.isInteger(input.amount_fen) || input.amount_fen < 0) {
    throw new Error('[payment] 流水 amount_fen 必须是非负整数分');
  }
  if (input.entry_type === 'payment_paid' || input.entry_type === 'refund_succeeded') {
    assertAmountFen(input.amount_fen, 'ledger amount_fen');
  }
  if (input.entry_type === 'reversal' && !input.reversal_of) {
    throw new Error('[payment] reversal 流水必须指向原 ledger_entry_id');
  }
  const direction = LEDGER_DIRECTION[input.entry_type];
  const now = new Date().toISOString();
  return {
    ledger_entry_id: input.ledger_entry_id,
    app_code: input.app_code,
    biz_order_no: input.biz_order_no,
    payment_no: input.payment_no,
    refund_no: input.refund_no ?? null,
    entry_type: input.entry_type,
    direction,
    amount_fen: direction === 'none' ? 0 : input.amount_fen,
    fee_amount_fen: input.fee_amount_fen ?? null,
    currency: 'CNY',
    channel: input.channel,
    checkout_kind: input.checkout_kind,
    presentation: input.presentation,
    channel_trade_no: input.channel_trade_no ?? null,
    status_before: input.status_before,
    status_after: input.status_after,
    source: input.source,
    request_id: input.request_id ?? null,
    operator: input.operator ?? 'system',
    occurred_at: input.occurred_at ?? now,
    recorded_at: input.recorded_at ?? now,
    remark: input.remark ?? null,
    reversal_of: input.reversal_of ?? null,
    income_countable: input.channel !== 'mock' && direction !== 'none',
  };
}

/** 日汇总从流水聚合（mock 默认排除）；汇总表只是缓存，流水是真相源 */
export function summarizeLedger(entries: LedgerEntry[]): {
  income_fen: number;
  refund_fen: number;
  fee_fen: number;
  paid_count: number;
  refund_count: number;
} {
  const out = { income_fen: 0, refund_fen: 0, fee_fen: 0, paid_count: 0, refund_count: 0 };
  for (const entry of entries) {
    if (!entry.income_countable) continue;
    if (entry.direction === 'income') {
      out.income_fen += entry.amount_fen;
      out.paid_count += 1;
    } else if (entry.direction === 'refund') {
      out.refund_fen += entry.amount_fen;
      out.refund_count += 1;
    } else if (entry.direction === 'fee') {
      out.fee_fen += entry.amount_fen;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* payment.* 事件 v1.2（全下划线）与历史驼峰归一化                       */
/* ------------------------------------------------------------------ */

export interface PaymentEventV12 {
  contract_version: string;
  event_id: string;
  event_type: 'payment.paid' | 'payment.refunded' | 'payment.closed';
  app_code: AppCode;
  biz_order_no: string;
  payment_no: string;
  intent_type: string;
  entry_source: string;
  channel: CashierChannel;
  checkout_kind: string;
  presentation: string;
  channel_trade_no: string | null;
  amount_fen: number;
  paid_amount_fen: number | null;
  currency: 'CNY';
  paid_at: string | null;
  occurred_at: string;
  refund_no?: string;
  refund_amount_fen?: number;
  refunded_at?: string;
}

export function buildPaymentEventV12(
  input: Omit<PaymentEventV12, 'contract_version' | 'currency'> & {
    contract_version?: string;
  },
): PaymentEventV12 {
  assertAmountFen(input.amount_fen, 'event amount_fen');
  if (input.event_type === 'payment.refunded') {
    if (!input.refund_no) throw new Error('[payment] payment.refunded 缺 refund_no');
    assertAmountFen(input.refund_amount_fen as number, 'event refund_amount_fen');
  }
  return {
    ...input,
    contract_version: CASHIER_CONTRACT_VERSION,
    currency: 'CNY',
  };
}

/** 历史驼峰事件只读兼容一版：接收端先归一化为下划线再处理 */
export function normalizePaymentEvent(input: any): PaymentEventV12 {
  const raw = input ?? {};
  const pick = (snake: string, camel: string) => raw[snake] ?? raw[camel];
  return buildPaymentEventV12({
    event_id: String(pick('event_id', 'eventId') ?? ''),
    event_type: pick('event_type', 'type'),
    app_code: pick('app_code', 'appCode'),
    biz_order_no: String(pick('biz_order_no', 'bizOrderNo') ?? ''),
    payment_no: String(pick('payment_no', 'paymentNo') ?? ''),
    intent_type: String(pick('intent_type', 'intentType') ?? ''),
    entry_source: String(pick('entry_source', 'entrySource') ?? 'unknown'),
    channel: raw.channel,
    checkout_kind: String(pick('checkout_kind', 'checkoutKind') ?? ''),
    presentation: String(raw.presentation ?? ''),
    channel_trade_no: pick('channel_trade_no', 'channelTradeNo') ?? null,
    amount_fen: Number(pick('amount_fen', 'amountFen')),
    paid_amount_fen: pick('paid_amount_fen', 'paidAmountFen') ?? null,
    paid_at: pick('paid_at', 'paidAt') ?? null,
    occurred_at: String(pick('occurred_at', 'occurredAt') ?? new Date().toISOString()),
    ...(pick('refund_no', 'refundNo')
      ? { refund_no: String(pick('refund_no', 'refundNo')) }
      : {}),
    ...(pick('refund_amount_fen', 'refundAmountFen') !== undefined
      ? { refund_amount_fen: Number(pick('refund_amount_fen', 'refundAmountFen')) }
      : {}),
    ...(pick('refunded_at', 'refundedAt')
      ? { refunded_at: String(pick('refunded_at', 'refundedAt')) }
      : {}),
  });
}

/**
 * 渠道透传一致性核对：attach / passback_params 只放 payment_no，
 * 不一致记安全审计且不履约；来源字段不参与判定。
 */
export function assertChannelPassthrough(
  passthrough: string | null | undefined,
  paymentNo: string,
): void {
  const value = String(passthrough ?? '').trim();
  if (!value) return;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    /* 原样比对 */
  }
  if (decoded !== paymentNo) {
    throw new Error('[payment] 渠道透传值与 payment_no 不一致，拒绝履约');
  }
}
