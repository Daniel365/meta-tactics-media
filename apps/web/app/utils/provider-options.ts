/** 供应商四轴枚举（用户端）：与网关 contracts/provider.ts、两后台 options.ts 同值共用。 */
export interface ProviderOptionItem { label: string; value: string; tone?: string }
type OptionItem = ProviderOptionItem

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
export function providerOptionLabel(options: readonly ProviderOptionItem[], value: unknown, fallback = '—'): string { if (value === null || value === undefined || value === '') return fallback; return options.find((o) => o.value === String(value))?.label ?? String(value) }
