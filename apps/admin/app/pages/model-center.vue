<script setup lang="ts">
import { ChevronRight, Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import {
  ASSET_STATUS_OPTIONS, MODEL_CAPABILITY_OPTIONS, PROVIDER_ORIGIN_OPTIONS,
} from '~/utils/options'

/**
 * 模型中心（自前台 /models 迁入）：平台模型列表/启停/编辑、场景路由矩阵、
 * 供应商（本地引擎）分组同步。与「网关监控」分工：网关监控看同步/调用/成本/异常，
 * 本页是本地消费路由（各环节实际用哪个模型）。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const models = ref<any[]>([])
const groups = ref<any[]>([])
const routes = ref<any[]>([])
const aggregate = ref<any>({})
const q = ref('')
/* 网关供给（只读）：供应商 CRUD 在 3302，本页看供给 + 配场景路由 */
const gatewaySupply = ref<any[]>([])
const gatewaySupplyError = ref('')
function supplyMeta(a: any) {
  try { return typeof a.meta_json === 'string' ? JSON.parse(a.meta_json || '{}') : (a.meta ?? a.capabilities ?? {}) }
  catch { return {} }
}
const gatewayModels = computed(() => gatewaySupply.value
  .filter((a) => ['model', 'chat', 'image', 'video', 'tts', 'stt'].includes(String(a.kind ?? 'model')))
  .map((a) => ({ ...a, meta: supplyMeta(a) })))
/** 本地 mode → 来源轴（与网关 origin 同口径展示） */
const modeOrigin = (mode: string) =>
  mode === 'byok' ? 'byok' : mode === 'bridge' ? 'local_engine' : 'platform'
const kindCapability = (k: string) => k === 'text' ? 'chat' : k

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/model-center', { silent: true })
    models.value = data?.models ?? []
    groups.value = data?.groups ?? []
    routes.value = data?.routes ?? []
    aggregate.value = data?.aggregate ?? {}
    try {
      const gw = await api.get('/gateway-assets', { silent: true })
      gatewaySupply.value = gw?.items ?? gw?.assets ?? []
      gatewaySupplyError.value = ''
    } catch (e: any) {
      gatewaySupply.value = []
      gatewaySupplyError.value = e?.message ?? '网关供给读取失败'
    }
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看模型中心（需要 models:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const shown = computed(() => {
  const kw = q.value.trim().toLowerCase()
  if (!kw) return models.value
  return models.value.filter((m) =>
    [m.key, m.label, m.provider, m.mode].join(' ').toLowerCase().includes(kw))
})
const enabledCount = computed(() => models.value.filter((m) => m.enabled).length)

/* ---- 树形表格：供应商 → 实例 → 模型（多层级展开/收起） ---- */
/** 记录被收起的节点 key；默认全展开，搜索时强制展开命中路径 */
const closedNodes = ref<Set<string>>(new Set())
function isOpen(key: string) {
  if (q.value.trim()) return true
  return !closedNodes.value.has(key)
}
function toggleNode(key: string) {
  const next = new Set(closedNodes.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  closedNodes.value = next
}
function setAllOpen(prefix: string, open: boolean, keys: string[]) {
  const next = new Set([...closedNodes.value].filter((k) => !k.startsWith(prefix)))
  if (!open) for (const k of keys) next.add(k)
  closedNodes.value = next
}

/** 网关供给树：供应商（provider_name/slug）→ 实例（model_ref 的 slug 段）→ 模型 */
const gatewayTree = computed(() => {
  const suppliers = new Map<string, any>()
  for (const a of gatewayModels.value) {
    const supplierLabel = a.meta.provider_name ?? a.provider ?? '未标注供应商'
    const supplierKey = `gw:${a.meta.provider_slug ?? supplierLabel}`
    const ref = String(a.meta.model_ref ?? '')
    const instanceSlug = ref.includes('/') ? ref.split('/')[0] : ''
    const instanceLabel = instanceSlug || '默认实例'
    const instanceKey = `${supplierKey}/${instanceSlug || 'default'}`
    if (!suppliers.has(supplierKey)) {
      suppliers.set(supplierKey, {
        key: supplierKey, label: supplierLabel, origin: a.meta.origin ?? 'platform',
        instances: new Map(), count: 0, available: 0,
      })
    }
    const sup = suppliers.get(supplierKey)
    if (!sup.instances.has(instanceKey)) {
      sup.instances.set(instanceKey, { key: instanceKey, label: instanceLabel, models: [], available: 0 })
    }
    const inst = sup.instances.get(instanceKey)
    inst.models.push(a)
    sup.count += 1
    if ((a.status ?? 'available') === 'available') { sup.available += 1; inst.available += 1 }
  }
  return [...suppliers.values()].map((sup) => ({ ...sup, instances: [...sup.instances.values()] }))
})
const gatewayNodeKeys = computed(() =>
  gatewayTree.value.flatMap((sup: any) => [sup.key, ...sup.instances.map((i: any) => i.key)]))

/** 平台模型树：来源（origin）→ 实例/分组（本地引擎分组或内置/BYOK）→ 模型 */
const ORIGIN_LABEL: Record<string, string> = {
  platform: '平台供给', local_engine: '本地引擎', byok: '自带 Key',
}
const platformTree = computed(() => {
  const groupByKey = new Map(groups.value.map((g: any) => [g.key, g]))
  const origins = new Map<string, any>()
  const ensureInstance = (origin: string, instanceKey: string, instanceLabel: string, group: any = null) => {
    if (!origins.has(origin)) {
      origins.set(origin, {
        key: `pf:${origin}`, origin, label: ORIGIN_LABEL[origin] ?? origin,
        instances: new Map(), count: 0, enabled: 0,
      })
    }
    const node = origins.get(origin)
    if (!node.instances.has(instanceKey)) {
      node.instances.set(instanceKey, {
        key: instanceKey, label: instanceLabel, group, models: [], enabled: 0,
      })
    }
    return { node, inst: node.instances.get(instanceKey) }
  }
  for (const m of shown.value) {
    const origin = modeOrigin(m.mode)
    const group = m.group_key ? groupByKey.get(m.group_key) : null
    const instanceKey = group
      ? `pf:${origin}/group:${group.key}`
      : `pf:${origin}/provider:${m.provider || 'default'}`
    const instanceLabel = group ? group.label : (m.provider || ORIGIN_LABEL[origin] || origin)
    const { node, inst } = ensureInstance(origin, instanceKey, instanceLabel, group)
    inst.models.push(m)
    node.count += 1
    if (m.enabled) { node.enabled += 1; inst.enabled += 1 }
  }
  /* 无模型的本地引擎分组也保留节点（可同步/移除），搜索时不展示空组 */
  if (!q.value.trim()) {
    for (const g of groups.value) {
      ensureInstance('local_engine', `pf:local_engine/group:${g.key}`, g.label, g)
    }
  }
  const order = ['platform', 'local_engine', 'byok']
  return [...origins.values()]
    .sort((a, b) => order.indexOf(a.origin) - order.indexOf(b.origin))
    .map((node) => ({ ...node, instances: [...node.instances.values()] }))
})
const platformNodeKeys = computed(() =>
  platformTree.value.flatMap((node: any) => [node.key, ...node.instances.map((i: any) => i.key)]))

/* 启停 / 删除 */
async function toggleModel(m: any) {
  await api.put(`/model-center/models/${encodeURIComponent(m.id)}`, { enabled: !m.enabled })
  toast.success(m.enabled ? '模型已停用' : '模型已启用')
  await load()
}
async function removeModel(m: any) {
  const reason = await confirm({
    title: `删除模型「${m.label}」？`,
    desc: '被场景路由引用的模型会被后端拒绝删除，请先解除引用。',
    confirmText: '确认删除',
    danger: true,
    requireReason: true,
    reasonLabel: '删除原因',
  })
  if (!reason) return
  await api.del(`/model-center/models/${encodeURIComponent(m.id)}?reason=${encodeURIComponent(String(reason))}`)
  toast.success('模型已删除')
  await load()
}

/* 新增 / 编辑 */
const editOpen = ref(false)
const editTarget = ref<any>(null)
const editBusy = ref(false)
const form = reactive({
  key: '', label: '', mode: 'builtin', kinds: 'text', provider: '', endpoint: '',
  model_id: '', api_key: '', credit_multiplier: '1', enabled: true,
})
function openCreate() {
  editTarget.value = null
  Object.assign(form, {
    key: '', label: '', mode: 'builtin', kinds: 'text', provider: '', endpoint: '',
    model_id: '', api_key: '', credit_multiplier: '1', enabled: true,
  })
  editOpen.value = true
}
function openEdit(m: any) {
  editTarget.value = m
  Object.assign(form, {
    key: m.key, label: m.label, mode: m.mode, kinds: (m.kinds ?? []).join(','),
    provider: m.provider ?? '', endpoint: m.endpoint ?? '', model_id: m.model_id ?? '',
    api_key: '', credit_multiplier: String(m.credit_multiplier ?? 1), enabled: !!m.enabled,
  })
  editOpen.value = true
}
async function submitEdit() {
  editBusy.value = true
  try {
    const body: any = {
      key: form.key.trim(), label: form.label.trim(), mode: form.mode,
      kinds: form.kinds.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      provider: form.provider.trim(), endpoint: form.endpoint.trim(),
      model_id: form.model_id.trim(), credit_multiplier: Number(form.credit_multiplier) || 1,
      enabled: form.enabled,
    }
    if (form.api_key.trim()) body.api_key = form.api_key.trim()
    if (editTarget.value) await api.put(`/model-center/models/${encodeURIComponent(editTarget.value.id)}`, body)
    else await api.post('/model-center/models', body)
    toast.success(editTarget.value ? '模型已保存' : '模型已创建')
    editOpen.value = false
    await load()
  } finally {
    editBusy.value = false
  }
}

/* 场景路由矩阵 */
const routeDrafts = reactive<Record<string, string>>({})
watch(routes, (list) => {
  for (const r of list) routeDrafts[`${r.surface}/${r.kind}`] = r.model_key ?? ''
}, { immediate: true })
const modelOptions = computed(() => [
  { value: '', label: '（跟随默认 / 清除）' },
  ...models.value.filter((m) => m.enabled).map((m) => ({ value: m.key, label: `${m.label}（${m.key}）` })),
])
async function saveRoute(r: any) {
  const modelKey = routeDrafts[`${r.surface}/${r.kind}`] ?? ''
  await api.put('/model-center/scene-routes', { surface: r.surface, kind: r.kind, model_key: modelKey })
  toast.success(`路由 ${r.surface}/${r.kind} 已保存`)
  await load()
}

/* 供应商分组 */
async function syncGroup(g: any) {
  await api.post(`/model-center/groups/${encodeURIComponent(g.key)}/sync`, {})
  toast.success(`分组「${g.label}」已同步`)
  await load()
}
async function removeGroup(g: any) {
  const reason = await confirm({
    title: `移除分组「${g.label}」？`,
    desc: '分组与组内模型一起删除，引用它的路由会降级；重新接入引擎可恢复。',
    confirmText: '确认移除',
    danger: true,
    requireReason: true,
    reasonLabel: '移除原因',
  })
  if (!reason) return
  await api.del(`/model-center/groups/${encodeURIComponent(g.key)}?reason=${encodeURIComponent(String(reason))}`)
  toast.success('分组已移除')
  await load()
}
const attachEngine = ref('')
async function attachGroup() {
  if (!attachEngine.value.trim()) return
  await api.post('/model-center/groups', { engine: attachEngine.value.trim() })
  toast.success('引擎已接入')
  attachEngine.value = ''
  await load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="模型中心" desc="只管平台供给与场景默认路由；用户桥接/BYOK 在用户端「我的模型」，后台只看聚合">
      <template #actions>
        <Button variant="outline" size="sm" @click="navigateTo('/gateway-assets')">去网关监控</Button>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新增模型</Button>
      </template>
    </PageHeader>

    <div class="rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
      分工：「网关监控」看网关同步状态、调用量、内部成本与异常（音色/数字人目录分别在音色中心/数字人中心）；本页管平台模型清单与各创作环节默认模型。用户自己的桥接/BYOK 模型挂本人账号，在 3100「我的模型/插件中心」维护，后台不看行级明细、不替用户开关。
    </div>

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="平台模型" :value="models.length" :hint="`已启用 ${enabledCount}`" />
      <StatCard label="用户桥接（聚合）" :value="aggregate.bridge_groups ?? 0" :hint="`${aggregate.bridge_models ?? 0} 个模型 · ${aggregate.bridge_users ?? 0} 位用户`" />
      <StatCard label="用户 BYOK（聚合）" :value="aggregate.byok_instances ?? 0" :hint="`${aggregate.byok_models ?? 0} 个模型 · ${aggregate.byok_users ?? 0} 位用户`" />
      <StatCard label="场景路由" :value="routes.length" hint="环节 × 类别 → 模型" />
    </div>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>网关供给（只读）</CardTitle>
            <p class="pt-1 text-[13px] text-muted-foreground">
              按供应商 → 实例 → 模型树形展示；维护在网关后台 3302「供给管理」，
              场景用哪个模型在下方场景路由矩阵绑定。引用已失效的资产会标状态，不静默消失。
            </p>
          </div>
          <div v-if="gatewayModels.length" class="flex gap-1">
            <Button variant="ghost" size="sm" @click="setAllOpen('gw:', true, gatewayNodeKeys)">展开全部</Button>
            <Button variant="ghost" size="sm" @click="setAllOpen('gw:', false, gatewayNodeKeys)">收起全部</Button>
          </div>
        </div>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <p v-if="gatewaySupplyError" class="px-4 py-4 text-[13px] text-muted-foreground">{{ gatewaySupplyError }}</p>
        <div v-else-if="!gatewayModels.length" class="py-6 text-center text-sm text-muted-foreground">
          暂无网关模型供给：在 3302 添加供应商并勾选模型后，到「网关监控」同步。
        </div>
        <Table v-else>
          <TableHeader>
            <TableRow>
              <TableHead>供应商 / 实例 / 模型</TableHead><TableHead>来源</TableHead>
              <TableHead>类型</TableHead><TableHead>倍率</TableHead><TableHead>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <template v-for="sup in gatewayTree" :key="sup.key">
              <TableRow class="cursor-pointer bg-muted/40 font-medium hover:bg-muted/60" @click="toggleNode(sup.key)">
                <TableCell>
                  <span class="flex items-center gap-1.5">
                    <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(sup.key) && 'rotate-90'" />
                    {{ sup.label }}
                    <Badge variant="secondary">供应商</Badge>
                    <span class="text-[12px] font-normal text-muted-foreground">{{ sup.instances.length }} 个实例 · {{ sup.count }} 个模型</span>
                  </span>
                </TableCell>
                <TableCell><OptionLabel :options="PROVIDER_ORIGIN_OPTIONS" :value="sup.origin" badge /></TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell class="text-muted-foreground">可用 {{ sup.available }}/{{ sup.count }}</TableCell>
              </TableRow>
              <template v-if="isOpen(sup.key)">
                <template v-for="inst in sup.instances" :key="inst.key">
                  <TableRow class="cursor-pointer hover:bg-muted/40" @click="toggleNode(inst.key)">
                    <TableCell>
                      <span class="flex items-center gap-1.5 pl-7">
                        <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(inst.key) && 'rotate-90'" />
                        <span class="font-mono text-[13px]">{{ inst.label }}</span>
                        <Badge variant="outline">实例</Badge>
                        <span class="text-[12px] text-muted-foreground">{{ inst.models.length }} 个模型</span>
                      </span>
                    </TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-muted-foreground">可用 {{ inst.available }}/{{ inst.models.length }}</TableCell>
                  </TableRow>
                  <template v-if="isOpen(inst.key)">
                    <TableRow v-for="a in inst.models" :key="String(a.id ?? a.external_id)">
                      <TableCell>
                        <div class="pl-14">
                          <p class="font-medium">{{ a.name ?? a.external_id }}</p>
                          <p class="font-mono text-[11px] text-muted-foreground">{{ a.meta.model_ref ?? a.external_id }}</p>
                        </div>
                      </TableCell>
                      <TableCell><OptionLabel :options="PROVIDER_ORIGIN_OPTIONS" :value="a.meta.origin ?? 'platform'" badge /></TableCell>
                      <TableCell><OptionLabel :options="MODEL_CAPABILITY_OPTIONS" :value="a.meta.capability ?? a.kind" badge tone="secondary" /></TableCell>
                      <TableCell>×{{ a.multiplier ?? 1 }}</TableCell>
                      <TableCell><OptionLabel :options="ASSET_STATUS_OPTIONS" :value="a.status ?? 'available'" badge /></TableCell>
                    </TableRow>
                  </template>
                </template>
              </template>
            </template>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>平台模型</CardTitle>
            <p class="pt-1 text-[13px] text-muted-foreground">仅平台供给行；用户模型不在此列出。</p>
          </div>
          <div class="flex gap-1">
            <Button variant="ghost" size="sm" @click="setAllOpen('pf:', true, platformNodeKeys)">展开全部</Button>
            <Button variant="ghost" size="sm" @click="setAllOpen('pf:', false, platformNodeKeys)">收起全部</Button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <SearchBox v-model="q" class="max-w-sm flex-1" placeholder="按名称 / key / 供应商搜索" />
        </div>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !platformTree.length" empty-text="暂无平台模型" @retry="load" />
        <Table v-if="!loading && !error && platformTree.length">
          <TableHeader>
            <TableRow>
              <TableHead>来源 / 实例 / 模型</TableHead><TableHead>类别</TableHead>
              <TableHead>供应商</TableHead><TableHead>倍率</TableHead><TableHead>启用</TableHead>
              <TableHead>更新</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <template v-for="node in platformTree" :key="node.key">
              <TableRow class="cursor-pointer bg-muted/40 font-medium hover:bg-muted/60" @click="toggleNode(node.key)">
                <TableCell>
                  <span class="flex items-center gap-1.5">
                    <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(node.key) && 'rotate-90'" />
                    {{ node.label }}
                    <Badge variant="secondary">来源</Badge>
                    <span class="text-[12px] font-normal text-muted-foreground">{{ node.instances.length }} 个实例 · {{ node.count }} 个模型</span>
                  </span>
                </TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell class="text-muted-foreground">{{ node.enabled }}/{{ node.count }}</TableCell>
                <TableCell class="text-muted-foreground">—</TableCell>
                <TableCell />
              </TableRow>
              <template v-if="isOpen(node.key)">
                <template v-for="inst in node.instances" :key="inst.key">
                  <TableRow class="cursor-pointer hover:bg-muted/40" @click="toggleNode(inst.key)">
                    <TableCell>
                      <span class="flex items-center gap-1.5 pl-7">
                        <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(inst.key) && 'rotate-90'" />
                        {{ inst.label }}
                        <Badge variant="outline">{{ inst.group ? '分组' : '实例' }}</Badge>
                        <span class="text-[12px] text-muted-foreground">
                          {{ inst.models.length }} 个模型<template v-if="inst.group"> · 引擎{{ inst.group.installed ? `已安装 ${inst.group.version ?? ''}` : '未安装' }}</template>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-muted-foreground">{{ inst.group?.provider || '—' }}</TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-muted-foreground">{{ inst.enabled }}/{{ inst.models.length }}</TableCell>
                    <TableCell class="text-muted-foreground">—</TableCell>
                    <TableCell class="text-right whitespace-nowrap" @click.stop>
                    </TableCell>
                  </TableRow>
                  <template v-if="isOpen(inst.key)">
                    <TableRow v-for="m in inst.models" :key="m.id">
                      <TableCell>
                        <div class="pl-14">
                          <p class="font-medium">{{ m.label }} <Badge v-if="m.builtin" variant="secondary">内置</Badge></p>
                          <p class="font-mono text-[11px] text-muted-foreground">{{ m.key }}<span v-if="m.secret_hint"> · 密钥 …{{ m.secret_hint }}</span></p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <OptionLabel v-for="k in (m.kinds ?? [])" :key="k" :options="MODEL_CAPABILITY_OPTIONS" :value="kindCapability(k)" badge tone="secondary" class="mr-1" />
                      </TableCell>
                      <TableCell class="text-muted-foreground">{{ m.provider || '—' }}</TableCell>
                      <TableCell>×{{ m.credit_multiplier ?? 1 }}</TableCell>
                      <TableCell><Switch :model-value="!!m.enabled" @update:model-value="toggleModel(m)" /></TableCell>
                      <TableCell class="text-muted-foreground">{{ fmtDate(m.updated_at) }}</TableCell>
                      <TableCell class="text-right whitespace-nowrap">
                        <Button variant="ghost" size="sm" @click="openEdit(m)">编辑</Button>
                        <Button variant="ghost" size="sm" @click="removeModel(m)">删除</Button>
                      </TableCell>
                    </TableRow>
                    <TableRow v-if="!inst.models.length">
                      <TableCell colspan="7"><p class="pl-14 text-[13px] text-muted-foreground">组内暂无模型，点「同步」拉取引擎目录。</p></TableCell>
                    </TableRow>
                  </template>
                </template>
              </template>
            </template>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>场景路由矩阵</CardTitle>
        <p class="text-[13px] text-muted-foreground">每个创作环节 × 模型类别实际使用哪个模型；清空则跟随默认。</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <div v-if="!routes.length" class="py-8 text-center text-sm text-muted-foreground">暂无场景路由（全部跟随默认模型）</div>
        <Table v-else>
          <TableHeader>
            <TableRow><TableHead>环节</TableHead><TableHead>类别</TableHead><TableHead>当前模型</TableHead><TableHead class="text-right">操作</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="r in routes" :key="`${r.surface}/${r.kind}`">
              <TableCell class="font-medium">{{ r.label ?? r.surface }} <span class="font-mono text-[11px] text-muted-foreground">{{ r.surface }}</span><Badge v-if="r.inherited" variant="secondary" class="ml-1">继承</Badge><Badge v-if="r.degraded" variant="warning" class="ml-1">已降级</Badge></TableCell>
              <TableCell>{{ r.kind }}</TableCell>
              <TableCell class="min-w-56">
                <Select v-model="routeDrafts[`${r.surface}/${r.kind}`]" :options="modelOptions" />
              </TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="saveRoute(r)">保存</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="editOpen" :title="editTarget ? `编辑模型 · ${editTarget.label}` : '新增模型'" class="max-w-lg">
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="grid gap-1.5"><Label>Key</Label><Input v-model="form.key" placeholder="唯一标识" /></div>
        <div class="grid gap-1.5"><Label>展示名</Label><Input v-model="form.label" /></div>
        <div class="grid gap-1.5">
          <Label>来源</Label>
          <Select v-model="form.mode" :options="[{ value: 'builtin', label: '平台内置' }]" />
        </div>
        <div class="grid gap-1.5"><Label>类别（逗号分隔）</Label><Input v-model="form.kinds" placeholder="text,image,video" /></div>
        <div class="grid gap-1.5"><Label>供应商</Label><Input v-model="form.provider" /></div>
        <div class="grid gap-1.5"><Label>模型 ID</Label><Input v-model="form.model_id" /></div>
        <div class="grid gap-1.5 sm:col-span-2"><Label>接口地址</Label><Input v-model="form.endpoint" placeholder="https://…" /></div>
        <div class="grid gap-1.5"><Label>扣分倍率</Label><Input v-model="form.credit_multiplier" type="number" step="0.5" min="0" /></div>
        <label class="flex items-center gap-2 text-[13px]"><Switch v-model="form.enabled" />启用</label>
      </div>
      <template #footer>
        <Button variant="outline" @click="editOpen = false">取消</Button>
        <Button :disabled="editBusy || !form.key.trim() || !form.label.trim()" @click="submitEdit">{{ editBusy ? '保存中…' : '保存' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
