<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import type { ConfigGroup } from '~/types/admin'

/**
 * 配置中心：GET /configs 分组+脱敏，逐项编辑/版本/回滚由 ConfigEditor 承担。
 * 支付渠道配置（payment.*）不在此重复展示，统一在「支付配置」专页维护
 * （渠道参数、沙箱、回调地址、自检），避免两处改同一份配置。
 */
const api = useAdminApi()

const loading = ref(true)
const error = ref('')
const groups = ref<ConfigGroup[]>([])
const q = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/configs', { silent: true })
    groups.value = (data?.groups ?? []).filter(
      (g: ConfigGroup) => g.component !== 'payment' && !g.component.startsWith('payment.'),
    )
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看配置中心（需要 config:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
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
        i.key.toLowerCase().includes(kw) || i.label.includes(kw) || (i.desc ?? '').includes(kw)),
    }))
    .filter((g) => g.items.length)
})
const totalCount = computed(() => groups.value.reduce((n, g) => n + g.items.length, 0))
const configuredCount = computed(() => groups.value.reduce((n, g) => n + g.items.filter((i) => i.configured).length, 0))
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="配置中心" desc="除支付渠道外的动态配置：分组表单编辑，敏感项脱敏只写，改配置必填原因并记版本">
      <template #actions>
        <Badge variant="secondary">已配置 {{ configuredCount }} / {{ totalCount }} 项</Badge>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
      <span>微信 / 支付宝商户参数、沙箱与回调地址不在这里重复维护。</span>
      <Button variant="outline" size="sm" @click="navigateTo('/payment')">去支付配置</Button>
      <span>环境变量、采集通道与自动采集调度在「系统运维」维护，与本页动态配置分工。</span>
      <Button variant="outline" size="sm" @click="navigateTo('/system-ops')">去系统运维</Button>
    </div>

    <div class="relative max-w-sm">
      <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="q" class="pl-8" placeholder="按 key / 名称 / 说明搜索配置项" />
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
  </div>
</template>
