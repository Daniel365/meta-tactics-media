<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'
import {
  VOICE_ENABLED_OPTIONS,
  VOICE_GENDER_OPTIONS,
  VOICE_SOURCE_OPTIONS,
} from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 音色中心（边界项 3）：全局音色（tts_voices workspace_id=''）增删改启停。
 * 工作台私有音色由用户在前台自管，本页不展示、不维护。
 * 写操作必填原因并记审计（后端 voices:write）。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const voices = ref<Row[]>([])
const enabledCount = computed(() => voices.value.filter((v) => v.enabled).length)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/voice-center', { silent: true })
    voices.value = data?.voices ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看音色中心（需要 voices:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

/* 新增 / 编辑 */
const formOpen = ref(false)
const editing = ref<Row | null>(null)
const busy = ref(false)
const form = reactive({
  key: '',
  label: '',
  gender: '',
  locale: 'zh_CN',
  engine: 'say',
  sort_order: '100',
  description: '',
})

function openCreate() {
  editing.value = null
  Object.assign(form, {
    key: '', label: '', gender: '', locale: 'zh_CN', engine: 'say', sort_order: '100', description: '',
  })
  formOpen.value = true
}
function openEdit(row: Row) {
  editing.value = row
  Object.assign(form, {
    key: String(row.key ?? ''),
    label: String(row.label ?? ''),
    gender: String(row.gender ?? ''),
    locale: String(row.locale ?? 'zh_CN'),
    engine: String(row.engine ?? 'say'),
    sort_order: String(row.sort_order ?? 100),
    description: String(row.description ?? ''),
  })
  formOpen.value = true
}

async function submit() {
  if (!form.key.trim() || !form.label.trim()) return
  const reason = await confirm({
    title: editing.value ? `保存全局音色「${form.label}」？` : `新增全局音色「${form.label}」？`,
    desc: '全局音色对全部工作台可见，key 必须与 say -v 输出逐字符一致（带语言限定的要写全）。',
    confirmText: '确认保存',
    requireReason: true,
    reasonLabel: '修改原因',
  })
  if (!reason) return
  busy.value = true
  try {
    const body = {
      key: form.key.trim(),
      label: form.label.trim(),
      gender: form.gender,
      locale: form.locale.trim() || 'zh_CN',
      engine: form.engine.trim() || 'say',
      sort_order: Number(form.sort_order) || 100,
      description: form.description.trim(),
      reason,
    }
    if (editing.value) await api.put(`/voice-center/${editing.value.id}`, body)
    else await api.post('/voice-center', body)
    toast.success(editing.value ? '全局音色已更新' : '全局音色已新增')
    formOpen.value = false
    load()
  } finally {
    busy.value = false
  }
}

async function toggleEnabled(row: Row) {
  const next = !row.enabled
  const reason = await confirm({
    title: `${next ? '启用' : '停用'}全局音色「${row.label}」？`,
    desc: next ? '启用后全部工作台可在成片时选用。' : '停用后新建成片任务不可选用，历史任务展示不受影响。',
    confirmText: next ? '确认启用' : '确认停用',
    requireReason: true,
    reasonLabel: '操作原因',
  })
  if (!reason) return
  await api.put(`/voice-center/${row.id}`, { enabled: next, reason })
  toast.success(next ? '已启用' : '已停用')
  load()
}

async function remove(row: Row) {
  const reason = await confirm({
    title: `删除全局音色「${row.label}」？`,
    desc: '被成片任务引用过的音色后端会拒绝删除（请改停用）。删除不可恢复。',
    confirmText: '确认删除',
    danger: true,
    requireReason: true,
    reasonLabel: '删除原因',
  })
  if (!reason) return
  await api.del(`/voice-center/${row.id}?reason=${encodeURIComponent(String(reason))}`)
  toast.success('已删除')
  load()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="音色中心" desc="平台全局音色维护（全部工作台可见）；用户自加音色在前台由各工作台自管，不在此维护">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新增全局音色</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="全局音色" :value="num(voices.length)" hint="tts_voices · workspace_id 为空" />
      <StatCard label="已启用" :value="num(enabledCount)" hint="成片可选" />
      <StatCard label="已停用" :value="num(voices.length - enabledCount)" hint="历史任务仍可展示" />
      <Card>
        <CardContent class="p-5">
          <p class="text-[13px] text-muted-foreground">网关供给音色</p>
          <p class="mt-1.5 text-[13px] leading-relaxed">
            网关同步的音色资产在
            <NuxtLink to="/gateway-assets" class="text-primary underline-offset-4 hover:underline">网关资产</NuxtLink>
            查看，本页只管本地全局音色。
          </p>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader>
        <CardTitle>全局音色列表</CardTitle>
        <p class="text-[13px] text-muted-foreground">key 为传给 say -v 的完整音色名；改 key 前后端会校验历史任务引用</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState
          :loading="loading"
          :error="error"
          :empty="!loading && !error && !voices.length"
          empty-text="暂无全局音色，点击「新增全局音色」添加"
          @retry="load"
        />
        <Table v-if="!loading && !error && voices.length">
          <TableHeader>
            <TableRow>
              <TableHead>音色</TableHead><TableHead>性别</TableHead><TableHead>语言 / 引擎</TableHead>
              <TableHead>来源</TableHead><TableHead>排序</TableHead><TableHead>状态</TableHead>
              <TableHead>更新时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="v in voices" :key="String(v.id)">
              <TableCell>
                <p class="font-medium">{{ v.label }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ v.key }}</p>
                <p v-if="v.description" class="text-[12px] text-muted-foreground">{{ v.description }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="VOICE_GENDER_OPTIONS" :value="v.gender" fallback="未标注" /></TableCell>
              <TableCell class="text-muted-foreground">{{ v.locale }} · {{ v.engine }}</TableCell>
              <TableCell><OptionLabel :options="VOICE_SOURCE_OPTIONS" :value="v.source" badge /></TableCell>
              <TableCell>{{ v.sort_order }}</TableCell>
              <TableCell><OptionLabel :options="VOICE_ENABLED_OPTIONS" :value="v.enabled ? '1' : '0'" badge /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(v.updated_at) }}</TableCell>
              <TableCell class="text-right">
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" @click="toggleEnabled(v)">{{ v.enabled ? '停用' : '启用' }}</Button>
                  <Button variant="ghost" size="sm" @click="openEdit(v)">编辑</Button>
                  <Button variant="ghost" size="sm" class="text-destructive" @click="remove(v)">删除</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog
      v-model:open="formOpen"
      :title="editing ? `编辑全局音色 · ${editing.label}` : '新增全局音色'"
      class="max-w-md"
    >
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label>音色名（key，传给 say -v）</Label>
          <Input v-model="form.key" placeholder="Tingting 或 Eddy (中文（中国大陆）)" />
          <p class="text-[12px] leading-relaxed text-muted-foreground">
            填 say -v '?' 里的完整音色名，带语言限定的要写全，只写裸名会落到错误语言合成空音频。
          </p>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label>展示名</Label>
            <Input v-model="form.label" placeholder="婷婷（女声）" />
          </div>
          <div class="grid gap-2">
            <Label>性别</Label>
            <Select
              v-model="form.gender"
              :options="[{ value: '', label: '未标注' }, ...VOICE_GENDER_OPTIONS]"
            />
          </div>
          <div class="grid gap-2">
            <Label>语言（locale）</Label>
            <Input v-model="form.locale" placeholder="zh_CN" />
          </div>
          <div class="grid gap-2">
            <Label>排序（小的在前）</Label>
            <Input v-model="form.sort_order" type="number" placeholder="100" />
          </div>
        </div>
        <div class="grid gap-2">
          <Label>说明</Label>
          <Input v-model="form.description" placeholder="音色偏沉稳 / 适合讲述…" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy || !form.key.trim() || !form.label.trim()" @click="submit">
          {{ busy ? '保存中…' : editing ? '保存修改' : '新增' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>
