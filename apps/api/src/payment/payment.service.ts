import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AlipayAdapter,
  ChannelAdapter,
  CreatePaymentResult,
  MetaPaymentCore,
  NotifyResult,
  PAY_SCHEMA_SQL,
  PayOrderInput,
  PaymentConfigGetter,
  QueryPaymentResult,
  RefundInput,
  WechatAdapter,
  bizOrderNoAppCode,
  evaluateMockGate,
  evaluateRealChannelGate,
  isProductionEnv,
  normalizeCashierCheckout,
  sanitizePayload,
} from 'meta-payment-core';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { StorageService } from '../storage/storage.service';
import {
  PaymentChannelConfigService,
  checkoutKindDef,
  isAdapterSupported,
  normalizeCheckoutKind,
} from './payment-channel-config.service';

/**
 * 支付组件门面（梦媒宿主层）：渠道可用性、适配器分发、回调验签 + 事件日志。
 *
 * PAY1 起渠道适配器与统一契约来自共享内核 meta-payment-core（packages/meta-payment-core），
 * 本服务只做 Nest 接线：把 PaymentChannelConfigService 适配成内核的
 * PaymentConfigGetter 注入——商户参数维护在专用表 payment_channel_configs
 * （3102/payment，整段加密/脱敏/热生效），读表优先、旧配置中心键双读回落一版，
 * 密钥不进 env/聊天。渠道启用判定即表 status + 必填齐全（适配器 isConfigured）。
 * 对 Billing 的接口（availableChannels/adapterFor/handleNotify 等）保持不变。
 *
 * 边界：本服务不碰订单表、不做履约。回调验签通过后返回 NotifyResult，
 * 由控制器发 'order.paid' 事件，Billing 订阅后核对金额并履约（须按 orderNo 幂等，
 * 因为渠道在未收到成功应答时会重复回调）。
 *
 * 通用配置（canonical 全下划线）：payment_enabled 真实支付总开关、
 * payment_mock_enabled 模拟支付（仅开发联调，生产恒关）。真实新单 gate =
 * 总开关 + 渠道 status + 必填齐全 + 结算方式接通；总开关不挡已支付事件
 * 履约（handleNotify）与退款/查单执行。mock 不要求真实总开关，
 * 真正的 mock 履约由 Billing 侧处理，内核没有 mock 适配器。
 */

export interface AvailableChannel {
  channel: string;
  label: string;
  configured: boolean;
  /** 结算方式（内部值）与人话名称、收银台呈现形态（qr 二维码 / redirect 跳转） */
  checkout_kind?: string;
  checkout_label?: string;
  mode?: 'qr' | 'redirect' | null;
}

const PAYLOAD_MAX_CHARS = 4000;

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private tableReady = false;

  /** 共享内核实例：契约入口（createPayment 等 §3.2 接口）与适配器分发都经它 */
  readonly core: MetaPaymentCore;
  private readonly wechat: WechatAdapter;
  private readonly alipay: AlipayAdapter;

  constructor(
    private readonly config: DynamicConfigService,
    private readonly storage: StorageService,
    private readonly channelConfigs: PaymentChannelConfigService,
  ) {
    const getter: PaymentConfigGetter = {
      getString: (key) => this.channelConfigs.getString(key),
      getBool: (key) => this.channelConfigs.getBool(key),
    };
    const logger = {
      warn: (message: string) => this.logger.warn(message),
      log: (message: string) => this.logger.log(message),
      error: (message: string) => this.logger.error(message),
    };
    this.wechat = new WechatAdapter(getter, logger);
    this.alipay = new AlipayAdapter(getter, logger);
    this.core = new MetaPaymentCore({
      adapters: { wechat: this.wechat, alipay: this.alipay },
    });
  }

  /** 统一收银台入口总开关（契约 1.2，默认开；关掉只挡 quote/confirm 新单） */
  cashierEnabled(): boolean {
    try {
      return this.config.getBool('cashier_enabled', true);
    } catch {
      return true;
    }
  }

  /**
   * 契约 1.2 渠道清单：配置了但未开通的真实渠道也下发并明示原因，
   * 模拟支付仅非生产+开关开时下发且排最后，生产环境永不下发 mock。
   */
  checkoutChannels(): any[] {
    this.ensureTable();
    const states = this.channelConfigs.listChannels();
    const defs = [
      { channel: 'wechat', label: '微信支付', sort: 10, adapter: this.wechat },
      { channel: 'alipay', label: '支付宝', sort: 20, adapter: this.alipay },
    ] as const;
    const options: any[] = [];
    for (const def of defs) {
      const state = states.find((s: any) => s.row.channel_type === def.channel);
      const info = this.checkoutInfo(def.channel);
      const normalized = normalizeCashierCheckout(def.channel, info.checkout_kind);
      const presentation =
        normalized.presentation ?? (def.channel === 'wechat' ? 'qr_code' : 'redirect');
      const gate = evaluateRealChannelGate({
        cashier_enabled: this.cashierEnabled(),
        payment_enabled: this.realPaymentEnabled(),
        channel_enabled: state ? state.row.status === 1 : false,
        merchant_configured: def.adapter.isConfigured(),
        checkout_supported: Boolean(normalized.presentation && info.checkout_supported),
        block_reason: this.realChannelBlockReason(def.channel),
      });
      options.push({
        channel: def.channel,
        label: state?.row.name || def.label,
        icon: def.channel,
        checkout_kind: normalized.checkout_kind,
        presentation,
        checkout_label: presentation === 'qr_code' ? '扫码付款' : '跳转付款',
        available: gate.available,
        unavailable_reason: gate.unavailable_reason,
        sort: state?.row.sort_order ?? def.sort,
      });
    }
    const mockGate = evaluateMockGate({
      cashier_enabled: this.cashierEnabled(),
      payment_mock_enabled: this.mockEnabled(),
      is_production: isProductionEnv(process.env.NODE_ENV),
    });
    if (mockGate.available) {
      options.push({
        channel: 'mock',
        label: '模拟支付',
        icon: 'mock',
        checkout_kind: 'mock',
        presentation: 'mock',
        checkout_label: '模拟确认',
        available: true,
        unavailable_reason: null,
        sort: 90,
      });
    }
    return options.sort((a, b) => a.sort - b.sort);
  }

  /** 真实支付总开关（首次回填在渠道配置服务 ensure 时完成） */
  realPaymentEnabled(): boolean {
    try {
      this.channelConfigs.ensure();
      return !!this.config.getBool('payment_enabled');
    } catch {
      return false;
    }
  }

  /** 模拟支付有效值：开关开且非生产环境（生产忽略 DB/env 开启） */
  mockEnabled(): boolean {
    if (process.env.NODE_ENV === 'production') return false;
    try {
      return !!this.config.getBool('payment_mock_enabled');
    } catch {
      return false;
    }
  }

  /**
   * 真实渠道新单阻断原因（null = 可下单）：总开关/适配器/渠道启用/必填/结算接通
   * 任一不满足明示原因，收银台不展示、payOrder 不假下单。
   */
  realChannelBlockReason(channel: string): string | null {
    if (!this.realPaymentEnabled()) {
      return '真实支付已关闭（启用真实支付未开启），不可新下单，请联系管理员';
    }
    if (!isAdapterSupported(channel)) return '该渠道无运行时适配器，仅维护配置，不可下单';
    const state = this.channelConfigs.getChannel(channel);
    if (state && state.row.status !== 1) return '该支付渠道未启用，不可下单';
    const info = this.checkoutInfo(channel);
    if (!info.checkout_supported || !info.mode) {
      return `该渠道结算方式「${info.checkout_label}」暂未接通，不可下单`;
    }
    const adapter = channel === 'wechat' ? this.wechat : this.alipay;
    if (!adapter.isConfigured()) return '该支付渠道商户参数未配置齐全，不可下单';
    return null;
  }

  /**
   * 只返回可下单的真实渠道（总开关开 + 表 status=1 + 必填齐全 + 结算接通，
   * 未满足的不向用户展示、不假下单），按表 sort_order 排序，label 取表 name；
   * mock 有效时附带开发模拟渠道（不要求真实总开关）。
   */
  availableChannels(): AvailableChannel[] {
    this.ensureTable();
    const adapters: Record<string, ChannelAdapter> = {
      wechat: this.wechat,
      alipay: this.alipay,
    };
    const labels: Record<string, string> = { wechat: '微信支付', alipay: '支付宝' };
    // 通用渠道表按 sort_order 遍历；无适配器的渠道只维护配置，永不展示/下单
    const ordered = this.channelConfigs.listChannels();
    const sequence = ordered.length
      ? ordered
          .filter((s) => isAdapterSupported(s.row.channel_type))
          .map((s) => ({
            channel: s.row.channel_type,
            label: s.row.name || labels[s.row.channel_type] || s.row.channel_type,
            checkout_kind: normalizeCheckoutKind(s.row.channel_type, s.row.checkout_kind),
          }))
      : Object.keys(adapters).map((channel) => ({
          channel,
          label: labels[channel],
          checkout_kind: normalizeCheckoutKind(channel, ''),
        }));
    const channels: AvailableChannel[] = [];
    const realEnabled = this.realPaymentEnabled();
    for (const item of sequence) {
      if (!realEnabled) break;
      const def = checkoutKindDef(item.channel, item.checkout_kind);
      // 结算方式未接通（如微信 JSAPI）不进收银台，明示不可用而非假下单
      if (!def?.supported) continue;
      if (adapters[item.channel].isConfigured()) {
        channels.push({
          channel: item.channel,
          label: item.label,
          configured: true,
          checkout_kind: def.value,
          checkout_label: def.label,
          mode: def.mode,
        });
      }
    }
    if (this.mockEnabled()) {
      channels.push({ channel: 'mock', label: '模拟支付（开发模拟）', configured: true });
    }
    return channels;
  }

  adapterFor(channel: string): ChannelAdapter {
    if (channel === 'mock') {
      throw new Error('[payment] mock 渠道无真实适配器，模拟履约由 Billing 处理');
    }
    if (isAdapterSupported(channel)) return this.core.adapterFor(channel);
    throw new Error(`[payment] 渠道 ${channel} 无运行时适配器（仅维护配置，不可下单）`);
  }

  // —— 便捷透传：Billing 也可经 adapterFor 直接调适配器 ——

  /** 渠道当前结算方式信息（收银台呈现/下单回执用） */
  checkoutInfo(channel: string) {
    const state = this.channelConfigs.getChannel(channel);
    const kind = normalizeCheckoutKind(channel, state?.row.checkout_kind);
    const def = checkoutKindDef(channel, kind);
    return {
      checkout_kind: kind,
      checkout_label: def?.label ?? kind,
      checkout_supported: !!def?.supported,
      mode: def?.mode ?? null,
    };
  }

  /**
   * 按渠道 + 结算方式分发下单：呈现形态由后台配置的结算方式决定
   * （微信 Native→二维码、支付宝电脑网站→跳转、当面付扫码→二维码），
   * 不信任前端传入的 mode；未接通的结算方式明示不可用，绝不假下单。
   */
  createPayment(channel: string, input: PayOrderInput): Promise<CreatePaymentResult> {
    // 真实新单 gate 全量复核（总开关/启用/必填/结算接通），不信任调用方已查
    const block = this.realChannelBlockReason(channel);
    if (block) throw new Error(`[payment] ${block}`);
    const adapter = this.adapterFor(channel);
    const info = this.checkoutInfo(channel);
    return adapter.createPayment({ ...input, mode: info.mode! });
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

  /**
   * 惰性建表（仿 system/config.service 的 dbReady 模式，首次用前确保表存在）。
   * payment_events 是存量日志表（3102 订单详情在读）；pay_* 是 PAY0 契约表，
   * 过渡期落在梦媒库以 pay_ 前缀隔离，抽独立支付服务时整表迁移。
   */
  private ensureTable(): boolean {
    if (this.tableReady) return true;
    if (!this.dbReady) return false;
    try {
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
      this.storage.exec(PAY_SCHEMA_SQL);
    } catch (e) {
      this.logger.warn(`[payment] 支付表建表失败：${(e as Error).message}`);
      return false;
    }
    this.tableReady = true;
    return true;
  }

  /**
   * 落支付事件日志。日志失败绝不能影响回调主流程（渠道会因非成功应答重试，
   * 履约幂等的前提下重试无害，但无谓重试会放大重复履约压力），故全程吞错只告警。
   * 存量 payment_events 与契约 pay_events 双写，pay_events 写失败不影响存量日志。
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
      const createdAt = new Date().toISOString();
      this.storage.run(
        'INSERT INTO payment_events (id,order_no,channel,event_type,payload,verified,created_at) VALUES (?,?,?,?,?,?,?)',
        randomUUID().replace(/-/g, ''),
        event.orderNo ?? '',
        event.channel,
        event.eventType,
        payload,
        event.verified ? 1 : 0,
        createdAt,
      );
      try {
        this.storage.run(
          `INSERT INTO pay_events
             (id,app_code,biz_order_no,payment_no,channel,event_type,direction,payload,verified,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          randomUUID().replace(/-/g, ''),
          bizOrderNoAppCode(event.orderNo ?? '') ?? 'metadream',
          event.orderNo ?? '',
          '',
          event.channel,
          event.eventType,
          'channel_notify',
          payload,
          event.verified ? 1 : 0,
          createdAt,
        );
      } catch (e) {
        this.logger.warn(`[payment] pay_events 日志写入失败：${(e as Error).message}`);
      }
    } catch (e) {
      this.logger.warn(`[payment] 支付事件日志写入失败：${(e as Error).message}`);
    }
  }
}

/** 兼容旧导入路径；实现已抽入 meta-payment-core */
export { sanitizePayload };
