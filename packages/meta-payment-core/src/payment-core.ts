/**
 * MetaPaymentCore：统一契约（§3.2）的进程内实现——契约校验 + 渠道适配器分发。
 *
 * 持久化（pay_payments 落库、幂等重放返回同一支付单、payment_no 反查）
 * 由宿主注入 resolvePayment / onPaymentCreated 钩子承接；未注入时：
 * - createPayment 仍生成 payment_no 并真调渠道下单，但不落库（宿主自理关联）；
 * - 只给 paymentNo 的 query/close/refund 明示抛错，绝不猜测渠道与订单号。
 * 抽独立服务后这层逻辑原样搬入 meta-tactics-pay，钩子换成中心自己的 pay_ 表读写。
 *
 * 未配置渠道：适配器 isConfigured()=false 时 createPayment 直接抛错，
 * 不展示、不假下单（宿主收银台只展示 availableChannels() 里已配置的）。
 */

import type { ChannelAdapter } from './channel-adapter';
import { assertAmountFen } from './channel-adapter';
import {
  assertPaymentChannel,
  bizOrderNoAppCode,
  buildPaymentEvent,
  ChannelNotifyOutcome,
  ClosePaymentRequest,
  ClosePaymentResponse,
  CreatePaymentRequest,
  CreatePaymentResponse,
  generatePaymentNo,
  PaymentChannel,
  PaymentCore,
  QueryPaymentRequest,
  QueryPaymentResponse,
  RefundRequest,
  RefundResponse,
  validateCreatePaymentRequest,
} from './contract';

export interface ResolvedPayment {
  bizOrderNo: string;
  channel: PaymentChannel;
  /** 订单总金额分，退款时微信必填；解析不到可省，由 RefundRequest.totalFen 补 */
  totalFen?: number;
  appCode?: CreatePaymentRequest['appCode'];
}

export interface MetaPaymentCoreOptions {
  adapters: Partial<Record<PaymentChannel, ChannelAdapter>>;
  /** payment_no → 业务订单/渠道解析（宿主查 pay_payments） */
  resolvePayment?: (paymentNo: string) => Promise<ResolvedPayment | null> | ResolvedPayment | null;
  /** 下单成功后落 pay_payments 的钩子；抛错则整单失败，避免渠道已建单本地无记录 */
  onPaymentCreated?: (record: {
    paymentNo: string;
    request: CreatePaymentRequest;
    expireAt?: string;
  }) => Promise<void> | void;
  /** 存量订单号无项目前缀的宿主可关前缀校验（默认开，新项目勿关） */
  enforceOrderPrefix?: boolean;
}

export class MetaPaymentCore implements PaymentCore {
  constructor(private readonly options: MetaPaymentCoreOptions) {}

  adapterFor(channel: string): ChannelAdapter {
    const ch = assertPaymentChannel(channel);
    const adapter = this.options.adapters[ch];
    if (!adapter) throw new Error(`[payment] 渠道 ${ch} 未注册适配器`);
    return adapter;
  }

  /** 已配置完整的渠道（未配置的不向用户展示） */
  configuredChannels(): PaymentChannel[] {
    return (Object.keys(this.options.adapters) as PaymentChannel[]).filter((ch) =>
      this.options.adapters[ch]?.isConfigured(),
    );
  }

  async createPayment(req: CreatePaymentRequest): Promise<CreatePaymentResponse> {
    validateCreatePaymentRequest(req, {
      enforceOrderPrefix: this.options.enforceOrderPrefix,
    });
    const adapter = this.adapterFor(req.channel);
    if (!adapter.isConfigured()) {
      throw new Error(`[payment] 渠道 ${req.channel} 未配置商户参数，不下单`);
    }
    const paymentNo = generatePaymentNo(req.appCode);
    const expireAt =
      req.expireMinutes !== undefined
        ? new Date(Date.now() + req.expireMinutes * 60_000).toISOString()
        : undefined;
    const result = await adapter.createPayment({
      orderNo: req.bizOrderNo,
      amountFen: req.amountFen,
      subject: req.subject,
      description: req.description,
      mode: req.mode,
    });
    await this.options.onPaymentCreated?.({ paymentNo, request: req, expireAt });
    return {
      paymentNo,
      appCode: req.appCode,
      bizOrderNo: req.bizOrderNo,
      channel: req.channel,
      status: 'pending',
      payParams: {
        mode: result.mode,
        codeUrl: result.codeUrl,
        redirectUrl: result.redirectUrl,
        formHtml: result.formHtml,
      },
      expireAt,
    };
  }

  private async resolveTarget(input: {
    paymentNo?: string;
    bizOrderNo?: string;
    channel?: PaymentChannel;
  }): Promise<{ bizOrderNo: string; channel: PaymentChannel; totalFen?: number }> {
    if (input.bizOrderNo && input.channel) {
      return { bizOrderNo: input.bizOrderNo, channel: assertPaymentChannel(input.channel) };
    }
    if (input.paymentNo) {
      const resolved = await this.options.resolvePayment?.(input.paymentNo);
      if (!resolved) {
        throw new Error(
          `[payment] 无法解析 payment_no=${input.paymentNo}（宿主未注入 resolvePayment 或支付单不存在）`,
        );
      }
      return {
        bizOrderNo: input.bizOrderNo ?? resolved.bizOrderNo,
        channel: input.channel ?? resolved.channel,
        totalFen: resolved.totalFen,
      };
    }
    throw new Error('[payment] 必须提供 paymentNo，或 bizOrderNo + channel');
  }

  async queryPayment(req: QueryPaymentRequest): Promise<QueryPaymentResponse> {
    const target = await this.resolveTarget(req);
    const q = await this.adapterFor(target.channel).queryPayment(target.bizOrderNo);
    return {
      status: q.status === 'refunded' ? 'refunded' : q.status,
      paymentNo: req.paymentNo,
      bizOrderNo: target.bizOrderNo,
      channel: target.channel,
      channelTradeNo: q.tradeNo,
      paidAt: q.paidAt,
      paidAmountFen: q.paidFen,
    };
  }

  async closePayment(req: ClosePaymentRequest): Promise<ClosePaymentResponse> {
    const target = await this.resolveTarget(req);
    await this.adapterFor(target.channel).closePayment(target.bizOrderNo);
    return { status: 'closed', paymentNo: req.paymentNo, bizOrderNo: target.bizOrderNo };
  }

  async refund(req: RefundRequest): Promise<RefundResponse> {
    assertAmountFen(req.amountFen, 'refund amountFen');
    if (!String(req.refundNo ?? '')) throw new Error('[payment] 退款缺 refundNo（业务侧生成、幂等）');
    const target = await this.resolveTarget(req);
    const totalFen = req.totalFen ?? target.totalFen;
    if (target.channel === 'wechat' && totalFen === undefined) {
      throw new Error('[payment] 微信退款必须提供 totalFen（订单总金额分）');
    }
    const r = await this.adapterFor(target.channel).refund({
      orderNo: target.bizOrderNo,
      refundNo: req.refundNo,
      amountFen: req.amountFen,
      totalFen: totalFen ?? req.amountFen,
      reason: req.reason,
    });
    return {
      refundNo: req.refundNo,
      refundStatus: r.status,
      channelRefundId: r.refundId,
      paymentNo: req.paymentNo,
      bizOrderNo: target.bizOrderNo,
    };
  }

  /**
   * 渠道回调入口：验签/解密/核对在适配器内完成（不降级），
   * 这里归一化成 payment.paid 事件。验签失败原样抛错，宿主给渠道回失败响应触发重试，
   * 并落 verified=0 日志排查伪造回调。
   */
  async handleChannelNotify(
    channel: PaymentChannel,
    rawBody: Buffer | string,
    headers: Record<string, any>,
    body?: any,
  ): Promise<ChannelNotifyOutcome> {
    const ch = assertPaymentChannel(channel);
    const notify = await this.adapterFor(ch).verifyNotify(headers, rawBody, body);
    const appCode = bizOrderNoAppCode(notify.orderNo);
    if (!appCode) {
      // 前缀推导不出 appCode 时绝不猜测归属（误导履约）；存量无前缀订单的宿主
      // 应走适配器直连 + 自行组事件，不要走本契约入口。
      throw new Error(
        `[payment] 回调订单号 ${notify.orderNo} 无项目前缀，无法归一化 payment.paid 事件`,
      );
    }
    const event = buildPaymentEvent({
      type: 'payment.paid',
      appCode,
      bizOrderNo: notify.orderNo,
      channel: ch,
      channelTradeNo: notify.tradeNo,
      amountFen: notify.paidFen,
      paidAt: notify.paidAt,
    });
    return {
      channel: ch,
      bizOrderNo: notify.orderNo,
      channelTradeNo: notify.tradeNo,
      paidAmountFen: notify.paidFen,
      paidAt: notify.paidAt,
      channelEventType: notify.eventType,
      raw: notify.raw,
      event,
    };
  }
}
