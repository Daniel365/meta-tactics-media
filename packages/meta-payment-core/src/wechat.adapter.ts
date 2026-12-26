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
 * 微信支付 APIv3 Native（扫码）适配器。
 *
 * 配置键（全部经注入的 PaymentConfigGetter 读取，宿主项目后台配置中心维护）：
 *   payment.wechat.enabled             开关
 *   payment.wechat.app_id              应用 AppID（公众号/小程序/开放平台，须与商户号绑定）
 *   payment.wechat.mch_id              商户号
 *   payment.wechat.api_v3_key          APIv3 密钥（32 字符，回调解密用）
 *   payment.wechat.cert_serial_no      商户 API 证书序列号（请求签名 serial_no）
 *   payment.wechat.private_key         商户 API 私钥 PEM（容忍无头尾 base64）
 *   payment.wechat.platform_public_key 微信支付公钥 PEM（回调/应答验签；新商户用「微信支付公钥」模式）
 *   payment.wechat.notify_url          支付结果回调地址（公网 HTTPS，指向 /api/payments/wechat/notify）
 *   payment.wechat.sandbox             沙箱标记——微信支付没有公开沙箱环境，
 *                                      此开关不改变域名，仅供上层区分环境/展示，
 *                                      联调靠真实商户号小额支付 + 配置开关控制。
 *
 * 签名：WECHATPAY2-SHA256-RSA2048，签名串 method\nurlPath\ntimestamp\nnonce\nbody\n，
 * 商户私钥 RSA-SHA256 签名后 base64。HTTP 用全局 fetch，超时 10s。
 */

const API_HOST = 'https://api.mch.weixin.qq.com';
const HTTP_TIMEOUT_MS = 10_000;
/** 回调时间戳允许的时钟偏移（秒），防重放；官方建议 5 分钟 */
const NOTIFY_TIMESTAMP_TOLERANCE_SEC = 300;

/** 微信请求签名串（纯函数，供自测与联调比对）。body 为实际发送的 JSON 字符串，GET 时为空串 */
export function wechatSignMessage(
  method: string,
  urlPath: string,
  timestamp: string,
  nonce: string,
  body: string,
): string {
  return `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
}

/** 微信回调/应答验签串（纯函数）：timestamp\nnonce\nrawBody\n */
export function wechatNotifySignMessage(
  timestamp: string,
  nonce: string,
  rawBody: string,
): string {
  return `${timestamp}\n${nonce}\n${rawBody}\n`;
}

/** 商户私钥 RSA-SHA256 签名，返回 base64（纯函数，供自测） */
export function signWechatMessage(privateKeyPem: string, message: string): string {
  return crypto
    .createSign('RSA-SHA256')
    .update(message, 'utf8')
    .sign(normalizePemKey(privateKeyPem, 'PRIVATE KEY'), 'base64');
}

/** 微信支付公钥 RSA-SHA256 验签（纯函数，供自测） */
export function verifyWechatSignature(
  publicKeyPem: string,
  message: string,
  signatureBase64: string,
): boolean {
  try {
    // 字段名「平台公钥/证书」：既支持微信支付公钥 PEM，也支持平台证书 PEM
    // （证书模式提取其公钥验签）；商户证书 apiclient_cert 不是平台证书，
    // 填错时验签仍会失败，由上层报明确配置错误。
    const pem = String(publicKeyPem ?? '').trim();
    const key = pem.includes('BEGIN CERTIFICATE')
      ? new crypto.X509Certificate(pem).publicKey
      : normalizePemKey(pem, 'PUBLIC KEY');
    return crypto
      .createVerify('RSA-SHA256')
      .update(message, 'utf8')
      .verify(key, signatureBase64, 'base64');
  } catch {
    return false;
  }
}

/**
 * 解密回调 resource（纯函数，供自测）：
 * AES-256-GCM，key = APIv3 密钥的 UTF-8 字节（32 字节），
 * nonce / associated_data 来自 resource，ciphertext 为 base64，
 * 末尾 16 字节是 GCM auth tag。
 */
export function decryptWechatResource(
  apiV3Key: string,
  resource: { ciphertext: string; nonce: string; associated_data?: string },
): any {
  const key = Buffer.from(String(apiV3Key ?? ''), 'utf8');
  if (key.length !== 32) {
    throw new Error(`[wechat] api_v3_key 必须是 32 字节，当前 ${key.length} 字节`);
  }
  const ciphertext = Buffer.from(String(resource?.ciphertext ?? ''), 'base64');
  if (ciphertext.length <= 16) {
    throw new Error('[wechat] 回调 resource.ciphertext 异常（过短）');
  }
  const authTag = ciphertext.subarray(ciphertext.length - 16);
  const data = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(resource.nonce ?? ''), 'utf8'));
  decipher.setAuthTag(authTag);
  if (resource.associated_data) {
    decipher.setAAD(Buffer.from(resource.associated_data, 'utf8'));
  }
  const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

interface WechatConfig {
  enabled: boolean;
  appId: string;
  mchId: string;
  apiV3Key: string;
  certSerialNo: string;
  privateKey: string;
  platformPublicKey: string;
  notifyUrl: string;
  sandbox: boolean;
}

export class WechatAdapter implements ChannelAdapter {
  readonly channel = 'wechat' as const;
  constructor(
    private readonly config: PaymentConfigGetter,
    private readonly logger: PaymentLogger = consolePaymentLogger,
  ) {}

  private cfg(): WechatConfig {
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
      enabled: bool('payment.wechat.enabled'),
      appId: str('payment.wechat.app_id'),
      mchId: str('payment.wechat.mch_id'),
      apiV3Key: str('payment.wechat.api_v3_key'),
      certSerialNo: str('payment.wechat.cert_serial_no'),
      privateKey: str('payment.wechat.private_key'),
      platformPublicKey: str('payment.wechat.platform_public_key'),
      notifyUrl: str('payment.wechat.notify_url'),
      sandbox: bool('payment.wechat.sandbox'),
    };
  }

  /** 缺失的必填配置键名（只报键名，绝不回显值） */
  private missingKeys(c: WechatConfig): string[] {
    const required: Array<[string, string]> = [
      ['payment.wechat.app_id', c.appId],
      ['payment.wechat.mch_id', c.mchId],
      ['payment.wechat.api_v3_key', c.apiV3Key],
      ['payment.wechat.cert_serial_no', c.certSerialNo],
      ['payment.wechat.private_key', c.privateKey],
      ['payment.wechat.platform_public_key', c.platformPublicKey],
      ['payment.wechat.notify_url', c.notifyUrl],
    ];
    const missing = required.filter(([, v]) => !v).map(([k]) => k);
    if (c.apiV3Key && Buffer.byteLength(c.apiV3Key, 'utf8') !== 32) {
      missing.push('payment.wechat.api_v3_key(须为32字节)');
    }
    return missing;
  }

  isConfigured(): boolean {
    const c = this.cfg();
    return c.enabled && this.missingKeys(c).length === 0;
  }

  private assertConfigured(): WechatConfig {
    const c = this.cfg();
    if (!c.enabled) throw new Error('[wechat] 微信支付未启用（payment.wechat.enabled=false）');
    const missing = this.missingKeys(c);
    if (missing.length) {
      throw new Error(`[wechat] 微信支付配置不完整，缺：${missing.join(', ')}`);
    }
    return c;
  }

  /**
   * 带签名的 APIv3 请求。urlPath 含 query string（签名覆盖完整 path+query）。
   * 应答带 Wechatpay-Signature 头时顺带验签，防中间人篡改应答。
   */
  private async request(
    method: 'GET' | 'POST',
    urlPath: string,
    bodyObj?: Record<string, any>,
  ): Promise<any> {
    const c = this.assertConfigured();
    const body = bodyObj ? JSON.stringify(bodyObj) : '';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = signWechatMessage(
      c.privateKey,
      wechatSignMessage(method, urlPath, timestamp, nonce, body),
    );
    const authorization =
      `WECHATPAY2-SHA256-RSA2048 mchid="${c.mchId}",nonce_str="${nonce}",` +
      `timestamp="${timestamp}",serial_no="${c.certSerialNo}",signature="${signature}"`;

    let res: Response;
    try {
      res = await fetch(`${API_HOST}${urlPath}`, {
        method,
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'meta-dream-payment/1.0',
        },
        body: method === 'POST' ? body : undefined,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(`[wechat] ${method} ${urlPath} 网络请求失败：${(e as Error).message}`);
    }

    const text = await res.text();
    let json: any = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        /* 非 JSON 应答在下面按 HTTP 状态报错 */
      }
    }
    // 应答验签：有签名头才验（204 关单应答无 body 时微信不带签名头）。
    // 错误应答先透传微信 code/message（如 NO_AUTH 产品未开通），验签失败只告警，
    // 否则平台公钥填错会把真实原因掩盖成无意义的 500；成功应答验签失败仍拦截。
    const respSignature = res.headers.get('wechatpay-signature');
    let verifyOk = true;
    if (respSignature) {
      const respTimestamp = res.headers.get('wechatpay-timestamp') ?? '';
      const respNonce = res.headers.get('wechatpay-nonce') ?? '';
      verifyOk = verifyWechatSignature(
        c.platformPublicKey,
        wechatNotifySignMessage(respTimestamp, respNonce, text),
        respSignature,
      );
    }
    if (!res.ok) {
      const code = json?.code ?? `HTTP_${res.status}`;
      const message = json?.message ?? text.slice(0, 200);
      if (!verifyOk) {
        this.logger.warn(
          `[wechat] ${method} ${urlPath} 应答验签失败（平台公钥/证书可能填错，如误填商户证书 apiclient_cert），微信原始错误 ${code}：${message}`,
        );
      }
      throw new Error(`[wechat] ${method} ${urlPath} 失败 ${code}：${message}`);
    }
    if (!verifyOk) {
      throw new Error(
        `[wechat] ${method} ${urlPath} 应答验签失败：平台公钥/证书配置错误（勿填商户证书 apiclient_cert，应填微信支付公钥或平台证书）或应答被篡改`,
      );
    }
    return json ?? {};
  }

  async createPayment(input: PayOrderInput): Promise<CreatePaymentResult> {
    assertAmountFen(input.amountFen);
    const c = this.assertConfigured();
    // sandbox 不改变域名：微信支付无公开沙箱，联调靠配置开关 + 小额真实支付控制
    if (c.sandbox) {
      this.logger.warn('[wechat] sandbox 标记开启，但微信无公开沙箱，仍请求正式域名');
    }
    const res = await this.request('POST', '/v3/pay/transactions/native', {
      appid: c.appId,
      mchid: c.mchId,
      // description 上限 127 字节，截断防渠道报错
      description: String(input.subject ?? '').slice(0, 120),
      out_trade_no: input.orderNo,
      notify_url: c.notifyUrl,
      // 契约 1.2：透传 attach 只放 payment_no（即商户订单号），不放商品/来源信息
      attach: String(input.orderNo).slice(0, 120),
      amount: { total: input.amountFen, currency: 'CNY' },
    });
    if (!res?.code_url) {
      throw new Error('[wechat] Native 下单成功但未返回 code_url');
    }
    return { channel: 'wechat', mode: 'qr', codeUrl: res.code_url, raw: res };
  }

  async queryPayment(orderNo: string): Promise<QueryPaymentResult> {
    const c = this.assertConfigured();
    const urlPath =
      `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}` +
      `?mchid=${encodeURIComponent(c.mchId)}`;
    const res = await this.request('GET', urlPath);
    const state = String(res?.trade_state ?? '');
    const status: QueryPaymentResult['status'] =
      state === 'SUCCESS'
        ? 'paid'
        : state === 'REFUND'
          ? 'refunded'
          : state === 'CLOSED' || state === 'REVOKED'
            ? 'closed'
            : state === 'PAYERROR'
              ? 'failed'
              : 'pending'; // NOTPAY / USERPAYING / ACCEPT 等
    return {
      status,
      tradeNo: res?.transaction_id,
      paidFen: typeof res?.amount?.total === 'number' ? res.amount.total : undefined,
      paidAt: res?.success_time,
      raw: res,
    };
  }

  async closePayment(orderNo: string): Promise<void> {
    const c = this.assertConfigured();
    await this.request(
      'POST',
      `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderNo)}/close`,
      { mchid: c.mchId },
    );
  }

  async refund(
    input: RefundInput,
  ): Promise<{ refundId?: string; status: string; raw?: any }> {
    assertAmountFen(input.amountFen, 'refund amountFen');
    assertAmountFen(input.totalFen, 'refund totalFen');
    this.assertConfigured();
    // 不传 notify_url：退款结果靠查单/对账确认，避免退款回调混进支付回调入口被误判为 order.paid
    const res = await this.request('POST', '/v3/refund/domestic/refunds', {
      out_trade_no: input.orderNo,
      out_refund_no: input.refundNo,
      ...(input.reason ? { reason: String(input.reason).slice(0, 80) } : {}),
      amount: { refund: input.amountFen, total: input.totalFen, currency: 'CNY' },
    });
    return { refundId: res?.refund_id, status: String(res?.status ?? 'UNKNOWN'), raw: res };
  }

  async verifyNotify(
    headers: Record<string, any>,
    rawBody: Buffer | string,
    body: any,
  ): Promise<NotifyResult> {
    const c = this.assertConfigured();
    const lower: Record<string, any> = {};
    for (const [k, v] of Object.entries(headers ?? {})) lower[k.toLowerCase()] = v;
    const timestamp = String(lower['wechatpay-timestamp'] ?? '');
    const nonce = String(lower['wechatpay-nonce'] ?? '');
    const signature = String(lower['wechatpay-signature'] ?? '');
    const serial = String(lower['wechatpay-serial'] ?? '');
    if (!timestamp || !nonce || !signature || !serial) {
      throw new Error('[wechat] 回调缺少 Wechatpay-Timestamp/Nonce/Signature/Serial 头');
    }
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > NOTIFY_TIMESTAMP_TOLERANCE_SEC) {
      throw new Error('[wechat] 回调时间戳超出允许偏移（疑似重放或服务器时钟不准）');
    }

    const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
    // 验签必须覆盖原始字节；rawBody 缺失时退回序列化 body，大概率验签失败——
    // 这是故意的：宁可让微信重试，也不能放行未经原始字节校验的回调。
    // 集成方须保证 main.ts 的 json parser verify 钩子把 req.rawBody 透传到控制器。
    const signedText = rawText || JSON.stringify(body ?? {});
    const ok = verifyWechatSignature(
      c.platformPublicKey,
      wechatNotifySignMessage(timestamp, nonce, signedText),
      signature,
    );
    if (!ok) {
      throw new Error('[wechat] 回调验签失败（平台公钥不匹配或回调被篡改）');
    }

    const payload = body && typeof body === 'object' ? body : JSON.parse(signedText);
    const eventType = String(payload?.event_type ?? '');
    if (eventType !== 'TRANSACTION.SUCCESS') {
      // 退款等其它事件不走支付履约；抛错让控制器回 FAIL，微信会重试——
      // 若后续接入退款回调，应在此按 event_type 分流而不是放行。
      throw new Error(`[wechat] 不支持的回调事件类型：${eventType || '(空)'}`);
    }
    if (!payload?.resource?.ciphertext) {
      throw new Error('[wechat] 回调缺少 resource.ciphertext');
    }
    const txn = decryptWechatResource(c.apiV3Key, payload.resource);
    if (txn?.appid !== c.appId || txn?.mchid !== c.mchId) {
      throw new Error('[wechat] 回调 appid/mchid 与配置不一致，拒绝履约');
    }
    if (txn?.trade_state && txn.trade_state !== 'SUCCESS') {
      throw new Error(`[wechat] 回调 trade_state 非 SUCCESS：${txn.trade_state}`);
    }
    const paidFen = txn?.amount?.total;
    if (!txn?.out_trade_no || !Number.isInteger(paidFen)) {
      throw new Error('[wechat] 回调解密结果缺少 out_trade_no 或 amount.total');
    }
    return {
      orderNo: String(txn.out_trade_no),
      tradeNo: txn.transaction_id ? String(txn.transaction_id) : undefined,
      paidFen,
      paidAt: txn.success_time ? String(txn.success_time) : undefined,
      eventType,
      raw: txn,
    };
  }
}
