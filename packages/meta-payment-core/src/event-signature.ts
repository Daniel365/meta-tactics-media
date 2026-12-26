/**
 * 支付事件签名（设计 §3.3）：支付中心 → 业务项目的事件投递鉴权。
 *
 *   Headers: X-Meta-Pay-Signature: sha256=<HMAC-SHA256(secret, timestamp + '.' + body) 的 hex>（契约 1.2）
 *   另带 X-Meta-Pay-Timestamp（秒级 Unix 时间戳），验签含时间窗防重放。
 *
 * 内核阶段（同进程）事件是函数调用，但 payload 与签名校验先写好并单测，
 * 抽独立服务时投递层零改动。secret 由宿主配置中心管理，不进聊天/env。
 * 签名覆盖实际发送的 body 原始字节，绝不能对重新序列化的 JSON 验签。
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentEventPayload } from './contract';

export const META_PAY_SIGNATURE_HEADER = 'X-Meta-Pay-Signature';
export const META_PAY_TIMESTAMP_HEADER = 'X-Meta-Pay-Timestamp';

/** 默认时间窗（秒），与微信回调 5 分钟口径一致 */
export const EVENT_SIGNATURE_TOLERANCE_SEC = 300;

function bodyText(body: string | Buffer): string {
  return Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? '');
}

/** HMAC-SHA256(secret, timestamp + '.' + body)，返回 sha256=<小写 hex>（契约 1.2） */
export function signPaymentEvent(
  secret: string,
  timestamp: string | number,
  body: string | Buffer,
): string {
  if (!String(secret ?? '')) throw new Error('[payment] 事件签名 secret 未配置');
  const hex = createHmac('sha256', String(secret))
    .update(`${timestamp}.${bodyText(body)}`, 'utf8')
    .digest('hex');
  return `sha256=${hex}`;
}

export interface VerifyEventSignatureOptions {
  /** 时间窗秒数，0 表示不查时间（仅单测/离线重放排查用，生产勿关） */
  toleranceSec?: number;
  /** 当前秒级时间戳，缺省取系统时钟，可注入便于单测 */
  nowSec?: number;
}

/**
 * 验签：格式/长度先行、timingSafeEqual 比对、时间戳在窗内。
 * 任一不满足返回 false（不抛错，消费方据此回非 200 触发中心重试并告警）。
 */
export function verifyPaymentEventSignature(
  secret: string,
  timestamp: string | number,
  body: string | Buffer,
  signature: string,
  opts: VerifyEventSignatureOptions = {},
): boolean {
  if (!String(secret ?? '') || !String(signature ?? '')) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const tolerance = opts.toleranceSec ?? EVENT_SIGNATURE_TOLERANCE_SEC;
  if (tolerance > 0) {
    const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - ts) > tolerance) return false;
  }
  const expected = signPaymentEvent(secret, String(timestamp), body).replace(/^sha256=/, '');
  // 兼容一版历史裸 hex 签名；新发送端只发 sha256= 前缀
  const got = String(signature).trim().toLowerCase().replace(/^sha256=/, '');
  if (!/^[0-9a-f]{64}$/.test(got)) return false;
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(got, 'hex'));
}

/** 序列化事件并生成投递头；body 必须原样发送，改一个字节签名即失效 */
export function signPaymentEventPayload(
  secret: string,
  payload: PaymentEventPayload,
  timestampSec = Math.floor(Date.now() / 1000),
): { body: string; timestamp: string; signature: string; headers: Record<string, string> } {
  const body = JSON.stringify(payload);
  const timestamp = String(timestampSec);
  const signature = signPaymentEvent(secret, timestamp, body);
  return {
    body,
    timestamp,
    signature,
    headers: {
      'Content-Type': 'application/json',
      [META_PAY_TIMESTAMP_HEADER]: timestamp,
      [META_PAY_SIGNATURE_HEADER]: signature,
    },
  };
}

/** 从请求头（键大小写不敏感）取签名与时间戳并验签，消费方入口用 */
export function verifyPaymentEventHeaders(
  secret: string,
  headers: Record<string, any>,
  rawBody: string | Buffer,
  opts: VerifyEventSignatureOptions = {},
): boolean {
  const lower: Record<string, any> = {};
  for (const [k, v] of Object.entries(headers ?? {})) lower[k.toLowerCase()] = v;
  const signature = String(lower[META_PAY_SIGNATURE_HEADER.toLowerCase()] ?? '');
  const timestamp = String(lower[META_PAY_TIMESTAMP_HEADER.toLowerCase()] ?? '');
  return verifyPaymentEventSignature(secret, timestamp, rawBody, signature, opts);
}
