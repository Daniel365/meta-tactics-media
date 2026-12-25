/** 风控信号人话映射：网关 rule/metrics 代码不直接露给管理员，原始主体 ID 不进通知。 */
const METRIC_LABELS: Record<string, string> = {
  real_fetches: '真实采集次数异常偏高',
  cache_miss_rate: '缓存未命中率异常偏高',
  cache_hit_rate: '缓存命中率异常偏低',
  calls: '调用次数异常偏高',
  cached_calls: '缓存调用次数异常偏高',
  calls_per_min: '每分钟调用次数异常偏高',
  cost_fen: '采集成本异常偏高',
  keywords: '关键词数量异常偏高',
  hit_value: '命中值',
  hit_limit: '命中上限',
  window_minutes: '统计窗口（分钟）',
}
const ACTION_LABELS: Record<string, string> = {
  observe: '建议观察',
  throttle_collect: '建议限流采集',
  throttle: '建议限流',
  ban_user: '建议封禁账号',
  ban_account: '建议封禁账号',
  ban_ip: '建议禁止该 IP 采集',
  warn: '提醒',
  ban_suggest: '建议封禁（待确认）',
}
function windowLabel(w: string): string {
  const m = /^(\d+)(m|h|d)$/.exec(w)
  if (!m) return ''
  return `近 ${m[1]} ${m[2] === 'm' ? '分钟' : m[2] === 'h' ? '小时' : '天'}`
}
export function riskRuleLabel(code: unknown): string {
  const raw = String(code ?? '').trim()
  if (!raw) return '异常消耗'
  if (ACTION_LABELS[raw]) return ACTION_LABELS[raw]
  const m = /^(\d+[mhd])\.([a-z0-9_]+)$/i.exec(raw)
  if (m) return `${windowLabel(m[1])}${METRIC_LABELS[m[2]] ?? '采集消耗异常偏高'}`
  if (METRIC_LABELS[raw]) return METRIC_LABELS[raw]
  return /^[a-z0-9_.:-]+$/i.test(raw) ? '异常消耗' : raw
}
export function riskActionLabel(code: unknown): string {
  const raw = String(code ?? '').trim()
  return ACTION_LABELS[raw] ?? (raw ? riskRuleLabel(raw) : '—')
}
export function riskMetricLabel(key: string): string {
  return (METRIC_LABELS[key] ?? key).replace(/异常偏高|异常偏低$/, '')
}
export function riskMetricValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  if (key.endsWith('_rate') && Number.isFinite(n)) return `${(n <= 1 ? n * 100 : n).toFixed(1)}%`
  if (key === 'cost_fen' && Number.isFinite(n)) return `¥${(n / 100).toFixed(2)}`
  return typeof v === 'object' ? '—' : String(v)
}
/** 存量通知标题/正文展示时人话化，并去掉原始主体 ID。 */
export function humanizeRiskText(text: unknown): string {
  let s = String(text ?? '')
  s = s.replace(/\b(\d+[mhd]\.[a-z0-9_]+)\b/gi, (m) => riskRuleLabel(m))
  s = s.replace(/\b(throttle_collect|ban_user|ban_account|ban_ip|ban_suggest|observe)\b/g, (m) => riskActionLabel(m))
  s = s.replace(/(?:subject(?:_id|_type)?|account_id|user_id|workspace_id|key_id|主体(?:ID)?|账号ID|工作台ID)\s*[:：=]\s*\S+/gi, '')
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '')
  return s.replace(/\s{2,}/g, ' ').replace(/\s+([，。；：])/g, '$1').trim()
}
/** 主体展示：只露邮箱/名称这类可读标识，原始 ID 一律不露。 */
export function riskSubjectLabel(...vals: unknown[]): string {
  for (const v of vals) {
    const s = String(v ?? '').trim()
    if (!s) continue
    if (s.includes('@')) return s
    if (/^[0-9a-f-]{16,}$/i.test(s) || /^[a-z0-9_-]{20,}$/i.test(s)) continue
    return s
  }
  return '未解析到平台账号'
}
