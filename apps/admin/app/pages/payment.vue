<script setup lang="ts">
import { CircleCheck, CircleX, Copy, FileJson, RefreshCw, Stethoscope } from 'lucide-vue-next'
import type { ConfigGroup, ConfigItem } from '~/types/admin'

/**
 * 支付配置：微信 / 支付宝参数走动态配置中心接口（payment.*），
 * 敏感项脱敏只写、沙箱开关、回调地址、自检 POST /payment/self-check {channel}。
 */
const api = useAdminApi()
const toast = useToast()

const loading = ref(true)
const error = ref('')
const groups = ref<ConfigGroup[]>([])

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get('/configs', { silent: true })
    groups.value = (data?.groups ?? []).filter((g: ConfigGroup) => g.component.startsWith('payment'))
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看支付配置（需要 config:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

function groupOf(component: string): ConfigGroup | undefined {
  return groups.value.find((g) => g.component === component)
}
function itemOf(key: string): ConfigItem | undefined {
  for (const g of groups.value) {
    const hit = g.items.find((i) => i.key === key)
    if (hit) return hit
  }
  return undefined
}
function isOn(key: string): boolean {
  const v = itemOf(key)?.value
  return v === true || v === 'true' || v === 1
}
function requiredProgress(prefix: string): string {
  const items = groups.value.flatMap((g) => g.items).filter((i) => i.key.startsWith(prefix) && i.required)
  const done = items.filter((i) => i.configured || (i.value !== '' && i.value !== null && i.value !== undefined)).length
  return `${done} / ${items.length} 必填项已配置`
}

const channels = [
  { channel: 'wechat', label: '微信支付', component: 'payment.wechat', prefix: 'payment.wechat.', notifyKey: 'payment.wechat.notify_url' },
  { channel: 'alipay', label: '支付宝', component: 'payment.alipay', prefix: 'payment.alipay.', notifyKey: 'payment.alipay.notify_url' },
]

/* 自检 */
const checking = ref('')
const checkResults = reactive<Record<string, { ok: boolean; message: string; checks: { name: string; ok: boolean; message?: string }[] }>>({})
async function selfCheck(channel: string, label: string) {
  checking.value = channel
  try {
    const res = await api.post('/payment/self-check', { channel })
    const checks = (res?.checks ?? res?.items ?? []).map((c: any) => ({
      name: String(c.name ?? c.label ?? c.key ?? '检查项'),
      ok: c.ok === true || c.passed === true || c.status === 'ok',
      message: c.message ?? c.detail ?? '',
    }))
    checkResults[channel] = {
      ok: res?.ok === true || (checks.length > 0 && checks.every((c: any) => c.ok)),
      message: String(res?.message ?? (res?.ok ? '自检通过' : '自检未通过，请查看明细')),
      checks,
    }
    if (checkResults[channel].ok) toast.success(`${label}自检通过`)
    else toast.error(`${label}自检未通过`, checkResults[channel].message)
  } catch (e: any) {
    checkResults[channel] = { ok: false, message: e?.message ?? '自检请求失败', checks: [] }
  } finally {
    checking.value = ''
  }
}

/* JSON 导入 / 导出（统一 JsonConfigEditor；后端白名单校验，密钥掩码保留） */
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

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已复制回调地址')
  } catch {
    toast.info('复制失败，请手动选中复制')
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="支付配置" desc="仅支付渠道：微信 / 支付宝商户参数、沙箱、回调与自检。敏感项加密落库、只写不回显；改配置必填原因">
      <template #actions>
        <Button variant="outline" size="sm" @click="openJson"><FileJson />JSON 导入/导出</Button>
        <Button variant="outline" size="sm" @click="navigateTo('/configs')">其他系统配置</Button>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <DataState :loading="loading" :error="error" :empty="!loading && !error && !groups.length" empty-text="未找到 payment.* 配置项" @retry="load" />

    <template v-if="!loading && !error">
      <div class="grid gap-4 xl:grid-cols-2">
        <Card v-for="ch in channels" :key="ch.channel">
          <CardHeader>
            <div class="flex flex-wrap items-center gap-2">
              <CardTitle>{{ ch.label }}</CardTitle>
              <Badge :variant="isOn(`${ch.prefix}enabled`) ? 'success' : 'secondary'">
                {{ isOn(`${ch.prefix}enabled`) ? '已启用' : '未启用' }}
              </Badge>
              <Badge v-if="isOn(`${ch.prefix}sandbox`)" variant="warning">沙箱模式</Badge>
              <span class="ml-auto text-[12px] text-muted-foreground">{{ requiredProgress(ch.prefix) }}</span>
            </div>
            <p class="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
              回调地址：
              <span class="break-all font-mono text-[11.5px]">{{ itemOf(ch.notifyKey)?.value || '未配置' }}</span>
              <Tooltip v-if="itemOf(ch.notifyKey)?.value">
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost" size="icon"
                    class="size-6 shrink-0 opacity-70 hover:opacity-100"
                    aria-label="复制回调地址"
                    @click="copyText(String(itemOf(ch.notifyKey)?.value))"
                  >
                    <Copy class="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>复制回调地址</TooltipContent>
              </Tooltip>
            </p>
          </CardHeader>
          <CardContent>
            <ConfigEditor v-if="groupOf(ch.component)" :items="groupOf(ch.component)!.items" @saved="load" />
            <div class="mt-4 border-t pt-4">
              <Button variant="outline" size="sm" :disabled="checking === ch.channel" @click="selfCheck(ch.channel, ch.label)">
                <Stethoscope />{{ checking === ch.channel ? '自检中…' : `${ch.label}自检` }}
              </Button>
              <div v-if="checkResults[ch.channel]" class="mt-3 grid gap-1.5 text-[13px]">
                <p class="flex items-center gap-1.5 font-medium">
                  <CircleCheck v-if="checkResults[ch.channel].ok" class="size-4 text-emerald-600" />
                  <CircleX v-else class="size-4 text-destructive" />
                  {{ checkResults[ch.channel].message }}
                </p>
                <p v-for="c in checkResults[ch.channel].checks" :key="c.name" class="flex items-start gap-1.5 pl-1 text-muted-foreground">
                  <CircleCheck v-if="c.ok" class="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                  <CircleX v-else class="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <span>{{ c.name }}<span v-if="c.message">：{{ c.message }}</span></span>
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card v-if="groupOf('payment')">
        <CardHeader>
          <CardTitle>支付通用</CardTitle>
          <p class="text-[13px] text-muted-foreground">订单超时、退款审核、模拟支付（生产必须关闭模拟支付）</p>
        </CardHeader>
        <CardContent>
          <ConfigEditor :items="groupOf('payment')!.items" @saved="load" />
        </CardContent>
      </Card>
    </template>

    <!-- JSON 导入 / 导出 -->
    <Dialog
      v-model:open="jsonOpen"
      title="支付配置 JSON 导入/导出"
      desc="导出密钥一律掩码占位（********），绝不明文；导入时掩码或留空保留原密钥。后端白名单校验，未知键拒绝；先预览 diff 再确认落库。"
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
