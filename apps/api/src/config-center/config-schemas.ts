/**
 * 动态配置中心 · 配置项 schema 注册表。
 *
 * 与旧配置（api/system/config.service.ts，system_settings 表、env 风格键）并存：
 * 这里是新体系，键为点分命名空间（component.子项），存 system_configs 表，
 * 供支付 / 分佣 / 会员 / 功能开关等新模块读取，旧配置不动。
 *
 * 新增配置项只往 CONFIG_SCHEMAS 里加一行：DynamicConfigService 的校验、
 * 类型解析、后台列表分组都以这张表为准，不再散落硬编码默认值。
 */

export type ConfigValueType = 'string' | 'number' | 'boolean' | 'json';

export interface ConfigSchemaItem {
  /** 点分命名空间键，如 payment.wechat.app_id */
  key: string;
  /** 所属组件（后台分组），如 payment.wechat / referral / site */
  component: string;
  label: string;
  desc: string;
  type: ConfigValueType;
  /** 未在 DB 配置时的默认值，类型须与 type 对应 */
  defaultValue: string | number | boolean | Record<string, unknown> | unknown[];
  /** 敏感项：加密落库、后台只回掩码、版本表只存掩码 */
  secret?: boolean;
  /** 业务上必填（元数据，供后台标星与完整性检查；set() 不因空串拒绝，以便清空回落） */
  required?: boolean;
}

/** 组件中文名，供后台分组标题；未登记的组件回落显示 component 本身 */
export const CONFIG_COMPONENT_LABELS: Record<string, string> = {
  'payment.wechat': '微信支付',
  'payment.alipay': '支付宝',
  payment: '支付通用',
  referral: '邀请分佣',
  site: '站点',
  credits: '积分',
  membership: '会员',
  billing: '计费展示',
  feature: '功能开关',
  security: '安全',
  gateway: 'meta-tactics-gateway 网关',
  risk: '风控处罚',
};

export const CONFIG_SCHEMAS: ConfigSchemaItem[] = [
  // ---- 微信支付 ----
  { key: 'payment.wechat.enabled', component: 'payment.wechat', label: '启用微信支付', desc: '关闭后下单页不展示微信支付渠道', type: 'boolean', defaultValue: false },
  { key: 'payment.wechat.app_id', component: 'payment.wechat', label: 'AppID', desc: '微信开放平台 / 公众号 / 小程序的 AppID', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.mch_id', component: 'payment.wechat', label: '商户号', desc: '微信支付商户号 mchid', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.api_v3_key', component: 'payment.wechat', label: 'APIv3 密钥', desc: '商户平台设置的 32 位 APIv3 密钥，用于回调解密与签名', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.wechat.cert_serial_no', component: 'payment.wechat', label: '商户证书序列号', desc: '商户 API 证书序列号，请求头 Wechatpay-Serial', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.private_key', component: 'payment.wechat', label: '商户私钥', desc: '商户 API 私钥 PEM（apiclient_key.pem 全文）', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.wechat.platform_public_key', component: 'payment.wechat', label: '微信支付公钥', desc: '微信支付公钥模式可选：填了走公钥验签，不填走平台证书模式', type: 'string', defaultValue: '' },
  { key: 'payment.wechat.notify_url', component: 'payment.wechat', label: '支付回调地址', desc: '微信支付结果通知的公网 HTTPS 地址', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.sandbox', component: 'payment.wechat', label: '沙箱模式', desc: '开启后走微信支付沙箱环境，仅联调使用', type: 'boolean', defaultValue: false },

  // ---- 支付宝 ----
  { key: 'payment.alipay.enabled', component: 'payment.alipay', label: '启用支付宝', desc: '关闭后下单页不展示支付宝渠道', type: 'boolean', defaultValue: false },
  { key: 'payment.alipay.app_id', component: 'payment.alipay', label: 'AppID', desc: '支付宝开放平台应用 AppID', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.private_key', component: 'payment.alipay', label: '应用私钥', desc: '应用私钥（PKCS8，RSA2）', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.alipay.alipay_public_key', component: 'payment.alipay', label: '支付宝公钥', desc: '支付宝公钥，用于回调验签', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.notify_url', component: 'payment.alipay', label: '异步通知地址', desc: '支付宝支付结果异步通知的公网地址', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.return_url', component: 'payment.alipay', label: '同步跳转地址', desc: '支付完成后浏览器跳回的页面地址', type: 'string', defaultValue: '' },
  { key: 'payment.alipay.sandbox', component: 'payment.alipay', label: '沙箱模式', desc: '开启后走支付宝沙箱网关，仅联调使用', type: 'boolean', defaultValue: false },

  // ---- 支付通用 ----
  { key: 'payment.order_timeout_minutes', component: 'payment', label: '订单超时（分钟）', desc: '未支付订单自动关闭的时长', type: 'number', defaultValue: 30 },
  { key: 'payment.refund_requires_review', component: 'payment', label: '退款需审核', desc: '开启后退款申请需管理员审核才执行', type: 'boolean', defaultValue: true },
  { key: 'payment.mock_enabled', component: 'payment', label: '模拟支付', desc: '开发模拟支付开关：开启后下单可走假支付直接成功，生产必须关闭', type: 'boolean', defaultValue: false },

  // ---- 邀请分佣 ----
  { key: 'referral.first_rate', component: 'referral', label: '首单分佣比例', desc: '被邀请人首单实付金额的分佣比例（0~1）', type: 'number', defaultValue: 0.2 },
  { key: 'referral.repeat_rate', component: 'referral', label: '复购分佣比例', desc: '被邀请人复购实付金额的分佣比例（0~1）', type: 'number', defaultValue: 0.1 },
  { key: 'referral.repeat_window_days', component: 'referral', label: '复购窗口（天）', desc: '绑定后多少天内的复购仍计分佣', type: 'number', defaultValue: 90 },
  { key: 'referral.freeze_days', component: 'referral', label: '佣金冻结（天）', desc: '佣金产生后冻结天数，防退款冲正', type: 'number', defaultValue: 15 },
  { key: 'referral.settlement_day', component: 'referral', label: '结算日', desc: '每月结算日（1~28），到日汇总可结算佣金', type: 'number', defaultValue: 10 },
  { key: 'referral.min_settlement_fen', component: 'referral', label: '最低结算额（分）', desc: '单次结算最低金额，不足顺延下期', type: 'number', defaultValue: 100 },
  { key: 'referral.invite_bonus_credits', component: 'referral', label: '邀请奖励积分', desc: '邀请成功后给邀请人的积分奖励数', type: 'number', defaultValue: 300 },
  { key: 'referral.invite_bonus_enabled', component: 'referral', label: '启用邀请奖励积分', desc: '关闭后邀请成功不再发积分奖励（分佣不受影响）', type: 'boolean', defaultValue: true },

  // ---- 站点 ----
  { key: 'site.domain', component: 'site', label: '站点域名', desc: '站点对外访问根地址，用于拼回调、分享链接', type: 'string', defaultValue: 'http://127.0.0.1:3100', required: true },
  { key: 'site.name', component: 'site', label: '站点名称', desc: '页面标题与通知中展示的站点名', type: 'string', defaultValue: '元弈梦媒 MetaDream' },
  { key: 'site.customer_service', component: 'site', label: '客服联系方式', desc: '页脚 / 帮助中心展示的客服微信或电话', type: 'string', defaultValue: '' },

  // ---- 积分 / 会员 ----
  { key: 'credits.exchange_rate_display', component: 'credits', label: '积分兑换展示比', desc: '仅展示用：1 元 = N 积分的文案换算，不参与实际扣费', type: 'number', defaultValue: 10 },
  { key: 'credits.single_charge_cap', component: 'credits', label: '单次生成封顶（积分）', desc: '组合型定价单次结算封顶：购物车总价超过此值时 cap 行抵扣到封顶价，后端权威重算；0 = 不封顶', type: 'number', defaultValue: 50 },
  { key: 'membership.benefit_version_policy', component: 'membership', label: '权益版本策略', desc: '会员权益变更时的生效策略：follow_discount_lock_grant = 跟随折扣、锁定发放', type: 'string', defaultValue: 'follow_discount_lock_grant' },
  { key: 'membership.expire_remind_days', component: 'membership', label: '到期提醒（天）', desc: '会员到期前多少天开始提醒续费', type: 'number', defaultValue: 3 },
  { key: 'membership.digital_human_monthly_minutes', component: 'membership', label: '会员数字人月额度（分钟）', desc: '会员每月数字人生成分钟数；权益模板 quota 配置优先于此值', type: 'number', defaultValue: 60 },
  { key: 'membership.tts_monthly_chars', component: 'membership', label: '会员 TTS 月额度（字）', desc: '会员每月配音字数；权益模板 quota 配置优先于此值', type: 'number', defaultValue: 50000 },
  { key: 'membership.nonmember_digital_human_monthly_minutes', component: 'membership', label: '非会员数字人月额度（分钟）', desc: '非会员仅基础库数字人，每月生成分钟数', type: 'number', defaultValue: 5 },
  { key: 'membership.nonmember_tts_monthly_chars', component: 'membership', label: '非会员 TTS 月额度（字）', desc: '非会员仅基础库音色，每月配音字数', type: 'number', defaultValue: 5000 },
  { key: 'membership.coupon_default_sku', component: 'membership', label: '兑换会员默认套餐', desc: '兑换会员天数且用户无现有套餐时落的商品 sku（决定权益绑定）', type: 'string', defaultValue: 'creator' },
  { key: 'billing.credit_perks', component: 'billing', label: '积分充值权益说明', desc: '积分充值卡展示的通用权益文案列表（JSON string[]）', type: 'json', defaultValue: ['积分长期有效，不过期', '可与会员权益叠加使用', '平台原因失败自动退回积分'] },
  { key: 'billing.display_rules', component: 'billing', label: '计费标准说明', desc: '计费标准 tab 展示的动态说明文案列表（JSON string[]）', type: 'json', defaultValue: ['会员写稿 2 积分/篇，非会员 4 积分/篇', '公众号深度长文正文 2 积分/篇，配图按张计费', '实际动态配图张数计费，平台原因失败自动退分'] },

  // ---- 功能开关 ----
  { key: 'feature.referral_enabled', component: 'feature', label: '邀请分佣总开关', desc: '关闭后邀请入口隐藏且不再产生新佣金', type: 'boolean', defaultValue: true },
  { key: 'feature.redeem_enabled', component: 'feature', label: '兑换码开关', desc: '开启后用户可使用兑换码兑换积分 / 会员天数（billing 页入口）', type: 'boolean', defaultValue: true },
  { key: 'feature.digital_human_billing_mode', component: 'feature', label: '数字人计费模式', desc: 'quota = 月额度制（会员免费供给、扣分钟/TTS字数额度，默认）；credits = 切回积分制（会员15/非会员18，读扣分表）', type: 'string', defaultValue: 'quota' },
  { key: 'feature.digital_human_enabled', component: 'feature', label: '数字人开关', desc: '关闭后数字人入口隐藏且不可下单生成', type: 'boolean', defaultValue: true },
  { key: 'feature.byok_enabled', component: 'feature', label: 'BYOK 自带 Key 开关', desc: '关闭后禁止新建/切换为 BYOK（自带 API Key）模型，存量 BYOK 模型不受影响；后台永不展示用户 Key 明文，用量聚合见系统运维 BYOK 区段', type: 'boolean', defaultValue: true },

  // ---- 安全 ----
  { key: 'security.dev_demo_fallback', component: 'security', label: '开发演示回落', desc: '开发演示回落开关：开启后未登录回落演示账号，生产必须关闭', type: 'boolean', defaultValue: false },
  { key: 'security.admin_session_hours', component: 'security', label: '管理员会话时长（小时）', desc: '管理员登录会话有效期，AdminService 建会话时读取', type: 'number', defaultValue: 12 },
  { key: 'security.coupon_redeem_max_attempts', component: 'security', label: '兑换码限频（次/10分钟）', desc: '单用户 10 分钟内兑换码尝试上限，防刷码', type: 'number', defaultValue: 10 },

  // ---- meta-tactics-gateway 网关（模型/音色/数字人资产目录同步） ----
  { key: 'gateway.base_url', component: 'gateway', label: '网关地址', desc: 'meta-tactics-gateway API 根地址（如 http://127.0.0.1:3101/api，与 gateway-proxy 的 GATEWAY_URL 同口径），同步拼接 /v1/models、/v1/voices、/v1/digital-humans、/v1/cost/internal；不写死在代码里', type: 'string', defaultValue: '' },
  { key: 'gateway.api_key', component: 'gateway', label: '网关密钥', desc: 'meta-tactics-gateway 鉴权密钥，请求以 X-API-KEY（现有 gateway-proxy 方式）+ Authorization: Bearer 携带；加密落库、后台只回掩码', type: 'string', defaultValue: '', secret: true },
  { key: 'gateway.sync_enabled', component: 'gateway', label: '资产定时同步', desc: '开启后按 gateway.sync_interval_minutes 定时增量同步网关目录（ETag 304 不更新）；默认关闭、仅后台手动同步', type: 'boolean', defaultValue: false },
  { key: 'gateway.sync_interval_minutes', component: 'gateway', label: '资产同步间隔（分钟）', desc: '定时同步开启时的间隔（分钟），默认 5；0 = 不自动同步', type: 'number', defaultValue: 5 },

  // ---- 风控处罚（采集免费，异常由网关报警、后台处罚） ----
  { key: 'risk.enforcement_enabled', component: 'risk', label: '接收处罚开关', desc: '开启（默认）：接收网关风控信号并可处罚（throttle 自动限流、管理员封禁/IP 禁止/限流、采集接口拦截生效）；关闭：只记录告警不处罚（不自动限流、封禁等动作禁用、存量处罚暂不拦截，解除处罚仍可用）。后台风控页与配置中心均可调，变更记审计', type: 'boolean', defaultValue: true },
  { key: 'risk.sync_enabled', component: 'risk', label: '风控事件定时拉取', desc: '开启后按 risk.sync_interval_minutes 拉取网关 GET /api/v1/risk/events（internal key 复用 gateway.base_url/api_key）；关闭后仅后台手动同步与 webhook', type: 'boolean', defaultValue: true },
  { key: 'risk.sync_interval_minutes', component: 'risk', label: '风控拉取间隔（分钟）', desc: '定时拉取网关风控事件的间隔（分钟），网关建议 1 分钟轮询；0 = 不自动拉取', type: 'number', defaultValue: 1 },
  { key: 'risk.webhook_secret', component: 'risk', label: '风控 webhook 密钥', desc: '网关推送 POST /api/risk/webhook 的签名密钥：X-Risk-Signature=sha256=HMAC(secret,"<X-Risk-Timestamp>.<body>")；未配置时拒绝接收 webhook；加密落库、后台只回掩码', type: 'string', defaultValue: '', secret: true },
  { key: 'risk.auto_throttle_enabled', component: 'risk', label: 'throttle 自动限流', desc: '收到 throttle 级信号自动限流账号/IP 并告警待确认；关闭后只告警。ban_suggest 永远只告警、封禁需管理员确认', type: 'boolean', defaultValue: true },
  { key: 'risk.throttle_limit_per_hour', component: 'risk', label: '限流额度（次/小时）', desc: '自动/手动限流默认额度：账号或 IP 每小时采集尝试上限，事件 metrics 带 limit_per_hour 时以事件为准', type: 'number', defaultValue: 10 },
  { key: 'risk.throttle_duration_hours', component: 'risk', label: '限流时长（小时）', desc: '自动/手动限流默认时长（小时），到期自动解除；事件 metrics 带 duration_hours 时以事件为准', type: 'number', defaultValue: 24 },
  { key: 'risk.trust_forwarded_for', component: 'risk', label: '信任 X-Forwarded-For', desc: '开启后采集 IP 取 X-Forwarded-For 首段（仅在可信反代后开启，否则可伪造绕过 IP 处罚）；默认取 socket IP', type: 'boolean', defaultValue: false },
];

export const CONFIG_SCHEMA_MAP: Map<string, ConfigSchemaItem> = new Map(
  CONFIG_SCHEMAS.map((item) => [item.key, item]),
);
