/**
 * 元弈统一支付契约（PAY0 定版，方案 C：共享内核 + 统一契约，预留抽服务）。
 *
 * 三项目（梦媒/网关/官网）从第一天按未来支付中心的接口写：
 *   app_code + biz_order_no + amount_fen + 商品快照 + 幂等键 + 事件回调。
 * 本文件是契约的唯一代码事实源：app_code 注册表、订单号前缀、统一接口类型、
 * 事件 payload、幂等键规则。将来抽 meta-tactics-pay 独立服务时，
 * 这里的类型一一对应 internal API（POST /internal/v1/payments 等），业务语义不变。
 *
 * 硬边界：
 * - 金额一律整数分 amountFen，业务项目服务端核价后传入，内核不信任前端算价；
 * - 履约只认验签回调/查单事件（payment.paid 等），不认支付成功页跳转；
 * - 各项目独立商户主体/独立商户号与 AppID，渠道实例按 app_code 隔离（pay_channels）。
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { assertAmountFen } from './channel-adapter';

/* ------------------------------------------------------------------ */
/* app_code 注册表（不许自由文本）                                       */
/* ------------------------------------------------------------------ */

export type AppCode = 'metadream' | 'gateway' | 'official';

export interface AppRegistration {
  appCode: AppCode;
  /** 业务订单号前缀，biz_order_no 全局唯一靠它区分项目 */
  orderPrefix: string;
  label: string;
}

export const APP_REGISTRY: Readonly<Record<AppCode, AppRegistration>> = Object.freeze({
  metadream: { appCode: 'metadream', orderPrefix: 'MD', label: '元弈梦媒' },
  gateway: { appCode: 'gateway', orderPrefix: 'GW', label: '元弈网关' },
  official: { appCode: 'official', orderPrefix: 'OF', label: '元弈官网' },
});

export function isAppCode(value: unknown): value is AppCode {
  return typeof value === 'string' && value in APP_REGISTRY;
}

export function assertAppCode(value: unknown): AppCode {
  if (!isAppCode(value)) {
    throw new Error(
      `[payment] 未注册的 app_code：${String(value)}（只许 ${Object.keys(APP_REGISTRY).join('/')}）`,
    );
  }
  return value;
}

export function appRegistration(appCode: AppCode): AppRegistration {
  return APP_REGISTRY[assertAppCode(appCode)];
}

export function orderPrefixFor(appCode: AppCode): string {
  return appRegistration(appCode).orderPrefix;
}

/**
 * 校验业务订单号带本项目前缀。存量订单（如梦媒历史单）若无前缀，
 * 宿主走适配器直连路径不受此校验影响；新契约入口（MetaPaymentCore.createPayment）强制校验。
 */
export function assertBizOrderNo(appCode: AppCode, bizOrderNo: string): void {
  const prefix = orderPrefixFor(appCode);
  const no = String(bizOrderNo ?? '');
  if (!no.startsWith(prefix) || no.length <= prefix.length) {
    throw new Error(
      `[payment] biz_order_no 必须以 ${appCode} 前缀 ${prefix} 开头且非空，收到 ${no || '(空)'}`,
    );
  }
}

export function bizOrderNoAppCode(bizOrderNo: string): AppCode | null {
  const no = String(bizOrderNo ?? '');
  for (const reg of Object.values(APP_REGISTRY)) {
    if (no.startsWith(reg.orderPrefix) && no.length > reg.orderPrefix.length) {
      return reg.appCode;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 渠道与状态                                                           */
/* ------------------------------------------------------------------ */

/** 真实渠道。mock 是宿主开发开关，不进内核渠道注册表，生产默认关 */
export type PaymentChannel = 'wechat' | 'alipay';

export const PAYMENT_CHANNELS: readonly PaymentChannel[] = ['wechat', 'alipay'];

export function isPaymentChannel(value: unknown): value is PaymentChannel {
  return value === 'wechat' || value === 'alipay';
}

export function assertPaymentChannel(value: unknown): PaymentChannel {
  if (!isPaymentChannel(value)) {
    throw new Error(`[payment] 未知支付渠道：${String(value)}（只许 ${PAYMENT_CHANNELS.join('/')}）`);
  }
  return value;
}

/** 支付单状态机（pay_payments.status） */
export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'closed'
  | 'refunding'
  | 'refunded'
  | 'failed';

export type RefundStatus = 'pending' | 'processing' | 'success' | 'failed' | 'closed';

/* ------------------------------------------------------------------ */
/* 幂等键与支付单号                                                     */
/* ------------------------------------------------------------------ */

/**
 * 建支付单幂等键：biz_order_no + channel + attempt。
 * 同一业务订单同一渠道重试下单递增 attempt；同 attempt 重放必须返回同一支付单，
 * 由 pay_payments.idempotency_key 唯一约束兜底。
 */
export function buildIdempotencyKey(
  bizOrderNo: string,
  channel: PaymentChannel,
  attempt = 1,
): string {
  if (!String(bizOrderNo ?? '')) throw new Error('[payment] idempotency_key 缺 biz_order_no');
  assertPaymentChannel(channel);
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(`[payment] idempotency attempt 必须是正整数，收到 ${attempt}`);
  }
  return `${bizOrderNo}:${channel}:${attempt}`;
}

export function assertIdempotencyKey(
  key: string,
  bizOrderNo: string,
  channel: PaymentChannel,
): void {
  const text = String(key ?? '');
  const head = `${bizOrderNo}:${channel}:`;
  const attempt = text.startsWith(head) ? Number(text.slice(head.length)) : NaN;
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error(
      `[payment] idempotency_key 必须形如 ${head}<正整数 attempt>，收到 ${text || '(空)'}`,
    );
  }
}

/**
 * 内核生成的支付单号，与业务订单一对多（一笔业务订单可多次尝试，成功至多一笔）。
 * 形如 PAYMD20261225113000AB12CD34EF56；entropy 可注入便于单测确定性。
 */
export function generatePaymentNo(
  appCode: AppCode,
  entropyHex?: string,
  now = new Date(),
): string {
  const prefix = orderPrefixFor(appCode);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}` +
    `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const entropy = (entropyHex ?? randomBytes(6).toString('hex')).toUpperCase();
  if (!/^[0-9A-F]+$/.test(entropy)) {
    throw new Error('[payment] payment_no entropy 必须是十六进制串');
  }
  return `PAY${prefix}${stamp}${entropy}`;
}

/* ------------------------------------------------------------------ */
/* 统一接口类型（设计 §3.2：内核函数 = 将来 internal API）               */
/* ------------------------------------------------------------------ */

export interface CreatePaymentRequest {
  appCode: AppCode;
  /** 业务项目生成的订单号，全局唯一、带项目前缀，内核原样保存并回传 */
  bizOrderNo: string;
  channel: PaymentChannel;
  /** 应付金额，整数分；由业务服务端按商品快照重算，前端报价只核对不作依据 */
  amountFen: number;
  subject: string;
  description?: string;
  /** 商品快照哈希（名称/单价/数量/权益版本建单时锁定），事后改价不影响存量订单 */
  snapshotHash?: string;
  /** 支付事件投递地址（抽服务后必填；同进程阶段可省，事件走函数调用） */
  notifyEventUrl?: string;
  /** 支付完成跳转页，只做展示，绝不作履约依据 */
  returnUrl?: string;
  expireMinutes?: number;
  /** 见 buildIdempotencyKey */
  idempotencyKey: string;
  /** 期望支付形态，不传用渠道默认（微信 qr、支付宝 redirect） */
  mode?: 'qr' | 'redirect';
}

export interface CreatePaymentResponse {
  paymentNo: string;
  appCode: AppCode;
  bizOrderNo: string;
  channel: PaymentChannel;
  status: PaymentStatus;
  payParams: {
    mode: 'qr' | 'redirect' | 'form';
    codeUrl?: string;
    redirectUrl?: string;
    formHtml?: string;
  };
  expireAt?: string;
}

export interface QueryPaymentRequest {
  /** paymentNo 与 bizOrderNo 至少给一个；只给 paymentNo 时需宿主提供支付单解析（见 MetaPaymentCore 选项） */
  paymentNo?: string;
  bizOrderNo?: string;
  appCode?: AppCode;
  /** 已知渠道时直查；未知时由宿主按 biz_order_no 解析 */
  channel?: PaymentChannel;
}

export interface QueryPaymentResponse {
  status: PaymentStatus;
  paymentNo?: string;
  bizOrderNo?: string;
  channel?: PaymentChannel;
  channelTradeNo?: string;
  paidAt?: string;
  paidAmountFen?: number;
}

export interface ClosePaymentRequest {
  paymentNo?: string;
  bizOrderNo?: string;
  appCode?: AppCode;
  channel?: PaymentChannel;
}

export interface ClosePaymentResponse {
  status: PaymentStatus;
  paymentNo?: string;
  bizOrderNo?: string;
}

export interface RefundRequest {
  paymentNo?: string;
  bizOrderNo?: string;
  appCode?: AppCode;
  channel?: PaymentChannel;
  /** 业务侧生成的退款单号，幂等；同一订单多次退款须唯一 */
  refundNo: string;
  amountFen: number;
  /** 订单总金额分（微信退款接口必填；宿主已知时传入） */
  totalFen?: number;
  reason?: string;
}

export interface RefundResponse {
  refundNo: string;
  refundStatus: RefundStatus | string;
  channelRefundId?: string;
  paymentNo?: string;
  bizOrderNo?: string;
}

/** handleChannelNotify 的归一化结果：渠道回调验签/解密/核对后的事实 + 待投递事件 */
export interface ChannelNotifyOutcome {
  channel: PaymentChannel;
  bizOrderNo: string;
  channelTradeNo?: string;
  paidAmountFen: number;
  paidAt?: string;
  /** 渠道事件类型（微信 TRANSACTION.SUCCESS / 支付宝 TRADE_SUCCESS 等） */
  channelEventType: string;
  /** 解密/验签后的渠道原始数据（落日志前须脱敏） */
  raw: any;
  /** 归一化事件 payload；appCode 由订单号前缀推导，推导不出时 handleChannelNotify 明示抛错不猜测 */
  event: PaymentEventPayload;
}

/**
 * 统一支付接口。内核阶段是进程内函数，抽服务后同名变 HTTP internal API：
 * POST /internal/v1/payments、GET /internal/v1/payments/:paymentNo、
 * POST /internal/v1/payments/:paymentNo/close、POST /internal/v1/refunds，
 * internal key + HMAC 签名鉴权，退款 scope 单独发放。
 */
export interface PaymentCore {
  createPayment(req: CreatePaymentRequest): Promise<CreatePaymentResponse>;
  queryPayment(req: QueryPaymentRequest): Promise<QueryPaymentResponse>;
  closePayment(req: ClosePaymentRequest): Promise<ClosePaymentResponse>;
  refund(req: RefundRequest): Promise<RefundResponse>;
  handleChannelNotify(
    channel: PaymentChannel,
    rawBody: Buffer | string,
    headers: Record<string, any>,
    body?: any,
  ): Promise<ChannelNotifyOutcome>;
}

/* ------------------------------------------------------------------ */
/* 事件 payload（设计 §3.3：支付中心 → 业务项目）                        */
/* ------------------------------------------------------------------ */

export type PaymentEventType = 'payment.paid' | 'payment.refunded' | 'payment.closed';

export interface PaymentEventPayload {
  eventId: string;
  type: PaymentEventType;
  appCode: AppCode;
  bizOrderNo: string;
  paymentNo: string;
  channel: PaymentChannel;
  channelTradeNo?: string;
  /** 订单应付/实付金额，整数分；消费方履约前必须与订单快照核对 */
  amountFen: number;
  paidAt?: string;
  /** payment.refunded 专有 */
  refundNo?: string;
  refundAmountFen?: number;
  occurredAt: string;
}

export interface BuildPaymentEventInput {
  type: PaymentEventType;
  appCode: AppCode;
  bizOrderNo: string;
  paymentNo?: string;
  channel: PaymentChannel;
  channelTradeNo?: string;
  amountFen: number;
  paidAt?: string;
  refundNo?: string;
  refundAmountFen?: number;
  eventId?: string;
  occurredAt?: string;
}

/** 构造并校验事件 payload；eventId 缺省生成，消费方按 eventId + biz_order_no 双重幂等 */
export function buildPaymentEvent(input: BuildPaymentEventInput): PaymentEventPayload {
  assertAppCode(input.appCode);
  assertPaymentChannel(input.channel);
  if (!['payment.paid', 'payment.refunded', 'payment.closed'].includes(input.type)) {
    throw new Error(`[payment] 未知事件类型：${String(input.type)}`);
  }
  if (!String(input.bizOrderNo ?? '')) throw new Error('[payment] 事件缺 bizOrderNo');
  assertAmountFen(input.amountFen, 'event amountFen');
  if (input.type === 'payment.refunded') {
    if (!String(input.refundNo ?? '')) throw new Error('[payment] payment.refunded 缺 refundNo');
    assertAmountFen(input.refundAmountFen as number, 'event refundAmountFen');
  }
  return {
    eventId: input.eventId ?? randomUUID().replace(/-/g, ''),
    type: input.type,
    appCode: input.appCode,
    bizOrderNo: input.bizOrderNo,
    paymentNo: input.paymentNo ?? '',
    channel: input.channel,
    ...(input.channelTradeNo ? { channelTradeNo: input.channelTradeNo } : {}),
    amountFen: input.amountFen,
    ...(input.paidAt ? { paidAt: input.paidAt } : {}),
    ...(input.refundNo ? { refundNo: input.refundNo } : {}),
    ...(input.refundAmountFen !== undefined
      ? { refundAmountFen: input.refundAmountFen }
      : {}),
    occurredAt: input.occurredAt ?? new Date().toISOString(),
  };
}

/**
 * 消费方履约前核对：事件金额必须与业务订单快照应付金额一致，
 * 不一致绝不履约（防串单/改价/伪造事件金额）。
 */
export function assertEventAmountMatches(
  payload: Pick<PaymentEventPayload, 'amountFen' | 'bizOrderNo'>,
  expectedAmountFen: number,
): void {
  assertAmountFen(expectedAmountFen, 'expectedAmountFen');
  if (payload.amountFen !== expectedAmountFen) {
    throw new Error(
      `[payment] 事件金额与订单快照不一致，拒绝履约：biz_order_no=${payload.bizOrderNo} ` +
        `event=${payload.amountFen} expected=${expectedAmountFen}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* 请求校验                                                             */
/* ------------------------------------------------------------------ */

export function validateCreatePaymentRequest(
  req: CreatePaymentRequest,
  opts: { enforceOrderPrefix?: boolean } = {},
): void {
  assertAppCode(req?.appCode);
  assertPaymentChannel(req?.channel);
  if (opts.enforceOrderPrefix !== false) assertBizOrderNo(req.appCode, req.bizOrderNo);
  else if (!String(req.bizOrderNo ?? '')) throw new Error('[payment] 缺 bizOrderNo');
  assertAmountFen(req.amountFen);
  if (!String(req.subject ?? '').trim()) throw new Error('[payment] 缺 subject');
  assertIdempotencyKey(req.idempotencyKey, req.bizOrderNo, req.channel);
  if (
    req.expireMinutes !== undefined &&
    (!Number.isInteger(req.expireMinutes) || req.expireMinutes <= 0)
  ) {
    throw new Error(`[payment] expireMinutes 必须是正整数，收到 ${req.expireMinutes}`);
  }
}
