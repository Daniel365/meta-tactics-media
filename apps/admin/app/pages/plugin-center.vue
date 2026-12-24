<script setup lang="ts">
import { frontUrl } from '~/utils/front-url'

/**
 * 插件中心（后台内可用，2026-12-24）：管理员绑定本人用户端账号后，
 * 直接在本页使用插件生态（插件开关/探测、本地引擎启停/接入/同步/断开、模型展示）。
 * 所有操作按绑定用户作用域执行，模型 owner 仍是该用户；不管控其他用户插件。
 * 「管理插件」是另一条线（管理员自装巡检/研判），在 /plugins。
 */
const api = useAdminApi()
const toast = useToast()
const aggregate = ref<any>({})
const linkedUser = ref<any>(null)
const candidates = ref<any[]>([])
const canWrite = ref(false)
const plugins = ref<any[]>([])
const engines = ref<any[]>([])
const probes = ref<Record<string, any>>({})
const expanded = ref<Record<string, boolean>>({})
const selectedUserId = ref('')
const busy = ref('')
const error = ref('')
const userPluginCenter = computed(() => `${frontUrl()}/plugins`)
const userModels = computed(() => `${frontUrl()}/models`)

async function load() {
  error.value = ''
  try {
    const data = await api.get('/plugin-center', { silent: true })
    aggregate.value = data?.aggregate ?? {}
    linkedUser.value = data?.linked_user ?? null
    candidates.value = data?.candidates ?? []
    canWrite.value = !!data?.can_write
    plugins.value = data?.plugins ?? []
    engines.value = data?.engines ?? []
    if (!selectedUserId.value && linkedUser.value) selectedUserId.value = linkedUser.value.id
  } catch (e: any) {
    error.value = e?.message ?? '读取失败'
  }
}
onMounted(load)

async function act(key: string, fn: () => Promise<any>, okMsg?: string) {
  busy.value = key
  try {
    await fn()
    if (okMsg) toast.success(okMsg)
    await load()
  } catch {
    // useAdminApi 已 toast 后端 message
  } finally {
    busy.value = ''
  }
}

const bind = () => act('bind', () => api.post('/plugin-center/bind', { user_id: selectedUserId.value || null }), '已绑定用户账号，插件中心可用')
const unbind = () => act('unbind', async () => { await api.post('/plugin-center/bind', { user_id: null }); selectedUserId.value = '' }, '已解绑')
const togglePlugin = (p: any, on: boolean) => act(`plugin-${p.id}`, () => api.post(`/plugin-center/plugins/${p.id}/toggle`, { enabled: on }))
const probePlugin = (p: any) => act(`probe-${p.id}`, async () => {
  const d = await api.post(`/plugin-center/plugins/${p.id}/probe`, {})
  probes.value = { ...probes.value, [p.id]: d?.probe }
})
const refreshEngines = () => act('refresh', async () => {
  const d = await api.get('/plugin-center/plugins/local-agent-bridge/engines?refresh=1')
  engines.value = d?.engines ?? []
}, '已重新探测本机引擎')
const toggleEngine = (e: any, on: boolean) => act(`engine-${e.id}`, () => api.post(`/plugin-center/plugins/local-agent-bridge/engines/${e.id}/toggle`, { enabled: on }))
const attachEngine = (e: any) => act(`attach-${e.id}`, () => api.post(`/plugin-center/plugins/local-agent-bridge/engines/${e.id}/attach`, {}), `${e.label} 模型已接入`)
const syncEngine = (e: any) => act(`sync-${e.id}`, () => api.post(`/plugin-center/plugins/local-agent-bridge/engines/${e.id}/sync`, {}), `${e.label} 目录已同步`)
const detachEngine = (e: any) => {
  if (!confirm(`断开 ${e.label}？整组删除，下级 ${e.models?.length ?? 0} 个模型一并删除（不卸载本机程序，重新接入可重建）。`)) return
  return act(`detach-${e.id}`, () => api.post(`/plugin-center/plugins/local-agent-bridge/engines/${e.id}/detach`, {}), `${e.label} 已断开`)
}
const toggleModel = (e: any, m: any, on: boolean) => act(`model-${m.id}`, () => api.post(`/plugin-center/plugins/local-agent-bridge/engines/${e.id}/models/${m.id}/toggle`, { enabled: on }))
const shownCount = (e: any) => (e.models ?? []).filter((m: any) => m.enabled).length
/** 模型名去掉存量「引擎名 · 」拼接前缀，只显示模型本身 */
const modelName = (e: any, m: any) => String(m.label ?? m.model_id ?? '').replace(new RegExp(`^${e.label} · `), '')
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="插件中心" desc="绑定本人用户账号后在后台直接使用；模型归属仍是该用户，不管控其他用户插件" />
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="桥接组（聚合）" :value="aggregate.bridge_groups ?? 0" :hint="`${aggregate.bridge_models ?? 0} 个模型 · ${aggregate.bridge_users ?? 0} 位用户`" />
      <StatCard label="BYOK 供应商（聚合）" :value="aggregate.byok_instances ?? 0" :hint="`${aggregate.byok_models ?? 0} 个模型 · ${aggregate.byok_users ?? 0} 位用户`" />
      <StatCard label="平台模型" :value="aggregate.platform_models ?? 0" hint="模型中心维护" />
      <StatCard label="待认领存量" :value="aggregate.legacy_groups ?? 0" :hint="`${aggregate.legacy_models ?? 0} 个模型（legacy owner）`" />
    </div>
    <p v-if="error" class="text-[13px] text-destructive">{{ error }}</p>

    <Card>
      <CardHeader><CardTitle>绑定用户账号</CardTitle></CardHeader>
      <CardContent class="grid gap-3 text-[13px] leading-relaxed text-muted-foreground">
        <p v-if="linkedUser">
          当前绑定：<strong class="text-foreground">{{ linkedUser.name || linkedUser.email || linkedUser.id }}</strong>
          <span v-if="linkedUser.email">（{{ linkedUser.email }}）</span>。
          下方插件与本地引擎就是这个账号的，开关/接入/断开与用户端完全同一份。
        </p>
        <p v-else>
          尚未绑定，所以插件中心还不能用。选你的用户端账号绑定后即可在本页直接使用；
          管理员邮箱与用户邮箱一致时会自动绑定。
        </p>
        <div v-if="canWrite" class="flex flex-wrap items-center gap-2">
          <Select v-model="selectedUserId" class="w-80 max-w-full" placeholder="选择用户账号…" :options="candidates.map((u: any) => ({ value: u.id, label: `${u.name || u.email || u.id}${u.email ? `（${u.email}）` : ''}` }))" />
          <Button size="sm" :disabled="!selectedUserId || busy === 'bind'" @click="bind">绑定并使用</Button>
          <Button v-if="linkedUser" size="sm" variant="outline" :disabled="busy === 'unbind'" @click="unbind">解绑</Button>
        </div>
        <p v-else>当前角色只有只读权限（缺 models:write），不能绑定与操作。</p>
        <p class="flex flex-wrap gap-3">
          <a :href="userPluginCenter" target="_blank" rel="noreferrer" class="font-medium text-foreground underline underline-offset-2">用户端插件中心（3100 /plugins）</a>
          <a :href="userModels" target="_blank" rel="noreferrer" class="font-medium text-foreground underline underline-offset-2">我的模型（3100 /models）</a>
        </p>
      </CardContent>
    </Card>

    <template v-if="linkedUser">
      <Card>
        <CardHeader><CardTitle>插件</CardTitle></CardHeader>
        <CardContent class="grid gap-2">
          <div v-for="p in plugins" :key="p.id" class="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2.5">
            <div class="min-w-0 flex-1">
              <div class="text-[13px] font-medium text-foreground">{{ p.name || p.id }}</div>
              <div class="truncate text-[12px] text-muted-foreground">{{ p.description || p.id }}</div>
              <div v-if="probes[p.id]" class="text-[12px]" :class="probes[p.id].ok ? 'text-emerald-600' : 'text-destructive'">
                {{ probes[p.id].ok ? '已连接' : '未连接' }}<span v-if="probes[p.id].detail"> · {{ probes[p.id].detail }}</span>
              </div>
            </div>
            <Button size="sm" variant="outline" :disabled="busy === `probe-${p.id}`" @click="probePlugin(p)">重新探测</Button>
            <Switch :model-value="!!p.enabled" :disabled="!canWrite || busy === `plugin-${p.id}`" @update:model-value="(v: boolean) => togglePlugin(p, v)" />
          </div>
          <p v-if="!plugins.length" class="text-[13px] text-muted-foreground">暂无插件目录。</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div class="flex items-center justify-between gap-3">
            <CardTitle>本地引擎（本地 Agent 桥）</CardTitle>
            <Button size="sm" variant="outline" :disabled="busy === 'refresh'" @click="refreshEngines">重新探测</Button>
          </div>
        </CardHeader>
        <CardContent class="grid gap-2">
          <div v-for="e in engines" :key="e.id" class="rounded-lg border border-border px-3 py-2.5">
            <div class="flex flex-wrap items-center gap-3">
              <button type="button" class="min-w-0 flex-1 text-left" @click="expanded[e.id] = !expanded[e.id]">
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
              <Switch :model-value="!!e.enabled" :disabled="!canWrite || busy === `engine-${e.id}`" @update:model-value="(v: boolean) => toggleEngine(e, v)" />
            </div>
            <div v-if="expanded[e.id]" class="mt-2 grid gap-1 border-t border-border pt-2">
              <p v-if="!e.installed" class="text-[12px] text-muted-foreground">本机未安装。安装命令：<code class="rounded bg-muted px-1 py-0.5">{{ e.install }}</code>（自行安装，系统不代装）</p>
              <p v-else-if="!e.chat" class="text-[12px] text-muted-foreground">仅检测到桌面应用、没有非交互调用接口，暂不能接入模型。</p>
              <div v-for="m in e.models ?? []" :key="m.id" class="flex items-center gap-3 py-1">
                <span class="min-w-0 flex-1 truncate text-[13px] text-foreground" :title="modelName(e, m)">{{ modelName(e, m) }}</span>
                <span class="text-[12px] text-muted-foreground">{{ m.enabled ? '展示' : '已隐藏' }}</span>
                <Switch :model-value="!!m.enabled" :disabled="!canWrite || busy === `model-${m.id}`" @update:model-value="(v: boolean) => toggleModel(e, m, v)" />
              </div>
              <p v-if="e.attached && !(e.models?.length)" class="text-[12px] text-muted-foreground">已接入但暂无模型，点同步拉目录。</p>
            </div>
          </div>
          <p v-if="!engines.length" class="text-[13px] text-muted-foreground">未探测到本地引擎。</p>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
