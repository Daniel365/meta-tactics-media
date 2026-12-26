<script setup lang="ts">
import { CircleCheck, CircleX, Copy, FileJson, GripVertical, Pencil, Plus, RefreshCw, Stethoscope, Trash2 } from 'lucide-vue-next'
import type { ConfigGroup } from '~/types/admin'

/**
 * 支付渠道配置：通用渠道维护（专用表 payment_channel_configs）。
 * 表单只展示中文人话标签，英文字段名只作内部键不展示；
 * 结算方式按渠道下拉选择（目录由后端下发），决定运行时分发、必填与模板，
 * 未接通的结算方式明示不可下单；选渠道+结算方式后自动带入参数项，不设填充按钮。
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
  input_type?: 'input' | 'textarea' | 'switch'
  placeholder?: string
  maxlength?: number | null
  rows?: number | null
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
  input_type?: 'input' | 'textarea' | 'switch'
  placeholder?: string
  maxlength?: number | null
  rows?: number | null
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
/* 通用卡顶部状态摘要：后端下发 canonical 项生效值（模拟为生产护栏后有效值） */
const generalValue = (key: string) => generalGroup.value?.items.find((i) => i.key === key)?.value
const realPaymentOn = computed(() => generalValue('payment_enabled') === true)
const mockPaymentOn = computed(() => generalValue('payment_mock_enabled') === true)
const cashierOn = computed(() => generalValue('cashier_enabled') !== false)
const generalSummary = computed(() => `收银台：${cashierOn.value ? '开' : '关'} · 真实：${realPaymentOn.value ? '开' : '关'} · 模拟：${mockPaymentOn.value ? '开' : '关'}`)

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
  public_key: '支付宝公钥', alipay_public_key: '支付宝公钥', platform_public_key: '平台公钥 / 证书',
  platform_cert_serial_no: '平台证书序列号',
  notify_url: '支付回调地址', refund_notify_url: '退款回调地址', webhook_tolerance_seconds: '回调容差（秒）',
  return_url: '同步返回地址', sandbox: '沙箱模式',
  gateway: '网关地址', gateway_url: '网关地址', mode: '接入方式', sign_type: '签名方式', charset: '字符编码',
  secret_key: '密钥', publishable_key: '公开密钥', api_key: '接口密钥', sign_key: '签名密钥',
}
const META_LABELS: Record<string, string> = {
  created: '新增渠道', status: '是否启用', sort_order: '排序', name: '渠道名称',
  description: '渠道描述', checkout_kind: '结算方式', extra: '扩展参数',
}
/* 契约键一律 snake_case：旧 camelCase 键仅入站兼容，表单/JSON 展示与保存 payload 只出 snake_case。
   另两端旧导出简写键（cert_serial/platform_serial/public_key）只在对应渠道内别名到 canonical 键，
   通用渠道同名自定义键原样保留。微信 API Base 地址已删配置项（运行时固定官方域名），旧键一律剥离不展示不回写。 */
const CONFIG_KEY_ALIASES: Record<string, string> = {
  apiV3Key: 'api_v3_key', appId: 'app_id', certSerialNo: 'cert_serial_no', serialNo: 'cert_serial_no',
  merchantCertSerialNo: 'cert_serial_no', mchId: 'mch_id', notifyUrl: 'notify_url',
  platformCertSerialNo: 'platform_cert_serial_no', platformSerialNo: 'platform_cert_serial_no',
  platformPublicKey: 'platform_public_key', privateKey: 'private_key',
  merchantPrivateKey: 'private_key', appPrivateKey: 'private_key',
  publicKey: 'alipay_public_key', alipayPublicKey: 'alipay_public_key',
  refundNotifyUrl: 'refund_notify_url', webhookToleranceSeconds: 'webhook_tolerance_seconds',
  gatewayUrl: 'gateway_url', returnUrl: 'return_url',
}
const CHANNEL_CONFIG_KEY_ALIASES: Record<string, Record<string, string>> = {
  wechat: { cert_serial: 'cert_serial_no', platform_serial: 'platform_cert_serial_no' },
  alipay: { public_key: 'alipay_public_key' },
}
const WECHAT_DROPPED_KEYS = new Set(['api_base', 'apiBase', 'api_base_url', 'apiBaseUrl', 'base_url', 'baseUrl'])
function canonicalConfigKey(field: string, channel?: string): string {
  const key = String(field ?? '').trim()
  return (channel ? CHANNEL_CONFIG_KEY_ALIASES[channel]?.[key] : undefined) ?? CONFIG_KEY_ALIASES[key] ?? key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
}
function isDroppedConfigKey(channel: string, field: string): boolean {
  return channel === 'wechat' && WECHAT_DROPPED_KEYS.has(String(field ?? '').trim())
}
function normalizeConfigObject(channel: string, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const fromSnake = new Set<string>()
  const useless = (v: unknown) => v === null || v === undefined
    || (typeof v === 'string' && (v.trim() === '' || v.includes('********')))
  for (const [rawField, value] of Object.entries(raw ?? {})) {
    const trimmed = rawField.trim()
    if (!trimmed || trimmed === 'enabled' || isDroppedConfigKey(channel, trimmed)) continue
    const field = canonicalConfigKey(trimmed, channel)
    if (!field || field === 'enabled') continue
    const exactSnake = trimmed === field
    if (!(field in out)) { out[field] = value; if (exactSnake) fromSnake.add(field); continue }
    if (useless(out[field]) && !useless(value)) { out[field] = value; if (exactSnake) fromSnake.add(field) }
    else if (!useless(out[field]) && !useless(value) && exactSnake && !fromSnake.has(field)) {
      out[field] = value; fromSnake.add(field)
    }
  }
  return out
}
function fieldLabel(channel: string, field: string): string {
  const key = canonicalConfigKey(field, channel)
  for (const kind of checkoutCatalog.value[channel]?.kinds ?? []) {
    const hit = kind.template_fields.find((f) => f.field === key)
    if (hit) return hit.label
  }
  return GENERIC_FIELD_LABELS[key] ?? ''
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
  const v = normalizeConfigObject(ch.channel_type, ch.config ?? {}).notify_url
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

/* 渠道表格拖拽排序：拖手柄调整顺序，松手按新顺序落 sort_order（越靠前越大） */
const dragIndex = ref(-1)
const dragOverIndex = ref(-1)
const dragArmed = ref(-1)
const sorting = ref(false)
async function persistOrder(next: PaymentChannel[]) {
  const changed = next
    .map((ch, i) => ({ ch, sort_order: (next.length - i) * 10 }))
    .filter((x) => x.sort_order !== x.ch.sort_order)
  if (!changed.length) return
  sorting.value = true
  try {
    for (const x of changed) {
      await api.put(`/payment/channels/${encodeURIComponent(x.ch.channel_type)}`, {
        sort_order: x.sort_order, reason: '后台拖拽调整支付渠道排序',
      })
    }
    toast.success('排序已保存', '拖拽顺序已生效')
    await load()
  } catch (e: any) {
    toast.error('排序保存失败', e?.message ?? '')
    await load()
  } finally {
    sorting.value = false
  }
}
function onDragStart(i: number, e: DragEvent) {
  dragIndex.value = i
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)) }
}
function onDragOver(i: number, e: DragEvent) {
  e.preventDefault()
  dragOverIndex.value = i
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
}
async function onDrop(i: number) {
  const from = dragIndex.value
  dragIndex.value = -1; dragOverIndex.value = -1; dragArmed.value = -1
  if (from < 0 || from === i || sorting.value) return
  const next = [...channels.value]
  const [moved] = next.splice(from, 1)
  next.splice(i, 0, moved)
  channels.value = next
  await persistOrder(next)
}
function onDragEnd() { dragIndex.value = -1; dragOverIndex.value = -1; dragArmed.value = -1 }
async function moveByKeyboard(i: number, dir: number) {
  const to = i + dir
  if (sorting.value || to < 0 || to >= channels.value.length) return
  const next = [...channels.value]
  const [moved] = next.splice(i, 1)
  next.splice(to, 0, moved)
  channels.value = next
  await persistOrder(next)
}
function filledLabels(ch: PaymentChannel): string[] {
  return ch.fields.filter((f) => f.configured).map((f) => f.label)
}
function usableNote(ch: PaymentChannel): string {
  if (!realPaymentOn.value) return '当前不可下单：真实支付已关闭'
  if (!ch.adapter_supported) return '当前不可下单：无适配器，仅维护配置'
  if (!ch.checkout_supported) return '当前不可下单：结算方式暂未接通'
  if (ch.status !== 1) return '当前不可下单：渠道未启用'
  if (ch.missing.length) return `当前不可下单：还缺 ${ch.missing.join('、')}`
  return '当前可下单'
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
interface KvRow { key: string; value: string; secret: boolean; configured: boolean; label: string; required: boolean; known: boolean; desc: string; input_type: 'input' | 'textarea' | 'switch'; placeholder: string; maxlength: number | null; rows: number | null }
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

/** 控件类型：后端元数据优先，兜底按神泉口径（私钥/公钥/证书文本域，沙箱开关，其余普通输入，不用密码框） */
function rowInputType(key: string, meta?: string): KvRow['input_type'] {
  if (meta === 'textarea' || meta === 'switch' || meta === 'input') return meta
  const field = canonicalConfigKey(key, form.channel_type.trim())
  if (field === 'sandbox') return 'switch'
  if (['private_key', 'platform_public_key', 'alipay_public_key'].includes(field)) return 'textarea'
  return 'input'
}
function sortKvRows(rows: KvRow[]): KvRow[] {
  const def = checkoutDefOf(form.channel_type.trim(), form.checkout_kind)
  const order = def?.template_fields.map((f) => f.field) ?? []
  return [...rows].sort((a, b) => {
    const ia = order.indexOf(a.key); const ib = order.indexOf(b.key)
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
  })
}
function blankRow(): KvRow {
  return { key: '', value: '', secret: false, configured: false, label: '', required: false, known: false, desc: '', input_type: 'input', placeholder: '', maxlength: null, rows: null }
}

function openCreate() {
  editingType.value = null
  channelPreset.value = ''
  Object.assign(form, {
    channel_type: '', name: '', description: '', checkout_kind: '',
    status: false, sort_order: String(channels.value.length ? Math.min(...channels.value.map((c) => c.sort_order)) - 10 : 0),
    extraText: '{}', reason: '新增支付渠道',
  })
  kvRows.value = [blankRow()]
  configJsonText.value = '{}'
  configMode.value = 'kv'
  formOpen.value = true
}

/** 按渠道+结算方式自动带入参数项：只补缺失的键名空值，绝不覆盖已填内容 */
function applyTemplate(notify = true) {
  const def = checkoutDefOf(form.channel_type.trim(), form.checkout_kind)
  if (!def) {
    if (notify) toast.info('该渠道暂无模板，请手动添加商户参数')
    return
  }
  let added = 0
  if (configMode.value === 'json') {
    let parsed: Record<string, unknown> = {}
    try { parsed = normalizeConfigObject(form.channel_type.trim(), JSON.parse(configJsonText.value || '{}')) } catch { parsed = {} }
    const ordered: Record<string, unknown> = {}
    for (const f of def.template_fields) {
      if (!(f.field in parsed)) added++
      ordered[f.field] = f.field in parsed ? parsed[f.field] : (f.default_value ?? (f.type === 'boolean' ? false : ''))
    }
    for (const [k, v] of Object.entries(parsed)) if (!(k in ordered)) ordered[k] = v
    configJsonText.value = JSON.stringify(ordered, null, 2)
  } else {
    for (const row of kvRows.value) {
      if (row.key.trim()) row.key = canonicalConfigKey(row.key, form.channel_type.trim())
    }
    kvRows.value = kvRows.value.filter((r) => !isDroppedConfigKey(form.channel_type.trim(), r.key))
    const existing = new Set(kvRows.value.map((r) => r.key.trim()).filter(Boolean))
    for (const f of def.template_fields) {
      if (existing.has(f.field)) continue
      kvRows.value.push({
        key: f.field, value: valueToText(f.default_value ?? ''), secret: f.secret, configured: false,
        label: f.label, required: f.required, known: true, desc: f.desc,
        input_type: rowInputType(f.field, f.input_type), placeholder: f.placeholder ?? '',
        maxlength: f.maxlength ?? null, rows: f.rows ?? null,
      })
      added++
    }
    kvRows.value = sortKvRows(kvRows.value.filter((r) => r.key.trim() || r.value.trim()))
    if (!kvRows.value.length) kvRows.value = [blankRow()]
  }
  if (notify) {
    toast.success(added ? `已带入 ${added} 个参数项` : '参数项已齐全', '只补缺失项，不覆盖已填内容')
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
      input_type: rowInputType(f.field, f.input_type), placeholder: f.placeholder ?? '',
      maxlength: f.maxlength ?? null, rows: f.rows ?? null,
      value: f.secret ? '' : valueToText(f.value),
      secret: f.secret,
      configured: f.configured,
      label: f.label,
      required: f.required,
      known: true,
      desc: f.desc,
    })
  }
  for (const [key, value] of Object.entries(normalizeConfigObject(ch.channel_type, ch.config ?? {}))) {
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
      input_type: rowInputType(key), placeholder: '', maxlength: null, rows: null,
    })
  }
  // 补齐模板里有、存量 config 里还没有的参数项（神泉顺序铺满表单）
  const def = checkoutDefOf(ch.channel_type, ch.checkout_kind)
  for (const f of def?.template_fields ?? []) {
    if (seen.has(f.field) || rows.some((r) => r.key === f.field)) continue
    rows.push({
      key: f.field, value: valueToText(f.default_value ?? ''), secret: f.secret, configured: false,
      label: f.label, required: f.required, known: true, desc: f.desc,
      input_type: rowInputType(f.field, f.input_type), placeholder: f.placeholder ?? '',
      maxlength: f.maxlength ?? null, rows: f.rows ?? null,
    })
  }
  kvRows.value = rows.length ? sortKvRows(rows) : [blankRow()]
  configJsonText.value = JSON.stringify(normalizeConfigObject(ch.channel_type, ch.config ?? {}), null, 2)
  configMode.value = 'kv'
  formOpen.value = true
}

function buildConfig(): Record<string, unknown> | null {
  if (configMode.value === 'json') {
    try {
      const parsed = JSON.parse(configJsonText.value || '{}')
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('商户参数必须是 JSON 对象')
      return normalizeConfigObject(form.channel_type.trim(), parsed)
    } catch (e: any) {
      toast.error('商户参数 JSON 不合法', String(e?.message ?? ''))
      return null
    }
  }
  const rawConfig: Record<string, unknown> = {}
  for (const row of kvRows.value) {
    const key = row.key.trim()
    if (!key || isDroppedConfigKey(form.channel_type.trim(), key)) continue
    if (row.secret && !row.value.trim()) {
      if (row.configured) rawConfig[key] = '********' // 掩码保留原密钥
      continue
    }
    rawConfig[key] = textToValue(row.value)
  }
  return normalizeConfigObject(form.channel_type.trim(), rawConfig)
}

function switchConfigMode(mode: 'kv' | 'json') {
  if (mode === configMode.value) return
  if (mode === 'json') {
    const config = buildConfig()
    if (config === null) return
    configJsonText.value = JSON.stringify(config, null, 2)
  } else {
    try {
      const parsed = normalizeConfigObject(form.channel_type.trim(), JSON.parse(configJsonText.value || '{}'))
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
          input_type: rowInputType(key), placeholder: '', maxlength: null, rows: null,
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
  <div class="grid gap-4">
    <PageHeader title="支付配置" desc="维护支付渠道与结算方式；商户参数加密保存、密钥只写不回显；未接通的结算方式不可下单">
      <template #actions>
        <Button size="sm" @click="openCreate"><Plus />新增渠道</Button>
        <Button variant="outline" size="sm" @click="openJson"><FileJson />JSON 导入/导出</Button>
        <Button variant="outline" size="sm" @click="navigateTo('/configs')">其他系统配置</Button>
      </template>
    </PageHeader>

    <DataState :loading="loading" :error="error" @retry="load" />

    <template v-if="!loading && !error">
      <Card v-if="generalGroup">
        <CardContent class="p-4">
          <div class="flex flex-wrap items-center gap-2 pb-1">
            <Badge :variant="realPaymentOn ? 'success' : 'secondary'">{{ generalSummary }}</Badge>
            <span v-if="!realPaymentOn" class="text-[12px] text-muted-foreground">真实渠道不可新下单，已支付履约与退款不受影响</span>
            <span v-if="mockPaymentOn" class="text-[12px] text-muted-foreground">收银台展示模拟支付（开发模拟），不产生真实扣款</span>
          </div>
          <ConfigEditor
            batch
            title="通用配置"
            desc="真实支付总开关、模拟支付（仅开发联调）、订单超时与退款审核。"
            :items="generalGroup.items"
            @saved="load"
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="p-4 pb-2">
          <div class="flex flex-wrap items-center gap-2">
            <CardTitle class="text-[14px]">支付渠道</CardTitle>
            <Badge variant="secondary">{{ channels.length }} 个</Badge>
            <span class="text-[12px] text-muted-foreground">拖拽左侧手柄调整顺序，松手即保存；启停即时保存，其余点编辑修改。</span>
          </div>
        </CardHeader>
        <CardContent class="p-4 pt-0">
          <p v-if="!channels.length" class="py-2 text-[13px] text-muted-foreground">暂无支付渠道，点「新增渠道」添加。</p>
          <div v-else class="overflow-x-auto">
            <table class="w-full min-w-[860px] border-collapse text-left">
              <thead>
                <tr class="border-b text-[12px] text-muted-foreground">
                  <th class="w-10 py-2 pr-2 font-medium">排序</th>
                  <th class="py-2 pr-3 font-medium">渠道</th>
                  <th class="w-[240px] py-2 pr-3 font-medium">结算方式</th>
                  <th class="w-[92px] py-2 pr-3 font-medium">启用</th>
                  <th class="w-[210px] py-2 font-medium">操作</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                <template v-for="(ch, i) in channels" :key="ch.channel_type">
                <tr
                  :draggable="dragArmed === i"
                  class="align-top transition-opacity"
                  :class="[dragIndex === i ? 'opacity-50' : '', dragOverIndex === i && dragIndex !== i ? 'bg-muted/40' : '']"
                  @dragstart="onDragStart(i, $event)"
                  @dragover="onDragOver(i, $event)"
                  @drop.prevent="onDrop(i)"
                  @dragend="onDragEnd"
                >
                  <td class="py-3 pr-2">
                    <button
                      type="button"
                      class="flex size-8 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
                      :disabled="sorting"
                      :aria-label="`拖拽调整${ch.name}顺序，也可用上下方向键`"
                      title="拖拽排序"
                      @pointerdown="dragArmed = i"
                      @pointerup="dragArmed = -1"
                      @keydown.up.prevent="moveByKeyboard(i, -1)"
                      @keydown.down.prevent="moveByKeyboard(i, 1)"
                    >
                      <GripVertical class="size-4" />
                    </button>
                  </td>
                  <td class="py-3 pr-3">
                    <div class="min-w-[220px]">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[13px] font-medium">{{ ch.name }}</span>
                    <Badge :variant="ch.status === 1 ? 'success' : 'secondary'">{{ ch.status === 1 ? '已启用' : '未启用' }}</Badge>
                    <Badge v-if="!ch.adapter_supported" variant="secondary">无适配器</Badge>
                    <Badge v-else-if="!ch.checkout_supported" variant="warning">尚未接通</Badge>
                    <Badge v-else variant="success">已接通</Badge>
                    <Badge v-if="ch.missing.length" variant="warning">缺 {{ ch.missing.length }} 项：{{ ch.missing.join('、') }}</Badge>
                    <Badge v-else-if="ch.adapter_supported && ch.checkout_supported" variant="success">必填参数齐全</Badge>
                    <Badge v-if="ch.config?.sandbox === true" variant="warning">沙箱模式</Badge>
                  </div>
                  <p v-if="ch.description" class="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{{ ch.description }}</p>
                  <p class="mt-0.5 text-[12px] text-muted-foreground">{{ usableNote(ch) }}</p>
                  <p v-if="notifyUrl(ch)" class="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    回调地址：<span class="break-all font-mono text-[11.5px]">{{ notifyUrl(ch) }}</span>
                    <Button variant="ghost" size="icon" class="size-6 shrink-0 opacity-70 hover:opacity-100" aria-label="复制回调地址" @click="copyText(notifyUrl(ch))">
                      <Copy class="size-3.5" />
                    </Button>
                  </p>
                    </div>
                  </td>
                  <td class="py-3 pr-3">
                    <p class="text-[13px]">{{ ch.checkout_label || '未设置结算方式' }}</p>
                    <p class="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                      已填参数：{{ filledLabels(ch).length ? filledLabels(ch).join('、') : '暂未填写' }}
                    </p>
                  </td>
                  <td class="py-3 pr-3">
                    <div class="flex items-center gap-1.5">
                      <Switch :model-value="ch.status === 1" :disabled="toggling === ch.channel_type" @update:model-value="(v: boolean) => toggleStatus(ch, v)" />
                      <span class="text-[12px] text-muted-foreground">{{ ch.status === 1 ? '启用' : '停用' }}</span>
                    </div>
                  </td>
                  <td class="py-3">
                    <div class="flex items-center gap-1">
                  <Button variant="ghost" size="sm" class="h-8 px-2" :disabled="checking === ch.channel_type" @click="selfCheck(ch)">
                    <Stethoscope class="size-3.5" />{{ checking === ch.channel_type ? '自检中…' : '自检' }}
                  </Button>
                  <Button variant="ghost" size="sm" class="h-8 px-2" @click="openEdit(ch)"><Pencil class="size-3.5" />编辑</Button>
                  <Button variant="ghost" size="sm" class="h-8 px-2 text-destructive" @click="deleteChannel(ch)"><Trash2 class="size-3.5" />删除</Button>
                    </div>
                  </td>
                </tr>
                <tr v-if="checkResults[ch.channel_type]"><td></td><td colspan="4" class="pb-3">
              <div v-if="checkResults[ch.channel_type]"  class="grid gap-1.5 text-[13px]">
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
                </td></tr>
                </template>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

    </template>

    <!-- 新增 / 编辑渠道表单 -->
    <Dialog
      v-model:open="formOpen"
      :title="editingType ? `编辑渠道 · ${form.name || '支付渠道'}` : '新增支付渠道'"
      desc="结算方式决定收银台呈现与必填参数；密钥加密保存，留空保留原值；未接通的结算方式不可下单。"
      class="max-w-2xl"
    >
      <div class="grid max-h-[70vh] gap-4 overflow-auto pr-1">
        <div class="grid gap-3">
          <div class="grid gap-1.5">
            <Label required>渠道名称</Label>
            <Input v-model="form.name" placeholder="展示名称，如 微信支付" />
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
            <Label>描述</Label>
            <Input v-model="form.description" placeholder="渠道说明（可选）" />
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
        </div>

        <div class="grid gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <Label>渠道配置</Label>
            <span class="flex rounded-lg border bg-background/70 p-0.5">
              <Button variant="ghost" size="sm" class="h-7 px-2.5" :class="configMode === 'kv' ? 'bg-primary/10 text-primary' : ''" @click="switchConfigMode('kv')">表单模式</Button>
              <Button variant="ghost" size="sm" class="h-7 px-2.5" :class="configMode === 'json' ? 'bg-primary/10 text-primary' : ''" @click="switchConfigMode('json')">JSON 模式</Button>
            </span>
          </div>
          <p v-if="!channelPreset" class="rounded-xl border border-dashed px-3 py-6 text-center text-[13px] text-muted-foreground">
            请先选择渠道类型，再填写商户参数
          </p>
          <template v-else-if="configMode === 'kv'">
            <div v-for="(row, i) in kvRows" :key="i" class="grid gap-1.5">
              <div class="grid gap-1">
                <span v-if="row.known" class="flex min-h-9 items-center text-sm">
                  {{ row.label }}<span v-if="row.required" class="text-destructive"> *</span>
                </span>
                <Input v-else v-model="row.key" class="font-mono text-[12.5px]" placeholder="参数名（自定义参数填英文键）" />
                <span v-if="row.desc" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ row.desc }}</span>
              </div>
              <div class="flex items-start gap-2">
              <Textarea
                v-if="rowInputType(row.key, row.input_type) === 'textarea'"
                v-model="row.value" :rows="row.rows ?? 4" class="min-w-0 flex-1 font-mono text-[12.5px]"
                :placeholder="row.placeholder || (row.label ? `请输入${row.label}` : '参数值')"
                autocomplete="off"
              />
              <span v-else-if="rowInputType(row.key, row.input_type) === 'switch'" class="flex min-h-9 flex-1 items-center gap-2">
                <Switch :model-value="row.value === 'true'" @update:model-value="(v: boolean) => { row.value = v ? 'true' : 'false' }" />
                <span class="text-sm text-muted-foreground">{{ row.value === 'true' ? '开' : '关' }}</span>
              </span>
              <Input
                v-else
                v-model="row.value" class="min-w-0 flex-1"
                type="text"
                :maxlength="row.maxlength ?? undefined"
                :placeholder="row.placeholder || (row.label ? `请输入${row.label}` : '参数值')"
                autocomplete="off"
              />
              <Button variant="ghost" size="icon" aria-label="删除此键" @click="kvRows.splice(i, 1)">
                <Trash2 class="size-4" />
              </Button>
              </div>
            </div>
            <Button
              variant="outline" size="sm" class="justify-self-start"
              @click="kvRows.push(blankRow())"
            >
              <Plus />添加参数
            </Button>
          </template>
          <JsonConfigEditor v-else-if="channelPreset" v-model="configJsonText" filename="payment-channel-config.json" />
          <p class="text-[12px] text-muted-foreground">密钥类参数自动按敏感项处理：掩码或留空保留原值，绝不明文回显。</p>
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
