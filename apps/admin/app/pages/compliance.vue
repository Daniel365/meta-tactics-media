<script setup lang="ts">
import { Plus, RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import type { OptionItem } from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 合规规则库（后台维护面）：内置规则随代码走，可启停 / 改命中动作（覆盖表），
 * 词表本身改走「复制为自定义 + 停用内置」；自定义规则增删改启停直接落
 * compliance_rules 全局行，检测即时生效。前台只展示检测结果与整改提示。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const LEVEL_OPTIONS: OptionItem[] = [
  { label: '必拦', value: 'block', tone: 'destructive' },
  { label: '建议改', value: 'warn', tone: 'warning' },
  { label: '仅标注', value: 'info', tone: 'secondary' },
]
const SOURCE_OPTIONS: OptionItem[] = [
  { label: '内置', value: 'builtin', tone: 'outline' },
  { label: '自定义', value: 'custom', tone: 'success' },
]

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)
const summary = ref<any>(null)
const categories = ref<{ key: string; label: string }[]>([])
const platforms = ref<{ key: string; label: string }[]>([])

const q = ref('')
const source = ref('')
const category = ref('')
const level = ref('')
const enabledFilter = ref('')
const page = ref(1)
const pageSize = ref(20)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      page_size: String(pageSize.value),
    })
    if (q.value.trim()) params.set('q', q.value.trim())
    if (source.value) params.set('source', source.value)
    if (category.value) params.set('category', category.value)
    if (level.value) params.set('level', level.value)
    if (enabledFilter.value) params.set('enabled', enabledFilter.value)
    const data = await api.get(`/compliance/rules?${params}`, { silent: true })
    items.value = data.items ?? []
    total.value = data.total ?? 0
    summary.value = data.summary ?? null
    categories.value = data.categories ?? []
    platforms.value = data.platforms ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看合规规则库（需 compliance:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch([source, category, level, enabledFilter], () => { page.value = 1; load() })
watch([page, pageSize], load)

const categoryOptions = computed(() => [
  { value: '', label: '全部分类' },
  ...categories.value.map((c) => ({ value: c.key, label: c.label })),
])
const platformLabel = (key: string) => platforms.value.find((p) => p.key === key)?.label ?? key

/* ---------- 新建 / 编辑自定义规则 ---------- */
const formOpen = ref(false)
const editingId = ref<string | null>(null)
const busy = ref(false)
const form = reactive({
  category: 'custom', label: '', level: 'warn', pattern: '', is_regex: false,
  flags: 'g', suggestion: '', platforms: [] as string[], enabled: true,
})
function openCreate(prefill?: Row) {
  editingId.value = null
  Object.assign(form, {
    category: prefill?.category ?? 'custom',
    label: prefill ? `${prefill.label}（自定义）` : '',
    level: prefill?.level ?? 'warn',
    pattern: prefill && !prefill.is_regex ? String(prefill.pattern).split('、').join('\n') : (prefill?.pattern ?? ''),
    is_regex: !!prefill?.is_regex,
    flags: prefill?.flags ?? 'g',
    suggestion: prefill?.suggestion ?? '',
    platforms: [...(prefill?.platforms ?? [])],
    enabled: true,
  })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingId.value = String(row.id)
  Object.assign(form, {
    category: row.category, label: row.label, level: row.level, pattern: row.pattern,
    is_regex: !!row.is_regex, flags: row.flags ?? 'g', suggestion: row.suggestion ?? '',
    platforms: [...(row.platforms ?? [])], enabled: !!row.enabled,
  })
  formOpen.value = true
}
function togglePlatform(key: string, checked: boolean) {
  form.platforms = checked ? [...form.platforms, key] : form.platforms.filter((p) => p !== key)
}
async function submitForm() {
  if (!form.pattern.trim()) { toast.error(form.is_regex ? '正则不能为空' : '敏感词不能为空'); return }
  const ok = await confirm({
    title: editingId.value ? '保存规则修改？' : '新建自定义规则？',
    desc: form.enabled ? '保存后立即参与前台违禁词检测。' : '保存为停用状态，不参与检测。',
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    const payload = { ...form, pattern: form.pattern.trim(), label: form.label.trim() }
    if (editingId.value) await api.put(`/compliance/rules/${encodeURIComponent(editingId.value)}`, payload)
    else await api.post('/compliance/rules', payload)
    toast.success('规则已保存')
    formOpen.value = false
    load()
  } finally {
    busy.value = false
  }
}

/* ---------- 启停 / 内置命中动作 / 删除 ---------- */
async function toggleEnabled(row: Row) {
  const next = !row.enabled
  const ok = await confirm({
    title: `${next ? '启用' : '停用'}规则「${row.label}」？`,
    desc: next ? '启用后立即参与前台检测。' : '停用后前台检测不再命中该规则，请确认不是法规硬性规则。',
    confirmText: next ? '确认启用' : '确认停用',
    danger: !next,
  })
  if (!ok) return
  await api.post(`/compliance/rules/${encodeURIComponent(row.id)}/enabled`, { enabled: next })
  toast.success(next ? '已启用' : '已停用')
  load()
}
async function changeBuiltinLevel(row: Row, next: string) {
  if (next === row.level) return
  const ok = await confirm({
    title: `内置规则「${row.label}」命中动作改「${LEVEL_OPTIONS.find((o) => o.value === next)?.label}」？`,
    desc: `内置动作是「${LEVEL_OPTIONS.find((o) => o.value === row.builtin_level)?.label ?? row.builtin_level}」，覆盖后立即生效，可随时改回。`,
    confirmText: '确认修改',
  })
  if (!ok) { load(); return }
  await api.post(`/compliance/rules/${encodeURIComponent(row.id)}/level`, {
    level: next === row.builtin_level ? null : next,
  })
  toast.success('命中动作已更新')
  load()
}
async function remove(row: Row) {
  const ok = await confirm({
    title: `删除自定义规则「${row.label}」？`,
    desc: '删除后前台检测不再命中，不可恢复（内置规则只能停用）。',
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  await api.del(`/compliance/rules/${encodeURIComponent(row.id)}`)
  toast.success('规则已删除')
  load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="合规规则库" desc="敏感词 / 违禁词规则维护：分类、命中动作与启停，保存即参与前台检测">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate()"><Plus />新建自定义规则</Button>
      </template>
    </PageHeader>

    <div v-if="summary" class="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
      <span>内置规则 <b class="text-foreground">{{ summary.builtin }}</b> 条（停用 {{ summary.builtin_disabled }}）</span>
      <span>自定义规则 <b class="text-foreground">{{ summary.custom }}</b> 条（启用 {{ summary.custom_enabled }}）</span>
      <span>生效词条 <b class="text-foreground">{{ summary.words }}</b> 个</span>
      <span>内置词表随代码发布，改词走「复制为自定义 + 停用内置」</span>
    </div>

    <Card>
      <CardContent class="grid gap-4 pt-4">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative min-w-52 flex-1">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索规则名 / 敏感词 / 建议" @keyup.enter="page = 1; load()" />
          </div>
          <Select v-model="source" class="w-32" :options="[{ value: '', label: '全部来源' }, ...SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))]" />
          <Select v-model="category" class="w-36" :options="categoryOptions" />
          <Select v-model="level" class="w-32" :options="[{ value: '', label: '全部动作' }, ...LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))]" />
          <Select v-model="enabledFilter" class="w-28" :options="[{ value: '', label: '全部状态' }, { value: '1', label: '启用' }, { value: '0', label: '停用' }]" />
          <Button variant="outline" size="sm" @click="page = 1; load()">查询</Button>
        </div>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无匹配规则" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>规则</TableHead><TableHead>分类</TableHead><TableHead>来源</TableHead>
              <TableHead>命中动作</TableHead><TableHead>词条 / 正则</TableHead><TableHead>适用平台</TableHead>
              <TableHead>状态</TableHead><TableHead>更新时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="r in items" :key="`${r.source}-${r.id}`" :class="!r.enabled ? 'opacity-55' : ''">
              <TableCell class="max-w-64">
                <p class="truncate font-medium">{{ r.label }}</p>
                <p class="truncate text-[12px] text-muted-foreground" :title="r.suggestion">{{ r.suggestion || '—' }}</p>
              </TableCell>
              <TableCell><Badge variant="outline">{{ r.category_label }}</Badge></TableCell>
              <TableCell><OptionLabel :options="SOURCE_OPTIONS" :value="r.source" badge /></TableCell>
              <TableCell>
                <Select
                  v-if="r.source === 'builtin'"
                  class="w-28"
                  :model-value="r.level"
                  :options="LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))"
                  @update:model-value="(v: string) => changeBuiltinLevel(r, v)"
                />
                <OptionLabel v-else :options="LEVEL_OPTIONS" :value="r.level" badge />
              </TableCell>
              <TableCell class="max-w-72">
                <p class="truncate font-mono text-[12px]" :title="r.pattern">{{ r.pattern }}</p>
                <p class="text-[12px] text-muted-foreground">{{ r.is_regex ? '正则' : `${r.word_count} 个词条` }}</p>
              </TableCell>
              <TableCell class="text-muted-foreground">
                {{ r.platforms?.length ? r.platforms.map(platformLabel).join('、') : '全平台' }}
              </TableCell>
              <TableCell>
                <div class="flex items-center gap-2">
                  <Switch :model-value="!!r.enabled" @update:model-value="toggleEnabled(r)" />
                  <span class="text-[12px] text-muted-foreground">{{ r.enabled ? '启用' : '停用' }}</span>
                </div>
              </TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(r.updated_at) }}</TableCell>
              <TableCell>
                <div class="flex justify-end gap-1">
                  <Button v-if="r.source === 'custom'" variant="ghost" size="sm" @click="openEdit(r)">编辑</Button>
                  <Button v-else variant="ghost" size="sm" @click="openCreate(r)">复制为自定义</Button>
                  <Button v-if="r.source === 'custom'" variant="ghost" size="sm" class="text-destructive" @click="remove(r)">删除</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Pagination v-if="total" v-model:page="page" v-model:page-size="pageSize" :total="total" />
      </CardContent>
    </Card>

    <Dialog v-model:open="formOpen" :title="editingId ? '编辑自定义规则' : '新建自定义规则'" class="max-w-2xl">
      <div class="grid gap-4">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>分类</Label>
            <Select v-model="form.category" :options="categories.map((c) => ({ value: c.key, label: c.label }))" />
          </div>
          <div class="grid gap-2">
            <Label>规则名称</Label>
            <Input v-model="form.label" placeholder="如：医疗功效承诺（运营补充）" />
          </div>
          <div class="grid gap-2">
            <Label required>命中动作</Label>
            <Select v-model="form.level" :options="LEVEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))" />
          </div>
          <div class="flex items-center gap-4 pt-6">
            <label class="flex items-center gap-2 text-sm"><Switch v-model="form.is_regex" />正则规则</label>
            <label class="flex items-center gap-2 text-sm"><Switch v-model="form.enabled" />{{ form.enabled ? '立即启用' : '保存为停用' }}</label>
          </div>
        </div>
        <div class="grid gap-2">
          <Label required>{{ form.is_regex ? '正则表达式' : '敏感词（一行一个，或逗号分隔）' }}</Label>
          <Textarea v-model="form.pattern" :rows="5" :placeholder="form.is_regex ? '如：加\\s*微\\s*信' : '保证有效\n包治百病'" />
        </div>
        <div v-if="form.is_regex" class="grid gap-2 sm:w-40">
          <Label>正则 flags</Label>
          <Input v-model="form.flags" placeholder="g" />
        </div>
        <div class="grid gap-2">
          <Label>整改建议（前台命中时展示）</Label>
          <Textarea v-model="form.suggestion" :rows="2" placeholder="如：删掉功效承诺，改成使用感受描述" />
        </div>
        <div class="grid gap-2">
          <Label>适用平台（不选 = 全平台）</Label>
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            <label v-for="p in platforms" :key="p.key" class="flex items-center gap-2 text-sm">
              <Checkbox :model-value="form.platforms.includes(p.key)" @update:model-value="(v: boolean) => togglePlatform(p.key, !!v)" />
              {{ p.label }}
            </label>
          </div>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitForm">{{ busy ? '保存中…' : '保存规则' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
