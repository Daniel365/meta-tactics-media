<script setup lang="ts">
import { RefreshCw, RefreshCcw } from 'lucide-vue-next'
import { fenToYuan, fmtDate, num, pick, toPaged } from '~/utils/format'
import {
  ASSET_KIND_OPTIONS,
  ASSET_STATUS_OPTIONS,
  SCENE_ASSET_KIND_OPTIONS,
  SCENE_KIND_ASSET_KINDS,
  SYNC_STATUS_OPTIONS,
  optionLabel,
} from '~/utils/options'
import type { ConfigGroup, Row } from '~/types/admin'

/**
 * 网关监控（原「网关资产」页）：只看数据，不再列资产目录。
 * 资产本体分到模型中心 / 音色中心 / 数字人中心；本页看
 * 同步状态（各目录端点）、调用量与内部成本（cost-comparison）、
 * 异常资产（stale/维护/下线）、场景映射（业务场景用哪个资产）。
 * 网关地址走动态配置 gateway.base_url，本页只展示配置值，不写死地址。
 * 成本接口需 dashboard:read，无权限时该区明示、不拖垮整页。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const assets = ref<Row[]>([])
const syncInfo = ref<Row>({})
const mappings = ref<Row[]>([])
const gatewayBaseUrl = ref('')
const gatewayConfigured = ref(false)

type Range = '7d' | '30d'
const range = ref<Range>('7d')
const cost = ref<Row | null>(null)
const costError = ref('')
const costLoading = ref(false)

function rangeDates(r: Range) {
  const to = new Date()
  const from = new Date(to.getTime() - (r === '7d' ? 6 : 29) * 864e5)
  const fmt = (d: Date) => d.toISOString().slice(0, 10)
  return { from: fmt(from), to: fmt(to) }
}

async function loadCost() {
  costLoading.value = true
  costError.value = ''
  try {
    const { from, to } = rangeDates(range.value)
    cost.value = await api.get(`/cost-comparison?from=${from}&to=${to}`, { silent: true })
  } catch (e: any) {
    cost.value = null
    costError.value = e?.status === 403 ? '无权限查看调用与成本（需要 dashboard:read）' : (e?.message ?? '调用与成本加载失败')
  } finally {
    costLoading.value = false
  }
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/gateway-assets', { silent: true })
    assets.value = toPaged(data).items
    syncInfo.value = data?.sync ?? data?.status ?? data ?? {}
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看网关监控' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
  try {
    const data = await api.get('/gateway-assets/mappings', { silent: true })
    mappings.value = toPaged(data).items.length ? toPaged(data).items : (data?.mappings ?? [])
  } catch {
    mappings.value = []
  }
  // 网关地址只读展示动态配置 gateway.base_url（无 config:read 权限时静默）
  try {
    const data = await api.get('/configs', { silent: true })
    const groups: ConfigGroup[] = data?.groups ?? []
    const item = groups.flatMap((g) => g.items).find((i) => i.key === 'gateway.base_url')
    gatewayBaseUrl.value = item ? String(item.value ?? '') : ''
    gatewayConfigured.value = !!item?.configured
  } catch {
    gatewayBaseUrl.value = ''
    gatewayConfigured.value = false
  }
  void loadCost()
}
onMounted(load)

watch(range, () => void loadCost())

const syncing = ref(false)
async function sync() {
  const ok = await confirm({
    title: '从 meta-tactics-gateway 同步资产目录？',
    desc: '将拉取网关最新模型 / 音色 / 数字人清单并更新本地目录，同步期间目录可能短暂不一致。',
    confirmText: '开始同步',
  })
  if (!ok) return
  syncing.value = true
  try {
    const res = await api.post('/gateway-assets/sync', {})
    toast.success(res?.message ?? '同步已完成', res?.synced !== undefined ? `共同步 ${res.synced} 项资产` : undefined)
    load()
  } finally {
    syncing.value = false
  }
}

/* 场景映射编辑 */
const mapOpen = ref(false)
const mapTarget = ref<Row | null>(null)
const mapBusy = ref(false)
const mapForm = reactive({ asset_id: '', tier_coefficient: '' })
function openMapping(row: Row) {
  mapTarget.value = row
  Object.assign(mapForm, {
    asset_id: String(pick(row, ['default_external_id', 'asset_id', 'gateway_asset_id', 'target_id'])),
    tier_coefficient: row.tier_coefficient === null || row.tier_coefficient === undefined ? '' : String(row.tier_coefficient),
  })
  mapOpen.value = true
}
async function submitMapping() {
  if (!mapTarget.value) return
  const scene = String(pick(mapTarget.value, ['scene', 'scene_key', 'key']))
  const reason = await confirm({
    title: `更新场景映射「${scene}」？`,
    desc: `映射到资产 ${mapForm.asset_id || '（清空）'}，保存后该场景将使用新资产。`,
    confirmText: '确认保存',
    requireReason: true,
    reasonLabel: '修改原因',
  })
  if (!reason) return
  mapBusy.value = true
  try {
    await api.put(`/gateway-assets/mappings/${encodeURIComponent(scene)}`, {
      default_external_id: mapForm.asset_id.trim() || null,
      tier_coefficient: mapForm.tier_coefficient.trim() === '' ? null : Number(mapForm.tier_coefficient),
      reason,
    })
    toast.success('场景映射已保存')
    mapOpen.value = false
    load()
  } finally {
    mapBusy.value = false
  }
}

/* ------------------------------ 监控派生 ------------------------------ */

const lastSyncAt = computed(() => pick(syncInfo.value, ['last_sync_at', 'synced_at', 'updated_at']))
const syncStatus = computed(() => pick(syncInfo.value, ['sync_status', 'status'], ''))
const syncEndpoints = computed<Row[]>(() => (Array.isArray(syncInfo.value?.endpoints) ? syncInfo.value.endpoints : []))
const syncErrorCount = computed(() => syncEndpoints.value.filter((e) => e.last_status === 'error').length)

const assetKind = (a: Row) => String(pick(a, ['kind', 'type', 'category'], ''))
const kindCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const a of assets.value) counts.set(assetKind(a), (counts.get(assetKind(a)) ?? 0) + 1)
  return counts
})
/** 资产构成：只给计数与去向，目录本体在各中心看 */
const KIND_HOME: Record<string, { path: string; home: string }> = {
  model: { path: '/model-center', home: '模型中心' },
  chat: { path: '/model-center', home: '模型中心' },
  image: { path: '/model-center', home: '模型中心' },
  video: { path: '/model-center', home: '模型中心' },
  tts: { path: '/voice-center', home: '音色中心' },
  stt: { path: '/model-center', home: '模型中心' },
  voice: { path: '/voice-center', home: '音色中心' },
  digital_human: { path: '/digital-human-center', home: '数字人中心' },
}
const kindSummary = computed(() =>
  [...kindCounts.value.entries()]
    .filter(([k]) => k)
    .map(([kind, count]) => ({
      kind,
      count,
      label: optionLabel(ASSET_KIND_OPTIONS, kind),
      home: KIND_HOME[kind]?.home ?? '',
      path: KIND_HOME[kind]?.path ?? '',
      abnormal: assets.value.filter((a) => assetKind(a) === kind && !['available', 'active'].includes(String(a.status ?? ''))).length,
    }))
    .sort((a, b) => b.count - a.count),
)

/** 异常资产：已失效 / 维护中 / 已下线，逐个列出并指到所属中心 */
const abnormalAssets = computed(() =>
  assets.value.filter((a) => !['available', 'active'].includes(String(a.status ?? ''))),
)
const abnormalCount = computed(() => abnormalAssets.value.length + syncErrorCount.value)
const unmappedCount = computed(() =>
  mappings.value.filter((m) => !pick(m, ['default_external_id', 'asset_id', 'gateway_asset_id'])).length,
)

/* 调用与成本（cost-comparison：totals / days / by_asset_kind，成本 null = 未配置或拉取失败） */
const costTotals = computed<Row>(() => cost.value?.totals ?? {})
const costDays = computed<Row[]>(() => (Array.isArray(cost.value?.days) ? [...cost.value.days].reverse() : []))
const costByKind = computed<Row[]>(() => (Array.isArray(cost.value?.by_asset_kind) ? cost.value.by_asset_kind : []))
const costShare = (fen: unknown) => {
  const total = Number(costTotals.value?.cost_fen ?? 0)
  const v = Number(fen ?? 0)
  if (!total || !v) return '—'
  return `${((v / total) * 100).toFixed(1)}%`
}
const ratioText = (v: unknown) => (v === null || v === undefined ? '—' : `${(Number(v) * 100).toFixed(1)}%`)

/** 场景映射可选资产：按场景大类收窄到兼容 kind，label 带类型映射 */
const mappingAssetOptions = computed(() => {
  const sceneKind = String(pick(mapTarget.value ?? {}, ['asset_kind'], 'model'))
  const allowed = SCENE_KIND_ASSET_KINDS[sceneKind]
  const pool = allowed ? assets.value.filter((a) => allowed.includes(assetKind(a))) : assets.value
  return [
    { value: '', label: '（不映射 / 清空）' },
    ...pool.map((a) => ({
      value: String(pick(a, ['external_id', 'asset_id', 'id'])),
      label: `${pick(a, ['name', 'label', 'title'], String(pick(a, ['external_id', 'asset_id', 'id'])))} · ${optionLabel(ASSET_KIND_OPTIONS, assetKind(a))}（${pick(a, ['external_id', 'asset_id', 'id'])}）`,
    })),
  ]
})
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="网关监控" desc="meta-tactics-gateway 数据面：同步状态、调用量、内部成本与异常；资产目录在模型 / 音色 / 数字人中心">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button variant="outline" size="sm" @click="navigateTo('/digital-human-center')">数字人中心</Button>
        <Button size="sm" :disabled="syncing" @click="sync"><RefreshCcw />{{ syncing ? '同步中…' : '立即同步' }}</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Card>
        <CardContent class="p-5">
          <p class="text-[13px] text-muted-foreground">同步状态</p>
          <p class="mt-1.5 flex items-center gap-2 text-lg font-semibold">
            <OptionLabel v-if="syncStatus" :options="SYNC_STATUS_OPTIONS" :value="syncStatus" badge />
            <span v-else>—</span>
          </p>
          <p class="mt-1 text-[12px] text-muted-foreground">最近同步 {{ fmtDate(lastSyncAt) }} · {{ syncEndpoints.length }} 个目录端点</p>
        </CardContent>
      </Card>
      <StatCard
        :label="range === '7d' ? '近 7 天调用' : '近 30 天调用'"
        :value="costError ? '—' : num(costTotals.calls)"
        :hint="costError || (cost?.status === 'ok' ? '网关 internal 口径' : (cost?.message ?? '成本接口未返回'))"
      />
      <StatCard
        :label="range === '7d' ? '近 7 天内部成本' : '近 30 天内部成本'"
        :value="costError ? '—' : fenToYuan(costTotals.cost_fen)"
        :hint="`同期收入 ${fenToYuan(costTotals.revenue_fen)} · 成本占比 ${ratioText(costTotals.cost_ratio)}`"
      />
      <StatCard
        label="异常"
        :value="num(abnormalCount)"
        :hint="`同步端点异常 ${syncErrorCount} · 异常资产 ${abnormalAssets.length} · 未映射场景 ${unmappedCount}`"
      />
    </div>

    <div class="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>同步监控</CardTitle>
          <p class="text-[13px] text-muted-foreground">各目录端点的检查 / 同步时间与最近错误；消失资产标已失效不删除</p>
        </CardHeader>
        <CardContent class="p-0 pb-2">
          <DataState :loading="loading" :error="error" :empty="!loading && !error && !syncEndpoints.length" empty-text="暂无同步记录，点击「立即同步」从 meta-tactics-gateway 拉取" @retry="load" />
          <Table v-if="!loading && !error && syncEndpoints.length">
            <TableHeader>
              <TableRow>
                <TableHead>端点</TableHead><TableHead>条目</TableHead><TableHead>状态</TableHead>
                <TableHead>最近同步</TableHead><TableHead>最近检查</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="e in syncEndpoints" :key="String(e.endpoint)">
                <TableCell>
                  <p class="font-mono text-[12px]">{{ e.endpoint }}</p>
                  <p v-if="e.last_error" class="max-w-64 truncate text-[12px] text-destructive" :title="String(e.last_error)">{{ e.last_error }}</p>
                  <p v-else-if="e.version" class="font-mono text-[11px] text-muted-foreground">版本 {{ e.version }}</p>
                </TableCell>
                <TableCell>{{ num(e.item_count) }}</TableCell>
                <TableCell>
                  <Badge :variant="e.last_status === 'error' ? 'destructive' : 'success'">
                    {{ e.last_status === 'error' ? '异常' : '正常' }}
                  </Badge>
                </TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(e.last_synced_at) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(e.last_checked_at) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>资产构成</CardTitle>
          <p class="text-[13px] text-muted-foreground">本地目录计数与异常数；资产本体到对应中心看，本页不列目录</p>
        </CardHeader>
        <CardContent class="p-0 pb-2">
          <DataState :loading="loading" :error="error" :empty="!loading && !error && !assets.length" empty-text="暂无网关资产，点击「立即同步」拉取" @retry="load" />
          <Table v-if="!loading && !error && kindSummary.length">
            <TableHeader>
              <TableRow>
                <TableHead>类型</TableHead><TableHead>数量</TableHead><TableHead>异常</TableHead><TableHead class="text-right">去向</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="k in kindSummary" :key="k.kind">
                <TableCell><OptionLabel :options="ASSET_KIND_OPTIONS" :value="k.kind" badge tone="secondary" /></TableCell>
                <TableCell>{{ num(k.count) }}</TableCell>
                <TableCell>
                  <Badge v-if="k.abnormal" variant="warning">{{ k.abnormal }} 项</Badge>
                  <span v-else class="text-muted-foreground">无</span>
                </TableCell>
                <TableCell class="text-right">
                  <Button v-if="k.path" variant="ghost" size="sm" @click="navigateTo(k.path)">{{ k.home }}</Button>
                  <span v-else class="text-muted-foreground">—</span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <p class="px-4 pt-2 text-[12px] text-muted-foreground">
            网关地址（gateway.base_url）：<span class="break-all font-mono">{{ gatewayBaseUrl || '未配置' }}</span>
            {{ gatewayConfigured ? '· 来自动态配置中心' : '· 请到配置中心填写' }}
            · <NuxtLink to="/configs" class="text-primary underline-offset-4 hover:underline">去配置</NuxtLink>
          </p>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>调用与成本</CardTitle>
            <p class="pt-1 text-[13px] text-muted-foreground">
              内部调用网关免费，成本为网关 internal 口径，仅作运营对照；收入为订单实付减退款。
            </p>
          </div>
          <Tabs v-model="range">
            <TabsList>
              <TabsTrigger value="7d">近 7 天</TabsTrigger>
              <TabsTrigger value="30d">近 30 天</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>
      <CardContent class="grid gap-5">
        <div v-if="costError" class="rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">{{ costError }}</div>
        <template v-else>
          <div v-if="cost && cost.status !== 'ok'" class="rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
            {{ cost.message }}（成本列为 —，不谎报 0 成本）
          </div>
          <div class="grid gap-5 xl:grid-cols-2">
            <div>
              <p class="pb-2 text-[13px] font-medium">按资产类型</p>
              <div v-if="!costByKind.length" class="py-6 text-center text-sm text-muted-foreground">
                {{ costLoading ? '加载中…' : '该周期暂无调用记录' }}
              </div>
              <Table v-else>
                <TableHeader>
                  <TableRow><TableHead>类型</TableHead><TableHead>调用</TableHead><TableHead>内部成本</TableHead><TableHead>成本占比</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-for="k in costByKind" :key="String(k.asset_kind)">
                    <TableCell><OptionLabel :options="ASSET_KIND_OPTIONS" :value="k.asset_kind" badge tone="secondary" /></TableCell>
                    <TableCell>{{ num(k.calls) }}</TableCell>
                    <TableCell>{{ fenToYuan(k.cost_fen) }}</TableCell>
                    <TableCell class="text-muted-foreground">{{ costShare(k.cost_fen) }}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
            <div>
              <p class="pb-2 text-[13px] font-medium">按日（最近在前）</p>
              <div v-if="!costDays.length" class="py-6 text-center text-sm text-muted-foreground">
                {{ costLoading ? '加载中…' : '暂无按日数据' }}
              </div>
              <div v-else class="max-h-80 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>日期</TableHead><TableHead>调用</TableHead><TableHead>内部成本</TableHead><TableHead>收入</TableHead><TableHead>毛利</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow v-for="d in costDays" :key="String(d.date)">
                      <TableCell class="font-mono text-[12px]">{{ d.date }}</TableCell>
                      <TableCell>{{ num(d.calls) }}</TableCell>
                      <TableCell>{{ fenToYuan(d.cost_fen) }}</TableCell>
                      <TableCell>{{ fenToYuan(d.revenue_fen) }}</TableCell>
                      <TableCell>{{ fenToYuan(d.gross_profit_fen) }}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </template>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>异常资产</CardTitle>
        <p class="text-[13px] text-muted-foreground">已失效（网关目录消失）/ 维护中 / 已下线的资产；处理在网关侧或对应中心</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <div v-if="!loading && !error && !abnormalAssets.length" class="py-8 text-center text-sm text-muted-foreground">
          无异常资产，目录全部可用
        </div>
        <Table v-else-if="!loading && !error">
          <TableHeader>
            <TableRow>
              <TableHead>资产</TableHead><TableHead>类型</TableHead><TableHead>状态</TableHead>
              <TableHead>失效时间</TableHead><TableHead>同步时间</TableHead><TableHead class="text-right">去向</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="a in abnormalAssets" :key="String(a.id ?? a.external_id)">
              <TableCell>
                <p class="font-medium">{{ pick(a, ['name', 'label', 'title'], '—') }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ pick(a, ['external_id', 'asset_id', 'id']) }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="ASSET_KIND_OPTIONS" :value="assetKind(a)" badge tone="secondary" /></TableCell>
              <TableCell><OptionLabel :options="ASSET_STATUS_OPTIONS" :value="a.status" badge /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(a.stale_since) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(a.synced_at ?? a.updated_at) }}</TableCell>
              <TableCell class="text-right">
                <Button v-if="KIND_HOME[assetKind(a)]" variant="ghost" size="sm" @click="navigateTo(KIND_HOME[assetKind(a)].path)">
                  {{ KIND_HOME[assetKind(a)].home }}
                </Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>场景映射</CardTitle>
        <p class="text-[13px] text-muted-foreground">业务场景使用哪个网关资产；修改必填原因{{ unmappedCount ? ` · ${unmappedCount} 个场景未映射` : '' }}</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <div v-if="!mappings.length" class="py-8 text-center text-sm text-muted-foreground">暂无场景映射</div>
        <Table v-else>
          <TableHeader>
            <TableRow>
              <TableHead>场景</TableHead><TableHead>资产类型</TableHead><TableHead>映射资产</TableHead><TableHead>档位系数</TableHead>
              <TableHead>更新时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="m in mappings" :key="String(pick(m, ['scene', 'scene_key', 'key', 'id']))">
              <TableCell>
                <p class="font-medium">{{ pick(m, ['scene_label', 'label', 'name'], pick(m, ['scene', 'scene_key', 'key'])) }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ pick(m, ['scene', 'scene_key', 'key']) }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="SCENE_ASSET_KIND_OPTIONS" :value="m.asset_kind" badge tone="secondary" /></TableCell>
              <TableCell>
                <span v-if="pick(m, ['default_external_id', 'asset_id', 'gateway_asset_id'])" class="font-mono text-[12px]">
                  {{ pick(m, ['default_external_id', 'asset_id', 'gateway_asset_id']) }}
                </span>
                <Badge v-else variant="warning">未映射</Badge>
              </TableCell>
              <TableCell>
                ×{{ m.effective_tier_coefficient ?? 1 }}
                <span class="text-[11px] text-muted-foreground">{{ m.tier_coefficient === null || m.tier_coefficient === undefined ? '（按倍率推导）' : '（后台覆盖）' }}</span>
                <Badge v-if="m.flagship" variant="warning" class="ml-1">旗舰</Badge>
              </TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(m.updated_at) }}</TableCell>
              <TableCell class="text-right">
                <Button variant="ghost" size="sm" @click="openMapping(m)">编辑映射</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="mapOpen" :title="`场景映射 · ${pick(mapTarget ?? {}, ['scene_label', 'scene', 'scene_key'])}`" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label>映射资产</Label>
          <Select v-model="mapForm.asset_id" :options="mappingAssetOptions" />
          <p v-if="!assets.length" class="text-[12px] text-muted-foreground">资产目录为空，请先同步 meta-tactics-gateway 资产。</p>
        </div>
        <div class="grid gap-2">
          <Label>档位系数（留空 = 按模型倍率推导，旗舰默认 ×2）</Label>
          <Input v-model="mapForm.tier_coefficient" type="number" step="0.5" min="0" max="10" placeholder="自动推导" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="mapOpen = false">取消</Button>
        <Button :disabled="mapBusy" @click="submitMapping">{{ mapBusy ? '保存中…' : '保存映射' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
