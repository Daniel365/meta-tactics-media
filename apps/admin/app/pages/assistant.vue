<template>
  <div class="space-y-4 text-[14px]">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="text-[16px] font-semibold">管理助手</h1>
        <p class="text-muted-foreground">只读巡检、失败研判、配置变更提议、巡检晨报与积分异常退分提议。配置提议与退分都先 dry-run 看 diff，确认后宿主执行并回读；定时巡检只生成晨报与提议；高风险永不预授权。</p>
      </div>
      <span class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground" :title="`实时连接：${realtime.statusLabel}${realtime.connected ? '' : '，数据可能延迟'}`">
        <span class="h-1.5 w-1.5 rounded-full" :class="realtime.connected ? 'bg-emerald-500' : 'bg-amber-500'" />
        {{ realtime.statusLabel }}
      </span>
    </div>

    <p v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-muted-foreground">{{ notice }}</p>

    <div class="flex gap-2">
      <Button size="sm" :disabled="loading" @click="load">{{ loading ? '巡检中…' : '巡检与扫描' }}</Button>
    </div>
    <div v-if="inspect" class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div class="rounded-xl border border-border bg-background p-3">用户总数<b class="block text-[18px]">{{ inspect.users }}</b></div>
      <div class="rounded-xl border border-border bg-background p-3">进行中任务<b class="block text-[18px]">{{ inspect.runningJobs }}</b></div>
      <div class="rounded-xl border border-border bg-background p-3">24h 失败任务<b class="block text-[18px]">{{ inspect.failedJobs24h }}</b></div>
      <div class="rounded-xl border border-border bg-background p-3">待处理提议<b class="block text-[18px]">{{ inspect.pendingProposals }}</b></div>
    </div>
    <div v-if="failures.length" class="rounded-xl border border-border bg-background p-3">
      <b>失败研判（近 7 天聚合）</b>
      <ul class="mt-2 space-y-1">
        <li v-for="f in failures" :key="f.type">{{ f.type }}：{{ f.n }} 次失败</li>
      </ul>
    </div>

    <!-- 助手 run：模式 / 目标 / 计划 / 确认卡 / 产物 / 取消 -->
    <section class="grid gap-3 rounded-xl border border-border bg-background p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <b>助手任务</b>
        <div class="flex items-center gap-0.5 rounded-lg border border-border bg-secondary/40 p-0.5" role="tablist" aria-label="助手模式">
          <button
            type="button" role="tab" :aria-selected="mode === 'companion'"
            class="rounded-md px-2.5 py-1 text-[12px] transition-colors"
            :class="mode === 'companion' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
            @click="mode = 'companion'"
          >陪跑</button>
          <button
            type="button" role="tab" :aria-selected="mode === 'one_shot'"
            class="rounded-md px-2.5 py-1 text-[12px] transition-colors"
            :class="mode === 'one_shot' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
            @click="mode = 'one_shot'"
          >一步到位</button>
        </div>
      </div>
      <p class="text-[12px] text-muted-foreground">
        {{ mode === 'companion' ? '陪跑：只读巡检自动执行，写操作逐阶段确认。' : '一步到位：先批准整单报价与预算上限，预算内连续执行，超预算暂停。' }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <Input v-model="goal" class="min-w-[220px] flex-1" placeholder="目标，例如：巡检失败任务并扫描积分异常" aria-label="助手目标" />
        <label class="flex items-center gap-1.5 text-[12px] text-muted-foreground">
          预算上限
          <Input v-model="budgetInput" type="number" min="0" inputmode="numeric" class="h-8 w-24 text-right tabular-nums" placeholder="留空待批准" aria-label="预算上限（积分，可留空）" />
          积分
        </label>
        <Button size="sm" :disabled="busy === 'create' || !goal.trim()" @click="createRun">
          {{ busy === 'create' ? '创建中…' : '开始' }}
        </Button>
      </div>

      <template v-if="run">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <strong class="min-w-0 flex-1 truncate" :title="run.goal">{{ run.goal || '助手任务' }}</strong>
          <span class="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {{ run.mode === 'one_shot' ? '一步到位' : '陪跑' }} · {{ statusLabel(run.status) }}
          </span>
          <span class="text-[12px] tabular-nums text-muted-foreground">
            整单 {{ run.totalCredits }} 积分<template v-if="run.budgetCredits !== null"> · 预算 {{ run.budgetCredits }}</template>
          </span>
          <Button v-if="!terminal(run.status)" size="sm" variant="outline" :disabled="!!busy" @click="cancelRun">
            {{ busy === 'cancel' ? '取消中…' : '取消任务' }}
          </Button>
        </div>

        <ol v-if="run.steps.length" class="grid gap-1.5" aria-label="计划步骤">
          <li v-for="step in run.steps" :key="step.id" class="rounded-lg border border-border bg-secondary/20 px-3 py-2">
            <div class="flex items-baseline gap-2">
              <span class="shrink-0 font-mono text-[11px] text-muted-foreground">{{ step.idx + 1 }}</span>
              <span class="min-w-0 flex-1">
                <span class="block truncate font-medium" :title="step.tool">{{ step.title }}</span>
                <span class="block truncate text-[12px] text-muted-foreground">{{ argsSummary(step.args) }}</span>
              </span>
              <span class="shrink-0 text-[12px] tabular-nums text-muted-foreground">{{ step.credits }} 积分</span>
              <span class="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{{ statusLabel(step.status) }}</span>
            </div>
            <p v-if="step.result?.error" class="mt-1 text-[12px] text-destructive">{{ step.result.error }}</p>
            <div v-if="isAwaitingStep(step)" class="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
              <span class="min-w-0 flex-1 text-[12px] text-muted-foreground">本阶段需确认：{{ step.title }}（{{ step.credits }} 积分）</span>
              <Button size="sm" variant="outline" :disabled="!!busy" @click="confirmStep(step, false)">跳过</Button>
              <Button size="sm" :disabled="!!busy" @click="confirmStep(step, true)">
                {{ busy === `step:${step.id}` ? '处理中…' : '批准本阶段' }}
              </Button>
            </div>
          </li>
        </ol>

        <template v-for="conf in run.confirmations" :key="conf.id">
          <!-- 澄清合并卡：一张卡最多 3 问 -->
          <div v-if="conf.type === 'clarification'" class="grid gap-2.5 rounded-xl border border-primary/35 bg-primary/5 p-3" role="group" aria-label="澄清问题">
            <strong class="text-[13px]">{{ conf.title || '先确认几个关键选择，再继续' }}</strong>
            <div v-for="q in clarifyQuestions(conf)" :key="q.key" class="grid gap-1.5">
              <p class="text-[12px] font-medium">{{ q.question }}</p>
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="opt in q.options" :key="opt.value" type="button"
                  class="rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-colors hover:border-primary/60 hover:bg-primary/10"
                  :class="clarifyAnswers[q.key] === opt.value && !clarifyFree[q.key] ? 'border-primary/60 bg-primary/10' : 'border-border bg-background'"
                  @click="pickClarify(q.key, opt.value)"
                >
                  {{ opt.label }}
                  <span v-if="opt.recommended" class="ml-1 rounded border border-primary/40 px-1 py-px text-[10px] text-primary">推荐</span>
                </button>
              </div>
              <Input
                v-if="q.allowFreeText" v-model="clarifyFree[q.key]"
                placeholder="或自己补充一句（填写后以补充为准）" :aria-label="`补充：${q.question}`"
              />
            </div>
            <div class="flex justify-end gap-2">
              <Button size="sm" variant="outline" :disabled="busy === `answer:${conf.id}`" @click="answerClarify(conf, true)">按推荐继续</Button>
              <Button size="sm" :disabled="busy === `answer:${conf.id}` || !clarifyComplete(conf)" @click="answerClarify(conf, false)">
                {{ busy === `answer:${conf.id}` ? '提交中…' : '提交回答' }}
              </Button>
            </div>
          </div>
          <AdminAssistantConfirmCard
            v-else
            :title="conf.title || (conf.type === 'budget_approval' ? '批准整单计划与预算？' : '需要你确认后继续')"
            :description="conf.type === 'budget_approval' ? '批准后按计划执行；超过预算上限会暂停等你重新批准。' : ''"
            :rows="confRows(conf)"
            :approve-label="conf.type === 'budget_approval' ? '批准整单' : conf.type === 'refund_execute' ? '确认执行退分' : '确认执行'"
            :reject-label="conf.type === 'refund_execute' ? '取消' : '拒绝'"
            :budget-credits="conf.type === 'budget_approval' ? confTotal(conf) : null"
            :busy="busy === `decide:${conf.id}`"
            @decide="(approved, budget) => decideRunConfirmation(conf, approved, budget)"
          />
        </template>

        <div v-if="run.artifacts.length" class="grid gap-1.5">
          <b class="text-[13px]">产物</b>
          <ul class="grid gap-1.5">
            <li v-for="a in run.artifacts" :key="a.id" class="rounded-lg border border-border bg-secondary/20 px-3 py-2">
              <span class="block font-medium">{{ toolLabel(a.kind) || a.kind || '产物' }}</span>
              <span v-if="a.summary" class="block text-[12px] text-muted-foreground">{{ a.summary }}</span>
              <span v-if="a.refId" class="block font-mono text-[11px] text-muted-foreground">引用 {{ a.refId }}</span>
            </li>
          </ul>
        </div>
      </template>
    </section>

    <!-- P1：配置变更提议（dry-run diff/确认/回滚）+ 定时巡检晨报（只读） -->
    <AdminAssistantConfigProposals />
    <AdminAssistantPatrol />

    <div class="rounded-xl border border-border bg-background p-3">
      <b>退分提议（{{ proposals.length }}）</b>
      <p v-if="!proposals.length" class="mt-2 text-muted-foreground">暂无待处理退分提议（先在运维插件跑积分异常检测生成提议）。</p>
      <ul v-else class="mt-2 space-y-2">
        <li v-for="p in proposals" :key="p.id" class="flex items-center justify-between gap-3 rounded-lg bg-secondary/50 px-3 py-2">
          <span>{{ p.title }}</span>
          <Button size="sm" variant="outline" :disabled="busy === `dry:${p.id}`" @click="dryRun(p.id)">
            {{ busy === `dry:${p.id}` ? 'dry-run 中…' : 'dry-run 退分' }}
          </Button>
        </li>
      </ul>
    </div>

    <AdminAssistantConfirmCard
      v-if="dry"
      title="退分 dry-run"
      description="确认后宿主执行并回读账本，幂等防重退；高风险永不预授权。"
      :rows="[
        { label: '退分积分', value: String(dry.amount ?? '-') },
        { label: '退分前余额', value: String(dry.balanceBefore ?? '-') },
        { label: '退分后余额', value: String(dry.balanceAfter ?? '-') },
      ]"
      approve-label="确认执行退分"
      reject-label="取消"
      :busy="busy === 'refund-decide'"
      @decide="decideRefund"
    />
    <p v-if="result" class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-muted-foreground">{{ result }}</p>
  </div>
</template>

<script setup lang="ts">
import { useRealtimeStore } from '~/stores/realtime'

/**
 * 管理助手：巡检/研判/退分提议 + 助手 run（陪跑/一步到位）。
 * 接口走 /api/admin/assistant/*（useAdminApi 已拼 /admin 前缀）；
 * 字段防御解析兼容扁平 run 与 {run,quote,confirmation}；错误明示不假成功。
 */
const api = useAdminApi()
const realtime = useRealtimeStore()
const inspect = ref<any>(null)
const failures = ref<any[]>([])
const proposals = ref<any[]>([])
const dry = ref<any>(null)
const error = ref('')
const notice = ref('')
const result = ref('')
const loading = ref(false)
const busy = ref('')

const mode = ref<'companion' | 'one_shot'>('companion')
const goal = ref('')
const budgetInput = ref('')
const run = ref<any>(null)
const quote = ref<any>(null)
const clarifyAnswers = reactive<Record<string, string>>({})
const clarifyFree = reactive<Record<string, string>>({})

const TOOL_LABELS: Record<string, string> = {
  'admin.inspect': '只读巡检（服务/任务/账本聚合）',
  'admin.failures': '失败任务研判（聚合）',
  'admin.credits_scan': '积分异常扫描与退分提议清单',
  'admin.refund_execute': '确认后宿主执行退分并回读账本',
  'user.topics': '选题候选（采集免费）', 'user.draft': '生成成稿',
  'user.production': '生成成片', 'user.cover': '生成封面',
  'user.publish_preview': '发布预览（只预览不发布）',
}
const toolLabel = (t: string) => TOOL_LABELS[t] ?? t ?? ''
const STATUS_LABELS: Record<string, string> = {
  awaiting_approval: '待批准整单预算', awaiting_step_confirmation: '待逐阶段确认',
  awaiting_clarification: '待回答澄清问题', running: '执行中',
  waiting_external: '等待业务任务完成', completed: '已完成', cancelled: '已取消',
  failed: '失败', pending: '待执行', succeeded: '已完成', skipped: '已跳过', failed_final: '失败',
}
const statusLabel = (s: string) => STATUS_LABELS[s] ?? s ?? '未知状态'
const terminal = (s: string) => ['completed', 'cancelled', 'failed'].includes(s)

function parseJson(v: unknown): Record<string, any> {
  if (v && typeof v === 'object') return v as Record<string, any>
  if (typeof v === 'string' && v.trim()) {
    try { const p = JSON.parse(v); return p && typeof p === 'object' ? p : {} } catch { return {} }
  }
  return {}
}
const num = (v: unknown, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)

function normalizeRun(raw: any): any | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw.run && typeof raw.run === 'object' ? raw.run : raw
  const id = String(r.id ?? raw.runId ?? '')
  if (!id) return null
  const stepsRaw = Array.isArray(raw.steps) ? raw.steps : Array.isArray(r.steps) ? r.steps : []
  const confRaw = Array.isArray(raw.confirmations) ? raw.confirmations
    : Array.isArray(r.confirmations) ? r.confirmations : raw.confirmation ? [raw.confirmation] : []
  const artRaw = Array.isArray(raw.artifacts) ? raw.artifacts : Array.isArray(r.artifacts) ? r.artifacts : []
  return {
    id, goal: String(r.goal ?? ''), mode: r.mode === 'one_shot' ? 'one_shot' : 'companion',
    status: String(r.status ?? 'running'),
    budgetCredits: r.budgetCredits ?? r.budget_credits ?? null,
    totalCredits: num(r.totalCredits ?? r.total_credits),
    currentStep: num(r.currentStep ?? r.current_step),
    steps: stepsRaw.map((s: any, i: number) => ({
      id: String(s.id ?? s.stepId ?? `${id}-step-${i}`), idx: num(s.idx ?? s.index, i),
      tool: String(s.tool ?? s.name ?? ''),
      title: String(s.title ?? '') || toolLabel(String(s.tool ?? s.name ?? '')),
      status: String(s.status ?? 'pending'), credits: num(s.credits), risk: String(s.risk ?? ''),
      confirmRequired: typeof s.confirmRequired === 'boolean' ? s.confirmRequired : !!s.risk && s.risk !== 'read',
      args: parseJson(s.args ?? s.args_json),
      result: (s.result ?? s.result_json) ? parseJson(s.result ?? s.result_json) : null,
    })).sort((a: any, b: any) => a.idx - b.idx),
    confirmations: confRaw.filter(Boolean).map((c: any) => ({
      id: String(c.id ?? ''), type: String(c.type ?? 'generic'), title: String(c.title ?? ''),
      status: String(c.status ?? 'pending'), version: num(c.version, 1),
      payload: parseJson(c.payload ?? c.payload_json),
    })).filter((c: any) => c.id && c.status === 'pending'),
    artifacts: artRaw.map((a: any, i: number) => ({
      id: String(a.id ?? `${id}-artifact-${i}`), kind: String(a.kind ?? a.type ?? ''),
      refId: String(a.refId ?? a.ref_id ?? ''), summary: String(a.summary ?? a.title ?? ''),
    })),
  }
}

function argsSummary(args: Record<string, any>): string {
  const entries = Object.entries(args ?? {}).filter(([, v]) => v !== '' && v !== null && v !== undefined)
  if (!entries.length) return '无参数'
  return entries.slice(0, 4).map(([k, v]) => `${k}：${typeof v === 'object' ? '（结构化参数）' : String(v).slice(0, 40)}`).join(' · ')
}
function isAwaitingStep(step: any): boolean {
  return !!run.value && run.value.status === 'awaiting_step_confirmation'
    && step.status === 'pending' && step.confirmRequired && step.idx === run.value.currentStep
}
function confTotal(conf: any): number {
  return num(conf.payload?.totalCredits ?? quote.value?.totalCredits ?? run.value?.totalCredits)
}
function confRows(conf: any): Array<{ label: string; value: string }> {
  const p = conf.payload ?? {}
  const rows: Array<{ label: string; value: string }> = []
  const steps = Array.isArray(p.steps) ? p.steps : Array.isArray(quote.value?.steps) ? quote.value.steps : []
  steps.forEach((s: any, i: number) => rows.push({
    label: `${i + 1}. ${String(s.title ?? '') || toolLabel(String(s.tool ?? ''))}`,
    value: `${num(s.credits)} 积分`,
  }))
  const label: Record<string, string> = {
    amount: '退分积分', balanceBefore: '退分前余额', balanceAfter: '退分后余额',
    totalCredits: '整单积分', userId: '用户', proposalId: '提议',
  }
  for (const [k, v] of Object.entries(p)) {
    if (k in label && (typeof v === 'number' || typeof v === 'string')) rows.push({ label: label[k], value: String(v) })
  }
  return rows
}

/* ---------- 澄清合并卡 ---------- */
function clarifyQuestions(conf: any) {
  const raw = conf.payload?.questions
  if (!Array.isArray(raw)) return []
  return raw.slice(0, 3).map((q: any, i: number) => ({
    key: String(q?.key ?? `q${i + 1}`),
    question: String(q?.question ?? q?.title ?? `问题 ${i + 1}`),
    options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
      value: String(o?.value ?? o?.id ?? o?.label ?? ''),
      label: String(o?.label ?? o?.value ?? o?.id ?? ''),
      recommended: o?.recommended === true,
    })).filter((o: any) => o.value),
    allowFreeText: q?.allowFreeText !== false,
  }))
}
function ensureClarifyDefaults(conf: any) {
  for (const q of clarifyQuestions(conf)) {
    if (!(q.key in clarifyAnswers)) clarifyAnswers[q.key] = q.options.find((o: any) => o.recommended)?.value ?? ''
    if (!(q.key in clarifyFree)) clarifyFree[q.key] = ''
  }
}
function pickClarify(key: string, value: string) { clarifyAnswers[key] = value; clarifyFree[key] = '' }
function clarifyComplete(conf: any): boolean {
  const qs = clarifyQuestions(conf)
  return qs.length > 0 && qs.every((q: any) => (clarifyFree[q.key] ?? '').trim() || clarifyAnswers[q.key])
}

async function refreshRun() {
  if (!run.value?.id) return
  try {
    const data = await api.get(`/assistant/runs/${encodeURIComponent(run.value.id)}`, { silent: true })
    const next = normalizeRun(data)
    if (next) {
      run.value = next
      next.confirmations.forEach(ensureClarifyDefaults)
    }
  } catch (e: any) {
    error.value = `刷新助手进度失败：${e?.message ?? '未知错误'}`
  }
}
async function applyResult(data: any, okNotice = '') {
  const next = normalizeRun(data)
  if (next) run.value = next
  if (data?.quote) quote.value = data.quote
  if (data?.alreadyDecided) {
    notice.value = '这张确认卡已在其他端处理，已刷新最新状态。'
    await refreshRun()
    return
  }
  if (data?.paused === 'budget_exceeded') {
    notice.value = '已暂停：整单积分超过已批准预算，需重新批准预算后继续。'
    await refreshRun()
    return
  }
  if (okNotice) notice.value = okNotice
  if (run.value?.id) await refreshRun()
}
async function runAction(key: string, prefix: string, fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = key
  error.value = ''
  notice.value = ''
  try { await fn() } catch (e: any) { error.value = `${prefix}：${e?.message ?? '未知错误'}` }
  finally { busy.value = '' }
}

async function load() {
  loading.value = true
  error.value = ''
  const errs: string[] = []
  try { inspect.value = await api.get('/assistant/inspect', { silent: true }) }
  catch (e: any) { errs.push(`巡检加载失败：${e?.message ?? '未知错误'}`) }
  try { failures.value = (await api.get('/assistant/failures', { silent: true }))?.failures ?? [] }
  catch (e: any) { errs.push(`失败研判加载失败：${e?.message ?? '未知错误'}`) }
  try { proposals.value = (await api.get('/assistant/credits-scan', { silent: true }))?.proposals ?? [] }
  catch (e: any) { errs.push(`积分扫描加载失败：${e?.message ?? '未知错误'}`) }
  if (errs.length) error.value = errs.join('；')
  loading.value = false
}

function createRun() {
  return runAction('create', '创建助手任务失败', async () => {
    const g = goal.value.trim()
    if (!g) throw new Error('先填写目标')
    const budget = budgetInput.value.trim() === '' ? undefined : Math.max(0, Math.floor(Number(budgetInput.value) || 0))
    const data = await api.post('/assistant/runs', {
      goal: g, mode: mode.value,
      ...(budget !== undefined ? { budgetCredits: budget } : {}),
    }, { silent: true })
    await applyResult(data, mode.value === 'one_shot' ? '已创建一步到位任务，等待整单预算批准。' : '已创建陪跑任务，写操作逐阶段确认。')
    if (!run.value) throw new Error('后端未返回 run，已停止（不假成功）')
  })
}
function decideRunConfirmation(conf: any, approved: boolean, budgetCredits?: number) {
  return runAction(`decide:${conf.id}`, approved ? '批准失败' : '拒绝失败', async () => {
    const data = await api.post(`/assistant/confirmations/${encodeURIComponent(conf.id)}/decide`, {
      approved, version: conf.version,
      ...(budgetCredits !== undefined ? { budgetCredits } : {}),
    }, { silent: true })
    await applyResult(data, approved ? '已批准，助手继续执行。' : '已拒绝，本次计划已取消。')
  })
}
function answerClarify(conf: any, useRecommended: boolean) {
  return runAction(`answer:${conf.id}`, '提交澄清回答失败（未提交成功）', async () => {
    ensureClarifyDefaults(conf)
    const answers: Record<string, string> = {}
    for (const q of clarifyQuestions(conf)) {
      const free = (clarifyFree[q.key] ?? '').trim()
      if (free && !useRecommended) { answers[q.key] = free; continue }
      const rec = q.options.find((o: any) => o.recommended)?.value
      answers[q.key] = useRecommended ? (rec ?? clarifyAnswers[q.key] ?? q.options[0]?.value ?? '') : (clarifyAnswers[q.key] ?? '')
    }
    const data = await api.post(`/assistant/confirmations/${encodeURIComponent(conf.id)}/answer`, {
      answers, version: conf.version,
    }, { silent: true })
    await applyResult(data, '已提交回答，助手按你的选择继续。')
  })
}
function confirmStep(step: any, approved: boolean) {
  return runAction(`step:${step.id}`, approved ? '批准本阶段失败' : '跳过本阶段失败', async () => {
    if (!run.value) throw new Error('当前没有进行中的助手任务')
    const data = await api.post(
      `/assistant/runs/${encodeURIComponent(run.value.id)}/steps/${encodeURIComponent(step.id)}/confirm`,
      { approved }, { silent: true },
    )
    await applyResult(data, approved ? `已批准「${step.title}」。` : `已跳过「${step.title}」。`)
  })
}
function cancelRun() {
  return runAction('cancel', '取消助手任务失败', async () => {
    if (!run.value) return
    const data = await api.post(`/assistant/runs/${encodeURIComponent(run.value.id)}/cancel`, {}, { silent: true })
    await applyResult(data, '已取消，后续步骤全部跳过。')
  })
}

function dryRun(proposalId: string) {
  return runAction(`dry:${proposalId}`, 'dry-run 失败', async () => {
    result.value = ''
    dry.value = await api.post(`/assistant/refund/${encodeURIComponent(proposalId)}/dry-run`, {}, { silent: true })
  })
}
function decideRefund(approved: boolean) {
  return runAction('refund-decide', '执行失败', async () => {
    if (!dry.value?.confirmation?.id) throw new Error('dry-run 未返回确认卡，无法执行（不假成功）')
    const data = await api.post(`/assistant/confirmations/${encodeURIComponent(dry.value.confirmation.id)}/decide`, {
      approved, version: dry.value.confirmation.version,
    }, { silent: true })
    if (data?.alreadyDecided) {
      result.value = '这张退分确认卡已在其他端处理，未重复执行。'
    } else {
      result.value = approved ? `执行结果：${JSON.stringify(data?.refund ?? data)}` : '已取消，未退分。'
    }
    dry.value = null
    await load()
  })
}

let offEvent: (() => void) | null = null
let offResync: (() => void) | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
onMounted(() => {
  void load()
  offEvent = realtime.on('assistant:event', (p: any) => {
    const runId = String(p?.runId ?? p?.run_id ?? '')
    if (run.value && runId && runId !== run.value.id) return
    if (refreshTimer) return
    refreshTimer = setTimeout(() => { refreshTimer = null; void refreshRun() }, 250)
  })
  // 断线重连后重拉快照 + 巡检数据
  offResync = realtime.onResync(() => { void refreshRun(); void load() })
})
onUnmounted(() => { offEvent?.(); offResync?.() })
</script>
