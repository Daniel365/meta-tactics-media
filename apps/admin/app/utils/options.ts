/**
 * Option 映射常量：枚举值 → 中文 label（+ 状态色语义）。
 * 页面展示统一走 OptionLabel 组件 find 映射，未知值回退原值。
 * 新增枚举只改这里，筛选 Tabs/Select 与列表展示共用同一份 options。
 */
import type { BadgeTone } from '~/utils/format'

export interface OptionItem {
  label: string
  value: string
  /** 徽章色调（状态类枚举用）；不填走 outline */
  tone?: BadgeTone
}

/** 按 value 在 options 里 find 映射项；找不到返回 undefined */
export function findOption(options: readonly OptionItem[], value: unknown): OptionItem | undefined {
  if (value === null || value === undefined || value === '') return undefined
  return options.find((o) => o.value === String(value))
}

/** 按 value 取 label；未知值回退原值，空值回退 fallback */
export function optionLabel(options: readonly OptionItem[], value: unknown, fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback
  return findOption(options, value)?.label ?? String(value)
}

/**
 * 网关资产类型：contracts SUPPLY_ASSET_KINDS（chat/image/video/tts/stt/digital_human/voice）
 * + 本地同步落库的 model（gateway-catalog 按端点 /v1/models 统一写 kind='model'）。
 */
export const ASSET_KIND_OPTIONS: OptionItem[] = [
  { label: '模型', value: 'model' },
  { label: '对话模型', value: 'chat' },
  { label: '图像模型', value: 'image' },
  { label: '视频模型', value: 'video' },
  { label: '语音合成', value: 'tts' },
  { label: '语音识别', value: 'stt' },
  { label: '数字人', value: 'digital_human' },
  { label: '音色', value: 'voice' },
]

/** 网关资产状态（available/maintenance/offline + 同步消失标 stale，active 为历史兼容值） */
export const ASSET_STATUS_OPTIONS: OptionItem[] = [
  { label: '可用', value: 'available', tone: 'success' },
  { label: '维护中', value: 'maintenance', tone: 'maintenance' },
  { label: '已下线', value: 'offline', tone: 'secondary' },
  { label: '已失效', value: 'stale', tone: 'destructive' },
  { label: '正常', value: 'active', tone: 'success' },
]

/** 场景映射资产大类（后端 asset_kind 枚举，与资产 kind 不同粒度） */
export const SCENE_ASSET_KIND_OPTIONS: OptionItem[] = [
  { label: '模型', value: 'model' },
  { label: '音色', value: 'voice' },
  { label: '数字人', value: 'digital_human' },
]

/** 场景大类 → 可映射的资产 kind 集合（model 覆盖全部模型类资产） */
export const SCENE_KIND_ASSET_KINDS: Record<string, string[]> = {
  model: ['model', 'chat', 'image', 'video', 'tts', 'stt'],
  voice: ['voice', 'tts'],
  digital_human: ['digital_human'],
}

/**
 * 商品类型：后端 products.kind 只接受 membership / credits；
 * addon 为历史兼容值，仅列表/Tabs 展示，表单 Select 只取前两项。
 */
export const PRODUCT_TYPE_OPTIONS: OptionItem[] = [
  { label: '会员套餐', value: 'membership', tone: 'default' },
  { label: '积分充值包', value: 'credits', tone: 'success' },
  { label: '增值包', value: 'addon', tone: 'secondary' },
]

/** 权益模板类型：后端 BENEFIT_TYPES（benefit_templates.type） */
export const BENEFIT_TYPE_OPTIONS: OptionItem[] = [
  { label: '折扣/固定价', value: 'discount', tone: 'warning' },
  { label: '赠送积分', value: 'credits_grant', tone: 'success' },
  { label: '排队优先级', value: 'priority', tone: 'maintenance' },
  { label: '免费额度', value: 'quota', tone: 'secondary' },
  { label: '全库供给', value: 'feature_access', tone: 'default' },
]

/** 网关目录同步状态 */
export const SYNC_STATUS_OPTIONS: OptionItem[] = [
  { label: '已同步', value: 'synced', tone: 'success' },
  { label: '同步中', value: 'syncing', tone: 'warning' },
  { label: '未同步', value: 'never', tone: 'warning' },
  { label: '未配置', value: 'unconfigured', tone: 'warning' },
  { label: '异常', value: 'error', tone: 'destructive' },
]

/** 全局音色性别（tts_voices.gender，空串=未标注由页面 fallback 处理） */
export const VOICE_GENDER_OPTIONS: OptionItem[] = [
  { label: '女声', value: 'female' },
  { label: '男声', value: 'male' },
]

/** 数字人性别（gateway capabilities.gender / meta.gender，空串=未标注） */
export const DIGITAL_HUMAN_GENDER_OPTIONS: OptionItem[] = [
  { label: '男', value: 'male' },
  { label: '女', value: 'female' },
]

/** 性别筛选：全部 / 男 / 女，未标注只在「全部」出现（与用户端一致） */
export const GENDER_FILTER_OPTIONS: OptionItem[] = [
  { label: '全部', value: '' },
  ...DIGITAL_HUMAN_GENDER_OPTIONS,
]

/** 全局音色来源（tts_voices.source） */
export const VOICE_SOURCE_OPTIONS: OptionItem[] = [
  { label: '内置种子', value: 'builtin-seed', tone: 'secondary' },
  { label: '后台维护', value: 'manual', tone: 'outline' },
]

/** 全局音色启停（tts_voices.enabled 以字符串值映射） */
export const VOICE_ENABLED_OPTIONS: OptionItem[] = [
  { label: '已启用', value: '1', tone: 'success' },
  { label: '已停用', value: '0', tone: 'secondary' },
]

/** 全局音色语言（tts_voices.locale 自由填写，常见值映射，未知回退原值） */
export const VOICE_LOCALE_OPTIONS: OptionItem[] = [
  { label: '简体中文（中国大陆）', value: 'zh_CN' },
  { label: '繁体中文（台湾）', value: 'zh_TW' },
  { label: '繁体中文（香港）', value: 'zh_HK' },
  { label: '英语（美国）', value: 'en_US' },
  { label: '英语（英国）', value: 'en_GB' },
  { label: '日语', value: 'ja_JP' },
  { label: '韩语', value: 'ko_KR' },
]

/** 全局音色引擎（tts_voices.engine；当前只有 macOS say，未知回退原值） */
export const VOICE_ENGINE_OPTIONS: OptionItem[] = [
  { label: 'macOS say', value: 'say' },
]

/** 技能来源（后端 SkillSource：builtin / github / local） */
export const SKILL_SOURCE_OPTIONS: OptionItem[] = [
  { label: '平台内置', value: 'builtin', tone: 'secondary' },
  { label: 'GitHub 安装', value: 'github', tone: 'outline' },
  { label: '本地导入', value: 'local', tone: 'default' },
]

/** 技能挂载环节（后端 SKILL_SURFACES 全 9 环节；列表切换/注入预览/详情徽章共用） */
export const SKILL_SURFACE_OPTIONS: OptionItem[] = [
  { label: '选题', value: 'sources' },
  { label: '成稿', value: 'writing' },
  { label: '成片', value: 'production' },
  { label: '封面', value: 'cover' },
  { label: '一稿多吃', value: 'repurpose' },
  { label: '发布复盘', value: 'publish' },
  { label: '副驾', value: 'copilot' },
  { label: '智能体规划', value: 'agentic' },
  { label: '全局', value: 'global' },
]

/** 技能启停（enabled 以字符串值映射；详情状态展示用） */
export const SKILL_ENABLED_OPTIONS: OptionItem[] = [
  { label: '已启用', value: '1', tone: 'success' },
  { label: '未启用', value: '0', tone: 'secondary' },
]

/** 技能导入预览候选状态（后端 ImportCandidate.status） */
export const SKILL_IMPORT_STATUS_OPTIONS: OptionItem[] = [
  { label: '可导入', value: 'ok', tone: 'success' },
  { label: '冲突 · 将存副本', value: 'conflict', tone: 'warning' },
  { label: '无效', value: 'invalid', tone: 'destructive' },
]

/** 技能导入提交结果（后端 import commit status） */
export const SKILL_IMPORT_RESULT_OPTIONS: OptionItem[] = [
  { label: '全部成功', value: 'ok', tone: 'success' },
  { label: '部分成功', value: 'partial', tone: 'warning' },
  { label: '失败', value: 'failed', tone: 'destructive' },
]

/** 数字人库别（gateway_assets.basic 派生：basic=基础库 / member=会员全库） */
export const DIGITAL_HUMAN_TIER_OPTIONS: OptionItem[] = [
  { label: '基础库', value: 'basic', tone: 'secondary' },
  { label: '会员全库', value: 'member', tone: 'outline' },
]

/** 数字人驱动方式（capabilities/meta.drive_mode，未知回退原值） */
export const DIGITAL_HUMAN_DRIVE_MODE_OPTIONS: OptionItem[] = [
  { label: '形象合成 · 非真口型', value: 'local_composite' },
  { label: '真口型驱动', value: 'lip_sync' },
  { label: '真口型驱动', value: 'realtime' },
  { label: '真口型驱动（MuseTalk）', value: 'musetalk_mlx' },
]

/** 数字人来源（gateway_assets.provider/source；自有网关说人话，第三方名回退原值） */
export const DIGITAL_HUMAN_SOURCE_OPTIONS: OptionItem[] = [
  { label: '元弈网关供给', value: 'meta-tactics-gateway' },
  { label: '元弈网关供给', value: 'gateway' },
  { label: '平台内置', value: 'builtin' },
  { label: '平台内置数字人', value: 'builtin-digital-human' },
]

/**
 * 订单状态：后端 OrderStatus 状态机
 * pending -> paid -> refunding -> refunded/partial_refunded；pending -> closed/failed。
 */
export const ORDER_STATUS_OPTIONS: OptionItem[] = [
  { label: '待支付', value: 'pending', tone: 'warning' },
  { label: '已支付', value: 'paid', tone: 'success' },
  { label: '退款中', value: 'refunding', tone: 'warning' },
  { label: '部分退款', value: 'partial_refunded', tone: 'secondary' },
  { label: '已退款', value: 'refunded', tone: 'secondary' },
  { label: '已关闭', value: 'closed', tone: 'secondary' },
  { label: '支付失败', value: 'failed', tone: 'destructive' },
]

/**
 * 订单来源（orders.source）：后端建单实际写 membership / credits_topup；
 * redeem / admin_grant / activity 为表注释预留的兑换/后台赠送/活动来源。
 */
export const ORDER_SOURCE_OPTIONS: OptionItem[] = [
  { label: '会员购买', value: 'membership', tone: 'default' },
  { label: '积分充值', value: 'credits_topup', tone: 'success' },
  { label: '兑换码', value: 'redeem', tone: 'secondary' },
  { label: '后台赠送', value: 'admin_grant', tone: 'warning' },
  { label: '活动赠送', value: 'activity', tone: 'maintenance' },
]

/** 订单类型（orders.type）：后端实际写 normal；manual/gift 为表注释预留的补录单/赠送单 */
export const ORDER_TYPE_OPTIONS: OptionItem[] = [
  { label: '正常订单', value: 'normal', tone: 'outline' },
  { label: '补录订单', value: 'manual', tone: 'warning' },
  { label: '赠送订单', value: 'gift', tone: 'secondary' },
]

/**
 * 支付渠道（orders.channel）：后端适配器实际写 wechat / alipay / mock；
 * balance / redeem 为历史兼容展示值。
 */
export const ORDER_CHANNEL_OPTIONS: OptionItem[] = [
  { label: '微信支付', value: 'wechat', tone: 'success' },
  { label: '支付宝', value: 'alipay', tone: 'maintenance' },
  { label: '模拟支付', value: 'mock', tone: 'warning' },
  { label: '余额', value: 'balance', tone: 'secondary' },
  { label: '兑换码', value: 'redeem', tone: 'secondary' },
]

/** 履约状态：后端 presentOrder 按 fulfilled_at + 订单状态派生 fulfillment_status */
export const ORDER_FULFILLMENT_OPTIONS: OptionItem[] = [
  { label: '已履约', value: 'fulfilled', tone: 'success' },
  { label: '待履约', value: 'pending_fulfillment', tone: 'warning' },
  { label: '未履约', value: 'unfulfilled', tone: 'secondary' },
]

/**
 * 积分账本类型（ledger.kind）：后端实际写入值全枚举——
 * 入账：topup（积分包到账）/ membership（会员套餐到账）/ coupon_redeem（兑换码）/
 * invite_bonus（邀请奖励，含种子学员福利）/ admin_adjust（后台调账，可正可负）；
 * 消费：writing / writing_variants / rewrite_variants / video_cover / digital_human /
 * collection / transcription / ai_review / analysis / knowledge_analysis /
 * topic_daily / image（charge 的 kind，与 feature_prices feature_key 对齐）；
 * 退回：refund（任务失败退分 + 订单退款回收积分，共用同一 kind，靠 delta 正负区分）。
 * purchase/grant/consume/adjust/redeem/expire/bonus 为历史兼容值，仅展示映射。
 */
export const LEDGER_KIND_OPTIONS: OptionItem[] = [
  { label: '积分充值到账', value: 'topup', tone: 'success' },
  { label: '会员购买到账', value: 'membership', tone: 'default' },
  { label: '兑换码到账', value: 'coupon_redeem', tone: 'success' },
  { label: '邀请奖励', value: 'invite_bonus', tone: 'success' },
  { label: '后台调整', value: 'admin_adjust', tone: 'warning' },
  { label: '退分/退款回收', value: 'refund', tone: 'secondary' },
  { label: '写稿消费', value: 'writing', tone: 'outline' },
  { label: '三版口播消费', value: 'writing_variants', tone: 'outline' },
  { label: '封面生图消费', value: 'video_cover', tone: 'outline' },
  { label: '数字人成片消费', value: 'digital_human', tone: 'outline' },
  { label: '采集（历史消费，现免费）', value: 'collection', tone: 'outline' },
  { label: '转写消费', value: 'transcription', tone: 'outline' },
  { label: 'AI 复盘消费', value: 'ai_review', tone: 'outline' },
  { label: '爆款拆解消费', value: 'analysis', tone: 'outline' },
  { label: '知识库分析消费', value: 'knowledge_analysis', tone: 'outline' },
  { label: '今日选题消费', value: 'topic_daily', tone: 'outline' },
  { label: '长文配图消费', value: 'image', tone: 'outline' },
  { label: '三版口播消费', value: 'rewrite_variants', tone: 'outline' },
  { label: '购买到账', value: 'purchase', tone: 'success' },
  { label: '系统发放', value: 'grant', tone: 'success' },
  { label: '功能消费', value: 'consume', tone: 'outline' },
  { label: '管理员调账', value: 'adjust', tone: 'warning' },
  { label: '兑换码', value: 'redeem', tone: 'success' },
  { label: '到期清零', value: 'expire', tone: 'destructive' },
  { label: '活动奖励', value: 'bonus', tone: 'success' },
]

/** 风控告警等级（risk_alerts.level）：throttle 自动限流，ban_suggest 只告警待确认 */
export const RISK_LEVEL_OPTIONS: OptionItem[] = [
  { label: '提醒', value: 'warn', tone: 'warning' },
  { label: '建议限流（已自动限流）', value: 'throttle', tone: 'maintenance' },
  { label: '建议封禁（待确认）', value: 'ban_suggest', tone: 'destructive' },
]

/** 风控告警状态（risk_alerts.status） */
export const RISK_ALERT_STATUS_OPTIONS: OptionItem[] = [
  { label: '待处理', value: 'pending', tone: 'warning' },
  { label: '已处理', value: 'handled', tone: 'success' },
  { label: '已忽略', value: 'ignored', tone: 'secondary' },
]

/** 风控处罚类型（risk_punishments.type） */
export const RISK_PUNISHMENT_TYPE_OPTIONS: OptionItem[] = [
  { label: '封禁账号', value: 'ban_account', tone: 'destructive' },
  { label: 'IP 禁止采集', value: 'ip_blacklist', tone: 'destructive' },
  { label: '账号限流', value: 'throttle_account', tone: 'warning' },
  { label: 'IP 限流', value: 'throttle_ip', tone: 'warning' },
]

/** 风控处罚状态（risk_punishments.status） */
export const RISK_PUNISHMENT_STATUS_OPTIONS: OptionItem[] = [
  { label: '生效中', value: 'active', tone: 'destructive' },
  { label: '已解除', value: 'lifted', tone: 'secondary' },
]

/** 风控信号来源（risk_alerts.source） */
export const RISK_SOURCE_OPTIONS: OptionItem[] = [
  { label: '网关拉取', value: 'pull', tone: 'outline' },
  { label: 'Webhook 推送', value: 'webhook', tone: 'outline' },
]

/* ---- 供应商注册表四轴（与 contracts/provider.ts 同值，三端共用，勿改值只改 label） ---- */
export const PROVIDER_ORIGIN_OPTIONS: OptionItem[] = [
  { label: '平台供给', value: 'platform' },
  { label: '内置供应商', value: 'template' },
  { label: '自定义供应商', value: 'custom' },
  { label: '自带 Key', value: 'byok' },
  { label: '本地引擎', value: 'local_engine' },
  { label: '插件提供', value: 'plugin' },
]
export const PROVIDER_AUTH_KIND_OPTIONS: OptionItem[] = [
  { label: 'API Key', value: 'api_key' },
  { label: '订阅登录', value: 'subscription' },
  { label: '授权登录', value: 'oauth' },
  { label: '无需凭证', value: 'none' },
]
export const PROVIDER_PROTOCOL_OPTIONS: OptionItem[] = [
  { label: 'OpenAI 兼容（Chat）', value: 'openai_chat' },
  { label: 'OpenAI Responses', value: 'openai_responses' },
  { label: 'Anthropic 兼容', value: 'anthropic' },
  { label: 'Gemini 兼容', value: 'gemini' },
  { label: '火山方舟', value: 'volcengine' },
  { label: '媒体 HTTP', value: 'media_http' },
  { label: '本地引擎进程', value: 'local_cli' },
]
export const MODEL_CAPABILITY_OPTIONS: OptionItem[] = [
  { label: '对话', value: 'chat' },
  { label: '图像', value: 'image' },
  { label: '视频', value: 'video' },
  { label: '语音合成', value: 'tts' },
  { label: '语音识别', value: 'stt' },
  { label: '向量嵌入', value: 'embedding' },
  { label: '重排序', value: 'rerank' },
  { label: '决策', value: 'decision' },
  { label: '数字人', value: 'digital_human' },
  { label: '音色', value: 'voice' },
]
export const PROVIDER_TEMPLATE_CATEGORY_OPTIONS: OptionItem[] = [
  { label: '模型厂商 API', value: 'vendor_api' },
  { label: '中转聚合', value: 'relay' },
  { label: '订阅登录', value: 'subscription' },
  { label: '本地引擎', value: 'local' },
  { label: '媒体专项', value: 'media' },
]
export const PROVIDER_INSTANCE_STATUS_OPTIONS: OptionItem[] = [
  { label: '已启用', value: 'enabled', tone: 'success' },
  { label: '已停用', value: 'disabled', tone: 'secondary' },
]
