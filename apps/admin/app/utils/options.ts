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
