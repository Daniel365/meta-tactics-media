<script setup lang="ts">
import { fenToYuan, fmtDate, num, pick, queryString, shortId, toPaged, yuanToFen } from '~/utils/format'
import {
  ORDER_CHANNEL_OPTIONS, ORDER_FULFILLMENT_OPTIONS, ORDER_SOURCE_OPTIONS,
  ORDER_STATUS_OPTIONS, ORDER_TYPE_OPTIONS, PRODUCT_TYPE_OPTIONS,
} from '~/utils/options'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
const canRefund = computed(() => auth.can(['orders:refund', 'orders:write']))

const route = useRoute()
const source = ref(typeof route.query.source === 'string' ? route.query.source : '')
const channel = ref(typeof route.query.channel === 'string' ? route.query.channel : '')
const status = ref(typeof route.query.status === 'string' ? route.query.status : '')
const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const page = ref(1)
const pageSize = ref(20)
const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/orders${queryString({ source: source.value, channel: channel.value, status: status.value, q: q.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看订单' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
function search() { if (page.value === 1) load(); else page.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 load */
watch([page, pageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { page.value = 1; return }
  load()
})
watch(() => route.query.q, (v) => { q.value = typeof v === 'string' ? v : ''; search() })
onMounted(load)

/* 商品映射：后端 presentOrder 已做快照优先 + products fallback，前端只展示 */
function productOf(row: Row | null | undefined): Row {
  return (row?.product && typeof row.product === 'object' ? row.product : {}) as Row
}
function productName(row: Row): string {
  return String(pick(productOf(row), ['name'], '') || pick(row, ['product_name', 'product_label', 'sku', 'title'], '—'))
}
function productMeta(row: Row): string {
  const p = productOf(row)
  const parts: string[] = []
  if (p.sku || row.sku) parts.push(String(p.sku ?? row.sku))
  if (Number(p.credits ?? row.credits) > 0) parts.push(`${num(p.credits ?? row.credits)} 积分`)
  if (Number(p.days) > 0) parts.push(`${num(p.days)} 天`)
  return parts.join(' · ')
}
const PRODUCT_INFO_SOURCE_LABELS: Record<string, string> = {
  snapshot: '建单快照', product: '商品表（无快照）', sku: '仅 SKU',
}
function canRefundRow(row: Row | null | undefined): boolean {
  // refunding = 用户退款申请待审，管理员在此审核执行/驳回；paid/partial 为直退
  return !!row && canRefund.value && ['paid', 'partial_refunded', 'refunding'].includes(String(row.status))
}
function isPendingReview(row: Row | null | undefined): boolean {
  return String(row?.status) === 'refunding'
}
function refundableFen(row: Row): number {
  const paid = Number(pick(row, ['paid_fen', 'amount_fen', 'payable_fen'], 0)) || 0
  const refunded = Number(pick(row, ['refund_fen', 'refunded_fen'], 0)) || 0
  return Math.max(0, paid - refunded)
}

/* 详情：行点击打开，先用列表行渲染，再拉详情接口补佣金/支付事件 */
const detailOpen = ref(false)
const detail = ref<Row | null>(null)
const detailCommissions = ref<Row[]>([])
const detailEvents = ref<Row[]>([])
const detailLoading = ref(false)
async function openDetail(row: Row) {
  detail.value = row
  detailCommissions.value = []
  detailEvents.value = []
  detailOpen.value = true
  detailLoading.value = true
  try {
    const data = await api.get(`/orders/${encodeURIComponent(row.id)}`, { silent: true })
    if (data?.order) {
      detail.value = data.order
      detailCommissions.value = Array.isArray(data.commissions) ? data.commissions : []
      detailEvents.value = Array.isArray(data.payment_events) ? data.payment_events : []
    } else if (data) {
      detail.value = data
    }
  } catch { /* 保留列表行 */ } finally {
    detailLoading.value = false
  }
}

/* 退款（必填原因，可部分退款；默认金额为剩余可退） */
const refundOpen = ref(false)
const refundTarget = ref<Row | null>(null)
const refundYuan = ref('')
const refundReason = ref('')
const refundBusy = ref(false)
function openRefund(row: Row) {
  refundTarget.value = row
  const pendingFen = Number(row.refund_request?.amount_fen) || 0
  refundYuan.value = String((isPendingReview(row) && pendingFen ? pendingFen : refundableFen(row)) / 100)
  refundReason.value = ''
  refundOpen.value = true
}
async function submitRefund() {
  if (!refundTarget.value) return
  const amountFen = yuanToFen(refundYuan.value)
  if (amountFen <= 0) { toast.error('退款金额须大于 0'); return }
  if (amountFen > refundableFen(refundTarget.value)) { toast.error('退款金额超过剩余可退金额'); return }
  if (!refundReason.value.trim()) { toast.error('退款原因必填'); return }
  const ok = await confirm({
    title: `确认退款 ${fenToYuan(amountFen)}？`,
    desc: isPendingReview(refundTarget.value)
      ? `订单 ${pick(refundTarget.value, ['order_no', 'id'])} 有待审退款申请，确认后按申请金额原路退回，积分/会员权益按后端规则回收。`
      : `订单 ${pick(refundTarget.value, ['order_no', 'id'])}，退款将原路退回支付渠道，积分/会员权益按后端规则回收。`,
    confirmText: '确认退款',
    danger: true,
  })
  if (!ok) return
  refundBusy.value = true
  try {
    await api.post(`/orders/${encodeURIComponent(refundTarget.value.id)}/refund`, {
      amount_fen: amountFen,
      reason: refundReason.value.trim(),
    })
    toast.success(isPendingReview(refundTarget.value) ? '已审核执行退款' : '退款已提交')
    refundOpen.value = false
    load()
  } finally {
    refundBusy.value = false
  }
}

/* 驳回待审退款申请：订单恢复申请前状态 */
async function rejectRefund(row: Row) {
  const reason = await confirm({
    title: '驳回退款申请？',
    desc: `订单 ${pick(row, ['order_no', 'id'])} 的待审退款申请将被驳回，订单恢复已支付状态。`,
    confirmText: '确认驳回',
    danger: true,
    requireReason: true,
    reasonLabel: '驳回原因',
  })
  if (!reason) return
  await api.post(`/orders/${encodeURIComponent(row.id)}/refund-reject`, { reason })
  toast.success('已驳回退款申请')
  load()
}

/* 关闭订单 */
async function closeOrder(row: Row) {
  const reason = await confirm({
    title: `关闭订单 ${pick(row, ['order_no', 'id'])}？`,
    desc: '关闭后该订单不可再支付。',
    confirmText: '确认关闭',
    danger: true,
    requireReason: true,
    reasonLabel: '关闭原因',
  })
  if (!reason) return
  await api.post(`/orders/${encodeURIComponent(row.id)}/close`, { reason })
  toast.success('订单已关闭')
  load()
}
</script>

<template>
  <div class="grid gap-4">
    <PageHeader title="订单管理" desc="会员与积分购买订单；点击行查看详情，金额以元显示">
      <template #actions>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <SearchBox v-model="q" class="min-w-52 flex-1 sm:max-w-xs" placeholder="搜索订单号 / 用户邮箱 / 商品" @clear="search" />
          <Select v-model="source" class="w-32" :options="[
            { value: '', label: '全部来源' },
            ...ORDER_SOURCE_OPTIONS.map(({ label, value }) => ({ label, value })),
          ]" />
          <Select v-model="channel" class="w-32" :options="[
            { value: '', label: '全部渠道' },
            ...ORDER_CHANNEL_OPTIONS.map(({ label, value }) => ({ label, value })),
          ]" />
          <Select v-model="status" class="w-32" :options="[
            { value: '', label: '全部状态' },
            ...ORDER_STATUS_OPTIONS.map(({ label, value }) => ({ label, value })),
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的订单" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>订单号</TableHead><TableHead>用户</TableHead><TableHead>商品</TableHead>
                <TableHead>来源</TableHead><TableHead>金额</TableHead><TableHead>渠道</TableHead>
                <TableHead>状态</TableHead><TableHead>创建时间</TableHead><TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="o in items" :key="String(o.id)" class="cursor-pointer" @click="openDetail(o)">
                <TableCell class="font-mono text-[12px]">{{ shortId(pick(o, ['order_no', 'id']), 20) }}</TableCell>
                <TableCell>{{ pick(o, ['user_email', 'email', 'user_id'], '—') }}</TableCell>
                <TableCell>
                  <div class="grid gap-1">
                    <span class="flex flex-wrap items-center gap-1.5">
                      <span class="font-medium">{{ productName(o) }}</span>
                      <OptionLabel :options="PRODUCT_TYPE_OPTIONS" :value="pick(productOf(o), ['kind'], o.product_kind)" badge />
                    </span>
                    <span v-if="productMeta(o)" class="text-[12px] text-muted-foreground">{{ productMeta(o) }}</span>
                  </div>
                </TableCell>
                <TableCell><OptionLabel :options="ORDER_SOURCE_OPTIONS" :value="o.source" badge /></TableCell>
                <TableCell>
                  <div class="grid gap-0.5">
                    <span class="font-medium">{{ fenToYuan(pick(o, ['payable_fen', 'amount_fen', 'total_fen'])) }}</span>
                    <span v-if="Number(o.refund_fen) > 0" class="text-[12px] text-muted-foreground">已退 {{ fenToYuan(o.refund_fen) }}</span>
                    <span v-else-if="o.paid_fen !== null && o.paid_fen !== undefined && Number(o.paid_fen) !== Number(pick(o, ['payable_fen', 'amount_fen'], 0))" class="text-[12px] text-muted-foreground">实付 {{ fenToYuan(o.paid_fen) }}</span>
                  </div>
                </TableCell>
                <TableCell><OptionLabel :options="ORDER_CHANNEL_OPTIONS" :value="pick(o, ['channel', 'pay_channel'])" badge tone="outline" /></TableCell>
                <TableCell><OptionLabel :options="ORDER_STATUS_OPTIONS" :value="o.status" badge /></TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(o.created_at) }}</TableCell>
                <TableCell @click.stop>
                  <div class="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" @click="openDetail(o)">详情</Button>
                    <Button v-if="canRefundRow(o)" variant="ghost" size="sm" class="text-destructive" @click="openRefund(o)">{{ isPendingReview(o) ? '审核退款' : '退款' }}</Button>
                    <Button v-if="canRefund && isPendingReview(o)" variant="ghost" size="sm" @click="rejectRefund(o)">驳回</Button>
                    <Button v-if="canRefund && ['pending', 'unpaid', 'created'].includes(String(o.status))" variant="ghost" size="sm" @click="closeOrder(o)">关闭</Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <Dialog v-model:open="detailOpen" title="订单详情" :desc="detailLoading ? '正在加载完整详情…' : undefined" class="max-w-2xl">
      <div v-if="detail" class="grid gap-4 text-sm">
        <section class="grid gap-2">
          <h3 class="font-medium">基本信息</h3>
          <dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            <dt class="text-muted-foreground">订单号</dt><dd class="break-all font-mono text-[12px]">{{ pick(detail, ['order_no', 'id']) }}</dd>
            <dt class="text-muted-foreground">用户</dt><dd>{{ pick(detail, ['user_email', 'email'], '—') }}<span v-if="detail.user_id" class="ml-2 font-mono text-[12px] text-muted-foreground">{{ shortId(detail.user_id, 16) }}</span></dd>
            <dt class="text-muted-foreground">邀请人</dt>
            <dd v-if="detail.inviter_id">{{ pick(detail, ['inviter_email'], '—') }}<span class="ml-2 font-mono text-[12px] text-muted-foreground">{{ shortId(detail.inviter_id, 16) }}</span></dd>
            <dd v-else>—</dd>
            <dt class="text-muted-foreground">来源 / 类型</dt>
            <dd class="flex flex-wrap gap-1.5">
              <OptionLabel :options="ORDER_SOURCE_OPTIONS" :value="detail.source" badge />
              <OptionLabel :options="ORDER_TYPE_OPTIONS" :value="detail.type ?? 'normal'" badge />
            </dd>
            <dt class="text-muted-foreground">状态 / 履约</dt>
            <dd class="flex flex-wrap gap-1.5">
              <OptionLabel :options="ORDER_STATUS_OPTIONS" :value="detail.status" badge />
              <OptionLabel :options="ORDER_FULFILLMENT_OPTIONS" :value="detail.fulfillment_status" badge />
            </dd>
          </dl>
        </section>

        <section class="grid gap-2">
          <h3 class="font-medium">商品快照</h3>
          <dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            <dt class="text-muted-foreground">商品名称</dt>
            <dd class="flex flex-wrap items-center gap-1.5">
              <span class="font-medium">{{ productName(detail) }}</span>
              <OptionLabel :options="PRODUCT_TYPE_OPTIONS" :value="pick(productOf(detail), ['kind'], detail.product_kind)" badge />
            </dd>
            <dt class="text-muted-foreground">SKU</dt><dd class="font-mono text-[12px]">{{ pick(productOf(detail), ['sku'], detail.sku ?? '—') }}</dd>
            <dt class="text-muted-foreground">到账积分</dt><dd>{{ num(pick(productOf(detail), ['credits'], detail.credits)) }}</dd>
            <dt v-if="Number(productOf(detail).days) > 0" class="text-muted-foreground">会员天数</dt>
            <dd v-if="Number(productOf(detail).days) > 0">{{ num(productOf(detail).days) }} 天</dd>
            <dt class="text-muted-foreground">商品价</dt><dd>{{ fenToYuan(productOf(detail).amount_fen) }}</dd>
            <dt v-if="productOf(detail).description" class="text-muted-foreground">商品说明</dt>
            <dd v-if="productOf(detail).description" class="text-muted-foreground">{{ productOf(detail).description }}</dd>
            <dt class="text-muted-foreground">信息来源</dt><dd>{{ PRODUCT_INFO_SOURCE_LABELS[String(productOf(detail).info_source)] ?? '—' }}</dd>
          </dl>
        </section>

        <section class="grid gap-2">
          <h3 class="font-medium">金额与支付</h3>
          <dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            <dt class="text-muted-foreground">应付</dt><dd class="font-medium">{{ fenToYuan(pick(detail, ['payable_fen', 'amount_fen'])) }}</dd>
            <dt class="text-muted-foreground">优惠</dt><dd>{{ fenToYuan(pick(detail, ['discount_fen'], 0)) }}</dd>
            <dt class="text-muted-foreground">实付</dt><dd>{{ fenToYuan(detail.paid_fen) }}</dd>
            <dt class="text-muted-foreground">已退款</dt>
            <dd>{{ fenToYuan(pick(detail, ['refund_fen', 'refunded_fen'], 0)) }}<span v-if="canRefundRow(detail)" class="ml-2 text-[12px] text-muted-foreground">剩余可退 {{ fenToYuan(refundableFen(detail)) }}</span></dd>
            <dt class="text-muted-foreground">支付渠道</dt><dd><OptionLabel :options="ORDER_CHANNEL_OPTIONS" :value="pick(detail, ['channel', 'pay_channel'])" badge tone="outline" /></dd>
            <dt class="text-muted-foreground">渠道交易号</dt><dd class="break-all font-mono text-[12px]">{{ pick(detail, ['channel_trade_no', 'transaction_id', 'trade_no'], '—') }}</dd>
          </dl>
        </section>

        <section class="grid gap-2">
          <h3 class="font-medium">时间</h3>
          <dl class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            <dt class="text-muted-foreground">创建时间</dt><dd>{{ fmtDate(detail.created_at) }}</dd>
            <dt class="text-muted-foreground">支付时间</dt><dd>{{ fmtDate(pick(detail, ['paid_at', 'pay_time'])) }}</dd>
            <dt class="text-muted-foreground">履约时间</dt><dd>{{ fmtDate(detail.fulfilled_at) }}</dd>
            <dt class="text-muted-foreground">关闭时间</dt><dd>{{ fmtDate(detail.closed_at) }}</dd>
            <dt class="text-muted-foreground">过期时间</dt><dd>{{ fmtDate(detail.expires_at) }}</dd>
          </dl>
        </section>

        <section v-if="detailCommissions.length || detailEvents.length" class="grid gap-2">
          <h3 class="font-medium">关联记录</h3>
          <p v-if="detailCommissions.length" class="text-muted-foreground">
            邀请佣金 {{ detailCommissions.length }} 条，合计 {{ fenToYuan(detailCommissions.reduce((s, c) => s + (Number(c.amount_fen) || 0), 0)) }}
          </p>
          <ul v-if="detailEvents.length" class="grid gap-1 text-[12px] text-muted-foreground">
            <li v-for="e in detailEvents" :key="String(e.id)" class="flex flex-wrap gap-x-2">
              <span>{{ fmtDate(e.created_at) }}</span>
              <OptionLabel :options="ORDER_CHANNEL_OPTIONS" :value="e.channel" />
              <span class="font-mono">{{ e.event_type }}</span>
              <span>{{ Number(e.verified) ? '验签通过' : '未验签' }}</span>
            </li>
          </ul>
        </section>
      </div>
      <template #footer>
        <Button variant="outline" @click="detailOpen = false">关闭</Button>
        <Button v-if="canRefund && isPendingReview(detail)" variant="outline" @click="detailOpen = false; detail && rejectRefund(detail)">驳回申请</Button>
        <Button v-if="canRefundRow(detail)" variant="destructive" @click="detailOpen = false; detail && openRefund(detail)">{{ isPendingReview(detail) ? '审核执行退款' : '发起退款' }}</Button>
      </template>
    </Dialog>

    <Dialog v-model:open="refundOpen" title="订单退款" :desc="`订单 ${pick(refundTarget ?? {}, ['order_no', 'id'])} · 实付 ${fenToYuan(pick(refundTarget ?? {}, ['paid_fen', 'amount_fen']))} · 剩余可退 ${refundTarget ? fenToYuan(refundableFen(refundTarget)) : '—'}`" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>退款金额（元，可部分退款）</Label>
          <Input v-model="refundYuan" type="number" placeholder="如 29.9" />
        </div>
        <div class="grid gap-2">
          <Label required>退款原因</Label>
          <Textarea v-model="refundReason" placeholder="必填，将记入审计日志" />
        </div>
        <p class="text-[12px] leading-relaxed text-muted-foreground">
          {{ refundTarget && isPendingReview(refundTarget)
            ? '该订单有用户待审退款申请，确认即审核通过并按申请金额执行；如需改金额请先驳回再直退。'
            : '管理员直退不受「退款需审核」开关限制，执行后原路退回并记审计。' }}
        </p>
      </div>
      <template #footer>
        <Button variant="outline" @click="refundOpen = false">取消</Button>
        <Button variant="destructive" :disabled="refundBusy" @click="submitRefund">{{ refundBusy ? '提交中…' : '确认退款' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
