<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'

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
onMounted(load)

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

    <Card>
      <CardHeader>
        <CardTitle>全部任务</CardTitle>
        <div class="flex flex-wrap items-center gap-2 pt-2">
          <Select v-model="status" class="w-36" :options="STATUS_OPTIONS" />
          <Select v-model="type" class="w-36" :options="TYPE_OPTIONS" />
          <Input v-model="q" class="max-w-xs" placeholder="任务 ID / 工作台 / 关键词" @keyup.enter="search" />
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
