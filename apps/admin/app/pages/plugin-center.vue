<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'

/**
 * 插件中心（自前台插件抽屉迁入）：插件启停/安装/卸载/配置、本地桥接状态
 * 与引擎一键安装。前台侧栏只保留插件 UI slot 入口，不再有管理面。
 * 指纹浏览器拆分（边界项 4）：引擎与平台配置（本地 API 地址/MoreLogin
 * 凭据/连通性探测）归本页下区段；用户发布账号绑定与环境启停留前台。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const plugins = ref<any[]>([])
const bridge = ref<any>(null)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/plugin-center', { silent: true })
    plugins.value = data?.plugins ?? []
    bridge.value = data?.bridge ?? null
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看插件中心（需要 plugins:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const enabledCount = computed(() => plugins.value.filter((p) => p.enabled).length)
const engines = computed<any[]>(() => bridge.value?.engines ?? [])

async function rescan() {
  await api.post('/plugin-center/rescan', {})
  toast.success('已重新扫描插件目录')
  await load()
}
async function togglePlugin(p: any) {
  const res = await api.post(`/plugin-center/${encodeURIComponent(p.id)}/toggle`, { enabled: !p.enabled })
  toast.success(p.enabled ? '插件已停用' : '插件已启用',
    res?.removed_groups ? `已清理 ${res.removed_groups} 个引擎分组` : undefined)
  await load()
}
async function upgradePlugin(p: any) {
  const res = await api.post(`/plugin-center/${encodeURIComponent(p.id)}/upgrade`, {})
  if (res?.ok === false) toast.error('升级失败', res?.message ?? '')
  else {
    toast.success('插件已升级')
    await load()
  }
}
async function uninstallPlugin(p: any) {
  const reason = await confirm({
    title: `卸载插件「${p.name}」？`,
    desc: '将删除外部插件目录与配置；内置插件会被后端拒绝。',
    confirmText: '确认卸载',
    danger: true,
    requireReason: true,
    reasonLabel: '卸载原因',
  })
  if (!reason) return
  const res = await api.post(`/plugin-center/${encodeURIComponent(p.id)}/uninstall`, { reason })
  if (res?.ok === false) toast.error('卸载失败', res?.message ?? '')
  else {
    toast.success('插件已卸载')
    await load()
  }
}

/* GitHub 安装 */
const repo = ref('')
const installing = ref(false)
async function installGithub() {
  if (!repo.value.trim()) return
  installing.value = true
  try {
    const res = await api.post('/plugin-center/install-github', { repo: repo.value.trim() })
    if (res?.ok === false) toast.error('安装失败', res?.message ?? '')
    else {
      toast.success('插件已安装')
      repo.value = ''
      await load()
    }
  } finally {
    installing.value = false
  }
}

/* 配置编辑：按 manifest.settings schema 渲染 */
const configOpen = ref(false)
const configTarget = ref<any>(null)
const configForm = reactive<Record<string, any>>({})
const configBusy = ref(false)
function openConfig(p: any) {
  configTarget.value = p
  for (const key of Object.keys(configForm)) delete configForm[key]
  for (const s of p.settings ?? []) {
    configForm[s.key] = p.config?.[s.key] ?? s.default ?? (s.type === 'boolean' ? false : '')
  }
  configOpen.value = true
}
async function submitConfig() {
  if (!configTarget.value) return
  configBusy.value = true
  try {
    const res = await api.post(`/plugin-center/${encodeURIComponent(configTarget.value.id)}/settings`, {
      settings: { ...configForm },
    })
    if (res?.errors?.length) {
      toast.error('配置未保存', res.errors.map((e: any) => e.message).join('；'))
      return
    }
    toast.success('插件配置已保存')
    configOpen.value = false
    await load()
  } finally {
    configBusy.value = false
  }
}

/* 指纹浏览器平台配置（边界项 4）：只管引擎与平台配置，不碰用户账号绑定 */
const fpVendors = ref<any[]>([])
const fpItems = ref<any[]>([])
const fpForm = reactive<Record<string, string>>({})
const fpError = ref('')
const fpBusy = ref('')
const fpProbe = reactive<Record<string, any>>({})
async function loadFingerprint() {
  fpError.value = ''
  try {
    const data = await api.get('/fingerprint', { silent: true })
    fpVendors.value = data?.vendors ?? []
    fpItems.value = data?.config_items ?? []
    for (const item of fpItems.value) fpForm[item.key] = item.value ?? ''
  } catch (e: any) {
    fpError.value = e?.status === 403 ? '无权限查看指纹浏览器配置（需要 plugins:read）' : (e?.message ?? '加载失败')
  }
}
async function probeFingerprint(v: any) {
  fpBusy.value = `probe:${v.vendor}`
  try {
    fpProbe[v.vendor] = await api.post(`/fingerprint/${encodeURIComponent(v.vendor)}/probe`, {})
  } finally {
    fpBusy.value = ''
  }
}
async function saveFingerprint() {
  const reason = await confirm({
    title: '保存指纹浏览器平台配置？',
    desc: '本地 API 地址与 MoreLogin 凭据改完即时生效；密钥留掩码表示不修改。用户发布账号绑定不受影响。',
    confirmText: '保存配置',
    requireReason: true,
    reasonLabel: '调整原因',
  })
  if (!reason) return
  fpBusy.value = 'save'
  try {
    await api.post('/fingerprint/config', { patch: { ...fpForm }, reason })
    toast.success('指纹浏览器平台配置已保存')
    await loadFingerprint()
  } finally {
    fpBusy.value = ''
  }
}
onMounted(loadFingerprint)

/* 本地桥接引擎 */
async function toggleEngine(e: any) {
  if (!bridge.value?.plugin_id) return
  await api.post(
    `/plugin-center/${encodeURIComponent(bridge.value.plugin_id)}/engines/${encodeURIComponent(e.id)}/toggle`,
    { enabled: e.enabled === false },
  )
  await load()
}
const engineInstalling = ref('')
async function installEngine(e: any) {
  if (!bridge.value?.plugin_id) return
  const reason = await confirm({
    title: `一键安装本地引擎「${e.label ?? e.id}」？`,
    desc: '后端将在本机执行该引擎服务端白名单里的安装命令。',
    confirmText: '开始安装',
    requireReason: true,
    reasonLabel: '安装原因',
  })
  if (!reason) return
  engineInstalling.value = e.id
  try {
    const res = await api.post(
      `/plugin-center/${encodeURIComponent(bridge.value.plugin_id)}/engines/${encodeURIComponent(e.id)}/install`,
      { reason },
    )
    if (res?.ok === false) toast.error('安装启动失败', res?.error ?? '')
    else toast.success(res?.alreadyInstalled ? '引擎已安装' : '安装已启动，稍后刷新查看状态')
  } finally {
    engineInstalling.value = ''
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="插件中心" desc="插件启停、安装卸载、配置与本地桥接（自前台插件抽屉迁入）">
      <template #actions>
        <Button variant="outline" size="sm" @click="rescan">重新扫描</Button>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-3">
      <StatCard label="插件总数" :value="plugins.length" :hint="`已启用 ${enabledCount}`" />
      <StatCard label="本地桥接" :value="bridge ? (bridge.probe?.online ? '在线' : '离线') : '未接入'" :hint="bridge?.probe?.detail ?? 'local-agent-bridge'" />
      <StatCard label="本地引擎" :value="engines.filter((e) => e.installed).length" :hint="`共 ${engines.length} 个候选`" />
    </div>

    <Card>
      <CardHeader><CardTitle>安装插件</CardTitle></CardHeader>
      <CardContent class="flex flex-wrap items-center gap-2">
        <Input v-model="repo" class="max-w-sm" placeholder="GitHub 仓库 owner/repo" />
        <Button size="sm" :disabled="installing || !repo.trim()" @click="installGithub">{{ installing ? '安装中…' : '从 GitHub 安装' }}</Button>
        <span class="text-[13px] text-muted-foreground">本地插件放进项目 plugins/ 目录后点「重新扫描」。</span>
      </CardContent>
    </Card>

    <Card>
      <CardHeader><CardTitle>插件列表</CardTitle></CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !plugins.length" empty-text="暂无插件" @retry="load" />
        <Table v-if="!loading && !error && plugins.length">
          <TableHeader>
            <TableRow>
              <TableHead>插件</TableHead><TableHead>能力</TableHead><TableHead>启用</TableHead>
              <TableHead>安装时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in plugins" :key="p.id">
              <TableCell class="max-w-80">
                <p class="font-medium">{{ p.name }} <span class="font-mono text-[11px] text-muted-foreground">v{{ p.version }}</span></p>
                <p class="line-clamp-2 text-[12px] text-muted-foreground">{{ p.description }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ p.id }}</p>
              </TableCell>
              <TableCell>
                <div class="flex max-w-64 flex-wrap gap-1">
                  <Badge v-for="c in p.capabilities ?? []" :key="c" variant="outline" class="font-mono">{{ c }}</Badge>
                </div>
              </TableCell>
              <TableCell><Switch :model-value="!!p.enabled" @update:model-value="togglePlugin(p)" /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(p.installed_at) }}</TableCell>
              <TableCell class="text-right whitespace-nowrap">
                <Button v-if="p.settings?.length" variant="ghost" size="sm" @click="openConfig(p)">配置</Button>
                <Button v-if="p.source?.type === 'github'" variant="ghost" size="sm" @click="upgradePlugin(p)">升级</Button>
                <Button variant="ghost" size="sm" @click="uninstallPlugin(p)">卸载</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>本地桥接引擎</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          本机 Agent 引擎的检测、启停与一键安装；模型分组接入在「模型中心」。
          <span v-if="bridge?.probe">桥接探测：{{ bridge.probe.online ? '在线' : '离线' }}<span v-if="bridge.probe.detail"> · {{ bridge.probe.detail }}</span></span>
        </p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <div v-if="!engines.length" class="py-8 text-center text-sm text-muted-foreground">
          {{ bridge ? '未检测到本地引擎' : '本地桥接插件未接入' }}
        </div>
        <Table v-else>
          <TableHeader>
            <TableRow><TableHead>引擎</TableHead><TableHead>状态</TableHead><TableHead>版本 / 路径</TableHead><TableHead>启用</TableHead><TableHead class="text-right">操作</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="e in engines" :key="e.id">
              <TableCell class="font-medium">{{ e.label ?? e.name ?? e.id }}</TableCell>
              <TableCell>
                <Badge :variant="e.installed ? 'success' : 'secondary'">{{ e.installed ? '已安装' : '未安装' }}</Badge>
              </TableCell>
              <TableCell class="text-muted-foreground">{{ e.version ?? '' }}<span v-if="e.path" class="block font-mono text-[11px]">{{ e.path }}</span></TableCell>
              <TableCell><Switch :model-value="e.enabled !== false" @update:model-value="toggleEngine(e)" /></TableCell>
              <TableCell class="text-right">
                <Button v-if="!e.installed" variant="ghost" size="sm" :disabled="engineInstalling === e.id" @click="installEngine(e)">
                  {{ engineInstalling === e.id ? '启动中…' : '一键安装' }}
                </Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>指纹浏览器（平台配置）</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          AdsPower / 比特浏览器 / MoreLogin 的引擎地址与凭据归后台维护，改完即时生效；
          用户发布账号绑定与环境启停仍在前台发布页，这里不展示环境名与账号信息。
        </p>
      </CardHeader>
      <CardContent class="grid gap-4">
        <p v-if="fpError" class="text-sm text-destructive">{{ fpError }}</p>
        <template v-else>
          <div class="grid gap-3 sm:grid-cols-3">
            <div v-for="v in fpVendors" :key="v.vendor" class="grid gap-1.5 rounded-lg border border-border p-3">
              <div class="flex items-center justify-between gap-2">
                <p class="font-medium">{{ v.label }}</p>
                <Badge :variant="fpProbe[v.vendor] ? (fpProbe[v.vendor].ok ? 'success' : 'destructive') : 'secondary'">
                  {{ fpProbe[v.vendor] ? (fpProbe[v.vendor].ok ? '连通' : '未连通') : '未探测' }}
                </Badge>
              </div>
              <p class="truncate font-mono text-[11px] text-muted-foreground">{{ v.base_url }}</p>
              <p v-if="fpProbe[v.vendor]" class="text-[12px] text-muted-foreground">
                {{ fpProbe[v.vendor].message }} · 环境 {{ fpProbe[v.vendor].profile_count }} · 运行中 {{ fpProbe[v.vendor].running_count }}
              </p>
              <Button size="sm" variant="outline" :disabled="fpBusy === `probe:${v.vendor}`" @click="probeFingerprint(v)">
                {{ fpBusy === `probe:${v.vendor}` ? '探测中…' : '连通性探测' }}
              </Button>
            </div>
          </div>
          <div class="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
            <div v-for="item in fpItems" :key="item.key" class="grid gap-1.5">
              <Label>{{ item.label }}</Label>
              <Input
                v-model="fpForm[item.key]"
                :type="item.secret ? 'password' : 'text'"
                :placeholder="item.default || ''"
                autocomplete="off"
              />
              <p class="text-[12px] text-muted-foreground">
                {{ item.desc }}<span v-if="item.secret">（只回掩码，留掩码不修改）</span>
                <span v-if="item.source"> · 来源 {{ item.source }}</span>
              </p>
            </div>
          </div>
          <div>
            <Button size="sm" :disabled="fpBusy === 'save' || !fpItems.length" @click="saveFingerprint">
              {{ fpBusy === 'save' ? '保存中…' : '保存平台配置' }}
            </Button>
          </div>
        </template>
      </CardContent>
    </Card>

    <Dialog v-model:open="configOpen" :title="`插件配置 · ${configTarget?.name ?? ''}`" class="max-w-lg">
      <div class="grid gap-3">
        <div v-for="s in configTarget?.settings ?? []" :key="s.key" class="grid gap-1.5">
          <Label>{{ s.label }}<span v-if="s.required" class="text-destructive"> *</span></Label>
          <Select
            v-if="s.type === 'select'"
            v-model="configForm[s.key]"
            :options="(s.options ?? []).map((o: any) => typeof o === 'string' ? { value: o, label: o } : { value: String(o.value), label: o.label })"
          />
          <label v-else-if="s.type === 'boolean'" class="flex items-center gap-2 text-[13px]">
            <Switch v-model="configForm[s.key]" />{{ s.help ?? '启用' }}
          </label>
          <Textarea v-else-if="s.type === 'text'" v-model="configForm[s.key]" :placeholder="s.placeholder ?? ''" />
          <Input
            v-else v-model="configForm[s.key]"
            :type="s.type === 'password' || s.sensitive ? 'password' : s.type === 'number' ? 'number' : 'text'"
            :placeholder="s.placeholder ?? ''" autocomplete="off"
          />
          <p v-if="s.help && s.type !== 'boolean'" class="text-[12px] text-muted-foreground">{{ s.help }}</p>
        </div>
        <p v-if="!configTarget?.settings?.length" class="text-sm text-muted-foreground">该插件无可配置项。</p>
      </div>
      <template #footer>
        <Button variant="outline" @click="configOpen = false">取消</Button>
        <Button :disabled="configBusy" @click="submitConfig">{{ configBusy ? '保存中…' : '保存配置' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
