/**
 * 支付渠道统一接口（支付组件骨架）。
 *
 * 设计约定：
 * - 金额一律以「分」为整数（amountFen / paidFen），渠道侧的元/分换算在各适配器内部完成，
 *   上层（业务项目）永远只见到分，避免浮点误差进入订单账目。
 * - 适配器只负责「与渠道通信 + 签名/验签/解密」，不碰订单表、不做履约；
 *   回调验签通过后由宿主项目把结果以 payment.paid 事件交给业务履约（梦媒现为 order.paid）。
 * - 所有商户参数（app_id、密钥、回调地址……）经注入的 PaymentConfigGetter 读取，
 *   代码里不写死任何商户密钥；未配置完整时 isConfigured() 返回 false，
 *   强行调用会抛带渠道前缀的 Error。
 * - 签名验签只用 Node 内置 crypto，不引入第三方 SDK。
 */

export interface PayOrderInput {
  /** 商户订单号（out_trade_no），全局唯一，渠道侧幂等键 */
  orderNo: string;
  /** 应付金额，单位：分，正整数 */
  amountFen: number;
  /** 商品标题（微信 description / 支付宝 subject） */
  subject: string;
  /** 附加描述（兼容保留；契约 1.2 透传 attach/passback_params 只放 payment_no，适配器不再用它做透传） */
  description?: string;
  /**
   * 期望的支付形态：'qr' = 扫码（微信 Native / 支付宝 precreate），
   * 'redirect' = 跳转收银台（支付宝 page pay）。
   * 不传时各适配器用自己的默认形态：微信 qr，支付宝 redirect(page)。
   */
  mode?: 'qr' | 'redirect';
}

export interface CreatePaymentResult {
  channel: string;
  mode: 'qr' | 'redirect' | 'form';
  /** mode='qr' 时的二维码内容（code_url / qr_code），前端据此渲染二维码 */
  codeUrl?: string;
  /** mode='redirect' 时的跳转地址（支付宝 page pay 签名 URL） */
  redirectUrl?: string;
  /** mode='form' 时的自动提交表单 HTML（当前两个适配器未使用，预留） */
  formHtml?: string;
  /** 渠道原始响应（已脱敏前原样返回，落日志前需经 PaymentService 脱敏） */
  raw?: any;
}

export interface QueryPaymentResult {
  status: 'pending' | 'paid' | 'closed' | 'failed' | 'refunded';
  /** 渠道交易号（微信 transaction_id / 支付宝 trade_no） */
  tradeNo?: string;
  /** 实付金额，单位：分 */
  paidFen?: number;
  /** 支付完成时间（渠道回传的原始字符串，未做时区转换） */
  paidAt?: string;
  raw?: any;
}

export interface RefundInput {
  orderNo: string;
  /** 商户退款单号（微信 out_refund_no / 支付宝 out_request_no），同一订单多次退款须唯一 */
  refundNo: string;
  /** 本次退款金额，单位：分 */
  amountFen: number;
  /** 订单总金额，单位：分（微信退款接口必填，支付宝不传渠道） */
  totalFen: number;
  reason?: string;
}

export interface NotifyResult {
  orderNo: string;
  tradeNo?: string;
  /** 实付金额，单位：分（业务履约前必须与订单应付金额核对） */
  paidFen: number;
  paidAt?: string;
  /** 渠道事件类型（微信 TRANSACTION.SUCCESS / 支付宝 TRADE_SUCCESS 等） */
  eventType: string;
  /** 解密/验签后的渠道原始数据 */
  raw: any;
}

export interface ChannelAdapter {
  channel: 'wechat' | 'alipay';
  /** enabled 且必填配置齐全才为 true；false 时不应向用户展示该渠道 */
  isConfigured(): boolean;
  createPayment(input: PayOrderInput): Promise<CreatePaymentResult>;
  queryPayment(orderNo: string): Promise<QueryPaymentResult>;
  closePayment(orderNo: string): Promise<void>;
  refund(input: RefundInput): Promise<{ refundId?: string; status: string; raw?: any }>;
  /**
   * 校验渠道回调（验签 + 解密 + app_id/mchid 核对）。
   * headers 为小写键的请求头对象；rawBody 为原始请求体（微信验签覆盖原始字节，
   * 绝不能用重新序列化的 JSON 代替）；body 为框架已解析的请求体。
   * 校验不通过一律抛 Error，调用方据此给渠道回失败响应触发重试。
   */
  verifyNotify(
    headers: Record<string, any>,
    rawBody: Buffer | string,
    body: any,
  ): Promise<NotifyResult>;
}

/**
 * 把配置里的密钥规整成 PEM。
 * 后台配置里粘贴密钥时经常只有 base64 正文（无 -----BEGIN----- 头尾），
 * 也可能带头尾但换行被压成空格/字面量 \n。这里统一容忍：
 * - 已含 BEGIN 头：只把字面量 \n 还原成真换行后原样返回；
 * - 无头尾：去掉全部空白后按 64 字符折行，包上指定类型的头尾。
 */
export function normalizePemKey(raw: string, kind: 'PRIVATE KEY' | 'PUBLIC KEY'): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.includes('-----BEGIN')) {
    return text.replace(/\\n/g, '\n');
  }
  const base64 = text.replace(/\s+/g, '');
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${kind}-----\n${lines.join('\n')}\n-----END ${kind}-----\n`;
}

/** 校验金额为正整数分；渠道接口对小数/负数只会回晦涩错误，提前在本地拦下 */
export function assertAmountFen(amountFen: number, label = 'amountFen'): void {
  if (!Number.isInteger(amountFen) || amountFen <= 0) {
    throw new Error(`${label} 必须是正整数（单位：分），收到 ${amountFen}`);
  }
}
