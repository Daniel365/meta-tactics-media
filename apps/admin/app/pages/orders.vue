<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import { fenToYuan, fmtDate, pick, queryString, shortId, toPaged, yuanToFen } from '~/utils/format'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
const canRefund = computed(() => auth.can(['orders:refund', 'orders:write']))

const source = ref('')
const channel = ref('')
const status = ref('')
const route = useRoute()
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

/* 详情 */
const detailOpen = ref(false)
const detail = ref<Row | null>(null)
async function openDetail(row: Row) {
  detail.value = row
  detailOpen.value = true
  try {
    detail.value = (await api.get(`/orders/${encodeURIComponent(row.id)}`)) ?? row
  } catch { /* 保留列表行 */ }
}

/* 退款（必填原因，可部分退款） */
const refundOpen = ref(false)
const refundTarget = ref<Row | null>(null)
const refundYuan = ref('')
const refundReason = ref('')
const refundBusy = ref(false)
function openRefund(row: Row) {
  refundTarget.value = row
  refundYuan.value = String((Number(pick(row, ['amount_fen', 'pay_amount_fen', 'total_fen'], 0)) || 0) / 100)
  refundReason.value = ''
  refundOpen.value = true
}
async function submitRefund() {
  if (!refundTarget.value) return
  const amountFen = yuanToFen(refundYuan.value)
  if (amountFen <= 0) { toast.error('退款金额须大于 0'); return }
  if (!refundReason.value.trim()) { toast.error('退款原因必填'); return }
  const ok = await confirm({
    title: `确认退款 ${fenToYuan(amountFen)}？`,
    desc: `订单 ${pick(refundTarget.value, ['order_no', 'id'])}，退款将原路退回支付渠道，积分/会员权益按后端规则回收。`,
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
    toast.success('退款已提交')
    refundOpen.value = false
    load()
  } finally {
    refundBusy.value = false
  }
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

const CHANNEL_LABELS: Record<string, string> = {
  wechat: '微信支付', alipay: '支付宝', mock: '模拟支付', balance: '余额', redeem: '兑换码',
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="订单管理" desc="会员与积分购买订单；金额以元显示">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-52 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索订单号 / 用户邮箱" />
          </div>
          <Select v-model="source" class="w-32" :options="[
            { value: '', label: '全部来源' },
            { value: 'membership', label: '会员购买' },
            { value: 'credits', label: '积分充值' },
            { value: 'redeem', label: '兑换码' },
          ]" />
          <Select v-model="channel" class="w-32" :options="[
            { value: '', label: '全部渠道' },
            { value: 'wechat', label: '微信支付' },
            { value: 'alipay', label: '支付宝' },
            { value: 'mock', label: '模拟支付' },
          ]" />
          <Select v-model="status" class="w-32" :options="[
            { value: '', label: '全部状态' },
            { value: 'pending', label: '待支付' },
            { value: 'paid', label: '已支付' },
            { value: 'closed', label: '已关闭' },
            { value: 'refunded', label: '已退款' },
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的订单" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>订单号</TableHead><TableHead>用户</TableHead><TableHead>商品</TableHead>
                <TableHead>金额</TableHead><TableHead>渠道</TableHead><TableHead>状态</TableHead>
                <TableHead>创建时间</TableHead><TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="o in items" :key="String(o.id)">
                <TableCell class="font-mono text-[12px]">{{ shortId(pick(o, ['order_no', 'id']), 20) }}</TableCell>
                <TableCell>{{ pick(o, ['user_email', 'email', 'user_id'], '—') }}</TableCell>
                <TableCell>{{ pick(o, ['product_name', 'sku', 'title', 'source'], '—') }}</TableCell>
                <TableCell class="font-medium">{{ fenToYuan(pick(o, ['amount_fen', 'pay_amount_fen', 'total_fen'])) }}</TableCell>
                <TableCell>{{ CHANNEL_LABELS[String(pick(o, ['channel', 'pay_channel']))] ?? pick(o, ['channel', 'pay_channel'], '—') }}</TableCell>
                <TableCell><StatusBadge :value="o.status" /></TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(o.created_at) }}</TableCell>
                <TableCell>
                  <div class="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" @click="openDetail(o)">详情</Button>
                    <Button v-if="canRefund && o.status === 'paid'" variant="ghost" size="sm" class="text-destructive" @click="openRefund(o)">退款</Button>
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

    <Dialog v-model:open="detailOpen" title="订单详情" class="max-w-xl">
      <dl v-if="detail" class="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
        <dt class="text-muted-foreground">订单号</dt><dd class="break-all font-mono text-[12px]">{{ pick(detail, ['order_no', 'id']) }}</dd>
        <dt class="text-muted-foreground">用户</dt><dd>{{ pick(detail, ['user_email', 'email', 'user_id'], '—') }}</dd>
        <dt class="text-muted-foreground">商品</dt><dd>{{ pick(detail, ['product_name', 'sku', 'title'], '—') }}</dd>
        <dt class="text-muted-foreground">来源</dt><dd>{{ pick(detail, ['source'], '—') }}</dd>
        <dt class="text-muted-foreground">金额</dt><dd>{{ fenToYuan(pick(detail, ['amount_fen', 'pay_amount_fen', 'total_fen'])) }}</dd>
        <dt class="text-muted-foreground">已退款</dt><dd>{{ fenToYuan(pick(detail, ['refunded_fen', 'refund_amount_fen'], 0)) }}</dd>
        <dt class="text-muted-foreground">支付渠道</dt><dd>{{ CHANNEL_LABELS[String(pick(detail, ['channel', 'pay_channel']))] ?? pick(detail, ['channel', 'pay_channel'], '—') }}</dd>
        <dt class="text-muted-foreground">渠道流水号</dt><dd class="break-all font-mono text-[12px]">{{ pick(detail, ['transaction_id', 'channel_trade_no', 'trade_no'], '—') }}</dd>
        <dt class="text-muted-foreground">状态</dt><dd><StatusBadge :value="detail.status" /></dd>
        <dt class="text-muted-foreground">创建时间</dt><dd>{{ fmtDate(detail.created_at) }}</dd>
        <dt class="text-muted-foreground">支付时间</dt><dd>{{ fmtDate(pick(detail, ['paid_at', 'pay_time'])) }}</dd>
        <dt class="text-muted-foreground">关闭/退款时间</dt><dd>{{ fmtDate(pick(detail, ['closed_at', 'refunded_at'])) }}</dd>
      </dl>
      <template #footer>
        <Button variant="outline" @click="detailOpen = false">关闭</Button>
        <Button v-if="canRefund && detail?.status === 'paid'" variant="destructive" @click="detailOpen = false; detail && openRefund(detail)">发起退款</Button>
      </template>
    </Dialog>

    <Dialog v-model:open="refundOpen" title="订单退款" :desc="`订单 ${pick(refundTarget ?? {}, ['order_no', 'id'])} · 实付 ${fenToYuan(pick(refundTarget ?? {}, ['amount_fen', 'pay_amount_fen']))}`" class="max-w-md">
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
          若配置开启「退款需审核」，提交后需审核通过才实际打款到支付渠道。
        </p>
      </div>
      <template #footer>
        <Button variant="outline" @click="refundOpen = false">取消</Button>
        <Button variant="destructive" :disabled="refundBusy" @click="submitRefund">{{ refundBusy ? '提交中…' : '确认退款' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
