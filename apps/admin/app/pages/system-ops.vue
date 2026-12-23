<script setup lang="ts">
import { Play, RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'

/**
 * 系统运维：采集通道与今日花费、自动采集调度、服务状态、BYOK 聚合。
 * 所有运行时配置（含 env 型）统一在「配置中心」专门页维护，本页不再编辑配置，
 * 只展示状态并提供跳转，避免两处改同一份配置。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const data = ref<any>(null)

async function load() {
  loading.value = true
  error.value = ''
  try {
    data.value = await api.get('/system-ops', { silent: true })
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看系统运维（需要 system:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const schedule = computed(() => data.value?.schedule ?? {})
const status = computed(() => data.value?.status ?? {})
const collect = computed(() => data.value?.collect ?? {})
const channels = computed<any[]>(() => collect.value?.channels ?? [])
const spend = computed(() => collect.value?.spend ?? {})

const running = ref(false)
async function runSchedule() {
  const reason = await confirm({
    title: '立即执行一次自动采集？',
    desc: '将按当前调度配置抓取一轮，可能消耗采集额度。',
    confirmText: '立即执行',
    requireReason: true,
    reasonLabel: '执行原因',
  })
  if (!reason) return
  running.value = true
  try {
    const res = await api.post('/system-ops/schedule/run', { reason })
    toast.success(res?.ok === false ? (res?.reason ?? '未能启动') : '采集已启动')
    await load()
  } finally {
    running.value = false
  }
}

/* BYOK（边界项 1）：后台只看开关与聚合统计，永不展示用户 Key 明文。
   开关在配置中心 feature.byok_enabled 修改；本区段只读展示。 */
const byok = ref<any>(null)
const byokError = ref('')
async function loadByok() {
  try {
    byok.value = await api.get('/byok-stats', { silent: true })
    byokError.value = ''
  } catch (e: any) {
    byok.value = null
    byokError.value = e?.status === 403 ? '无权限查看 BYOK 统计（需要 system:read）' : 'BYOK 统计加载失败'
  }
}
onMounted(loadByok)
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="系统运维" desc="采集通道、自动采集调度与服务状态；配置统一在配置中心维护">
      <template #actions>
        <Button variant="outline" size="sm" @click="navigateTo('/configs')">去配置中心</Button>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground">
      <span>分工：本页只看状态与执行调度；所有运行时配置（含 env 型与引导项明示）都在「配置中心」专门页维护。</span>
      <Button variant="outline" size="sm" @click="navigateTo('/configs')">去配置中心改配置</Button>
    </div>

    <DataState :loading="loading" :error="error" @retry="load" />

    <template v-if="!loading && !error">
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="文本模型" :value="status.model?.model || '—'" :hint="status.model?.configured ? '已配置' : '未配置'" />
        <StatCard label="采集网关" :value="status.gateway_configured ? '已配置' : '未配置'" :hint="`通道来源：${collect.source === 'gateway' ? '网关' : '本地兜底'}`" />
        <StatCard label="今日采集花费" :value="num(spend.today ?? spend.spent_today ?? spend.total ?? 0)" :hint="spend.budget ? `日预算 ${spend.budget}` : '见通道明细'" />
        <StatCard label="自动采集" :value="schedule.enabled ? `每 ${schedule.interval_days} 天` : '已关闭'" :hint="schedule.next_run_at ? `下次 ${fmtDate(schedule.next_run_at)}` : '—'" />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>自动采集调度</CardTitle>
          <p class="text-[13px] text-muted-foreground">
            开关 / 周期 / 条数 / 关键词在配置中心「自动采集」组修改；上次运行 {{ fmtDate(schedule.last_run_at) }}，
            上次成功 {{ fmtDate(schedule.last_ok_at) }}<span v-if="schedule.running">，当前运行中</span>。
          </p>
        </CardHeader>
        <CardContent class="flex flex-wrap items-center gap-3">
          <Badge :variant="schedule.enabled ? 'success' : 'secondary'">{{ schedule.enabled ? '已开启' : '已关闭' }}</Badge>
          <span class="text-[13px] text-muted-foreground">
            参与工作台：{{ (schedule.workspaces ?? []).map((w: any) => w.name).join('、') || '—' }}
            · 关键词：{{ (schedule.keywords ?? []).join('、') || '—' }}
          </span>
          <Button size="sm" class="ml-auto" :disabled="running || schedule.running" @click="runSchedule">
            <Play />{{ running ? '启动中…' : '立即执行一次' }}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>BYOK 自带 Key</CardTitle>
          <p class="text-[13px] text-muted-foreground">
            用户自带 API Key 留在前台自管；后台只管功能开关与聚合统计，永不展示 Key 明文或密文引用。
            开关关闭后禁止新建/切换为 BYOK 模型，存量不受影响。
          </p>
        </CardHeader>
        <CardContent class="grid gap-3">
          <p v-if="byokError" class="text-[13px] text-muted-foreground">{{ byokError }}</p>
          <template v-else-if="byok">
            <div class="flex flex-wrap items-center gap-2">
              <Badge :variant="byok.enabled ? 'success' : 'secondary'">
                {{ byok.enabled ? '功能已开启' : '功能已关闭' }}
              </Badge>
              <span class="font-mono text-[11px] text-muted-foreground">feature.byok_enabled</span>
              <Button variant="outline" size="sm" class="ml-auto" @click="navigateTo('/configs')">去配置中心改开关</Button>
            </div>
            <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="BYOK 模型" :value="num(byok.total ?? 0)" :hint="`已启用 ${byok.enabled_count ?? 0}`" />
              <StatCard label="使用工作台" :value="num(byok.workspace_count ?? 0)" hint="去重计数，不展示名单" />
              <StatCard label="平台级 BYOK" :value="num(byok.global_count ?? 0)" hint="workspace_id 为空" />
              <StatCard label="场景路由引用" :value="num(byok.route_refs ?? 0)" hint="引用数，非调用次数" />
            </div>
            <p v-if="byok.by_provider?.length" class="text-[13px] text-muted-foreground">
              按供应商：{{ byok.by_provider.map((r: any) => `${r.provider} ${r.count}`).join(' · ') }}
            </p>
          </template>
          <p v-else class="text-[13px] text-muted-foreground">加载中…</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>采集通道</CardTitle></CardHeader>
        <CardContent class="p-0 pb-2">
          <div v-if="!channels.length" class="py-8 text-center text-sm text-muted-foreground">暂无通道数据</div>
          <Table v-else>
            <TableHeader>
              <TableRow><TableHead>通道</TableHead><TableHead>状态</TableHead><TableHead>支持范围</TableHead><TableHead>单次成本</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="c in channels" :key="String(c.name)">
                <TableCell class="font-medium">{{ c.name }}</TableCell>
                <TableCell>
                  <Badge :variant="c.available ?? c.health?.available ? 'success' : 'warning'">
                    {{ (c.available ?? c.health?.available) ? '可用' : (c.reason ?? c.health?.reason ?? '不可用') }}
                  </Badge>
                </TableCell>
                <TableCell class="text-muted-foreground">
                  {{ (c.supports ?? []).map((s: any) => `${s.platform}(${(s.scenes ?? []).join('/')})`).join('、') || '—' }}
                </TableCell>
                <TableCell>{{ c.costPerCall ?? c.cost_per_call ?? 0 }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <pre v-if="collect.spend || collect.breakdown" class="mx-4 mt-3 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-[11px] text-muted-foreground">{{ JSON.stringify({ spend: collect.spend, breakdown: collect.breakdown }, null, 2) }}</pre>
        </CardContent>
      </Card>

    </template>
  </div>
</template>
