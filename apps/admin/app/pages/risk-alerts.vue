<script setup lang="ts">
import { RefreshCw, Search, ShieldAlert } from 'lucide-vue-next'
import { fmtDate, num, pick, queryString, shortId, toPaged } from '~/utils/format'
import {
  RISK_ALERT_STATUS_OPTIONS,
  RISK_LEVEL_OPTIONS,
  RISK_PUNISHMENT_STATUS_OPTIONS,
  RISK_PUNISHMENT_TYPE_OPTIONS,
  RISK_SOURCE_OPTIONS,
  type OptionItem,
} from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 风控告警：网关风控信号处理台（采集免费，异常在此处罚）。
 * throttle 级已自动限流待确认；ban_suggest 只告警，封禁须管理员二次确认。
 * 权限：risk:read 查看 / risk:write 限流·IP 禁止·忽略·解除 / risk:ban 封禁账号。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()
const auth = useAuth()
const route = useRoute()
const canWrite = computed(() => auth.can(['risk:write']))
const canBan = computed(() => auth.can(['risk:ban']))

const STATUS_FILTER: OptionItem[] = [
  { label: '全部状态', value: '' },
  ...RISK_ALERT_STATUS_OPTIONS,
]
const LEVEL_FILTER: OptionItem[] = [
  { label: '全部等级', value: '' },
  ...RISK_LEVEL_OPTIONS,
]

const q = ref('')
const status = ref(typeof route.query.status === 'string' ? route.query.status : 'pending')
const level = ref('')
const page = ref(1)
const pageSize = ref(20)
const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)
const counts = ref<Row>({})
const syncInfo = ref<Row>({})
const usage = ref<Row | null>(null)
const punishments = ref<Row[]>([])
const syncing = ref(false)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/risk/alerts${queryString({ q: q.value, status: status.value, level: level.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
    counts.value = data?.counts ?? {}
    syncInfo.value = data?.sync ?? {}
    usage.value = data?.usage ?? null
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看风控告警' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
  try {
    const data = await api.get('/risk/punishments?status=active', { silent: true })
    punishments.value = toPaged(data).items
  } catch {
    punishments.value = []
  }
}
function search() { if (page.value === 1) load(); else page.value = 1 }
watch([page, pageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { page.value = 1; return }
  load()
})
onMounted(load)

const enforcementOn = computed(() => syncInfo.value.enforcement_enabled !== false)
async function toggleEnforcement() {
  if (!canWrite.value) return
  const next = !enforcementOn.value
  const reason = await confirm({
    title: next ? '开启接收处罚？' : '关闭接收处罚？',
    desc: next
      ? '开启后接收网关风控信号并可处罚：throttle 自动限流、管理员可封禁/IP 禁止/限流，采集接口拦截生效。'
      : '关闭后只记录告警不处罚：不自动限流、封禁等动作禁用、存量处罚暂不拦截（解除处罚仍可用）。信号仍会同步落库。',
    confirmText: next ? '确认开启' : '确认关闭',
    danger: !next,
    requireReason: true,
    reasonLabel: '切换原因（记审计）',
  })
  if (reason === null || reason === false) return
  try {
    await api.post('/risk/enforcement', { enabled: next, confirm: true, reason: typeof reason === 'string' ? reason : '' })
    toast.success(next ? '接收处罚已开启' : '接收处罚已关闭（仅记录告警）')
    await load()
  } catch { /* api 层已 toast */ }
}

async function syncNow() {
  if (!canWrite.value) return
  syncing.value = true
  try {
    const r = await api.post('/risk/sync', {})
    toast.success('风控事件同步完成', `拉取 ${r.fetched ?? 0} 条，新增 ${r.inserted ?? 0}，自动限流 ${r.auto_throttled ?? 0}`)
    await load()
  } catch {
    /* api 层已 toast 后端 message */
  } finally {
    syncing.value = false
  }
}

/* ---- 详情与处罚动作 ---- */
const detailOpen = ref(false)
const detail = ref<Row | null>(null)
const detailLoading = ref(false)
const throttleLimit = ref(10)
const throttleHours = ref(24)
const throttleScope = ref('both')
const SCOPE_OPTIONS: OptionItem[] = [
  { label: '账号 + IP', value: 'both' },
  { label: '仅账号', value: 'account' },
  { label: '仅 IP', value: 'ip' },
]

async function openDetail(row: Row) {
  detailOpen.value = true
  detail.value = { alert: row, punishments: [], active_punishments: [] }
  detailLoading.value = true
  try {
    detail.value = await api.get(`/risk/alerts/${encodeURIComponent(row.id)}`)
  } catch {
    /* 保留列表行数据 */
  } finally {
    detailLoading.value = false
  }
}
const alert = computed<Row>(() => detail.value?.alert ?? {})
const metricsText = computed(() => {
  const m = alert.value?.metrics
  if (!m || typeof m !== 'object' || !Object.keys(m).length) return '—'
  return JSON.stringify(m, null, 2)
})
function metricsSummary(row: Row): string {
  const m = row.metrics
  if (!m || typeof m !== 'object') return '—'
  const parts = Object.entries(m).slice(0, 3).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
  return parts.length ? parts.join(' · ') : '—'
}

async function act(kind: 'ban' | 'ip-blacklist' | 'throttle' | 'ignore' | 'handled') {
  const row = alert.value
  if (!row?.id) return
  const target = pick(row, ['user_label', 'user_id', 'account_id'], '该账号')
  const conf: Record<string, { title: string; desc: string; confirmText: string; danger?: boolean }> = {
    ban: {
      title: '封禁该账号？',
      desc: `${target} 将被禁用并清掉全部登录会话，无法再登录前台。解除处罚时可恢复。`,
      confirmText: '确认封禁', danger: true,
    },
    'ip-blacklist': {
      title: '禁止该 IP 访问采集接口？',
      desc: `IP ${row.ip || '（未填）'} 将被采集接口直接拒绝（403），不影响其它功能。`,
      confirmText: '确认禁止', danger: true,
    },
    throttle: {
      title: '限流该账号/IP？',
      desc: `采集尝试上限 ${throttleLimit.value} 次/小时，持续 ${throttleHours.value} 小时，到期自动解除。`,
      confirmText: '确认限流',
    },
    ignore: { title: '忽略该告警？', desc: '忽略后不再计入待处理，自动限流（如有）不受影响。', confirmText: '确认忽略' },
    handled: { title: '标记已处理？', desc: '确认已人工核查并处理完毕。', confirmText: '确认已处理' },
  }
  const reason = await confirm({ ...conf[kind], requireReason: kind !== 'handled', reasonLabel: '处理原因（记审计）' })
  if (reason === null || reason === false) return
  const body: Row = { confirm: true, reason: typeof reason === 'string' ? reason : '' }
  if (kind === 'throttle') {
    body.scope = throttleScope.value
    body.limit_per_hour = Number(throttleLimit.value) || 10
    body.duration_hours = Number(throttleHours.value) || 24
  }
  try {
    await api.post(`/risk/alerts/${encodeURIComponent(row.id)}/${kind}`, body)
    toast.success('已处理')
    detailOpen.value = false
    await load()
  } catch { /* api 层已 toast */ }
}

async function lift(p: Row) {
  const reason = await confirm({
    title: '解除该处罚？',
    desc: p.type === 'ban_account'
      ? '解除后账号恢复正常状态（需重新登录）。'
      : '解除后该 IP/账号采集限制立即失效。',
    confirmText: '确认解除',
    requireReason: true,
    reasonLabel: '解除原因（记审计）',
  })
  if (reason === null || reason === false) return
  try {
    await api.post(`/risk/punishments/${encodeURIComponent(p.id)}/lift`, {
      confirm: true, reason: typeof reason === 'string' ? reason : '',
    })
    toast.success('处罚已解除')
    detailOpen.value = false
    await load()
  } catch { /* api 层已 toast */ }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader
      title="风控告警"
      desc="采集免费，消耗异常由网关风控报警：throttle 已自动限流待确认，封禁账号须管理员二次确认"
    >
      <template #actions>
        <Button v-if="canWrite" variant="outline" size="sm" :disabled="syncing" @click="syncNow">
          <RefreshCw :class="syncing ? 'animate-spin' : ''" />同步网关风控事件
        </Button>
      </template>
    </PageHeader>

    <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label="待处理告警" :value="num(counts.pending ?? 0)" :hint="`其中建议封禁 ${counts.pending_ban_suggest ?? 0} · 限流 ${counts.pending_throttle ?? 0}`" />
      <StatCard label="生效中处罚" :value="num(counts.active_punishments ?? 0)" hint="封禁 / IP 禁止 / 限流合计" />
      <StatCard
        label="今日采集（免费）"
        :value="num(usage?.today?.attempts ?? 0)"
        :hint="`网关真调用 ${usage?.today?.gateway_calls ?? 0} · 缓存命中 ${usage?.today?.cache_hits ?? 0}`"
      />
      <StatCard
        label="近 7 天采集"
        :value="num(usage?.last_7d?.attempts ?? 0)"
        :hint="`网关真调用 ${usage?.last_7d?.gateway_calls ?? 0} · 新增素材 ${usage?.last_7d?.added ?? 0}`"
      />
    </div>

    <Card>
      <CardContent class="grid gap-2 p-5 text-[13px] text-muted-foreground">
        <p class="flex items-center gap-2 font-medium text-foreground">
          <ShieldAlert class="size-4" />信号接入状态
        </p>
        <p class="flex flex-wrap items-center gap-2">
          <span>
            接收处罚开关：
            <Badge :variant="enforcementOn ? 'destructive' : 'secondary'">{{ enforcementOn ? '开启（可处罚）' : '关闭（仅记录告警）' }}</Badge>
            <span class="text-muted-foreground">配置 risk.enforcement_enabled，默认开启，配置中心亦可调</span>
          </span>
          <Button v-if="canWrite" variant="outline" size="sm" @click="toggleEnforcement">
            {{ enforcementOn ? '关闭处罚' : '开启处罚' }}
          </Button>
        </p>
        <p>
          网关拉取：{{ syncInfo.configured ? '已配置' : '未配置（配置中心 gateway.base_url / gateway.api_key）' }}
          · 定时拉取 {{ syncInfo.sync_enabled ? `开启（每 ${syncInfo.sync_interval_minutes ?? 1} 分钟）` : '关闭' }}
          · Webhook：{{ syncInfo.webhook_configured ? '已配置 secret' : '未配置 secret（拒绝接收）' }}
          · 自动限流：{{ syncInfo.auto_throttle_enabled ? '开启' : '关闭' }}
        </p>
        <p v-if="syncInfo.last_sync_at">
          上次同步 {{ fmtDate(syncInfo.last_sync_at) }}：{{ syncInfo.last_sync_result || '—' }}
        </p>
        <p v-if="syncInfo.last_error" class="text-destructive">最近同步错误：{{ syncInfo.last_error }}</p>
      </CardContent>
    </Card>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-52 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索账号 / IP / 工作台 / 事件 ID" />
          </div>
          <Select v-model="status" class="w-36" :options="STATUS_FILTER" />
          <Select v-model="level" class="w-44" :options="LEVEL_FILTER" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无风控告警" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>等级</TableHead><TableHead>账号</TableHead><TableHead>IP</TableHead>
                <TableHead>指标</TableHead><TableHead>状态</TableHead><TableHead>时间</TableHead>
                <TableHead class="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="r in items" :key="String(r.id)">
                <TableCell><OptionLabel :options="RISK_LEVEL_OPTIONS" :value="r.level" badge /></TableCell>
                <TableCell>
                  <p class="font-medium">{{ pick(r, ['user_label', 'user_id', 'account_id'], '—') }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">
                    {{ r.workspace_id ? `工作台 ${shortId(r.workspace_id, 12)}` : shortId(r.event_id, 16) }}
                  </p>
                </TableCell>
                <TableCell class="font-mono text-[12px]">{{ r.ip || '—' }}</TableCell>
                <TableCell class="max-w-64 truncate text-muted-foreground">{{ metricsSummary(r) }}</TableCell>
                <TableCell>
                  <OptionLabel :options="RISK_ALERT_STATUS_OPTIONS" :value="r.status" badge />
                  <p v-if="r.auto_action" class="mt-1 text-[11px] text-muted-foreground">{{ r.auto_action }}</p>
                </TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(r.received_at) }}</TableCell>
                <TableCell class="text-right">
                  <Button variant="ghost" size="sm" @click="openDetail(r)">详情/处理</Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>

    <Card v-if="punishments.length">
      <CardContent class="grid gap-4 p-5">
        <p class="font-medium">生效中处罚（{{ punishments.length }}）</p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>类型</TableHead><TableHead>目标</TableHead><TableHead>原因</TableHead>
              <TableHead>状态</TableHead><TableHead>生效/到期</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in punishments" :key="String(p.id)">
              <TableCell><OptionLabel :options="RISK_PUNISHMENT_TYPE_OPTIONS" :value="p.type" badge /></TableCell>
              <TableCell class="font-mono text-[12px]">{{ p.target_ip || shortId(p.target_user_id, 16) }}</TableCell>
              <TableCell class="max-w-64 truncate text-muted-foreground">
                {{ p.reason || '—' }}<span v-if="p.limit_per_hour"> · {{ p.limit_per_hour }} 次/小时</span>
              </TableCell>
              <TableCell><OptionLabel :options="RISK_PUNISHMENT_STATUS_OPTIONS" :value="p.status" badge /></TableCell>
              <TableCell class="text-muted-foreground">
                {{ fmtDate(p.created_at) }}<span v-if="p.expires_at"> → {{ fmtDate(p.expires_at) }}</span>
              </TableCell>
              <TableCell class="text-right">
                <Button v-if="canWrite" variant="ghost" size="sm" @click="lift(p)">解除</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="detailOpen" title="风控告警详情" class="max-w-2xl">
      <p v-if="detailLoading" class="text-sm text-muted-foreground">加载中…</p>
      <div v-else class="grid gap-4">
        <dl class="grid grid-cols-[100px_1fr] gap-x-3 gap-y-2 text-sm">
          <dt class="text-muted-foreground">等级</dt>
          <dd><OptionLabel :options="RISK_LEVEL_OPTIONS" :value="alert.level" badge /></dd>
          <dt class="text-muted-foreground">状态</dt>
          <dd><OptionLabel :options="RISK_ALERT_STATUS_OPTIONS" :value="alert.status" badge /></dd>
          <dt class="text-muted-foreground">账号</dt>
          <dd>{{ detail?.user?.email || alert.user_label || '未解析到平台账号' }}
            <span v-if="detail?.user" class="text-muted-foreground">（{{ detail.user.status }}）</span>
          </dd>
          <dt class="text-muted-foreground">工作台</dt>
          <dd class="break-all font-mono text-[12px]">{{ detail?.workspace_id || alert.workspace_id || '—' }}</dd>
          <dt class="text-muted-foreground">IP</dt>
          <dd class="font-mono text-[12px]">{{ alert.ip || '—' }}</dd>
          <dt class="text-muted-foreground">来源</dt>
          <dd><OptionLabel :options="RISK_SOURCE_OPTIONS" :value="alert.source" badge /></dd>
          <dt class="text-muted-foreground">建议动作</dt>
          <dd>{{ alert.suggested_action || '—' }}<span v-if="alert.rule" class="text-muted-foreground"> · 规则 {{ alert.rule }}</span></dd>
          <dt v-if="alert.endpoint || alert.platform" class="text-muted-foreground">采集面</dt>
          <dd v-if="alert.endpoint || alert.platform" class="font-mono text-[12px]">{{ [alert.platform, alert.endpoint, alert.scene].filter(Boolean).join(' · ') }}</dd>
          <dt v-if="alert.throttle_until" class="text-muted-foreground">网关限流至</dt>
          <dd v-if="alert.throttle_until">{{ fmtDate(alert.throttle_until) }}</dd>
          <dt v-if="alert.auto_action" class="text-muted-foreground">自动处罚</dt>
          <dd v-if="alert.auto_action">{{ alert.auto_action }}</dd>
          <dt class="text-muted-foreground">事件时间</dt>
          <dd>{{ fmtDate(alert.event_created_at || alert.received_at) }}</dd>
          <dt v-if="alert.handle_note" class="text-muted-foreground">处理记录</dt>
          <dd v-if="alert.handle_note">{{ alert.handle_note }}（{{ alert.handled_by || '' }} {{ fmtDate(alert.handled_at) }}）</dd>
        </dl>
        <div>
          <p class="mb-1 text-[13px] text-muted-foreground">指标 metrics</p>
          <pre class="max-h-48 overflow-auto rounded-md bg-muted p-3 font-mono text-[12px] leading-relaxed">{{ metricsText }}</pre>
        </div>

        <div v-if="detail?.active_punishments?.length" class="grid gap-2">
          <p class="text-[13px] font-medium">该目标生效中处罚</p>
          <div v-for="p in detail.active_punishments" :key="String(p.id)" class="flex flex-wrap items-center gap-2 text-[13px]">
            <OptionLabel :options="RISK_PUNISHMENT_TYPE_OPTIONS" :value="p.type" badge />
            <span class="font-mono text-[12px]">{{ p.target_ip || shortId(p.target_user_id, 16) }}</span>
            <span class="text-muted-foreground">{{ p.reason || '' }}</span>
            <Button v-if="canWrite" variant="ghost" size="sm" @click="lift(p)">解除</Button>
          </div>
        </div>

        <div v-if="canWrite && alert.status === 'pending'" class="grid gap-3 rounded-md border border-border p-3">
          <p class="text-[13px] font-medium">处理动作（均二次确认并记审计）</p>
          <p v-if="!enforcementOn" class="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[12.5px] text-amber-700">
            接收处罚开关已关闭：当前只记录告警不处罚，封禁 / IP 禁止 / 限流已禁用。开启开关后可处理；忽略与标记已处理仍可用。
          </p>
          <div class="flex flex-wrap items-end gap-2">
            <label class="grid gap-1 text-[12px] text-muted-foreground">
              限流范围
              <Select v-model="throttleScope" class="w-32" :options="SCOPE_OPTIONS" />
            </label>
            <label class="grid gap-1 text-[12px] text-muted-foreground">
              次/小时
              <Input v-model.number="throttleLimit" type="number" class="w-24" />
            </label>
            <label class="grid gap-1 text-[12px] text-muted-foreground">
              持续小时
              <Input v-model.number="throttleHours" type="number" class="w-24" />
            </label>
            <Button variant="outline" size="sm" :disabled="!enforcementOn" @click="act('throttle')">限流</Button>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button v-if="canBan" variant="destructive" size="sm" :disabled="!enforcementOn" @click="act('ban')">一键封禁账号</Button>
            <span v-else class="self-center text-[12px] text-muted-foreground">封禁账号需 risk:ban 权限（默认仅超管）</span>
            <Button variant="outline" size="sm" :disabled="!alert.ip || !enforcementOn" @click="act('ip-blacklist')">IP 禁止采集</Button>
            <Button variant="outline" size="sm" @click="act('handled')">标记已处理</Button>
            <Button variant="ghost" size="sm" @click="act('ignore')">忽略</Button>
          </div>
        </div>
        <p v-else-if="!canWrite" class="text-[13px] text-muted-foreground">当前角色只有查看权限，处罚处理需 risk:write。</p>
      </div>
      <template #footer>
        <Button variant="outline" @click="detailOpen = false">关闭</Button>
      </template>
    </Dialog>
  </div>
</template>
