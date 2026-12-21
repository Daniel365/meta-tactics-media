<script setup lang="ts">
import { RefreshCw, Upload } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'

/**
 * 技能中心（自前台 /skills 迁入）：全局技能单例的启停、环节挂载、
 * GitHub 安装、本地 SKILL.md 导入、注入预览。前台成稿/成片只保留勾选，
 * 勾选读接口（GET /skills?surface=）不受影响。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const runtime = useRuntimeConfig()

const SURFACES = [
  { key: 'sources', label: '选题' }, { key: 'writing', label: '成稿' },
  { key: 'production', label: '成片' }, { key: 'cover', label: '封面' },
  { key: 'repurpose', label: '一稿多吃' }, { key: 'publish', label: '发布复盘' },
  { key: 'copilot', label: '副驾' }, { key: 'agentic', label: '智能体规划' },
  { key: 'global', label: '全局' },
]

const loading = ref(true)
const error = ref('')
const skills = ref<any[]>([])
const q = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/skill-center', { silent: true })
    skills.value = data?.skills ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看技能中心（需要 skills:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const shown = computed(() => {
  const kw = q.value.trim().toLowerCase()
  if (!kw) return skills.value
  return skills.value.filter((s) => [s.name, s.description, s.id, s.source].join(' ').toLowerCase().includes(kw))
})
const enabledCount = computed(() => skills.value.filter((s) => s.enabled).length)

async function toggleEnabled(s: any) {
  await api.post(`/skill-center/${encodeURIComponent(s.id)}/${s.enabled ? 'disable' : 'enable'}`, {})
  toast.success(s.enabled ? '技能已停用' : '技能已启用')
  await load()
}
async function toggleMount(s: any, surface: string) {
  const on = !(s.mountedSurfaces ?? []).includes(surface)
  await api.post(`/skill-center/${encodeURIComponent(s.id)}/mount`, { surface, enabled: on })
  await load()
}
async function uninstall(s: any) {
  const reason = await confirm({
    title: `卸载技能「${s.name}」？`,
    desc: '卸载后各环节不再注入该技能；内置技能可能被后端拒绝。',
    confirmText: '确认卸载',
    danger: true,
    requireReason: true,
    reasonLabel: '卸载原因',
  })
  if (!reason) return
  await api.del(`/skill-center/${encodeURIComponent(s.id)}?reason=${encodeURIComponent(String(reason))}`)
  toast.success('技能已卸载')
  await load()
}

/* GitHub 安装 */
const repo = ref('')
const installing = ref(false)
async function installGithub() {
  if (!repo.value.trim()) return
  installing.value = true
  try {
    const res = await api.post('/skill-center/install-github', { repo: repo.value.trim() })
    if (res?.ok === false) toast.error('安装失败', res?.message ?? '')
    else {
      toast.success('技能已安装')
      repo.value = ''
      await load()
    }
  } finally {
    installing.value = false
  }
}

/* 本地导入：preview(multipart) → commit */
const fileInput = ref<HTMLInputElement | null>(null)
const importPreview = ref<any>(null)
const importing = ref(false)
async function onFiles(e: Event) {
  const files = Array.from((e.target as HTMLInputElement).files ?? [])
  if (!files.length) return
  importing.value = true
  try {
    const form = new FormData()
    for (const f of files) form.append('files', f)
    const base = String(runtime.public.apiBase || '/api').replace(/\/$/, '')
    const res = await fetch(`${base}/admin/skill-center/import/preview`, {
      method: 'POST', credentials: 'include', body: form,
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.message ?? `导入预览失败（${res.status}）`)
    importPreview.value = data
  } catch (err: any) {
    toast.error('导入预览失败', err?.message ?? '')
  } finally {
    importing.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}
async function commitImport() {
  if (!importPreview.value) return
  const items = (importPreview.value.candidates ?? [])
    .filter((c: any) => c.status !== 'invalid')
    .map((c: any) => ({
      candidateId: c.candidateId,
      action: c.status === 'conflict' ? 'copy' : 'create',
      enable: true,
    }))
  if (!items.length) {
    toast.error('没有可导入的技能', '候选均无效，请检查 SKILL.md 格式')
    return
  }
  importing.value = true
  try {
    const res = await api.post('/skill-center/import', { token: importPreview.value.token, items })
    toast.success(`导入完成（${res?.status ?? 'ok'}）`)
    importPreview.value = null
    await load()
  } finally {
    importing.value = false
  }
}

/* 注入预览 */
const previewSurface = ref('writing')
const previewIds = ref<string[]>([])
const preview = ref<any>(null)
async function loadPreview() {
  const ids = previewIds.value.join(',')
  preview.value = await api.get(
    `/skill-center/inject-preview?surface=${encodeURIComponent(previewSurface.value)}${ids ? `&ids=${encodeURIComponent(ids)}` : ''}`,
  )
}
function togglePreviewId(id: string) {
  previewIds.value = previewIds.value.includes(id)
    ? previewIds.value.filter((x) => x !== id)
    : [...previewIds.value, id]
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="技能中心" desc="全局技能的启停、环节挂载、安装导入与注入预览（自前台技能管理迁入）">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-3">
      <StatCard label="技能总数" :value="skills.length" :hint="`已启用 ${enabledCount}`" />
      <StatCard label="全局挂载" :value="skills.filter((s) => (s.mountedSurfaces ?? []).includes('global')).length" hint="对所有环节生效" />
      <StatCard label="本地导入" :value="skills.filter((s) => s.source === 'local').length" hint="SKILL.md 导入" />
    </div>

    <Card>
      <CardHeader><CardTitle>安装技能</CardTitle></CardHeader>
      <CardContent class="grid gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <Input v-model="repo" class="max-w-sm" placeholder="GitHub 仓库 owner/repo" />
          <Button size="sm" :disabled="installing || !repo.trim()" @click="installGithub">{{ installing ? '安装中…' : '从 GitHub 安装' }}</Button>
          <span class="text-[13px] text-muted-foreground">或</span>
          <Button size="sm" variant="outline" :disabled="importing" @click="fileInput?.click()"><Upload />导入 SKILL.md</Button>
          <input ref="fileInput" type="file" accept=".md,text/markdown" multiple class="hidden" @change="onFiles">
        </div>
        <div v-if="importPreview" class="grid gap-2 rounded-md border px-3 py-2.5">
          <p class="text-[13px] font-medium">导入预览（确认后落库，冲突项自动副本）</p>
          <div v-for="c in importPreview.candidates" :key="c.candidateId" class="flex flex-wrap items-center gap-2 text-[13px]">
            <Badge :variant="c.status === 'ok' ? 'success' : c.status === 'conflict' ? 'warning' : 'destructive'">{{ c.status }}</Badge>
            <span class="font-medium">{{ c.parsed?.name ?? c.fileName }}</span>
            <span class="text-muted-foreground">{{ c.fileName }} · {{ c.sizeBytes }} B<span v-if="c.reason"> · {{ c.reason }}</span></span>
          </div>
          <div class="flex gap-2">
            <Button size="sm" :disabled="importing" @click="commitImport">确认导入</Button>
            <Button size="sm" variant="outline" @click="importPreview = null">取消</Button>
          </div>
        </div>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>技能列表</CardTitle>
        <div class="pt-2"><Input v-model="q" class="max-w-sm" placeholder="按名称 / 说明 / 来源搜索" /></div>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !shown.length" empty-text="暂无技能" @retry="load" />
        <Table v-if="!loading && !error && shown.length">
          <TableHeader>
            <TableRow>
              <TableHead>技能</TableHead><TableHead>来源</TableHead><TableHead>挂载环节</TableHead>
              <TableHead>启用</TableHead><TableHead>安装时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="s in shown" :key="s.id">
              <TableCell class="max-w-72">
                <p class="font-medium">{{ s.name }}</p>
                <p class="line-clamp-2 text-[12px] text-muted-foreground">{{ s.description }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ s.id }}<span v-if="s.bodyLength !== undefined"> · 正文 {{ s.bodyLength }} 字</span></p>
              </TableCell>
              <TableCell>{{ s.source }}<span v-if="s.owner" class="block text-[12px] text-muted-foreground">{{ s.owner }}/{{ s.repo }}</span></TableCell>
              <TableCell>
                <div class="flex max-w-80 flex-wrap gap-1">
                  <button
                    v-for="sf in SURFACES" :key="sf.key" type="button"
                    class="rounded-full border px-2 py-0.5 text-[11px] transition-colors"
                    :class="(s.mountedSurfaces ?? []).includes(sf.key) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:text-foreground'"
                    @click="toggleMount(s, sf.key)"
                  >{{ sf.label }}</button>
                </div>
              </TableCell>
              <TableCell><Switch :model-value="!!s.enabled" @update:model-value="toggleEnabled(s)" /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(s.installedAt ?? s.importedAt) }}</TableCell>
              <TableCell class="text-right"><Button variant="ghost" size="sm" @click="uninstall(s)">卸载</Button></TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card>
      <CardHeader>
        <CardTitle>注入预览</CardTitle>
        <p class="text-[13px] text-muted-foreground">勾选技能后，模型 system 末尾实际收到的文本（验证技能是否真生效）。</p>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <Select v-model="previewSurface" class="w-40" :options="SURFACES.map((s) => ({ value: s.key, label: s.label }))" />
          <Button size="sm" variant="outline" @click="loadPreview">生成预览</Button>
          <span v-if="preview" class="text-[13px] text-muted-foreground">{{ preview.length }} 字</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="s in skills" :key="s.id" type="button"
            class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
            :class="previewIds.includes(s.id) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:text-foreground'"
            @click="togglePreviewId(s.id)"
          >{{ s.name }}</button>
        </div>
        <pre v-if="preview" class="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-[12px] leading-relaxed">{{ preview.text || '（无注入内容）' }}</pre>
      </CardContent>
    </Card>
  </div>
</template>
