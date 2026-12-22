/** 展示格式化工具：金额 *_fen 一律以分存储、显示为元 */

export function fenToYuan(fen: unknown): string {
  const n = Number(fen)
  if (fen === null || fen === undefined || fen === '' || Number.isNaN(n)) return '—'
  return `¥${(n / 100).toFixed(2)}`
}

/** 元（表单输入）→ 分（提交后端 *_fen） */
export function yuanToFen(yuan: unknown): number {
  const n = Number(yuan)
  return Number.isNaN(n) ? 0 : Math.round(n * 100)
}

export function num(v: unknown): string {
  const n = Number(v)
  if (v === null || v === undefined || v === '' || Number.isNaN(n)) return '—'
  return n.toLocaleString('zh-CN')
}

export function fmtDate(v: unknown): string {
  if (!v) return '—'
  const s = String(v)
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return s
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fmtDay(v: unknown): string {
  if (!v) return '—'
  return String(v).slice(0, 10)
}

/** 从行对象里按候选键名取第一个有值字段（契约未细化字段名时防御兼容） */
export function pick<T = any>(row: Record<string, any> | null | undefined, keys: string[], fallback: T | '' = '' as T): T {
  if (!row) return fallback as T
  for (const k of keys) {
    const v = row[k]
    if (v !== undefined && v !== null && v !== '') return v as T
  }
  return fallback as T
}

const STATUS_LABELS: Record<string, string> = {
  active: '正常', inactive: '停用', disabled: '已禁用', banned: '已封禁', frozen: '已冻结',
  pending: '待处理', paid: '已支付', unpaid: '待支付', created: '待支付', closed: '已关闭',
  cancelled: '已取消', canceled: '已取消', refunded: '已退款', refunding: '退款中',
  partial_refunded: '部分退款', completed: '已完成', success: '成功', failed: '失败',
  approved: '已通过', rejected: '已驳回', reviewing: '审核中', published: '已发布',
  draft: '草稿', offline: '已下架', online: '已上架', enabled: '启用', settled: '已结算',
  settling: '结算中', payable: '可结算', paid_out: '已打款', void: '已作废', used: '已使用',
  unused: '未使用', expired: '已过期', synced: '已同步', syncing: '同步中', error: '异常',
  member: '会员', free: '免费', trial: '试用',
  available: '可用', maintenance: '维护中', stale: '已失效', never: '未同步', unconfigured: '未配置',
}

export function statusLabel(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  const s = String(v)
  return STATUS_LABELS[s] ?? s
}

export type BadgeTone = 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' | 'maintenance'

export function statusTone(v: unknown): BadgeTone {
  const s = String(v ?? '')
  if (['active', 'paid', 'completed', 'success', 'approved', 'published', 'online', 'enabled', 'settled', 'paid_out', 'synced', 'member', 'available'].includes(s)) return 'success'
  if (s === 'maintenance') return 'maintenance'
  if (['pending', 'unpaid', 'created', 'reviewing', 'refunding', 'settling', 'syncing', 'draft', 'payable', 'never', 'unconfigured'].includes(s)) return 'warning'
  if (['disabled', 'banned', 'failed', 'rejected', 'error', 'expired', 'void', 'stale'].includes(s)) return 'destructive'
  if (['closed', 'cancelled', 'canceled', 'refunded', 'partial_refunded', 'offline', 'inactive', 'frozen', 'used'].includes(s)) return 'secondary'
  return 'outline'
}

export function boolLabel(v: unknown): string {
  return v === true || v === 1 || v === '1' || v === 'true' ? '是' : '否'
}

export function isTruthy(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true'
}

/** 统一把接口返回收敛为分页结构；非分页（数组 / {items}）也兼容 */
export function toPaged<T = Record<string, any>>(data: any, page = 1, pageSize = 20): { items: T[]; total: number; page: number; page_size: number } {
  if (Array.isArray(data)) return { items: data, total: data.length, page: 1, page_size: data.length || pageSize }
  // templates：GET /admin/benefits 返回 { types, templates, bindings }，无 items 时兜底
  const items: T[] = data?.items ?? data?.list ?? data?.rows ?? data?.templates ?? []
  return {
    items: Array.isArray(items) ? items : [],
    total: Number(data?.total ?? items.length ?? 0),
    page: Number(data?.page ?? page),
    page_size: Number(data?.page_size ?? data?.pageSize ?? pageSize),
  }
}

export function queryString(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export function shortId(v: unknown, len = 12): string {
  const s = String(v ?? '')
  if (!s) return '—'
  return s.length > len ? `${s.slice(0, len)}…` : s
}
