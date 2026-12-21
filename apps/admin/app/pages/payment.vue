<script setup lang="ts">
import { CircleCheck, CircleX, Copy, RefreshCw, Stethoscope } from 'lucide-vue-next'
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
  </div>
</template>
