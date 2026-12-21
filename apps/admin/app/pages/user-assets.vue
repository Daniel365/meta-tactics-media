<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { fmtDate, pick, queryString, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

/** 用户资产审核队列：通过 / 驳回 / 下架（驳回与下架必填原因） */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const status = ref('pending')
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
      `/user-assets${queryString({ status: status.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看用户资产审核队列' : (e?.message ?? '加载失败')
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

async function review(row: Row, action: 'approve' | 'reject' | 'offline') {
  const labels = { approve: '通过', reject: '驳回', offline: '下架' } as const
  const reason = await confirm({
    title: `${labels[action]}资产「${pick(row, ['title', 'name', 'id'])}」？`,
    desc: action === 'approve'
      ? '通过后该资产对其他用户可见（如已上架展示）。'
      : action === 'reject'
        ? '驳回后资产不予展示，原因将通知提交用户。'
        : '下架后资产立即停止展示。',
    confirmText: `确认${labels[action]}`,
    danger: action !== 'approve',
    requireReason: action !== 'approve',
    reasonLabel: `${labels[action]}原因`,
  })
  if (!reason) return
  await api.post(`/user-assets/${encodeURIComponent(row.id)}/review`, {
    action,
    status: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'offline',
    reason: typeof reason === 'string' ? reason : undefined,
  })
  toast.success(`已${labels[action]}`)
  load()
}

const previewOpen = ref(false)
const previewRow = ref<Row | null>(null)
function openPreview(row: Row) {
  previewRow.value = row
  previewOpen.value = true
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="用户资产审核" desc="用户提交资产的审核队列：通过 / 驳回 / 下架">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <Select v-model="status" class="w-40" :options="[
            { value: 'pending', label: '待审核' },
            { value: 'approved', label: '已通过' },
            { value: 'rejected', label: '已驳回' },
            { value: 'offline', label: '已下架' },
            { value: '', label: '全部状态' },
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState
          :loading="loading"
          :error="error"
          :empty="!loading && !error && !items.length"
          :empty-text="status === 'pending' ? '审核队列已清空，暂无待审核资产' : '没有符合条件的资产'"
          @retry="load"
        />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>资产</TableHead><TableHead>提交用户</TableHead><TableHead>类型</TableHead>
                <TableHead>状态</TableHead><TableHead>提交时间</TableHead><TableHead>审核信息</TableHead>
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="a in items" :key="String(a.id)">
                <TableCell class="max-w-72">
                  <div class="flex items-center gap-2.5">
                    <img
                      v-if="pick(a, ['cover_url', 'thumbnail_url', 'image_url'])"
                      :src="String(pick(a, ['cover_url', 'thumbnail_url', 'image_url']))"
                      alt=""
                      class="size-10 shrink-0 rounded-md border object-cover"
                    >
                    <div class="min-w-0">
                      <p class="truncate font-medium">{{ pick(a, ['title', 'name'], '未命名资产') }}</p>
                      <p class="truncate font-mono text-[11px] text-muted-foreground">{{ a.id }}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell>{{ pick(a, ['user_email', 'email', 'user_id'], '—') }}</TableCell>
                <TableCell>{{ pick(a, ['type', 'kind', 'category'], '—') }}</TableCell>
                <TableCell><StatusBadge :value="a.status ?? 'pending'" /></TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(a.created_at) }}</TableCell>
                <TableCell class="max-w-52 truncate text-muted-foreground">
                  {{ pick(a, ['review_reason', 'reject_reason'])
                    ? `${pick(a, ['reviewed_by'], '')} ${pick(a, ['review_reason', 'reject_reason'])}`
                    : '—' }}
                </TableCell>
                <TableCell>
                  <div class="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" @click="openPreview(a)">预览</Button>
                    <Button v-if="['pending', 'reviewing'].includes(String(a.status ?? 'pending'))" variant="ghost" size="sm" class="text-emerald-700" @click="review(a, 'approve')">通过</Button>
                    <Button v-if="['pending', 'reviewing'].includes(String(a.status ?? 'pending'))" variant="ghost" size="sm" class="text-destructive" @click="review(a, 'reject')">驳回</Button>
                    <Button v-if="a.status === 'approved' || a.status === 'online' || a.status === 'published'" variant="ghost" size="sm" class="text-destructive" @click="review(a, 'offline')">下架</Button>
                  </div>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <Dialog v-model:open="previewOpen" :title="pick(previewRow ?? {}, ['title', 'name'], '资产预览')" class="max-w-xl">
      <div v-if="previewRow" class="grid gap-3">
        <img
          v-if="pick(previewRow, ['cover_url', 'image_url', 'url'])"
          :src="String(pick(previewRow, ['cover_url', 'image_url', 'url']))"
          alt=""
          class="max-h-80 w-full rounded-lg border object-contain"
        >
        <dl class="grid grid-cols-[90px_1fr] gap-x-3 gap-y-2 text-sm">
          <dt class="text-muted-foreground">资产 ID</dt><dd class="break-all font-mono text-[12px]">{{ previewRow.id }}</dd>
          <dt class="text-muted-foreground">提交用户</dt><dd>{{ pick(previewRow, ['user_email', 'email', 'user_id'], '—') }}</dd>
          <dt class="text-muted-foreground">类型</dt><dd>{{ pick(previewRow, ['type', 'kind', 'category'], '—') }}</dd>
          <dt class="text-muted-foreground">状态</dt><dd><StatusBadge :value="previewRow.status ?? 'pending'" /></dd>
          <dt class="text-muted-foreground">描述</dt><dd class="whitespace-pre-wrap">{{ pick(previewRow, ['description', 'desc'], '—') }}</dd>
          <dt class="text-muted-foreground">提交时间</dt><dd>{{ fmtDate(previewRow.created_at) }}</dd>
        </dl>
      </div>
      <template #footer>
        <Button variant="outline" @click="previewOpen = false">关闭</Button>
        <template v-if="previewRow && ['pending', 'reviewing'].includes(String(previewRow.status ?? 'pending'))">
          <Button variant="destructive" @click="previewOpen = false; previewRow && review(previewRow, 'reject')">驳回</Button>
          <Button @click="previewOpen = false; previewRow && review(previewRow, 'approve')">通过</Button>
        </template>
      </template>
    </Dialog>
  </div>
</template>
