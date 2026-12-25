<script setup lang="ts">
/**
 * JsonConfigEditor v1.0.0 —— 三端统一 JSON 配置编辑器（元弈梦媒 / 元弈网关 / 官网同步维护，改动须三端同步版本号）。
 * 形态参考 json.cn：代码编辑（行号/等宽/Tab 缩进）+ 树形视图（展开/收起全部、逐节点折叠），
 * 格式化 / 压缩 / 校验（错误定位行列）/ 复制 / 导入 .json 文件 / 导出下载 / 搜索键名。
 * 零重依赖：纯 textarea + 递归扁平树，不引入编辑器库。暖米玻璃感、14px、shadcn-vue 风格。
 */
import {
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  ListTree,
  Minimize2,
  Search,
  Upload,
  Wand2,
  XCircle,
} from 'lucide-vue-next'

const props = withDefaults(
  defineProps<{
    modelValue: string
    /** 导出下载文件名 */
    filename?: string
    placeholder?: string
    readonly?: boolean
  }>(),
  { filename: 'config.json', placeholder: '在此粘贴 JSON，或点「导入文件」选择 .json', readonly: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const toast = useToast()
const view = ref<'code' | 'tree'>('code')
const searchQ = ref('')
const searchIdx = ref(-1)
const fileInput = ref<HTMLInputElement | null>(null)
const textarea = ref<HTMLTextAreaElement | null>(null)
const gutter = ref<HTMLElement | null>(null)
const scrollTop = ref(0)

const text = computed({
  get: () => props.modelValue,
  set: (v: string) => emit('update:modelValue', v),
})

/* ---------- 解析 / 校验 ---------- */
interface ParseState { ok: boolean; value: unknown; error: string; line: number; col: number; pos: number }
const parsed = computed<ParseState>(() => {
  const raw = props.modelValue
  if (!raw.trim()) return { ok: false, value: null, error: '内容为空', line: 1, col: 1, pos: 0 }
  try {
    return { ok: true, value: JSON.parse(raw), error: '', line: 0, col: 0, pos: -1 }
  } catch (e: any) {
    const msg = String(e?.message ?? 'JSON 解析失败')
    const m = msg.match(/position (\d+)/i)
    const pos = m ? Math.min(Number(m[1]), raw.length) : 0
    const before = raw.slice(0, pos)
    const line = before.split('\n').length
    const col = pos - before.lastIndexOf('\n')
    return { ok: false, value: null, error: msg, line, col, pos }
  }
})
const lineCount = computed(() => Math.max(1, props.modelValue.split('\n').length))

function validate() {
  if (parsed.value.ok) {
    toast.success('JSON 校验通过')
    return
  }
  toast.error(`JSON 不合法：第 ${parsed.value.line} 行第 ${parsed.value.col} 列`, parsed.value.error)
  if (view.value !== 'code') view.value = 'code'
  nextTick(() => {
    const el = textarea.value
    if (!el) return
    el.focus()
    el.setSelectionRange(parsed.value.pos, Math.min(parsed.value.pos + 1, props.modelValue.length))
    el.scrollTop = Math.max(0, (parsed.value.line - 4) * 20)
  })
}

function format() {
  if (!parsed.value.ok) return validate()
  text.value = JSON.stringify(parsed.value.value, null, 2)
}
function compress() {
  if (!parsed.value.ok) return validate()
  text.value = JSON.stringify(parsed.value.value)
}
async function copyAll() {
  try {
    await navigator.clipboard.writeText(props.modelValue)
    toast.success('已复制 JSON')
  } catch {
    toast.info('复制失败，请手动选中复制')
  }
}
function download() {
  const blob = new Blob([props.modelValue], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = props.filename
  a.click()
  URL.revokeObjectURL(url)
}
async function onFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  ;(e.target as HTMLInputElement).value = ''
  if (!file) return
  try {
    text.value = await file.text()
    toast.success(`已导入文件 ${file.name}`, '请校验后预览确认再落库')
  } catch {
    toast.error('读取文件失败')
  }
}

/* ---------- 代码区：行号同步 / Tab ---------- */
function onScroll(e: Event) {
  scrollTop.value = (e.target as HTMLTextAreaElement).scrollTop
}
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Tab' || props.readonly) return
  e.preventDefault()
  const el = textarea.value
  if (!el) return
  const { selectionStart: s, selectionEnd: en } = el
  text.value = `${props.modelValue.slice(0, s)}  ${props.modelValue.slice(en)}`
  nextTick(() => el.setSelectionRange(s + 2, s + 2))
}

/* ---------- 搜索键名 ---------- */
const matchPositions = computed<number[]>(() => {
  const q = searchQ.value.trim().toLowerCase()
  if (!q) return []
  const hay = props.modelValue.toLowerCase()
  const out: number[] = []
  let i = hay.indexOf(q)
  while (i !== -1 && out.length < 500) {
    out.push(i)
    i = hay.indexOf(q, i + q.length)
  }
  return out
})
watch(searchQ, () => { searchIdx.value = -1 })
function nextMatch() {
  if (!matchPositions.value.length) return
  if (view.value !== 'code') view.value = 'code'
  searchIdx.value = (searchIdx.value + 1) % matchPositions.value.length
  const pos = matchPositions.value[searchIdx.value]
  const line = props.modelValue.slice(0, pos).split('\n').length
  nextTick(() => {
    const el = textarea.value
    if (!el) return
    el.focus()
    el.setSelectionRange(pos, pos + searchQ.value.trim().length)
    el.scrollTop = Math.max(0, (line - 4) * 20)
  })
}

/* ---------- 树形视图 ---------- */
interface TreeRow {
  path: string
  key: string
  depth: number
  container: boolean
  count: number
  preview: string
  kind: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'
}
const collapsed = ref<Set<string>>(new Set())
function kindOf(v: unknown): TreeRow['kind'] {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v as TreeRow['kind']
}
const treeRows = computed<TreeRow[]>(() => {
  if (!parsed.value.ok) return []
  const rows: TreeRow[] = []
  const walk = (key: string, value: unknown, path: string, depth: number) => {
    const kind = kindOf(value)
    const container = kind === 'object' || kind === 'array'
    const entries = container ? Object.entries(value as Record<string, unknown>) : []
    rows.push({
      path, key, depth, container, count: entries.length, kind,
      preview: container
        ? (kind === 'array' ? `[ ${entries.length} 项 ]` : `{ ${entries.length} 键 }`)
        : kind === 'string'
          ? `"${String(value).length > 80 ? `${String(value).slice(0, 80)}…` : String(value)}"`
          : String(value),
    })
    if (container && !collapsed.value.has(path)) {
      for (const [k, v] of entries) walk(k, v, path ? `${path}.${k}` : k, depth + 1)
    }
  }
  walk('root', parsed.value.value, '', 0)
  return rows
})
function allContainerPaths(): string[] {
  const out: string[] = []
  const walk = (value: unknown, path: string) => {
    if (value === null || typeof value !== 'object') return
    out.push(path)
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      walk(v, path ? `${path}.${k}` : k)
    }
  }
  if (parsed.value.ok) walk(parsed.value.value, '')
  return out
}
function expandAll() { collapsed.value = new Set() }
function collapseAll() { collapsed.value = new Set(allContainerPaths().filter((p) => p !== '')) }
function toggleNode(path: string) {
  const next = new Set(collapsed.value)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  collapsed.value = next
}
const kindClass = (kind: TreeRow['kind']) => ({
  string: 'text-emerald-700 dark:text-emerald-400',
  number: 'text-sky-700 dark:text-sky-400',
  boolean: 'text-amber-700 dark:text-amber-400',
  null: 'text-muted-foreground italic',
  object: 'text-muted-foreground',
  array: 'text-muted-foreground',
}[kind])
</script>

<template>
  <div class="overflow-hidden rounded-xl border bg-white/55 text-sm shadow-sm backdrop-blur dark:bg-white/5">
    <!-- 工具栏 -->
    <div class="flex flex-wrap items-center gap-1.5 border-b bg-muted/35 px-2.5 py-2">
      <div class="flex rounded-lg border bg-background/70 p-0.5">
        <Button variant="ghost" size="sm" class="h-7 px-2.5" :class="view === 'code' ? 'bg-primary/10 text-primary' : ''" @click="view = 'code'">
          <Braces class="size-3.5" />代码
        </Button>
        <Button variant="ghost" size="sm" class="h-7 px-2.5" :class="view === 'tree' ? 'bg-primary/10 text-primary' : ''" @click="view = 'tree'">
          <ListTree class="size-3.5" />树形
        </Button>
      </div>
      <Button variant="outline" size="sm" class="h-8" :disabled="readonly" @click="format"><Wand2 class="size-3.5" />格式化</Button>
      <Button variant="outline" size="sm" class="h-8" :disabled="readonly" @click="compress"><Minimize2 class="size-3.5" />压缩</Button>
      <Button variant="outline" size="sm" class="h-8" @click="validate"><CheckCircle2 class="size-3.5" />校验</Button>
      <Button variant="outline" size="sm" class="h-8" @click="copyAll"><Copy class="size-3.5" />复制</Button>
      <Button variant="outline" size="sm" class="h-8" :disabled="readonly" @click="fileInput?.click()"><Upload class="size-3.5" />导入文件</Button>
      <Button variant="outline" size="sm" class="h-8" @click="download"><Download class="size-3.5" />导出下载</Button>
      <template v-if="view === 'tree'">
        <Button variant="ghost" size="sm" class="h-8" @click="expandAll"><ChevronsUpDown class="size-3.5" />展开全部</Button>
        <Button variant="ghost" size="sm" class="h-8" @click="collapseAll"><ChevronsDownUp class="size-3.5" />收起全部</Button>
      </template>
      <div class="ml-auto flex items-center gap-1.5">
        <div class="relative">
          <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="searchQ" class="h-8 w-44 pl-7 text-[13px]" placeholder="搜索键名" @keydown.enter.prevent="nextMatch" />
        </div>
        <span v-if="searchQ.trim()" class="whitespace-nowrap text-[12px] text-muted-foreground">
          {{ matchPositions.length ? `${searchIdx + 1 > 0 ? searchIdx + 1 : 0} / ${matchPositions.length}` : '无匹配' }}
        </span>
        <Button v-if="searchQ.trim()" variant="outline" size="sm" class="h-8" :disabled="!matchPositions.length" @click="nextMatch">下一个</Button>
      </div>
      <input ref="fileInput" type="file" accept=".json,application/json" class="hidden" @change="onFile">
    </div>

    <!-- 代码视图 -->
    <div v-show="view === 'code'" class="relative flex h-[420px] bg-background/60">
      <div ref="gutter" class="w-12 shrink-0 select-none overflow-hidden border-r bg-muted/30 py-3 text-right font-mono text-[12px] leading-5 text-muted-foreground/80">
        <div :style="{ transform: `translateY(-${scrollTop}px)` }">
          <div v-for="n in lineCount" :key="n" class="pr-2.5" :class="!parsed.ok && n === parsed.line ? 'font-bold text-destructive' : ''">{{ n }}</div>
        </div>
      </div>
      <textarea
        ref="textarea"
        v-model="text"
        :readonly="readonly"
        :placeholder="placeholder"
        spellcheck="false"
        class="h-full min-w-0 flex-1 resize-none bg-transparent px-3 py-3 font-mono text-[12.5px] leading-5 outline-none placeholder:text-muted-foreground/60"
        @scroll="onScroll"
        @keydown="onKeydown"
      />
    </div>

    <!-- 树形视图 -->
    <div v-show="view === 'tree'" class="h-[420px] overflow-auto bg-background/60 px-2 py-2 font-mono text-[12.5px] leading-6">
      <p v-if="!parsed.ok" class="px-2 py-6 text-center font-sans text-[13px] text-destructive">
        JSON 不合法（第 {{ parsed.line }} 行第 {{ parsed.col }} 列），修正后才能看树形视图
      </p>
      <template v-else>
        <div
          v-for="row in treeRows"
          :key="row.path || 'root'"
          class="flex items-center gap-1 rounded px-1.5 hover:bg-muted/50"
          :class="searchQ.trim() && row.key.toLowerCase().includes(searchQ.trim().toLowerCase()) ? 'bg-amber-200/50 dark:bg-amber-400/20' : ''"
          :style="{ paddingLeft: `${row.depth * 18 + 6}px` }"
        >
          <button
            v-if="row.container && row.count"
            type="button"
            class="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
            :aria-label="collapsed.has(row.path) ? '展开' : '收起'"
            @click="toggleNode(row.path)"
          >
            <ChevronRight v-if="collapsed.has(row.path)" class="size-3.5" />
            <ChevronDown v-else class="size-3.5" />
          </button>
          <span v-else class="size-4 shrink-0" />
          <span class="font-medium text-foreground/90">{{ row.key }}</span>
          <span class="text-muted-foreground">:</span>
          <span class="min-w-0 truncate" :class="kindClass(row.kind)" :title="row.preview">{{ row.preview }}</span>
        </div>
      </template>
    </div>

    <!-- 状态栏 -->
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-t bg-muted/35 px-3 py-1.5 text-[12px]">
      <span v-if="parsed.ok" class="flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 class="size-3.5" />JSON 合法
      </span>
      <span v-else class="flex items-center gap-1 text-destructive">
        <XCircle class="size-3.5" />第 {{ parsed.line }} 行第 {{ parsed.col }} 列：{{ parsed.error }}
      </span>
      <span class="ml-auto text-muted-foreground">{{ lineCount }} 行 · {{ modelValue.length }} 字符</span>
    </div>
  </div>
</template>
