<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate, pick, queryString, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

/** 审计日志：管理员写操作留痕（只读） */
const api = useAdminApi()

const q = ref('')
const action = ref('')
const page = ref(1)
const pageSize = ref(20)
const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/audit-logs${queryString({ q: q.value, action: action.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看审计日志' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
function search() { if (page.value === 1) load(); else page.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 load */
watch([page, pageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { page.value = 1; return }
  load()
})
onMounted(load)

function detailText(row: Row): string {
  const d = pick(row, ['detail', 'details', 'payload', 'meta'], '')
  if (!d) return '—'
  if (typeof d === 'string') {
    try { return JSON.stringify(JSON.parse(d)) } catch { return d }
  }
  return JSON.stringify(d)
}

const detailOpen = ref(false)
const detailRow = ref<Row | null>(null)
function openDetail(row: Row) {
  detailRow.value = row
  detailOpen.value = true
}
function prettyDetail(row: Row | null): string {
  if (!row) return ''
  const d = pick(row, ['detail', 'details', 'payload', 'meta'], '')
  if (typeof d === 'string') {
    try { return JSON.stringify(JSON.parse(d), null, 2) } catch { return d }
  }
  return JSON.stringify(d, null, 2)
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="审计日志" desc="管理员写操作留痕：调账、退款、改配置、结算打款等（只读）">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-52 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索目标 / 详情关键词" />
          </div>
          <Input v-model="action" class="w-52" placeholder="动作，如 config:update" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无审计日志" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead><TableHead>管理员</TableHead><TableHead>动作</TableHead>
                <TableHead>目标</TableHead><TableHead>详情</TableHead><TableHead>IP</TableHead>
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="r in items" :key="String(r.id)">
                <TableCell class="text-muted-foreground">{{ fmtDate(r.created_at) }}</TableCell>
                <TableCell>{{ pick(r, ['admin_username', 'username', 'admin_id'], '—') }}</TableCell>
                <TableCell><Badge variant="outline" class="font-mono text-[11px]">{{ pick(r, ['action']) }}</Badge></TableCell>
                <TableCell class="max-w-56 truncate font-mono text-[12px]">{{ pick(r, ['target'], '—') }}</TableCell>
                <TableCell class="max-w-72 truncate text-muted-foreground">{{ detailText(r) }}</TableCell>
                <TableCell class="font-mono text-[12px] text-muted-foreground">{{ pick(r, ['ip'], '—') }}</TableCell>
                <TableCell class="text-right">
                  <Button variant="ghost" size="sm" @click="openDetail(r)">详情</Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <Dialog v-model:open="detailOpen" title="审计详情" class="max-w-xl">
      <dl v-if="detailRow" class="grid grid-cols-[90px_1fr] gap-x-3 gap-y-2 text-sm">
        <dt class="text-muted-foreground">时间</dt><dd>{{ fmtDate(detailRow.created_at) }}</dd>
        <dt class="text-muted-foreground">管理员</dt><dd>{{ pick(detailRow, ['admin_username', 'username', 'admin_id'], '—') }}</dd>
        <dt class="text-muted-foreground">动作</dt><dd class="font-mono text-[12.5px]">{{ pick(detailRow, ['action']) }}</dd>
        <dt class="text-muted-foreground">目标</dt><dd class="break-all font-mono text-[12.5px]">{{ pick(detailRow, ['target'], '—') }}</dd>
      </dl>
      <pre class="max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-[12px] leading-relaxed">{{ prettyDetail(detailRow) }}</pre>
      <template #footer>
        <Button variant="outline" @click="detailOpen = false">关闭</Button>
      </template>
    </Dialog>
  </div>
</template>
