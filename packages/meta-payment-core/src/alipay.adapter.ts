import * as crypto from 'node:crypto';
import { consolePaymentLogger, PaymentConfigGetter, PaymentLogger } from './config';
import {
  ChannelAdapter,
  CreatePaymentResult,
  NotifyResult,
  PayOrderInput,
  QueryPaymentResult,
  RefundInput,
  assertAmountFen,
  normalizePemKey,
} from './channel-adapter';

/**
 * 支付宝 RSA2 适配器（电脑网站支付 page pay 为默认，precreate 扫码可选）。
 *
 * 配置键（全部经注入的 PaymentConfigGetter 读取，宿主项目后台配置中心维护）：
 *   payment.alipay.enabled           开关
 *   payment.alipay.app_id            应用 APPID
 *   payment.alipay.private_key       应用私钥 PEM（容忍无头尾 base64）
 *   payment.alipay.alipay_public_key 支付宝公钥 PEM（回调/应答验签）
 *   payment.alipay.notify_url        异步回调地址（公网，指向 /api/payments/alipay/notify）
 *   payment.alipay.return_url        同步跳转地址（page pay 支付完跳回的页面，可选）
 *   payment.alipay.sandbox           true 走沙箱网关 openapi-sandbox.dl.alipaydev.com
 *
 * 签名：参数按 key 字典序拼 k=v&k=v（排除 sign 与空值；请求签名包含 sign_type，
 * 回调验签排除 sign 与 sign_type），RSA-SHA256 私钥签名 base64，sign_type=RSA2。
 * 金额：渠道侧为元（字符串，两位小数），本地一律分（整数），换算走字符串解析防浮点。
 */

const GATEWAY_PROD = 'https://openapi.alipay.com/gateway.do';
const GATEWAY_SANDBOX = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const HTTP_TIMEOUT_MS = 10_000;

/**
 * 支付宝签名内容（纯函数，供自测）。
 * 请求签名：排除 sign 与空值，sign_type 参与签名（官方规则）。
 */
export function alipaySignContent(params: Record<string, any>): string {
  return Object.keys(params)
    .filter((k) => k !== 'sign' && params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${typeof params[k] === 'object' ? JSON.stringify(params[k]) : String(params[k])}`)
    .join('&');
}

/** 支付宝回调验签内容（纯函数）：在请求规则基础上再排除 sign_type */
export function alipayNotifySignContent(params: Record<string, any>): string {
  const rest: Record<string, any> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (k !== 'sign_type') rest[k] = v;
  }
  return alipaySignContent(rest);
}

/** 应用私钥 RSA-SHA256 签名，返回 base64（纯函数，供自测） */
export function signAlipayContent(privateKeyPem: string, content: string): string {
  return crypto
    .createSign('RSA-SHA256')
    .update(content, 'utf8')
    .sign(normalizePemKey(privateKeyPem, 'PRIVATE KEY'), 'base64');
}

/** 支付宝公钥 RSA-SHA256 验签（纯函数，供自测） */
export function verifyAlipaySignature(
  publicKeyPem: string,
  content: string,
  signatureBase64: string,
): boolean {
  try {
    return crypto
      .createVerify('RSA-SHA256')
      .update(content, 'utf8')
      .verify(normalizePemKey(publicKeyPem, 'PUBLIC KEY'), signatureBase64, 'base64');
  } catch {
    return false;
  }
}

/**
 * 元（字符串）转分（纯函数，供自测）。字符串解析，绝不走浮点：
 * '0.01'→1，'10'→1000，'10.5'→1050。超过两位小数/非法格式抛错。
 */
export function yuanToFen(yuan: string | number): number {
  const text = String(yuan ?? '').trim();
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error(`[alipay] 金额格式非法（元）：${text || '(空)'}`);
  const fen = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
  if (!Number.isSafeInteger(fen)) throw new Error(`[alipay] 金额超出安全范围：${text}`);
  return fen;
}

/** 分转元字符串（纯函数，供自测）：整数运算格式化，1050→'10.50' */
export function fenToYuan(fen: number): string {
  assertAmountFen(fen);
  return `${Math.floor(fen / 100)}.${String(fen % 100).padStart(2, '0')}`;
}

/** 支付宝公共参数 timestamp 格式 yyyy-MM-dd HH:mm:ss（服务器本地时区，部署机应在 Asia/Shanghai） */
export function formatAlipayTimestamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ` +
    `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
  );
}

/**
 * 从网关应答原文中截取 `<method>_response` 节点的原始 JSON 子串（纯函数，供自测）。
 * 支付宝应答签名覆盖该节点的原始 JSON 文本，重新序列化会因键序/空格验签失败，
 * 必须按字节截取：定位节点键后做带字符串感知的括号配平。
 */
export function extractAlipayResponseNode(rawText: string, nodeKey: string): string | null {
  const marker = `"${nodeKey}"`;
  const keyAt = rawText.indexOf(marker);
  if (keyAt < 0) return null;
  const start = rawText.indexOf('{', keyAt + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < rawText.length; i++) {
    const ch = rawText[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return rawText.slice(start, i + 1);
    }
  }
  return null;
}

interface AlipayConfig {
  enabled: boolean;
  appId: string;
  privateKey: string;
  alipayPublicKey: string;
  notifyUrl: string;
  returnUrl: string;
  sandbox: boolean;
}

export class AlipayAdapter implements ChannelAdapter {
  readonly channel = 'alipay' as const;
  constructor(
    private readonly config: PaymentConfigGetter,
    private readonly logger: PaymentLogger = consolePaymentLogger,
  ) {}

  private cfg(): AlipayConfig {
    const str = (key: string) => {
      try {
        return String(this.config.getString(key) ?? '').trim();
      } catch {
        return '';
      }
    };
    const bool = (key: string) => {
      try {
        return !!this.config.getBool(key);
      } catch {
        return false;
      }
    };
    return {
      enabled: bool('payment.alipay.enabled'),
      appId: str('payment.alipay.app_id'),
      privateKey: str('payment.alipay.private_key'),
      alipayPublicKey: str('payment.alipay.alipay_public_key'),
      notifyUrl: str('payment.alipay.notify_url'),
      returnUrl: str('payment.alipay.return_url'),
      sandbox: bool('payment.alipay.sandbox'),
    };
  }

  /** 缺失的必填配置键名（return_url 可选，不计入必填） */
  private missingKeys(c: AlipayConfig): string[] {
    const required: Array<[string, string]> = [
      ['payment.alipay.app_id', c.appId],
      ['payment.alipay.private_key', c.privateKey],
      ['payment.alipay.alipay_public_key', c.alipayPublicKey],
      ['payment.alipay.notify_url', c.notifyUrl],
    ];
    return required.filter(([, v]) => !v).map(([k]) => k);
  }

  isConfigured(): boolean {
    const c = this.cfg();
    return c.enabled && this.missingKeys(c).length === 0;
  }

  private assertConfigured(): AlipayConfig {
    const c = this.cfg();
    if (!c.enabled) throw new Error('[alipay] 支付宝未启用（payment.alipay.enabled=false）');
    const missing = this.missingKeys(c);
    if (missing.length) {
      throw new Error(`[alipay] 支付宝配置不完整，缺：${missing.join(', ')}`);
    }
    return c;
  }

  private gateway(c: AlipayConfig): string {
    return c.sandbox ? GATEWAY_SANDBOX : GATEWAY_PROD;
  }

  /** 组装公共参数 + biz_content 并签名，返回可直接 form 编码的参数表 */
  private buildSignedParams(
    c: AlipayConfig,
    method: string,
    bizContent: Record<string, any>,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    const params: Record<string, string> = {
      app_id: c.appId,
      method,
      format: 'JSON',
      charset: 'utf-8',
      sign_type: 'RSA2',
      timestamp: formatAlipayTimestamp(),
      version: '1.0',
      biz_content: JSON.stringify(bizContent),
      ...extra,
    };
    params.sign = signAlipayContent(c.privateKey, alipaySignContent(params));
    return params;
  }

  /**
   * 服务端调用网关（precreate/query/close/refund）。
   * 返回应答节点对象；code 非 10000 时抛带 sub_code 的 Error，
   * 但把节点挂在 error.raw 上，供 query 对「交易不存在」等做特殊映射。
   */
  private async callGateway(
    method: string,
    bizContent: Record<string, any>,
    extra: Record<string, string> = {},
  ): Promise<any> {
    const c = this.assertConfigured();
    let res: Response;
    try {
      res = await fetch(this.gateway(c), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: new URLSearchParams(this.buildSignedParams(c, method, bizContent, extra)).toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(`[alipay] ${method} 网络请求失败：${(e as Error).message}`);
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`[alipay] ${method} 应答非 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`);
    }
    const nodeKey = `${method.replace(/\./g, '_')}_response`;
    const node = json?.[nodeKey] ?? json?.error_response;
    if (!node) {
      throw new Error(`[alipay] ${method} 应答缺少 ${nodeKey} 节点`);
    }
    // 应答验签：签名覆盖应答节点原始 JSON 子串
    if (json.sign) {
      const nodeText = extractAlipayResponseNode(text, json[nodeKey] ? nodeKey : 'error_response');
      if (nodeText && !verifyAlipaySignature(c.alipayPublicKey, nodeText, String(json.sign))) {
        throw new Error(`[alipay] ${method} 应答验签失败，疑似支付宝公钥配置错误或应答被篡改`);
      }
    }
    if (String(node.code) !== '10000') {
      const err = new Error(
        `[alipay] ${method} 失败 ${node.code ?? ''} ${node.sub_code ?? ''}：${node.sub_msg ?? node.msg ?? ''}`,
      ) as Error & { raw?: any };
      err.raw = node;
      throw err;
    }
    return node;
  }

  async createPayment(input: PayOrderInput): Promise<CreatePaymentResult> {
    assertAmountFen(input.amountFen);
    const c = this.assertConfigured();
    const totalAmount = fenToYuan(input.amountFen);

    if (input.mode === 'qr') {
      // alipay.trade.precreate：服务端下单拿 qr_code，前端渲染二维码扫码付
      const node = await this.callGateway(
        'alipay.trade.precreate',
        {
          out_trade_no: input.orderNo,
          total_amount: totalAmount,
          subject: String(input.subject ?? '').slice(0, 120),
          body: String(input.subject ?? '').slice(0, 120),
          // 契约 1.2：透传 passback_params 只放 payment_no（即商户订单号）
          passback_params: encodeURIComponent(String(input.orderNo)),
        },
        { notify_url: c.notifyUrl },
      );
      if (!node?.qr_code) throw new Error('[alipay] precreate 成功但未返回 qr_code');
      return { channel: 'alipay', mode: 'qr', codeUrl: node.qr_code, raw: node };
    }

    // 默认 alipay.trade.page.pay：拼签名 URL，前端整页跳转支付宝收银台，无服务端请求
    const params = this.buildSignedParams(
      c,
      'alipay.trade.page.pay',
      {
        out_trade_no: input.orderNo,
        product_code: 'FAST_INSTANT_TRADE_PAY',
        total_amount: totalAmount,
        subject: String(input.subject ?? '').slice(0, 120),
        body: String(input.subject ?? '').slice(0, 120),
        passback_params: encodeURIComponent(String(input.orderNo)),
      },
      {
        notify_url: c.notifyUrl,
        ...(c.returnUrl ? { return_url: c.returnUrl } : {}),
      },
    );
    const redirectUrl = `${this.gateway(c)}?${new URLSearchParams(params).toString()}`;
    return { channel: 'alipay', mode: 'redirect', redirectUrl, raw: { method: 'alipay.trade.page.pay' } };
  }

  async queryPayment(orderNo: string): Promise<QueryPaymentResult> {
    let node: any;
    try {
      node = await this.callGateway('alipay.trade.query', { out_trade_no: orderNo });
    } catch (e) {
      // page pay 在用户打开收银台前支付宝侧无此交易，轮询场景应视为待支付而非失败
      if ((e as any)?.raw?.sub_code === 'ACQ.TRADE_NOT_EXIST') {
        return { status: 'pending', raw: (e as any).raw };
      }
      throw e;
    }
    const tradeStatus = String(node?.trade_status ?? '');
    const status: QueryPaymentResult['status'] =
      tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED'
        ? 'paid'
        : tradeStatus === 'TRADE_CLOSED'
          ? 'closed'
          : 'pending'; // WAIT_BUYER_PAY 等
    return {
      status,
      tradeNo: node?.trade_no,
      paidFen: node?.total_amount ? yuanToFen(node.total_amount) : undefined,
      paidAt: node?.send_pay_date,
      raw: node,
    };
  }

  async closePayment(orderNo: string): Promise<void> {
    try {
      await this.callGateway('alipay.trade.close', { out_trade_no: orderNo });
    } catch (e) {
      // 交易不存在 = 本来就没付成，关单目标已达成，幂等放行
      if ((e as any)?.raw?.sub_code === 'ACQ.TRADE_NOT_EXIST') return;
      throw e;
    }
  }

  async refund(
    input: RefundInput,
  ): Promise<{ refundId?: string; status: string; raw?: any }> {
    assertAmountFen(input.amountFen, 'refund amountFen');
    const node = await this.callGateway('alipay.trade.refund', {
      out_trade_no: input.orderNo,
      refund_amount: fenToYuan(input.amountFen),
      // out_request_no 标识一次退款请求，同一订单多次部分退款必须各不相同
      out_request_no: input.refundNo,
      ...(input.reason ? { refund_reason: String(input.reason).slice(0, 80) } : {}),
    });
    return {
      refundId: node?.trade_no,
      status: node?.fund_change === 'Y' ? 'SUCCESS' : 'PROCESSING',
      raw: node,
    };
  }

  async verifyNotify(
    headers: Record<string, any>,
    rawBody: Buffer | string,
    body: any,
  ): Promise<NotifyResult> {
    const c = this.assertConfigured();
    // 支付宝回调是 application/x-www-form-urlencoded，框架解析后在 body；
    // body 为空时从 rawBody 兜底解析（集成方未挂 urlencoded parser 时仍可工作）
    let params: Record<string, any> =
      body && typeof body === 'object' && Object.keys(body).length ? { ...body } : {};
    if (!Object.keys(params).length) {
      const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
      params = Object.fromEntries(new URLSearchParams(rawText));
    }
    // 表单值可能被解析成数组/对象（extended parser），统一压成字符串再验签
    for (const [k, v] of Object.entries(params)) {
      params[k] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
    }
    const sign = String(params.sign ?? '');
    if (!sign) throw new Error('[alipay] 回调缺少 sign');
    const ok = verifyAlipaySignature(c.alipayPublicKey, alipayNotifySignContent(params), sign);
    if (!ok) {
      throw new Error('[alipay] 回调验签失败（支付宝公钥不匹配或回调被篡改）');
    }
    if (String(params.app_id ?? '') !== c.appId) {
      throw new Error('[alipay] 回调 app_id 与配置不一致，拒绝履约');
    }
    const tradeStatus = String(params.trade_status ?? '');
    if (tradeStatus !== 'TRADE_SUCCESS' && tradeStatus !== 'TRADE_FINISHED') {
      // WAIT_BUYER_PAY / TRADE_CLOSED 等通知不履约；抛错回 'failure' 后支付宝会重试，
      // 若后续要处理关单通知，应在此按 trade_status 分流而不是放行。
      throw new Error(`[alipay] 回调 trade_status 非成功状态：${tradeStatus || '(空)'}`);
    }
    if (!params.out_trade_no || !params.total_amount) {
      throw new Error('[alipay] 回调缺少 out_trade_no 或 total_amount');
    }
    return {
      orderNo: String(params.out_trade_no),
      tradeNo: params.trade_no ? String(params.trade_no) : undefined,
      paidFen: yuanToFen(String(params.total_amount)),
      paidAt: params.gmt_payment ? String(params.gmt_payment) : undefined,
      eventType: tradeStatus,
      raw: params,
    };
  }
}
