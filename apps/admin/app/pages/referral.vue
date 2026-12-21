<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { fenToYuan, fmtDate, num, pick, queryString, toPaged, yuanToFen } from '~/utils/format'
import type { ConfigGroup, Row } from '~/types/admin'

/**
 * 邀请分佣：概览 + 佣金明细 + 结算批次（生成/审核/打款登记，必填原因）
 * + referral.* 规则配置（内嵌配置中心编辑器）。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
const canSettle = computed(() => auth.can(['referral:settle', 'referral:write']))

const tab = ref<'commissions' | 'settlements' | 'rules'>('commissions')
const overview = ref<Row>({})
const overviewError = ref('')
const referralGroup = ref<ConfigGroup | null>(null)

async function loadOverview() {
  overviewError.value = ''
  try {
    overview.value = (await api.get('/referral/overview', { silent: true })) ?? {}
  } catch (e: any) {
    overviewError.value = e?.status === 403 ? '无权限查看分佣概览' : (e?.message ?? '加载失败')
  }
  try {
    const data = await api.get('/configs', { silent: true })
    referralGroup.value = (data?.groups ?? []).find((g: ConfigGroup) => g.component === 'referral') ?? null
  } catch {
    referralGroup.value = null
  }
}

const stats = computed(() => {
  const o: Row = overview.value.stats ?? overview.value.summary ?? overview.value
  return [
    { label: '邀请关系总数', value: num(pick(o, ['total_invites', 'invites', 'invite_count', 'relations'])), hint: `今日新增 ${num(pick(o, ['today_invites', 'invites_today']))}` },
    { label: '累计佣金', value: fenToYuan(pick(o, ['total_commission_fen', 'commission_total_fen'])), hint: `本月 ${fenToYuan(pick(o, ['month_commission_fen', 'commission_month_fen']))}` },
    { label: '冻结中佣金', value: fenToYuan(pick(o, ['frozen_commission_fen', 'commission_frozen_fen'])), hint: '冻结期防退款冲正' },
    { label: '可结算佣金', value: fenToYuan(pick(o, ['payable_commission_fen', 'available_commission_fen', 'unsettled_commission_fen'])), hint: `已打款 ${fenToYuan(pick(o, ['paid_commission_fen', 'settled_commission_fen']))}` },
  ]
})

/* 佣金明细 */
const cPage = ref(1)
const cPageSize = ref(20)
const cLoading = ref(true)
const cError = ref('')
const commissions = ref<Row[]>([])
const cTotal = ref(0)
const cStatus = ref('')
async function loadCommissions() {
  cLoading.value = true
  cError.value = ''
  try {
    const data = await api.get(`/referral/commissions${queryString({ status: cStatus.value, page: cPage.value, page_size: cPageSize.value })}`, { silent: true })
    const paged = toPaged(data, cPage.value, cPageSize.value)
    commissions.value = paged.items
    cTotal.value = paged.total
  } catch (e: any) {
    cError.value = e?.status === 403 ? '无权限查看佣金明细' : (e?.message ?? '加载失败')
  } finally {
    cLoading.value = false
  }
}
function searchCommissions() { if (cPage.value === 1) loadCommissions(); else cPage.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 loadCommissions */
watch([cPage, cPageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { cPage.value = 1; return }
  loadCommissions()
})

/* 结算批次 */
const sLoading = ref(true)
const sError = ref('')
const settlements = ref<Row[]>([])
async function loadSettlements() {
  sLoading.value = true
  sError.value = ''
  try {
    settlements.value = toPaged(await api.get('/referral/settlements', { silent: true })).items
  } catch (e: any) {
    sError.value = e?.status === 403 ? '无权限查看结算批次' : (e?.message ?? '加载失败')
  } finally {
    sLoading.value = false
  }
}

const createOpen = ref(false)
const createBusy = ref(false)
const createForm = reactive({ period: '', min_yuan: '' })
async function submitCreate() {
  const reason = await confirm({
    title: '生成结算批次？',
    desc: `将汇总当前可结算佣金${createForm.period ? `（周期 ${createForm.period}）` : ''}生成批次，生成后需审核再打款。`,
    confirmText: '确认生成',
    requireReason: true,
    reasonLabel: '生成原因',
  })
  if (!reason) return
  createBusy.value = true
  try {
    await api.post('/referral/settlements', {
      period: createForm.period.trim() || undefined,
      min_amount_fen: createForm.min_yuan ? yuanToFen(createForm.min_yuan) : undefined,
      reason,
    })
    toast.success('结算批次已生成')
    createOpen.value = false
    loadSettlements()
    loadOverview()
  } finally {
    createBusy.value = false
  }
}

async function approve(row: Row) {
  const reason = await confirm({
    title: `审核通过结算批次 ${pick(row, ['batch_no', 'id'])}？`,
    desc: `批次金额 ${fenToYuan(pick(row, ['total_fen', 'amount_fen']))}，通过后可登记打款。`,
    confirmText: '审核通过',
    requireReason: true,
    reasonLabel: '审核意见',
  })
  if (!reason) return
  await api.post(`/referral/settlements/${encodeURIComponent(row.id)}/approve`, { reason })
  toast.success('批次已审核通过')
  loadSettlements()
}

/* 打款登记（必填原因 + 流水号） */
const payoutOpen = ref(false)
const payoutTarget = ref<Row | null>(null)
const payoutBusy = ref(false)
const payoutForm = reactive({ channel: 'wechat', transaction_id: '', reason: '' })
function openPayout(row: Row) {
  payoutTarget.value = row
  Object.assign(payoutForm, { channel: 'wechat', transaction_id: '', reason: '' })
  payoutOpen.value = true
}
async function submitPayout() {
  if (!payoutTarget.value) return
  if (!payoutForm.reason.trim()) { toast.error('打款原因必填'); return }
  const ok = await confirm({
    title: `登记打款 ${fenToYuan(pick(payoutTarget.value, ['total_fen', 'amount_fen']))}？`,
    desc: '登记后批次标记为已打款，佣金状态同步更新，请确保线下/渠道已实际付款。',
    confirmText: '确认登记打款',
  })
  if (!ok) return
  payoutBusy.value = true
  try {
    await api.post(`/referral/settlements/${encodeURIComponent(payoutTarget.value.id)}/payout`, {
      channel: payoutForm.channel,
      transaction_id: payoutForm.transaction_id.trim() || undefined,
      reason: payoutForm.reason.trim(),
    })
    toast.success('打款已登记')
    payoutOpen.value = false
    loadSettlements()
    loadOverview()
  } finally {
    payoutBusy.value = false
  }
}

onMounted(() => { loadOverview(); loadCommissions(); loadSettlements() })
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="邀请分佣" desc="佣金明细、结算批次与分佣规则；金额以元显示">
      <template #actions>
        <Button variant="outline" size="sm" @click="loadOverview(); loadCommissions(); loadSettlements()"><RefreshCw />刷新</Button>
        <Button v-if="canSettle" size="sm" @click="createOpen = true"><Plus />生成结算批次</Button>
      </template>
    </PageHeader>

    <DataState v-if="overviewError" :error="overviewError" @retry="loadOverview" />
    <div v-else class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard v-for="s in stats" :key="s.label" :label="s.label" :value="s.value" :hint="s.hint" />
    </div>

    <Tabs v-model="tab" class="grid gap-5">
      <TabsList class="sm:w-fit">
        <TabsTrigger value="commissions">佣金明细</TabsTrigger>
        <TabsTrigger value="settlements">结算批次</TabsTrigger>
        <TabsTrigger value="rules">分佣规则</TabsTrigger>
      </TabsList>

    <!-- 佣金明细 -->
    <TabsContent value="commissions" class="mt-0">
    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="searchCommissions">
          <Select v-model="cStatus" class="w-36" :options="[
            { value: '', label: '全部状态' },
            { value: 'frozen', label: '冻结中' },
            { value: 'payable', label: '可结算' },
            { value: 'settled', label: '已结算' },
            { value: 'paid_out', label: '已打款' },
            { value: 'void', label: '已冲正' },
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>
        <DataState :loading="cLoading" :error="cError" :empty="!cLoading && !cError && !commissions.length" empty-text="暂无佣金记录" @retry="loadCommissions" />
        <template v-if="!cLoading && !cError && commissions.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>邀请人</TableHead><TableHead>被邀请人</TableHead><TableHead>订单</TableHead>
                <TableHead>订单金额</TableHead><TableHead>比例</TableHead><TableHead>佣金</TableHead>
                <TableHead>状态</TableHead><TableHead>产生时间</TableHead><TableHead>解冻时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="c in commissions" :key="String(c.id)">
                <TableCell>{{ pick(c, ['inviter_email', 'inviter_id'], '—') }}</TableCell>
                <TableCell>{{ pick(c, ['invitee_email', 'invitee_id', 'user_email'], '—') }}</TableCell>
                <TableCell class="font-mono text-[12px]">{{ pick(c, ['order_no', 'order_id'], '—') }}</TableCell>
                <TableCell>{{ fenToYuan(pick(c, ['order_amount_fen', 'base_amount_fen'])) }}</TableCell>
                <TableCell>{{ pick(c, ['rate']) !== '' ? `${Math.round(Number(c.rate) * 100)}%` : '—' }}</TableCell>
                <TableCell class="font-medium">{{ fenToYuan(pick(c, ['amount_fen', 'commission_fen'])) }}</TableCell>
                <TableCell><StatusBadge :value="c.status" /></TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(c.created_at) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(pick(c, ['unfreeze_at', 'available_at'])) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="cPage" v-model:page-size="cPageSize" :total="cTotal" />
        </template>
      </CardContent>
    </Card>

    </TabsContent>

    <!-- 结算批次 -->
    <TabsContent value="settlements" class="mt-0">
    <Card>
      <CardContent class="p-0 pb-2">
        <DataState :loading="sLoading" :error="sError" :empty="!sLoading && !sError && !settlements.length" empty-text="暂无结算批次，点击右上角生成" @retry="loadSettlements" />
        <Table v-if="!sLoading && !sError && settlements.length">
          <TableHeader>
            <TableRow>
              <TableHead>批次</TableHead><TableHead>周期</TableHead><TableHead>人数</TableHead>
              <TableHead>总金额</TableHead><TableHead>状态</TableHead><TableHead>创建时间</TableHead>
              <TableHead>打款信息</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="s in settlements" :key="String(s.id)">
              <TableCell class="font-mono text-[12px]">{{ pick(s, ['batch_no', 'id']) }}</TableCell>
              <TableCell>{{ pick(s, ['period', 'cycle'], '—') }}</TableCell>
              <TableCell>{{ num(pick(s, ['user_count', 'count', 'item_count'])) }}</TableCell>
              <TableCell class="font-medium">{{ fenToYuan(pick(s, ['total_fen', 'amount_fen'])) }}</TableCell>
              <TableCell><StatusBadge :value="s.status" /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(s.created_at) }}</TableCell>
              <TableCell class="max-w-52 truncate text-muted-foreground">
                {{ pick(s, ['payout_transaction_id', 'transaction_id']) ? `${pick(s, ['payout_channel', 'channel'], '')} ${pick(s, ['payout_transaction_id', 'transaction_id'])}` : '—' }}
              </TableCell>
              <TableCell>
                <div v-if="canSettle" class="flex justify-end gap-1">
                  <Button v-if="['pending', 'draft', 'created'].includes(String(s.status))" variant="ghost" size="sm" @click="approve(s)">审核通过</Button>
                  <Button v-if="['approved', 'payable', 'settling'].includes(String(s.status))" variant="ghost" size="sm" @click="openPayout(s)">登记打款</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    </TabsContent>

    <!-- 分佣规则（referral.* 动态配置） -->
    <TabsContent value="rules" class="mt-0">
    <Card>
      <CardHeader>
        <CardTitle>分佣规则配置</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          referral.* 动态配置，改配置必填原因；也可到
          <NuxtLink to="/configs" class="text-primary underline-offset-4 hover:underline">配置中心</NuxtLink>
          查看全部配置与版本。
        </p>
      </CardHeader>
      <CardContent>
        <ConfigEditor v-if="referralGroup" :items="referralGroup.items" @saved="loadOverview" />
        <p v-else class="py-6 text-center text-sm text-muted-foreground">未加载到 referral.* 配置（可能无 config:read 权限）</p>
      </CardContent>
    </Card>
    </TabsContent>
    </Tabs>

    <Dialog v-model:open="createOpen" title="生成结算批次" desc="汇总当前可结算佣金生成批次" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label>结算周期（可选）</Label>
          <Input v-model="createForm.period" placeholder="如 2026-12，留空自动" />
        </div>
        <div class="grid gap-2">
          <Label>最低结算额（元，可选）</Label>
          <Input v-model="createForm.min_yuan" type="number" placeholder="留空用配置 referral.min_settlement_fen" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="createOpen = false">取消</Button>
        <Button :disabled="createBusy" @click="submitCreate">{{ createBusy ? '生成中…' : '生成批次' }}</Button>
      </template>
    </Dialog>

    <Dialog v-model:open="payoutOpen" title="登记打款" :desc="`批次 ${pick(payoutTarget ?? {}, ['batch_no', 'id'])} · ${fenToYuan(pick(payoutTarget ?? {}, ['total_fen', 'amount_fen']))}`" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label>打款渠道</Label>
          <Select v-model="payoutForm.channel" :options="[
            { value: 'wechat', label: '微信转账' },
            { value: 'alipay', label: '支付宝转账' },
            { value: 'bank', label: '银行转账' },
            { value: 'manual', label: '线下打款' },
          ]" />
        </div>
        <div class="grid gap-2">
          <Label>打款流水号</Label>
          <Input v-model="payoutForm.transaction_id" placeholder="渠道流水号，便于对账" />
        </div>
        <div class="grid gap-2">
          <Label required>打款原因 / 备注</Label>
          <Textarea v-model="payoutForm.reason" placeholder="必填，将记入审计日志" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="payoutOpen = false">取消</Button>
        <Button :disabled="payoutBusy" @click="submitPayout">{{ payoutBusy ? '登记中…' : '确认登记' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
