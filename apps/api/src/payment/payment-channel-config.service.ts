import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import {
  DynamicConfigService,
  decryptValue,
  encryptValue,
  maskValue,
} from '../config-center/dynamic-config.service';
import { CONFIG_SCHEMAS, type ConfigSchemaItem } from '../config-center/config-schemas';
import { StorageService } from '../storage/storage.service';

/**
 * 支付渠道配置专用表 payment_channel_configs（学神泉 paymentChannelConfig 形态，
 * 只学形态不抄代码；三端统一 schema，勿改名）。通用渠道维护，不锁平台：
 *
 * - 一行一渠道：(app_code, channel_type) 唯一，本端 app_code='metadream'；
 *   channel_type 自由填写（wechat/alipay 只是迁移进来的两行数据）；
 *   checkout_kind 是结算方式（见 CHECKOUT_CATALOG）：已知渠道按目录校验
 *   组合合法性并决定运行时分发/必填/模板，未知渠道自由填写仅作标注；
 * - status 启停、sort_order 排序、name/description 进主表（中文单语，
 *   不建神泉的翻译表，此为与神泉的差异）；
 * - 商户参数 config 为任意键值 JSON，整段 AES-256-GCM 加密存 config_encrypted，
 *   复用配置中心主密钥机制（CONFIG_MASTER_KEY 派生，enc:v1: 格式）；无主密钥时
 *   与配置中心一致走开发期明文回落并告警，生产必须配主密钥；
 * - extra 为任意 JSON（来源/更新人等非契约信息也存这里）。
 *
 * 运行时适配器按 channel_type + checkout_kind 分发（当前微信 Native 扫码、
 * 支付宝电脑网站/当面付扫码已接通）：合法但未接通的结算方式（如微信 JSAPI）
 * 可保存配置但明示不可下单；未知渠道只维护配置、明示无适配器；
 * 两者都永不进收银台、不假装可用、不假下单。
 *
 * 双读策略（过渡一版）：已知渠道读表优先，行/字段缺失时回落旧配置中心
 * payment.wechat.* / payment.alipay.* 键；保存与 JSON 导入一律写表。
 * 通用项（真实支付总开关/模拟支付/订单超时/退款审核）非渠道属性，继续留
 * 配置中心，canonical 全下划线（payment_enabled 等），旧 payment.* 点分键
 * 与旧 general 短键（order_timeout_minutes 等）双读/导入兼容，写入与 JSON
 * 导出只出 canonical，general 段键名即 canonical 全名。
 *
 * 种子迁移：表为空时从配置中心现值迁入 wechat/alipay 两行（密钥只在进程内
 * 解密后整段加密搬运，绝不进日志/响应）；迁移写行前先 VACUUM INTO 备份 DB。
 * 表非空后不再自动补行，删除渠道不会被种子复活（删光两行则下次访问重新迁移）。
 */

export const PAYMENT_APP_CODE = 'metadream';
export const PAYMENT_JSON_VERSION = 1;
/** 密钥导出一律此掩码占位，绝不明文；导入遇掩码/空串保留原密钥 */
export const PAYMENT_SECRET_MASK = '********';
/** 已有运行时适配器实现的渠道（其余渠道只维护配置） */
export const ADAPTER_CHANNELS = ['wechat', 'alipay'] as const;
/** 旧配置中心迁移来源渠道（种子数据，不是枚举限制） */
const SEED_CHANNELS = ['wechat', 'alipay'] as const;

const SEED_DEFAULTS: Record<
  string,
  { name: string; description: string; checkout_kind: string; sort_order: number }
> = {
  wechat: { name: '微信支付', description: '微信支付商户参数（Native二维码）', checkout_kind: 'native', sort_order: 10 },
  alipay: { name: '支付宝', description: '支付宝商户参数（官方支付）', checkout_kind: 'page', sort_order: 20 },
};

const CHANNEL_TYPE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
/** 通用渠道 config 中按密钥对待的键名（掩码/只写保留语义） */
const SECRET_KEY_RE = /secret|private|password|passwd|token|credential|api_?key|_key$|^key$/i;

export function isAdapterSupported(channel: string): boolean {
  return (ADAPTER_CHANNELS as readonly string[]).includes(channel);
}

/* ---------------- 结算方式目录（单一事实源） ----------------
 * checkout_kind 不是摆设：已知渠道的结算方式在此登记人话名称、收银台呈现
 * 形态（mode）、是否已接通、场景说明、必填商户参数与模板键。
 * - supported=true：运行时按 kind 分发适配器（微信 Native→扫码二维码，
 *   支付宝电脑网站→跳转收银台、当面付扫码→二维码）；
 * - supported=false：该渠道真实存在的结算产品，但适配器暂未接通，
 *   可保存配置，后台/收银台明示不可下单，绝不假下单；
 * - 目录外的组合（如支付宝选 Native、微信选电脑网站）保存时直接拒绝。
 * 模板键以现有适配器实际读取的 config 键为准（meta-payment-core
 * wechat/alipay adapter 的 cfg()），不 invent 适配器不读的键。
 */
export interface CheckoutKindDef {
  value: string;
  /** 人话名称，后台下拉/列表/收银台统一用它，不展示英文键名 */
  label: string;
  /** 收银台呈现形态；未接通为 null */
  mode: 'qr' | 'redirect' | null;
  supported: boolean;
  /** 场景说明（需要什么场景/为什么不可用），人话 */
  scene_note: string;
  /** 该结算方式必填的商户参数键（随方式变化） */
  required_fields: string[];
  /** 一键填充模板键（必填 + 常用可选，只填键名空值） */
  template_fields: string[];
}

const WECHAT_REQUIRED = [
  'app_id', 'mch_id', 'api_v3_key', 'cert_serial_no',
  'private_key', 'platform_public_key', 'notify_url',
];
// 模板键按神泉 console 表单顺序（App ID→商户号→商户证书序列号→API v3 Key→
// 商户私钥→平台公钥/证书→平台证书序列号→支付/退款回调地址→回调容差），
// 存储/模板/JSON/API 契约键一律 snake_case；旧 camelCase 键读/保存/导入时
// 归一化兼容（见 CONFIG_KEY_ALIASES），保存与导出只写 snake_case。
// 微信 API Base 地址不设配置项：运行时适配器写死官方域名
// https://api.mch.weixin.qq.com（meta-payment-core wechat adapter API_HOST），
// 存量 api_base/apiBase 等旧键读时剥离、保存不回写。沙箱为本端附加项，排最后。
// 地址类预填官方默认，密钥空，回调容差默认 300 秒。
const WECHAT_TEMPLATE = [
  'app_id', 'mch_id', 'cert_serial_no', 'api_v3_key', 'private_key',
  'platform_public_key', 'platform_cert_serial_no', 'notify_url',
  'refund_notify_url', 'webhook_tolerance_seconds', 'sandbox',
];
const ALIPAY_TEMPLATE = [
  'app_id', 'private_key', 'alipay_public_key', 'gateway_url', 'notify_url',
  'return_url', 'sandbox',
];
const TEMPLATE_DEFAULTS: Record<string, unknown> = {
  webhook_tolerance_seconds: 300,
  gateway_url: 'https://openapi.alipay.com/gateway.do',
};
const ALIPAY_REQUIRED = ['app_id', 'private_key', 'alipay_public_key', 'notify_url'];

export const CHECKOUT_CATALOG: Record<string, { label: string; kinds: CheckoutKindDef[] }> = {
  wechat: {
    label: '微信支付',
    kinds: [
      {
        value: 'native', label: 'Native二维码', mode: 'qr', supported: true,
        scene_note: '用户用微信扫一扫付款，收银台展示二维码；必须配置支付回调地址接收结果通知',
        required_fields: WECHAT_REQUIRED, template_fields: WECHAT_TEMPLATE,
      },
      {
        value: 'jsapi', label: '官方支付·公众号（JSAPI）', mode: null, supported: false,
        scene_note: '需公众号应用编号与用户 openid 场景（微信内打开页面付款），适配器暂未接通，不可下单',
        required_fields: WECHAT_REQUIRED, template_fields: WECHAT_TEMPLATE,
      },
      {
        value: 'miniprogram', label: '官方支付·小程序', mode: null, supported: false,
        scene_note: '需小程序应用编号与用户 openid 场景（小程序内付款），适配器暂未接通，不可下单',
        required_fields: WECHAT_REQUIRED, template_fields: WECHAT_TEMPLATE,
      },
      {
        value: 'h5', label: '官方支付·手机浏览器（H5）', mode: null, supported: false,
        scene_note: '需在微信商户平台配置 H5 支付域名（手机浏览器唤起微信付款），适配器暂未接通，不可下单',
        required_fields: WECHAT_REQUIRED, template_fields: WECHAT_TEMPLATE,
      },
      {
        value: 'app', label: '官方支付·App', mode: null, supported: false,
        scene_note: '需开放平台移动应用编号（自有 App 内唤起微信付款），适配器暂未接通，不可下单',
        required_fields: WECHAT_REQUIRED, template_fields: WECHAT_TEMPLATE,
      },
    ],
  },
  alipay: {
    label: '支付宝',
    kinds: [
      {
        value: 'page', label: '官方支付·电脑网站', mode: 'redirect', supported: true,
        scene_note: '电脑浏览器跳转支付宝收银台付款；同步返回地址可选，支付结果以异步通知为准',
        required_fields: ALIPAY_REQUIRED,
        template_fields: ALIPAY_TEMPLATE,
      },
      {
        value: 'precreate', label: '当面付', mode: 'qr', supported: true,
        scene_note: '收银台展示二维码，用户用支付宝扫一扫付款；必须配置异步通知地址',
        required_fields: ALIPAY_REQUIRED,
        template_fields: ALIPAY_TEMPLATE.filter((f) => f !== 'return_url'),
      },
      {
        value: 'wap', label: '官方支付·手机网站', mode: null, supported: false,
        scene_note: '手机浏览器跳转支付宝付款，支付完需跳回本站页面，同步返回地址必填；适配器暂未接通，不可下单',
        required_fields: [...ALIPAY_REQUIRED, 'return_url'],
        template_fields: ALIPAY_TEMPLATE,
      },
      {
        value: 'app', label: '官方支付·App', mode: null, supported: false,
        scene_note: '自有 App 内唤起支付宝付款，适配器暂未接通，不可下单',
        required_fields: ALIPAY_REQUIRED,
        template_fields: ALIPAY_TEMPLATE.filter((f) => f !== 'return_url'),
      },
    ],
  },
};

/** 旧版自由填写的形态值归一到目录值（存量 qr/redirect 行读时自动对应） */
const LEGACY_CHECKOUT_KINDS: Record<string, Record<string, string>> = {
  wechat: { qr: 'native', native: 'native', sdk: 'app' },
  alipay: { redirect: 'page', form: 'page', qr: 'precreate', sdk: 'app' },
};

/** 已知渠道默认结算方式（空值时用已接通的默认方式） */
export function defaultCheckoutKind(channel: string): string {
  return CHECKOUT_CATALOG[channel]?.kinds.find((k) => k.supported)?.value ?? '';
}

/** 归一结算方式：旧值映射、空值取默认；未知渠道原样保留（仅标注） */
export function normalizeCheckoutKind(channel: string, raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!CHECKOUT_CATALOG[channel]) return String(raw ?? '').trim();
  if (!value) return defaultCheckoutKind(channel);
  return LEGACY_CHECKOUT_KINDS[channel]?.[value] ?? value;
}

/** 结算方式定义；未知渠道/目录外组合返回 null */
export function checkoutKindDef(channel: string, raw: unknown): CheckoutKindDef | null {
  const kind = normalizeCheckoutKind(channel, raw);
  return CHECKOUT_CATALOG[channel]?.kinds.find((k) => k.value === kind) ?? null;
}

/** 任意渠道目录里该结算方式的人话名（报错时把错配方式说成人话） */
function anyCheckoutLabel(value: string): string {
  for (const entry of Object.values(CHECKOUT_CATALOG)) {
    const def = entry.kinds.find((k) => k.value === value);
    if (def) return def.label;
  }
  return value;
}

/**
 * 保存时校验渠道+结算方式组合合法性，返回归一后的值。
 * 已知渠道只认目录内方式（旧值先归一）；错配明示可选方式，不静默保存。
 * 未知渠道自由填写（无适配器，仅维护配置）。
 */
export function validateCheckoutKind(channel: string, raw: unknown): string {
  const kind = normalizeCheckoutKind(channel, raw);
  const catalog = CHECKOUT_CATALOG[channel];
  if (!catalog) {
    if (kind && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(kind)) {
      throw new BadRequestException('结算方式须为字母/数字/下划线/连字符');
    }
    return kind;
  }
  if (!catalog.kinds.some((k) => k.value === kind)) {
    const options = catalog.kinds.map((k) => k.label).join('、');
    throw new BadRequestException(
      `结算方式与渠道不匹配：${catalog.label}不支持「${anyCheckoutLabel(kind)}」，可选：${options}`,
    );
  }
  return kind;
}

/** 商户参数键的人话标签（键值模式展示用；未知键回落原键名） */
const CONFIG_FIELD_LABELS: Record<string, string> = {
  app_id: 'App ID',
  mch_id: '商户号',
  merchant_id: '商户号',
  mer_id: '商户号',
  api_v3_key: 'API v3 Key',
  cert_serial_no: '商户证书序列号',
  private_key: '商户私钥',
  public_key: '支付宝公钥',
  alipay_public_key: '支付宝公钥',
  platform_public_key: '平台公钥 / 证书',
  platform_cert_serial_no: '平台证书序列号',
  notify_url: '支付回调地址',
  refund_notify_url: '退款回调地址',
  webhook_tolerance_seconds: '回调容差（秒）',
  return_url: '同步返回地址',
  sandbox: '沙箱模式',
  gateway: '网关地址',
  gateway_url: '网关地址',
  mode: '接入方式',
  sign_type: '签名方式',
  charset: '字符编码',
  secret_key: '密钥',
  publishable_key: '公开密钥',
  api_key: '接口密钥',
  sign_key: '签名密钥',
};

export function configFieldLabel(channel: string, field: string): string {
  if (channel === 'alipay' && field === 'notify_url') return '异步回调地址';
  if (channel === 'alipay' && field === 'app_id') return '应用 App ID';
  if (channel === 'alipay' && field === 'private_key') return '应用私钥';
  const schema = channelFieldSchemas(channel).find((s) => fieldOf(s) === field);
  if (schema && field !== 'platform_public_key' && field !== 'notify_url') return schema.label;
  return CONFIG_FIELD_LABELS[field] ?? field;
}

/**
 * 表单控件元数据（对齐神泉 console）：私钥/公钥/证书用文本域（rows=4），
 * 其余普通输入框（不用密码框），沙箱用开关；placeholder/maxlength 同神泉。
 */
export function configFieldInput(
  channel: string,
  field: string,
): { input_type: 'input' | 'textarea' | 'switch'; placeholder: string; maxlength: number | null; rows: number | null } {
  const meta: Record<string, [string, number | null]> = {
    app_id: [channel === 'alipay' ? '请输入应用 App ID' : '请输入 App ID', 64],
    mch_id: ['请输入商户号', 32],
    cert_serial_no: ['请输入商户证书序列号', 64],
    api_v3_key: ['请输入 32 字节 API v3 Key', 32],
    platform_cert_serial_no: ['请输入平台证书序列号', 64],
    notify_url: [channel === 'alipay' ? '请输入异步回调地址' : '请输入支付回调地址', 200],
    refund_notify_url: ['请输入退款回调地址', 200],
    webhook_tolerance_seconds: ['请输入回调容差（秒）', 10],
    gateway_url: ['请输入网关地址', 200],
    return_url: ['请输入同步返回地址', 200],
  };
  if (field === 'sandbox') return { input_type: 'switch', placeholder: '', maxlength: null, rows: null };
  if (field === 'private_key') {
    return {
      input_type: 'textarea', rows: 4, maxlength: null,
      placeholder: channel === 'alipay' ? '请输入应用私钥内容' : '请输入 API 证书私钥内容，也可填私钥文件路径',
    };
  }
  if (field === 'platform_public_key') {
    return { input_type: 'textarea', rows: 4, maxlength: null, placeholder: '请输入微信支付平台公钥或平台证书' };
  }
  if (field === 'alipay_public_key' || field === 'public_key') {
    return { input_type: 'textarea', rows: 4, maxlength: null, placeholder: '请输入支付宝公钥内容' };
  }
  const [placeholder, maxlength] = meta[field] ?? [`请输入${configFieldLabel(channel, field)}`, null];
  return { input_type: 'input', placeholder, maxlength, rows: null };
}

/** 已知渠道字段的表单顺序（神泉顺序；未知键排最后） */
export function configFieldOrder(channel: string): string[] {
  if (channel === 'wechat') return WECHAT_TEMPLATE;
  if (channel === 'alipay') return ALIPAY_TEMPLATE;
  return [];
}

/** 微信官方 API 域名（运行时写死，不作配置项；旧键读取时回此默认） */
export const WECHAT_API_BASE = 'https://api.mch.weixin.qq.com';

/**
 * 旧 camelCase 配置键 -> snake_case 契约键（仅入站兼容：存量 config 读取、
 * 保存入参、JSON 导入；落库/导出/API 响应一律 snake_case）。
 * 未登记的 camelCase 键按通用规则转 snake_case（如 customFlag -> custom_flag），
 * 已是 snake_case 的键原样保留。
 * 另两端旧导出用的 snake_case 简写键（cert_serial/platform_serial/public_key）
 * 只在对应渠道语义内入站别名到本端 canonical 键，见 CHANNEL_CONFIG_KEY_ALIASES；
 * 通用渠道的同名自定义键原样保留，不误伤。
 */
const CONFIG_KEY_ALIASES: Record<string, string> = {
  apiV3Key: 'api_v3_key',
  appId: 'app_id',
  certSerialNo: 'cert_serial_no',
  serialNo: 'cert_serial_no',
  merchantCertSerialNo: 'cert_serial_no',
  mchId: 'mch_id',
  notifyUrl: 'notify_url',
  platformCertSerialNo: 'platform_cert_serial_no',
  platformSerialNo: 'platform_cert_serial_no',
  platformPublicKey: 'platform_public_key',
  privateKey: 'private_key',
  merchantPrivateKey: 'private_key',
  appPrivateKey: 'private_key',
  publicKey: 'alipay_public_key',
  alipayPublicKey: 'alipay_public_key',
  refundNotifyUrl: 'refund_notify_url',
  webhookToleranceSeconds: 'webhook_tolerance_seconds',
  gatewayUrl: 'gateway_url',
  returnUrl: 'return_url',
};

/**
 * 跨端旧导出 snake_case 简写键 -> 本端 canonical 键（仅入站兼容，渠道作用域）：
 * 微信 cert_serial/platform_serial、支付宝 public_key。其他渠道（含通用渠道）
 * 的同名键是自定义参数，原样保留。
 */
const CHANNEL_CONFIG_KEY_ALIASES: Record<string, Record<string, string>> = {
  wechat: {
    cert_serial: 'cert_serial_no',
    platform_serial: 'platform_cert_serial_no',
  },
  alipay: {
    public_key: 'alipay_public_key',
  },
};

/** 微信已删除的 API Base 旧键（snake/camel 各种写法）：读/保存/导入一律剥离不回写 */
const WECHAT_DROPPED_KEYS = new Set([
  'api_base', 'apiBase', 'api_base_url', 'apiBaseUrl', 'base_url', 'baseUrl',
]);

export function isDroppedConfigKey(channel: string, field: string): boolean {
  return channel === 'wechat' && WECHAT_DROPPED_KEYS.has(String(field ?? '').trim());
}

export function canonicalConfigKey(field: string, channel?: string): string {
  const key = String(field ?? '').trim();
  const channelAlias = channel ? CHANNEL_CONFIG_KEY_ALIASES[channel]?.[key] : undefined;
  if (channelAlias) return channelAlias;
  if (CONFIG_KEY_ALIASES[key]) return CONFIG_KEY_ALIASES[key];
  // 通用 camelCase -> snake_case（连续大写按词界拆，如 notifyURL -> notify_url）
  return key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

function isEmptyConfigValue(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/**
 * 存量 config 归一化：旧 camelCase 键转 snake_case、跨端旧导出简写键按渠道
 * 别名到 canonical 键、微信 api_base 等旧键剥离、enabled 剥离（启停以 status
 * 列为准）。同字段 canonical 与 camel/别名键并存时，非空的 canonical 值优先；
 * canonical 为空/掩码而 camel/别名有真实值时取后者，
 * 避免掩码占位覆盖真实密钥。false/0 视为真实值不被覆盖。
 */
export function normalizeConfigObject(
  channel: string,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fromSnake = new Set<string>();
  for (const [rawField, value] of Object.entries(raw ?? {})) {
    const trimmed = rawField.trim();
    if (!trimmed || trimmed === 'enabled' || isDroppedConfigKey(channel, trimmed)) continue;
    const field = canonicalConfigKey(trimmed, channel);
    if (!field || field === 'enabled') continue;
    const exactSnake = trimmed === field;
    if (!(field in out)) {
      out[field] = value;
      if (exactSnake) fromSnake.add(field);
      continue;
    }
    const current = out[field];
    const currentUseless = isEmptyConfigValue(current) || isMaskedSecret(current);
    const nextUseless = isEmptyConfigValue(value) || isMaskedSecret(value);
    if (currentUseless && !nextUseless) {
      out[field] = value;
      if (exactSnake) fromSnake.add(field);
    } else if (!currentUseless && !nextUseless && exactSnake && !fromSnake.has(field)) {
      out[field] = value;
      fromSnake.add(field);
    }
  }
  return out;
}

const TEMPLATE_FIELD_DESCS: Record<string, string> = {
  platform_cert_serial_no: '微信支付平台证书序列号（公钥模式可不填）',
  refund_notify_url: '退款结果通知地址（可选）',
  webhook_tolerance_seconds: '回调时间戳允许偏差，默认 300 秒',
  gateway_url: '支付宝网关，官方默认即可；沙箱模式自动走沙箱网关',
};

/** 后台下发的结算方式目录：选项人话 + 模板字段元数据（前端不硬编码） */
export function checkoutCatalogForAdmin() {
  const out: Record<string, unknown> = {};
  for (const [channel, entry] of Object.entries(CHECKOUT_CATALOG)) {
    out[channel] = {
      label: entry.label,
      kinds: entry.kinds.map((def) => ({
        value: def.value,
        label: def.label,
        mode: def.mode,
        supported: def.supported,
        scene_note: def.scene_note,
        required_fields: def.required_fields,
        template_fields: def.template_fields.map((field) => {
          const schema = channelFieldSchemas(channel).find((s) => fieldOf(s) === field);
          return {
            field,
            label: configFieldLabel(channel, field),
            desc: schema?.desc ?? TEMPLATE_FIELD_DESCS[field] ?? '',
            type: schema?.type ?? (field === 'webhook_tolerance_seconds' ? 'number' : 'string'),
            ...configFieldInput(channel, field),
            secret: isSecretField(channel, field),
            required: def.required_fields.includes(field),
            default_value: TEMPLATE_DEFAULTS[field] ?? (schema?.type === 'boolean' ? false : ''),
          };
        }),
      })),
    };
  }
  return out;
}

export function validateChannelType(channel: unknown): string {
  const value = String(channel ?? '').trim();
  if (!CHANNEL_TYPE_RE.test(value)) {
    throw new BadRequestException(
      '渠道标识须为 1-64 位字母/数字/下划线/连字符，且以字母或数字开头',
    );
  }
  return value;
}

interface ChannelRow {
  id: string;
  app_code: string;
  channel_type: string;
  checkout_kind: string | null;
  name: string | null;
  description: string | null;
  status: number;
  sort_order: number;
  config_encrypted: string | null;
  extra: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentChannelState {
  row: ChannelRow;
  /** 解密后的商户参数（不含 enabled，启停以 status 为准） */
  config: Record<string, unknown>;
  extra: Record<string, unknown>;
}

export interface PaymentJsonEntry {
  key: string;
  label: string;
  secret: boolean;
  action: 'update' | 'keep' | 'unchanged';
  current: unknown;
  next: unknown;
  /** 待落库值（仅后端内部，预览响应剥离，密钥不回前端） */
  value?: unknown;
  channel?: string;
  field?: string;
  /** meta=渠道元信息（name/status/…），config=商户参数字段，general=通用项 */
  kind?: 'meta' | 'config' | 'general';
}

export interface ChannelPatch {
  /** 字段合并更新（旧入口/导入用）；密钥掩码保留 */
  values?: Record<string, unknown>;
  /** config 全量替换（表单保存用）：缺失键即删除，密钥掩码保留原值 */
  config?: Record<string, unknown>;
  status?: number | boolean;
  sort_order?: number;
  name?: string;
  description?: string;
  checkout_kind?: string;
  extra?: Record<string, unknown>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 掩码占位判定：空串 / 纯星号 / 含导出占位串 / 掩码尾号形式，均视为保留原密钥 */
export function isMaskedSecret(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const t = v.trim();
  return t === '' || /^\*+$/.test(t) || t.includes(PAYMENT_SECRET_MASK) || /^\*{2,}.{0,4}$/.test(t);
}

/** 已知渠道字段 schema（enabled 除外，启停走 status 列）；未知渠道无固定字段 */
export function channelFieldSchemas(channel: string): ConfigSchemaItem[] {
  if (!isAdapterSupported(channel)) return [];
  return CONFIG_SCHEMAS.filter(
    (s) => s.component === `payment.${channel}` && s.key !== `payment.${channel}.enabled`,
  );
}

function generalSchemas(): ConfigSchemaItem[] {
  return CONFIG_SCHEMAS.filter((s) => s.component === 'payment');
}

function fieldOf(schema: ConfigSchemaItem): string {
  // 通用项 canonical 全下划线无点分段，general 段键名即 canonical 全名
  if (schema.component === 'payment') return schema.key;
  return schema.key.split('.').slice(2).join('.');
}

/** general 段入站别名 → canonical：旧短键/旧点分键/camelCase 均兼容，导出只出 canonical */
const GENERAL_KEY_ALIASES: Record<string, string> = {
  enabled: 'payment_enabled',
  paymentEnabled: 'payment_enabled',
  'payment.enabled': 'payment_enabled',
  mock_enabled: 'payment_mock_enabled',
  mockEnabled: 'payment_mock_enabled',
  paymentMockEnabled: 'payment_mock_enabled',
  'payment.mock_enabled': 'payment_mock_enabled',
  order_timeout_minutes: 'payment_order_timeout_minutes',
  orderTimeoutMinutes: 'payment_order_timeout_minutes',
  paymentOrderTimeoutMinutes: 'payment_order_timeout_minutes',
  'payment.order_timeout_minutes': 'payment_order_timeout_minutes',
  refund_requires_review: 'payment_refund_requires_review',
  refundRequiresReview: 'payment_refund_requires_review',
  paymentRefundRequiresReview: 'payment_refund_requires_review',
  'payment.refund_requires_review': 'payment_refund_requires_review',
};

export function canonicalGeneralKey(rawField: string): string {
  const field = String(rawField ?? '').trim();
  return GENERAL_KEY_ALIASES[field] ?? field;
}

/** 某 config 键是否按密钥对待：已知渠道看 schema，未知渠道看键名 */
export function isSecretField(channel: string, field: string): boolean {
  const schema = channelFieldSchemas(channel).find((s) => fieldOf(s) === field);
  if (schema) return !!schema.secret;
  return SECRET_KEY_RE.test(field);
}

/** 神泉支付宝 config.mode（接入方式：官方/当面付）映射到结算方式，并从 config 剥离 */
function extractModeCheckout(
  channel: string,
  patch: ChannelPatch,
): string | undefined {
  const bag = patch.config ?? patch.values;
  if (!bag || !('mode' in bag)) return undefined;
  const mode = String(bag.mode ?? '').trim();
  delete bag.mode;
  if (channel !== 'alipay') return undefined;
  if (['当面付', 'face', 'precreate', 'qr'].includes(mode)) return 'precreate';
  if (['官方', '官方支付', 'official', 'page', 'redirect'].includes(mode)) return 'page';
  return undefined;
}

@Injectable()
export class PaymentChannelConfigService implements OnModuleInit {
  private readonly logger = new Logger(PaymentChannelConfigService.name);
  private tableReady = false;
  private warnedPlaintext = false;
  private paymentEnabledBackfillDone = false;
  private ensuring = false;

  constructor(
    private readonly config: DynamicConfigService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    // StorageService 钩子顺序不保证，db 未就绪时靠首次访问惰性建表+迁移
    try {
      this.ensure();
    } catch (e) {
      this.logger.warn(`[payment] 渠道配置表初始化延后：${(e as Error).message}`);
    }
  }

  private get dbReady(): boolean {
    try {
      return !!this.storage?.db;
    } catch {
      return false;
    }
  }

  /** 建表 + 种子迁移（幂等）。db 未就绪返回 false，调用方走旧键回落。 */
  ensure(): boolean {
    if (!this.dbReady) return false;
    // 防重入：backfill/listChannels/generalSettings 内部会再调 ensure，
    // 表已建时直接放行，避免 ensure→backfill→listChannels→ensure 递归
    if (this.ensuring) return true;
    this.ensuring = true;
    try {
      return this.ensureInner();
    } finally {
      this.ensuring = false;
    }
  }

  private ensureInner(): boolean {
    if (!this.tableReady) {
      this.storage.exec(`
        CREATE TABLE IF NOT EXISTS payment_channel_configs (
          id               TEXT PRIMARY KEY,
          app_code         TEXT NOT NULL,
          channel_type     TEXT NOT NULL,
          checkout_kind    TEXT,
          name             TEXT,
          description      TEXT,
          status           INTEGER NOT NULL DEFAULT 0,
          sort_order       INTEGER NOT NULL DEFAULT 0,
          config_encrypted TEXT,
          extra            TEXT,
          created_at       TEXT,
          updated_at       TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_channel_configs_app_channel
          ON payment_channel_configs(app_code, channel_type);
        CREATE INDEX IF NOT EXISTS idx_payment_channel_configs_status
          ON payment_channel_configs(status);
        CREATE INDEX IF NOT EXISTS idx_payment_channel_configs_sort
          ON payment_channel_configs(sort_order);
      `);
      this.tableReady = true;
    }
    this.seedIfEmpty();
    this.reencryptPlaintextRows();
    this.backfillPaymentEnabled();
    return true;
  }

  /**
   * 主密钥后补时自愈：开发期无 CONFIG_MASTER_KEY 迁入的明文行，
   * 一旦进程带主密钥启动即整段加密回写（只记渠道名，不记值）。
   */
  private reencryptPlaintextRows() {
    if (!process.env.CONFIG_MASTER_KEY) return;
    const rows = this.storage.all<ChannelRow>(
      'SELECT * FROM payment_channel_configs WHERE app_code = ?',
      PAYMENT_APP_CODE,
    );
    for (const row of rows) {
      const raw = String(row.config_encrypted ?? '').trim();
      if (!raw || raw.startsWith('enc:v1:')) continue;
      const config = this.decryptConfig(row);
      this.storage.run(
        'UPDATE payment_channel_configs SET config_encrypted = ?, updated_at = ? WHERE id = ?',
        encryptValue(JSON.stringify(config)),
        new Date().toISOString(),
        row.id,
      );
      this.logger.log(`[payment] 渠道 ${row.channel_type} 配置已由明文升级为加密存储`);
    }
  }

  /** 表为空时从配置中心迁入 wechat/alipay 两行；写行前备份 DB */
  private seedIfEmpty() {
    const count = this.storage.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM payment_channel_configs WHERE app_code = ?',
      PAYMENT_APP_CODE,
    )?.n ?? 0;
    if (count > 0) return;
    this.backupDbBeforeMigration();
    for (const channel of SEED_CHANNELS) {
      const values: Record<string, unknown> = {};
      for (const schema of channelFieldSchemas(channel)) {
        try {
          values[fieldOf(schema)] = this.config.get(schema.key);
        } catch {
          values[fieldOf(schema)] = schema.defaultValue;
        }
      }
      let enabled = false;
      try {
        enabled = !!this.config.getBool(`payment.${channel}.enabled`);
      } catch { /* 回落未启用 */ }
      const d = SEED_DEFAULTS[channel];
      const ts = new Date().toISOString();
      this.storage.run(
        `INSERT OR IGNORE INTO payment_channel_configs
           (id,app_code,channel_type,checkout_kind,name,description,status,sort_order,
            config_encrypted,extra,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        randomUUID().replace(/-/g, ''),
        PAYMENT_APP_CODE,
        channel,
        d.checkout_kind,
        d.name,
        d.description,
        enabled ? 1 : 0,
        d.sort_order,
        this.encryptConfig(values),
        JSON.stringify({ source: 'config-center-migration', updated_by: 'system' }),
        ts,
        ts,
      );
      // 只记渠道与启停，绝不记任何参数值
      this.logger.log(`[payment] 渠道配置已迁入专用表：${channel}（status=${enabled ? 1 : 0}）`);
    }
  }

  /**
   * payment_enabled 首次回填（保行为）：canonical 无 DB 行时，按「任一真实渠道
   * status=1 且该结算方式必填齐全」回填开/关并落库，之后以管理员设置为准，
   * 不再自动改。回填失败（配置中心未就绪）下次 ensure 重试。
   */
  private backfillPaymentEnabled() {
    if (this.paymentEnabledBackfillDone) return;
    try {
      if (typeof this.config.hasStoredValue === 'function'
        && this.config.hasStoredValue('payment_enabled')) {
        this.paymentEnabledBackfillDone = true;
        return;
      }
      if (typeof this.config.hasStoredValue !== 'function'
        && this.config.snapshot('payment_enabled').source === 'db') {
        this.paymentEnabledBackfillDone = true;
        return;
      }
      const ready = this.listChannels().some((state) => {
        if (!isAdapterSupported(state.row.channel_type) || state.row.status !== 1) return false;
        const def = checkoutKindDef(state.row.channel_type, state.row.checkout_kind);
        const required = def?.required_fields
          ?? channelFieldSchemas(state.row.channel_type).filter((x) => x.required).map((x) => fieldOf(x));
        return required.every((field) => {
          const v = field in state.config
            ? state.config[field]
            : this.config.getString(`payment.${state.row.channel_type}.${field}`);
          return !!String(v ?? '').trim();
        });
      });
      this.config.set(
        'payment_enabled', ready, 'system',
        ready ? '首次回填：已有真实渠道启用且必填齐全，保持可下单' : '首次回填：暂无启用且必填齐全的真实渠道，真实支付保持关闭',
      );
      this.paymentEnabledBackfillDone = true;
      this.logger.log(`[payment] 启用真实支付首次回填：${ready ? '开' : '关'}（按现有渠道状态）`);
    } catch (e) {
      this.logger.warn(`[payment] 启用真实支付回填延后：${(e as Error).message}`);
    }
  }

  /** 通用配置生效值摘要（后台通用卡顶部状态 + 健康检查共用，mock 为生产护栏后的有效值） */
  generalSettings() {
    this.ensure();
    const mockSnap = this.config.snapshot('payment_mock_enabled');
    const paymentEnabled = !!this.config.getBool('payment_enabled');
    const mockEnabled = process.env.NODE_ENV !== 'production' && !!mockSnap.value;
    return {
      cashier_enabled: this.config.getBool('cashier_enabled', true),
      payment_enabled: paymentEnabled,
      payment_mock_enabled: mockEnabled,
      payment_mock_warning: mockSnap.warning ?? null,
      payment_order_timeout_minutes: this.config.getNumber('payment_order_timeout_minutes'),
      payment_refund_requires_review: !!this.config.getBool('payment_refund_requires_review'),
      summary: `收银台：${this.config.getBool('cashier_enabled', true) ? '开' : '关'} · 真实：${paymentEnabled ? '开' : '关'} · 模拟：${mockEnabled ? '开' : '关'}`,
    };
  }

  private backupDbBeforeMigration() {
    try {
      const rows = this.storage.all<{ name: string; file: string }>('PRAGMA database_list');
      const file = rows.find((r) => r.name === 'main')?.file;
      if (!file) return; // 内存库无文件可备份
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const dest = path.join(path.dirname(file), `${path.basename(file)}.bak-paytable-${stamp}`);
      this.storage.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
      this.logger.log(`[payment] 迁移前 DB 已备份：${dest}`);
    } catch (e) {
      this.logger.warn(`[payment] 迁移前 DB 备份失败（继续迁移）：${(e as Error).message}`);
    }
  }

  private encryptConfig(values: Record<string, unknown>): string {
    const plain = JSON.stringify(values);
    if (process.env.CONFIG_MASTER_KEY) return encryptValue(plain);
    if (!this.warnedPlaintext) {
      this.warnedPlaintext = true;
      this.logger.warn(
        '[payment] CONFIG_MASTER_KEY 未配置，渠道配置将以明文 JSON 落库（仅限开发环境，生产必须配置主密钥）',
      );
    }
    return plain;
  }

  private decryptConfig(row: ChannelRow): Record<string, unknown> {
    const raw = String(row.config_encrypted ?? '').trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(decryptValue(raw));
      // 存量旧 camelCase 键读时归一化为 snake_case，微信 api_base 旧键剥离
      return isPlainObject(parsed) ? normalizeConfigObject(row.channel_type, parsed) : {};
    } catch (e) {
      // 解密/解析失败不猜测、不回落旧键掩盖损坏：渠道按未配置处理并告警
      this.logger.error(`[payment] 渠道 ${row.channel_type} 配置解密失败，按未配置处理：${(e as Error).message}`);
      return {};
    }
  }

  private parseExtra(row: ChannelRow): Record<string, unknown> {
    try {
      const parsed = JSON.parse(String(row.extra ?? '{}'));
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  private rawRow(channel: string): ChannelRow | undefined {
    return this.storage.get<ChannelRow>(
      'SELECT * FROM payment_channel_configs WHERE app_code = ? AND channel_type = ?',
      PAYMENT_APP_CODE,
      channel,
    );
  }

  private toState(row: ChannelRow): PaymentChannelState {
    return { row, config: this.decryptConfig(row), extra: this.parseExtra(row) };
  }

  /** 单渠道状态（表优先）；表未就绪/无行返回 null */
  getChannel(channel: string): PaymentChannelState | null {
    if (!this.ensure()) return null;
    const row = this.rawRow(channel);
    return row ? this.toState(row) : null;
  }

  /** 全部渠道（sort_order 升序，供收银台展示顺序与后台列表） */
  listChannels(): PaymentChannelState[] {
    if (!this.ensure()) return [];
    const rows = this.storage.all<ChannelRow>(
      `SELECT * FROM payment_channel_configs WHERE app_code = ?
       ORDER BY sort_order ASC, channel_type ASC`,
      PAYMENT_APP_CODE,
    );
    return rows.map((row) => this.toState(row));
  }

  /* ---------------- 运行时双读 getter（适配器注入用） ---------------- */

  private parseChannelKey(key: string): { channel: string; field: string } | null {
    const m = /^payment\.([a-zA-Z0-9][a-zA-Z0-9_-]*)\.(.+)$/.exec(key);
    if (!m) return null;
    // 通用项 canonical 全下划线（payment_enabled 等）无点分段，不命中；
    // 旧通用键 payment.mock_enabled 等只有一段点，同样不命中，走配置中心双读归一
    return { channel: m[1], field: m[2] };
  }

  getString(key: string): string {
    const parsed = this.parseChannelKey(key);
    if (parsed && parsed.field !== 'enabled') {
      // 微信 API Base 已删配置项：旧键读取回官方默认域名（运行时同此写死值）
      if (isDroppedConfigKey(parsed.channel, parsed.field)) return WECHAT_API_BASE;
      const field = canonicalConfigKey(parsed.field, parsed.channel);
      const state = this.getChannel(parsed.channel);
      if (state && field in state.config) {
        const v = state.config[field];
        return v === null || v === undefined ? '' : String(v);
      }
      if (!isAdapterSupported(parsed.channel)) return '';
      return this.config.getString(`payment.${parsed.channel}.${field}`);
    }
    return this.config.getString(key);
  }

  getBool(key: string): boolean {
    const parsed = this.parseChannelKey(key);
    if (parsed) {
      const state = this.getChannel(parsed.channel);
      if (state) {
        if (parsed.field === 'enabled') return state.row.status === 1;
        const field = canonicalConfigKey(parsed.field, parsed.channel);
        if (field in state.config) {
          const v = state.config[field];
          return v === true || ['true', '1', 'on', 'yes'].includes(String(v).trim().toLowerCase());
        }
      }
      if (!isAdapterSupported(parsed.channel)) return false;
      return this.config.getBool(
        `payment.${parsed.channel}.${canonicalConfigKey(parsed.field, parsed.channel)}`,
      );
    }
    return this.config.getBool(key);
  }

  /* ---------------- 后台列表 / 增删改 ---------------- */

  /** config 脱敏副本：密钥键掩码，其余原样 */
  private maskConfig(channel: string, config: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(normalizeConfigObject(channel, config))) {
      out[field] = isSecretField(channel, field)
        ? String(value ?? '') ? maskValue(String(value)) : ''
        : value;
    }
    return out;
  }

  /**
   * 后台渠道列表（通用）：元信息 + config 脱敏副本 + 已知渠道字段元数据/缺项。
   * adapter_supported=false 的渠道明示无适配器，只维护配置、不可下单。
   */
  listForAdmin() {
    const paymentEnabled = this.generalSettings().payment_enabled;
    return this.listChannels().map((state) => {
      const channel = state.row.channel_type;
      const supported = isAdapterSupported(channel);
      const checkoutKind = normalizeCheckoutKind(channel, state.row.checkout_kind);
      const def = checkoutKindDef(channel, checkoutKind);
      const order = configFieldOrder(channel);
      const fields = [...channelFieldSchemas(channel)]
        .sort((a, b) => {
          const ia = order.indexOf(fieldOf(a));
          const ib = order.indexOf(fieldOf(b));
          return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
        })
        .map((schema) => {
        const field = fieldOf(schema);
        const raw = field in state.config ? state.config[field] : this.config.get(schema.key);
        return {
          key: schema.key,
          field,
          label: configFieldLabel(channel, field),
          ...configFieldInput(channel, field),
          desc: schema.desc,
          type: schema.type,
          secret: !!schema.secret,
          // 必填随结算方式变（如手机网站支付同步返回地址必填、当面付不需要）
          required: def ? def.required_fields.includes(field) : !!schema.required,
          value: schema.secret ? maskValue(String(raw ?? '')) : raw,
          configured: !!String(raw ?? '') && raw !== false,
        };
      });
      const missing = fields.filter((f) => f.required && !f.configured).map((f) => f.label);
      return {
        channel_type: channel,
        checkout_kind: checkoutKind,
        checkout_label: def?.label ?? checkoutKind,
        checkout_supported: !!def?.supported,
        checkout_mode: def?.mode ?? null,
        checkout_scene_note: def?.scene_note ?? '',
        name: state.row.name ?? channel,
        description: state.row.description ?? '',
        status: state.row.status,
        sort_order: state.row.sort_order,
        adapter_supported: supported,
        payment_enabled: paymentEnabled,
        /** 可下单 = 真实支付总开关开 + 有适配器 + 结算方式已接通 + 渠道启用 + 该方式必填齐全 */
        configured:
          paymentEnabled
          && supported && !!def?.supported && state.row.status === 1 && missing.length === 0,
        missing,
        fields,
        config: this.maskConfig(channel, state.config),
        extra: state.extra,
        updated_at: state.row.updated_at,
      };
    });
  }

  /** 规范化单个 config 值：已知字段走配置中心类型校验，未知字段原样保留 */
  private normalizeValue(channel: string, field: string, raw: unknown): unknown {
    const schema = channelFieldSchemas(channel).find((s) => fieldOf(s) === field);
    if (schema) return this.config.parseValue(schema.key, raw);
    if (raw !== null && typeof raw === 'object') return raw;
    return raw;
  }

  /**
   * 把入参 config/values 合并进现有 config。
   * replace=true 全量替换（缺失键删除），false 合并；密钥掩码/空串保留原值；
   * enabled 键映射 status 并从 config 剥离。返回变更字段名。
   */
  private mergeConfig(
    channel: string,
    current: Record<string, unknown>,
    incoming: Record<string, unknown>,
    replace: boolean,
    changed: string[],
  ): { config: Record<string, unknown>; statusFromEnabled?: number } {
    // 存量先归一化：旧 camelCase 密钥在此转 snake_case，掩码保留才找得到原值；
    // 微信 api_base 等已删旧键不进 current，保存自然不回写。
    const normalizedCurrent = normalizeConfigObject(channel, current);
    const config: Record<string, unknown> = replace ? {} : { ...normalizedCurrent };
    let statusFromEnabled: number | undefined;
    // 入参同字段 snake/camel 并存时先择一：真实值优先于空/掩码，snake 优先于 camel
    const chosen = new Map<string, { raw: unknown; exactSnake: boolean }>();
    for (const [rawField, raw] of Object.entries(incoming)) {
      const trimmed = rawField.trim();
      if (!trimmed || isDroppedConfigKey(channel, trimmed)) continue;
      const field = canonicalConfigKey(trimmed, channel);
      if (!field) continue;
      if (field === 'enabled') {
        statusFromEnabled = raw === true || raw === 1 || raw === 'true' ? 1 : 0;
        continue;
      }
      const exactSnake = trimmed === field;
      const prev = chosen.get(field);
      if (!prev) { chosen.set(field, { raw, exactSnake }); continue; }
      const prevUseless = isEmptyConfigValue(prev.raw) || isMaskedSecret(prev.raw);
      const nextUseless = isEmptyConfigValue(raw) || isMaskedSecret(raw);
      if ((prevUseless && !nextUseless) || (!prevUseless && !nextUseless && exactSnake && !prev.exactSnake)) {
        chosen.set(field, { raw, exactSnake });
      }
    }
    for (const [field, { raw }] of chosen) {
      if (isSecretField(channel, field) && isMaskedSecret(raw)) {
        // 掩码/留空保留原密钥（current 已归一化，旧 camel 存量也找得到）
        if (field in normalizedCurrent) config[field] = normalizedCurrent[field];
        continue;
      }
      const parsed = this.normalizeValue(channel, field, raw);
      if (normalizedCurrent[field] !== parsed) changed.push(field);
      config[field] = parsed;
    }
    if (replace) {
      for (const field of Object.keys(normalizedCurrent)) {
        if (!(field in config)) changed.push(`-${field}`);
      }
    }
    return { config, statusFromEnabled };
  }

  /** 新增渠道（channel_type 自由填写，重复拒绝） */
  createChannel(
    input: ChannelPatch & { channel_type?: string },
    updatedBy: string,
  ): { channel_type: string; changed: string[]; status: number; sort_order: number } {
    const channel = validateChannelType(input.channel_type);
    if (!this.ensure()) throw new Error('数据库尚未就绪，稍后再试');
    if (this.rawRow(channel)) {
      throw new BadRequestException('该渠道已存在，请直接编辑');
    }
    const modeCheckout = extractModeCheckout(channel, input);
    const changed: string[] = ['created'];
    const { config, statusFromEnabled } = this.mergeConfig(
      channel, {}, input.config ?? input.values ?? {}, true, changed,
    );
    const status = input.status !== undefined
      ? input.status === true || input.status === 1 ? 1 : 0
      : statusFromEnabled ?? 0;
    const sortOrder = this.parseSortOrder(input.sort_order, 0);
    const checkoutKind = validateCheckoutKind(channel, input.checkout_kind || modeCheckout);
    const ts = new Date().toISOString();
    this.storage.run(
      `INSERT INTO payment_channel_configs
         (id,app_code,channel_type,checkout_kind,name,description,status,sort_order,
          config_encrypted,extra,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID().replace(/-/g, ''),
      PAYMENT_APP_CODE,
      channel,
      checkoutKind,
      String(input.name ?? '').trim() || channel,
      String(input.description ?? ''),
      status,
      sortOrder,
      this.encryptConfig(config),
      JSON.stringify({ ...(input.extra ?? {}), source: 'admin', updated_by: updatedBy }),
      ts,
      ts,
    );
    return { channel_type: channel, changed, status, sort_order: sortOrder };
  }

  private parseSortOrder(value: unknown, fallback: number): number {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n)) throw new BadRequestException('排序必须是整数');
    return n;
  }

  /**
   * 保存渠道：config 全量替换或 values 合并（二选一，config 优先），
   * 密钥掩码保留；status/sort_order/name/description/checkout_kind/extra 可选。
   * 行不存在时按新增处理（导入新渠道走此路）。返回变更字段名（审计用，不含值）。
   */
  updateChannel(
    channelInput: string,
    patch: ChannelPatch,
    updatedBy: string,
  ): { channel_type: string; changed: string[]; status: number; sort_order: number } {
    const channel = validateChannelType(channelInput);
    if (!this.ensure()) throw new Error('数据库尚未就绪，稍后再试');
    const state = this.getChannel(channel);
    if (!state) return this.createChannel({ ...patch, channel_type: channel }, updatedBy);

    const modeCheckout = extractModeCheckout(channel, patch);
    const changed: string[] = [];
    let config = state.config;
    let statusFromEnabled: number | undefined;
    if (patch.config !== undefined || patch.values !== undefined) {
      const merged = this.mergeConfig(
        channel, state.config, patch.config ?? patch.values ?? {},
        patch.config !== undefined, changed,
      );
      config = merged.config;
      statusFromEnabled = merged.statusFromEnabled;
    }
    let status = state.row.status;
    const nextStatus = patch.status !== undefined
      ? patch.status === true || patch.status === 1 ? 1 : 0
      : statusFromEnabled;
    if (nextStatus !== undefined && nextStatus !== status) {
      status = nextStatus;
      changed.push('status');
    }
    const sortOrder = this.parseSortOrder(patch.sort_order, state.row.sort_order);
    if (sortOrder !== state.row.sort_order) changed.push('sort_order');
    const name = patch.name !== undefined
      ? String(patch.name).trim() || channel
      : state.row.name ?? channel;
    const description = patch.description !== undefined
      ? String(patch.description)
      : state.row.description ?? '';
    const checkoutKind = validateCheckoutKind(
      channel,
      patch.checkout_kind !== undefined ? patch.checkout_kind : modeCheckout ?? state.row.checkout_kind,
    );
    if (name !== (state.row.name ?? channel)) changed.push('name');
    if (description !== (state.row.description ?? '')) changed.push('description');
    if (checkoutKind !== normalizeCheckoutKind(channel, state.row.checkout_kind)) changed.push('checkout_kind');
    const extra = patch.extra !== undefined
      ? { ...patch.extra, updated_by: updatedBy }
      : { ...state.extra, updated_by: updatedBy };
    if (patch.extra !== undefined) changed.push('extra');

    this.storage.run(
      `UPDATE payment_channel_configs
       SET checkout_kind=?, name=?, description=?, status=?, sort_order=?,
           config_encrypted=?, extra=?, updated_at=?
       WHERE app_code=? AND channel_type=?`,
      checkoutKind, name, description, status, sortOrder,
      this.encryptConfig(config), JSON.stringify(extra), new Date().toISOString(),
      PAYMENT_APP_CODE, channel,
    );
    return { channel_type: channel, changed, status, sort_order: sortOrder };
  }

  /** 删除渠道行（不存在明示报错） */
  deleteChannel(channelInput: string): { channel_type: string; deleted: boolean } {
    const channel = validateChannelType(channelInput);
    if (!this.ensure()) throw new Error('数据库尚未就绪，稍后再试');
    if (!this.rawRow(channel)) throw new BadRequestException('该渠道不存在');
    this.storage.run(
      'DELETE FROM payment_channel_configs WHERE app_code = ? AND channel_type = ?',
      PAYMENT_APP_CODE, channel,
    );
    return { channel_type: channel, deleted: true };
  }

  /**
   * 旧入口兼容：PUT /configs/payment.wechat.* 等已知渠道键改写专用表，
   * 返回形状与 DynamicConfigService.set 一致（敏感项只回掩码）。
   */
  setByConfigKey(key: string, value: unknown, updatedBy: string) {
    const parsed = this.parseChannelKey(key);
    if (!parsed || !isAdapterSupported(parsed.channel)) {
      throw new BadRequestException(`非已知渠道配置键：${key}`);
    }
    if (isDroppedConfigKey(parsed.channel, parsed.field)) {
      throw new BadRequestException('微信 API Base 地址已移除配置项，运行时固定使用官方域名');
    }
    const field = canonicalConfigKey(parsed.field, parsed.channel);
    const snakeKey = `payment.${parsed.channel}.${field}`;
    const schema = CONFIG_SCHEMAS.find((s) => s.key === snakeKey);
    if (!schema) throw new BadRequestException(`未知配置项：${key}`);
    this.updateChannel(parsed.channel, { values: { [field]: value } }, updatedBy);
    const effective = schema.type === 'boolean' ? this.getBool(snakeKey) : this.getString(snakeKey);
    return {
      key: snakeKey,
      value: schema.secret ? maskValue(String(effective ?? '')) : effective,
      version: 0,
      source: 'db' as const,
      configured: effective !== '' && effective !== false,
      encrypted: !!process.env.CONFIG_MASTER_KEY,
    };
  }

  /* ---------------- JSON 同步契约（通用 channels map） ---------------- */

  /**
   * 导出：{version,app_code,channels:{<任意channel_type>:{...}},general}。
   * 每渠道含元信息（name/description/checkout_kind/status/sort_order/extra）、
   * config 对象（密钥掩码），并平铺 config 字段 + enabled 兼容旧版
   * channels.wechat.{enabled,app_id,…} 结构，老端导入不丢字段。
   */
  exportJson() {
    const channels: Record<string, Record<string, unknown>> = {};
    for (const state of this.listChannels()) {
      const channel = state.row.channel_type;
      const masked: Record<string, unknown> = {};
      // 导出只出 snake_case：存量 camel 归一化、微信 api_base 旧键剥离
      for (const [field, value] of Object.entries(normalizeConfigObject(channel, state.config))) {
        masked[field] = isSecretField(channel, field)
          ? String(value ?? '') ? PAYMENT_SECRET_MASK : ''
          : value;
      }
      channels[channel] = {
        ...masked,
        enabled: state.row.status === 1,
        name: state.row.name ?? channel,
        description: state.row.description ?? '',
        checkout_kind: normalizeCheckoutKind(channel, state.row.checkout_kind),
        status: state.row.status,
        sort_order: state.row.sort_order,
        config: masked,
        extra: state.extra,
      };
    }
    // general 段只出 canonical 全下划线键（payment_enabled 等）
    const general: Record<string, unknown> = {};
    for (const schema of generalSchemas()) {
      const snap = this.config.snapshot(schema.key);
      general[fieldOf(schema)] = schema.secret
        ? snap.configured ? PAYMENT_SECRET_MASK : ''
        : snap.value;
    }
    return { version: PAYMENT_JSON_VERSION, app_code: PAYMENT_APP_CODE, channels, general };
  }

  /**
   * 导入校验（后端再校验，不信任前端）：顶层只认
   * version/app_code/channels/general（旧 appCode 兼容入站，导出只出 app_code），
   * app_code 防串；channels 为通用 map，
   * 任意 channel_type 均可（新渠道导入即新增）；渠道对象认元信息键 +
   * config/extra 对象，其余键按平铺 config 字段兼容旧结构；general 白名单；
   * 密钥掩码/空串 → keep。
   */
  parseImport(data: unknown): PaymentJsonEntry[] {
    if (!isPlainObject(data)) throw new BadRequestException('导入内容必须是 JSON 对象');
    const unknown: string[] = [];
    for (const k of Object.keys(data)) {
      if (!['version', 'app_code', 'appCode', 'channels', 'general'].includes(k)) unknown.push(k);
    }
    if (data.version !== PAYMENT_JSON_VERSION) {
      throw new BadRequestException(
        `version 必须是 ${PAYMENT_JSON_VERSION}，收到：${JSON.stringify(data.version ?? null)}`,
      );
    }
    const importAppCode = data.app_code ?? data.appCode;
    if (importAppCode !== PAYMENT_APP_CODE) {
      throw new BadRequestException(
        `app_code 必须是 ${PAYMENT_APP_CODE}，收到：${JSON.stringify(importAppCode ?? null)}（疑似其他项目的配置文件，已拒绝）`,
      );
    }
    if (data.channels !== undefined && !isPlainObject(data.channels)) {
      throw new BadRequestException('channels 必须是对象');
    }
    if (data.general !== undefined && !isPlainObject(data.general)) {
      throw new BadRequestException('general 必须是对象');
    }

    const META_KEYS = ['name', 'description', 'checkout_kind', 'status', 'sort_order', 'enabled', 'extra'];
    // 旧 camelCase 元信息键入站兼容（导出/API 只出 snake_case）
    const META_ALIASES: Record<string, string> = {
      checkoutKind: 'checkout_kind', sortOrder: 'sort_order',
    };
    const entries: PaymentJsonEntry[] = [];
    const channels = (data.channels ?? {}) as Record<string, unknown>;
    for (const [channelRaw, obj] of Object.entries(channels)) {
      const channel = validateChannelType(channelRaw);
      if (!isPlainObject(obj)) throw new BadRequestException(`channels.${channel} 必须是对象`);
      const state = this.getChannel(channel);
      // 渠道对象内旧 channelType/appCode 只作防串校验，不落库
      if (obj.channelType !== undefined && obj.channelType !== channel) {
        throw new BadRequestException(`channels.${channel}.channelType 与渠道键不一致，已拒绝`);
      }
      if (obj.channel_type !== undefined && obj.channel_type !== channel) {
        throw new BadRequestException(`channels.${channel}.channel_type 与渠道键不一致，已拒绝`);
      }
      const objAppCode = obj.app_code ?? obj.appCode;
      if (objAppCode !== undefined && objAppCode !== PAYMENT_APP_CODE) {
        throw new BadRequestException(`channels.${channel}.app_code 不是 ${PAYMENT_APP_CODE}，已拒绝`);
      }
      const metaObj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        const metaKey = META_KEYS.includes(k) ? k : META_ALIASES[k];
        if (metaKey && !(metaKey in metaObj)) metaObj[metaKey] = v;
        else if (metaKey && k === metaKey) metaObj[metaKey] = v; // snake 优先于 camel
      }
      // 平铺字段（旧结构兼容）先入，config 对象后入；统一归一化为 snake_case
      // 并去重（真实值优先于空/掩码、snake 优先于 camel），微信 api_base 旧键剥离
      const flat: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (!META_KEYS.includes(k) && !META_ALIASES[k] && k !== 'config'
          && k !== 'channel_type' && k !== 'channelType' && k !== 'app_code' && k !== 'appCode') {
          flat[k] = v;
        }
      }
      if (obj.config !== undefined && !isPlainObject(obj.config)) {
        throw new BadRequestException(`channels.${channel}.config 必须是对象`);
      }
      const configFields = normalizeConfigObject(channel, flat);
      if (isPlainObject(obj.config)) {
        for (const [field, raw] of Object.entries(normalizeConfigObject(channel, obj.config))) {
          const prev = configFields[field];
          const prevUseless = isEmptyConfigValue(prev) || isMaskedSecret(prev);
          const nextUseless = isEmptyConfigValue(raw) || isMaskedSecret(raw);
          if (field in configFields && !prevUseless && nextUseless) continue;
          configFields[field] = raw;
        }
      }
      // 元信息 diff（status 与 enabled 并存时 status 优先）
      const metaCurrent: Record<string, unknown> = {
        name: state?.row.name ?? channel,
        description: state?.row.description ?? '',
        checkout_kind: normalizeCheckoutKind(channel, state?.row.checkout_kind),
        status: state?.row.status ?? 0,
        sort_order: state?.row.sort_order ?? 0,
        extra: state?.extra ?? {},
      };
      for (const key of META_KEYS) {
        if (!(key in metaObj)) continue;
        if (key === 'enabled' && 'status' in metaObj) continue;
        const field = key === 'enabled' ? 'status' : key;
        let raw: unknown = metaObj[key];
        if (field === 'status') raw = raw === true || raw === 1 || raw === 'true' ? 1 : 0;
        if (field === 'sort_order') raw = this.parseSortOrder(raw, 0);
        if (field === 'checkout_kind') raw = validateCheckoutKind(channel, raw);
        if (field === 'extra' && !isPlainObject(raw)) {
          throw new BadRequestException(`channels.${channel}.extra 必须是对象`);
        }
        const current = metaCurrent[field];
        const same = field === 'extra'
          ? JSON.stringify(current) === JSON.stringify(raw)
          : current === raw;
        const META_LABELS: Record<string, string> = {
          name: '渠道名称', description: '渠道描述', checkout_kind: '结算方式',
          status: '是否启用', sort_order: '排序', extra: '扩展参数',
        };
        entries.push({
          key: `channels.${channel}.${field}`,
          label: `${CHECKOUT_CATALOG[channel]?.label ?? state?.row.name ?? channel} · ${META_LABELS[field] ?? field}`,
          secret: false,
          action: same ? 'unchanged' : 'update',
          current: field === 'extra' ? JSON.stringify(current)
            : field === 'checkout_kind' ? checkoutKindDef(channel, current)?.label ?? current
            : current,
          next: field === 'extra' ? JSON.stringify(raw)
            : field === 'checkout_kind' ? checkoutKindDef(channel, raw)?.label ?? raw
            : raw,
          value: raw, channel, field, kind: 'meta',
        });
      }
      for (const [field, raw] of Object.entries(configFields)) {
        const schema = channelFieldSchemas(channel).find((s) => fieldOf(s) === field);
        const currentRaw = state && field in state.config
          ? state.config[field]
          : schema ? this.config.get(schema.key) : undefined;
        entries.push(this.diffConfigEntry(channel, field, raw, currentRaw, schema));
      }
    }
    if (isPlainObject(data.general)) {
      const schemas = new Map(generalSchemas().map((s) => [fieldOf(s), s]));
      // 旧短键/旧点分键/camelCase 入站兼容归一 canonical；canonical 与旧键并存时 canonical 优先
      const chosen = new Map<string, { raw: unknown; exact: boolean }>();
      for (const [rawField, raw] of Object.entries(data.general)) {
        const field = canonicalGeneralKey(rawField);
        if (!schemas.has(field)) { unknown.push(`general.${rawField}`); continue; }
        const exact = rawField.trim() === field;
        const prev = chosen.get(field);
        if (!prev || (exact && !prev.exact)) chosen.set(field, { raw, exact });
      }
      for (const [field, { raw }] of chosen) {
        const schema = schemas.get(field)!;
        entries.push(this.diffConfigEntry(undefined, field, raw, this.config.get(schema.key), schema));
      }
    }
    if (unknown.length) {
      throw new BadRequestException(`存在未知键，已拒绝导入：${unknown.join('、')}`);
    }
    if (!entries.length) throw new BadRequestException('导入内容没有任何支付配置项');
    return entries;
  }

  private diffConfigEntry(
    channel: string | undefined,
    field: string,
    raw: unknown,
    currentRaw: unknown,
    schema?: ConfigSchemaItem,
  ): PaymentJsonEntry {
    const secret = channel ? isSecretField(channel, field) : !!schema?.secret;
    const key = channel ? `payment.${channel}.${field}` : schema!.key;
    const label = schema?.label ?? (channel ? configFieldLabel(channel, field) : field);
    if (secret) {
      const configured = !!String(currentRaw ?? '');
      if (isMaskedSecret(raw)) {
        return {
          key, label, secret: true, action: 'keep',
          current: configured ? '已配置（掩码）' : '未配置', next: '保留原密钥',
          channel, field, kind: channel ? 'config' : 'general',
        };
      }
      if (typeof raw !== 'string') {
        throw new BadRequestException(`${key}（${label}）必须是字符串`);
      }
      return {
        key, label, secret: true, action: 'update',
        current: configured ? '已配置（掩码）' : '未配置', next: '将更新密钥',
        value: schema ? this.config.parseValue(schema.key, raw) : raw,
        channel, field, kind: channel ? 'config' : 'general',
      };
    }
    const parsed = schema && channel ? this.normalizeValue(channel, field, raw)
      : schema ? this.config.parseValue(schema.key, raw)
      : raw;
    return {
      key, label, secret: false,
      action: parsed === currentRaw ? 'unchanged' : 'update',
      current: currentRaw ?? '', next: parsed, value: parsed,
      channel, field, kind: channel ? 'config' : 'general',
    };
  }

  importSummary(entries: PaymentJsonEntry[]) {
    return {
      update: entries.filter((e) => e.action === 'update').length,
      keep: entries.filter((e) => e.action === 'keep').length,
      unchanged: entries.filter((e) => e.action === 'unchanged').length,
    };
  }

  /** 确认导入：渠道项分组 upsert 专用表（新渠道新增），general 写配置中心 */
  applyImport(entries: PaymentJsonEntry[], updatedBy: string, reason: string): string[] {
    const applied: string[] = [];
    const byChannel = new Map<string, ChannelPatch & { values: Record<string, unknown> }>();
    for (const e of entries) {
      if (e.action !== 'update') continue;
      if (e.channel && e.field) {
        const patch = byChannel.get(e.channel) ?? { values: {} };
        if (e.kind === 'meta') {
          if (e.field === 'status') patch.status = e.value as number;
          else if (e.field === 'sort_order') patch.sort_order = e.value as number;
          else if (e.field === 'name') patch.name = e.value as string;
          else if (e.field === 'description') patch.description = e.value as string;
          else if (e.field === 'checkout_kind') patch.checkout_kind = e.value as string;
          else if (e.field === 'extra') patch.extra = e.value as Record<string, unknown>;
        } else {
          patch.values[e.field] = e.value;
        }
        byChannel.set(e.channel, patch);
      } else {
        this.config.set(e.key, e.value, updatedBy, reason);
      }
      applied.push(e.key);
    }
    for (const [channel, patch] of byChannel) {
      this.updateChannel(channel, patch, updatedBy);
    }
    return applied;
  }
}
