<script setup lang="ts">
import { RefreshCw, Upload } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import {
  optionLabel,
  SKILL_ENABLED_OPTIONS,
  SKILL_IMPORT_RESULT_OPTIONS,
  SKILL_IMPORT_STATUS_OPTIONS,
  SKILL_SOURCE_OPTIONS,
  SKILL_SURFACE_OPTIONS,
} from '~/utils/options'

/**
 * 技能中心（自前台 /skills 迁入）：全局技能单例的启停、环节挂载、
 * GitHub 安装、本地 SKILL.md 导入、注入预览。前台成稿/成片只保留勾选，
 * 勾选读接口（GET /skills?surface=）不受影响。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const runtime = useRuntimeConfig()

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
  return skills.value.filter((s) => [s.displayName, s.name, s.description, s.id, s.source, optionLabel(SKILL_SOURCE_OPTIONS, s.source, '')].join(' ').toLowerCase().includes(kw))
})
const enabledCount = computed(() => skills.value.filter((s) => s.enabled).length)

const label = (s: any) => s.displayName || s.name

/* 详情/编辑共用弹窗：显示名、描述、正文可编辑保存；id/原名/来源/挂载只读 */
const detail = ref<any>(null)
/* Dialog 开关与 detail 同步：关弹窗（遮罩/Esc/X）即清 detail */
const detailOpen = computed({
  get: () => !!detail.value,
  set: (v: boolean) => { if (!v) detail.value = null },
})
const detailLoading = ref(false)
const savingDetail = ref(false)
const form = ref({ displayName: '', description: '', body: '' })
async function openDetail(s: any) {
  detailLoading.value = true
  detail.value = { ...s }
  form.value = { displayName: s.displayName || s.name, description: s.description ?? '', body: '' }
  try {
    const data = await api.get(`/skill-center/${encodeURIComponent(s.id)}`, { silent: true })
    if (data?.skill) {
      detail.value = data.skill
      form.value = {
        displayName: data.skill.displayName || data.skill.name,
        description: data.skill.description ?? '',
        body: data.skill.body ?? '',
      }
    }
  } catch (e: any) {
    toast.error('详情加载失败', e?.message ?? '')
  } finally {
    detailLoading.value = false
  }
}
async function saveDetail() {
  if (!detail.value) return
  savingDetail.value = true
  try {
    const displayName = form.value.displayName.trim() === detail.value.name ? '' : form.value.displayName.trim()
    await api.post(`/skill-center/${encodeURIComponent(detail.value.id)}/update`, {
      displayName,
      description: form.value.description,
      body: form.value.body,
    })
    toast.success('技能已保存')
    detail.value = null
    await load()
  } catch (e: any) {
    toast.error('保存失败', e?.message ?? '')
  } finally {
    savingDetail.value = false
  }
}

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
    title: `卸载技能「${label(s)}」？`,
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
  } catch (e: any) {
    toast.error('安装失败', e?.message ?? '请求失败，请检查链接后重试')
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
    toast.success(`导入完成（${optionLabel(SKILL_IMPORT_RESULT_OPTIONS, res?.status ?? 'ok')}）`)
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
    <PageHeader title="技能中心" desc="平台内置技能的启停、环节挂载、安装导入与注入预览；用户自加技能在用户端本工作台维护，管理端不管">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-3">
      <StatCard label="平台技能" :value="skills.length" :hint="`已启用 ${enabledCount}`" />
      <StatCard label="全局挂载" :value="skills.filter((s) => (s.mountedSurfaces ?? []).includes('global')).length" hint="对所有环节生效" />
      <StatCard label="本地导入" :value="skills.filter((s) => s.source === 'local').length" hint="SKILL.md 导入" />
    </div>

    <Card>
      <CardHeader><CardTitle>安装技能</CardTitle></CardHeader>
      <CardContent class="grid gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <Input v-model="repo" class="max-w-md" placeholder="GitHub 仓库链接或 owner/repo，如 https://github.com/op7418/Humanizer-zh" />
          <Button size="sm" :disabled="installing || !repo.trim()" @click="installGithub">{{ installing ? '安装中…' : '从 GitHub 安装' }}</Button>
          <span class="text-[13px] text-muted-foreground">或</span>
          <Button size="sm" variant="outline" :disabled="importing" @click="fileInput?.click()"><Upload />导入 SKILL.md</Button>
          <input ref="fileInput" type="file" accept=".md,text/markdown" multiple class="hidden" @change="onFiles">
        </div>
        <div v-if="importPreview" class="grid gap-2 rounded-md border px-3 py-2.5">
          <p class="text-[13px] font-medium">导入预览（确认后落库，冲突项自动副本）</p>
          <div v-for="c in importPreview.candidates" :key="c.candidateId" class="flex flex-wrap items-center gap-2 text-[13px]">
            <OptionLabel :options="SKILL_IMPORT_STATUS_OPTIONS" :value="c.status" badge />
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
        <div class="pt-2"><SearchBox v-model="q" class="max-w-sm" placeholder="按名称 / 说明 / 来源搜索" /></div>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !shown.length" empty-text="暂无技能" @retry="load" />
        <!-- table-fixed + 列宽：长原名/id/仓库名在列内断行，不再溢出压到来源列
             （TableCell 默认 whitespace-nowrap，技能/来源列显式 whitespace-normal） -->
        <Table v-if="!loading && !error && shown.length" class="table-fixed">
          <colgroup>
            <col class="w-[29%]"><col class="w-[15%]"><col class="w-[27%]">
            <col class="w-16"><col class="w-28"><col class="w-36">
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>技能</TableHead><TableHead>来源</TableHead><TableHead>挂载环节</TableHead>
              <TableHead>启用</TableHead><TableHead>安装时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="s in shown" :key="s.id">
              <TableCell class="whitespace-normal py-3 align-top">
                <div class="grid min-w-0 gap-1">
                  <p class="font-medium leading-snug"><button type="button" class="break-words text-left hover:underline" @click="openDetail(s)">{{ label(s) }}</button></p>
                  <p class="line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">{{ s.description }}</p>
                  <p class="break-all font-mono text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" :title="`${s.displayName ? `原名 ${s.name} · ` : ''}${s.id}`"><span v-if="s.displayName">原名 {{ s.name }} · </span>{{ s.id }}<span v-if="s.bodyLength !== undefined"> · 正文 {{ s.bodyLength }} 字</span></p>
                </div>
              </TableCell>
              <TableCell class="whitespace-normal py-3 align-top">
                <p class="leading-snug"><OptionLabel :options="SKILL_SOURCE_OPTIONS" :value="s.source" badge /></p>
                <p v-if="s.owner" class="mt-1 break-all font-mono text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" :title="`${s.owner}/${s.repo}`">{{ s.owner }}/{{ s.repo }}</p>
              </TableCell>
              <TableCell class="whitespace-normal py-3 align-top">
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="sf in SKILL_SURFACE_OPTIONS" :key="sf.value" type="button"
                    class="rounded-full border px-2 py-0.5 text-[11px] transition-colors"
                    :class="(s.mountedSurfaces ?? []).includes(sf.value) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:text-foreground'"
                    @click="toggleMount(s, sf.value)"
                  >{{ sf.label }}</button>
                </div>
              </TableCell>
              <TableCell class="py-3 align-top"><Switch :model-value="!!s.enabled" @update:model-value="toggleEnabled(s)" /></TableCell>
              <TableCell class="whitespace-normal py-3 align-top text-[13px] leading-snug text-muted-foreground">{{ fmtDate(s.installedAt ?? s.importedAt) }}</TableCell>
              <TableCell class="py-3 text-right align-top">
                <Button variant="ghost" size="sm" @click="openDetail(s)">详情/编辑</Button>
                <Button variant="ghost" size="sm" @click="uninstall(s)">卸载</Button>
              </TableCell>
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
          <Select v-model="previewSurface" class="w-40" :options="SKILL_SURFACE_OPTIONS" />
          <Button size="sm" variant="outline" @click="loadPreview">生成预览</Button>
          <span v-if="preview" class="text-[13px] text-muted-foreground">{{ preview.length }} 字</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="s in skills" :key="s.id" type="button"
            class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
            :class="previewIds.includes(s.id) ? 'border-primary bg-primary/10 font-semibold text-primary' : 'text-muted-foreground hover:text-foreground'"
            @click="togglePreviewId(s.id)"
          >{{ label(s) }}</button>
        </div>
        <pre v-if="preview" class="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-[12px] leading-relaxed">{{ preview.text || '（无注入内容）' }}</pre>
      </CardContent>
    </Card>

    <!-- 技能详情/编辑弹窗：走 Dialog 组件（Portal 到 body），不再手写 fixed z-[90]——
         手写层受祖先层叠上下文影响且与确认弹窗同层；Dialog z-50 在侧栏(z-40)/顶栏之上，
         确认弹窗 elevated(z-[90]/[100]) 仍在其上，层级顺序正确 -->
    <Dialog
      v-model:open="detailOpen"
      class="max-w-2xl"
      :title="detail ? label(detail) : '技能详情'"
      :desc="detail ? `${detail.displayName ? `原名 ${detail.name} · ` : ''}${detail.id}` : undefined"
    >
        <div v-if="detail" class="grid gap-4">
          <p v-if="detailLoading" class="text-[13px] text-muted-foreground">加载详情…</p>
          <label class="grid gap-1.5">
            <span class="text-[12px] font-semibold text-muted-foreground">名称（显示名，清空或与原名相同恢复原名）</span>
            <Input v-model="form.displayName" maxlength="80" />
          </label>
          <label class="grid gap-1.5">
            <span class="text-[12px] font-semibold text-muted-foreground">描述</span>
            <textarea v-model="form.description" rows="3" maxlength="1000" class="w-full rounded-md border bg-white/60 p-2 text-[13px] leading-relaxed" />
          </label>
          <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
            <p><span class="text-muted-foreground">来源：</span><OptionLabel :options="SKILL_SOURCE_OPTIONS" :value="detail.source" badge /><span v-if="detail.owner"> · {{ detail.owner }}/{{ detail.repo }}</span></p>
            <p><span class="text-muted-foreground">状态：</span><OptionLabel :options="SKILL_ENABLED_OPTIONS" :value="detail.enabled ? '1' : '0'" badge /></p>
            <p v-if="detail.ref"><span class="text-muted-foreground">分支/版本：</span>{{ detail.ref }}<span v-if="detail.subdir"> / {{ detail.subdir }}</span></p>
            <p><span class="text-muted-foreground">安装时间：</span>{{ fmtDate(detail.installedAt ?? detail.importedAt) }}</p>
            <p v-if="detail.manifestPath" class="col-span-2 break-all"><span class="text-muted-foreground">清单路径：</span><span class="font-mono text-[12px]">{{ detail.manifestPath }}</span></p>
          </div>
          <div class="grid gap-1.5">
            <p class="text-[12px] font-semibold text-muted-foreground">挂载环节（在列表里切换）</p>
            <div class="flex flex-wrap gap-1.5">
              <OptionLabel v-for="k in (detail.mountedSurfaces ?? [])" :key="k" :options="SKILL_SURFACE_OPTIONS" :value="k" badge tone="secondary" />
              <span v-if="!(detail.mountedSurfaces ?? []).length" class="text-[13px] text-muted-foreground">未挂载任何环节</span>
            </div>
          </div>
          <label class="grid gap-1.5">
            <span class="text-[12px] font-semibold text-muted-foreground">正文（SKILL.md）· {{ form.body.length }} 字</span>
            <textarea v-model="form.body" rows="14" class="w-full rounded-md border bg-white/60 p-3 font-mono text-[12px] leading-relaxed" />
          </label>
        </div>
      <template #footer>
        <Button size="sm" variant="ghost" @click="detail = null">关闭</Button>
        <Button size="sm" :disabled="savingDetail || detailLoading" @click="saveDetail">{{ savingDetail ? '保存中…' : '保存' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
