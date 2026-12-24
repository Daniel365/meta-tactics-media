<script setup lang="ts">
import { ChevronRight } from 'lucide-vue-next'

/**
 * 我的模型（管理员独立插件中心，2026-12-24 定版）：
 * 管理员自己的 BYOK 供应商 + 本地桥接组 + 平台供给只读，树形表形态复用 3100 /models，
 * 与用户端模型互不可见。owner 由后端按管理员登录态推导，前端不传 owner。
 *
 * 接口契约（按现有 /admin/plugin-center 扩展，镜像用户端 /my/models，后端并行实现）：
 *   GET    /plugin-center/models/instances → { byok, bridge, platform, can_write? }
 *   POST   /plugin-center/models/instances
 *   PUT    /plugin-center/models/instances/:id
 *   GET    /plugin-center/models/instances/:id/delete-preview
 *   DELETE /plugin-center/models/instances/:id
 *   GET    /plugin-center/models/templates → { items }
 *   POST   /plugin-center/models/discover | detect-protocol | test
 *   桥接展示/同步/断开复用既有：
 *   POST   /plugin-center/plugins/local-agent-bridge/engines/:engineId/models/:modelRowId/toggle
 *   POST   /plugin-center/plugins/local-agent-bridge/engines/:engineId/sync | detach
 *   GET    /plugin-center/plugins/local-agent-bridge/engines/:engineId/detach-preview（缺则前端容错跳过预览）
 * 后端未上线前本页会明示读取失败，不假装有数据。
 */
const api = useAdminApi()
const toast = useToast()
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const canWrite = ref(true)
const byok = ref<any[]>([])
const bridge = ref<any[]>([])
const platform = ref<any[]>([])
const editingId = ref('')
const addOpen = ref(false)
const addedSlugs = computed(() => new Set(byok.value.map((i: any) => i.template_slug)))
const q = ref('')

const KIND_LABEL: Record<string, string> = {
  text: '文本', chat: '文本', image: '图像', video: '视频', tts: '语音合成', stt: '语音转写',
}
const kindLabel = (k: string) => KIND_LABEL[k] ?? k
const matches = (kw: string, parts: any[]) =>
  parts.filter(Boolean).join(' ').toLowerCase().includes(kw)
function filterInstances(kw: string, instances: any[]) {
  if (!kw) return instances
  const out: any[] = []
  for (const inst of instances) {
    if (matches(kw, [inst.label, inst.supplier])) { out.push(inst); continue }
    const models = inst.models.filter((m: any) => matches(kw, [m.label, m.model_id, m.key, inst.label]))
    if (models.length) out.push({ ...inst, models, enabled: models.filter((m: any) => m.enabled).length })
  }
  return out
}
const tree = computed(() => {
  const kw = q.value.trim().toLowerCase()
  const platformByProvider = new Map<string, any[]>()
  for (const m of platform.value) {
    const provider = m.provider || '平台供给'
    if (!platformByProvider.has(provider)) platformByProvider.set(provider, [])
    platformByProvider.get(provider)!.push(m)
  }
  const sources = [
    {
      key: 'src:byok', kind: 'byok', label: '我的供应商', badge: 'BYOK', statusLabel: '启用',
      instances: byok.value.map((inst: any) => ({
        key: `byok:${inst.id}`, label: inst.name, raw: inst,
        sub: `密钥 …${inst.secret_hint || '未设置'}`,
        supplier: inst.endpoint, models: inst.models ?? [],
        disabled: inst.status === 'disabled',
        statusText: inst.status === 'disabled' ? '已停用' : '已连接',
        enabled: (inst.models ?? []).filter((m: any) => m.enabled).length,
      })),
    },
    {
      key: 'src:bridge', kind: 'bridge', label: '本地桥接', badge: '我的插件', statusLabel: '展示',
      instances: bridge.value.map((g: any) => ({
        key: `bridge:${g.key}`, label: g.label, raw: g,
        sub: g.version || '', supplier: g.provider,
        models: g.models ?? [],
        disabled: g.enabled === false,
        statusText: g.enabled === false ? '已停用' : '已连接',
        enabled: (g.models ?? []).filter((m: any) => m.enabled).length,
      })),
    },
    {
      key: 'src:platform', kind: 'platform', label: '平台供给', badge: '只读', statusLabel: '可用',
      instances: [...platformByProvider.entries()].map(([provider, models]) => ({
        key: `platform:${provider}`, label: provider, raw: null,
        sub: '', supplier: provider, models,
        disabled: !models.some((m: any) => m.enabled),
        statusText: models.some((m: any) => m.enabled) ? '可用' : '已停用',
        enabled: models.filter((m: any) => m.enabled).length,
      })),
    },
  ]
  return sources.map((src) => {
    const instances = filterInstances(kw, src.instances)
    return {
      ...src, instances,
      count: instances.reduce((n: number, i: any) => n + i.models.length, 0),
      enabled: instances.reduce((n: number, i: any) => n + i.enabled, 0),
    }
  })
})
const totalModels = computed(() =>
  byok.value.reduce((n: number, i: any) => n + (i.models?.length ?? 0), 0)
  + bridge.value.reduce((n: number, g: any) => n + (g.models?.length ?? 0), 0)
  + platform.value.length)
const totalEnabled = computed(() =>
  byok.value.reduce((n: number, i: any) => n + (i.models ?? []).filter((m: any) => m.enabled).length, 0)
  + bridge.value.reduce((n: number, g: any) => n + (g.models ?? []).filter((m: any) => m.enabled).length, 0)
  + platform.value.filter((m: any) => m.enabled).length)

/* 展开状态：来源默认展开；BYOK/平台实例默认展开，桥接分组默认收起（模型多）；搜索时强制展开 */
const closedSources = ref<Set<string>>(new Set())
const openInstances = ref<Set<string>>(new Set())
const closedInstances = ref<Set<string>>(new Set())
function isOpen(key: string) {
  if (q.value.trim()) return true
  if (key.startsWith('src:')) return !closedSources.value.has(key)
  if (openInstances.value.has(key)) return true
  if (closedInstances.value.has(key)) return false
  return !key.startsWith('bridge:')
}
function toggleNode(key: string) {
  if (key.startsWith('src:')) {
    const next = new Set(closedSources.value)
    if (next.has(key)) next.delete(key); else next.add(key)
    closedSources.value = next
    return
  }
  const open = new Set(openInstances.value)
  const closed = new Set(closedInstances.value)
  if (isOpen(key)) { open.delete(key); closed.add(key) }
  else { closed.delete(key); open.add(key) }
  openInstances.value = open
  closedInstances.value = closed
}
function expandAll() {
  closedSources.value = new Set()
  closedInstances.value = new Set()
  openInstances.value = new Set(tree.value.flatMap((s) => s.instances.map((i: any) => i.key)))
}
function collapseAll() {
  closedSources.value = new Set(tree.value.map((s) => s.key))
}

const emptyDraft = () => ({
  name: '', template_slug: 'custom', endpoint: '', api_key: '', icon: '',
  secret_hint: '', models: [] as any[], discovered: [] as any[],
  advanced: {
    timeout_ms: 60000, max_retries: 2, retry_backoff: 'exponential', fallback: 'none',
    protocol: 'openai_chat', context_window: 0, max_output: 0,
  },
})
const draft = reactive<any>(emptyDraft())

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/plugin-center/models/instances', { silent: true })
    byok.value = data?.byok ?? []
    bridge.value = data?.bridge ?? []
    platform.value = data?.platform ?? []
    if (typeof data?.can_write === 'boolean') canWrite.value = data.can_write
  } catch (e: any) {
    error.value = e?.status === 403
      ? '无权限查看我的模型（缺 models:read）'
      : e?.status === 404
        ? '管理员模型接口尚未上线（后端 /admin/plugin-center/models/* 待实现），上线后本页自动可用'
        : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

function toggleEdit(inst: any) {
  editingId.value = inst.id
  Object.assign(draft, emptyDraft(), {
    name: inst.name, template_slug: inst.template_slug, endpoint: inst.endpoint, icon: inst.icon ?? '',
    secret_hint: inst.secret_hint, advanced: { ...emptyDraft().advanced, ...(inst.advanced ?? {}) },
    models: (inst.models ?? []).map((m: any) => ({ model_id: m.model_id, label: m.label, kinds: m.kinds, enabled: m.enabled })),
  })
}
function cancelEdit() {
  editingId.value = ''
}
function payload() {
  return {
    name: draft.name.trim(), template_slug: draft.template_slug, endpoint: draft.endpoint.trim(), icon: draft.icon,
    ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
    models: draft.models, advanced: draft.advanced,
  }
}
async function saveEdit() {
  busy.value = true
  try {
    await api.put(`/plugin-center/models/instances/${encodeURIComponent(editingId.value)}`, payload())
    toast.success('供应商已保存')
    cancelEdit()
    await load()
  } catch { /* api 层已 toast */ } finally { busy.value = false }
}
async function discover() {
  busy.value = true
  try {
    const res = await api.post('/plugin-center/models/discover', {
      endpoint: draft.endpoint.trim(), template_slug: draft.template_slug, protocol: draft.advanced.protocol,
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
      ...(editingId.value ? { instance_id: editingId.value } : {}),
    })
    if (res?.error) { toast.error('获取可用模型失败', res.error); return }
    draft.discovered = res?.models ?? []
    toast.success(draft.discovered.length ? `获取到 ${draft.discovered.length} 个可用模型，勾选后并入列表` : '该端点未返回模型目录，可手填模型 ID')
  } catch { /* api 层已 toast */ } finally { busy.value = false }
}
async function detect() {
  busy.value = true
  try {
    const res = await api.post('/plugin-center/models/detect-protocol', {
      endpoint: draft.endpoint.trim(),
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : { instance_id: editingId.value }),
    })
    if (res?.protocol) {
      draft.advanced.protocol = res.protocol
      draft.discovered = res.models ?? draft.discovered
      toast.success(`已识别协议，获取到 ${res.model_count} 个模型`)
    } else toast.error('未能识别协议，请手动选择', res?.error)
  } catch { /* api 层已 toast */ } finally { busy.value = false }
}
async function test() {
  busy.value = true
  try {
    const res = await api.post('/plugin-center/models/test', {
      endpoint: draft.endpoint.trim(), protocol: draft.advanced.protocol,
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : { instance_id: editingId.value }),
      model_id: draft.models[0]?.model_id,
    })
    if (res?.models?.length) draft.discovered = res.models
    if (res?.ok) toast.success(res.detail ?? '测试成功')
    else toast.error(res?.detail ?? '测试失败')
  } catch { /* api 层已 toast */ } finally { busy.value = false }
}
async function deleteInstance(inst: any) {
  const preview = await api.get(`/plugin-center/models/instances/${encodeURIComponent(inst.id)}/delete-preview`, { silent: true }).catch(() => null)
  const routes = preview?.affected_routes?.length ?? 0
  if (!confirm(`删除供应商「${inst.name}」？将级联删除 ${preview?.model_count ?? inst.model_count ?? inst.models?.length ?? 0} 个模型、影响 ${routes} 条路由，密钥一并销毁，不可恢复。`)) return
  try {
    await api.del(`/plugin-center/models/instances/${encodeURIComponent(inst.id)}`)
    toast.success('供应商已删除，密钥已销毁')
    await load()
  } catch { /* api 层已 toast */ }
}
const engineBase = (g: any) => `/plugin-center/plugins/local-agent-bridge/engines/${encodeURIComponent(g.provider)}`
async function toggleBridgeModel(g: any, m: any, enabled: boolean) {
  try {
    await api.post(`${engineBase(g)}/models/${encodeURIComponent(m.id)}/toggle`, { enabled })
    m.enabled = enabled
    g.shown_count = g.models.filter((x: any) => x.enabled).length
  } catch { /* api 层已 toast */ }
}
async function syncBridge(g: any) {
  busy.value = true
  try {
    const res = await api.post(`${engineBase(g)}/sync`, {})
    toast.success(`已同步：新增 ${res?.added ?? 0}，移除 ${res?.removed ?? 0}`)
    await load()
  } catch { /* api 层已 toast */ } finally { busy.value = false }
}
async function detachBridge(g: any) {
  const preview = await api.get(`${engineBase(g)}/detach-preview`, { silent: true }).catch(() => null)
  const routes = preview?.affected_routes?.length ?? 0
  if (!confirm(`断开「${g.label}」？将整组删除 ${preview?.model_count ?? g.model_count ?? g.models?.length ?? 0} 个下级模型、清理 ${routes} 条路由。只删管理员名下这一组，不卸载本机 CLI，不影响用户端与其它引擎组。`)) return
  try {
    const res = await api.post(`${engineBase(g)}/detach`, {})
    toast.success(`已断开，删除 ${res?.removed_models ?? 0} 个模型`)
    await load()
  } catch { /* api 层已 toast */ }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="我的模型" desc="供应商卡归管理员本人：自带 Key（BYOK）与本地桥接只挂你的管理员账号，平台供给只读；与用户端模型不互通">
      <template #actions>
        <NuxtLink to="/plugin-center"><Button size="sm" variant="outline">我的插件</Button></NuxtLink>
        <Button size="sm" :disabled="!canWrite" @click="addOpen = true">＋ 添加供应商</Button>
      </template>
    </PageHeader>

    <div v-if="error" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ error }}<button class="ml-2 underline" @click="load">重试</button>
    </div>
    <p v-else-if="loading" class="py-8 text-center text-[13px] text-muted-foreground">加载中…</p>

    <!-- 统一树形列表：来源 → 实例/分组 → 模型（BYOK / 本地桥接 / 平台供给合并一张表，同 3100 形态） -->
    <section v-else class="overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <header class="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 sm:px-5">
        <div class="grid min-w-0 gap-1">
          <h2 class="text-[15px] font-semibold leading-snug tracking-tight sm:text-[16px]">全部模型</h2>
          <p class="text-[12.5px] leading-relaxed text-muted-foreground">
            按来源 → 实例 → 模型展开；共 {{ totalModels }} 个模型，展示/可用 {{ totalEnabled }} 个。
            本地桥接的展示开关与「我的插件」同一份，断开整组删下级模型。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <input
            v-model="q" class="h-9 w-52 rounded-md border border-border bg-background px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            placeholder="按名称 / 模型 ID / 供应商搜索"
          />
          <Button variant="ghost" size="sm" @click="expandAll">展开全部</Button>
          <Button variant="ghost" size="sm" @click="collapseAll">收起全部</Button>
        </div>
      </header>

      <div class="overflow-x-auto border-t border-border">
        <table class="w-full min-w-[880px] border-collapse text-[13px]">
          <thead>
            <tr class="bg-muted/40 text-left text-[12px] text-muted-foreground">
              <th class="px-3 py-2 font-medium">来源 / 实例 / 模型</th>
              <th class="px-3 py-2 font-medium">类型</th>
              <th class="px-3 py-2 font-medium">供应商</th>
              <th class="px-3 py-2 font-medium">扣分</th>
              <th class="px-3 py-2 font-medium">展示 / 状态</th>
              <th class="px-3 py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="src in tree" :key="src.key">
              <tr class="cursor-pointer border-t border-border bg-muted/40 font-medium hover:bg-muted/60" @click="toggleNode(src.key)">
                <td class="px-3 py-2.5">
                  <span class="flex items-center gap-1.5">
                    <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(src.key) && 'rotate-90'" />
                    {{ src.label }}
                    <Badge variant="secondary">来源</Badge>
                    <Badge variant="outline">{{ src.badge }}</Badge>
                    <span class="text-[12px] font-normal text-muted-foreground">{{ src.instances.length }} 个实例 · {{ src.count }} 个模型</span>
                  </span>
                </td>
                <td class="px-3 py-2.5 text-muted-foreground">—</td>
                <td class="px-3 py-2.5 text-muted-foreground">—</td>
                <td class="px-3 py-2.5 text-muted-foreground">—</td>
                <td class="px-3 py-2.5 text-muted-foreground">{{ src.statusLabel }} {{ src.enabled }}/{{ src.count }}</td>
                <td class="px-3 py-2.5" />
              </tr>

              <template v-if="isOpen(src.key)">
                <tr v-if="!src.instances.length" class="border-t border-border">
                  <td colspan="6" class="px-3 py-3">
                    <p class="pl-14 text-[12.5px] text-muted-foreground">
                      <template v-if="q.trim()">该来源下没有匹配的模型。</template>
                      <template v-else-if="src.kind === 'byok'">还没有供应商，点右上角「添加供应商」自备 Key 接入。</template>
                      <template v-else-if="src.kind === 'bridge'">还没有接入桥接组，去 <NuxtLink to="/plugin-center" class="underline">我的插件</NuxtLink> 接入本地引擎。</template>
                      <template v-else>暂无平台供给模型。</template>
                    </p>
                  </td>
                </tr>

                <template v-for="inst in src.instances" :key="inst.key">
                  <tr class="cursor-pointer border-t border-border hover:bg-muted/40" @click="toggleNode(inst.key)">
                    <td class="px-3 py-2.5">
                      <span class="flex min-w-0 items-center gap-1.5 pl-7">
                        <ChevronRight class="size-4 shrink-0 text-muted-foreground transition-transform" :class="isOpen(inst.key) && 'rotate-90'" />
                        <span class="grid size-6 shrink-0 place-items-center rounded-md border border-border bg-background text-[12px] font-semibold">{{ (inst.label || '?').slice(0, 1) }}</span>
                        <span class="truncate font-medium" :title="inst.label">{{ inst.label }}</span>
                        <Badge variant="outline">{{ src.kind === 'bridge' ? '分组' : '实例' }}</Badge>
                        <span class="shrink-0 text-[12px] text-muted-foreground">
                          {{ inst.models.length }} 个模型<template v-if="inst.sub"> · {{ inst.sub }}</template>
                        </span>
                      </span>
                    </td>
                    <td class="px-3 py-2.5 text-muted-foreground">—</td>
                    <td class="max-w-[200px] truncate px-3 py-2.5 text-muted-foreground" :title="inst.supplier">{{ inst.supplier || '—' }}</td>
                    <td class="px-3 py-2.5 text-muted-foreground">—</td>
                    <td class="whitespace-nowrap px-3 py-2.5">
                      <span class="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                        <span :class="['h-2 w-2 shrink-0 rounded-full', inst.disabled ? 'bg-muted-foreground' : 'bg-emerald-500']" />
                        {{ inst.statusText }} · {{ src.statusLabel }} {{ inst.enabled }}/{{ inst.models.length }}
                      </span>
                    </td>
                    <td class="whitespace-nowrap px-3 py-2.5 text-right" @click.stop>
                      <template v-if="src.kind === 'byok'">
                        <Button size="sm" variant="outline" :disabled="!canWrite" @click="toggleEdit(inst.raw)">编辑</Button>
                        <Button size="sm" variant="ghost" :disabled="!canWrite" @click="deleteInstance(inst.raw)">删除</Button>
                      </template>
                      <template v-else-if="src.kind === 'bridge'">
                        <Button size="sm" variant="ghost" :disabled="busy || !canWrite" @click="syncBridge(inst.raw)">同步</Button>
                        <Button size="sm" variant="ghost" :disabled="!canWrite" @click="detachBridge(inst.raw)">断开</Button>
                      </template>
                      <span v-else class="text-muted-foreground">—</span>
                    </td>
                  </tr>

                  <template v-if="isOpen(inst.key)">
                    <tr v-if="!inst.models.length" class="border-t border-border">
                      <td colspan="6" class="px-3 py-3">
                        <p class="pl-14 text-[12.5px] text-muted-foreground">
                          <template v-if="src.kind === 'bridge'">组内暂无模型，点「同步」拉取引擎目录。</template>
                          <template v-else-if="src.kind === 'byok'">该供应商还没有模型，点「编辑」添加或获取可用模型。</template>
                          <template v-else>暂无模型。</template>
                        </p>
                      </td>
                    </tr>
                    <tr v-for="m in inst.models" :key="m.id" class="border-t border-border hover:bg-muted/30">
                      <td class="px-3 py-2.5">
                        <div class="min-w-0 pl-14">
                          <p class="truncate font-medium" :title="m.label">
                            {{ m.label }}
                            <Badge v-if="m.builtin" variant="secondary" class="ml-1">内置</Badge>
                          </p>
                          <p class="truncate font-mono text-[11px] text-muted-foreground" :title="m.model_id || m.key">{{ m.model_id || m.key }}</p>
                        </div>
                      </td>
                      <td class="whitespace-nowrap px-3 py-2.5">
                        <Badge v-for="k in (m.kinds ?? [])" :key="k" variant="secondary" class="mr-1">{{ kindLabel(k) }}</Badge>
                        <span v-if="!(m.kinds ?? []).length" class="text-muted-foreground">—</span>
                      </td>
                      <td class="max-w-[200px] truncate px-3 py-2.5 text-muted-foreground" :title="inst.label">{{ inst.label }}</td>
                      <td class="whitespace-nowrap px-3 py-2.5">
                        <Badge v-if="src.kind === 'platform'" variant="outline">×{{ m.credit_multiplier ?? 1 }}</Badge>
                        <span v-else class="text-muted-foreground">免费</span>
                      </td>
                      <td class="whitespace-nowrap px-3 py-2.5">
                        <span v-if="src.kind === 'bridge'" class="inline-flex items-center gap-2">
                          <Switch :model-value="!!m.enabled" :disabled="!canWrite" @update:model-value="(v: boolean) => toggleBridgeModel(inst.raw, m, v)" />
                          <span class="text-[12px] text-muted-foreground">{{ m.enabled ? '已展示' : '已隐藏' }}</span>
                        </span>
                        <span v-else class="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
                          <span :class="['h-2 w-2 shrink-0 rounded-full', m.enabled ? 'bg-emerald-500' : 'bg-muted-foreground']" />
                          {{ src.kind === 'platform' ? (m.enabled ? '可用' : '已停用') : (m.enabled ? '已启用' : '已停用') }}
                        </span>
                      </td>
                      <td class="px-3 py-2.5 text-right text-muted-foreground">—</td>
                    </tr>
                  </template>
                </template>
              </template>
            </template>
            <tr v-if="q.trim() && !tree.some((s) => s.count)" class="border-t border-border">
              <td colspan="6" class="px-3 py-6 text-center text-[13px] text-muted-foreground">没有匹配「{{ q.trim() }}」的模型，换个关键词试试。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <AdminAddProviderDialog v-model="addOpen" :added-slugs="addedSlugs" @saved="load" />
    <Dialog
      :open="!!editingId" title="编辑供应商" class="sm:max-w-2xl"
      @update:open="(v: boolean) => { if (!v) cancelEdit() }"
    >
      <AdminModelInstanceForm
        :draft="draft" :busy="busy"
        @discover="discover" @detect="detect" @test="test"
        @cancel="cancelEdit" @save="saveEdit"
      />
    </Dialog>
  </div>
</template>
