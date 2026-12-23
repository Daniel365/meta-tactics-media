<script setup lang="ts">
import { ArrowRight, Check, RefreshCw, TriangleAlert } from 'lucide-vue-next'
import { fenToYuan, fmtDate, num, statusLabel } from '~/utils/format'
import { chartAxes, chartColors, chartLegend, chartTooltip, tokenColor } from '~/utils/chart-theme'

/**
 * 概览看板：先答「现在要处理什么」，再给本期经营数字与证据。
 * 数据：GET /dashboard?range=today|7d|30d（待办/指标环比/按日趋势/
 * 订单状态分布/佣金三态/最近订单与审计），成本复用
 * GET /cost-comparison?from&to（与 period 同周期，收入口径一致对账）。
 * 金额整数分；图表 @visactor/vchart（VChart 封装组件）。每个数字都可下钻到对应页。
 */

type Range = 'today' | '7d' | '30d'
interface Metric { value: number; prev: number; delta: number; delta_ratio: number | null }
interface Todo {
  key: string; label: string; count: number; amount_fen: number | null
  severity: 'action' | 'warn' | 'ok'; href: string; detail: string
}
interface TrendDay {
  date: string; revenue_fen: number; gross_fen: number; refund_fen: number
  paid_orders: number; created_orders: number; new_users: number
  credits_issued: number; credits_consumed: number; commission_fen: number
}
interface Dashboard {
  period: { range: Range; days: number; from: string; to: string; prev_from: string; prev_to: string; generated_at: string }
  metrics: Record<string, Metric>
  trend: TrendDay[]
  order_status: Array<{ status: string; count: number; amount_fen: number; ratio: number }>
  order_status_total: number
  commission_states: Array<{ status: string; fen: number; count: number; ratio: number }>
  todos: Todo[]
  recent_orders: Array<Record<string, any>>
  recent_audit: Array<Record<string, any>>
  members: { active: number; expiring_7d: number }
  total: { users: number; revenue_fen: number; orders: number }
}
interface CostDay {
  date: string; revenue_fen: number; orders: number
  cost_fen: number | null; calls: number | null
  gross_profit_fen: number | null; cost_ratio: number | null
}
interface CostComparison {
  status: string; message: string; from: string; to: string
  days: CostDay[]
  totals: { revenue_fen: number; orders: number; cost_fen: number | null; calls: number | null; gross_profit_fen: number | null; cost_ratio: number | null }
  by_asset_kind?: Array<{ asset_kind: string; calls: number; cost_fen: number }>
}

const api = useAdminApi()
const RANGES: Array<{ key: Range; label: string }> = [
  { key: 'today', label: '今日' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
]
const range = ref<Range>('7d')
const loading = ref(true)
const error = ref('')
const data = ref<Dashboard | null>(null)
const cost = ref<CostComparison | null>(null)
const costLoading = ref(false)
const costError = ref('')
let seq = 0

async function loadCost(from: string, to: string, ticket: number) {
  costLoading.value = true
  costError.value = ''
  try {
    const res = await api.get<CostComparison>(`/cost-comparison?from=${from}&to=${to}`, { silent: true })
    if (ticket === seq) cost.value = res
  } catch (e: any) {
    if (ticket === seq) {
      cost.value = null
      costError.value = e?.status === 403 ? '无权限查看成本对照' : (e?.message ?? '成本对照加载失败')
    }
  } finally {
    if (ticket === seq) costLoading.value = false
  }
}

async function load() {
  const ticket = ++seq
  loading.value = true
  error.value = ''
  try {
    const res = await api.get<Dashboard>(`/dashboard?range=${range.value}`, { silent: true })
    if (ticket !== seq) return
    data.value = res
    void loadCost(res.period.from, res.period.to, ticket)
  } catch (e: any) {
    if (ticket !== seq) return
    error.value = e?.status === 403 ? '无权限查看概览看板' : (e?.message ?? '加载失败')
  } finally {
    if (ticket === seq) loading.value = false
  }
}
function setRange(next: Range) {
  if (next === range.value && data.value) return
  range.value = next
  void load()
}
function onRangeChange(v: unknown) {
  if (v === 'today' || v === '7d' || v === '30d') setRange(v)
}
onMounted(load)

/* ------------------------------ 格式化 ------------------------------ */

const periodText = computed(() => {
  const p = data.value?.period
  if (!p) return ''
  return p.from === p.to
    ? `${p.from} · 对比昨日 ${p.prev_from}（UTC）`
    : `${p.from} 至 ${p.to} · 对比上一周期 ${p.prev_from} 至 ${p.prev_to}（UTC）`
})
const pendingTodoCount = computed(() =>
  (data.value?.todos ?? []).filter((t) => t.severity !== 'ok').length,
)
const pendingTodos = computed(() => (data.value?.todos ?? []).filter((t) => t.severity !== 'ok'))
const okTodoCount = computed(() => (data.value?.todos ?? []).filter((t) => t.severity === 'ok').length)
function todoUnit(key: string) {
  return key === 'payment_unconfigured' ? '个渠道' : key === 'expiring_members' ? '人' : '项'
}

/** 环比文案：上期为 0 不报百分比；invert 用于退款这类「涨是坏事」的指标 */
function deltaText(m: Metric | undefined, formatPrev: (v: number) => string): string {
  if (!m) return '—'
  if (m.delta_ratio === null) return m.value === 0 ? '与上期持平（均为 0）' : '上期为 0，本期新增'
  const pct = `${m.delta > 0 ? '+' : ''}${(m.delta_ratio * 100).toFixed(1)}%`
  return `较上期 ${pct}（上期 ${formatPrev(m.prev)}）`
}
function deltaTone(m: Metric | undefined, invert = false): 'up' | 'down' | 'flat' {
  if (!m || m.delta === 0) return 'flat'
  const good = invert ? m.delta < 0 : m.delta > 0
  return good ? 'up' : 'down'
}

interface MetricRow {
  key: string; label: string; value: string; unit: string
  delta: string; tone: 'up' | 'down' | 'flat'; hint: string; href: string
}
const metricRows = computed<MetricRow[]>(() => {
  const d = data.value
  if (!d) return []
  const m = d.metrics
  const yuan = (v: number) => fenToYuan(v)
  const plain = (v: number) => num(v)
  return [
    {
      key: 'revenue', label: '净收入', value: yuan(m.revenue.value), unit: '',
      delta: deltaText(m.revenue, yuan), tone: deltaTone(m.revenue),
      hint: `实付 ${yuan(m.gross_revenue.value)} · 退款 ${yuan(m.refund.value)}`, href: '/orders?status=paid',
    },
    {
      key: 'paid_orders', label: '支付订单', value: plain(m.paid_orders.value), unit: '单',
      delta: deltaText(m.paid_orders, plain), tone: deltaTone(m.paid_orders),
      hint: `本期创建 ${plain(m.created_orders.value)} 单`, href: '/orders',
    },
    {
      key: 'new_users', label: '新增用户', value: plain(m.new_users.value), unit: '人',
      delta: deltaText(m.new_users, plain), tone: deltaTone(m.new_users),
      hint: `累计用户 ${plain(d.total.users)} 人`, href: '/users',
    },
    {
      key: 'member_starts', label: '会员开通 / 续费', value: plain(m.member_starts.value), unit: '人次',
      delta: deltaText(m.member_starts, plain), tone: deltaTone(m.member_starts),
      hint: `当前有效会员 ${plain(d.members.active)} 人`, href: '/users',
    },
    {
      key: 'credits', label: '积分发放 / 消耗',
      value: `${plain(m.credits_issued.value)} / ${plain(m.credits_consumed.value)}`, unit: '积分',
      delta: `发放${deltaText(m.credits_issued, plain).replace('较上期', '')} · 消耗${deltaText(m.credits_consumed, plain).replace('较上期', '')}`,
      tone: 'flat', hint: '发放含购买、赠送与邀请奖励', href: '/ledger',
    },
    {
      key: 'commission', label: '新增佣金', value: yuan(m.commission.value), unit: '',
      delta: deltaText(m.commission, yuan), tone: 'flat',
      hint: '本期新产生，下方三态为存量', href: '/referral',
    },
  ]
})

const coreMetrics = computed(() => metricRows.value.slice(0, 4))
const secondaryMetrics = computed(() => metricRows.value.slice(4))

/* ------------------------------ VChart 图表 ------------------------------ */

const trend = computed(() => data.value?.trend ?? [])
const trendEmpty = computed(() =>
  trend.value.length > 0 && trend.value.every((t) => t.revenue_fen === 0 && t.paid_orders === 0),
)
const trendSum = computed(() => ({
  revenue_fen: trend.value.reduce((s, t) => s + t.revenue_fen, 0),
  paid_orders: trend.value.reduce((s, t) => s + t.paid_orders, 0),
}))
const trendReconciled = computed(() => {
  const m = data.value?.metrics
  return !!m && trendSum.value.revenue_fen === m.revenue.value
    && trendSum.value.paid_orders === m.paid_orders.value
})
const yuanAxis = (v: number) => `¥${Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`
/** 收入趋势：柱=日净收入（元，最高日品牌赭、其余中性），线=日支付订单（右轴独立缩放） */
const trendSpec = computed<Record<string, any> | null>(() => {
  const rows = trend.value
  if (!rows.length || trendEmpty.value) return null
  const maxRev = Math.max(...rows.map((t) => t.revenue_fen))
  return {
    type: 'common',
    data: [
      { id: 'rev', values: rows.map((t) => ({ date: t.date.slice(5), type: '日净收入', value: t.revenue_fen / 100, isMax: t.revenue_fen > 0 && t.revenue_fen === maxRev })) },
      { id: 'orders', values: rows.map((t) => ({ date: t.date.slice(5), type: '日支付订单', value: t.paid_orders })) },
    ],
    series: [
      {
        type: 'bar', id: 'rev', dataIndex: 0, seriesField: 'type',
        xField: 'date', yField: 'value', barMaxWidth: 44,
        style: { fill: (d: any) => (d.isMax ? chartColors.brand() : chartColors.neutralBar()), cornerRadius: [2, 2, 0, 0] },
      },
      {
        type: 'line', id: 'orders', dataIndex: 1, seriesField: 'type',
        xField: 'date', yField: 'value', stack: false,
        style: { stroke: chartColors.warn(), lineWidth: 2 },
        point: { visible: true, style: { fill: chartColors.surface(), stroke: chartColors.warn(), lineWidth: 1.5, size: 5 } },
      },
    ],
    axes: chartAxes([{
      orient: 'right', type: 'linear', seriesId: ['orders'], grid: { visible: false },
      label: { style: { fontSize: 12, fill: chartColors.axisText() } },
      domainLine: { visible: false }, tick: { visible: false },
    }]).map((a) => a.orient === 'left'
      ? { ...a, seriesIndex: [0], label: { ...a.label, formatMethod: yuanAxis } }
      : a),
    legends: chartLegend(),
    tooltip: chartTooltip,
    animationAppear: { duration: 400 },
  }
})

const costDays = computed(() => cost.value?.days ?? [])
const costKnown = computed(() => cost.value?.totals.cost_fen !== null && cost.value?.totals.cost_fen !== undefined)
const costReconciled = computed(() =>
  !!cost.value && !!data.value
  && cost.value.totals.revenue_fen === data.value.metrics.revenue.value,
)
/** 成本与毛利：分组柱=收入/成本（元），线=毛利 */
const costSpec = computed<Record<string, any> | null>(() => {
  const rows = costDays.value
  if (!costKnown.value || !rows.length) return null
  const bars = rows.flatMap((r) => [
    { date: r.date.slice(5), type: '收入', value: r.revenue_fen / 100 },
    { date: r.date.slice(5), type: '网关成本', value: (r.cost_fen ?? 0) / 100 },
  ])
  return {
    type: 'common',
    data: [
      { id: 'bars', values: bars },
      { id: 'gross', values: rows.filter((r) => r.gross_profit_fen !== null).map((r) => ({ date: r.date.slice(5), type: '毛利', value: (r.gross_profit_fen ?? 0) / 100 })) },
    ],
    series: [
      {
        type: 'bar', id: 'bars', dataIndex: 0, seriesField: 'type',
        xField: ['date', 'type'], yField: 'value', barMaxWidth: 20,
        style: {
          fill: (d: any) => (d.type === '收入' ? chartColors.brand() : chartColors.neutralBarStrong()),
          cornerRadius: [2, 2, 0, 0],
        },
      },
      {
        type: 'line', id: 'gross', dataIndex: 1, seriesField: 'type',
        xField: 'date', yField: 'value', stack: false,
        style: { stroke: chartColors.success(), lineWidth: 2 },
        point: { visible: true, style: { fill: chartColors.surface(), stroke: chartColors.success(), lineWidth: 1.5, size: 5 } },
      },
    ],
    axes: chartAxes().map((a) => a.orient === 'left'
      ? { ...a, label: { ...a.label, formatMethod: yuanAxis } }
      : a),
    legends: chartLegend(),
    tooltip: chartTooltip,
    animationAppear: { duration: 400 },
  }
})

/* --------------------------- 分布条（语义色） --------------------------- */

const ORDER_TONES: Record<string, [string, number]> = {
  paid: ['--status-success', 1],
  pending: ['--status-warn', 1],
  refunding: ['--status-danger', 1],
  partial_refunded: ['--status-warn', 0.55],
  refunded: ['--status-danger', 0.55],
  closed: ['--text-tertiary', 0.45],
  failed: ['--text-tertiary', 0.7],
}
const orderRows = computed(() =>
  (data.value?.order_status ?? []).map((r) => ({
    ...r,
    label: statusLabel(r.status),
    color: `var(${(ORDER_TONES[r.status] ?? ['--text-tertiary', 1])[0]})`,
    chartColor: tokenColor(...(ORDER_TONES[r.status] ?? ['--text-tertiary', 1] as [string, number])),
    href: `/orders?status=${encodeURIComponent(r.status)}`,
  })),
)
const COMMISSION_LABELS: Record<string, string> = {
  frozen: '冻结中', available: '可结算', settled: '已结算', reversed: '已冲回',
}
const COMMISSION_TONES: Record<string, string> = {
  frozen: '--status-warn',
  available: '--brand',
  settled: '--status-success',
  reversed: '--status-danger',
}
const commissionRows = computed(() =>
  (data.value?.commission_states ?? []).map((r) => ({
    ...r,
    label: COMMISSION_LABELS[r.status] ?? statusLabel(r.status),
    color: `var(${COMMISSION_TONES[r.status] ?? '--text-tertiary'})`,
    chartColor: tokenColor(COMMISSION_TONES[r.status] ?? '--text-tertiary'),
  })),
)
const reversedCommission = computed(() =>
  commissionRows.value.find((r) => r.status === 'reversed'),
)
/** 分布环图：与下方行式列表同源，列表保留下钻链接 */
function donutSpec(rows: Array<{ label: string; value: number; chartColor: string }>) {
  const values = rows.filter((r) => r.value > 0)
  if (!values.length) return null
  return {
    type: 'pie',
    data: [{ id: 'dist', values }],
    categoryField: 'label',
    valueField: 'value',
    outerRadius: 0.86,
    innerRadius: 0.64,
    padAngle: 0.02,
    color: { type: 'ordinal', domain: values.map((r) => r.label), range: values.map((r) => r.chartColor) },
    label: { visible: false },
    legends: chartLegend(),
    tooltip: chartTooltip,
    animationAppear: { duration: 400 },
  }
}
const orderDonutSpec = computed(() =>
  donutSpec(orderRows.value.map((r) => ({ label: r.label, value: r.count, chartColor: r.chartColor }))),
)
const commissionDonutSpec = computed(() =>
  donutSpec(commissionRows.value
    .filter((r) => r.status !== 'reversed')
    .map((r) => ({ label: r.label, value: r.fen, chartColor: r.chartColor }))),
)

const AUDIT_LABELS: Record<string, string> = {
  'orders:refund': '订单退款', 'orders:close': '关闭订单',
  'users:credits_adjust': '积分调账', 'users:membership_grant': '开通会员',
  'users:status': '用户状态变更', 'assets:review': '资产审核',
  'referral:settlement_create': '建结算批次', 'referral:settlement_approve': '审批结算',
  'referral:settlement_payout': '结算打款', 'gateway:sync': '网关目录同步',
  'payment:self_check': '支付自检', 'products:create': '新建商品',
  'products:update': '修改商品', 'benefits:publish': '发布权益',
  'benefits:rollback': '回滚权益', 'coupons:batch_create': '生成兑换码',
}
</script>

<template>
  <div class="dash">
    <PageHeader title="概览看板" :desc="periodText || '待处理事项、本期经营与证据'">
      <template #actions>
        <ToggleGroup
          type="single" :model-value="range" aria-label="时间范围"
          @update:model-value="onRangeChange"
        >
          <ToggleGroupItem v-for="r in RANGES" :key="r.key" :value="r.key">
            {{ r.label }}
          </ToggleGroupItem>
        </ToggleGroup>
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              variant="ghost" size="icon" class="size-8 text-ink-tertiary" :disabled="loading"
              aria-label="刷新看板数据" @click="load"
            >
              <RefreshCw :class="{ 'animate-spin': loading }" class="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>刷新</TooltipContent>
        </Tooltip>
      </template>
    </PageHeader>

    <!-- 管理插件看板卡（dashboard-card slot） -->
    <AdminPluginDashboardCard />

    <!-- 首屏骨架：对齐新布局（待办条/指标带/主图），切换范围保留旧数据 -->
    <div v-if="loading && !data" class="skeleton" aria-busy="true" aria-label="看板加载中">
      <Skeleton class="h-12 rounded-lg" />
      <div class="sk-metrics">
        <Skeleton v-for="i in 4" :key="`m-${i}`" class="h-[104px] rounded-lg" />
      </div>
      <Skeleton class="h-72 rounded-lg" />
    </div>

    <Alert v-else-if="error && !data" variant="destructive">
      <TriangleAlert class="size-4" />
      <AlertTitle>{{ error }}</AlertTitle>
      <AlertDescription>
        <p>看板数据未加载，下方数字不会用旧数据冒充。</p>
        <Button variant="outline" size="sm" class="mt-2" @click="load">重试</Button>
      </AlertDescription>
    </Alert>

    <template v-else-if="data">
      <Alert v-if="error" variant="destructive" class="error-banner">
        <TriangleAlert class="size-4" />
        <AlertDescription>
          刷新失败：{{ error }}（下方仍为上一次成功数据）
          <Button variant="link" size="sm" class="ml-2 h-auto p-0 font-semibold text-inherit" @click="load">重试</Button>
        </AlertDescription>
      </Alert>

      <div class="dash-body" :class="{ refreshing: loading }" :aria-busy="loading">
        <!-- 1. 待办一行式：只展开需处理的，正常项收成一句 -->
        <section class="todo-strip" aria-label="需要处理">
          <template v-if="pendingTodos.length">
            <span class="todo-strip-label">
              <TriangleAlert class="size-4" />需要处理
            </span>
            <Button
              v-for="t in pendingTodos" :key="t.key" variant="outline" size="sm"
              class="todo-pill" :data-severity="t.severity" :title="t.detail"
              @click="navigateTo(t.href)"
            >
              {{ t.label }}
              <strong>{{ num(t.count) }} {{ todoUnit(t.key) }}</strong>
              <span v-if="t.amount_fen !== null && t.count > 0" class="todo-pill-amount">{{ fenToYuan(t.amount_fen) }}</span>
              <ArrowRight class="size-3.5" aria-hidden="true" />
            </Button>
            <span v-if="okTodoCount" class="todo-ok-note">其余 {{ okTodoCount }} 项正常</span>
          </template>
          <p v-else class="todo-clear">
            <Check class="size-4" />当前没有待处理事项<span v-if="okTodoCount">，{{ okTodoCount }} 项检查均正常</span>
          </p>
        </section>

        <!-- 2. 核心指标：4 个大数字 + 次要一行 -->
        <section aria-label="本期经营" class="metric-panel">
          <div class="metric-grid">
            <NuxtLink v-for="m in coreMetrics" :key="m.key" :to="m.href" class="metric">
              <span class="metric-label">{{ m.label }}</span>
              <span class="metric-value">{{ m.value }}<span v-if="m.unit" class="unit"> {{ m.unit }}</span></span>
              <span class="metric-delta" :data-tone="m.tone">{{ m.delta }}</span>
              <span class="metric-hint">{{ m.hint }}</span>
            </NuxtLink>
          </div>
          <p class="secondary-line">
            <NuxtLink v-for="m in secondaryMetrics" :key="m.key" :to="m.href" class="secondary-item">
              <span class="secondary-label">{{ m.label }}</span>
              <strong>{{ m.value }}<span v-if="m.unit" class="unit"> {{ m.unit }}</span></strong>
              <span class="secondary-hint">{{ m.hint }}</span>
            </NuxtLink>
          </p>
        </section>

        <!-- 3. 主图 + 订单结构 -->
        <div class="row-main">
          <section aria-labelledby="dash-trend" class="panel-main">
            <div class="section-head">
              <h2 id="dash-trend">收入趋势</h2>
              <p class="legend">
                <span class="legend-item"><span class="swatch swatch-bar" />日净收入（最高日）</span>
                <span class="legend-item"><span class="swatch swatch-line" />日支付订单</span>
              </p>
            </div>
            <p v-if="trendEmpty" class="empty-note">
              本期暂无支付订单与收入。可切换到近 30 天查看，待办与结构仍按真实状态统计。
            </p>
            <VChart
              v-else :spec="trendSpec" :height="288"
              :aria-label="`收入趋势：本期净收入合计 ${fenToYuan(trendSum.revenue_fen)}，支付订单 ${trendSum.paid_orders} 单`"
            />
            <div class="chart-foot">
              <p class="reconcile" :data-ok="trendReconciled">
                合计 {{ fenToYuan(trendSum.revenue_fen) }} · {{ num(trendSum.paid_orders) }} 单{{ trendReconciled ? '，与上方指标一致' : '，与上方指标不一致，请刷新核对' }}
              </p>
              <details class="day-table">
                <summary>每日数据</summary>
                <div class="day-table-scroll">
                  <Table class="mt-2">
                    <TableHeader>
                      <TableRow>
                        <TableHead>日期</TableHead>
                        <TableHead class="text-right">净收入</TableHead>
                        <TableHead class="text-right">支付订单</TableHead>
                        <TableHead class="text-right">创建订单</TableHead>
                        <TableHead class="text-right">新增用户</TableHead>
                        <TableHead class="text-right">积分发放</TableHead>
                        <TableHead class="text-right">积分消耗</TableHead>
                        <TableHead class="text-right">新增佣金</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow v-for="t in trend" :key="t.date">
                        <TableCell>{{ t.date }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ fenToYuan(t.revenue_fen) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ num(t.paid_orders) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ num(t.created_orders) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ num(t.new_users) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ num(t.credits_issued) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ num(t.credits_consumed) }}</TableCell>
                        <TableCell class="text-right tabular-nums">{{ fenToYuan(t.commission_fen) }}</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
              </details>
            </div>
          </section>

          <section aria-labelledby="dash-order-status" class="panel-side">
            <div class="section-head">
              <h2 id="dash-order-status">订单结构</h2>
              <p class="muted">本期创建 {{ num(data.order_status_total) }} 单</p>
            </div>
            <p v-if="!data.order_status_total" class="empty-note">本期暂无创建订单。</p>
            <template v-else>
              <VChart
                :spec="orderDonutSpec" :height="148"
                :aria-label="orderRows.filter(r => r.count).map(r => `${r.label} ${r.count} 单`).join('，')"
              />
              <ul class="dist-list">
                <li v-for="r in orderRows" :key="r.status">
                  <NuxtLink :to="r.href" class="dist-row">
                    <span class="swatch" :style="{ background: r.color }" />
                    <span class="dist-label">{{ r.label }}</span>
                    <span class="dist-value">{{ num(r.count) }} 单 · {{ (r.ratio * 100).toFixed(1) }}%</span>
                    <span class="dist-amount">{{ fenToYuan(r.amount_fen) }}</span>
                  </NuxtLink>
                </li>
              </ul>
            </template>
          </section>
        </div>

        <!-- 4. 成本毛利 + 佣金存量 -->
        <div class="row-main">
          <section aria-labelledby="dash-cost" class="panel-main">
            <div class="section-head">
              <h2 id="dash-cost">成本与毛利</h2>
              <p class="legend">
                <span class="legend-item"><span class="swatch swatch-bar" />收入</span>
                <span class="legend-item"><span class="swatch swatch-cost" />网关成本</span>
                <span class="legend-item"><span class="swatch swatch-gross" />毛利</span>
              </p>
            </div>
            <Skeleton v-if="costLoading && !cost" class="h-[216px] rounded-lg" aria-busy="true" />
            <div v-else-if="costError" class="empty-note" role="alert">
              {{ costError }}。收入指标不受影响。
              <Button variant="link" size="sm" class="ml-2 h-auto p-0 font-semibold" @click="loadCost(data.period.from, data.period.to, seq)">重试成本对照</Button>
            </div>
            <template v-else-if="cost">
              <p class="cost-line">
                <NuxtLink to="/orders?status=paid" class="cost-item">
                  收入 <strong>{{ fenToYuan(cost.totals.revenue_fen) }}</strong>
                  <span class="cost-note">{{ num(cost.totals.orders) }} 单{{ costReconciled ? '' : ' · 与净收入不一致' }}</span>
                </NuxtLink>
                <NuxtLink to="/gateway-assets" class="cost-item">
                  网关成本 <strong>{{ costKnown ? fenToYuan(cost.totals.cost_fen) : '—' }}</strong>
                  <span class="cost-note">{{ costKnown ? `调用 ${num(cost.totals.calls)} 次` : '未配置，不按 0 计' }}</span>
                </NuxtLink>
                <span class="cost-item">
                  毛利 <strong :data-negative="(cost.totals.gross_profit_fen ?? 0) < 0">{{ cost.totals.gross_profit_fen === null ? '—' : fenToYuan(cost.totals.gross_profit_fen) }}</strong>
                  <span class="cost-note">{{ cost.totals.cost_ratio === null ? '成本占比 —' : `成本占比 ${(cost.totals.cost_ratio * 100).toFixed(1)}%` }}</span>
                </span>
              </p>
              <p v-if="cost.status !== 'ok'" class="empty-note">{{ cost.message }}</p>
              <VChart
                v-if="costKnown && costDays.length" :spec="costSpec" :height="216"
                :aria-label="`成本与毛利：收入 ${fenToYuan(cost.totals.revenue_fen)}，成本 ${fenToYuan(cost.totals.cost_fen)}，毛利 ${fenToYuan(cost.totals.gross_profit_fen)}`"
              />
              <p v-if="cost.by_asset_kind?.length" class="kind-line">
                按资产类型：
                <span v-for="k in cost.by_asset_kind" :key="k.asset_kind">
                  {{ k.asset_kind }} {{ num(k.calls) }} 次 · {{ fenToYuan(k.cost_fen) }}
                </span>
              </p>
            </template>
          </section>

          <section aria-labelledby="dash-commission" class="panel-side">
            <div class="section-head">
              <h2 id="dash-commission">佣金存量</h2>
              <p class="muted">三态 · 非本期流量</p>
            </div>
            <VChart
              :spec="commissionDonutSpec" :height="148"
              :aria-label="commissionRows.filter(r => r.status !== 'reversed').map(r => `${r.label} ${fenToYuan(r.fen)}`).join('，')"
            />
            <ul class="dist-list">
              <li v-for="r in commissionRows.filter(r => r.status !== 'reversed')" :key="r.status">
                <NuxtLink :to="`/referral?status=${r.status}`" class="dist-row">
                  <span class="swatch" :style="{ background: r.color }" />
                  <span class="dist-label">{{ r.label }}</span>
                  <span class="dist-value">{{ num(r.count) }} 笔 · {{ (r.ratio * 100).toFixed(1) }}%</span>
                  <span class="dist-amount">{{ fenToYuan(r.fen) }}</span>
                </NuxtLink>
              </li>
            </ul>
            <p class="kind-line">
              <template v-if="reversedCommission && reversedCommission.count">
                另有已冲回 {{ num(reversedCommission.count) }} 笔 · {{ fenToYuan(reversedCommission.fen) }}，不计入占比。
              </template>
              <template v-else>冻结到期自动转可结算，建批打款后转已结算。</template>
            </p>
          </section>
        </div>

        <!-- 5. 最近动态：限 5 条 -->
        <div class="row-recent">
          <section aria-labelledby="dash-recent-orders">
            <div class="section-head">
              <h2 id="dash-recent-orders">最近订单</h2>
              <NuxtLink to="/orders" class="more-link">全部订单<ArrowRight class="size-3.5" /></NuxtLink>
            </div>
            <p v-if="!data.recent_orders.length" class="empty-note">暂无订单。</p>
            <ul v-else class="recent-list">
              <li v-for="o in data.recent_orders.slice(0, 5)" :key="String(o.id)">
                <NuxtLink :to="`/orders?q=${encodeURIComponent(String(o.order_no ?? o.id))}`" class="recent-row">
                  <span class="recent-main">
                    <span class="recent-title">{{ o.product_label ?? o.sku ?? '订单' }}</span>
                    <span class="recent-sub">{{ o.order_no ?? o.id }} · {{ o.user_email ?? '—' }}</span>
                  </span>
                  <span class="recent-side">
                    <span>{{ fenToYuan(o.paid_fen ?? o.payable_fen ?? o.amount_fen) }}</span>
                    <StatusBadge :value="o.status" />
                  </span>
                  <span class="recent-time">{{ fmtDate(o.created_at) }}</span>
                </NuxtLink>
              </li>
            </ul>
          </section>

          <section aria-labelledby="dash-recent-audit">
            <div class="section-head">
              <h2 id="dash-recent-audit">最近审计动态</h2>
              <NuxtLink to="/audit" class="more-link">全部审计<ArrowRight class="size-3.5" /></NuxtLink>
            </div>
            <p v-if="!data.recent_audit.length" class="empty-note">暂无管理员操作记录。</p>
            <ul v-else class="recent-list">
              <li v-for="a in data.recent_audit.slice(0, 5)" :key="String(a.id)">
                <NuxtLink to="/audit" class="recent-row">
                  <span class="recent-main">
                    <span class="recent-title">{{ AUDIT_LABELS[a.action] ?? a.action }}</span>
                    <span class="recent-sub">{{ a.target }} · {{ a.admin_username ?? '—' }}</span>
                  </span>
                  <span class="recent-time">{{ fmtDate(a.created_at) }}</span>
                </NuxtLink>
              </li>
            </ul>
          </section>
        </div>

        <p class="footnote">
          口径：日期按 UTC；净收入 = 实付 − 退款（整数分）；支付订单按支付日、创建订单与订单结构按创建日；
          佣金存量为当前三态，新增佣金为本期流量；成本为网关 internal 口径，内部调用免费、仅作运营对照，未含其它运营成本。
          数据生成于 {{ fmtDate(data.period.generated_at) }}。
        </p>
      </div>
    </template>
  </div>
</template>

<style scoped>
/*
 * 看板布局（impeccable layout/distill + unslop，2026-12-21）：
 * 空间论点：先答「有什么要处理 / 生意怎么样」，再给证据，次要信息降级。
 * - 待办一行式药丸，正常项只报数；核心 4 指标大数字，次要指标收成一行。
 * - 主图 8 列 + 结构侧栏 4 列，两行同构；动态限 5 条。
 * - 去卡片边框，靠留白与发丝线分组；间距节奏：组内 12–16 / 组间 40。
 * - 颜色只引用语义令牌；字阶 14 正文 / 13 次要 / 12 说明 / 28 核心数值。
 */
.dash {
  display: grid;
  gap: 20px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-primary);
}
.dash-body { display: grid; gap: 24px; }
.muted { color: var(--text-tertiary); font-size: 13px; }
.unit { color: var(--text-tertiary); font-size: 12px; font-weight: 400; }
.refreshing { opacity: 0.55; pointer-events: none; transition: opacity 0.15s ease; }
a:focus-visible, button:focus-visible, summary:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}

/* 时间范围 ToggleGroup + 刷新图标 Button：样式由组件库令牌承担 */

section { min-width: 0; }
/* 玻璃面板：半透明白 + 发丝边 + 分层柔影，只透不模糊（性能）；布局/层级不变 */
.metric-panel, .panel-main, .panel-side, .row-recent > section {
  padding: 20px 24px; border-radius: 16px;
  background: var(--surface); border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-glass);
}
@media (max-width: 640px) {
  .metric-panel, .panel-main, .panel-side, .row-recent > section { padding: 16px; }
}
.section-head {
  display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between;
  gap: 4px 16px; margin-bottom: 16px;
}
.section-head h2 { font-size: 15px; line-height: 22px; font-weight: 600; }
.legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; color: var(--text-tertiary); font-size: 12px; }
.legend-item { display: inline-flex; align-items: center; gap: 6px; }
.swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; flex: none; }
.swatch-bar { background: var(--brand); }
.swatch-cost { background: color-mix(in oklch, var(--text-tertiary) 55%, transparent); }
.swatch-line { width: 16px; height: 2px; border-radius: 2px; background: var(--status-warn); }
.swatch-gross { width: 16px; height: 2px; border-radius: 2px; background: var(--status-success); }
.more-link {
  display: inline-flex; align-items: center; gap: 2px;
  color: var(--text-tertiary); font-size: 13px;
}
.more-link:hover { color: var(--brand-strong); }

/* 待办一行式：药丸只装需处理的，状态色只落在药丸底与数值 */
.todo-strip {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px;
  padding: 12px 16px; border-radius: 14px;
  background: var(--surface); border: 1px solid var(--border-subtle); box-shadow: var(--shadow-glass);
}
.todo-strip-label {
  display: inline-flex; align-items: center; gap: 6px;
  font-weight: 600; color: var(--status-warn-strong);
}
.todo-pill {
  gap: 6px; height: auto;
  padding: 5px 12px; border-radius: 999px;
  background: var(--surface-raised); color: var(--text-primary);
  font-size: 13px; line-height: 20px; font-weight: 400;
  box-shadow: var(--shadow-sm);
}
.todo-pill strong { font-variant-numeric: tabular-nums; }
.todo-pill[data-severity='action'] strong { color: var(--status-warn-strong); }
.todo-pill:hover { background: var(--brand-soft); }
.todo-pill-amount { color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.todo-ok-note { color: var(--text-tertiary); font-size: 13px; }
.todo-clear {
  display: flex; align-items: center; gap: 8px; margin: 0;
  color: var(--status-success-strong); font-weight: 500;
}

/* 核心指标：4 列大数字，发丝线分隔，不做卡片 */
.metric-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (min-width: 1024px) { .metric-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.metric {
  display: grid; gap: 2px; align-content: start;
  padding: 20px 20px 16px 0; color: inherit; text-decoration: none;
}
.metric:hover .metric-label { color: var(--brand-strong); }
@media (min-width: 1024px) {
  .metric:not(:first-child) { padding-left: 24px; border-left: 1px solid var(--border-subtle); }
}
@media (max-width: 1023px) {
  .metric:nth-child(2n) { padding-left: 20px; border-left: 1px solid var(--border-subtle); }
  .metric:nth-child(n + 3) { border-top: 1px solid var(--border-subtle); }
}
.metric-label { color: var(--text-secondary); font-size: 13px; line-height: 20px; }
.metric-value {
  font-size: 28px; line-height: 34px; font-weight: 600; letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}
.metric-delta { font-size: 13px; line-height: 20px; font-weight: 500; font-variant-numeric: tabular-nums; }
.metric-delta[data-tone='up'] { color: var(--status-success-strong); }
.metric-delta[data-tone='down'] { color: var(--status-danger-strong); }
.metric-delta[data-tone='flat'] { color: var(--text-tertiary); }
.metric-hint { color: var(--text-tertiary); font-size: 12px; line-height: 18px; }

/* 次要指标：一行，点分隔感靠间距 */
.secondary-line {
  display: flex; flex-wrap: wrap; gap: 8px 40px;
  margin: 0; padding: 14px 0 0; border-top: 1px solid var(--border-subtle);
  font-size: 13px; color: var(--text-secondary);
}
.secondary-item { display: inline-flex; align-items: baseline; gap: 8px; color: inherit; text-decoration: none; }
.secondary-item strong { font-size: 15px; color: var(--text-primary); font-variant-numeric: tabular-nums; }
.secondary-item:hover .secondary-label { color: var(--brand-strong); }
.secondary-hint { color: var(--text-tertiary); font-size: 12px; }

/* 主图 + 侧栏：8/4 同构两行，侧栏与主图顶对齐 */
.row-main { display: grid; gap: 24px; }
@media (min-width: 1280px) {
  .row-main { grid-template-columns: minmax(0, 8fr) minmax(0, 4fr); gap: 24px; }
}
@media (min-width: 1024px) and (max-width: 1279px) {
  .row-main { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 24px; }
}
.chart-foot {
  display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between;
  gap: 4px 24px; margin-top: 12px;
}
.reconcile { margin: 0; color: var(--text-tertiary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.reconcile[data-ok='false'] { color: var(--status-danger-strong); font-weight: 600; }
.empty-note {
  padding: 16px; border-radius: 8px;
  color: var(--text-secondary); font-size: 13px; line-height: 20px; background: var(--surface-sunken);
}
.day-table { font-size: 13px; }
.day-table summary { cursor: pointer; color: var(--text-tertiary); font-size: 13px; }
.day-table summary:hover { color: var(--text-primary); }
.day-table-scroll { overflow-x: auto; }

/* 成本一行式总计，替代三卡片 */
.cost-line {
  display: flex; flex-wrap: wrap; gap: 8px 40px; margin: 0 0 16px;
  font-size: 13px; color: var(--text-secondary);
}
.cost-item { display: inline-flex; align-items: baseline; gap: 8px; color: inherit; text-decoration: none; }
.cost-item strong { font-size: 17px; color: var(--text-primary); font-variant-numeric: tabular-nums; }
.cost-item strong[data-negative='true'] { color: var(--status-danger-strong); }
a.cost-item:hover { color: var(--brand-strong); }
.cost-note { color: var(--text-tertiary); font-size: 12px; }
.kind-line { margin: 12px 0 0; font-size: 12px; color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.kind-line span + span::before { content: ' · '; }

/* 分布列表：环图图例即列表，行距收紧 */
.dist-list { list-style: none; margin: 8px 0 0; padding: 0; }
.dist-row {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 8px; border-radius: 6px;
  color: inherit; text-decoration: none; font-size: 14px; line-height: 20px;
  transition: background-color 0.15s ease;
}
.dist-row:hover { background: var(--surface-sunken); }
.dist-label { flex: 1; }
.dist-value { color: var(--text-tertiary); font-size: 13px; font-variant-numeric: tabular-nums; }
.dist-amount { min-width: 80px; text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }

/* 最近动态 */
.row-recent { display: grid; gap: 24px; }
@media (min-width: 1024px) { .row-recent { grid-template-columns: 1fr 1fr; gap: 24px; } }
.recent-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border-subtle); }
.recent-list li { border-bottom: 1px solid var(--border-subtle); }
.recent-row {
  display: flex; align-items: center; gap: 12px;
  padding: 9px 8px; border-radius: 6px; color: inherit; text-decoration: none;
  transition: background-color 0.15s ease;
}
.recent-row:hover { background: var(--surface-sunken); }
.recent-main { display: grid; flex: 1; min-width: 0; }
.recent-title { font-weight: 500; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recent-sub {
  color: var(--text-tertiary); font-size: 12px; line-height: 18px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.recent-side { display: flex; align-items: center; gap: 8px; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.recent-time { color: var(--text-tertiary); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }

.footnote { color: var(--text-tertiary); font-size: 12px; line-height: 18px; margin: 0; }
.error-banner { font-size: 13px; line-height: 20px; }

/* 骨架屏对齐新布局（Skeleton 组件自带脉冲） */
.skeleton { display: grid; gap: 24px; }
.sk-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; }
@media (prefers-reduced-motion: reduce) {
  .refreshing { transition: none; }
}
@media (max-width: 640px) {
  .recent-time { display: none; }
  .dist-amount { min-width: 68px; }
  .metric { padding: 16px 16px 12px 0; }
  .metric-value { font-size: 24px; line-height: 30px; }
  .dash-body { gap: 32px; }
}

</style>
