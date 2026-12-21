<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import type { OptionItem } from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 帮助手册内容（后台编辑、前台只读）：与公告同一模式，落 help_contents 表。
 * 章节（article）正文一行一条，前台按行渲染有序列表；常见问题（faq）标题=问题、正文=答案。
 * 全部停用 / 无内容时前台回退静态手册，不会空白。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const KIND_OPTIONS: OptionItem[] = [
  { label: '手册章节', value: 'article', tone: 'outline' },
  { label: '常见问题', value: 'faq', tone: 'secondary' },
]

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const kindFilter = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/help-contents${kindFilter.value ? `?kind=${encodeURIComponent(kindFilter.value)}` : ''}`,
      { silent: true },
    )
    items.value = data.items ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看帮助内容（需 help:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch(kindFilter, load)

const enabledCount = computed(() => items.value.filter((i) => i.enabled).length)

const formOpen = ref(false)
const editingId = ref<string | null>(null)
const busy = ref(false)
const form = reactive({ kind: 'article', slug: '', title: '', body: '', sort_order: 0, enabled: true })
function openCreate() {
  editingId.value = null
  Object.assign(form, {
    kind: kindFilter.value || 'article', slug: '', title: '', body: '',
    sort_order: items.value.length * 10, enabled: true,
  })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingId.value = String(row.id)
  Object.assign(form, {
    kind: row.kind, slug: row.slug ?? '', title: row.title, body: row.body,
    sort_order: Number(row.sort_order ?? 0), enabled: !!row.enabled,
  })
  formOpen.value = true
}
async function submitForm() {
  if (!form.title.trim() || !form.body.trim()) { toast.error('标题与正文必填'); return }
  const ok = await confirm({
    title: editingId.value ? '保存帮助内容修改？' : '新建帮助内容？',
    desc: form.enabled ? '保存后前台帮助页将展示该内容。' : '保存为停用，前台不展示。',
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    const payload = { ...form, title: form.title.trim(), body: form.body.trim(), sort_order: Number(form.sort_order) || 0 }
    if (editingId.value) await api.put(`/help-contents/${encodeURIComponent(editingId.value)}`, payload)
    else await api.post('/help-contents', payload)
    toast.success('帮助内容已保存')
    formOpen.value = false
    load()
  } finally {
    busy.value = false
  }
}
async function toggleEnabled(row: Row) {
  await api.put(`/help-contents/${encodeURIComponent(row.id)}`, { ...row, enabled: !row.enabled })
  toast.success(row.enabled ? '已停用' : '已启用')
  load()
}
async function remove(row: Row) {
  const ok = await confirm({
    title: `删除「${row.title}」？`,
    desc: '删除后前台不再展示；全部内容删空时前台回退静态手册。',
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  await api.del(`/help-contents/${encodeURIComponent(row.id)}`)
  toast.success('已删除')
  load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="帮助手册" desc="前台帮助与产品手册内容：章节与常见问题，排序越小越靠前">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新建内容</Button>
      </template>
    </PageHeader>

    <p class="text-[13px] text-muted-foreground">
      当前启用 <b class="text-foreground">{{ enabledCount }}</b> / {{ items.length }} 条。
      有启用内容时前台读后台内容；全部停用或删空时前台自动回退内置静态手册。
    </p>

    <Card>
      <CardContent class="grid gap-4 pt-4">
        <div class="flex flex-wrap items-center gap-2">
          <Select
            v-model="kindFilter"
            class="w-36"
            :options="[{ value: '', label: '全部类型' }, ...KIND_OPTIONS.map((o) => ({ value: o.value, label: o.label }))]"
          />
        </div>
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无后台帮助内容，前台正在展示内置静态手册" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>标题</TableHead><TableHead>类型</TableHead><TableHead>锚点</TableHead>
              <TableHead>排序</TableHead><TableHead>状态</TableHead><TableHead>更新时间</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="r in items" :key="String(r.id)" :class="!r.enabled ? 'opacity-55' : ''">
              <TableCell class="max-w-96">
                <p class="truncate font-medium">{{ r.title }}</p>
                <p class="truncate text-[12px] text-muted-foreground">{{ String(r.body).split('\n')[0] }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="KIND_OPTIONS" :value="r.kind" badge /></TableCell>
              <TableCell class="font-mono text-[12px] text-muted-foreground">{{ r.slug || '—' }}</TableCell>
              <TableCell>{{ r.sort_order }}</TableCell>
              <TableCell>
                <div class="flex items-center gap-2">
                  <Switch :model-value="!!r.enabled" @update:model-value="toggleEnabled(r)" />
                  <span class="text-[12px] text-muted-foreground">{{ r.enabled ? '启用' : '停用' }}</span>
                </div>
              </TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(r.updated_at) }}</TableCell>
              <TableCell>
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" @click="openEdit(r)">编辑</Button>
                  <Button variant="ghost" size="sm" class="text-destructive" @click="remove(r)">删除</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="formOpen" :title="editingId ? '编辑帮助内容' : '新建帮助内容'" class="max-w-2xl">
      <div class="grid gap-4">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>类型</Label>
            <Select v-model="form.kind" :options="KIND_OPTIONS.map((o) => ({ value: o.value, label: o.label }))" />
          </div>
          <div class="grid gap-2">
            <Label>排序（越小越靠前）</Label>
            <Input v-model.number="form.sort_order" type="number" />
          </div>
        </div>
        <div class="grid gap-2">
          <Label required>{{ form.kind === 'faq' ? '问题' : '章节标题' }}</Label>
          <Input v-model="form.title" :placeholder="form.kind === 'faq' ? '如：积分怎么算？' : '如：五分钟跑通第一条稿'" />
        </div>
        <div v-if="form.kind === 'article'" class="grid gap-2">
          <Label>锚点 slug（英文，前台目录跳转用；留空自动生成）</Label>
          <Input v-model="form.slug" placeholder="如：quickstart" />
        </div>
        <div class="grid gap-2">
          <Label required>{{ form.kind === 'faq' ? '答案' : '正文（一行一条，前台按行编号展示）' }}</Label>
          <Textarea
            v-model="form.body"
            :rows="8"
            :placeholder="form.kind === 'faq' ? '答案正文' : '第一步…\n第二步…\n第三步…'"
          />
        </div>
        <label class="flex items-center gap-2 text-sm">
          <Switch v-model="form.enabled" />{{ form.enabled ? '立即启用（前台展示）' : '保存为停用' }}
        </label>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitForm">{{ busy ? '保存中…' : '保存' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
