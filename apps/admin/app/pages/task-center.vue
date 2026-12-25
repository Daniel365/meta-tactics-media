<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'
import { useRealtimeStore } from '~/stores/realtime'

/**
 * 任务中心：跨工作台任务列表/筛选/取消（前台「任务与成果」只看本台）。
 * 取消会按既有规则退回积分，必填原因并记审计。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<any[]>([])
const total = ref(0)
const summary = ref<Record<string, number>>({})
const page = ref(1)
const pageSize = 20
const status = ref('')
const type = ref('')
const q = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({ page: String(page.value), page_size: String(pageSize) })
    if (status.value) params.set('status', status.value)
    if (type.value) params.set('type', type.value)
    if (q.value.trim()) params.set('q', q.value.trim())
    const data = await api.get(`/task-center?${params}`, { silent: true })
    items.value = data?.items ?? []
    total.value = data?.total ?? 0
    summary.value = data?.summary ?? {}
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看任务中心（需要 tasks:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
const schedulerTasks = ref<any[]>([])
const presence = ref<any>(null)
async function loadRealtime() {
  try {
    const [s, p] = await Promise.all([
      api.get('/realtime/scheduler', { silent: true }).catch(() => null),
      api.get('/realtime/presence', { silent: true }).catch(() => null),
    ])
    schedulerTasks.value = s?.tasks ?? []
    presence.value = p
  } catch { /* 无 system:read 时静默隐藏该区 */ }
}
async function runSchedulerTask(t: any) {
  await api.post(`/realtime/scheduler/${encodeURIComponent(t.id)}/run`, {})
  toast.success(`调度任务「${t.title}」已触发`)
  await loadRealtime()
}
async function toggleSchedulerTask(t: any) {
  await api.post(`/realtime/scheduler/${encodeURIComponent(t.id)}/toggle`, { enabled: !t.enabled })
  await loadRealtime()
}
async function kickDevice(d: any) {
  const ok = await confirm({
    title: `踢下线${d.kind === 'admin' ? '管理员' : '用户'} ${d.principal_id}？`,
    desc: '将删除其全部会话并立即断开在线连接，需要重新登录。',
    confirmText: '确认踢下线',
    danger: true,
  })
  if (!ok) return
  await api.post('/realtime/kick', { kind: d.kind, principal_id: d.principal_id })
  toast.success('已踢下线')
  await loadRealtime()
}
let offRealtime: Array<() => void> = []
onMounted(() => {
  void load()
  void loadRealtime()
  const realtime = useRealtimeStore()
  offRealtime = [
    realtime.on('job:updated', () => { void load() }),
    realtime.on('scheduler:task', () => { void loadRealtime() }),
    realtime.on('presence:changed', () => { void loadRealtime() }),
    realtime.onResync(() => { void load(); void loadRealtime() }),
  ]
})
onBeforeUnmount(() => { for (const off of offRealtime) off() })

function search() {
  page.value = 1
  load()
}
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

const STATUS_OPTIONS = [
  { value: '', label: '全部状态' }, { value: 'queued', label: '排队中' },
  { value: 'running', label: '运行中' }, { value: 'success', label: '已完成' },
  { value: 'failed', label: '失败' }, { value: 'cancelled', label: '已取消' },
]
const TYPE_OPTIONS = [
  { value: '', label: '全部类型' }, { value: 'writing', label: '成稿' },
  { value: 'writing_variants', label: '成稿变体' }, { value: 'transcription', label: '转写' },
  { value: 'collection', label: '采集' }, { value: 'knowledge_analysis', label: '知识分析' },
  { value: 'deep_article', label: '深度文章' }, { value: 'cover', label: '封面' },
  { value: 'review', label: '复盘' },
]
const statusVariant = (s: string) =>
  s === 'success' ? 'success' : s === 'failed' ? 'destructive' : s === 'running' ? 'default' : 'secondary'

async function cancelTask(t: any) {
  const reason = await confirm({
    title: `取消任务「${t.label || t.type}」？`,
    desc: `工作台 ${t.workspace_name || t.workspace_id}，已扣 ${t.credits ?? 0} 积分将按规则退回。`,
    confirmText: '确认取消',
    danger: true,
    requireReason: true,
    reasonLabel: '取消原因',
  })
  if (!reason) return
  await api.post(`/task-center/${encodeURIComponent(t.id)}/cancel`, { reason })
  toast.success('任务已取消')
  await load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="任务中心" desc="跨工作台任务查询、筛选与取消">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <StatCard label="排队中" :value="num(summary.queued ?? 0)" />
      <StatCard label="运行中" :value="num(summary.running ?? 0)" />
      <StatCard label="已完成" :value="num(summary.success ?? 0)" />
      <StatCard label="失败" :value="num(summary.failed ?? 0)" />
      <StatCard label="已取消" :value="num(summary.cancelled ?? 0)" />
    </div>

    <Card v-if="schedulerTasks.length">
      <CardHeader><CardTitle>调度注册表（Scheduler Registry）</CardTitle></CardHeader>
      <CardContent class="p-0 pb-2">
        <Table>
          <TableHeader><TableRow>
            <TableHead>任务</TableHead><TableHead>间隔</TableHead><TableHead>状态</TableHead>
            <TableHead>上次运行</TableHead><TableHead>下次</TableHead><TableHead class="text-right">操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            <TableRow v-for="t in schedulerTasks" :key="t.id">
              <TableCell><p class="font-medium">{{ t.title }}</p><p class="font-mono text-[11px] text-muted-foreground">{{ t.id }} · 共 {{ t.run_count }} 次</p>
                <p v-if="t.last_error" class="line-clamp-1 text-[12px] text-destructive">{{ t.last_error }}</p></TableCell>
              <TableCell>{{ Math.round(t.interval_ms / 1000) }}s</TableCell>
              <TableCell><Badge :variant="t.running ? 'default' : t.enabled ? 'success' : 'secondary'">{{ t.running ? '运行中' : t.enabled ? '启用' : '停用' }}</Badge>
                <span v-if="t.last_status" class="block text-[11px] text-muted-foreground">上次 {{ t.last_status }}{{ t.last_duration_ms != null ? ` · ${t.last_duration_ms}ms` : '' }}</span></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(t.last_run_at) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(t.next_run_at) }}</TableCell>
              <TableCell class="text-right">
                <Button variant="ghost" size="sm" @click="runSchedulerTask(t)">立即跑</Button>
                <Button variant="ghost" size="sm" @click="toggleSchedulerTask(t)">{{ t.enabled ? '停用' : '启用' }}</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card v-if="presence">
      <CardHeader>
        <CardTitle>在线设备</CardTitle>
        <p class="pt-1 text-[13px] text-muted-foreground">
          连接 {{ presence.total_connections }} · 在线用户 {{ presence.online_users }} · 在线管理员 {{ presence.online_admins }}
        </p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <p v-if="!presence.devices?.length" class="px-4 py-3 text-[13px] text-muted-foreground">暂无在线连接</p>
        <Table v-else>
          <TableHeader><TableRow>
            <TableHead>主体</TableHead><TableHead>IP</TableHead><TableHead>设备</TableHead>
            <TableHead>连接于</TableHead><TableHead class="text-right">操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            <TableRow v-for="d in presence.devices" :key="d.socket_id">
              <TableCell><Badge variant="secondary">{{ d.kind === 'admin' ? '管理员' : '用户' }}</Badge>
                <span class="ml-1 font-mono text-[12px]">{{ d.principal_id }}</span></TableCell>
              <TableCell class="text-muted-foreground">{{ d.ip || '—' }}</TableCell>
              <TableCell class="max-w-64 truncate text-muted-foreground" :title="d.ua">{{ d.ua || '—' }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(d.connected_at) }}</TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="kickDevice(d)">踢下线</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>全部任务</CardTitle>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <Select v-model="status" class="w-36" :options="STATUS_OPTIONS" />
          <Select v-model="type" class="w-36" :options="TYPE_OPTIONS" />
          <SearchBox v-model="q" class="max-w-xs flex-1" placeholder="任务 ID / 工作台 / 关键词" @keyup.enter="search" @clear="search" />
          <Button size="sm" variant="outline" @click="search">筛选</Button>
          <span class="ml-auto text-[13px] text-muted-foreground">共 {{ total }} 条</span>
        </div>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有匹配的任务" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>任务</TableHead><TableHead>工作台</TableHead><TableHead>类型</TableHead>
              <TableHead>状态</TableHead><TableHead>积分</TableHead><TableHead>创建</TableHead>
              <TableHead>结束</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="t in items" :key="t.id">
              <TableCell class="max-w-72">
                <p class="truncate font-medium">{{ t.label || t.type }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ t.id }}</p>
                <p v-if="t.error" class="line-clamp-2 text-[12px] text-destructive">{{ t.error }}</p>
              </TableCell>
              <TableCell>{{ t.workspace_name || '—' }}<span class="block font-mono text-[11px] text-muted-foreground">{{ t.workspace_id }}</span></TableCell>
              <TableCell>{{ t.type }}</TableCell>
              <TableCell><Badge :variant="statusVariant(t.status)">{{ t.stageLabel ?? t.status }}</Badge></TableCell>
              <TableCell>{{ t.credits ?? 0 }}<span v-if="t.refunded" class="block text-[11px] text-muted-foreground">已退</span></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(t.created_at) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(t.finished_at) }}</TableCell>
              <TableCell class="text-right">
                <Button
                  v-if="t.status === 'queued' || t.status === 'running'"
                  variant="ghost" size="sm" @click="cancelTask(t)"
                >取消</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <div v-if="pageCount > 1" class="flex items-center justify-end gap-2 px-4 pt-3">
          <Button variant="outline" size="sm" :disabled="page <= 1" @click="page--; load()">上一页</Button>
          <span class="text-[13px] text-muted-foreground">{{ page }} / {{ pageCount }}</span>
          <Button variant="outline" size="sm" :disabled="page >= pageCount" @click="page++; load()">下一页</Button>
        </div>
      </CardContent>
    </Card>
  </div>
</template>
