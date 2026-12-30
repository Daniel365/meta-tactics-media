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
  /**
   * 对应的旧环境变量名（env 回落兼容）：DB 未配置（无行或空串）时读
   * process.env[env]，来源标 env；后台保存后 DB 覆盖 env，清空回落 env。
   * 运行时配置统一在此维护，.env 只留引导项与这些回落默认值。
   */
  env?: string;
  /** 改了需重启进程才生效（构造期/启动期读取）；后台明示，不承诺热生效 */
  restartRequired?: boolean;
  /**
   * 旧键（双读兼容）：canonical DB > 旧 DB > env > 默认；写入/展示/导出只出 canonical，
   * 旧键仅入站兼容（支付通用项由 payment.* 点分键迁全下划线 canonical）。
   */
  legacyKey?: string;
  /** 数值范围（写入校验拒绝越界，存量越界读时钳制）；同时要求整数 */
  min?: number;
  max?: number;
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
  model: '文本模型运行时',
  agent: 'AI Agent 运行时',
  collect: '采集运行时',
  transcribe: '转写服务',
  publish: '发布运行时',
  digital_human: '数字人驱动',
  skill: '技能运行时',
  system: '系统运行时',
  mail: '邮件 SMTP（找回密码）',
  assistant: 'AI 助手（管理端）',
  realtime: '实时推送（Socket.IO）',
};

export const CONFIG_SCHEMAS: ConfigSchemaItem[] = [
  // ---- 微信/支付宝渠道参数：已迁专用表 payment_channel_configs 维护 ----
  // 下列 payment.wechat.* / payment.alipay.* schema 保留作字段白名单/元数据
  // 与双读回落（过渡一版）；保存入口改写专用表，旧键不再写入。
  // 支付通用（payment_enabled 等全下划线 canonical）非渠道属性，继续在配置中心维护；
  // 旧 payment.order_timeout_minutes / payment.refund_requires_review / payment.mock_enabled 双读兼容。
  // ---- 微信支付 ----
  { key: 'payment.wechat.enabled', component: 'payment.wechat', label: '启用微信支付', desc: '关闭后下单页不展示微信支付渠道', type: 'boolean', defaultValue: false },
  { key: 'payment.wechat.app_id', component: 'payment.wechat', label: 'App ID', desc: '微信开放平台 / 公众号 / 小程序的 App ID，须与商户号绑定', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.mch_id', component: 'payment.wechat', label: '商户号', desc: '微信支付商户号', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.api_v3_key', component: 'payment.wechat', label: 'API v3 Key', desc: '商户平台设置的 32 位 APIv3 密钥，用于回调解密与签名', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.wechat.cert_serial_no', component: 'payment.wechat', label: '商户证书序列号', desc: '商户 API 证书序列号', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.private_key', component: 'payment.wechat', label: '商户私钥', desc: '商户 API 私钥 PEM 全文', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.wechat.platform_public_key', component: 'payment.wechat', label: '平台公钥证书', desc: '微信支付平台公钥 PEM，用于回调与应答验签', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.notify_url', component: 'payment.wechat', label: '支付回调', desc: '微信支付结果通知的公网 HTTPS 地址', type: 'string', defaultValue: '', required: true },
  { key: 'payment.wechat.sandbox', component: 'payment.wechat', label: '沙箱模式', desc: '微信支付无公开沙箱，此标记仅区分环境，联调靠小额真实支付', type: 'boolean', defaultValue: false },

  // ---- 支付宝 ----
  { key: 'payment.alipay.enabled', component: 'payment.alipay', label: '启用支付宝', desc: '关闭后下单页不展示支付宝渠道', type: 'boolean', defaultValue: false },
  { key: 'payment.alipay.app_id', component: 'payment.alipay', label: '应用App ID', desc: '支付宝开放平台应用 App ID', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.private_key', component: 'payment.alipay', label: '应用私钥', desc: '应用私钥（PKCS8，RSA2）', type: 'string', defaultValue: '', secret: true, required: true },
  { key: 'payment.alipay.alipay_public_key', component: 'payment.alipay', label: '支付宝公钥', desc: '支付宝公钥，用于回调验签', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.notify_url', component: 'payment.alipay', label: '异步回调', desc: '支付宝支付结果异步通知的公网地址', type: 'string', defaultValue: '', required: true },
  { key: 'payment.alipay.return_url', component: 'payment.alipay', label: '同步返回', desc: '支付完成后浏览器跳回的页面地址', type: 'string', defaultValue: '' },
  { key: 'payment.alipay.sandbox', component: 'payment.alipay', label: '沙箱模式', desc: '开启后走支付宝沙箱网关，仅联调使用', type: 'boolean', defaultValue: false },

  // ---- 支付通用（canonical 全下划线；旧 payment.* 点分键双读兼容、写入只写 canonical） ----
  { key: 'cashier_enabled', component: 'payment', label: '启用统一收银台', desc: '三项目统一收银台入口总开关（契约 1.2）：关闭后 quote/confirm 拒绝新单，已建订单的查单、关单、回调与退款不受影响。默认开启，真实收款仍由「启用真实支付」与渠道配置决定', type: 'boolean', defaultValue: true },
  { key: 'payment_enabled', component: 'payment', label: '启用真实支付', desc: '真实支付总开关：关闭后真实渠道不可新下单（渠道启用与商户参数仍须齐全、结算方式仍须接通）；已支付订单的履约与退款执行不受影响。首次升级按现有渠道是否可下单自动回填', type: 'boolean', defaultValue: false },
  { key: 'payment_mock_enabled', component: 'payment', label: '模拟支付（仅开发联调）', desc: '开启后收银台展示「模拟支付（开发模拟）」渠道，下单走假支付直接成功且不计邀请分佣；不依赖真实支付总开关。生产环境强制关闭、忽略环境变量回落，开启保存会被拒绝', type: 'boolean', defaultValue: false, env: 'PAYMENT_MOCK', legacyKey: 'payment.mock_enabled' },
  { key: 'payment_order_timeout_minutes', component: 'payment', label: '订单超时（分钟）', desc: '未支付订单自动关闭的时长（5–1440 分钟）', type: 'number', defaultValue: 30, min: 5, max: 1440, legacyKey: 'payment.order_timeout_minutes' },
  { key: 'payment_refund_requires_review', component: 'payment', label: '退款需审核', desc: '开启后用户退款申请先进入待审，管理员确认后才执行；关闭后用户申请直接执行。管理员直退不受此开关限制，但记审计', type: 'boolean', defaultValue: true, legacyKey: 'payment.refund_requires_review' },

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
  { key: 'site.admin_domain', component: 'site', label: '后台站点域名', desc: '后台管理端对外访问根地址，用于拼管理员找回密码链接（与 site.domain 的前台地址分开）', type: 'string', defaultValue: 'http://127.0.0.1:3102', env: 'ADMIN_SITE_URL' },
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
  { key: 'security.dev_demo_fallback', component: 'security', label: '开发演示回落', desc: '开发演示回落开关：开启后未登录回落演示账号，生产必须关闭（env DEV_DEMO_FALLBACK=1 回落）', type: 'boolean', defaultValue: false, env: 'DEV_DEMO_FALLBACK' },
  { key: 'security.admin_session_hours', component: 'security', label: '管理员会话时长（小时）', desc: '管理员登录会话有效期，AdminService 建会话时读取', type: 'number', defaultValue: 12 },
  { key: 'security.coupon_redeem_max_attempts', component: 'security', label: '兑换码限频（次/10分钟）', desc: '单用户 10 分钟内兑换码尝试上限，防刷码', type: 'number', defaultValue: 10 },

  // ---- meta-tactics-gateway 网关（模型/音色/数字人资产目录同步） ----
  { key: 'gateway.base_url', component: 'gateway', label: '网关地址', desc: 'meta-tactics-gateway API 根地址（如 http://127.0.0.1:3101/api，与 gateway-proxy 的 GATEWAY_URL 同口径），同步拼接 /v1/models、/v1/voices、/v1/digital-humans、/v1/cost/internal；不写死在代码里', type: 'string', defaultValue: '', env: 'GATEWAY_URL' },
  { key: 'gateway.api_key', component: 'gateway', label: '网关密钥', desc: 'meta-tactics-gateway 鉴权密钥，请求以 X-API-KEY（现有 gateway-proxy 方式）+ Authorization: Bearer 携带；加密落库、后台只回掩码', type: 'string', defaultValue: '', secret: true, env: 'GATEWAY_KEY' },
  { key: 'knowledge.embedding_model', component: 'gateway', label: '知识索引向量模型', desc: '个人知识索引向量走网关供给通道（gateway.base_url + /v1/embeddings）的模型 id；留空 = 关键词模式诚实降级，不假装语义检索', type: 'string', defaultValue: '' },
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
  // ---- 运行时 env 迁移（原散落 process.env 直读，统一在此维护；env 仅作回落） ----
  // 文本模型 / 本机 Agent
  { key: 'model.codex_bin', component: 'model', label: 'Codex 可执行文件', desc: '本机 Agent（codex CLI）的路径或命令名', type: 'string', defaultValue: 'codex', env: 'AI_CODEX_BIN' },
  { key: 'model.codex_timeout_ms', component: 'model', label: 'Codex 超时（毫秒）', desc: '本机 Agent 单次调用的最长等待，超时即放弃本次调用', type: 'number', defaultValue: 90000, env: 'AI_CODEX_TIMEOUT' },
  { key: 'model.local_agent', component: 'model', label: '本机 Agent', desc: 'codex = 优先用本机 codex CLI 生成；none/留空 = 使用云端模型', type: 'string', defaultValue: '', env: 'AI_LOCAL_AGENT' },
  { key: 'model.production_segment_timeout_ms', component: 'model', label: '成片分段超时（毫秒）', desc: '成片流水线单段模型调用的最长等待', type: 'number', defaultValue: 90000, env: 'AI_PRODUCTION_SEGMENT_TIMEOUT' },
  { key: 'agent.model_timeout_ms', component: 'agent', label: 'Agent 模型超时（毫秒）', desc: 'Agentic 编排单次模型决策的最长等待', type: 'number', defaultValue: 20000, env: 'AGENT_MODEL_TIMEOUT_MS' },
  { key: 'agent.harness_enabled', component: 'agent', label: 'Python Harness 开关', desc: '开启后决策委托 Python AI Agent（apps/agent）；未开启或失败降级本地规划', type: 'boolean', defaultValue: false, env: 'AI_AGENT_HARNESS_ENABLED' },
  { key: 'agent.base_url', component: 'agent', label: 'Python Agent 地址', desc: 'Python AI Agent（FastAPI）根地址；填了且开关开启才调用', type: 'string', defaultValue: 'http://127.0.0.1:8899', env: 'AI_AGENT_BASE_URL' },
  { key: 'agent.api_prefix', component: 'agent', label: 'Python Agent API 前缀', desc: 'Python Agent 路由前缀，决策端点为 <前缀>/ai/harness/decide', type: 'string', defaultValue: '/api', env: 'AI_AGENT_API_PREFIX' },

  // 安全（内部通道双鉴权；密钥加密落库、后台只回掩码）
  { key: 'security.backend_api_key', component: 'security', label: '服务级主密钥', desc: '内部通道签名主密钥（kid=primary），与 Python Agent 侧约定一致；轮换后旧签名立即失效', type: 'string', defaultValue: '', secret: true, env: 'BACKEND_API_KEY' },
  { key: 'security.backend_api_keys', component: 'security', label: '服务级密钥列表', desc: 'kid:secret 逗号分隔的轮换密钥列表，主密钥覆盖同名 kid', type: 'string', defaultValue: '', secret: true, env: 'BACKEND_API_KEYS' },
  { key: 'security.ticket_secret', component: 'security', label: '用户票据主密钥', desc: '服务间用户票据签发主密钥', type: 'string', defaultValue: '', secret: true, env: 'SERVICE_USER_TICKET_SECRET' },
  { key: 'security.ticket_secrets', component: 'security', label: '用户票据密钥列表', desc: 'kid:secret 逗号分隔的票据验签密钥列表（轮换期逐个尝试）', type: 'string', defaultValue: '', secret: true, env: 'SERVICE_USER_TICKET_SECRETS' },
  { key: 'security.internal_ip_allowlist', component: 'security', label: '内部通道 IP 白名单', desc: '内部通道允许的来源 IP/CIDR 列表（格式见 security/ip-allowlist）；留空不限制', type: 'string', defaultValue: '', env: 'INTERNAL_IP_ALLOWLIST' },
  { key: 'security.internal_scope_map', component: 'security', label: '内部通道 Scope 映射', desc: 'kid 到平台/场景权限的映射（格式见 security/scope）；留空不做 scope 校验', type: 'string', defaultValue: '', env: 'INTERNAL_SCOPE_MAP' },
  { key: 'system.tls_verify', component: 'system', label: '出站 TLS 严格校验', desc: '开启后本机出站 HTTPS 校验证书；本机代理 TUN 中间层下可能失败，默认关闭仅限本机开发', type: 'boolean', defaultValue: false, env: 'MD_TLS_VERIFY' },

  // 采集 / 转写 / 系统运行时
  { key: 'collect.video_intel_auto_fetch', component: 'collect', label: '启动时自动采集', desc: '开启后服务启动自动抓一轮样本；默认关闭，避免每次重启烧额度。改后需重启', type: 'boolean', defaultValue: false, env: 'VIDEO_INTEL_AUTO_FETCH', restartRequired: true },
  { key: 'collect.video_intel_seed_path', component: 'collect', label: '种子数据文件', desc: '演示种子 JSON 路径；留空用 apps/api/data/video-intel-seed.json。改后需重启（进程内缓存）', type: 'string', defaultValue: '', env: 'VIDEO_INTEL_SEED', restartRequired: true },
  { key: 'transcribe.python', component: 'transcribe', label: 'Python 解释器', desc: '跑 faster-whisper 的解释器路径或命令名；留空自动探测 .venv-asr / python3。改后需重启', type: 'string', defaultValue: '', env: 'TRANSCRIBE_PYTHON', restartRequired: true },
  { key: 'transcribe.model', component: 'transcribe', label: '模型档位', desc: 'faster-whisper 模型大小（tiny/base/small/medium/large-v3），越大越准也越慢', type: 'string', defaultValue: 'small', env: 'TRANSCRIBE_MODEL' },
  { key: 'transcribe.timeout_ms', component: 'transcribe', label: '单次超时（毫秒）', desc: '一段音频转写的最长等待', type: 'number', defaultValue: 60000, env: 'TRANSCRIBE_TIMEOUT' },
  { key: 'transcribe.worker_enabled', component: 'transcribe', label: '常驻 worker', desc: '开启 = 进程内常驻 worker（模型只加载一次）；关闭 = 每次 spawn 一次性脚本。改后需重启', type: 'boolean', defaultValue: true, env: 'TRANSCRIBE_WORKER', restartRequired: true },
  { key: 'transcribe.debug', component: 'transcribe', label: '转写调试日志', desc: '开启后把 worker stderr 打到服务日志，排查用', type: 'boolean', defaultValue: false, env: 'TRANSCRIBE_DEBUG' },
  { key: 'system.python_bin', component: 'system', label: 'Python 路径（剪辑/数字人）', desc: '成片/剪辑与本地数字人驱动调用的解释器，与转写服务分开配置', type: 'string', defaultValue: '/usr/bin/python3', env: 'PYTHON_BIN' },
  { key: 'system.ytdlp_bin', component: 'system', label: 'yt-dlp 路径', desc: '链接解析下载器；填命令名则走 PATH', type: 'string', defaultValue: 'yt-dlp', env: 'YTDLP_BIN' },
  { key: 'system.plugins_dir', component: 'system', label: '插件目录', desc: '插件扫描根目录；留空按候选路径自动探测。改后重新扫描/重启生效', type: 'string', defaultValue: '', env: 'PLUGINS_DIR', restartRequired: true },
  { key: 'system.plugin_registry_url', component: 'system', label: '插件市场 Registry 地址', desc: '远端插件市场目录 URL（白名单校验）；留空用本地 plugins/registry.json', type: 'string', defaultValue: '', env: 'PLUGIN_REGISTRY_URL' },
  { key: 'plugin_market_paid_enabled', component: 'system', label: '插件付费生态开关', desc: '插件市场付费生态总开关（P2b）：默认关闭，关闭时购买接口明示不可买、已购授权不受影响；开启前主密钥 CONFIG_MASTER_KEY 必须配齐（硬门槛），量到再开（§11.1/§12.4）', type: 'boolean', defaultValue: false, legacyKey: 'plugin.market_paid_enabled' },
  { key: 'plugin_market_commission_rate_percent', component: 'system', label: '插件市场抽成（%）', desc: '作者积分收入平台抽成比例，默认 10%；只影响调整后新订单/按次调用，不追溯（§11.2）', type: 'number', defaultValue: 10, min: 0, max: 50 },
  { key: 'plugin_market_settlement_threshold_points', component: 'system', label: '作者月结门槛（积分）', desc: '作者待结算收益满此积分才月结入账，默认 1000（§11.9）', type: 'number', defaultValue: 1000, min: 1, max: 1000000 },
  { key: 'plugin_market_refund_window_days', component: 'system', label: '插件退款窗口（天）', desc: '购买后窗口内未实际使用可退，默认 7 天；违规下架不受窗口限制（§11.5）', type: 'number', defaultValue: 7, min: 1, max: 90 },
  { key: 'plugin_member_pool_points_monthly', component: 'system', label: '会员池月积分', desc: '会员插件作者分成池每月总积分，按有效使用分配；0=不分配（§13.4）', type: 'number', defaultValue: 0, min: 0, max: 10000000 },
  { key: 'plugin_sandbox_timeout_ms', component: 'system', label: '脚本沙箱超时（毫秒）', desc: 'L2 脚本单次运行时长上限，默认 5000、硬顶 30000，超限强杀不扣费（§6.2）', type: 'number', defaultValue: 5000, min: 100, max: 30000 },
  { key: 'plugin_sandbox_memory_mb', component: 'system', label: '脚本沙箱内存（MB）', desc: 'L2 脚本 worker 内存上限，默认 64、硬顶 256（§6.2）', type: 'number', defaultValue: 64, min: 16, max: 256 },
  { key: 'plugin_sandbox_credits_cap_per_run', component: 'system', label: '脚本单次积分上限', desc: 'L2 脚本单次运行积分消耗封顶（与 manifest 声明取小），默认 50（§6.2）', type: 'number', defaultValue: 50, min: 0, max: 500 },
  { key: 'plugin_sandbox_credits_cap_per_day', component: 'system', label: '脚本每日积分上限', desc: '单用户单脚本插件每日积分消耗封顶，默认 500（§6.2）', type: 'number', defaultValue: 500, min: 0, max: 100000 },
  { key: 'plugin_market_abnormal_calls_per_hour', component: 'system', label: '插件异常调用限流（次/小时）', desc: '单账号单插件每小时调用超此数触发异常共享限流提醒，默认 120（§12.3）', type: 'number', defaultValue: 120, min: 10, max: 100000 },

  // 发布 / 数字人 / 技能
  { key: 'publish.media_secret', component: 'publish', label: '发布媒体签名密钥', desc: '发布链路媒体 URL 签名密钥；留空按既有回落逻辑处理', type: 'string', defaultValue: '', secret: true, env: 'PUBLISH_MEDIA_SECRET' },
  { key: 'site.web_port', component: 'site', label: '前台端口', desc: '拼发布媒体本地 URL 用的前台端口（http://localhost:<端口>）', type: 'number', defaultValue: 3100, env: 'MD_WEB_PORT' },
  { key: 'digital_human.jimeng_access_key', component: 'digital_human', label: '即梦 Access Key', desc: '火山 OpenAPI Access Key（即梦/数字人云驱动）', type: 'string', defaultValue: '', secret: true, env: 'JIMENG_ACCESS_KEY' },
  { key: 'digital_human.jimeng_secret_key', component: 'digital_human', label: '即梦 Secret Key', desc: '火山 OpenAPI Secret Key（即梦/数字人云驱动）', type: 'string', defaultValue: '', secret: true, env: 'JIMENG_SECRET_KEY' },
  { key: 'digital_human.musetalk_endpoint', component: 'digital_human', label: 'MuseTalk 服务地址', desc: '自托管 MuseTalk GPU 推理服务地址；留空表示未部署', type: 'string', defaultValue: '', env: 'MUSETALK_ENDPOINT' },
  { key: 'skill.github_token', component: 'skill', label: 'GitHub Token', desc: '技能导入拉取 GitHub 仓库时用的 Token（提高限额/私有仓库）；加密落库', type: 'string', defaultValue: '', secret: true, env: 'GITHUB_TOKEN' },

  // ---- 邮件 SMTP（忘记密码找回；未配置时找回页明示未配置、不假装已发送） ----
  { key: 'mail.enabled', component: 'mail', label: '启用邮件发送', desc: '开启且 SMTP 配置完整后，用户端/后台忘记密码才能发找回邮件；关闭或未配置时找回接口明示邮件未配置', type: 'boolean', defaultValue: false, env: 'SMTP_ENABLED' },
  { key: 'mail.smtp_host', component: 'mail', label: 'SMTP 服务器', desc: 'SMTP 主机名，如 smtp.qq.com / smtp.163.com / smtp.exmail.qq.com', type: 'string', defaultValue: '', required: true, env: 'SMTP_HOST' },
  { key: 'mail.smtp_port', component: 'mail', label: 'SMTP 端口', desc: '常用 465（隐式 TLS）或 587（STARTTLS）', type: 'number', defaultValue: 587, env: 'SMTP_PORT' },
  { key: 'mail.smtp_secure', component: 'mail', label: '隐式 TLS（465）', desc: '开启 = 连接即 TLS（465 端口）；关闭 = 明文连接后按服务器能力 STARTTLS 升级（587 端口）', type: 'boolean', defaultValue: false, env: 'SMTP_SECURE' },
  { key: 'mail.smtp_user', component: 'mail', label: 'SMTP 账号', desc: '登录 SMTP 的账号（通常是完整邮箱）；与密码成对填写，本机无鉴权中继可都留空', type: 'string', defaultValue: '', env: 'SMTP_USER' },
  { key: 'mail.smtp_pass', component: 'mail', label: 'SMTP 密码/授权码', desc: 'SMTP 密码或邮箱服务商的授权码（QQ/163 等用授权码不是登录密码）；加密落库、后台只回掩码', type: 'string', defaultValue: '', secret: true, env: 'SMTP_PASS' },
  { key: 'mail.smtp_from', component: 'mail', label: '发件人', desc: '发件地址，可写「元弈梦媒 <noreply@example.com>」或裸邮箱；多数服务商要求与 SMTP 账号一致', type: 'string', defaultValue: '', required: true, env: 'SMTP_FROM' },
  { key: 'mail.smtp_allow_insecure_tls', component: 'mail', label: '允许自签 TLS 证书', desc: '仅自建/内网 SMTP 用自签证书时开启；公网服务商保持关闭（严格校验证书）', type: 'boolean', defaultValue: false, env: 'SMTP_ALLOW_INSECURE_TLS' },
  { key: 'mail.reset_token_ttl_minutes', component: 'mail', label: '重置链接有效期（分钟）', desc: '找回链接有效时长，过期需重新申请；链接单次使用', type: 'number', defaultValue: 30 },
  { key: 'mail.reset_cooldown_seconds', component: 'mail', label: '找回申请冷却（秒）', desc: '同一邮箱两次找回申请的最小间隔，防刷邮件', type: 'number', defaultValue: 60 },
  { key: 'mail.reset_daily_limit_per_email', component: 'mail', label: '单邮箱日上限（次）', desc: '同一邮箱 24 小时内找回申请上限（用户/管理员分别计数）', type: 'number', defaultValue: 5 },
  { key: 'mail.reset_daily_limit_per_ip', component: 'mail', label: '单 IP 日上限（次）', desc: '同一 IP 24 小时内找回申请上限（用户/管理员合并计数）', type: 'number', defaultValue: 20 },

  // ---- AI 助手管理端（P1：巡检晨报 / 配置提议） ----
  { key: 'assistant.patrol_enabled', component: 'assistant', label: '巡检晨报开关', desc: '开启后管理助手每日按 assistant.patrol_time 只读巡检并生成晨报+通知，永不自动执行高风险写；调度页停用 assistant-admin-patrol 同样生效', type: 'boolean', defaultValue: true },
  { key: 'assistant.patrol_time', component: 'assistant', label: '巡检晨报时间', desc: '每日巡检时间 HH:MM（服务器本地时间），到点后当日只跑一轮；格式不对回落 08:30', type: 'string', defaultValue: '08:30' },
  { key: 'assistant.config_proposal_ttl_hours', component: 'assistant', label: '配置提议有效期（小时）', desc: '助手配置变更提议 dry-run 后可确认的时长，过期失效需重新生成（1~168）', type: 'number', defaultValue: 24 },
  { key: 'assistant.batch_cap_credits', component: 'assistant', label: '批量量产整单封顶（积分）', desc: 'P2 批量量产整单后端报价封顶，超封顶不创建任何 run（后端定价，前端报价只核对）', type: 'number', defaultValue: 500 },
  { key: 'assistant.batch_max_items', component: 'assistant', label: '批量量产最大条数', desc: 'P2 单批选题上限，失败单条隔离不拖垮整批', type: 'number', defaultValue: 20 },
  { key: 'assistant.topic_schedule_enabled', component: 'assistant', label: '定时选题总开关', desc: 'P2 定时选题只读已有素材生成建议，不采集扣费、不自动发布', type: 'boolean', defaultValue: true },
  { key: 'agent.planner_temperature', component: 'agent', label: '个人 Agent 规划温度', desc: 'Planner 模型规划温度（0.2–0.4 规划档，后台可调，越界钳制）', type: 'number', defaultValue: 0.3 },
  { key: 'agent.planner_enabled', component: 'agent', label: '个人 Agent 模型规划开关', desc: '关闭后 Planner 只走确定性规则与规则兜底，不调模型', type: 'boolean', defaultValue: true },
  { key: 'agent.semi_auto_step_threshold_credits', component: 'agent', label: '半自动单步确认阈值（积分）', desc: '半自动连跑时单步花费超过此值停确认卡；发布与高风险永远停卡', type: 'number', defaultValue: 20 },
  { key: 'agent.run_spend_cap_credits', component: 'agent', label: '个人 Agent 单委托封顶（积分）', desc: '无服务端授权时自动连跑的单 run 封顶参考；超封顶必须确认卡批准', type: 'number', defaultValue: 100 },
  { key: 'agent.daily_spend_cap_credits', component: 'agent', label: '个人 Agent 单日封顶（积分）', desc: '授权未写单日上限时的默认单日花费封顶，超限停卡', type: 'number', defaultValue: 300 },
  { key: 'agent.step_lease_seconds', component: 'agent', label: '步骤租约（秒）', desc: 'running 步骤租约时长，过期回收为可重试失败（防进程崩溃卡死）', type: 'number', defaultValue: 900 },
  { key: 'agent.quiet_start', component: 'agent', label: '主动免打扰开始', desc: '定时委托/主动建议免打扰时段开始 HH:MM，留空关闭', type: 'string', defaultValue: '23:00' },
  { key: 'agent.quiet_end', component: 'agent', label: '主动免打扰结束', desc: '定时委托/主动建议免打扰时段结束 HH:MM，留空关闭', type: 'string', defaultValue: '08:00' },
  { key: 'assistant.plugin_tool_cost_cap_credits', component: 'assistant', label: '插件工具单次成本封顶（积分）', desc: '插件 manifest 自报成本的后端封顶，超封顶拒绝调用；实际扣费走账本幂等', type: 'number', defaultValue: 50 },
  { key: 'pricing.rewrite', component: 'credits', label: '写稿价（积分）', desc: '非会员单篇写稿后端定价，改后新报价生效、存量账目不变', type: 'number', defaultValue: 4 },
  { key: 'pricing.member_writing', component: 'credits', label: '会员写稿价（积分）', desc: '会员单篇写稿后端定价', type: 'number', defaultValue: 2 },
  { key: 'pricing.rewrite_variants', component: 'credits', label: '三版口播价（积分）', desc: '三版口播后端定价', type: 'number', defaultValue: 12 },
  { key: 'pricing.deep_article', component: 'credits', label: '长文正文价（积分）', desc: '一稿多吃长文正文后端定价（配图另计）', type: 'number', defaultValue: 4 },
  { key: 'pricing.image', component: 'credits', label: '配图单张价（积分）', desc: '长文动态配图每张后端定价', type: 'number', defaultValue: 4 },
  { key: 'pricing.video_cover', component: 'credits', label: '封面价（积分）', desc: '封面生成后端定价', type: 'number', defaultValue: 4 },
  { key: 'pricing.digital_human', component: 'credits', label: '数字人成片价（积分）', desc: '非会员数字人口播成片后端定价', type: 'number', defaultValue: 18 },
  { key: 'pricing.member_digital_human', component: 'credits', label: '会员数字人成片价（积分）', desc: '会员数字人口播成片后端定价', type: 'number', defaultValue: 15 },
  { key: 'pricing.ai_review', component: 'credits', label: 'AI 复盘价（积分）', desc: 'AI 复盘诊断后端定价', type: 'number', defaultValue: 8 },
  { key: 'pricing.analysis', component: 'credits', label: '爆款拆解价（积分）', desc: '爆款拆解后端定价', type: 'number', defaultValue: 5 },
  { key: 'pricing.transcription', component: 'credits', label: '转写价（积分/5分钟）', desc: '转写每 5 分钟后端定价', type: 'number', defaultValue: 5 },
  { key: 'pricing.knowledge_analysis', component: 'credits', label: '知识库分析价（积分/条）', desc: '知识库分析每条后端定价（总价钳制 5–60）', type: 'number', defaultValue: 2 },

  // ---- 实时推送 Socket.IO（3101 /user /admin /ticket） ----
  { key: 'realtime.max_connections_per_principal', component: 'realtime', label: '单账号连接上限', desc: '同一用户/管理员同时在线的 socket 连接上限（多设备共存），超限拒绝握手', type: 'number', defaultValue: 10 },
  { key: 'realtime.max_connects_per_ip_per_minute', component: 'realtime', label: '单 IP 建连限频（次/分钟）', desc: '单 IP 每分钟 socket 握手上限，防刷连接', type: 'number', defaultValue: 120 },
  { key: 'realtime.cors_origins', component: 'realtime', label: '允许的 Origin 白名单', desc: '逗号分隔的完整 Origin（如 https://app.example.com）；本机 localhost/127.0.0.1 任意端口始终允许', type: 'string', defaultValue: '' },
  { key: 'realtime.redis_enabled', component: 'realtime', label: 'Redis adapter（多实例）', desc: '预留开关：单实例部署保持关闭；多实例时开启并填 Redis 地址，改后需重启', type: 'boolean', defaultValue: false, restartRequired: true },
  { key: 'realtime.redis_url', component: 'realtime', label: 'Redis 地址', desc: '如 redis://127.0.0.1:6379；仅 realtime.redis_enabled 开启时使用，改后需重启', type: 'string', defaultValue: '', restartRequired: true },
];

export const CONFIG_SCHEMA_MAP: Map<string, ConfigSchemaItem> = new Map(
  CONFIG_SCHEMAS.map((item) => [item.key, item]),
);

/** 旧键 → canonical 键（双读/入站兼容用；展示、写入、导出只出 canonical） */
export const CONFIG_LEGACY_KEY_MAP: Map<string, string> = new Map(
  CONFIG_SCHEMAS.filter((item) => item.legacyKey).map((item) => [item.legacyKey!, item.key]),
);

/** 任意入站键归一到 canonical（旧键映射，canonical/未知键原样） */
export function canonicalConfigSchemaKey(key: string): string {
  return CONFIG_LEGACY_KEY_MAP.get(key) ?? key;
}

/**
 * 引导项（bootstrap）：启动必需、只能放 .env / 进程环境，不进配置中心编辑。
 * 后台配置中心只读明示是否已配置（不回值），避免误以为能在页面改。
 */
export const BOOTSTRAP_ENV_ITEMS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'PORT', label: '后端端口', desc: 'API 监听端口（默认 3101），进程启动时读取' },
  { key: 'DATABASE_PATH', label: '数据库路径', desc: 'SQLite 文件位置，打开数据库前就需要，无法存进数据库自身' },
  { key: 'CONFIG_MASTER_KEY', label: '配置主密钥', desc: '敏感配置 AES 加密主密钥；改动会使已加密配置无法解密' },
  { key: 'SECRET_ENCRYPTION_KEY', label: '用户密钥加密主密钥', desc: 'BYOK 等用户密钥的加密主密钥；改动会使存量密文无法解密' },
  { key: 'APP_ENV', label: '运行环境', desc: 'dev / production；生产必须显式配置加密主密钥' },
  { key: 'ADMIN_INITIAL_PASSWORD', label: '初始管理员密码', desc: '仅首次初始化管理员时使用，初始化后不再读取' },
  { key: 'NODE_EXTRA_CA_CERTS', label: 'CA 证书链', desc: 'Node 出站 HTTPS 的系统证书链路径，进程启动期生效' },
];
