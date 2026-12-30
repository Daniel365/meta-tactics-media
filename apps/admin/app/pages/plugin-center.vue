<script setup lang="ts">
import { BookOpen, ChevronDown, PlugZap, Puzzle, Radio, Send } from 'lucide-vue-next'
import {
  PLUGIN_STATE_LABEL,
  pluginConfigInitial,
  toAdminPluginView,
  type AdminPluginProbe,
  type AdminPluginView,
  type PluginPriceType,
  type PluginState,
} from '~/components/plugin-core/model'

/**
 * 我的插件（管理员独立插件中心，2026-12-24 定版 + 2026-12-30 插件中心规范 P0）：
 * 管理员拥有自己的一套插件/本地引擎/模型展示，与用户端 3100 不互通，
 * 不绑定普通用户账号。owner 由后端按管理员登录态推导（owner_type='admin'），
 * 前端不传 owner、不出现绑定账号 UI；管理端不管用户插件。
 *
 * 与用户端同规范同标识：四徽标状态（未安装/未启用/未就绪带下一步/就绪）、
 * 免费/积分/会员标识（pricing 派生）、列表搜索+分类+状态+价格筛选、
 * 详情五层（状态一句话→主操作→常用配置→高级折叠→记录）、
 * 授权拨动即时生效与配置表单保存生效区分、配置只在详情一处改。
 * 规范层组件在 components/plugin-core/（宿主适配），派生逻辑用共享包
 * meta-plugin-core；知识连接器只进用户端、运维插件在 /plugins，
 * 两者都不进本页（后端既有过滤口径）。
 *
 * 接口契约（/admin/plugin-center*，后端改 owner 作用域）：
 *   GET  /plugin-center → { owner, can_write, plugins, engines }
 *   POST /plugin-center/plugins/:id/toggle { enabled }        （即时生效）
 *   PUT  /plugin-center/plugins/:id/permissions { permissions }（即时生效）
 *   POST /plugin-center/plugins/:id/settings { settings }     （表单保存生效）
 *   POST /plugin-center/plugins/:id/probe
 *   GET  /plugin-center/plugins/:id/events（只回管理员本人记录）
 *   GET  /plugin-center/plugins/local-agent-bridge/engines?refresh=1
 *   POST /plugin-center/plugins/local-agent-bridge/engines/:engineId/toggle|attach|sync|detach
 *   POST /plugin-center/plugins/local-agent-bridge/engines/:engineId/models/:modelRowId/toggle { enabled }
 * BYOK/模型树在 /my-models（/plugin-center/models/*，见该页契约注释）。
 */
const api = useAdminApi()
const toast = useToast()
const loading = ref(true)
const error = ref('')
const canWrite = ref(false)
const plugins = ref<any[]>([])
const engines = ref<any[]>([])
const probes = ref<Record<string, AdminPluginProbe>>({})
const events = ref<Record<string, any[]>>({})
const expanded = ref<Record<string, boolean>>({ 'local-agent-bridge': true })
const engineExpanded = ref<Record<string, boolean>>({})
const busy = ref('')
const permBusyKey = ref('')
const savingConfig = ref<Record<string, boolean>>({})

const query = ref('')
const category = ref('all')
const stateFilter = ref<'all' | PluginState>('all')
const priceFilter = ref<'all' | PluginPriceType>('all')

const rows = computed<AdminPluginView[]>(() =>
  plugins.value.map((p) => toAdminPluginView(p, probes.value[p.id])),
)
const readyCount = computed(() => rows.value.filter((r) => r.state === 'ready').length)

const categories = computed(() => {
  const counts = new Map<string, { key: string; label: string; count: number }>()
  for (const r of rows.value) {
    const key = r.category || 'other'
    const cur = counts.get(key) ?? { key, label: r.categoryLabel, count: 0 }
    cur.count += 1
    counts.set(key, cur)
  }
  return [{ key: 'all', label: '全部', count: rows.value.length }, ...counts.values()]
})
const stateFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: rows.value.length },
  ...(Object.keys(PLUGIN_STATE_LABEL) as PluginState[]).map((key) => ({
    key,
    label: PLUGIN_STATE_LABEL[key],
    count: rows.value.filter((r) => r.state === key).length,
  })),
])
const priceFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: rows.value.length },
  { key: 'free' as const, label: '免费', count: rows.value.filter((r) => r.priceTypes.includes('free')).length },
  { key: 'points' as const, label: '积分', count: rows.value.filter((r) => r.priceTypes.includes('points')).length },
  { key: 'member' as const, label: '会员', count: rows.value.filter((r) => r.priceTypes.includes('member')).length },
])
const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase()
  return rows.value.filter((r) => {
    if (category.value !== 'all' && (r.category || 'other') !== category.value) return false
    if (stateFilter.value !== 'all' && r.state !== stateFilter.value) return false
    if (priceFilter.value !== 'all' && !r.priceTypes.includes(priceFilter.value)) return false
    if (!q) return true
    return [r.name, r.providerLabel, r.description, r.typeLabel, r.categoryLabel, ...r.capabilityLabels]
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
})
const chipClass = (active: boolean) =>
  [
    'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
    active
      ? 'border-primary/40 bg-primary/10 font-medium text-primary'
      : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
  ].join(' ')
const typeIcon: Record<string, any> = {
  connector: BookOpen,
  extension_guide: Send,
  local_bridge: Radio,
  skill: Puzzle,
  tool: PlugZap,
}
const rowIcon = (row: AdminPluginView) => typeIcon[row.type] ?? Puzzle

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/plugin-center', { silent: true })
    canWrite.value = !!data?.can_write
    plugins.value = data?.plugins ?? []
    engines.value = data?.engines ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看我的插件（缺 my-plugins:read）' : (e?.message ?? '读取失败')
  } finally {
    loading.value = false
  }
}

async function loadEvents(id: string) {
  try {
    const data = await api.get(`/plugin-center/plugins/${encodeURIComponent(id)}/events`, { silent: true })
    events.value = { ...events.value, [id]: data?.events ?? [] }
  } catch {
    events.value = { ...events.value, [id]: [] }
  }
}

onMounted(async () => {
  await load()
  for (const row of rows.value) {
    if (expanded.value[row.id]) void loadEvents(row.id)
  }
})

function toggleExpanded(row: AdminPluginView) {
  expanded.value = { ...expanded.value, [row.id]: !expanded.value[row.id] }
  if (expanded.value[row.id]) void loadEvents(row.id)
}
function expand(row: AdminPluginView) {
  if (!expanded.value[row.id]) toggleExpanded(row)
}

async function act(key: string, fn: () => Promise<any>, okMsg?: string) {
  busy.value = key
  try {
    const r = await fn()
    if (okMsg) toast.success(okMsg)
    await load()
    return r
  } catch {
    // useAdminApi 已 toast 后端 message；重新拉取让开关回到真实状态，不假成功
    await load().catch(() => {})
  } finally {
    busy.value = ''
  }
}

const togglePlugin = (row: AdminPluginView, on: boolean) =>
  act(
    `plugin-${row.id}`,
    () => api.post(`/plugin-center/plugins/${encodeURIComponent(row.id)}/toggle`, { enabled: on }),
    on ? `${row.name} 已启用（即时生效）` : `${row.name} 已停用，配置保留`,
  ).then(() => loadEvents(row.id))

const uninstallPlugin = (row: AdminPluginView) => {
  if (!confirm(`卸载 ${row.name}？只停用管理员账号的接入并保留配置，本机/浏览器里的本体请自行移除；重新启用不用重配。`)) return
  return togglePlugin(row, false)
}

const probePlugin = (row: AdminPluginView) =>
  act(`probe-${row.id}`, async () => {
    const d = await api.post(`/plugin-center/plugins/${encodeURIComponent(row.id)}/probe`, {})
    if (d?.probe) probes.value = { ...probes.value, [row.id]: d.probe }
  }).then(() => loadEvents(row.id))

/** 未就绪主按钮：重新检测真探测，其余直达详情对应层（配置/授权都在详情单入口）。 */
const onNextAction = (row: AdminPluginView) => {
  if (row.nextActionLabel === '重新检测') return probePlugin(row)
  expand(row)
}

/** 授权即时生效：拨开关即落库，失败重新拉取回滚。 */
async function onPermissionToggle(row: AdminPluginView, key: string, value: boolean) {
  if (permBusyKey.value) return
  permBusyKey.value = key
  try {
    await api.put(`/plugin-center/plugins/${encodeURIComponent(row.id)}/permissions`, {
      permissions: { ...row.grantedPermissions, [key]: value },
    })
    toast.success('授权已生效')
    await load()
    await loadEvents(row.id)
  } catch {
    await load().catch(() => {})
  } finally {
    permBusyKey.value = ''
  }
}

/** 配置表单保存生效：服务端按 config_schema 校验，errors 非空保留草稿不假成功。 */
async function saveConfig(row: AdminPluginView, values: Record<string, any>) {
  if (savingConfig.value[row.id]) return
  savingConfig.value = { ...savingConfig.value, [row.id]: true }
  try {
    const result = await api.post(`/plugin-center/plugins/${encodeURIComponent(row.id)}/settings`, {
      settings: values,
    })
    const errors: Array<{ key: string; message: string }> = result?.errors ?? []
    if (errors.length) {
      toast.error('配置未保存', errors.map((e) => e.message).join('；'))
      return
    }
    toast.success('配置已保存', '新配置已生效')
    await load()
    await loadEvents(row.id)
  } catch {
    // useAdminApi 已 toast；草稿保留在表单里，可改后重试
  } finally {
    savingConfig.value = { ...savingConfig.value, [row.id]: false }
  }
}

const refreshEngines = () => act('refresh', async () => {
  const d = await api.get('/plugin-center/plugins/local-agent-bridge/engines?refresh=1')
  engines.value = d?.engines ?? []
}, '已重新探测本机引擎')
const engineBase = (e: any) => `/plugin-center/plugins/local-agent-bridge/engines/${encodeURIComponent(e.id)}`
const toggleEngine = (e: any, on: boolean) => act(`engine-${e.id}`, () => api.post(`${engineBase(e)}/toggle`, { enabled: on }))
const attachEngine = (e: any) => act(`attach-${e.id}`, () => api.post(`${engineBase(e)}/attach`, {}), `${e.label} 模型已接入我的模型`)
const syncEngine = (e: any) => act(`sync-${e.id}`, () => api.post(`${engineBase(e)}/sync`, {}), `${e.label} 目录已同步`)
const detachEngine = (e: any) => {
  if (!confirm(`断开 ${e.label}？只删管理员名下这一组，下级 ${e.models?.length ?? 0} 个模型一并删除；不卸载本机程序，不影响用户端，重新接入可重建。`)) return
  return act(`detach-${e.id}`, () => api.post(`${engineBase(e)}/detach`, {}), `${e.label} 已断开`)
}
const toggleModel = (e: any, m: any, on: boolean) =>
  act(`model-${m.id}`, () => api.post(`${engineBase(e)}/models/${encodeURIComponent(m.id)}/toggle`, { enabled: on }))

const shownCount = (e: any) => (e.models ?? []).filter((m: any) => m.enabled).length
/** 模型名去掉存量「引擎名 · 」拼接前缀，只显示模型本身 */
const modelName = (e: any, m: any) => String(m.label ?? m.model_id ?? '').replace(new RegExp(`^${e.label} · `), '')
const attachedEngines = computed(() => engines.value.filter((e: any) => e.attached))
const bridgeModels = computed(() => attachedEngines.value.reduce((n: number, e: any) => n + (e.models?.length ?? 0), 0))
const bridgeShown = computed(() => attachedEngines.value.reduce((n: number, e: any) => n + shownCount(e), 0))

const eventLabel = (kind: string) =>
  ({ scan: '扫描', toggle: '启停/授权', settings: '保存配置', probe: '检测', engine: '引擎' })[kind] ?? '事件'
const formatTime = (raw?: string | null) => (raw ? String(raw).slice(0, 16).replace('T', ' ') : '')
const probeTime = (row: AdminPluginView) =>
  formatTime(probes.value[row.id]?.checked_at ?? probes.value[row.id]?.observedAt)
</script>

<template>
  <div class="grid gap-4">
    <PageHeader
      title="我的插件"
      desc="管理员自己的插件中心：列表只看状态和下一步，配置只在插件详情里改；与用户端插件中心不互通"
    >
      <template #actions>
        <NuxtLink to="/my-models"><Button size="sm" variant="outline">我的模型</Button></NuxtLink>
        <Button size="sm" :disabled="busy === 'refresh'" @click="refreshEngines">
          {{ busy === 'refresh' ? '探测中…' : '重新探测' }}
        </Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="插件" :value="rows.length" :hint="`${readyCount} 个就绪`" />
      <StatCard label="本地桥接组" :value="attachedEngines.length" :hint="`本机探测到 ${engines.length} 个引擎`" />
      <StatCard label="桥接模型" :value="bridgeModels" :hint="`展示 ${bridgeShown} 个`" />
      <StatCard label="归属" value="管理员本人" hint="与用户端互不可见、互不可操作" />
    </div>

    <p v-if="error" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ error }}<button class="ml-2 underline" @click="load">重试</button>
    </p>
    <p v-else-if="!canWrite && !loading" class="text-[13px] text-muted-foreground">
      当前角色只有只读权限（缺 my-plugins:write），可以查看与检测，不能开关、授权与保存配置。
    </p>

    <Card>
      <CardHeader>
        <CardTitle>全部插件</CardTitle>
        <p class="text-[12.5px] leading-relaxed text-muted-foreground">
          系统只提供生态、安装入口与接入规范，不代装；插件本体自行安装到本机/浏览器后回连。
          点任意一行展开详情配置，开关拨动即时生效。
        </p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div class="grid gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <SearchBox
              v-model="query"
              size="sm"
              placeholder="搜索插件名称、提供方、用途…"
              class="min-w-[200px] flex-1 sm:max-w-xs"
            />
            <div class="flex flex-wrap items-center gap-1" aria-label="分类筛选">
              <button v-for="c in categories" :key="c.key" type="button" :class="chipClass(category === c.key)" @click="category = c.key">
                {{ c.label }} {{ c.count }}
              </button>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <div class="flex flex-wrap items-center gap-1" aria-label="状态筛选">
              <span class="text-[11px] text-muted-foreground">状态</span>
              <button v-for="f in stateFilters" :key="f.key" type="button" :class="chipClass(stateFilter === f.key)" @click="stateFilter = f.key">
                {{ f.label }} {{ f.count }}
              </button>
            </div>
            <div class="flex flex-wrap items-center gap-1" aria-label="价格类型筛选">
              <span class="text-[11px] text-muted-foreground">价格</span>
              <button v-for="f in priceFilters" :key="f.key" type="button" :class="chipClass(priceFilter === f.key)" @click="priceFilter = f.key">
                {{ f.label }} {{ f.count }}
              </button>
            </div>
          </div>
        </div>

        <p v-if="loading" class="py-8 text-center text-[13px] text-muted-foreground">加载中…</p>
        <p v-else-if="!filteredRows.length && !error" class="py-8 text-center text-[13px] text-muted-foreground">
          {{ rows.length ? '没有符合条件的插件，换个筛选试试。' : '暂无插件目录。' }}
        </p>

        <div
          v-for="row in filteredRows"
          :key="row.id"
          :data-plugin-row="row.id"
          class="overflow-hidden rounded-[10px] border border-border"
          :class="expanded[row.id] && 'bg-muted/30'"
        >
          <div class="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              :aria-expanded="!!expanded[row.id]"
              :aria-label="`查看 ${row.name} 详情`"
              @click="toggleExpanded(row)"
            >
              <span
                class="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground"
                :class="row.state === 'not_enabled' && 'opacity-45 grayscale'"
              >
                <component :is="rowIcon(row)" class="size-4" />
              </span>
              <span class="grid min-w-0 gap-0.5">
                <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span class="truncate text-[13px] font-medium leading-tight text-foreground">{{ row.name }}</span>
                  <PluginStatusBadge :state="row.state" />
                  <PluginPriceBadges :price-types="row.priceTypes" :pricing="row.pricing" />
                </span>
                <span class="truncate text-[11.5px] leading-tight text-muted-foreground">
                  {{ row.statusMessage || row.description }}
                </span>
              </span>
            </button>

            <Button
              v-if="row.state === 'not_installed'"
              size="sm"
              class="shrink-0"
              :disabled="!canWrite || busy === `plugin-${row.id}`"
              @click="togglePlugin(row, true)"
            >
              安装
            </Button>
            <Button
              v-else-if="row.state === 'not_enabled'"
              size="sm"
              class="shrink-0"
              :disabled="!canWrite || busy === `plugin-${row.id}`"
              @click="togglePlugin(row, true)"
            >
              启用
            </Button>
            <Button
              v-else-if="row.state === 'not_ready'"
              size="sm"
              class="shrink-0"
              :disabled="busy === `probe-${row.id}`"
              @click="onNextAction(row)"
            >
              {{ busy === `probe-${row.id}` ? '检测中…' : row.nextActionLabel || '去配置' }}
            </Button>
            <Switch
              v-if="row.installed"
              :model-value="row.enabled"
              :disabled="!canWrite || busy === `plugin-${row.id}`"
              :aria-label="`${row.enabled ? '停用' : '启用'} ${row.name}`"
              @update:model-value="(v: boolean) => togglePlugin(row, v)"
            />
            <button
              type="button"
              class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              :aria-label="expanded[row.id] ? `收起 ${row.name}` : `展开 ${row.name}`"
              @click="toggleExpanded(row)"
            >
              <ChevronDown class="size-4 transition-transform" :class="expanded[row.id] && 'rotate-180'" />
            </button>
          </div>

          <div v-if="expanded[row.id]" class="border-t border-border px-3 py-3">
            <PluginDetailLayers
              :name="row.name"
              :state="row.state"
              :status-message="row.statusMessage"
              :price-types="row.priceTypes"
              :pricing="row.pricing"
              :grant-source-label="row.grantSourceLabel"
              advanced-hint="能力与本体说明，平时不用看"
            >
              <template #status-extra>
                <p v-if="probes[row.id]?.detail" class="text-[12px] leading-relaxed text-muted-foreground">
                  最近检测：{{ probes[row.id].detail }}<span v-if="probeTime(row)">（{{ probeTime(row) }}）</span>
                </p>
              </template>

              <template #actions>
                <Button
                  v-if="!row.enabled"
                  size="sm"
                  :disabled="!canWrite || busy === `plugin-${row.id}`"
                  @click="togglePlugin(row, true)"
                >
                  {{ row.installed ? '启用' : '安装并启用' }}
                </Button>
                <Button
                  v-else
                  size="sm"
                  variant="outline"
                  :disabled="!canWrite || busy === `plugin-${row.id}`"
                  @click="togglePlugin(row, false)"
                >
                  停用
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  :disabled="busy === `probe-${row.id}`"
                  @click="probePlugin(row)"
                >
                  {{ busy === `probe-${row.id}` ? '检测中…' : '重新检测' }}
                </Button>
                <span v-if="row.state === 'not_ready'" class="text-[12px] text-muted-foreground">
                  下一步：{{ row.nextActionLabel || '去配置' }}
                </span>
                <Button
                  v-if="row.installed"
                  size="sm"
                  variant="ghost"
                  class="ml-auto text-destructive"
                  :disabled="!canWrite || busy === `plugin-${row.id}`"
                  @click="uninstallPlugin(row)"
                >
                  卸载…
                </Button>
              </template>

              <template #basic>
                <div class="grid gap-3.5">
                  <div v-if="row.state !== 'ready'" class="grid gap-1.5">
                    <p class="text-[12px] font-medium text-muted-foreground">安装步骤</p>
                    <ol class="grid list-decimal gap-1 pl-5 text-[13px] leading-relaxed text-muted-foreground">
                      <li v-for="(step, i) in row.installSteps" :key="i">{{ step }}</li>
                    </ol>
                  </div>

                  <PluginPermissionGroup
                    v-if="row.permissionItems.length"
                    :items="row.permissionItems"
                    :model-value="row.grantedPermissions"
                    :disabled="!canWrite"
                    :busy-key="permBusyKey"
                    @toggle="(key, v) => onPermissionToggle(row, key, v)"
                  />

                  <!-- 本地桥积木：引擎开关/同步/断开只在这里（我的模型只展示模型结果） -->
                  <div v-if="row.type === 'local_bridge'" class="grid gap-2">
                    <p class="text-[12px] font-medium text-muted-foreground">
                      本机引擎 <span class="font-normal">开关拨动即时生效</span>
                    </p>
                    <div
                      v-for="e in engines"
                      :key="e.id"
                      class="rounded-lg border border-border bg-background px-3 py-2.5"
                    >
                      <div class="flex flex-wrap items-center gap-3">
                        <button type="button" class="min-w-0 flex-1 text-left" @click="engineExpanded[e.id] = !engineExpanded[e.id]">
                          <span class="text-[13px] font-medium text-foreground">{{ e.label }}</span>
                          <span class="ml-2 text-[12px] text-muted-foreground">
                            {{ e.installed ? `已安装${e.version ? ` · ${e.version}` : ''}` : '未安装' }}
                            · {{ e.installed && e.chat ? '已接入非交互调用' : e.chat ? '装好后可接入调用' : '仅检测' }}
                            <template v-if="e.attached"> · 模型展示 {{ shownCount(e) }}/{{ e.models?.length ?? 0 }}</template>
                          </span>
                        </button>
                        <Button
                          v-if="e.installed && e.chat && !e.attached"
                          size="sm"
                          :disabled="!canWrite || !row.enabled || busy === `attach-${e.id}`"
                          :title="row.enabled ? undefined : '先启用本地 Agent 桥再接入引擎'"
                          @click="attachEngine(e)"
                        >
                          接入模型
                        </Button>
                        <template v-if="e.attached">
                          <Button size="sm" variant="outline" :disabled="!canWrite || busy === `sync-${e.id}`" @click="syncEngine(e)">同步</Button>
                          <Button size="sm" variant="outline" :disabled="!canWrite || busy === `detach-${e.id}`" @click="detachEngine(e)">断开</Button>
                        </template>
                        <Switch
                          :model-value="!!e.enabled"
                          :disabled="!canWrite || busy === `engine-${e.id}`"
                          :aria-label="`${e.enabled ? '禁用' : '启用'}引擎 ${e.label}`"
                          @update:model-value="(v: boolean) => toggleEngine(e, v)"
                        />
                      </div>
                      <div v-if="engineExpanded[e.id]" class="mt-2 grid gap-1 border-t border-border pt-2">
                        <p v-if="!e.installed" class="text-[12px] leading-relaxed text-muted-foreground">
                          本机未安装。安装命令：<code class="rounded bg-muted px-1 py-0.5">{{ e.install }}</code>（自行安装，系统不代装）
                        </p>
                        <p v-else-if="!e.chat" class="text-[12px] text-muted-foreground">
                          仅检测到桌面应用、没有非交互调用接口，暂不能接入模型。
                        </p>
                        <div v-for="m in e.models ?? []" :key="m.id" class="flex items-center gap-3 py-1">
                          <span class="min-w-0 flex-1 truncate text-[13px] text-foreground" :title="modelName(e, m)">{{ modelName(e, m) }}</span>
                          <span class="text-[12px] text-muted-foreground">{{ m.enabled ? '展示' : '已隐藏' }}</span>
                          <Switch
                            :model-value="!!m.enabled"
                            :disabled="!canWrite || busy === `model-${m.id}`"
                            :aria-label="`${m.enabled ? '隐藏' : '展示'}模型 ${modelName(e, m)}`"
                            @update:model-value="(v: boolean) => toggleModel(e, m, v)"
                          />
                        </div>
                        <p v-if="e.attached && !(e.models?.length)" class="text-[12px] text-muted-foreground">
                          已接入但暂无模型，点同步拉目录。
                        </p>
                      </div>
                    </div>
                    <p v-if="!engines.length" class="text-[13px] text-muted-foreground">
                      未探测到本地引擎，点右上角「重新探测」。
                    </p>
                  </div>

                  <p v-if="row.type === 'extension_guide'" class="text-[12.5px] leading-relaxed text-muted-foreground">
                    扩展本体在浏览器里自行安装与授权；管理端不保存平台密码与 cookie，
                    也不检测你的发布账号。下方只配管理员自己的默认发布模式与标签。
                  </p>

                  <PluginConfigForm
                    v-if="row.configSchema.length"
                    :schema="row.configSchema"
                    :model-value="pluginConfigInitial(row)"
                    :disabled="!canWrite"
                    :saving="!!savingConfig[row.id]"
                    @save="(values) => saveConfig(row, values)"
                  />
                  <p v-else class="text-[12.5px] text-muted-foreground">
                    这个插件没有需要填的配置，启用后即可使用。
                  </p>
                </div>
              </template>

              <template #advanced>
                <div class="grid gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
                  <p v-if="row.description">{{ row.description }}</p>
                  <p v-if="row.capabilityLabels.length">能做：{{ row.capabilityLabels.join('、') }}</p>
                  <p>
                    系统不代装、不代升级、不代卸载；停用保留配置，本机/浏览器里的本体不受影响。
                    本页只管管理员本人的接入，看不到也管不了用户插件与配置。
                  </p>
                </div>
              </template>

              <template #records>
                <div class="grid gap-2">
                  <p v-if="row.installedAt" class="text-[12px] text-muted-foreground">
                    接入时间：{{ formatTime(row.installedAt) }}
                  </p>
                  <ul v-if="events[row.id]?.length" class="grid gap-1.5">
                    <li
                      v-for="(e, i) in events[row.id]"
                      :key="i"
                      class="flex flex-wrap gap-x-2 text-[12px] leading-relaxed text-muted-foreground"
                    >
                      <span>{{ formatTime(e.at) }}</span>
                      <span>{{ eventLabel(e.kind) }}</span>
                      <span v-if="e.detail" class="min-w-0 break-words">{{ e.detail }}</span>
                    </li>
                  </ul>
                  <p v-else class="text-[12.5px] text-muted-foreground">
                    暂无记录。检测、启停、授权与保存配置后会在这里留下你本人的真实记录（服务重启后清空）。
                  </p>
                </div>
              </template>

              <template #footer>
                <p class="text-[11.5px] leading-relaxed text-muted-foreground">
                  {{ row.name }} · 版本 {{ row.version }} · 作者 {{ row.providerLabel }} ·
                  类型 {{ row.typeLabel }} · 分类 {{ row.categoryLabel }}
                </p>
              </template>
            </PluginDetailLayers>
          </div>
        </div>

        <details class="group">
          <summary class="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground">
            关于插件生态
          </summary>
          <div class="mt-2 grid gap-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
            <p>
              系统只提供生态、安装入口与接入规范，不代装、不代升级、不代卸载；
              插件本体由你自行安装到本机/浏览器后回连，状态真实检测。
              本页是管理员独立中心：插件与模型只挂管理员本人，与用户端互不可见、互不可操作。
            </p>
            <p>
              状态只有四种：未安装 / 未启用 / 未就绪 / 就绪，未就绪带下一步。
              价格标识管怎么获得：免费 / 积分 / 会员，双通道插件同时展示会员与积分。
              配置只在插件详情一处改，其他页面只展示结果或跳转。
            </p>
            <p>
              知识连接器（ima / Obsidian / 飞书）只进用户插件中心，管理端不展示用户知识与配置；
              巡检、异常研判等运维插件在
              <NuxtLink to="/plugins" class="font-medium text-foreground underline underline-offset-2">运维插件</NuxtLink>，
              与本页不是一回事。模型与 BYOK 供应商在
              <NuxtLink to="/my-models" class="font-medium text-foreground underline underline-offset-2">我的模型</NuxtLink>。
            </p>
          </div>
        </details>
      </CardContent>
    </Card>
  </div>
</template>
