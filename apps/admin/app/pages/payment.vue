<script setup lang="ts">
import { CircleCheck, CircleX, Copy, FileJson, Pencil, Plus, RefreshCw, Stethoscope, Trash2 } from 'lucide-vue-next'
import type { ConfigGroup } from '~/types/admin'

/**
 * 支付渠道配置：通用渠道维护（专用表 payment_channel_configs）。
 * 表单只展示中文人话标签，英文字段名只作内部键不展示；
 * 结算方式按渠道下拉选择（目录由后端下发），决定运行时分发、必填与模板，
 * 未接通的结算方式明示不可下单；商户参数可按渠道+结算方式一键填充模板。
 * 敏感参数整段加密落库、只写不回显，掩码/留空保留原值。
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
interface TemplateField {
  field: string
  label: string
  desc: string
  type: string
  secret: boolean
  required: boolean
  default_value?: unknown
}
interface CheckoutKind {
  value: string
  label: string
  mode: string | null
  supported: boolean
  scene_note: string
  required_fields: string[]
  template_fields: TemplateField[]
}
interface PaymentChannel {
  channel_type: string
  checkout_kind: string
  checkout_label: string
  checkout_supported: boolean
  checkout_scene_note: string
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
const checkoutCatalog = ref<Record<string, { label: string; kinds: CheckoutKind[] }>>({})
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
    checkoutCatalog.value = channelData?.checkout_catalog ?? {}
    generalGroup.value = (configData?.groups ?? []).find((g: ConfigGroup) => g.component === 'payment')
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看支付配置（需要 config:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

/* 人话标签：英文字段名只作内部键，界面不展示 */
const GENERIC_FIELD_LABELS: Record<string, string> = {
  app_id: 'App ID', mch_id: '商户号', merchant_id: '商户号', mer_id: '商户号',
  api_v3_key: 'API v3 Key', cert_serial_no: '商户证书序列号', private_key: '商户私钥',
  public_key: '支付宝公钥', alipay_public_key: '支付宝公钥', platform_public_key: '平台公钥证书',
  platform_cert_serial_no: '平台证书序列号', api_base: 'API Base地址',
  notify_url: '支付回调', refund_notify_url: '退款回调', webhook_tolerance_seconds: '回调容差（秒）',
  return_url: '同步返回', sandbox: '沙箱模式',
  gateway: '网关地址', gateway_url: '网关地址', mode: '接入方式', sign_type: '签名方式', charset: '字符编码',
  secret_key: '密钥', publishable_key: '公开密钥', api_key: '接口密钥', sign_key: '签名密钥',
}
const META_LABELS: Record<string, string> = {
  created: '新增渠道', status: '是否启用', sort_order: '排序', name: '渠道名称',
  description: '渠道描述', checkout_kind: '结算方式', extra: '扩展参数',
}
function fieldLabel(channel: string, field: string): string {
  for (const kind of checkoutCatalog.value[channel]?.kinds ?? []) {
    const hit = kind.template_fields.find((f) => f.field === field)
    if (hit) return hit.label
  }
  return GENERIC_FIELD_LABELS[field] ?? ''
}
function changedLabel(channel: string, item: string): string {
  const key = item.replace(/^-/, '')
  return META_LABELS[key] ?? fieldLabel(channel, key) ?? key
}
function checkoutKindsOf(channel: string): CheckoutKind[] {
  return checkoutCatalog.value[channel]?.kinds ?? []
}
function checkoutDefOf(channel: string, kind: string): CheckoutKind | undefined {
  return checkoutKindsOf(channel).find((k) => k.value === kind)
}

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
    title: `删除渠道「${ch.name}」？`,
    desc: '将删除专用表中该渠道的全部配置（含加密商户参数），不可恢复。',
    confirmText: '确认删除',
    requireReason: true,
    reasonLabel: '删除原因',
  })
  if (!reason) return
  await api.post(`/payment/channels/${encodeURIComponent(ch.channel_type)}/delete`, { reason })
  toast.success(`渠道「${ch.name}」已删除`)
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
interface KvRow { key: string; value: string; secret: boolean; configured: boolean; label: string; required: boolean; known: boolean; desc: string }
const formOpen = ref(false)
const editingType = ref<string | null>(null)
const saving = ref(false)
const channelPreset = ref<'' | 'wechat' | 'alipay' | 'custom'>('')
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

function blankRow(): KvRow {
  return { key: '', value: '', secret: false, configured: false, label: '', required: false, known: false, desc: '' }
}

function openCreate() {
  editingType.value = null
  channelPreset.value = ''
  Object.assign(form, {
    channel_type: '', name: '', description: '', checkout_kind: '',
    status: false, sort_order: String((channels.value.at(-1)?.sort_order ?? 0) + 10),
    extraText: '{}', reason: '新增支付渠道',
  })
  kvRows.value = [blankRow()]
  configJsonText.value = '{}'
  configMode.value = 'kv'
  formOpen.value = true
}

/** 按渠道+结算方式填充模板键：只补缺失的键名空值，绝不覆盖已填内容 */
function applyTemplate(notify = true) {
  const def = checkoutDefOf(form.channel_type.trim(), form.checkout_kind)
  if (!def) {
    if (notify) toast.info('该渠道暂无模板，请手动添加商户参数')
    return
  }
  let added = 0
  if (configMode.value === 'json') {
    let parsed: Record<string, unknown> = {}
    try { parsed = JSON.parse(configJsonText.value || '{}') } catch { parsed = {} }
    for (const f of def.template_fields) {
      if (!(f.field in parsed)) {
        parsed[f.field] = f.default_value ?? (f.type === 'boolean' ? false : '')
        added++
      }
    }
    configJsonText.value = JSON.stringify(parsed, null, 2)
  } else {
    const existing = new Set(kvRows.value.map((r) => r.key.trim()).filter(Boolean))
    for (const f of def.template_fields) {
      if (existing.has(f.field)) continue
      kvRows.value.push({
        key: f.field, value: valueToText(f.default_value ?? ''), secret: f.secret, configured: false,
        label: f.label, required: f.required, known: true, desc: f.desc,
      })
      added++
    }
    kvRows.value = kvRows.value.filter((r) => r.key.trim() || r.value.trim())
    if (!kvRows.value.length) kvRows.value = [blankRow()]
  }
  if (notify) {
    toast.success(added ? `已填充 ${added} 个模板参数` : '模板参数已齐全', '只补缺失项，不覆盖已填内容')
  }
}

/** 渠道类型切换：已知渠道自动带名称/默认结算方式/模板，自定义渠道手填标识 */
function onPresetChange(preset: string) {
  channelPreset.value = preset as typeof channelPreset.value
  // 切换渠道重置结算方式与模板，避免无效组合残留
  kvRows.value = [blankRow()]
  configJsonText.value = '{}'
  if (preset === 'custom') {
    form.channel_type = ''
    form.name = ''
    form.checkout_kind = ''
    return
  }
  form.channel_type = preset
  form.name = checkoutCatalog.value[preset]?.label ?? form.name
  form.checkout_kind = checkoutKindsOf(preset).find((k) => k.supported)?.value ?? ''
  applyTemplate(false)
}

/** 结算方式切换：必填随方式变，自动补该方式的模板键（不覆盖已填） */
function onCheckoutKindChange(kind: string) {
  form.checkout_kind = kind
  const def = checkoutDefOf(form.channel_type.trim(), kind)
  if (def) {
    for (const row of kvRows.value) {
      if (row.known) row.required = def.required_fields.includes(row.key)
    }
  }
  applyTemplate(false)
}

function openEdit(ch: PaymentChannel) {
  editingType.value = ch.channel_type
  channelPreset.value = checkoutCatalog.value[ch.channel_type] ? (ch.channel_type as 'wechat' | 'alipay') : 'custom'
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
      known: true,
      desc: f.desc,
    })
  }
  for (const [key, value] of Object.entries(ch.config ?? {})) {
    if (seen.has(key)) continue
    const secret = SECRET_KEY_RE.test(key)
    const label = fieldLabel(ch.channel_type, key)
    rows.push({
      key,
      value: secret ? '' : valueToText(value),
      secret,
      configured: !!String(value ?? ''),
      label,
      required: false,
      known: !!label,
      desc: '',
    })
  }
  kvRows.value = rows.length ? rows : [blankRow()]
  configJsonText.value = JSON.stringify(ch.config ?? {}, null, 2)
  configMode.value = 'kv'
  formOpen.value = true
}

function buildConfig(): Record<string, unknown> | null {
  if (configMode.value === 'json') {
    try {
      const parsed = JSON.parse(configJsonText.value || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('商户参数必须是 JSON 对象')
      return parsed
    } catch (e: any) {
      toast.error('商户参数 JSON 不合法', String(e?.message ?? ''))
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
        const label = fieldLabel(form.channel_type.trim(), key)
        return {
          key,
          value: secret && String(value).includes('****') ? '' : valueToText(value),
          secret,
          configured: !!String(value ?? ''),
          label,
          required: false,
          known: !!label,
          desc: '',
        }
      })
      if (!kvRows.value.length) kvRows.value = [blankRow()]
    } catch (e: any) {
      toast.error('商户参数 JSON 不合法', String(e?.message ?? ''))
      return
    }
  }
  configMode.value = mode
}

async function saveChannel() {
  if (!channelPreset.value) {
    toast.error('请先选择渠道类型')
    return
  }
  const channelType = form.channel_type.trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(channelType)) {
    toast.error('渠道标识须为字母/数字/下划线/连字符，且以字母或数字开头')
    return
  }
  if (!form.reason.trim()) {
    toast.error('修改原因必填（将记入审计）')
    return
  }
  const sortOrder = Number(form.sort_order)
  if (!Number.isInteger(sortOrder)) {
    toast.error('排序必须是整数')
    return
  }
  const config = buildConfig()
  if (config === null) return
  let extra: Record<string, unknown>
  try {
    extra = JSON.parse(form.extraText || '{}')
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('扩展参数必须是 JSON 对象')
  } catch (e: any) {
    toast.error('扩展参数 JSON 不合法', String(e?.message ?? ''))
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
      (res?.changed ?? []).length ? `变更：${res.changed.map((c: string) => changedLabel(channelType, c)).join('、')}` : '无变更',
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
    <PageHeader title="支付配置" desc="维护支付渠道与结算方式；商户参数加密保存、密钥只写不回显；未接通的结算方式不可下单">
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
          <p class="text-[13px] text-muted-foreground">按排序展示；启用、结算方式已接通且必填齐全的渠道才进收银台，未配置不假下单</p>
        </CardHeader>
        <CardContent>
          <div class="grid divide-y">
            <div v-for="ch in channels" :key="ch.channel_type" class="grid gap-2 py-4 first:pt-1 last:pb-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-medium">{{ ch.name }}</span>
                <Badge :variant="ch.status === 1 ? 'success' : 'secondary'">{{ ch.status === 1 ? '已启用' : '未启用' }}</Badge>
                <Badge v-if="ch.checkout_label" variant="outline">{{ ch.checkout_label }}</Badge>
                <Badge v-if="!ch.adapter_supported" variant="warning">无适配器 · 仅维护配置</Badge>
                <Badge v-else-if="!ch.checkout_supported" variant="warning">结算方式暂未接通 · 不可下单</Badge>
                <Badge v-if="ch.config?.sandbox === true" variant="warning">沙箱模式</Badge>
                <Badge v-if="ch.status === 1 && ch.missing.length" variant="warning">缺：{{ ch.missing.join('、') }}</Badge>
                <span class="text-[11.5px] text-muted-foreground">排序 {{ ch.sort_order }}</span>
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
      :title="editingType ? `编辑渠道 · ${form.name || '支付渠道'}` : '新增支付渠道'"
      desc="结算方式决定收银台呈现与必填参数；密钥加密保存，留空保留原值；未接通的结算方式不可下单。"
      class="max-w-3xl"
    >
      <div class="grid max-h-[70vh] gap-4 overflow-auto pr-1">
        <div class="grid gap-3 sm:grid-cols-2">
          <div class="grid gap-1.5">
            <Label required>渠道名称</Label>
            <Input v-model="form.name" placeholder="展示名称，如 微信支付" />
          </div>
          <div class="grid gap-1.5">
            <Label>描述</Label>
            <Input v-model="form.description" placeholder="渠道说明（可选）" />
          </div>
          <div class="grid gap-1.5">
            <Label required>渠道类型</Label>
            <Select
              :model-value="channelPreset"
              :disabled="!!editingType"
              placeholder="请选择渠道类型"
              :options="[
                { value: 'wechat', label: '微信支付' },
                { value: 'alipay', label: '支付宝' },
                { value: 'custom', label: '自定义渠道' },
              ]"
              @update:model-value="onPresetChange"
            />
          </div>
          <div class="grid gap-1.5">
            <Label required>结算方式</Label>
            <Select
              v-if="channelPreset && channelPreset !== 'custom'"
              :model-value="form.checkout_kind"
              :options="checkoutKindsOf(form.channel_type).map((k) => ({
                value: k.value,
                label: k.supported ? k.label : `${k.label}（暂未接通）`,
              }))"
              @update:model-value="onCheckoutKindChange"
            />
            <Input v-else v-model="form.checkout_kind" :disabled="!channelPreset" placeholder="先选择渠道类型" />
            <p v-if="checkoutDefOf(form.channel_type, form.checkout_kind)" class="text-[11.5px] leading-relaxed text-muted-foreground">
              {{ checkoutDefOf(form.channel_type, form.checkout_kind)?.scene_note }}
            </p>
          </div>
          <div v-if="channelPreset === 'custom'" class="grid gap-1.5">
            <Label required>渠道标识</Label>
            <Input v-model="form.channel_type" :disabled="!!editingType" placeholder="英文标识，如 unionpay" />
          </div>
          <div class="grid gap-1.5">
            <Label>状态</Label>
            <div class="flex h-9 items-center gap-4">
              <label class="flex cursor-pointer items-center gap-1.5 text-sm">
                <input v-model="form.status" type="radio" :value="true" class="accent-current">启用
              </label>
              <label class="flex cursor-pointer items-center gap-1.5 text-sm">
                <input v-model="form.status" type="radio" :value="false" class="accent-current">禁用
              </label>
            </div>
          </div>
          <div class="grid gap-1.5">
            <Label>排序</Label>
            <Input v-model="form.sort_order" type="number" />
          </div>
        </div>

        <div class="grid gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <Label>渠道配置</Label>
            <span class="ml-auto flex gap-1.5">
              <Button v-if="channelPreset && channelPreset !== 'custom'" variant="outline" size="sm" @click="applyTemplate()">填充模板</Button>
              <Button variant="outline" size="sm" :disabled="configMode === 'kv'" @click="switchConfigMode('kv')">表单模式</Button>
              <Button variant="outline" size="sm" :disabled="configMode === 'json'" @click="switchConfigMode('json')">JSON 模式</Button>
            </span>
          </div>
          <p v-if="!channelPreset" class="rounded-xl border border-dashed px-3 py-6 text-center text-[13px] text-muted-foreground">
            请先选择渠道类型，再填写商户参数
          </p>
          <template v-else-if="configMode === 'kv'">
            <div v-for="(row, i) in kvRows" :key="i" class="grid items-start gap-2 sm:grid-cols-[220px_1fr_auto]">
              <div class="grid gap-1">
                <span v-if="row.known" class="flex min-h-9 items-center text-sm">
                  {{ row.label }}<span v-if="row.required" class="text-destructive"> *</span>
                  <Badge v-if="row.secret" variant="warning" class="ml-1.5">敏感 · 只写</Badge>
                </span>
                <Input v-else v-model="row.key" class="font-mono text-[12.5px]" placeholder="参数名（自定义参数填英文键）" />
                <span v-if="row.desc" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ row.desc }}</span>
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
                :placeholder="row.secret && row.configured ? '已配置（掩码），填入新值覆盖，留空不改' : row.key === 'sandbox' ? '填 true 开启，false 或留空关闭' : row.label ? `填写${row.label}` : '参数值'"
                autocomplete="off"
              />
              <Button variant="ghost" size="icon" aria-label="删除此键" @click="kvRows.splice(i, 1)">
                <Trash2 class="size-4" />
              </Button>
            </div>
            <Button
              variant="outline" size="sm" class="justify-self-start"
              @click="kvRows.push(blankRow())"
            >
              <Plus />添加参数
            </Button>
          </template>
          <JsonConfigEditor v-else-if="channelPreset" v-model="configJsonText" filename="payment-channel-config.json" />
          <p class="text-[12px] text-muted-foreground">密钥类参数自动按敏感项处理：掩码或留空保留原值，绝不明文回显。填充模板只补缺失参数，不覆盖已填内容。</p>
        </div>

        <div class="grid gap-1.5">
          <Label>扩展参数（JSON）</Label>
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
      desc="导出全部渠道配置（密钥一律掩码占位）；导入时掩码或留空保留原密钥，先预览变更再确认保存。"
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
