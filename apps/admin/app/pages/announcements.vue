<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate, isTruthy, pick, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])

async function load() {
  loading.value = true
  error.value = ''
  try {
    items.value = toPaged(await api.get('/announcements', { silent: true })).items
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看公告' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const formOpen = ref(false)
const editingId = ref<string | null>(null)
const busy = ref(false)
const form = reactive({ title: '', content: '', level: 'info', published: true, starts_at: '', ends_at: '' })
function openCreate() {
  editingId.value = null
  Object.assign(form, { title: '', content: '', level: 'info', published: true, starts_at: '', ends_at: '' })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingId.value = String(row.id)
  Object.assign(form, {
    title: String(pick(row, ['title'])),
    content: String(pick(row, ['content', 'body'])),
    level: String(pick(row, ['level', 'type'], 'info')),
    published: isTruthy(pick(row, ['published', 'enabled'], row.status === 'published')),
    starts_at: String(pick(row, ['starts_at', 'start_at'])).slice(0, 16),
    ends_at: String(pick(row, ['ends_at', 'end_at'])).slice(0, 16),
  })
  formOpen.value = true
}
async function submitForm() {
  if (!form.title.trim() || !form.content.trim()) { toast.error('标题与内容必填'); return }
  const payload = {
    title: form.title.trim(),
    content: form.content.trim(),
    level: form.level,
    published: form.published,
    status: form.published ? 'published' : 'draft',
    starts_at: form.starts_at || undefined,
    ends_at: form.ends_at || undefined,
  }
  const ok = await confirm({
    title: editingId.value ? '保存公告修改？' : '新建公告？',
    desc: form.published ? '保存后前台将展示该公告。' : '保存为草稿，前台不展示。',
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    if (editingId.value) await api.put(`/announcements/${encodeURIComponent(editingId.value)}`, payload)
    else await api.post('/announcements', payload)
    toast.success('公告已保存')
    formOpen.value = false
    load()
  } finally {
    busy.value = false
  }
}

async function remove(row: Row) {
  const ok = await confirm({
    title: `删除公告「${pick(row, ['title', 'id'])}」？`,
    desc: '删除后前台不再展示，不可恢复。',
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  await api.del(`/announcements/${encodeURIComponent(row.id)}`)
  toast.success('公告已删除')
  load()
}

const LEVEL_LABELS: Record<string, string> = { info: '通知', warning: '提醒', maintenance: '维护', activity: '活动' }
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="公告管理" desc="前台公告与维护通知">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新建公告</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无公告" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>标题</TableHead><TableHead>级别</TableHead><TableHead>状态</TableHead>
              <TableHead>展示区间</TableHead><TableHead>更新时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="a in items" :key="String(a.id)">
              <TableCell class="max-w-96">
                <p class="truncate font-medium">{{ pick(a, ['title']) }}</p>
                <p class="truncate text-[12px] text-muted-foreground">{{ pick(a, ['content', 'body']) }}</p>
              </TableCell>
              <TableCell><Badge variant="outline">{{ LEVEL_LABELS[String(pick(a, ['level', 'type'], 'info'))] ?? pick(a, ['level', 'type']) }}</Badge></TableCell>
              <TableCell><StatusBadge :value="a.status ?? (isTruthy(a.published) ? 'published' : 'draft')" /></TableCell>
              <TableCell class="text-muted-foreground">
                {{ fmtDate(pick(a, ['starts_at', 'start_at'])) }} ~ {{ fmtDate(pick(a, ['ends_at', 'end_at'])) }}
              </TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(a.updated_at ?? a.created_at) }}</TableCell>
              <TableCell>
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" @click="openEdit(a)">编辑</Button>
                  <Button variant="ghost" size="sm" class="text-destructive" @click="remove(a)">删除</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="formOpen" :title="editingId ? '编辑公告' : '新建公告'" class="max-w-xl">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>标题</Label>
          <Input v-model="form.title" placeholder="公告标题" />
        </div>
        <div class="grid gap-2">
          <Label required>内容</Label>
          <Textarea v-model="form.content" :rows="5" placeholder="公告正文" />
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label>级别</Label>
            <Select v-model="form.level" :options="[
              { value: 'info', label: '通知' },
              { value: 'activity', label: '活动' },
              { value: 'warning', label: '提醒' },
              { value: 'maintenance', label: '维护' },
            ]" />
          </div>
          <div class="flex items-center gap-2 pt-6">
            <Switch v-model="form.published" />
            <span class="text-sm">{{ form.published ? '立即发布' : '保存为草稿' }}</span>
          </div>
          <div class="grid gap-2">
            <Label>开始展示</Label>
            <Input v-model="form.starts_at" type="datetime-local" />
          </div>
          <div class="grid gap-2">
            <Label>结束展示</Label>
            <Input v-model="form.ends_at" type="datetime-local" />
          </div>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitForm">{{ busy ? '保存中…' : '保存公告' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
