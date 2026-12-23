<script setup lang="ts">
import { Pause, Play, Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'
import {
  optionLabel,
  VOICE_ENABLED_OPTIONS,
  VOICE_ENGINE_OPTIONS,
  VOICE_GENDER_OPTIONS,
  VOICE_LOCALE_OPTIONS,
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

/* 性别筛选：全部 / 男声 / 女声，未标注只在「全部」出现（与用户端音色管理一致） */
const genderFilter = ref('')
const normalizeGender = (gender: unknown): 'female' | 'male' | '' => {
  const g = String(gender ?? '').trim().toLowerCase()
  if (g === 'female' || g === 'f' || g === '女' || g === '女声') return 'female'
  if (g === 'male' || g === 'm' || g === '男' || g === '男声') return 'male'
  return ''
}
const genderCounts = computed(() => ({
  all: voices.value.length,
  male: voices.value.filter((v) => normalizeGender(v.gender) === 'male').length,
  female: voices.value.filter((v) => normalizeGender(v.gender) === 'female').length,
  unlabeled: voices.value.filter((v) => !normalizeGender(v.gender)).length,
}))
const genderFilterOptions = computed(() => [
  { value: '', label: `全部（${genderCounts.value.all}）` },
  ...(['male', 'female'] as const).map((g) => ({
    value: g,
    label: `${optionLabel(VOICE_GENDER_OPTIONS, g)}（${genderCounts.value[g]}）`,
  })),
])
const filteredVoices = computed(() =>
  genderFilter.value
    ? voices.value.filter((v) => normalizeGender(v.gender) === genderFilter.value)
    : voices.value,
)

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

/* 试听：后端按 key 本机 say 合成固定样例；同一时间只播一个 */
const previewLoadingId = ref('')
const previewId = ref('')
const previewPaused = ref(false)
let previewAudio: HTMLAudioElement | null = null
let previewUrl = ''

function stopPreview() {
  previewAudio?.pause()
  previewAudio = null
  if (previewUrl) URL.revokeObjectURL(previewUrl)
  previewUrl = ''
  previewId.value = ''
  previewPaused.value = false
}

async function togglePreview(row: Row) {
  const id = String(row.id)
  if (previewId.value === id && previewAudio) {
    if (previewAudio.paused) {
      await previewAudio.play()
      previewPaused.value = false
    } else {
      previewAudio.pause()
      previewPaused.value = true
    }
    return
  }
  stopPreview()
  previewLoadingId.value = id
  try {
    const res = await fetch(`/api/admin/voice-center/${encodeURIComponent(id)}/preview`, {
      method: 'POST',
      credentials: 'include',
    })
    if (!res.ok) {
      const data: any = await res.json().catch(() => null)
      throw new Error(data?.message || `试听失败（${res.status}）`)
    }
    const blob = await res.blob()
    previewUrl = URL.createObjectURL(blob)
    previewAudio = new Audio(previewUrl)
    previewId.value = id
    previewPaused.value = false
    previewAudio.onended = stopPreview
    previewAudio.onerror = () => {
      toast.error('试听失败', '音频播放失败，请重试')
      stopPreview()
    }
    await previewAudio.play()
  } catch (e: any) {
    toast.error('试听失败', e?.message ?? '合成失败，请稍后重试')
    stopPreview()
  } finally {
    previewLoadingId.value = ''
  }
}
onUnmounted(stopPreview)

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
    gender: normalizeGender(row.gender),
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
      <StatCard label="全局音色" :value="num(voices.length)" :hint="`男声 ${genderCounts.male} · 女声 ${genderCounts.female} · 未标注 ${genderCounts.unlabeled}`" />
      <StatCard label="已启用" :value="num(enabledCount)" hint="成片可选" />
      <StatCard label="已停用" :value="num(voices.length - enabledCount)" hint="历史任务仍可展示" />
      <Card>
        <CardContent class="p-5">
          <p class="text-[13px] text-muted-foreground">网关供给音色</p>
          <p class="mt-1.5 text-[13px] leading-relaxed">
            网关同步状态、调用与成本在
            <NuxtLink to="/gateway-assets" class="text-primary underline-offset-4 hover:underline">网关监控</NuxtLink>
            查看，本页只管本地全局音色。
          </p>
        </CardContent>
      </Card>
    </div>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>全局音色列表</CardTitle>
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[12px] text-muted-foreground">未标注只在「全部」显示</span>
            <Select
              v-model="genderFilter"
              class="w-32"
              aria-label="音色性别筛选"
              :options="genderFilterOptions"
            />
          </div>
        </div>
        <p class="text-[13px] text-muted-foreground">key 为传给 say -v 的完整音色名；点「试听」按该音色合成样例「你好，我是…欢迎使用元弈梦媒」；改 key 前后端会校验历史任务引用</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState
          :loading="loading"
          :error="error"
          :empty="!loading && !error && !voices.length"
          empty-text="暂无全局音色，点击「新增全局音色」添加"
          @retry="load"
        />
        <div v-if="!loading && !error && voices.length && !filteredVoices.length" class="grid justify-items-center gap-2 py-10 text-center">
          <p class="text-sm font-medium">暂无{{ optionLabel(VOICE_GENDER_OPTIONS, genderFilter) }}音色</p>
          <p class="max-w-md text-[13px] text-muted-foreground">
            当前没有标注为{{ optionLabel(VOICE_GENDER_OPTIONS, genderFilter) }}的全局音色；未标注性别的音色不会算进来，可切回「全部」查看，或新增音色时选择性别。
          </p>
          <Button variant="outline" size="sm" @click="genderFilter = ''">查看全部音色</Button>
        </div>
        <Table v-if="!loading && !error && filteredVoices.length">
          <TableHeader>
            <TableRow>
              <TableHead>音色</TableHead><TableHead>性别</TableHead><TableHead>语言 / 引擎</TableHead>
              <TableHead>来源</TableHead><TableHead>排序</TableHead><TableHead>状态</TableHead>
              <TableHead>更新时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="v in filteredVoices" :key="String(v.id)">
              <TableCell>
                <p class="font-medium">{{ v.label }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ v.key }}</p>
                <p v-if="v.description" class="text-[12px] text-muted-foreground">{{ v.description }}</p>
              </TableCell>
              <TableCell><OptionLabel :options="VOICE_GENDER_OPTIONS" :value="normalizeGender(v.gender)" fallback="未标注" /></TableCell>
              <TableCell class="text-muted-foreground"><OptionLabel :options="VOICE_LOCALE_OPTIONS" :value="v.locale" /> · <OptionLabel :options="VOICE_ENGINE_OPTIONS" :value="v.engine" /></TableCell>
              <TableCell><OptionLabel :options="VOICE_SOURCE_OPTIONS" :value="v.source" badge /></TableCell>
              <TableCell>{{ v.sort_order }}</TableCell>
              <TableCell><OptionLabel :options="VOICE_ENABLED_OPTIONS" :value="v.enabled ? '1' : '0'" badge /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(v.updated_at) }}</TableCell>
              <TableCell class="text-right">
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" :disabled="previewLoadingId === String(v.id)" @click="togglePreview(v)">
                    <Pause v-if="previewId === String(v.id) && !previewPaused" />
                    <Play v-else />
                    {{ previewLoadingId === String(v.id) ? '合成中…' : previewId === String(v.id) ? (previewPaused ? '继续' : '暂停') : '试听' }}
                  </Button>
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
