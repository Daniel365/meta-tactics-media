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
 * 网关资产（meta-tactics-gateway）：同步状态 / 资产目录 / 场景映射。
 * 网关地址走动态配置 gateway.base_url，本页只展示配置值，不写死任何地址。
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

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/gateway-assets', { silent: true })
    assets.value = toPaged(data).items
    syncInfo.value = data?.sync ?? data?.status ?? data ?? {}
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看网关资产' : (e?.message ?? '加载失败')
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
}
onMounted(load)

const syncing = ref(false)
async function sync() {
  const ok = await confirm({
    title: '从 meta-tactics-gateway 同步资产目录？',
    desc: '将拉取网关最新资产清单并更新本地目录，同步期间目录可能短暂不一致。',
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

const lastSyncAt = computed(() => pick(syncInfo.value, ['last_sync_at', 'synced_at', 'updated_at']))
const syncStatus = computed(() => pick(syncInfo.value, ['sync_status', 'status'], ''))

/* 资产类型 / 状态筛选（options 与列表展示共用同一份映射） */
const assetKind = (a: Row) => String(pick(a, ['kind', 'type', 'category'], ''))
const kindFilter = ref('all')
const statusFilter = ref('')
const kindCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const a of assets.value) counts.set(assetKind(a), (counts.get(assetKind(a)) ?? 0) + 1)
  return counts
})
/** Tabs 只列目录里实际存在的类型（未知 kind 也保留，label 回退原值） */
const kindTabs = computed(() => {
  const known = ASSET_KIND_OPTIONS.filter((o) => kindCounts.value.has(o.value))
  const unknown = [...kindCounts.value.keys()]
    .filter((k) => k && !ASSET_KIND_OPTIONS.some((o) => o.value === k))
    .map((k) => ({ label: k, value: k }))
  return [{ label: '全部', value: 'all' }, ...known, ...unknown]
})
const filteredAssets = computed(() =>
  assets.value.filter((a) =>
    (kindFilter.value === 'all' || assetKind(a) === kindFilter.value)
    && (!statusFilter.value || String(a.status ?? '') === statusFilter.value),
  ),
)
const kindSummary = computed(() =>
  kindTabs.value
    .filter((t) => t.value !== 'all')
    .map((t) => `${t.label} ${kindCounts.value.get(t.value) ?? 0}`)
    .join(' · ') || 'meta-tactics-gateway 目录',
)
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
    <PageHeader title="网关资产" desc="meta-tactics-gateway 供给目录（模型/音色/数字人）同步与场景映射；本地平台模型与环节路由在「模型中心」维护">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button variant="outline" size="sm" @click="navigateTo('/model-center')">去模型中心</Button>
        <Button size="sm" :disabled="syncing" @click="sync"><RefreshCcw />{{ syncing ? '同步中…' : '立即同步' }}</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="资产总数" :value="num(assets.length)" :hint="kindSummary" />
      <StatCard label="场景映射" :value="num(mappings.length)" hint="业务场景 → 网关资产" />
      <Card>
        <CardContent class="p-5">
          <p class="text-[13px] text-muted-foreground">同步状态</p>
          <p class="mt-1.5 flex items-center gap-2 text-lg font-semibold">
            <OptionLabel v-if="syncStatus" :options="SYNC_STATUS_OPTIONS" :value="syncStatus" badge />
            <span v-else>—</span>
          </p>
          <p class="mt-1 text-[12px] text-muted-foreground">最近同步 {{ fmtDate(lastSyncAt) }}</p>
        </CardContent>
      </Card>
      <Card>
        <CardContent class="p-5">
          <p class="text-[13px] text-muted-foreground">网关地址（gateway.base_url）</p>
          <p class="mt-1.5 break-all font-mono text-[13px] font-medium">{{ gatewayBaseUrl || '未配置' }}</p>
          <p class="mt-1 text-[12px] text-muted-foreground">
            {{ gatewayConfigured ? '来自动态配置中心' : '请到配置中心填写 gateway.base_url' }}
            · <NuxtLink to="/configs" class="text-primary underline-offset-4 hover:underline">去配置</NuxtLink>
          </p>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>资产目录</CardTitle>
          <Select
            v-model="statusFilter"
            class="w-36"
            :options="[{ value: '', label: '全部状态' }, ...ASSET_STATUS_OPTIONS]"
          />
        </div>
        <Tabs v-if="assets.length" v-model="kindFilter">
          <TabsList class="flex-wrap">
            <TabsTrigger v-for="t in kindTabs" :key="t.value" :value="t.value">
              {{ t.label }}
              <span class="text-[11px] text-muted-foreground">{{ t.value === 'all' ? assets.length : (kindCounts.get(t.value) ?? 0) }}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !assets.length" empty-text="暂无网关资产，点击「立即同步」从 meta-tactics-gateway 拉取" @retry="load" />
        <div v-if="!loading && !error && assets.length && !filteredAssets.length" class="py-8 text-center text-sm text-muted-foreground">
          当前筛选下暂无资产
        </div>
        <Table v-if="!loading && !error && filteredAssets.length">
          <TableHeader>
            <TableRow>
              <TableHead>资产</TableHead><TableHead>类型</TableHead><TableHead>来源</TableHead>
              <TableHead>倍率/档位</TableHead><TableHead>成本提示</TableHead><TableHead>基础库</TableHead>
              <TableHead>状态</TableHead><TableHead>更新时间</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="a in filteredAssets" :key="String(a.id ?? a.asset_id)">
              <TableCell>
                <p class="font-medium">{{ pick(a, ['name', 'label', 'title'], '—') }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ pick(a, ['external_id', 'asset_id', 'id']) }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="ASSET_KIND_OPTIONS" :value="assetKind(a)" badge tone="secondary" /></TableCell>
              <TableCell class="text-muted-foreground">{{ pick(a, ['source', 'provider'], 'meta-tactics-gateway') }}</TableCell>
              <TableCell>{{ a.multiplier ?? 1 }}<Badge v-if="a.flagship" variant="warning" class="ml-1">旗舰 ×2</Badge></TableCell>
              <TableCell class="text-muted-foreground">{{ a.cost_hint_fen === null || a.cost_hint_fen === undefined ? '—' : fenToYuan(a.cost_hint_fen) }}</TableCell>
              <TableCell><Badge v-if="a.basic" variant="secondary">基础库</Badge><span v-else class="text-muted-foreground">会员全库</span></TableCell>
              <TableCell><OptionLabel :options="ASSET_STATUS_OPTIONS" :value="a.status ?? 'active'" badge /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(a.updated_at ?? a.synced_at) }}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>场景映射</CardTitle>
        <p class="text-[13px] text-muted-foreground">业务场景使用哪个网关资产；修改必填原因</p>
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
