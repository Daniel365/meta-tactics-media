/**
 * @meta/payment-client 契约层（contract_version = "1.2"，P0 冻结版）。
 *
 * 三项目（梦媒 metadream / 网关 gateway / 官网 official）收银台共用：
 * 字段全下划线、金额整数分、按钮只传 intent_type + entry_token + 商品标识，
 * entry_source 只由后端从服务端签发的 entry_token 派生，前端永不自报。
 * 本包纯 TS、无框架依赖；宿主 UI（payment-ui 或各项目薄组件）只按
 * presentation 分发呈现，不写渠道 if-else、不自行定价。
 */

export const CONTRACT_VERSION = '1.2';

export type AppCode = 'metadream' | 'gateway' | 'official';
export type Channel = 'wechat' | 'alipay' | 'mock';
export type CheckoutKind =
  | 'wechat_native'
  | 'alipay_page'
  | 'alipay_face_to_face'
  | 'mock';
export type Presentation = 'qr_code' | 'redirect' | 'mock';
export type IntentType =
  | 'product_sku'
  | 'balance_topup'
  | 'paid_collection'
  | 'paid_post'
  | 'resume_order';

export type BizOrderStatus =
  | 'pending'
  | 'paid'
  | 'closed'
  | 'expired'
  | 'refunding'
  | 'refunded'
  | 'partially_refunded';
export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'closed'
  | 'expired'
  | 'failed'
  | 'refunding'
  | 'refunded';
export type FulfillmentStatus =
  | 'not_started'
  | 'processing'
  | 'fulfilled'
  | 'failed';

/** 各项目允许的 intent（后端按 app_code 校验，跨项目返回 INTENT_NOT_SUPPORTED） */
export const APP_INTENTS: Readonly<Record<AppCode, readonly IntentType[]>> =
  Object.freeze({
    metadream: ['product_sku', 'resume_order'],
    gateway: ['balance_topup', 'resume_order'],
    official: ['paid_collection', 'paid_post', 'resume_order'],
  });

export type CashierIntent =
  | {
      intent_type: 'product_sku';
      sku: string;
      quantity?: number;
      entry_token?: string;
    }
  | { intent_type: 'balance_topup'; points: number; entry_token?: string }
  | {
      intent_type: 'paid_collection';
      collection_id: string;
      entry_token?: string;
    }
  | { intent_type: 'paid_post'; post_id: string; entry_token?: string }
  | {
      intent_type: 'resume_order';
      biz_order_no: string;
      entry_token?: string;
    };

export interface ChannelOption {
  channel: Channel;
  label: string;
  icon: string;
  checkout_kind: CheckoutKind;
  presentation: Presentation;
  checkout_label: string;
  available: boolean;
  unavailable_reason: string | null;
  sort: number;
}

export interface PendingOrderSummary {
  biz_order_no: string;
  intent_type: IntentType;
  subject: string;
  amount_fen: number;
  currency: 'CNY';
  status: BizOrderStatus;
  channel: Channel | null;
  checkout_kind: CheckoutKind | null;
  presentation: Presentation | null;
  expires_at: string | null;
}

export interface QuoteRequest {
  contract_version: string;
  intent: CashierIntent;
  idempotency_key: string;
}

export interface QuoteResponse {
  contract_version: string;
  quote_id: string;
  app_code: AppCode;
  intent_type: IntentType;
  entry_source: string;
  entry_source_label: string;
  subject: string;
  description: string;
  amount_fen: number;
  currency: 'CNY';
  lines: Array<{ label: string; amount_fen: number }>;
  already_owned: boolean;
  expires_at: string;
  channels: ChannelOption[];
  pending_order: PendingOrderSummary | null;
  resume_order: PendingOrderSummary | null;
}

export interface ConfirmRequest {
  contract_version: string;
  quote_id?: string;
  biz_order_no?: string;
  channel: Channel;
  idempotency_key: string;
}

export type PayParams =
  | { code_url: string }
  | { redirect_url: string }
  | { mock_confirm_token: string };

export interface ConfirmResponse {
  contract_version: string;
  app_code: AppCode;
  biz_order_no: string;
  payment_no: string;
  intent_type: IntentType;
  entry_source: string;
  subject: string;
  amount_fen: number;
  currency: 'CNY';
  status: BizOrderStatus;
  channel: Channel;
  checkout_kind: CheckoutKind;
  presentation: Presentation;
  pay_params: PayParams | null;
  expires_at: string | null;
  created_at: string;
}

export interface OrderResponse {
  contract_version: string;
  app_code: AppCode;
  biz_order_no: string;
  payment_no: string | null;
  intent_type: IntentType;
  entry_source: string;
  entry_source_label: string;
  acquisition_source: string;
  subject: string;
  amount_fen: number;
  paid_amount_fen: number | null;
  currency: 'CNY';
  status: BizOrderStatus;
  channel: Channel | null;
  checkout_kind: CheckoutKind | null;
  presentation: Presentation | null;
  pay_params: PayParams | null;
  paid_at: string | null;
  expires_at: string | null;
  channel_sync_error: string | null;
  fulfillment_status: FulfillmentStatus;
}

export interface CloseResponse {
  contract_version: string;
  biz_order_no: string;
  status: BizOrderStatus;
  closed_at: string | null;
}

export type CashierResultStatus =
  | 'paid'
  | 'cancelled'
  | 'expired'
  | 'failed'
  | 'unknown';

export interface CashierResult {
  status: CashierResultStatus;
  biz_order_no?: string;
  payment_no?: string | null;
  intent_type?: IntentType;
  entry_source?: string;
  acquisition_source?: string;
  channel?: Channel | null;
  amount_fen?: number;
}

/** 项目适配器：只映射本项目 URL/登录态/支付后刷新，不定价、不复制状态机 */
export interface CashierAdapter {
  quote(intent: CashierIntent, idempotency_key: string): Promise<QuoteResponse>;
  confirm(params: {
    quote_id?: string;
    biz_order_no?: string;
    channel: Channel;
    idempotency_key: string;
  }): Promise<ConfirmResponse>;
  get_order(biz_order_no: string): Promise<OrderResponse>;
  close_order(
    biz_order_no: string,
    idempotency_key: string,
  ): Promise<CloseResponse>;
  /** 模拟支付第二阶段收敛在适配器内，业务页不感知；真实渠道宿主可不实现 */
  mock_confirm?(
    biz_order_no: string,
    mock_confirm_token: string,
    idempotency_key: string,
  ): Promise<OrderResponse>;
  ensure_login(): Promise<boolean>;
  on_paid?(result: CashierResult): void | Promise<void>;
}

/* ------------------------------------------------------------------ */
/* entry_source 注册表（作用域内语义码，唯一键 app_code + entry_source） */
/* ------------------------------------------------------------------ */

export interface EntrySourceDef {
  app_code: AppCode;
  entry_source: string;
  label: string;
  intent_types: readonly IntentType[];
}

export const ENTRY_SOURCES: readonly EntrySourceDef[] = Object.freeze([
  { app_code: 'metadream', entry_source: 'billing_membership', label: '梦媒·账单页·开通会员', intent_types: ['product_sku'] },
  { app_code: 'metadream', entry_source: 'billing_points', label: '梦媒·账单页·购买积分', intent_types: ['product_sku'] },
  { app_code: 'metadream', entry_source: 'creation_insufficient_points', label: '梦媒·创作中·积分不足去购买', intent_types: ['product_sku'] },
  { app_code: 'gateway', entry_source: 'billing_recharge', label: '网关·账单页·充值', intent_types: ['balance_topup'] },
  { app_code: 'gateway', entry_source: 'console_low_balance', label: '网关·控制台·余额不足去充值', intent_types: ['balance_topup'] },
  { app_code: 'gateway', entry_source: 'pricing_recharge', label: '网关·价格页·充值', intent_types: ['balance_topup'] },
  { app_code: 'official', entry_source: 'paid_wall_collection', label: '官网·付费墙·购买合集', intent_types: ['paid_collection'] },
  { app_code: 'official', entry_source: 'paid_wall_post', label: '官网·付费墙·购买单篇', intent_types: ['paid_post'] },
  { app_code: 'official', entry_source: 'collection_detail_purchase', label: '官网·合集页·购买合集', intent_types: ['paid_collection'] },
  { app_code: 'official', entry_source: 'post_detail_purchase', label: '官网·文章页·购买单篇', intent_types: ['paid_post'] },
]);

export function entrySourceLabel(app_code: AppCode, entry_source: string): string {
  if (!entry_source || entry_source === 'unknown') return '未知入口';
  return (
    ENTRY_SOURCES.find(
      (d) => d.app_code === app_code && d.entry_source === entry_source,
    )?.label ?? entry_source
  );
}

export function isEntrySourceAllowed(
  app_code: AppCode,
  entry_source: string,
  intent_type: IntentType,
): boolean {
  if (entry_source === 'unknown') return true;
  const def = ENTRY_SOURCES.find(
    (d) => d.app_code === app_code && d.entry_source === entry_source,
  );
  return !!def && def.intent_types.includes(intent_type);
}

/* ------------------------------------------------------------------ */
/* 错误契约                                                             */
/* ------------------------------------------------------------------ */

export const CASHIER_ERRORS = Object.freeze({
  REQUEST_INVALID: { http: 400, retryable: false },
  CONTRACT_VERSION_UNSUPPORTED: { http: 400, retryable: false },
  INTENT_INVALID: { http: 400, retryable: false },
  INTENT_NOT_SUPPORTED: { http: 400, retryable: false },
  AUTH_REQUIRED: { http: 401, retryable: false },
  CASHIER_DISABLED: { http: 403, retryable: false },
  PRODUCT_NOT_FOUND: { http: 404, retryable: false },
  ORDER_NOT_FOUND: { http: 404, retryable: false },
  QUOTE_EXPIRED: { http: 409, retryable: true },
  QUOTE_MISMATCH: { http: 409, retryable: false },
  ALREADY_OWNED: { http: 409, retryable: false },
  PENDING_ORDER_EXISTS: { http: 409, retryable: false },
  ORDER_ALREADY_PAID: { http: 409, retryable: false },
  ORDER_CLOSED: { http: 409, retryable: false },
  ORDER_EXPIRED: { http: 409, retryable: false },
  IDEMPOTENCY_CONFLICT: { http: 409, retryable: false },
  CHANNEL_UNAVAILABLE: { http: 422, retryable: false },
  CHANNEL_NOT_SUPPORTED: { http: 422, retryable: false },
  RATE_LIMITED: { http: 429, retryable: true },
  CHANNEL_CREATE_FAILED: { http: 502, retryable: true },
  CHANNEL_QUERY_FAILED: { http: 502, retryable: true },
  INTERNAL_ERROR: { http: 500, retryable: true },
} as const);

export type CashierErrorCode = keyof typeof CASHIER_ERRORS;

export interface CashierErrorBody {
  contract_version: string;
  error: {
    code: CashierErrorCode | string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
}

export class CashierError extends Error {
  readonly code: string;
  readonly http: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  constructor(
    code: CashierErrorCode | string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CashierError';
    this.code = code;
    const def = (CASHIER_ERRORS as Record<string, { http: number; retryable: boolean }>)[code];
    this.http = def?.http ?? 500;
    this.retryable = def?.retryable ?? false;
    this.details = details;
  }
  toBody(): CashierErrorBody {
    return {
      contract_version: CONTRACT_VERSION,
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

/** 从任意宿主错误（fetch/Nest 响应体）归一化出契约错误；认不出回 INTERNAL_ERROR */
export function parseCashierError(input: unknown): CashierError {
  const anyErr = input as any;
  const body = anyErr?.data ?? anyErr?.response?.data ?? anyErr;
  const err = body?.error;
  if (err && typeof err.code === 'string') {
    const parsed = new CashierError(
      err.code,
      String(err.message ?? '支付请求失败'),
      err.details,
    );
    if (typeof err.retryable === 'boolean') {
      (parsed as { retryable: boolean }).retryable = err.retryable;
    }
    return parsed;
  }
  if (anyErr instanceof CashierError) return anyErr;
  const status = Number(anyErr?.status ?? anyErr?.statusCode ?? 0);
  if (status === 401) return new CashierError('AUTH_REQUIRED', '请先登录');
  return new CashierError(
    'INTERNAL_ERROR',
    String(anyErr?.message ?? '支付请求失败，请稍后重试'),
  );
}

export function assertContractVersion(value: unknown): void {
  const text = String(value ?? '');
  const major = Number(text.split('.')[0]);
  if (!text || !Number.isInteger(major)) {
    throw new CashierError('CONTRACT_VERSION_UNSUPPORTED', '契约版本不支持，请刷新页面后重试');
  }
  if (major !== 1) {
    throw new CashierError('CONTRACT_VERSION_UNSUPPORTED', '契约版本不支持，请刷新页面后重试');
  }
}

/* ------------------------------------------------------------------ */
/* 幂等键 / 查单调度 / 恢复存储 / 渠道选择                               */
/* ------------------------------------------------------------------ */

let idemCounter = 0;

/** 前端生成幂等键：动作前缀 + 时间 + 随机；同一动作重试必须复用同一键 */
export function createIdempotencyKey(
  action: 'quote' | 'confirm' | 'close' | 'mock_confirm',
  entropy?: string,
): string {
  idemCounter += 1;
  const rand =
    entropy ??
    (typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${idemCounter.toString(36)}${Math.random().toString(36).slice(2, 12)}`);
  return `${action}_${rand}`;
}

/** 查单节奏：确认后前 2 分钟每 3 秒，之后每 10 秒（契约 §7.1） */
export function pollIntervalMs(elapsed_ms: number): number {
  return elapsed_ms < 120_000 ? 3_000 : 10_000;
}

export interface CashierRecovery {
  biz_order_no: string;
  app_code: AppCode;
  intent_type: IntentType;
  saved_at: string;
}

export const RECOVERY_STORAGE_KEY = 'meta_cashier_recovery';

/** sessionStorage 只存定位信息，不存 entry_token/支付参数/金额 */
export function serializeRecovery(recovery: CashierRecovery): string {
  return JSON.stringify({
    biz_order_no: recovery.biz_order_no,
    app_code: recovery.app_code,
    intent_type: recovery.intent_type,
    saved_at: recovery.saved_at,
  });
}

export function parseRecovery(raw: string | null | undefined): CashierRecovery | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.biz_order_no || !parsed?.app_code || !parsed?.intent_type) return null;
    return {
      biz_order_no: String(parsed.biz_order_no),
      app_code: parsed.app_code,
      intent_type: parsed.intent_type,
      saved_at: String(parsed.saved_at ?? ''),
    };
  } catch {
    return null;
  }
}

/** 默认渠道：上次成功且当前可用优先，否则排序第一的可用渠道 */
export function pickDefaultChannel(
  channels: ChannelOption[],
  last_success_channel?: string | null,
): Channel | null {
  const available = [...channels]
    .filter((c) => c.available)
    .sort((a, b) => a.sort - b.sort);
  if (!available.length) return null;
  const last = available.find((c) => c.channel === last_success_channel);
  return (last ?? available[0]).channel;
}

/** redirect 只接受后端下发且域名在渠道白名单内（防开放重定向） */
export const REDIRECT_HOST_ALLOWLIST: readonly string[] = Object.freeze([
  'openapi.alipay.com',
  'openapi.alipaydev.com',
  'mclient.alipay.com',
  'excashier.alipay.com',
]);

export function isAllowedRedirectUrl(
  url: string,
  allowlist: readonly string[] = REDIRECT_HOST_ALLOWLIST,
): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    return allowlist.some(
      (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}

/** 未知枚举进 unknown 展示并查单，不猜测成功 */
export function normalizeOrderStatus(value: unknown): BizOrderStatus | 'unknown' {
  const known: BizOrderStatus[] = [
    'pending', 'paid', 'closed', 'expired', 'refunding', 'refunded', 'partially_refunded',
  ];
  if (value === 'partial_refunded') return 'partially_refunded';
  return known.includes(value as BizOrderStatus)
    ? (value as BizOrderStatus)
    : 'unknown';
}

export function formatFen(amount_fen: number): string {
  const fen = Math.round(Number(amount_fen) || 0);
  return `¥${(fen / 100).toFixed(2)}`;
}
