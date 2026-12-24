<script setup lang="ts">
import { ChevronDown, Plug } from 'lucide-vue-next'

/**
 * 我的插件（管理员独立插件中心，2026-12-24 定版）：
 * 管理员拥有自己的一套插件/本地引擎/模型展示，与用户端 3100 不互通，
 * 不再绑定 test 等普通用户账号。owner 由后端按管理员登录态推导
 * （owner_type='admin'），前端不传 owner、不出现绑定账号 UI。
 *
 * 接口契约（沿用现有 /admin/plugin-center，后端改 owner 作用域）：
 *   GET  /plugin-center → { owner, can_write, plugins, engines }
 *   POST /plugin-center/plugins/:id/toggle { enabled }
 *   POST /plugin-center/plugins/:id/probe
 *   GET  /plugin-center/plugins/local-agent-bridge/engines?refresh=1
 *   POST /plugin-center/plugins/local-agent-bridge/engines/:engineId/toggle|attach|sync|detach
 *   POST /plugin-center/plugins/local-agent-bridge/engines/:engineId/models/:modelRowId/toggle { enabled }
 * BYOK/模型树在 /my-models（/plugin-center/models/*，见该页契约注释）。
 * 系统运维插件（巡检/研判/积分异常）是另一条线，在 /plugins（运维插件）。
 */
const api = useAdminApi()
const toast = useToast()
const loading = ref(true)
const error = ref('')
const canWrite = ref(false)
const plugins = ref<any[]>([])
const engines = ref<any[]>([])
const probes = ref<Record<string, any>>({})
const expanded = ref<Record<string, boolean>>({ 'local-agent-bridge': true })
const engineExpanded = ref<Record<string, boolean>>({})
const busy = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/plugin-center', { silent: true })
    canWrite.value = !!data?.can_write
    plugins.value = data?.plugins ?? []
    engines.value = data?.engines ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看我的插件（缺 models:read）' : (e?.message ?? '读取失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function act(key: string, fn: () => Promise<any>, okMsg?: string) {
  busy.value = key
  try {
    const r = await fn()
    if (okMsg) toast.success(okMsg)
    await load()
    return r
  } catch {
    // useAdminApi 已 toast 后端 message
  } finally {
    busy.value = ''
  }
}

const togglePlugin = (p: any, on: boolean) =>
  act(`plugin-${p.id}`, () => api.post(`/plugin-center/plugins/${encodeURIComponent(p.id)}/toggle`, { enabled: on }))
const probePlugin = (p: any) => act(`probe-${p.id}`, async () => {
  const d = await api.post(`/plugin-center/plugins/${encodeURIComponent(p.id)}/probe`, {})
  probes.value = { ...probes.value, [p.id]: d?.probe }
})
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
const enabledPlugins = computed(() => plugins.value.filter((p: any) => p.enabled).length)
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="我的插件" desc="管理员自己的插件中心：本地引擎、模型展示与接入状态只挂你的管理员账号，与用户端插件中心不互通">
      <template #actions>
        <NuxtLink to="/my-models"><Button size="sm" variant="outline">我的模型</Button></NuxtLink>
        <Button size="sm" :disabled="busy === 'refresh'" @click="refreshEngines">重新探测</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="插件" :value="plugins.length" :hint="`${enabledPlugins} 个已启用`" />
      <StatCard label="本地桥接组" :value="attachedEngines.length" :hint="`本机探测到 ${engines.length} 个引擎`" />
      <StatCard label="桥接模型" :value="bridgeModels" :hint="`展示 ${bridgeShown} 个`" />
      <StatCard label="归属" value="管理员本人" hint="与用户端互不可见、互不可操作" />
    </div>

    <p v-if="error" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ error }}<button class="ml-2 underline" @click="load">重试</button>
    </p>
    <p v-else-if="!canWrite && !loading" class="text-[13px] text-muted-foreground">当前角色只有只读权限（缺 models:write），不能开关与接入。</p>

    <!-- 统一列表：一行一插件（同 3100 插件中心形态），展开看详情；本地 Agent 桥展开即引擎清单 -->
    <Card>
      <CardHeader>
        <CardTitle>全部插件</CardTitle>
        <p class="text-[12.5px] leading-relaxed text-muted-foreground">
          系统只提供生态、安装入口与接入规范，不代装；插件本体自行安装到本机/浏览器后回连。开关管的是你管理员账号的接入。
        </p>
      </CardHeader>
      <CardContent class="grid gap-1.5">
        <p v-if="loading" class="py-8 text-center text-[13px] text-muted-foreground">加载中…</p>
        <div
          v-for="p in plugins" :key="p.id"
          class="overflow-hidden rounded-[10px] border border-border"
          :class="expanded[p.id] && 'bg-muted/30'"
        >
          <div class="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
            <button
              type="button" class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              :aria-expanded="!!expanded[p.id]" @click="expanded[p.id] = !expanded[p.id]"
            >
              <span class="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground" :class="!p.enabled && 'opacity-45'">
                <Plug class="size-4" />
              </span>
              <span class="grid min-w-0 gap-0.5">
                <span class="truncate text-[13px] font-medium text-foreground">
                  {{ p.name || p.id }}
                  <span v-if="p.version" class="ml-1 font-mono text-[10.5px] font-normal text-muted-foreground">v{{ p.version }}</span>
                </span>
                <span class="truncate text-[12px] text-muted-foreground">{{ p.description || p.id }}</span>
              </span>
            </button>
            <Badge v-if="probes[p.id]" :variant="probes[p.id].ok ? 'success' : 'destructive'" class="shrink-0">
              {{ probes[p.id].ok ? '已连接' : '未连接' }}
            </Badge>
            <Badge :variant="p.enabled ? 'success' : 'secondary'" class="shrink-0">{{ p.enabled ? '已启用' : '已停用' }}</Badge>
            <Button size="sm" variant="outline" :disabled="busy === `probe-${p.id}`" @click="probePlugin(p)">重新探测</Button>
            <Switch
              :model-value="!!p.enabled" :disabled="!canWrite || busy === `plugin-${p.id}`"
              @update:model-value="(v: boolean) => togglePlugin(p, v)"
            />
            <button
              type="button" class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
              :aria-label="expanded[p.id] ? `收起 ${p.name || p.id}` : `展开 ${p.name || p.id}`"
              @click="expanded[p.id] = !expanded[p.id]"
            >
              <ChevronDown class="size-4 transition-transform" :class="expanded[p.id] && 'rotate-180'" />
            </button>
          </div>

          <div v-if="expanded[p.id]" class="grid gap-3 border-t border-border px-3 py-3 text-[12.5px] leading-relaxed">
            <p v-if="probes[p.id]?.detail" class="text-muted-foreground">{{ probes[p.id].detail }}</p>

            <!-- 本地 Agent 桥：引擎清单 + 模型展示开关（与我的模型同一份） -->
            <template v-if="p.id === 'local-agent-bridge'">
              <div v-for="e in engines" :key="e.id" class="rounded-lg border border-border bg-background px-3 py-2.5">
                <div class="flex flex-wrap items-center gap-3">
                  <button type="button" class="min-w-0 flex-1 text-left" @click="engineExpanded[e.id] = !engineExpanded[e.id]">
                    <span class="text-[13px] font-medium text-foreground">{{ e.label }}</span>
                    <span class="ml-2 text-[12px] text-muted-foreground">
                      {{ e.installed ? `已安装${e.version ? ` · ${e.version}` : ''}` : '未安装' }}
                      · {{ e.installed && e.chat ? '已接入非交互调用' : e.chat ? '装好后可接入调用' : '仅检测' }}
                      <template v-if="e.attached"> · 模型展示 {{ shownCount(e) }}/{{ e.models?.length ?? 0 }}</template>
                    </span>
                  </button>
                  <Button v-if="e.installed && e.chat && !e.attached" size="sm" :disabled="!canWrite || busy === `attach-${e.id}`" @click="attachEngine(e)">接入模型</Button>
                  <template v-if="e.attached">
                    <Button size="sm" variant="outline" :disabled="!canWrite || busy === `sync-${e.id}`" @click="syncEngine(e)">同步</Button>
                    <Button size="sm" variant="outline" :disabled="!canWrite || busy === `detach-${e.id}`" @click="detachEngine(e)">断开</Button>
                  </template>
                  <Switch
                    :model-value="!!e.enabled" :disabled="!canWrite || busy === `engine-${e.id}`"
                    @update:model-value="(v: boolean) => toggleEngine(e, v)"
                  />
                </div>
                <div v-if="engineExpanded[e.id]" class="mt-2 grid gap-1 border-t border-border pt-2">
                  <p v-if="!e.installed" class="text-[12px] text-muted-foreground">
                    本机未安装。安装命令：<code class="rounded bg-muted px-1 py-0.5">{{ e.install }}</code>（自行安装，系统不代装）
                  </p>
                  <p v-else-if="!e.chat" class="text-[12px] text-muted-foreground">仅检测到桌面应用、没有非交互调用接口，暂不能接入模型。</p>
                  <div v-for="m in e.models ?? []" :key="m.id" class="flex items-center gap-3 py-1">
                    <span class="min-w-0 flex-1 truncate text-[13px] text-foreground" :title="modelName(e, m)">{{ modelName(e, m) }}</span>
                    <span class="text-[12px] text-muted-foreground">{{ m.enabled ? '展示' : '已隐藏' }}</span>
                    <Switch
                      :model-value="!!m.enabled" :disabled="!canWrite || busy === `model-${m.id}`"
                      @update:model-value="(v: boolean) => toggleModel(e, m, v)"
                    />
                  </div>
                  <p v-if="e.attached && !(e.models?.length)" class="text-[12px] text-muted-foreground">已接入但暂无模型，点同步拉目录。</p>
                </div>
              </div>
              <p v-if="!engines.length" class="text-[13px] text-muted-foreground">未探测到本地引擎，点右上角「重新探测」。</p>
            </template>
            <p v-else class="text-muted-foreground">
              插件本体自行安装后回连检测；开关只影响你管理员账号的接入状态，不安装/卸载本体。
            </p>
          </div>
        </div>
        <p v-if="!loading && !plugins.length && !error" class="py-8 text-center text-[13px] text-muted-foreground">暂无插件目录。</p>
      </CardContent>
    </Card>

    <p class="text-[12.5px] leading-relaxed text-muted-foreground">
      模型与 BYOK 供应商在 <NuxtLink to="/my-models" class="font-medium text-foreground underline underline-offset-2">我的模型</NuxtLink>；
      巡检、异常研判、积分异常检测在 <NuxtLink to="/plugins" class="font-medium text-foreground underline underline-offset-2">运维插件</NuxtLink>，与本页不是一回事。
    </p>
  </div>
</template>
