import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { StorageService } from '../storage/storage.service';
import {
  ChannelAdapter,
  CreatePaymentResult,
  NotifyResult,
  PayOrderInput,
  QueryPaymentResult,
  RefundInput,
} from './channel-adapter';
import { WechatAdapter } from './wechat.adapter';
import { AlipayAdapter } from './alipay.adapter';

/**
 * 支付组件门面：渠道可用性、适配器分发、回调验签 + 事件日志。
 *
 * 边界：本服务不碰订单表、不做履约。回调验签通过后返回 NotifyResult，
 * 由控制器发 'order.paid' 事件，Billing 订阅后核对金额并履约（须按 orderNo 幂等，
 * 因为渠道在未收到成功应答时会重复回调）。
 *
 * 配置键：payment.mock_enabled —— 开发模拟支付开关（仅开发模式展示，
 * 真正的 mock 履约由 Billing 侧处理，本服务没有 mock 适配器）。
 */

export interface AvailableChannel {
  channel: string;
  label: string;
  configured: boolean;
}

const PAYLOAD_MAX_CHARS = 4000;
/** 落日志前必须打码的键名（签名、密钥、密文一律不落库） */
const SENSITIVE_KEY = /sign|key|secret|token|password|authorization|ciphertext/i;

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private tableReady = false;

  constructor(
    private readonly config: DynamicConfigService,
    private readonly wechat: WechatAdapter,
    private readonly alipay: AlipayAdapter,
    private readonly storage: StorageService,
  ) {}

  private mockEnabled(): boolean {
    try {
      return !!this.config.getBool('payment.mock_enabled');
    } catch {
      return false;
    }
  }

  /** 只返回已配置完整的渠道（未配置的不向用户展示），mock 开关开启时附带模拟渠道 */
  availableChannels(): AvailableChannel[] {
    const channels: AvailableChannel[] = [];
    if (this.wechat.isConfigured()) {
      channels.push({ channel: 'wechat', label: '微信支付', configured: true });
    }
    if (this.alipay.isConfigured()) {
      channels.push({ channel: 'alipay', label: '支付宝', configured: true });
    }
    if (this.mockEnabled()) {
      channels.push({ channel: 'mock', label: '开发模拟支付（开发模式）', configured: true });
    }
    return channels;
  }

  adapterFor(channel: string): ChannelAdapter {
    if (channel === 'wechat') return this.wechat;
    if (channel === 'alipay') return this.alipay;
    if (channel === 'mock') {
      throw new Error('[payment] mock 渠道无真实适配器，模拟履约由 Billing 处理');
    }
    throw new Error(`[payment] 未知支付渠道：${channel}`);
  }

  // —— 便捷透传：Billing 也可经 adapterFor 直接调适配器 ——

  createPayment(channel: string, input: PayOrderInput): Promise<CreatePaymentResult> {
    return this.adapterFor(channel).createPayment(input);
  }

  queryPayment(channel: string, orderNo: string): Promise<QueryPaymentResult> {
    return this.adapterFor(channel).queryPayment(orderNo);
  }

  closePayment(channel: string, orderNo: string): Promise<void> {
    return this.adapterFor(channel).closePayment(orderNo);
  }

  refund(
    channel: string,
    input: RefundInput,
  ): Promise<{ refundId?: string; status: string; raw?: any }> {
    return this.adapterFor(channel).refund(input);
  }

  /**
   * 处理渠道回调：验签/解密 → 落 payment_events 日志 → 返回 NotifyResult。
   * 验签失败也落一条 verified=0 的日志（排查伪造回调/配置错误），然后原样抛错，
   * 由控制器给渠道回失败响应触发重试。
   */
  async handleNotify(
    channel: string,
    headers: Record<string, any>,
    rawBody: Buffer | string,
    body: any,
  ): Promise<NotifyResult> {
    const adapter = this.adapterFor(channel);
    try {
      const result = await adapter.verifyNotify(headers, rawBody, body);
      this.logEvent({
        orderNo: result.orderNo,
        channel,
        eventType: result.eventType,
        payload: { headers, body, decrypted: result.raw },
        verified: true,
      });
      return result;
    } catch (e) {
      this.logEvent({
        // 验签失败时订单号不可信，仅作排查线索：支付宝表单里有明文 out_trade_no，
        // 微信在加密 resource 里拿不到，留空。
        orderNo: typeof body?.out_trade_no === 'string' ? body.out_trade_no : '',
        channel,
        eventType: 'verify_failed',
        payload: { headers, body, error: (e as Error).message },
        verified: false,
      });
      throw e;
    }
  }

  /** db 是否已打开：StorageService.onModuleInit 才建连接，跨模块钩子顺序不保证 */
  private get dbReady(): boolean {
    try {
      return !!this.storage?.db;
    } catch {
      return false;
    }
  }

  /** 惰性建表（仿 system/config.service 的 dbReady 模式，首次写日志前确保表存在） */
  private ensureTable(): boolean {
    if (this.tableReady) return true;
    if (!this.dbReady) return false;
    this.storage.exec(`
      CREATE TABLE IF NOT EXISTS payment_events (
        id         TEXT PRIMARY KEY,
        order_no   TEXT,
        channel    TEXT,
        event_type TEXT,
        payload    TEXT,
        verified   INTEGER DEFAULT 0,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(order_no, created_at);
    `);
    this.tableReady = true;
    return true;
  }

  /**
   * 落支付事件日志。日志失败绝不能影响回调主流程（渠道会因非成功应答重试，
   * 履约幂等的前提下重试无害，但无谓重试会放大重复履约压力），故全程吞错只告警。
   */
  private logEvent(event: {
    orderNo: string;
    channel: string;
    eventType: string;
    payload: any;
    verified: boolean;
  }): void {
    try {
      if (!this.ensureTable()) {
        this.logger.warn('[payment] 数据库尚未就绪，支付事件日志跳过');
        return;
      }
      const payload = sanitizePayload(event.payload).slice(0, PAYLOAD_MAX_CHARS);
      this.storage.run(
        'INSERT INTO payment_events (id,order_no,channel,event_type,payload,verified,created_at) VALUES (?,?,?,?,?,?,?)',
        randomUUID().replace(/-/g, ''),
        event.orderNo ?? '',
        event.channel,
        event.eventType,
        payload,
        event.verified ? 1 : 0,
        new Date().toISOString(),
      );
    } catch (e) {
      this.logger.warn(`[payment] 支付事件日志写入失败：${(e as Error).message}`);
    }
  }
}

/** 递归打码敏感键后序列化；循环引用/不可序列化时退回 String() */
export function sanitizePayload(payload: any): string {
  const seen = new WeakSet<object>();
  const walk = (value: any): any => {
    if (value === null || typeof value !== 'object') return value;
    if (Buffer.isBuffer(value)) return `<buffer ${value.length} bytes>`;
    if (seen.has(value)) return '<circular>';
    seen.add(value);
    if (Array.isArray(value)) return value.map(walk);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '***' : walk(v);
    }
    return out;
  };
  try {
    return JSON.stringify(walk(payload)) ?? '';
  } catch {
    return String(payload ?? '');
  }
}
