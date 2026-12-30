/**
 * 插件市场运营宿主层（管理端 3102，规范 §11.4/§12.2/§12.3/§13.4）。
 * 边界：市场审核是上架审核，不是运行管控；管理端不管用户自用插件，
 * 不看用户配置与内容（owner 隔离不变）。管理员自己的插件在 /plugin-center。
 *
 * P2 API 对接点（全下划线，后端并行实现；404 时明示未就绪、绝不假成功。
 * useAdminApi 自动拼 /admin 前缀）：
 *   GET  /plugin-market/reviews?status=pending|approved|rejected|all
 *        -> { items: MarketReviewItem[] }（含付费专项标记 paid_review）
 *   POST /plugin-market/reviews/:id/approve { note? }
 *   POST /plugin-market/reviews/:id/reject  { reason }
 *   GET  /plugin-market/reports?status=open|resolved|all -> { items: MarketReportItem[] }
 *   POST /plugin-market/reports/:id/resolve { action: dismiss|takedown|restore|freeze_earnings, note }
 *   GET  /plugin-market/products -> { items: MarketProductAdmin[] }
 *   POST /plugin-market/products/:id/takedown { reason, emergency }
 *   POST /plugin-market/products/:id/restore  { note? }
 *   POST /plugin-market/products/:id/versions/:version/revoke { reason }
 *   GET  /plugin-market/settlements -> { summary, member_pool, items }
 *   配置复用配置中心：GET /configs（plugin_ 下划线键）+ PUT /configs/:key { value, reason }
 *        后端键：plugin_market_paid_enabled、plugin_market_commission_rate_percent、
 *        plugin_market_settlement_threshold_points、plugin_member_pool_points_monthly 等
 */

export interface MarketReviewItem {
  id: string
  plugin_id: string
  plugin_name: string
  version?: string
  author_label?: string
  runtime_kind?: string
  category?: string
  summary?: string
  pricing?: Record<string, any>
  price_types?: string[]
  permissions?: Array<{ key: string; label?: string; reason?: string }>
  /** 付费专项审核（§11.4）：定价模式/试用/更新收费声明完整性 */
  paid_review?: boolean
  status: string
  submitted_at?: string
  review_note?: string
}

export interface MarketReportItem {
  id: string
  plugin_id: string
  plugin_name?: string
  author_label?: string
  reason_type: 'report' | 'copyright' | string
  detail?: string
  proof_ref?: string
  status: string
  status_label?: string
  resolution?: string
  created_at: string
}

export interface MarketProductAdmin {
  plugin_id: string
  name: string
  author_label?: string
  version?: string
  review_status?: string
  listed?: boolean
  install_count?: number | null
  rating_avg?: number | null
  price_types?: string[]
  versions?: Array<{ version: string; revoked?: boolean; released_at?: string | null }>
}

export interface MarketSettlement {
  summary?: {
    paid_enabled?: boolean
    orders_count?: number
    points_volume?: number
    commission_points?: number
    pending_settlement_points?: number
  }
  member_pool?: {
    period?: string
    pool_points_total?: number
    distributed_points?: number
    author_count?: number
  } | null
  items?: Array<{
    id: string
    author_label?: string
    plugin_name?: string
    kind_label?: string
    points: number
    status?: string
    created_at: string
  }>
  message?: string
}

const encodeId = (id: string) => encodeURIComponent(id)
const isNotReady = (e: any) => [404, 410, 501].includes(e?.status)
const errText = (e: any, fallback: string) =>
  isNotReady(e) ? `${fallback}：市场运营接口尚未就绪（联调点），没有假装成功。` : (e?.message ?? fallback)

export function usePluginMarketAdmin() {
  const api = useAdminApi()
  const toast = useToast()

  const list = async <T>(label: string, path: string): Promise<{ items: T[]; message: string }> => {
    try {
      const data = await api.get<{ items: T[] }>(path, { silent: true })
      return { items: data?.items ?? [], message: '' }
    } catch (e: any) {
      return { items: [], message: errText(e, label) }
    }
  }

  const act = async (label: string, okText: string, fn: () => Promise<any>) => {
    try {
      const data = await fn()
      toast.success(okText)
      return { ok: true as const, data, message: '' }
    } catch (e: any) {
      const message = errText(e, label)
      toast.error(label, message)
      return { ok: false as const, data: null, message }
    }
  }

  const loadReviews = (status = 'pending') =>
    list<MarketReviewItem>('审核队列读取失败', `/plugin-market/reviews?status=${encodeURIComponent(status)}`)
  const approveReview = (id: string, note = '') =>
    act('审核通过失败', '已通过审核并上架', () =>
      api.post(`/plugin-market/reviews/${encodeId(id)}/approve`, { note }, { silent: true }))
  const rejectReview = (id: string, reason: string) =>
    act('审核驳回失败', '已驳回，意见已同步作者', () =>
      api.post(`/plugin-market/reviews/${encodeId(id)}/reject`, { reason }, { silent: true }))

  const loadReports = (status = 'open') =>
    list<MarketReportItem>('举报队列读取失败', `/plugin-market/reports?status=${encodeURIComponent(status)}`)
  const resolveReport = (id: string, action: string, note: string) =>
    act('举报处理失败', '举报已处理，结论对双方明示', () =>
      api.post(`/plugin-market/reports/${encodeId(id)}/resolve`, { action, note }, { silent: true }))

  const loadProducts = () => list<MarketProductAdmin>('市场上架列表读取失败', '/plugin-market/products')
  const takedown = (pluginId: string, reason: string, emergency: boolean) =>
    act('下架失败', emergency ? '已紧急下架熔断，停止新装新购' : '已下架，停止新装新购', () =>
      api.post(`/plugin-market/products/${encodeId(pluginId)}/takedown`, { reason, emergency }, { silent: true }))
  const restore = (pluginId: string, note = '') =>
    act('恢复上架失败', '已恢复上架', () =>
      api.post(`/plugin-market/products/${encodeId(pluginId)}/restore`, { note }, { silent: true }))
  const revokeVersion = (pluginId: string, version: string, reason: string) =>
    act('版本吊销失败', '该版本已吊销，已装用户将停用并收到说明', () =>
      api.post(
        `/plugin-market/products/${encodeId(pluginId)}/versions/${encodeId(version)}/revoke`,
        { reason },
        { silent: true },
      ))

  const loadSettlements = async (): Promise<MarketSettlement> => {
    try {
      return await api.get<MarketSettlement>('/plugin-market/settlements', { silent: true })
    } catch (e: any) {
      return { items: [], member_pool: null, message: errText(e, '会员池与结算读取失败') }
    }
  }

  /** 市场配置：复用配置中心动态配置（plugin_ 下划线键），改完即时生效、必填原因记审计 */
  const loadMarketConfigs = async () => {
    try {
      const data = await api.get<{ groups: Array<{ component: string; label: string; items: any[] }> }>(
        '/configs',
        { silent: true },
      )
      const items = (data?.groups ?? [])
        .flatMap((g) => g.items ?? [])
        .filter((i: any) => String(i.key).startsWith('plugin'))
      return { items, message: '' }
    } catch (e: any) {
      return { items: [] as any[], message: errText(e, '市场配置读取失败（需要 config:read）') }
    }
  }
  const saveMarketConfig = (key: string, value: any, reason: string) =>
    act('配置保存失败', '市场配置已保存，即时生效', () =>
      api.put(`/configs/${encodeURIComponent(key)}`, { value, reason }, { silent: true }))

  return {
    loadReviews,
    approveReview,
    rejectReview,
    loadReports,
    resolveReport,
    loadProducts,
    takedown,
    restore,
    revokeVersion,
    loadSettlements,
    loadMarketConfigs,
    saveMarketConfig,
  }
}
