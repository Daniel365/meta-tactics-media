<script setup lang="ts">
import { CircleCheck, CircleX, Copy, FileJson, Pencil, Plus, RefreshCw, Stethoscope, Trash2 } from 'lucide-vue-next'
import type { ConfigGroup } from '~/types/admin'

/**
 * 支付渠道配置：通用渠道维护（专用表 payment_channel_configs）。
 * 渠道不定平台：channel_type / checkout_kind 自由填写（下拉仅建议），
 * 列表 + 新增/编辑正常表单（名称、描述、启停、排序、config 键值/JSON、extra），
 * 支持增删改、启停、排序。wechat/alipay 只是迁移进来的两行数据；
 * 无运行时适配器的渠道明示「无适配器」，只维护配置、不可下单。
 * 敏感 config 值整段加密落库、只写不回显，掩码/留空保留原值。
 * 支付通用项仍走配置中心；JSON 导入/导出为通用 channels map，兼容旧结构。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

interface ChannelField {
  key: string
  field: string
  label: string
  desc: string
  type: string
  secret: boolean
  required: boolean
  value: unknown
  configured: boolean
}
interface PaymentChannel {
  channel_type: string
  checkout_kind: string
  name: string
  description: string
  status: number
  sort_order: number
  adapter_supported: boolean
  configured: boolean
  missing: string[]
  fields: ChannelField[]
  config: Record<string, unknown>
  extra: Record<string, unknown>
  updated_at: string | null
}

const loading = ref(true)
const error = ref('')
const channels = ref<PaymentChannel[]>([])
const generalGroup = ref<ConfigGroup | undefined>(undefined)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [channelData, configData] = await Promise.all([
      api.get('/payment/channels', { silent: true }),
      api.get('/configs', { silent: true }),
    ])
    channels.value = channelData?.channels ?? []
    generalGroup.value = (configData?.groups ?? []).find((g: ConfigGroup) => g.component === 'payment')
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看支付配置（需要 config:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

function notifyUrl(ch: PaymentChannel): string {
  const v = ch.config?.notify_url
  return typeof v === 'string' ? v : ''
}
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已复制回调地址')
  } catch {
    toast.info('复制失败，请手动选中复制')
  }
}

/* 列表启停 */
const toggling = ref('')
async function toggleStatus(ch: PaymentChannel, on: boolean) {
  toggling.value = ch.channel_type
  try {
    await api.put(`/payment/channels/${encodeURIComponent(ch.channel_type)}`, {
      status: on ? 1 : 0,
      reason: on ? '后台启用支付渠道' : '后台停用支付渠道',
    })
    toast.success(`${ch.name}已${on ? '启用' : '停用'}`)
    await load()
  } finally {
    toggling.value = ''
  }
}

async function deleteChannel(ch: PaymentChannel) {
  const reason = await confirm({
    title: `删除渠道「${ch.name}」（${ch.channel_type}）？`,
    desc: '将删除专用表中该渠道的全部配置（含加密商户参数），不可恢复。',
    confirmText: '确认删除',
    requireReason: true,
    reasonLabel: '删除原因',
  })
  if (!reason) return
  await api.post(`/payment/channels/${encodeURIComponent(ch.channel_type)}/delete`, { reason })
  toast.success(`渠道 ${ch.channel_type} 已删除`)
  await load()
}

/* 自检 */
const checking = ref('')
const checkResults = reactive<Record<string, { ok: boolean; message: string; checks: { name: string; ok: boolean; message?: string }[] }>>({})
async function selfCheck(ch: PaymentChannel) {
  checking.value = ch.channel_type
  try {
    const res = await api.post('/payment/self-check', { channel: ch.channel_type })
    const checks = (res?.checks ?? res?.items ?? []).map((c: any) => ({
      name: String(c.name ?? c.label ?? c.key ?? '检查项'),
      ok: c.ok === true || c.passed === true || c.status === 'ok',
      message: c.message ?? c.detail ?? '',
    }))
    checkResults[ch.channel_type] = {
      ok: res?.ok === true || (checks.length > 0 && checks.every((c: any) => c.ok)),
      message: String(res?.message ?? (res?.ok ? '自检通过' : '自检未通过，请查看明细')),
      checks,
    }
  } catch (e: any) {
    checkResults[ch.channel_type] = { ok: false, message: e?.message ?? '自检请求失败', checks: [] }
  } finally {
    checking.value = ''
  }
}

/* 新增 / 编辑表单 */
const SECRET_KEY_RE = /secret|private|password|passwd|token|credential|api_?key|_key$|^key$/i
interface KvRow { key: string; value: string; secret: boolean; configured: boolean; label: string; required: boolean }
const formOpen = ref(false)
const editingType = ref<string | null>(null)
const saving = ref(false)
const form = reactive({
  channel_type: '',
  name: '',
  description: '',
  checkout_kind: '',
  status: false,
  sort_order: '0',
  extraText: '{}',
  reason: '',
})
const configMode = ref<'kv' | 'json'>('kv')
const kvRows = ref<KvRow[]>([])
const configJsonText = ref('{}')

function valueToText(v: unknown): string {
  if (v === null || v === undefined) return ''
  return typeof v === 'string' ? v : JSON.stringify(v)
}
function textToValue(text: string): unknown {
  const t = text.trim()
  if (t === 'true') return true
  if (t === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try { return JSON.parse(t) } catch { return text }
  }
  return text
}

function openCreate() {
  editingType.value = null
  Object.assign(form, {
    channel_type: '', name: '', description: '', checkout_kind: '',
    status: false, sort_order: String((channels.value.at(-1)?.sort_order ?? 0) + 10),
    extraText: '{}', reason: '新增支付渠道',
  })
  kvRows.value = [{ key: '', value: '', secret: false, configured: false, label: '', required: false }]
  configJsonText.value = '{}'
  configMode.value = 'kv'
  formOpen.value = true
}

function openEdit(ch: PaymentChannel) {
  editingType.value = ch.channel_type
  Object.assign(form, {
    channel_type: ch.channel_type,
    name: ch.name,
    description: ch.description,
    checkout_kind: ch.checkout_kind,
    status: ch.status === 1,
    sort_order: String(ch.sort_order),
    extraText: JSON.stringify(ch.extra ?? {}, null, 2),
    reason: '后台更新支付渠道配置',
  })
  const rows: KvRow[] = []
  const seen = new Set<string>()
  // 已知渠道先按字段元数据铺正常表单行（带中文标签/必填），再补 config 里的其余键
  for (const f of ch.fields) {
    seen.add(f.field)
    rows.push({
      key: f.field,
      value: f.secret ? '' : valueToText(f.value),
      secret: f.secret,
      configured: f.configured,
      label: f.label,
      required: f.required,
    })
  }
  for (const [key, value] of Object.entries(ch.config ?? {})) {
    if (seen.has(key)) continue
    const secret = SECRET_KEY_RE.test(key)
    rows.push({
      key,
      value: secret ? '' : valueToText(value),
      secret,
      configured: !!String(value ?? ''),
      label: '',
      required: false,
    })
  }
  kvRows.value = rows.length ? rows : [{ key: '', value: '', secret: false, configured: false, label: '', required: false }]
  configJsonText.value = JSON.stringify(ch.config ?? {}, null, 2)
  configMode.value = 'kv'
  formOpen.value = true
}

function buildConfig(): Record<string, unknown> | null {
  if (configMode.value === 'json') {
    try {
      const parsed = JSON.parse(configJsonText.value || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('config 必须是 JSON 对象')
      return parsed
    } catch (e: any) {
      toast.error('config JSON 不合法', String(e?.message ?? ''))
      return null
    }
  }
  const config: Record<string, unknown> = {}
  for (const row of kvRows.value) {
    const key = row.key.trim()
    if (!key) continue
    if (row.secret && !row.value.trim()) {
      if (row.configured) config[key] = '********' // 掩码保留原密钥
      continue
    }
    config[key] = textToValue(row.value)
  }
  return config
}

function switchConfigMode(mode: 'kv' | 'json') {
  if (mode === configMode.value) return
  if (mode === 'json') {
    const config = buildConfig()
    if (config === null) return
    configJsonText.value = JSON.stringify(config, null, 2)
  } else {
    try {
      const parsed = JSON.parse(configJsonText.value || '{}')
      kvRows.value = Object.entries(parsed).map(([key, value]) => {
        const secret = SECRET_KEY_RE.test(key)
        return {
          key,
          value: secret && String(value).includes('****') ? '' : valueToText(value),
          secret,
          configured: !!String(value ?? ''),
          label: '',
          required: false,
        }
      })
      if (!kvRows.value.length) kvRows.value = [{ key: '', value: '', secret: false, configured: false, label: '', required: false }]
    } catch (e: any) {
      toast.error('config JSON 不合法', String(e?.message ?? ''))
      return
    }
  }
  configMode.value = mode
}

async function saveChannel() {
  const channelType = form.channel_type.trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(channelType)) {
    toast.error('channel_type 须为字母/数字/下划线/连字符，且以字母或数字开头')
    return
  }
  if (!form.reason.trim()) {
    toast.error('修改原因必填（将记入审计）')
    return
  }
  const sortOrder = Number(form.sort_order)
  if (!Number.isInteger(sortOrder)) {
    toast.error('排序 sort_order 必须是整数')
    return
  }
  const config = buildConfig()
  if (config === null) return
  let extra: Record<string, unknown>
  try {
    extra = JSON.parse(form.extraText || '{}')
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('extra 必须是 JSON 对象')
  } catch (e: any) {
    toast.error('extra JSON 不合法', String(e?.message ?? ''))
    return
  }
  const payload = {
    channel_type: channelType,
    name: form.name.trim() || channelType,
    description: form.description,
    checkout_kind: form.checkout_kind.trim(),
    status: form.status ? 1 : 0,
    sort_order: sortOrder,
    config,
    extra,
    reason: form.reason.trim(),
  }
  saving.value = true
  try {
    const res = editingType.value
      ? await api.put(`/payment/channels/${encodeURIComponent(editingType.value)}`, payload)
      : await api.post('/payment/channels', payload)
    toast.success(
      editingType.value ? '渠道已保存' : '渠道已新增',
      (res?.changed ?? []).length ? `变更：${res.changed.join('、')}` : '无变更',
    )
    formOpen.value = false
    await load()
  } finally {
    saving.value = false
  }
}

/* JSON 导入 / 导出（通用 channels map，兼容旧 wechat/alipay 平铺结构） */
interface PayJsonDiffEntry {
  key: string
  label: string
  secret: boolean
  action: 'update' | 'keep' | 'unchanged'
  current: unknown
  next: unknown
}
const jsonOpen = ref(false)
const jsonText = ref('')
const jsonLoading = ref(false)
const previewing = ref(false)
const importing = ref(false)
const diffEntries = ref<PayJsonDiffEntry[] | null>(null)
const previewedText = ref('')
const importReason = ref('JSON 导入支付配置')

async function loadExport() {
  jsonLoading.value = true
  try {
    const res = await api.get('/payment/config-json')
    jsonText.value = JSON.stringify(res?.data ?? {}, null, 2)
    diffEntries.value = null
    previewedText.value = ''
  } finally {
    jsonLoading.value = false
  }
}
async function openJson() {
  jsonOpen.value = true
  await loadExport()
}
function parseJsonText(): unknown | null {
  try {
    return JSON.parse(jsonText.value)
  } catch (e: any) {
    toast.error('JSON 不合法，请先在编辑器里点「校验」定位', String(e?.message ?? ''))
    return null
  }
}
async function previewImport() {
  const data = parseJsonText()
  if (data === null) return
  previewing.value = true
  try {
    const res = await api.post('/payment/config-json/preview', { data })
    diffEntries.value = res?.entries ?? []
    previewedText.value = jsonText.value
    const s = res?.summary ?? {}
    toast.success(`预览完成：将更新 ${s.update ?? 0} 项，保留密钥 ${s.keep ?? 0} 项，无变化 ${s.unchanged ?? 0} 项`)
  } finally {
    previewing.value = false
  }
}
async function confirmImport() {
  if (!diffEntries.value || jsonText.value !== previewedText.value) {
    toast.error('内容已变更，请先重新预览 diff 再确认导入')
    return
  }
  if (!importReason.value.trim()) {
    toast.error('导入原因必填（将记入审计）')
    return
  }
  const data = parseJsonText()
  if (data === null) return
  importing.value = true
  try {
    const res = await api.post('/payment/config-json/import', { data, reason: importReason.value.trim() })
    toast.success(`导入完成，已更新 ${(res?.applied ?? []).length} 项`, (res?.applied ?? []).join('、') || '无变更')
    jsonOpen.value = false
    await load()
  } finally {
    importing.value = false
  }
}
const diffActionLabel = (a: PayJsonDiffEntry['action'], secret: boolean) =>
  a === 'update' ? (secret ? '将更新密钥' : '将更新') : a === 'keep' ? '保留原密钥' : '无变化'
const diffValueText = (v: unknown) => (typeof v === 'string' ? (v === '' ? '（空）' : v) : JSON.stringify(v))
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="支付配置" desc="通用渠道维护：渠道不定平台，自由新增/编辑/启停/排序；商户参数加密落库、只写不回显；无适配器渠道只维护配置、不可下单">
      <template #actions>
        <Button size="sm" @click="openCreate"><Plus />新增渠道</Button>
        <Button variant="outline" size="sm" @click="openJson"><FileJson />JSON 导入/导出</Button>
        <Button variant="outline" size="sm" @click="navigateTo('/configs')">其他系统配置</Button>
      </template>
    </PageHeader>

    <DataState :loading="loading" :error="error" :empty="!loading && !error && !channels.length" empty-text="暂无支付渠道，点「新增渠道」添加" @retry="load" />

    <template v-if="!loading && !error && channels.length">
      <Card>
        <CardHeader>
          <CardTitle>支付渠道（{{ channels.length }}）</CardTitle>
          <p class="text-[13px] text-muted-foreground">按 sort_order 排序展示；启用且有适配器、必填齐全的渠道才进收银台，未配置不假下单</p>
        </CardHeader>
        <CardContent>
          <div class="grid divide-y">
            <div v-for="ch in channels" :key="ch.channel_type" class="grid gap-2 py-4 first:pt-1 last:pb-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-medium">{{ ch.name }}</span>
                <Badge :variant="ch.status === 1 ? 'success' : 'secondary'">{{ ch.status === 1 ? '已启用' : '未启用' }}</Badge>
                <Badge v-if="ch.adapter_supported" variant="outline">有适配器</Badge>
                <Badge v-else variant="warning">无适配器 · 仅维护配置</Badge>
                <Badge v-if="ch.config?.sandbox === true" variant="warning">沙箱模式</Badge>
                <Badge v-if="ch.status === 1 && ch.missing.length" variant="warning">缺：{{ ch.missing.join('、') }}</Badge>
                <span class="font-mono text-[11.5px] text-muted-foreground">
                  {{ ch.channel_type }}<span v-if="ch.checkout_kind"> · {{ ch.checkout_kind }}</span> · 排序 {{ ch.sort_order }}
                </span>
                <span class="ml-auto flex flex-wrap items-center gap-1.5">
                  <Switch
                    :model-value="ch.status === 1"
                    :disabled="toggling === ch.channel_type"
                    @update:model-value="(v: boolean) => toggleStatus(ch, v)"
                  />
                  <Button variant="outline" size="sm" :disabled="checking === ch.channel_type" @click="selfCheck(ch)">
                    <Stethoscope />{{ checking === ch.channel_type ? '自检中…' : '自检' }}
                  </Button>
                  <Button variant="outline" size="sm" @click="openEdit(ch)"><Pencil />编辑</Button>
                  <Button variant="ghost" size="sm" class="text-destructive" @click="deleteChannel(ch)">
                    <Trash2 />删除
                  </Button>
                </span>
              </div>
              <p v-if="ch.description" class="text-[12.5px] text-muted-foreground">{{ ch.description }}</p>
              <p v-if="notifyUrl(ch)" class="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                回调地址：
                <span class="break-all font-mono text-[11.5px]">{{ notifyUrl(ch) }}</span>
                <Button variant="ghost" size="icon" class="size-6 shrink-0 opacity-70 hover:opacity-100" aria-label="复制回调地址" @click="copyText(notifyUrl(ch))">
                  <Copy class="size-3.5" />
                </Button>
              </p>
              <div v-if="checkResults[ch.channel_type]" class="grid gap-1.5 text-[13px]">
                <p class="flex items-center gap-1.5 font-medium">
                  <CircleCheck v-if="checkResults[ch.channel_type].ok" class="size-4 text-emerald-600" />
                  <CircleX v-else class="size-4 text-destructive" />
                  {{ checkResults[ch.channel_type].message }}
                </p>
                <p v-for="c in checkResults[ch.channel_type].checks" :key="c.name" class="flex items-start gap-1.5 pl-1 text-muted-foreground">
                  <CircleCheck v-if="c.ok" class="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                  <CircleX v-else class="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <span>{{ c.name }}<span v-if="c.message">：{{ c.message }}</span></span>
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card v-if="generalGroup">
        <CardHeader>
          <CardTitle>支付通用</CardTitle>
          <p class="text-[13px] text-muted-foreground">订单超时、退款审核、模拟支付（生产必须关闭模拟支付）；通用项非渠道属性，仍在配置中心维护</p>
        </CardHeader>
        <CardContent>
          <ConfigEditor :items="generalGroup.items" @saved="load" />
        </CardContent>
      </Card>
    </template>

    <!-- 新增 / 编辑渠道表单 -->
    <Dialog
      v-model:open="formOpen"
      :title="editingType ? `编辑渠道 · ${editingType}` : '新增支付渠道'"
      desc="channel_type / checkout_kind 自由填写（下拉仅建议）；config 敏感值加密落库，留空保留原值；无适配器渠道只维护配置、不可下单。"
      class="max-w-3xl"
    >
      <div class="grid max-h-[70vh] gap-4 overflow-auto pr-1">
        <div class="grid gap-3 sm:grid-cols-2">
          <div class="grid gap-1.5">
            <Label required>渠道标识 channel_type</Label>
            <Input v-model="form.channel_type" list="channel-type-suggestions" :disabled="!!editingType" placeholder="如 wechat / alipay / unionpay / stripe" />
            <datalist id="channel-type-suggestions">
              <option value="wechat" /><option value="alipay" /><option value="unionpay" />
              <option value="stripe" /><option value="paypal" /><option value="adyen" />
            </datalist>
          </div>
          <div class="grid gap-1.5">
            <Label required>名称 name</Label>
            <Input v-model="form.name" placeholder="展示名称，如 微信支付" />
          </div>
          <div class="grid gap-1.5">
            <Label>支付形态 checkout_kind</Label>
            <Input v-model="form.checkout_kind" list="checkout-kind-suggestions" placeholder="自由填写，如 qr / redirect / form / sdk" />
            <datalist id="checkout-kind-suggestions">
              <option value="qr" /><option value="redirect" /><option value="form" />
              <option value="sdk" /><option value="native" /><option value="h5" /><option value="app" />
            </datalist>
          </div>
          <div class="grid gap-1.5">
            <Label>排序 sort_order</Label>
            <Input v-model="form.sort_order" type="number" />
          </div>
          <div class="grid gap-1.5 sm:col-span-2">
            <Label>描述 description</Label>
            <Input v-model="form.description" placeholder="渠道说明（可选）" />
          </div>
          <div class="flex items-center gap-2">
            <Switch v-model="form.status" />
            <span class="text-sm">启用 status（{{ form.status ? '启用' : '停用' }}）</span>
          </div>
        </div>

        <div class="grid gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <Label>商户参数 config</Label>
            <span class="ml-auto flex gap-1.5">
              <Button variant="outline" size="sm" :disabled="configMode === 'kv'" @click="switchConfigMode('kv')">键值编辑</Button>
              <Button variant="outline" size="sm" :disabled="configMode === 'json'" @click="switchConfigMode('json')">JSON 编辑</Button>
            </span>
          </div>
          <template v-if="configMode === 'kv'">
            <div v-for="(row, i) in kvRows" :key="i" class="grid items-start gap-2 sm:grid-cols-[220px_1fr_auto]">
              <div class="grid gap-1">
                <Input v-model="row.key" class="font-mono text-[12.5px]" placeholder="键，如 app_id" />
                <span v-if="row.label" class="text-[11.5px] text-muted-foreground">
                  {{ row.label }}<span v-if="row.required" class="text-destructive"> *</span>
                  <Badge v-if="row.secret" variant="warning" class="ml-1">敏感 · 只写</Badge>
                </span>
              </div>
              <Textarea
                v-if="row.key.includes('private_key')"
                v-model="row.value" :rows="3" class="font-mono text-[12.5px]"
                :placeholder="row.configured ? '已配置，填入新值覆盖，留空不改' : '尚未配置，填入后加密保存'"
              />
              <Input
                v-else
                v-model="row.value"
                :type="row.secret || SECRET_KEY_RE.test(row.key) ? 'password' : 'text'"
                :placeholder="row.secret && row.configured ? '已配置（掩码），填入新值覆盖，留空不改' : '值（true/false/数字自动识别类型）'"
                autocomplete="off"
              />
              <Button variant="ghost" size="icon" aria-label="删除此键" @click="kvRows.splice(i, 1)">
                <Trash2 class="size-4" />
              </Button>
            </div>
            <Button
              variant="outline" size="sm" class="justify-self-start"
              @click="kvRows.push({ key: '', value: '', secret: false, configured: false, label: '', required: false })"
            >
              <Plus />添加键值
            </Button>
          </template>
          <JsonConfigEditor v-else v-model="configJsonText" filename="payment-channel-config.json" />
          <p class="text-[12px] text-muted-foreground">密钥类键（secret/private/token/*_key 等）自动按敏感项处理：掩码或留空保留原值，绝不明文回显。</p>
        </div>

        <div class="grid gap-1.5">
          <Label>扩展 extra（JSON）</Label>
          <Textarea v-model="form.extraText" :rows="3" class="font-mono text-[12.5px]" placeholder="{}" />
        </div>
        <div class="grid gap-1.5">
          <Label required>修改原因</Label>
          <Input v-model="form.reason" placeholder="将记入审计日志" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="saving" @click="saveChannel">{{ saving ? '保存中…' : editingType ? '保存渠道' : '新增渠道' }}</Button>
      </template>
    </Dialog>

    <!-- JSON 导入 / 导出 -->
    <Dialog
      v-model:open="jsonOpen"
      title="支付配置 JSON 导入/导出"
      desc="通用 channels map（任意 channel_type），兼容旧 wechat/alipay 平铺结构；导出密钥一律掩码占位，导入掩码或留空保留原密钥。先预览 diff 再确认落库。"
      class="max-w-4xl"
    >
      <div class="grid gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" :disabled="jsonLoading" @click="loadExport">
            <RefreshCw />{{ jsonLoading ? '载入中…' : '重新载入当前配置（导出）' }}
          </Button>
          <span class="text-[12.5px] text-muted-foreground">也可粘贴 JSON 或在编辑器里导入 .json 文件；导出下载在编辑器工具栏。</span>
        </div>
        <JsonConfigEditor v-model="jsonText" filename="metadream-payment-config.json" />
        <div class="grid gap-1.5">
          <Label required>导入原因</Label>
          <Input v-model="importReason" placeholder="将记入审计日志" />
        </div>
        <div v-if="diffEntries" class="grid max-h-56 gap-1 overflow-auto rounded-xl border bg-muted/25 p-3 text-[13px]">
          <p class="font-medium">导入预览 diff（{{ diffEntries.length }} 项）</p>
          <div v-for="e in diffEntries" :key="e.key" class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Badge :variant="e.action === 'update' ? 'warning' : e.action === 'keep' ? 'secondary' : 'outline'">
              {{ diffActionLabel(e.action, e.secret) }}
            </Badge>
            <span>{{ e.label }}</span>
            <span class="font-mono text-[11px] text-muted-foreground">{{ e.key }}</span>
            <span v-if="!e.secret && e.action === 'update'" class="break-all text-muted-foreground">
              {{ diffValueText(e.current) }} → {{ diffValueText(e.next) }}
            </span>
            <span v-else-if="e.secret" class="text-muted-foreground">{{ diffValueText(e.current) }}</span>
          </div>
          <p v-if="jsonText !== previewedText" class="text-destructive">内容已变更，预览已失效，请重新预览。</p>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="jsonOpen = false">关闭</Button>
        <Button variant="outline" :disabled="previewing || jsonLoading" @click="previewImport">
          {{ previewing ? '预览中…' : '预览 diff' }}
        </Button>
        <Button
          :disabled="importing || !diffEntries || jsonText !== previewedText"
          @click="confirmImport"
        >
          {{ importing ? '导入中…' : '确认导入' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>
