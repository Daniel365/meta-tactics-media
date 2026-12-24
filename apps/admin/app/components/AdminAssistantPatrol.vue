<template>
  <!-- 定时巡检（P1）：只读巡检 + 晨报；定时只生成提议，永不自动执行高风险写操作 -->
  <section class="grid gap-3 rounded-xl border border-border bg-background/70 p-3 backdrop-blur-sm" aria-label="定时巡检与晨报">
    <div class="flex flex-wrap items-center gap-2">
      <b class="min-w-0 flex-1">定时巡检与晨报</b>
      <Badge v-if="status" :variant="status.enabled ? 'success' : 'secondary'">
        {{ status.enabled ? '定时巡检已开启' : '定时巡检未开启' }}
      </Badge>
      <Button
        size="sm"
        :disabled="busy || loading || status?.canRunNow === false"
        :title="status?.canRunNow === false ? '当前角色无立即巡检权限' : '立即跑一次只读巡检，不改任何配置'"
        @click="runNow"
      >
        <Play class="h-3.5 w-3.5" aria-hidden="true" />
        {{ busy ? '巡检中…' : '立即只读巡检' }}
      </Button>
    </div>
    <p class="text-[12px] leading-relaxed text-muted-foreground">
      定时巡检只做只读检查、生成晨报与提议，永不自动执行退分、改配置等高风险写操作；高风险永不预授权，提议仍需你在本页逐条确认。
    </p>
    <p v-if="status?.canRunNow === false" class="text-[12px] text-muted-foreground">
      当前角色无立即巡检权限，「立即只读巡检」已禁用；晨报仍可查看。
    </p>
    <p v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[12px] text-muted-foreground">{{ notice }}</p>

    <p v-if="loading && !status" class="py-2 text-center text-[12px] text-muted-foreground">正在加载巡检状态…</p>
    <div v-else-if="status" class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div class="rounded-xl border border-border bg-background p-3">
        <span class="text-[12px] text-muted-foreground">巡检计划</span>
        <b class="block truncate text-[14px]" :title="status.schedule">{{ status.schedule || '未返回计划' }}</b>
      </div>
      <div class="rounded-xl border border-border bg-background p-3">
        <span class="text-[12px] text-muted-foreground">下次巡检</span>
        <b class="block text-[14px]">{{ fmtTime(status.nextRunAt) || '未排期' }}</b>
      </div>
      <div class="rounded-xl border border-border bg-background p-3">
        <span class="text-[12px] text-muted-foreground">上次巡检</span>
        <b class="block text-[14px]">{{ fmtTime(status.lastRunAt) || '尚未运行' }}</b>
      </div>
      <div class="rounded-xl border border-border bg-background p-3">
        <span class="text-[12px] text-muted-foreground">上次结果</span>
        <b class="block text-[14px]">{{ status.running ? '运行中' : runStatusLabel(status.lastStatus) }}</b>
      </div>
    </div>

    <!-- 最近晨报 -->
    <div class="grid gap-2 rounded-xl border border-border bg-secondary/20 p-3">
      <div class="flex flex-wrap items-baseline gap-2">
        <strong class="min-w-0 flex-1 text-[13px]">{{ report?.title || '最近晨报' }}</strong>
        <span v-if="report?.generatedAt" class="text-[11.5px] text-muted-foreground">{{ fmtTime(report.generatedAt) }}</span>
      </div>
      <template v-if="report">
        <p v-if="report.summary" class="whitespace-pre-wrap text-[12.5px] leading-relaxed">{{ report.summary }}</p>
        <ul v-if="report.items.length" class="grid gap-1.5">
          <li
            v-for="(item, i) in report.items"
            :key="i"
            class="flex items-start gap-2 rounded-lg border border-border bg-background px-3 py-2 text-[12.5px] leading-relaxed"
          >
            <Badge v-if="item.severity" :variant="severityVariant(item.severity)" class="mt-0.5 shrink-0">{{ severityLabel(item.severity) }}</Badge>
            <span class="min-w-0 flex-1">{{ item.text }}</span>
          </li>
        </ul>
        <p v-if="!report.summary && !report.items.length" class="text-[12px] text-muted-foreground">
          晨报已生成但后端未返回正文，请查看上方巡检状态或稍后刷新本页。
        </p>
      </template>
      <p v-else class="text-[12.5px] leading-relaxed text-muted-foreground">
        暂无晨报。定时巡检只读运行后会在这里汇总服务、任务与成本异常；也可以点「立即只读巡检」先跑一次。
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { Play } from 'lucide-vue-next'

/**
 * 契约：GET /admin/assistant/patrol/status，POST /admin/assistant/patrol/run-now。
 * 字段防御解析（status/report 多种嵌套）；失败明示，不用旧数据冒充刚跑完。
 */
interface PatrolStatus {
  enabled: boolean
  schedule: string
  nextRunAt: string
  lastRunAt: string
  lastStatus: string
  running: boolean
  canRunNow: boolean | null
}
interface ReportItem { text: string; severity: string }
interface MorningReport { title: string; summary: string; generatedAt: string; items: ReportItem[] }

const api = useAdminApi()
const status = ref<PatrolStatus | null>(null)
const report = ref<MorningReport | null>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')

const errText = (e: any, prefix: string) => `${prefix}${e?.status ? `（${e.status}）` : ''}：${e?.message ?? '未知错误'}`
const runStatusLabel = (s: string) => ({
  succeeded: '正常完成', success: '正常完成', ok: '正常完成', completed: '正常完成',
  failed: '巡检失败', running: '运行中', skipped: '已跳过', '': '尚无结果',
} as Record<string, string>)[s] ?? s
const severityLabel = (s: string) => ({ high: '高', critical: '严重', error: '异常', medium: '中', warn: '提醒', warning: '提醒', low: '低', info: '信息' } as Record<string, string>)[s] ?? s
const severityVariant = (s: string) =>
  s === 'high' || s === 'critical' || s === 'error' ? 'destructive' : s === 'medium' || s === 'warn' || s === 'warning' ? 'warning' : 'secondary'
function fmtTime(v: string): string {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function normalizeReport(raw: any): MorningReport | null {
  // run-now 直接回晨报本体 {summary,findings,...}，status 回 {latestReport}
  const r = raw?.morningReport ?? raw?.latestReport ?? raw?.report ?? raw?.lastReport
    ?? (raw && (typeof raw.summary === 'string' || Array.isArray(raw.findings)) ? raw : null)
  if (!r || typeof r !== 'object') return null
  const rawItems = Array.isArray(r.items) ? r.items
    : Array.isArray(r.findings) ? r.findings
    : Array.isArray(r.alerts) ? r.alerts
    : Array.isArray(r.highlights) ? r.highlights : []
  return {
    title: String(r.title ?? '最近晨报'),
    summary: String(r.summary ?? r.content ?? r.body ?? r.text ?? '').trim(),
    generatedAt: String(r.generatedAt ?? r.generated_at ?? r.createdAt ?? r.created_at ?? r.at ?? ''),
    items: rawItems.map((it: any) => typeof it === 'string'
      ? { text: it, severity: '' }
      : {
          text: String(it?.text ?? it?.message ?? it?.title ?? it?.summary ?? '').trim(),
          severity: String(it?.severity ?? it?.level ?? ''),
        }).filter((it: ReportItem) => it.text),
  }
}
function normalizeStatus(raw: any): PatrolStatus | null {
  const s = raw?.status && typeof raw.status === 'object' ? raw.status : raw?.patrol ?? raw
  if (!s || typeof s !== 'object' || !('enabled' in s || 'time' in s || 'scheduler' in s)) return null
  // 后端形状：{enabled,time,scheduler:{next_run_at,last_run_at,last_status},latestReport}
  const task = s.scheduler && typeof s.scheduler === 'object' ? s.scheduler : {}
  const latest = s.latestReport && typeof s.latestReport === 'object' ? s.latestReport : null
  const enabled = s.enabled === true || s.scheduled === true
  return {
    enabled,
    schedule: String(s.schedule ?? s.cron ?? s.scheduleLabel ?? s.intervalLabel
      ?? (s.time ? `每日 ${s.time}${enabled ? '' : '（未开启）'}` : '')),
    // 下次/上次按每日晨报口径（后端 nextRunAt/lastRunAt/lastStatus），
    // 不回落 scheduler tick 时间：tick 每分钟醒、未到点 skipped，
    // 回落会显示「下次 1 分钟后、上次正常但无晨报」的假状态。
    nextRunAt: String(s.nextRunAt ?? s.next_run_at ?? ''),
    lastRunAt: String(s.lastRunAt ?? s.last_run_at ?? latest?.createdAt ?? ''),
    lastStatus: String(s.lastStatus ?? s.last_status ?? (latest ? 'completed' : '')), 
    running: s.running === true || task.last_status === 'running' || task.lastStatus === 'running',
    canRunNow: typeof s.canRunNow === 'boolean' ? s.canRunNow : typeof s.can_run_now === 'boolean' ? s.can_run_now : null,
  }
}
function apply(raw: any) {
  const nextStatus = normalizeStatus(raw)
  if (nextStatus) status.value = nextStatus
  const nextReport = normalizeReport(raw)
  if (nextReport) report.value = nextReport
}

async function load() {
  loading.value = true
  try {
    apply(await api.get('/assistant/patrol/status', { silent: true }))
    if (!status.value) error.value = '巡检状态加载失败：后端未返回状态（不展示假状态）。'
  } catch (e: any) {
    error.value = errText(e, '巡检状态加载失败')
  } finally {
    loading.value = false
  }
}

async function runNow() {
  if (busy.value || status.value?.canRunNow === false) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const data = await api.post('/assistant/patrol/run-now', {}, { silent: true })
    apply(data)
    notice.value = '只读巡检已完成，晨报已更新；巡检没有改动任何配置或账本。'
    // 回包可能只带晨报，再拉一次状态对齐下次/上次时间（失败保留回包并明示）
    try {
      apply(await api.get('/assistant/patrol/status', { silent: true }))
    } catch (e: any) {
      error.value = errText(e, '巡检已跑完，但状态刷新失败')
    }
  } catch (e: any) {
    error.value = errText(e, '立即巡检失败（未运行）')
  } finally {
    busy.value = false
  }
}

onMounted(() => { void load() })
</script>
