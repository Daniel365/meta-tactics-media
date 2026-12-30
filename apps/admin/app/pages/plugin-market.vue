<script setup lang="ts">
/**
 * 插件市场运营（3102，规范 §11.4/§12/§13.4）：审核队列（通过/驳回/付费专项）、
 * 举报侵权处理、版本吊销/紧急下架、付费开关与抽成配置（动态配置）、会员池与结算查看。
 * 边界：上架审核不是运行管控；管理端不管用户自用插件、不看用户配置与内容（owner 隔离）。
 * 管理员自己的插件在 /plugin-center，与本页分离。
 */
import type {
  MarketProductAdmin,
  MarketReportItem,
  MarketReviewItem,
  MarketSettlement,
} from '~/composables/usePluginMarketAdmin'

definePageMeta({ title: '插件市场运营' })

const ops = usePluginMarketAdmin()
const loading = ref(true)
const reviews = ref<MarketReviewItem[]>([])
const reviewsMessage = ref('')
const reviewStatus = ref('pending')
const reports = ref<MarketReportItem[]>([])
const reportsMessage = ref('')
const products = ref<MarketProductAdmin[]>([])
const productsMessage = ref('')
const settlements = ref<MarketSettlement>({ items: [], member_pool: null })
const configItems = ref<any[]>([])
const configMessage = ref('')
const busy = ref(false)

/* 通用处理弹窗：驳回/举报处理/下架/吊销共用，原因必填记审计 */
const dialogOpen = ref(false)
const dialogTitle = ref('')
const dialogDesc = ref('')
const dialogActionLabel = ref('确认')
const dialogReason = ref('')
const dialogError = ref('')
const dialogRun = ref<null | ((reason: string) => Promise<boolean>)>(null)

function askAction(title: string, desc: string, actionLabel: string, run: (reason: string) => Promise<boolean>) {
  dialogTitle.value = title
  dialogDesc.value = desc
  dialogActionLabel.value = actionLabel
  dialogReason.value = ''
  dialogError.value = ''
  dialogRun.value = run
  dialogOpen.value = true
}
async function confirmDialog() {
  if (!dialogRun.value || busy.value) return
  if (!dialogReason.value.trim()) {
    dialogError.value = '原因必填，会记审计并同步作者/投诉人。'
    return
  }
  busy.value = true
  dialogError.value = ''
  try {
    const ok = await dialogRun.value(dialogReason.value.trim())
    if (ok) dialogOpen.value = false
    else dialogError.value = '操作未成功，原因见提示；没有假装处理完成。'
  } finally {
    busy.value = false
  }
}

const pricingLine = (item: MarketReviewItem) => {
  const p: any = item.pricing ?? {}
  const parts: string[] = []
  if (p.mode === 'buyout') parts.push(p.points_price ? `积分买断 ${p.points_price}` : '会员单通道')
  else if (p.mode === 'per_use') parts.push(`按次 ${p.per_use_points ?? '—'} 积分`)
  else parts.push('免费')
  if (p.member_tier && p.member_tier !== 'none') parts.push(p.member_tier === 'pro' ? 'Pro 会员免费装' : '会员免费装')
  if (p.trial_days) parts.push(`试用 ${p.trial_days} 天`)
  return parts.join(' · ')
}

async function loadReviews() {
  const r = await ops.loadReviews(reviewStatus.value)
  reviews.value = r.items
  reviewsMessage.value = r.message
}
async function loadReports() {
  const r = await ops.loadReports('open')
  reports.value = r.items
  reportsMessage.value = r.message
}
async function loadProducts() {
  const r = await ops.loadProducts()
  products.value = r.items
  productsMessage.value = r.message
}
async function loadConfigs() {
  const r = await ops.loadMarketConfigs()
  configItems.value = r.items
  configMessage.value = r.message
}
async function loadAll() {
  loading.value = true
  try {
    await Promise.all([loadReviews(), loadReports(), loadProducts(), loadConfigs()])
    settlements.value = await ops.loadSettlements()
  } finally {
    loading.value = false
  }
}
onMounted(loadAll)
watch(reviewStatus, loadReviews)

async function approve(item: MarketReviewItem) {
  if (busy.value) return
  busy.value = true
  try {
    const r = await ops.approveReview(item.id)
    if (r.ok) await Promise.all([loadReviews(), loadProducts()])
  } finally {
    busy.value = false
  }
}
function reject(item: MarketReviewItem) {
  askAction(
    `驳回审核 · ${item.plugin_name}`,
    '驳回意见同步作者；权限与行为不一致、定价描述不一致、侵权素材都应驳回。',
    '确认驳回',
    async (reason) => {
      const r = await ops.rejectReview(item.id, reason)
      if (r.ok) await loadReviews()
      return r.ok
    },
  )
}
function resolveReport(item: MarketReportItem, action: string, label: string) {
  askAction(
    `${label} · ${item.plugin_name || item.plugin_id}`,
    item.reason_type === 'copyright'
      ? '侵权投诉：形式成立先临时下架通知作者，申诉期收益冻结；查实永久下架、收益冲正、已购用户退款。'
      : '举报处理结论与依据对双方明示，全部动作审计留痕。',
    label,
    async (note) => {
      const r = await ops.resolveReport(item.id, action, note)
      if (r.ok) await Promise.all([loadReports(), loadProducts()])
      return r.ok
    },
  )
}
function takedown(item: MarketProductAdmin, emergency: boolean) {
  askAction(
    `${emergency ? '紧急下架熔断' : '下架'} · ${item.name}`,
    emergency
      ? '恶意版本/严重漏洞：立即停止新装新购，已装用户停用并收到原因与数据保留说明。'
      : '停止新装新购；已购用户处置按退款规则，作者主动停更的已购买断继续可用。',
    emergency ? '确认紧急下架' : '确认下架',
    async (reason) => {
      const r = await ops.takedown(item.plugin_id, reason, emergency)
      if (r.ok) await loadProducts()
      return r.ok
    },
  )
}
async function restore(item: MarketProductAdmin) {
  if (busy.value) return
  busy.value = true
  try {
    const r = await ops.restore(item.plugin_id)
    if (r.ok) await loadProducts()
  } finally {
    busy.value = false
  }
}
function revoke(item: MarketProductAdmin, version: string) {
  askAction(
    `吊销版本 · ${item.name} v${version}`,
    '已装该版本的用户强制停用并明示原因、引导升级或卸载；误吊销可恢复。吊销动作审计留痕。',
    '确认吊销',
    async (reason) => {
      const r = await ops.revokeVersion(item.plugin_id, version, reason)
      if (r.ok) await loadProducts()
      return r.ok
    },
  )
}

const expectedConfigKeys = [
  'plugin_market_paid_enabled',
  'plugin_market_commission_rate_percent',
  'plugin_market_settlement_threshold_points',
  'plugin_member_pool_points_monthly',
  'plugin_market_refund_window_days',
]
const missingConfigKeys = computed(() =>
  expectedConfigKeys.filter((k) => !configItems.value.some((i: any) => i.key === k)),
)
</script>

<template>
  <div class="grid gap-4">
    <PageHeader
      title="插件市场运营"
      desc="上架审核、举报侵权、版本吊销与紧急下架、付费开关与抽成、会员池结算。管理端不管用户自用插件，不看用户配置与内容。"
    >
      <template #actions>
        <Badge variant="secondary">待审 {{ reviews.length }} · 待处理举报 {{ reports.length }}</Badge>
        <Button size="sm" variant="outline" :disabled="loading" @click="loadAll">
          {{ loading ? '读取中…' : '重新读取' }}
        </Button>
      </template>
    </PageHeader>

    <Card>
      <CardHeader>
        <CardTitle>市场审核队列</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          manifest 合规、权限与行为一致性、合规专项；付费插件加付费专项（定价/试用/更新收费声明、作者留痕）。
          更新新增权限、改定价模式必须复审。
        </p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div class="flex flex-wrap gap-1.5" role="group" aria-label="审核状态">
          <button
            v-for="s in [
              { key: 'pending', label: '待审核' },
              { key: 'approved', label: '已通过' },
              { key: 'rejected', label: '已驳回' },
              { key: 'all', label: '全部' },
            ]"
            :key="s.key"
            type="button"
            class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
            :class="reviewStatus === s.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
            @click="reviewStatus = s.key"
          >
            {{ s.label }}
          </button>
        </div>
        <p v-if="reviewsMessage" class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ reviewsMessage }}
        </p>
        <p v-else-if="!reviews.length" class="py-6 text-center text-[13px] text-muted-foreground">
          {{ loading ? '正在读取审核队列…' : '这个状态下没有待处理条目。' }}
        </p>
        <ul v-else class="divide-y divide-border">
          <li v-for="item in reviews" :key="item.id" class="grid gap-2 py-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[14px] font-medium">{{ item.plugin_name }}</span>
              <Badge variant="outline">{{ item.runtime_kind === 'script' ? 'L2 脚本' : 'L1 声明式' }}</Badge>
              <Badge v-if="item.paid_review" variant="warning">付费专项审核</Badge>
              <Badge variant="secondary">{{ pricingLine(item) }}</Badge>
              <span class="text-[12px] text-muted-foreground">
                作者 {{ item.author_label || '—' }} · v{{ item.version || '—' }}
                <template v-if="item.submitted_at"> · 提交 {{ item.submitted_at.slice(0, 10) }}</template>
              </span>
              <span class="ml-auto flex gap-1.5">
                <Button size="sm" :disabled="busy" @click="approve(item)">通过并上架</Button>
                <Button size="sm" variant="outline" :disabled="busy" @click="reject(item)">驳回</Button>
              </span>
            </div>
            <p v-if="item.summary" class="text-[13px] text-muted-foreground">{{ item.summary }}</p>
            <p v-if="item.permissions?.length" class="text-[12.5px] leading-relaxed text-muted-foreground">
              声明权限：{{ item.permissions.map((p) => p.label || p.reason || p.key).join('；') }}
            </p>
            <p v-if="item.review_note" class="text-[12.5px] text-muted-foreground">审核意见：{{ item.review_note }}</p>
          </li>
        </ul>
      </CardContent>
    </Card>

    <div class="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>举报与侵权处理</CardTitle>
          <p class="text-[13px] text-muted-foreground">
            通知-下架-申诉-恢复/封禁；重复侵权梯度处置。平台处置不等司法结果，结论对双方明示。
          </p>
        </CardHeader>
        <CardContent class="grid gap-3">
          <p v-if="reportsMessage" class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
            {{ reportsMessage }}
          </p>
          <p v-else-if="!reports.length" class="py-6 text-center text-[13px] text-muted-foreground">
            {{ loading ? '正在读取…' : '暂无待处理举报。' }}
          </p>
          <ul v-else class="divide-y divide-border">
            <li v-for="item in reports" :key="item.id" class="grid gap-2 py-3">
              <p class="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
                {{ item.plugin_name || item.plugin_id }}
                <Badge :variant="item.reason_type === 'copyright' ? 'warning' : 'outline'">
                  {{ item.reason_type === 'copyright' ? '侵权投诉' : '举报' }}
                </Badge>
                <span class="text-[12px] font-normal text-muted-foreground">
                  {{ item.status_label || item.status }} · {{ item.created_at?.slice(0, 10) }}
                </span>
              </p>
              <p v-if="item.detail" class="text-[12.5px] leading-relaxed text-muted-foreground">{{ item.detail }}</p>
              <p v-if="item.proof_ref" class="break-all text-[12px] text-muted-foreground">证明材料：{{ item.proof_ref }}</p>
              <div class="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" :disabled="busy" @click="resolveReport(item, 'dismiss', '驳回投诉')">驳回投诉</Button>
                <Button size="sm" variant="outline" :disabled="busy" @click="resolveReport(item, 'takedown', '临时下架')">临时下架</Button>
                <Button size="sm" variant="outline" :disabled="busy" @click="resolveReport(item, 'freeze_earnings', '冻结收益')">冻结收益</Button>
                <Button size="sm" :disabled="busy" @click="resolveReport(item, 'restore', '恢复上架')">恢复上架</Button>
              </div>
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>付费开关与抽成配置</CardTitle>
          <p class="text-[13px] text-muted-foreground">
            动态配置、改完即时生效、必填原因记审计。付费开关默认关，量到再开；关闭不影响已购授权。
            抽成调整只影响新订单。
          </p>
        </CardHeader>
        <CardContent class="grid gap-3">
          <p v-if="configMessage" class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
            {{ configMessage }}
          </p>
          <ConfigEditor v-if="configItems.length" :items="configItems" @saved="loadConfigs" />
          <p v-else-if="!configMessage" class="py-4 text-center text-[13px] text-muted-foreground">
            {{ loading ? '正在读取市场配置…' : '暂无 plugin_ 配置项。' }}
          </p>
          <p v-if="missingConfigKeys.length" class="text-[12px] leading-relaxed text-muted-foreground">
            后端尚未注册的配置键（注册后自动出现在这里）：{{ missingConfigKeys.join('、') }}。
            完整配置也可在
            <NuxtLink to="/configs" class="underline">配置中心</NuxtLink>
            维护。
          </p>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader>
        <CardTitle>已上架插件与版本处置</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          版本吊销针对恶意/漏洞版本；紧急下架熔断停止新装新购。处置后向作者与已购用户说明，误处置可恢复。
        </p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <p v-if="productsMessage" class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ productsMessage }}
        </p>
        <p v-else-if="!products.length" class="py-6 text-center text-[13px] text-muted-foreground">
          {{ loading ? '正在读取…' : '暂无已上架插件。' }}
        </p>
        <ul v-else class="divide-y divide-border">
          <li v-for="item in products" :key="item.plugin_id" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
            <div class="grid min-w-0 flex-1 gap-0.5">
              <p class="flex flex-wrap items-center gap-2 text-[13.5px] font-medium">
                {{ item.name }}
                <Badge :variant="item.listed ? 'secondary' : 'warning'">{{ item.listed ? '已上架' : '已下架' }}</Badge>
                <span class="text-[12px] font-normal text-muted-foreground">
                  作者 {{ item.author_label || '—' }} · v{{ item.version || '—' }}
                  <template v-if="item.install_count !== null && item.install_count !== undefined"> · 安装 {{ item.install_count }}</template>
                  <template v-if="item.rating_avg"> · 评分 {{ item.rating_avg.toFixed(1) }}</template>
                </span>
              </p>
              <p v-if="item.versions?.length" class="flex flex-wrap gap-1.5 text-[12px] text-muted-foreground">
                <span v-for="v in item.versions" :key="v.version" class="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5">
                  v{{ v.version }}{{ v.revoked ? ' · 已吊销' : '' }}
                  <button
                    v-if="!v.revoked"
                    type="button"
                    class="text-destructive underline"
                    :disabled="busy"
                    @click="revoke(item, v.version)"
                  >
                    吊销
                  </button>
                </span>
              </p>
            </div>
            <Button v-if="item.listed" size="sm" variant="outline" :disabled="busy" @click="takedown(item, false)">下架</Button>
            <Button v-if="item.listed" size="sm" variant="destructive" :disabled="busy" @click="takedown(item, true)">紧急下架</Button>
            <Button v-else size="sm" :disabled="busy" @click="restore(item)">恢复上架</Button>
          </li>
        </ul>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>会员池与结算</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          会员池按有效使用分配（去重活跃为主、成功调用为辅，单用户单插件封顶）；作者收益积分月结，
          退款同步冲正抽成。提现现金后排，合规定版再开。
        </p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <p v-if="settlements.message" class="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ settlements.message }}
        </p>
        <div class="grid grid-cols-2 gap-2 text-center lg:grid-cols-4">
          <div class="rounded-md border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ settlements.summary?.orders_count ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">付费订单</p>
          </div>
          <div class="rounded-md border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ settlements.summary?.points_volume ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">成交积分</p>
          </div>
          <div class="rounded-md border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ settlements.summary?.commission_points ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">平台抽成积分</p>
          </div>
          <div class="rounded-md border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ settlements.summary?.pending_settlement_points ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">待结算作者收益</p>
          </div>
        </div>
        <p v-if="settlements.member_pool" class="text-[12.5px] leading-relaxed text-muted-foreground">
          会员池（{{ settlements.member_pool.period || '本周期' }}）：池子
          {{ settlements.member_pool.pool_points_total ?? '—' }} 积分，已分配
          {{ settlements.member_pool.distributed_points ?? '—' }}，参与作者
          {{ settlements.member_pool.author_count ?? '—' }} 人。分配明细对作者透明、账本留痕可对账。
        </p>
        <ul v-if="settlements.items?.length" class="grid gap-2 text-[12.5px]">
          <li
            v-for="row in settlements.items"
            :key="row.id"
            class="flex flex-wrap items-baseline gap-x-2 border-b border-border pb-2 last:border-0"
          >
            <span class="font-medium">{{ row.author_label || '作者' }}</span>
            <span class="text-muted-foreground">
              {{ row.plugin_name || '' }} · {{ row.kind_label || '' }} · {{ row.created_at?.slice(0, 10) }} · {{ row.status || '' }}
            </span>
            <span class="ml-auto font-medium" :class="row.points < 0 ? 'text-destructive' : ''">
              {{ row.points > 0 ? '+' : '' }}{{ row.points }} 积分
            </span>
          </li>
        </ul>
        <p v-else class="text-[12.5px] text-muted-foreground">暂无结算记录。付费生态开启后逐笔对账。</p>
      </CardContent>
    </Card>

    <Dialog v-model:open="dialogOpen" :title="dialogTitle" :desc="dialogDesc">
      <div class="grid gap-3">
        <div class="grid gap-1.5">
          <Label>处理原因 *（记审计，同步相关方）</Label>
          <Textarea v-model="dialogReason" :rows="4" placeholder="写清依据：哪条规则、什么证据、处置范围" />
        </div>
        <p v-if="dialogError" class="text-[12.5px] text-destructive">{{ dialogError }}</p>
      </div>
      <template #footer>
        <Button size="sm" variant="ghost" :disabled="busy" @click="dialogOpen = false">取消</Button>
        <Button size="sm" :disabled="busy" @click="confirmDialog">
          {{ busy ? '处理中…' : dialogActionLabel }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>
