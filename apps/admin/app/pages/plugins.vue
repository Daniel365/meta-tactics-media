<script setup lang="ts">
import { Activity, Bot, Coins, Github, Play, Puzzle, RefreshCw, Settings2, ShieldCheck } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'

/**
 * 管理端插件页（surface=admin）：管理员自己装、自己开关的管理插件，
 * 只对本后台生效。不是用户插件管控——用户插件中心在 3100，管理端不管。
 * 一行一个：图标 / 名称说明 / 版本 / 连接状态 / 开关 / 配置入口。
 * 低风险动作可直写（标注并审计），高风险提议确认；GitHub 安装校验 sha256。
 */
const api = useAdminApi()
const toast = useToast()

const loading = ref(true)
const error = ref('')
const plugins = ref<any[]>([])
const proposals = ref<any[]>([])
const runs = ref<any[]>([])
const busy = ref('')
const result = ref<any>(null)
const resultPlugin = ref('')

const ICONS: Record<string, any> = { activity: Activity, bot: Bot, coins: Coins, puzzle: Puzzle }
const SLOT_LABELS: Record<string, string> = {
  'menu-page': '菜单页', 'dashboard-card': '看板卡', 'row-action': '行操作',
  'batch-action': '批量动作', schedule: '定时任务',
}
function slotLabel(s: string) {
  const [kind, target] = String(s).split(':')
  return (SLOT_LABELS[kind] ?? kind) + (target ? `（${target}）` : '')
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/admin-plugins', { silent: true })
    plugins.value = data?.plugins ?? []
    proposals.value = data?.proposals ?? []
    runs.value = data?.runs ?? []
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看运维插件' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function toggle(p: any, enabled: boolean) {
  busy.value = `toggle:${p.id}`
  try {
    await api.post(`/admin-plugins/${p.id}/toggle`, { enabled })
    toast.success(enabled ? '插件已启用' : '插件已停用', p.name)
    await load()
  } catch { /* toast 已由 api 层弹出 */ } finally { busy.value = '' }
}

/* ---- 权限确认（manifest sha256 + 逐项权限） ---- */
const confirmTarget = ref<any>(null)
const confirmChecked = ref<string[]>([])
function openConfirm(p: any) {
  confirmTarget.value = p
  confirmChecked.value = []
}
async function doConfirm() {
  const p = confirmTarget.value
  if (!p) return
  busy.value = `confirm:${p.id}`
  try {
    await api.post(`/admin-plugins/${p.id}/confirm`, { sha256: p.sha256, permissions: confirmChecked.value })
    toast.success('已确认并启用', `${p.name} v${p.version}`)
    confirmTarget.value = null
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}

/* ---- 配置 ---- */
const configTarget = ref<any>(null)
const configForm = ref<Record<string, any>>({})
function openConfig(p: any) {
  configTarget.value = p
  configForm.value = { ...(p.config ?? {}) }
}
async function saveConfig() {
  const p = configTarget.value
  if (!p) return
  busy.value = `config:${p.id}`
  try {
    await api.post(`/admin-plugins/${p.id}/config`, { config: configForm.value })
    toast.success('配置已保存', p.name)
    configTarget.value = null
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}

/* ---- 运行低风险动作 ---- */
async function runAction(p: any, action: any) {
  busy.value = `run:${p.id}:${action.id}`
  result.value = null
  resultPlugin.value = p.id
  try {
    result.value = await api.post(`/admin-plugins/${p.id}/run`, { action: action.id })
    toast.success(action.label, result.value?.summary ?? '')
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}

/* ---- 提议决定（高风险） ---- */
const decideTarget = ref<any>(null)
const decideForm = ref({ decision: 'approve', reason: '' })
const selectedProposals = ref<string[]>([])
function openDecide(p: any, decision: string) {
  decideTarget.value = p
  decideForm.value = { decision, reason: '' }
}
async function doDecide() {
  const p = decideTarget.value
  if (!p) return
  busy.value = `decide:${p.id}`
  try {
    const r = await api.post(`/admin-plugins/proposals/${p.id}/decide`, decideForm.value)
    toast.success(decideForm.value.decision === 'approve' ? '提议已确认' : '提议已驳回', r?.note ?? '')
    decideTarget.value = null
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}
async function batchDecide(decision: string) {
  if (!selectedProposals.value.length) return
  busy.value = 'batch-decide'
  try {
    for (const id of selectedProposals.value) {
      await api.post(`/admin-plugins/proposals/${id}/decide`, { decision, reason: '批量处理（插件页）' })
    }
    toast.success(decision === 'approve' ? '批量确认完成' : '批量驳回完成', `${selectedProposals.value.length} 条提议`)
    selectedProposals.value = []
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}

/* ---- GitHub 安装 ---- */
const ghOpen = ref(false)
const ghForm = ref({ repo: '', ref: 'main', path: 'manifest.json', overwrite: false, reason: '' })
const ghPreview = ref<any>(null)
const ghChecked = ref<string[]>([])
async function previewGithub() {
  busy.value = 'gh-preview'
  ghPreview.value = null
  ghChecked.value = []
  try {
    ghPreview.value = await api.post('/admin-plugins/github/preview', {
      repo: ghForm.value.repo.trim(), ref: ghForm.value.ref.trim(), path: ghForm.value.path.trim(),
    })
  } catch { /* ignore */ } finally { busy.value = '' }
}
async function installGithub() {
  if (!ghPreview.value) return
  busy.value = 'gh-install'
  try {
    const r = await api.post('/admin-plugins/github/install', {
      repo: ghForm.value.repo.trim(), ref: ghForm.value.ref.trim(), path: ghForm.value.path.trim(),
      sha256: ghPreview.value.sha256, permissions: ghChecked.value,
      overwrite: ghForm.value.overwrite, reason: ghForm.value.reason.trim(),
    })
    toast.success('插件已装入', r?.note ?? '')
    ghOpen.value = false
    ghPreview.value = null
    await load()
  } catch { /* ignore */ } finally { busy.value = '' }
}


const FINDING_LABELS: Record<string, string> = {
  duplicate_reference: '疑似重复扣分', rapid_same_amount: '短时同额重复扣',
  negative_balance: '负余额流水', large_move: '大额变动',
  rapid_gain: '短时高频入账（疑似刷分）', balance_mismatch: '余额对账不一致',
}
function findingText(f: any) {
  const label = FINDING_LABELS[f.type] ?? f.type
  const parts = [label]
  if (f.user_id) parts.push(`用户 ${String(f.user_id).slice(0, 16)}`)
  if (f.kind) parts.push(String(f.kind))
  if (f.delta !== undefined) parts.push(`变动 ${f.delta} 积分`)
  if (f.n) parts.push(`共 ${f.n} 次`)
  if (f.suggestedRefund) parts.push(`提议退 ${f.suggestedRefund} 积分`)
  if (f.balance_after !== undefined) parts.push(`余额 ${f.balance_after}`)
  if (f.balance !== undefined) parts.push(`账户 ${f.balance} vs 账本 ${f.ledger_balance}`)
  if (f.gained !== undefined) parts.push(`入账 ${f.gained} 积分`)
  if (f.reference) parts.push(`关联 ${String(f.reference).slice(0, 12)}…`)
  return parts.join(' · ')
}

const pendingProposals = computed(() => proposals.value.filter((p) => p.status === 'pending'))
function statusText(p: any) {
  if (!p.valid) return 'manifest 不合法'
  if (p.needsReconfirm) return 'manifest 已变更，待重新确认'
  if (!p.confirmed) return '待确认权限'
  return p.enabled ? '已启用' : '已停用'
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="运维插件" desc="系统运维插件（巡检、异常研判、积分异常检测），只对本后台生效；管理员个人插件在「我的插件」，用户插件中心在 3100">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="ghOpen = true"><Github />从 GitHub 安装</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-2 p-4 text-[13px] leading-relaxed text-muted-foreground">
        <p>
          <ShieldCheck class="mr-1 inline size-4 align-[-2px]" />
          只认自家提供（George / 元弈）与自家 GitHub 仓库；manifest 校验 sha256、逐项确认权限后才启用。
          只读默认：<span class="font-medium text-foreground">低风险动作可直写</span>（只写运行记录/提议/审计，逐项标注），
          <span class="font-medium text-foreground">高风险一律提议确认</span>，插件不直接动业务数据。密钥不经插件，令牌不跨端。
        </p>
        <p>扩展点五种：菜单页 / 看板卡 / 行操作 / 批量动作 / 定时任务（manifest slots 声明，宿主按声明挂载）。</p>
      </CardContent>
    </Card>

    <DataState :loading="loading" :error="error" :empty="!loading && !error && !plugins.length" empty-text="暂无运维插件" @retry="load" />

    <Card v-if="!loading && !error && plugins.length">
      <CardContent class="grid divide-y divide-line-subtle p-0">
        <div v-for="p in plugins" :key="p.id" class="grid gap-3 p-4">
          <div class="flex flex-wrap items-center gap-3">
            <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
              <component :is="ICONS[p.icon] ?? Puzzle" class="size-5" />
            </span>
            <div class="min-w-52 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-medium">{{ p.name }}</span>
                <Badge variant="secondary">v{{ p.version }}</Badge>
                <Badge :variant="p.confirmed && p.enabled ? 'default' : 'outline'">{{ statusText(p) }}</Badge>
                <Badge variant="outline">{{ p.source === 'github' ? `GitHub${p.repo ? ` · ${p.repo}` : ''}` : '自家提供' }}</Badge>
              </div>
              <p class="mt-0.5 text-[13px] text-muted-foreground">{{ p.description }}</p>
              <p class="mt-1 text-[12px] text-muted-foreground">
                连接：<span :class="p.connection?.connected ? 'text-emerald-700' : 'text-destructive'">{{ p.connection?.connected ? '已连接' : '未连接' }}</span>
                · {{ p.connection?.detail }}
              </p>
              <p class="mt-1 flex flex-wrap gap-1 text-[12px] text-muted-foreground">
                <Badge v-for="s in p.slots" :key="s" variant="secondary">{{ slotLabel(s) }}</Badge>
                <Badge v-for="perm in p.permissions" :key="perm" variant="outline">{{ perm }}</Badge>
              </p>
              <p v-if="p.lastRun" class="mt-1 text-[12px] text-muted-foreground">
                最近运行：{{ fmtDate(p.lastRun.created_at) }} · {{ p.lastRun.summary }}
              </p>
              <p v-if="!p.valid" class="mt-1 text-[12px] text-destructive">{{ p.invalidReason }}</p>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <Button v-if="!p.confirmed || p.needsReconfirm" size="sm" :disabled="!p.valid" @click="openConfirm(p)">
                {{ p.needsReconfirm ? '重新确认' : '确认权限' }}
              </Button>
              <template v-for="a in p.actions" :key="a.id">
                <Button
                  v-if="a.mode === 'direct'"
                  size="sm" variant="outline"
                  :disabled="!p.confirmed || !p.enabled || !p.runnable || busy !== ''"
                  :title="a.note"
                  @click="runAction(p, a)"
                >
                  <Play />{{ busy === `run:${p.id}:${a.id}` ? '运行中…' : a.label }}
                </Button>
                <Badge v-else variant="outline" :title="a.note">{{ a.label }} · 高风险提议</Badge>
              </template>
              <Button size="sm" variant="ghost" @click="openConfig(p)"><Settings2 />配置</Button>
              <Switch
                :model-value="p.enabled"
                :disabled="busy !== '' || (!p.confirmed && !p.enabled)"
                @update:model-value="(v: boolean) => toggle(p, v)"
              />
            </div>
          </div>

          <!-- 运行结果（菜单页 slot 的插件详情区） -->
          <div v-if="result && resultPlugin === p.id" class="grid gap-2 rounded-lg bg-muted/50 p-3 text-[13px]">
            <p class="font-medium">{{ result.summary }}</p>
            <template v-if="result.ports">
              <p v-for="port in result.ports" :key="port.port" class="text-muted-foreground">
                {{ port.name }} :{{ port.port }} —
                <span :class="port.up ? 'text-emerald-700' : 'text-destructive'">{{ port.up ? '在线' : '未响应' }}</span>
                （{{ port.detail }}，{{ port.latencyMs }}ms）
              </p>
              <p v-if="result.channels?.length" class="text-muted-foreground">
                采集通道：{{ result.channels.map((c: any) => `${c.name}${c.available === false ? '（不可用）' : ''}`).join('、') }}
              </p>
              <p v-for="a in result.alerts" :key="a" class="text-destructive">{{ a }}</p>
            </template>
            <template v-if="result.suggestions">
              <p class="text-muted-foreground">本地桥：{{ result.bridge?.connected ? '已连接' : '未连接' }} · {{ result.bridge?.detail }}</p>
              <p v-for="s in result.suggestions" :key="s">· {{ s }}</p>
              <p v-if="result.modelAdvice" class="whitespace-pre-wrap rounded bg-background p-2">{{ result.modelAdvice }}</p>
              <p class="text-muted-foreground">{{ result.note }}</p>
            </template>
            <template v-if="result.findings">
              <p v-for="(f, i) in result.findings.slice(0, 20)" :key="i" class="text-muted-foreground">
                {{ findingText(f) }}
              </p>
              <p class="text-muted-foreground">{{ result.note }}</p>
            </template>
          </div>
        </div>
      </CardContent>
    </Card>

    <!-- 高风险提议 -->
    <Card v-if="proposals.length">
      <CardHeader>
        <CardTitle>插件提议（高风险，确认后人工执行）</CardTitle>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div v-if="pendingProposals.length" class="flex flex-wrap items-center gap-2 text-[13px]">
          <span class="text-muted-foreground">批量动作：已选 {{ selectedProposals.length }} / 待确认 {{ pendingProposals.length }}</span>
          <Button size="sm" variant="outline" :disabled="!selectedProposals.length || busy !== ''" @click="batchDecide('approve')">批量确认</Button>
          <Button size="sm" variant="outline" :disabled="!selectedProposals.length || busy !== ''" @click="batchDecide('reject')">批量驳回</Button>
        </div>
        <div v-for="p in proposals" :key="p.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-line-subtle p-3 text-[13px]">
          <Checkbox
            v-if="p.status === 'pending'"
            :model-value="selectedProposals.includes(p.id)"
            @update:model-value="(v: boolean) => { selectedProposals = v ? [...selectedProposals, p.id] : selectedProposals.filter((x) => x !== p.id) }"
          />
          <div class="min-w-52 flex-1">
            <p>{{ p.title }}</p>
            <p class="mt-0.5 text-[12px] text-muted-foreground">
              {{ p.plugin_id }} · {{ fmtDate(p.created_at) }} · 状态 {{ p.status }}
              <template v-if="p.decision_reason">· {{ p.decision_reason }}</template>
            </p>
          </div>
          <template v-if="p.status === 'pending'">
            <Button size="sm" @click="openDecide(p, 'approve')">确认</Button>
            <Button size="sm" variant="outline" @click="openDecide(p, 'reject')">驳回</Button>
          </template>
        </div>
      </CardContent>
    </Card>

    <Card v-if="runs.length">
      <CardHeader><CardTitle>运行记录</CardTitle></CardHeader>
      <CardContent class="grid gap-1 text-[13px] text-muted-foreground">
        <p v-for="r in runs" :key="r.id">
          {{ fmtDate(r.created_at) }} · {{ r.plugin_id }} / {{ r.action }} · {{ r.ok ? '正常' : '有异常' }} · {{ r.summary }}（{{ r.actor }}）
        </p>
      </CardContent>
    </Card>

    <!-- 权限确认弹窗 -->
    <Dialog
      :open="!!confirmTarget"
      :title="confirmTarget ? `确认插件权限：${confirmTarget.name}` : ''"
      desc="逐项确认 manifest 声明的权限；sha256 与当前 manifest 一致才可启用，变更后须重新确认。"
      @update:open="(v: boolean) => { if (!v) confirmTarget = null }"
    >
      <div v-if="confirmTarget" class="grid gap-3 text-[13px]">
        <p class="break-all font-mono text-[12px] text-muted-foreground">sha256: {{ confirmTarget.sha256 }}</p>
        <label v-for="perm in confirmTarget.permissions" :key="perm" class="flex items-center gap-2">
          <Checkbox
            :model-value="confirmChecked.includes(perm)"
            @update:model-value="(v: boolean) => { confirmChecked = v ? [...confirmChecked, perm] : confirmChecked.filter((x) => x !== perm) }"
          />
          <span>{{ perm }}</span>
        </label>
        <p class="text-muted-foreground">
          动作风险：{{ confirmTarget.actions.map((a: any) => `${a.label}（${a.risk === 'low' ? '低风险直写' : '高风险提议'}）`).join('、') }}
        </p>
      </div>
      <template #footer>
        <Button variant="outline" @click="confirmTarget = null">取消</Button>
        <Button
          :disabled="!confirmTarget || confirmChecked.length !== confirmTarget.permissions.length || busy !== ''"
          @click="doConfirm"
        >确认并启用</Button>
      </template>
    </Dialog>

    <!-- 配置弹窗 -->
    <Dialog
      :open="!!configTarget"
      :title="configTarget ? `插件配置：${configTarget.name}` : ''"
      desc="只保存 manifest 声明的配置项；密钥不经插件。"
      @update:open="(v: boolean) => { if (!v) configTarget = null }"
    >
      <div v-if="configTarget" class="grid gap-3 text-[13px]">
        <div v-for="s in configTarget.settings" :key="s.key" class="grid gap-1">
          <Label>{{ s.label }}</Label>
          <Input v-if="s.type === 'number'" v-model.number="configForm[s.key]" type="number" :min="s.min" :max="s.max" />
          <Switch v-else-if="s.type === 'boolean'" v-model="configForm[s.key]" />
          <Input v-else v-model="configForm[s.key]" />
          <p v-if="s.help" class="text-[12px] text-muted-foreground">{{ s.help }}</p>
        </div>
        <p v-if="!configTarget.settings?.length" class="text-muted-foreground">该插件无可配置项。</p>
      </div>
      <template #footer>
        <Button variant="outline" @click="configTarget = null">取消</Button>
        <Button :disabled="busy !== ''" @click="saveConfig">保存</Button>
      </template>
    </Dialog>

    <!-- 提议决定弹窗 -->
    <Dialog
      :open="!!decideTarget"
      :title="decideForm.decision === 'approve' ? '确认插件提议' : '驳回插件提议'"
      :desc="decideTarget?.title"
      @update:open="(v: boolean) => { if (!v) decideTarget = null }"
    >
      <div class="grid gap-2 text-[13px]">
        <Label>决定原因（记入审计）</Label>
        <Input v-model="decideForm.reason" placeholder="如：已核对账本，确认重复扣分" />
        <p v-if="decideForm.decision === 'approve'" class="text-muted-foreground">
          确认后插件不直接执行：请到「用户管理」按提议金额人工调账。
        </p>
      </div>
      <template #footer>
        <Button variant="outline" @click="decideTarget = null">取消</Button>
        <Button :disabled="!decideForm.reason.trim() || busy !== ''" @click="doDecide">提交</Button>
      </template>
    </Dialog>

    <!-- GitHub 安装弹窗 -->
    <Dialog
      v-model:open="ghOpen"
      title="从 GitHub 安装运维插件"
      desc="只认自家 GitHub 账号；先预览 manifest 与 sha256，逐项确认权限后安装。只装 manifest，宿主不执行任意代码。"
      class="max-w-xl"
    >
      <div class="grid gap-3 text-[13px]">
        <div class="grid gap-1">
          <Label>仓库（owner/repo）</Label>
          <Input v-model="ghForm.repo" placeholder="Daniel365/插件仓库" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="grid gap-1"><Label>分支 / 标签</Label><Input v-model="ghForm.ref" /></div>
          <div class="grid gap-1"><Label>manifest 路径</Label><Input v-model="ghForm.path" /></div>
        </div>
        <Button variant="outline" :disabled="!ghForm.repo.trim() || busy !== ''" @click="previewGithub">
          {{ busy === 'gh-preview' ? '拉取中…' : '预览 manifest' }}
        </Button>
        <template v-if="ghPreview">
          <div class="grid gap-2 rounded-lg bg-muted/50 p-3">
            <p class="font-medium">{{ ghPreview.manifest.name }} v{{ ghPreview.manifest.version }}</p>
            <p class="text-muted-foreground">{{ ghPreview.manifest.description }}</p>
            <p class="break-all font-mono text-[12px] text-muted-foreground">sha256: {{ ghPreview.sha256 }}</p>
            <p class="text-muted-foreground">扩展点：{{ ghPreview.manifest.slots.map(slotLabel).join('、') }}</p>
            <label v-for="perm in ghPreview.manifest.permissions" :key="perm" class="flex items-center gap-2">
              <Checkbox
                :model-value="ghChecked.includes(perm)"
                @update:model-value="(v: boolean) => { ghChecked = v ? [...ghChecked, perm] : ghChecked.filter((x) => x !== perm) }"
              />
              <span>确认权限 {{ perm }}</span>
            </label>
            <label class="flex items-center gap-2">
              <Checkbox v-model="ghForm.overwrite" /><span>同 id 已存在时覆盖</span>
            </label>
            <Input v-if="ghForm.overwrite" v-model="ghForm.reason" placeholder="覆盖原因（记入审计）" />
          </div>
        </template>
      </div>
      <template #footer>
        <Button variant="outline" @click="ghOpen = false">取消</Button>
        <Button
          :disabled="!ghPreview || ghChecked.length !== ghPreview.manifest.permissions.length || busy !== ''"
          @click="installGithub"
        >安装（默认关闭）</Button>
      </template>
    </Dialog>
  </div>
</template>
