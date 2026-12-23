<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import type { BootstrapEnvItem, ConfigGroup } from '~/types/admin'

/**
 * 配置中心（专门页）：所有运行时配置统一在此维护。
 * - 动态配置：GET /configs 分组+脱敏，逐项编辑/版本/回滚由 ConfigEditor 承担；
 *   来源明示 页面覆盖(db) > 环境变量(env 回落) > 默认值，敏感项加密落库只写。
 * - 运行时 env 配置：GET /env-configs（旧注册表分组，模型网关/指纹浏览器/
 *   采集预算/自动采集等），保存走 POST /system-ops/config，敏感项掩码只写。
 * - 引导项（端口/DB/主密钥/初始管理员）：只能放 .env，本页只读明示是否已配置。
 * 支付渠道配置（payment.*）不在此重复展示，统一在「支付配置」专页维护。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const groups = ref<ConfigGroup[]>([])
const bootstrap = ref<BootstrapEnvItem[]>([])
const q = ref('')

/* ---- 运行时 env 配置区 ---- */
const envGroups = ref<any[]>([])
const envError = ref('')
const drafts = reactive<Record<string, string>>({})
const savingEnv = ref(false)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/configs', { silent: true })
    groups.value = (data?.groups ?? []).filter(
      (g: ConfigGroup) => g.component !== 'payment' && !g.component.startsWith('payment.'),
    )
    bootstrap.value = data?.bootstrap ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看配置中心（需要 config:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
  await loadEnv()
}

async function loadEnv() {
  envError.value = ''
  try {
    const data = await api.get('/env-configs', { silent: true })
    envGroups.value = data?.groups ?? []
    for (const g of envGroups.value) {
      for (const item of g.items ?? []) {
        // 敏感项草稿留空（掩码不回填）；引导项只读不进草稿
        drafts[item.key] = item.secret || item.bootstrap ? '' : String(item.value ?? '')
      }
    }
  } catch (e: any) {
    envError.value = e?.status === 403 ? '无权限查看运行时 env 配置（需要 system:read）' : (e?.message ?? '加载失败')
  }
}
onMounted(load)

const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase()
  if (!kw) return groups.value
  return groups.value
    .map((g) => ({
      ...g,
      items: g.items.filter((i) =>
        i.key.toLowerCase().includes(kw) || i.label.includes(kw) || (i.desc ?? '').includes(kw)
        || (i.env_name ?? '').toLowerCase().includes(kw)),
    }))
    .filter((g) => g.items.length)
})
const totalCount = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
const configuredCount = computed(() => groups.value.reduce((n, g) => n + g.items.filter((i) => i.configured).length, 0))

const sourceLabel = (s: string) => (s === 'db' ? '页面覆盖' : s === 'env' ? '环境变量' : '默认值')

function changedItems() {
  const patch: Record<string, string> = {}
  for (const g of envGroups.value) {
    for (const item of g.items ?? []) {
      if (item.bootstrap) continue
      const draft = drafts[item.key] ?? ''
      if (item.secret) {
        if (draft.trim()) patch[item.key] = draft.trim()
      } else if (draft !== String(item.value ?? '')) {
        patch[item.key] = draft
      }
    }
  }
  return patch
}
const changedCount = computed(() => Object.keys(changedItems()).length)

async function saveEnv() {
  const patch = changedItems()
  if (!Object.keys(patch).length) return
  const reason = await confirm({
    title: `保存 ${Object.keys(patch).length} 项运行时配置？`,
    desc: `将更新：${Object.keys(patch).join('、')}。敏感项加密落库、只显示掩码；标「改后需重启」的项重启后端后生效。`,
    confirmText: '确认保存',
    requireReason: true,
    reasonLabel: '修改原因',
  })
  if (!reason) return
  savingEnv.value = true
  try {
    await api.post('/system-ops/config', { patch, reason })
    toast.success('运行时配置已保存')
    await loadEnv()
  } finally {
    savingEnv.value = false
  }
}

async function resetEnvItem(item: any) {
  const reason = await confirm({
    title: `重置「${item.label}」？`,
    desc: '删除页面覆盖值，回落到环境变量 / 代码默认值。',
    confirmText: '确认重置',
    requireReason: true,
    reasonLabel: '重置原因',
  })
  if (!reason) return
  await api.post(`/system-ops/config/${encodeURIComponent(item.key)}/reset`, { reason })
  toast.success('已重置')
  await loadEnv()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="配置中心" desc="所有运行时配置统一维护：页面覆盖 > 环境变量回落 > 默认值；敏感项加密落库、脱敏只写，改配置必填原因">
      <template #actions>
        <Badge variant="secondary">动态配置已配置 {{ configuredCount }} / {{ totalCount }} 项</Badge>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
      <span>微信 / 支付宝商户参数、沙箱与回调地址不在这里重复维护。</span>
      <Button variant="outline" size="sm" @click="navigateTo('/payment')">去支付配置</Button>
      <span>采集通道状态与自动采集调度执行在「系统运维」；配置本身都在本页改。</span>
      <Button variant="outline" size="sm" @click="navigateTo('/system-ops')">去系统运维</Button>
    </div>

    <div class="relative max-w-sm">
      <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="q" class="pl-8" placeholder="按 key / 名称 / env 变量名搜索动态配置" />
    </div>

    <DataState :loading="loading" :error="error" :empty="!loading && !error && !filtered.length" empty-text="没有匹配的配置项" @retry="load" />

    <Card v-for="group in filtered" :key="group.component">
      <CardHeader>
        <CardTitle>{{ group.label }}</CardTitle>
        <p class="font-mono text-[11px] text-muted-foreground">{{ group.component }} · {{ group.items.length }} 项</p>
      </CardHeader>
      <CardContent>
        <ConfigEditor :items="group.items" @saved="load" />
      </CardContent>
    </Card>

    <!-- 运行时 env 配置（旧注册表分组） -->
    <div class="grid gap-1 pt-2">
      <h2 class="text-base font-semibold">运行时环境配置</h2>
      <p class="text-[13px] text-muted-foreground">
        模型网关、指纹浏览器、采集预算、自动采集等 env 型配置：页面保存后覆盖环境变量，重置回落 env / 默认值；敏感项加密落库、只回掩码。
      </p>
    </div>
    <p v-if="envError" class="text-[13px] text-destructive">{{ envError }}</p>
    <Card v-for="group in envGroups" :key="group.key">
      <CardHeader>
        <CardTitle>{{ group.label }}</CardTitle>
        <p class="text-[13px] text-muted-foreground">{{ group.desc }}</p>
      </CardHeader>
      <CardContent class="grid gap-4">
        <div v-for="item in group.items" :key="item.key" class="grid gap-1.5 sm:grid-cols-[220px_1fr_auto] sm:items-start">
          <div>
            <Label>{{ item.label }}</Label>
            <p class="font-mono text-[11px] text-muted-foreground">{{ item.key }}</p>
            <p class="text-[12px] text-muted-foreground">{{ item.desc }}</p>
            <div class="mt-1 flex flex-wrap gap-1">
              <Badge variant="outline">{{ item.bootstrap ? '引导项 · .env' : sourceLabel(item.source) }}</Badge>
              <Badge v-if="item.secret" variant="secondary">敏感 · 掩码</Badge>
              <Badge v-if="item.restart_required" variant="warning">改后需重启</Badge>
              <Badge v-if="!item.configured" variant="warning">未配置</Badge>
            </div>
          </div>
          <div class="grid gap-1">
            <p v-if="item.bootstrap" class="pt-1.5 text-[13px] text-muted-foreground">
              {{ item.configured ? '已在 .env 配置（值不回显）' : '未在 .env 配置，使用默认值' }}，修改需编辑 .env 后重启后端。
            </p>
            <Select
              v-else-if="item.options?.length"
              v-model="drafts[item.key]"
              :options="item.options.map((o: any) => ({ value: String(o.value), label: o.label }))"
            />
            <div v-else-if="item.type === 'switch'" class="flex items-center gap-2 pt-1.5">
              <Switch
                :model-value="['on', '1', 'true', 'yes'].includes(String(drafts[item.key]).toLowerCase())"
                @update:model-value="(v: boolean) => (drafts[item.key] = v ? 'on' : 'off')"
              />
              <span class="text-[13px] text-muted-foreground">{{ drafts[item.key] }}</span>
            </div>
            <Input
              v-else
              v-model="drafts[item.key]"
              :type="item.secret ? 'password' : item.type === 'number' ? 'number' : 'text'"
              :placeholder="item.secret ? (item.configured ? `已配置 ${item.value}，填新值才覆盖` : '未配置，填写后保存') : (item.default ? `默认 ${item.default}` : '')"
              autocomplete="off"
            />
          </div>
          <Button v-if="item.source === 'db' && !item.bootstrap" variant="ghost" size="sm" @click="resetEnvItem(item)">重置</Button>
          <span v-else />
        </div>
      </CardContent>
    </Card>
    <div v-if="envGroups.length" class="sticky bottom-4 flex items-center justify-end gap-3 rounded-md border bg-background/90 px-4 py-3 shadow-sm backdrop-blur">
      <span class="text-[13px] text-muted-foreground">{{ changedCount ? `已改 ${changedCount} 项未保存` : '无未保存修改' }}</span>
      <Button size="sm" :disabled="!changedCount || savingEnv" @click="saveEnv">{{ savingEnv ? '保存中…' : '保存运行时配置' }}</Button>
    </div>

    <!-- 引导项只读明示 -->
    <Card v-if="bootstrap.length">
      <CardHeader>
        <CardTitle>引导项（.env）</CardTitle>
        <p class="text-[13px] text-muted-foreground">
          启动必需项只能放 apps/api/.env（或进程环境），改后重启后端；本页只明示是否已配置，不回显值、不可编辑。
        </p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div v-for="item in bootstrap" :key="item.key" class="flex flex-wrap items-center gap-2">
          <span class="min-w-44 text-sm font-medium">{{ item.label }}</span>
          <span class="font-mono text-[11px] text-muted-foreground">{{ item.key }}</span>
          <Badge :variant="item.configured ? 'success' : 'warning'">{{ item.configured ? '已配置' : '未配置' }}</Badge>
          <span class="text-[12px] text-muted-foreground">{{ item.desc }}</span>
        </div>
      </CardContent>
    </Card>
  </div>
</template>
