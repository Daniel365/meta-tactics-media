<template>
  <!-- 配置变更提议（P1）：先 dry-run diff、确认后宿主执行、可回滚；高风险永不预授权 -->
  <section class="grid gap-3 rounded-xl border border-border bg-background/70 p-3 backdrop-blur-sm" aria-label="配置变更提议">
    <div class="flex flex-wrap items-center gap-2">
      <b class="min-w-0 flex-1">配置变更提议</b>
      <Badge variant="warning">高风险永不预授权</Badge>
    </div>
    <p class="text-[12px] leading-relaxed text-muted-foreground">
      先生成提议看 diff，确认后才由宿主写入配置并留审计；生效后可一键回滚到提议前的值。改价、改权限、密钥相关等高风险变更逐次确认，不存在预授权开关。
    </p>
    <p v-if="!canWrite" class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground" role="note">
      当前管理员角色无配置变更写权限（需 config:write 或等价写权限），提议、确认与回滚按钮已禁用；后端仍会独立校验权限。
    </p>
    <p v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive" role="alert">{{ error }}</p>
    <p v-else-if="notice" class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[12px] text-muted-foreground">{{ notice }}</p>

    <form class="grid gap-2" @submit.prevent="create">
      <div class="grid gap-2 md:grid-cols-[minmax(220px,1fr)_minmax(220px,1fr)]">
        <label class="grid gap-1 text-[12px] font-medium text-muted-foreground">
          配置 key
          <Input
            v-model="form.key"
            :disabled="!canWrite || busy === 'create'"
            placeholder="例如 assistant.budget.daily_cap"
            aria-label="配置 key"
            autocomplete="off"
          />
        </label>
        <label class="grid gap-1 text-[12px] font-medium text-muted-foreground">
          修改原因（必填，写审计）
          <Input
            v-model="form.reason"
            :disabled="!canWrite || busy === 'create'"
            placeholder="为什么改、影响范围是什么"
            aria-label="修改原因"
          />
        </label>
      </div>
      <label class="grid gap-1 text-[12px] font-medium text-muted-foreground">
        新值（数字、true/false、JSON 对象/数组会自动识别，其余按文本）
        <Textarea
          v-model="form.value"
          :disabled="!canWrite || busy === 'create'"
          rows="3"
          placeholder="例如 500、true，或 {&quot;enabled&quot;: true}"
          aria-label="配置新值"
        />
      </label>
      <div class="flex justify-end">
        <Button type="submit" size="sm" :disabled="!canWrite || busy === 'create' || !form.key.trim() || !form.value.trim() || !form.reason.trim()" @click="create">
          {{ busy === 'create' ? '生成提议中…' : '生成提议（dry-run diff）' }}
        </Button>
      </div>
    </form>

    <p v-if="!proposals.length" class="rounded-lg border border-dashed border-border px-3 py-3 text-center text-[12px] text-muted-foreground">
      暂无配置提议。生成后这里会出现 diff 卡，确认前不会改动任何配置。
    </p>
    <article
      v-for="p in proposals"
      :key="p.id"
      class="grid gap-2.5 rounded-xl border border-border bg-secondary/20 p-3"
      :aria-label="`配置提议 ${p.key}`"
    >
      <div class="flex flex-wrap items-center gap-2">
        <strong class="min-w-0 flex-1 truncate font-mono text-[13px]" :title="p.key">{{ p.key }}</strong>
        <Badge v-if="p.risk" :variant="p.risk === 'high' ? 'destructive' : 'secondary'">{{ riskLabel(p.risk) }}</Badge>
        <Badge variant="outline">{{ statusLabel(p.status) }}</Badge>
      </div>
      <p v-if="p.reason" class="text-[12px] leading-relaxed text-muted-foreground">原因：{{ p.reason }}</p>
      <p v-if="p.impact" class="text-[12px] leading-relaxed text-muted-foreground">影响范围：{{ p.impact }}</p>

      <!-- diff：旧值 -> 新值；后端没给旧值就明示，不编造 -->
      <div class="grid gap-2 md:grid-cols-2">
        <div class="grid content-start gap-1 rounded-lg border border-border bg-background px-3 py-2">
          <span class="text-[11px] font-medium text-muted-foreground">当前值（提议前）</span>
          <pre v-if="p.hasOld" class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed">{{ fmtValue(p.oldValue) }}</pre>
          <span v-else class="text-[12px] leading-relaxed text-muted-foreground">后端未返回当前值，确认前请先到配置中心核对这一项。</span>
        </div>
        <div class="grid content-start gap-1 rounded-lg border border-primary/35 bg-primary/5 px-3 py-2">
          <span class="text-[11px] font-medium text-muted-foreground">新值（确认后生效）</span>
          <pre class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed">{{ fmtValue(p.newValue) }}</pre>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <span class="min-w-0 flex-1 text-[11.5px] leading-relaxed text-muted-foreground">{{ actionHint(p) }}</span>
        <Button
          v-if="isPending(p)"
          size="sm" variant="outline"
          :disabled="!canWrite || !!busy"
          :title="canWrite ? '拒绝这条提议，不改配置' : '无配置变更写权限'"
          @click="decide(p, false)"
        >拒绝</Button>
        <Button
          size="sm"
          :disabled="!canWrite || !!busy || !isPending(p)"
          :title="!canWrite ? '无配置变更写权限' : isPending(p) ? '确认后宿主写入并回读' : '提议已处理，不能重复确认'"
          @click="decide(p, true)"
        >{{ busy === `confirm:${p.id}` ? '执行中…' : '确认执行' }}</Button>
        <Button
          size="sm" variant="outline"
          :disabled="!canWrite || !!busy || !canRollback(p)"
          :title="!canWrite ? '无配置变更写权限' : canRollback(p) ? '回滚到提议前的值' : '提议尚未生效或已回滚，无需回滚'"
          @click="rollback(p)"
        >
          <RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
          {{ busy === `rollback:${p.id}` ? '回滚中…' : '回滚' }}
        </Button>
      </div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { RotateCcw } from 'lucide-vue-next'

/**
 * 契约（与 admin-assistant-p1 后端对齐）：POST /admin/assistant/config-proposals
 * {key,value,reason} 生成 dry-run 提议；GET 同路径列既有提议；
 * POST .../:id/decide {approved,version} CAS 确认/拒绝（confirm 别名强制
 * approved=true，拒绝绝不能走它）；POST .../:id/rollback 回滚。失败明示、不假成功。
 */
interface Proposal {
  id: string
  key: string
  reason: string
  impact: string
  risk: string
  status: string
  hasOld: boolean
  oldValue: unknown
  newValue: unknown
  confirmationId: string
  confirmationVersion: number
  version: number
  canRollbackFlag: boolean | null
}

const api = useAdminApi()
const auth = useAuth()
const canWrite = computed(() => auth.can(['config:write', 'assistant:write', 'system:write', 'admin-plugins:write']))

const form = reactive({ key: '', value: '', reason: '' })
const proposals = ref<Proposal[]>([])
const busy = ref('')
const error = ref('')
const notice = ref('')

const errText = (e: any, prefix: string) => `${prefix}${e?.status ? `（${e.status}）` : ''}：${e?.message ?? '未知错误'}`
const statusLabel = (s: string) => ({
  pending: '待确认', proposed: '待确认', awaiting_confirmation: '待确认',
  applied: '已生效', confirmed: '已生效', executed: '已生效', completed: '已生效',
  rejected: '已拒绝', cancelled: '已取消', rolled_back: '已回滚', failed: '失败', expired: '已过期',
} as Record<string, string>)[s] ?? (s || '未知状态')
const riskLabel = (r: string) => ({ high: '高风险 · 逐次确认', medium: '中风险', low: '低风险' } as Record<string, string>)[r] ?? r
const isPending = (p: Proposal) => ['pending', 'proposed', 'awaiting_confirmation', ''].includes(p.status)
const canRollback = (p: Proposal) =>
  p.canRollbackFlag === true || ['applied', 'confirmed', 'executed', 'completed'].includes(p.status)
function actionHint(p: Proposal): string {
  if (!canWrite.value) return '无写权限：只能查看 diff，不能确认或回滚。'
  if (isPending(p)) return '确认前配置不会变化；确认后宿主写入、回读并写审计。'
  if (canRollback(p)) return '已生效；如需撤销，回滚到提议前的值（同样写审计）。'
  return '这条提议已处理完毕。'
}
function fmtValue(v: unknown): string {
  if (v === undefined) return '（未返回）'
  if (typeof v === 'string') return v
  try { return JSON.stringify(v, null, 2) } catch { return String(v) }
}
function parseValue(text: string): unknown {
  const t = text.trim()
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null') return null
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return JSON.parse(t) } catch { throw new Error('新值看起来是 JSON 但解析失败，请检查括号与引号') }
  }
  return t
}

function normalizeProposal(raw: any): Proposal | null {
  const p = raw?.proposal && typeof raw.proposal === 'object' ? raw.proposal : raw
  if (!p || typeof p !== 'object') return null
  const id = String(p.id ?? p.proposalId ?? '')
  if (!id) return null
  const conf = raw?.confirmation ?? p.confirmation ?? null
  const hasOld = 'oldValue' in p || 'currentValue' in p || 'before' in p || 'previousValue' in p
  // 后端 impact 是对象 {label,scope,note,...}，拼人话，绝不渲染 [object Object]
  const impactRaw = p.impact ?? p.impactScope ?? p.scope ?? ''
  const impact = typeof impactRaw === 'string' ? impactRaw
    : [impactRaw?.label, impactRaw?.scope, impactRaw?.note].filter(Boolean).join('；')
  return {
    id,
    key: String(p.key ?? form.key.trim()),
    reason: String(p.reason ?? form.reason.trim()),
    impact,
    risk: String(p.risk ?? p.riskLevel ?? ''),
    status: String(p.status ?? 'pending'),
    hasOld,
    oldValue: p.oldValue ?? p.currentValue ?? p.before ?? p.previousValue,
    newValue: p.newValue ?? p.value ?? p.after ?? parseValue(form.value),
    confirmationId: String(conf?.id ?? p.confirmationId ?? raw?.confirmationId ?? ''),
    confirmationVersion: Number(conf?.version ?? p.confirmationVersion ?? 1) || 1,
    version: Number(p.version ?? 1) || 1,
    canRollbackFlag: typeof p.canRollback === 'boolean' ? p.canRollback : null,
  }
}
function patchProposal(id: string, patch: Partial<Proposal>) {
  proposals.value = proposals.value.map((p) => (p.id === id ? { ...p, ...patch } : p))
}

async function create() {
  if (busy.value || !canWrite.value) return
  busy.value = 'create'
  error.value = ''
  notice.value = ''
  try {
    const value = parseValue(form.value)
    const data = await api.post('/assistant/config-proposals', {
      key: form.key.trim(), value, reason: form.reason.trim(),
    }, { silent: true })
    const proposal = normalizeProposal(data)
    if (!proposal) throw new Error('后端未返回提议 id，已停止（不假成功），配置未改动')
    proposals.value = [proposal, ...proposals.value.filter((p) => p.id !== proposal.id)]
    notice.value = `已生成提议「${proposal.key}」：先核对 diff，确认前不会改动配置。`
  } catch (e: any) {
    error.value = errText(e, '生成配置提议失败（配置未改动）')
  } finally {
    busy.value = ''
  }
}

async function decide(p: Proposal, approved: boolean) {
  if (busy.value || !canWrite.value) return
  busy.value = `confirm:${p.id}`
  error.value = ''
  notice.value = ''
  try {
    // 一律走 decide CAS：confirm 别名在后端强制 approved=true，拒绝走它会被当批准
    const data = await api.post(`/assistant/config-proposals/${encodeURIComponent(p.id)}/decide`, {
      approved, version: p.version,
    }, { silent: true })
    if (data?.alreadyDecided) {
      patchProposal(p.id, { status: String(data?.proposal?.status ?? data?.status ?? 'applied') })
      notice.value = '这条提议已在其他端处理，未重复执行。'
      return
    }
    const next = normalizeProposal(data)
    patchProposal(p.id, {
      status: next?.status && next.status !== 'pending' ? next.status : approved ? 'applied' : 'rejected',
      canRollbackFlag: next?.canRollbackFlag ?? (approved ? true : p.canRollbackFlag),
      ...(next?.hasOld ? { hasOld: true, oldValue: next.oldValue } : {}),
    })
    notice.value = approved
      ? `已确认执行「${p.key}」，宿主已写入；如需撤销可用回滚。`
      : `已拒绝提议「${p.key}」，配置未改动。`
  } catch (e: any) {
    error.value = errText(e, approved ? '确认执行失败（未生效）' : '拒绝提议失败')
  } finally {
    busy.value = ''
  }
}

async function rollback(p: Proposal) {
  if (busy.value || !canWrite.value || !canRollback(p)) return
  busy.value = `rollback:${p.id}`
  error.value = ''
  notice.value = ''
  try {
    const data = await api.post(`/assistant/config-proposals/${encodeURIComponent(p.id)}/rollback`, {}, { silent: true })
    const next = normalizeProposal(data)
    patchProposal(p.id, {
      status: next?.status && next.status !== 'pending' ? next.status : 'rolled_back',
      canRollbackFlag: false,
    })
    notice.value = `已回滚「${p.key}」到提议前的值。`
  } catch (e: any) {
    error.value = errText(e, '回滚失败（配置保持当前值）')
  } finally {
    busy.value = ''
  }
}

// 既有提议（含待确认 diff）进页即拉，刷新不丢；拉取失败明示，不冒充无提议
async function load() {
  try {
    const data = await api.get('/assistant/config-proposals', { silent: true })
    const list = Array.isArray(data?.proposals) ? data.proposals : []
    proposals.value = list.map((x: any) => normalizeProposal(x)).filter(Boolean) as Proposal[]
  } catch (e: any) {
    error.value = errText(e, '配置提议列表加载失败')
  }
}
onMounted(() => { void load() })
</script>
