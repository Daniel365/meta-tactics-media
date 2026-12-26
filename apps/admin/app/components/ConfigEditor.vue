<script setup lang="ts">
import { History, Save } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import type { ConfigItem, Row } from '~/types/admin'

/**
 * 动态配置项编辑器（配置中心 / 支付配置 / 邀请分佣规则共用）。
 * - 敏感项（secret）后端只回掩码：输入框留空表示不修改，填入新值才覆盖（只写）。
 * - 保存走 PUT /configs/:key {value, reason}，原因必填并记审计。
 * - 版本历史 GET /configs/:key/versions，回滚 POST /configs/:key/rollback（敏感项后端拒绝）。
 * - batch 模式（支付通用配置，与网关/官网统一）：卡头右上一个保存按钮，
 *   改动攒齐一次保存、只填一次修改原因；行内不展示字段名、不设逐行保存。
 */
const props = defineProps<{ items: ConfigItem[]; batch?: boolean; title?: string; desc?: string }>()
const emit = defineEmits<{ saved: [key: string] }>()

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const drafts = reactive<Record<string, string>>({})
const boolDrafts = reactive<Record<string, boolean>>({})
const savingKey = ref('')
const savingBatch = ref(false)

function syncDrafts() {
  for (const item of props.items) {
    if (item.type === 'boolean') {
      boolDrafts[item.key] = item.value === true || item.value === 'true' || item.value === 1
    } else if (item.secret) {
      drafts[item.key] = ''
    } else if (item.type === 'json') {
      drafts[item.key] = typeof item.value === 'string' ? item.value : JSON.stringify(item.value ?? {}, null, 2)
    } else {
      drafts[item.key] = item.value === null || item.value === undefined ? '' : String(item.value)
    }
  }
}
watch(() => props.items, syncDrafts, { immediate: true, deep: true })

function isDirty(item: ConfigItem): boolean {
  if (item.type === 'boolean') return boolDrafts[item.key] !== (item.value === true || item.value === 'true' || item.value === 1)
  if (item.secret) return (drafts[item.key] ?? '').trim() !== ''
  const current = item.type === 'json'
    ? (typeof item.value === 'string' ? item.value : JSON.stringify(item.value ?? {}, null, 2))
    : String(item.value ?? '')
  return (drafts[item.key] ?? '') !== current
}

async function save(item: ConfigItem) {
  let value: unknown
  if (item.type === 'boolean') {
    value = boolDrafts[item.key]
  } else if (item.type === 'number') {
    value = Number(drafts[item.key])
    if (Number.isNaN(value as number)) { toast.error(`「${item.label}」须填写数字`); return }
    if ((item.min != null || item.max != null)
      && (!Number.isInteger(value as number) || (value as number) < (item.min ?? -Infinity) || (value as number) > (item.max ?? Infinity))) {
      toast.error(`「${item.label}」须为 ${item.min ?? ''}–${item.max ?? ''} 的整数`); return
    }
  } else if (item.type === 'json') {
    try { value = JSON.parse(drafts[item.key] || '{}') } catch { toast.error(`「${item.label}」不是合法 JSON`); return }
  } else {
    value = drafts[item.key] ?? ''
  }
  if (item.secret && !String(value).trim()) {
    toast.error('敏感项留空表示不修改，如需更新请填入新值')
    return
  }
  const reason = await confirm({
    title: `修改配置「${item.label}」？`,
    desc: item.secret
      ? `${item.key} 为敏感项，新值将加密落库且不再回显明文。`
      : `${item.key} 将更新为新值并生成新版本。`,
    confirmText: '确认保存',
    requireReason: true,
    reasonLabel: '修改原因',
  })
  if (!reason) return
  savingKey.value = item.key
  try {
    const res = await api.put(`/configs/${encodeURIComponent(item.key)}`, { value, reason })
    toast.success('配置已保存', res?.version ? `${item.key} → v${res.version}` : item.key)
    emit('saved', item.key)
  } finally {
    savingKey.value = ''
  }
}

const dirtyItems = computed(() => props.items.filter(isDirty))

function batchValue(item: ConfigItem): { ok: boolean; value?: unknown } {
  if (item.type === 'boolean') return { ok: true, value: boolDrafts[item.key] }
  if (item.type === 'number') {
    const value = Number(drafts[item.key])
    if (Number.isNaN(value)) { toast.error(`「${item.label}」须填写数字`); return { ok: false } }
    if ((item.min != null || item.max != null)
      && (!Number.isInteger(value) || value < (item.min ?? -Infinity) || value > (item.max ?? Infinity))) {
      toast.error(`「${item.label}」须为 ${item.min ?? ''}–${item.max ?? ''} 的整数`); return { ok: false }
    }
    return { ok: true, value }
  }
  if (item.type === 'json') {
    try { return { ok: true, value: JSON.parse(drafts[item.key] || '{}') } }
    catch { toast.error(`「${item.label}」不是合法 JSON`); return { ok: false } }
  }
  return { ok: true, value: drafts[item.key] ?? '' }
}

async function saveBatch() {
  const dirty = dirtyItems.value
  if (!dirty.length || savingBatch.value) return
  const payload: { item: ConfigItem; value: unknown }[] = []
  for (const item of dirty) {
    const r = batchValue(item)
    if (!r.ok) return
    payload.push({ item, value: r.value })
  }
  const reason = await confirm({
    title: `保存 ${payload.length} 项通用配置？`,
    desc: `将更新：${payload.map((x) => x.item.label).join('、')}。敏感项加密落库且不再回显明文。`,
    confirmText: '确认保存',
    requireReason: true,
    reasonLabel: '修改原因',
  })
  if (!reason) return
  savingBatch.value = true
  let saved = 0
  try {
    for (const { item, value } of payload) {
      await api.put(`/configs/${encodeURIComponent(item.key)}`, { value, reason })
      saved++
    }
    toast.success(`已保存 ${saved} 项通用配置`, '立即生效；密钥加密存储不回明文、留空不改')
  } catch (e: any) {
    toast.error(saved ? `已保存 ${saved} 项，其余保存失败` : '保存失败', e?.message ?? '')
  } finally {
    savingBatch.value = false
    if (saved) emit('saved', '')
  }
}

/* 版本历史 / 回滚 */
const versionsOpen = ref(false)
const versionsTarget = ref<ConfigItem | null>(null)
const versions = ref<Row[]>([])
const versionsLoading = ref(false)
async function openVersions(item: ConfigItem) {
  versionsTarget.value = item
  versionsOpen.value = true
  versionsLoading.value = true
  try {
    const data = await api.get(`/configs/${encodeURIComponent(item.key)}/versions`)
    versions.value = data?.versions ?? data?.items ?? []
  } catch {
    versions.value = []
  } finally {
    versionsLoading.value = false
  }
}
async function rollback(v: Row) {
  if (!versionsTarget.value) return
  const reason = await confirm({
    title: `回滚「${versionsTarget.value.label}」到 v${v.version}？`,
    desc: '以该版本的值生成一个新版本，不改历史记录。',
    confirmText: '确认回滚',
    requireReason: true,
    reasonLabel: '回滚原因',
  })
  if (!reason) return
  await api.post(`/configs/${encodeURIComponent(versionsTarget.value.key)}/rollback`, { version: v.version, reason })
  toast.success('已回滚')
  versionsOpen.value = false
  emit('saved', versionsTarget.value.key)
}
</script>

<template>
  <div>
    <div v-if="batch" class="flex flex-wrap items-center gap-2 pb-2">
      <span class="text-[14px] font-semibold">{{ title ?? '通用配置' }}</span>
      <span v-if="desc" class="text-[12px] text-muted-foreground">{{ desc }}</span>
      <Button class="ml-auto" size="sm" :disabled="savingBatch || !dirtyItems.length" @click="saveBatch">
        {{ savingBatch ? '保存中…' : `保存通用配置${dirtyItems.length ? `（${dirtyItems.length}）` : ''}` }}
      </Button>
    </div>
    <div class="grid divide-y divide-border/60">
    <div
      v-for="item in items"
      :key="item.key"
      class="grid gap-2 lg:items-start"
      :class="batch
        ? 'py-3 lg:grid-cols-[minmax(220px,1fr)_minmax(260px,420px)]'
        : 'py-3.5 first:pt-1 last:pb-1 lg:grid-cols-[300px_1fr_auto] lg:gap-4'"
    >
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-1.5">
          <span :class="batch ? 'text-[13px] font-medium' : 'text-sm font-medium'">
            {{ item.label }}<span v-if="item.required" class="ml-0.5 text-destructive">*</span>
          </span>
          <template v-if="batch">
            <Badge v-if="item.restart_required" variant="warning">改后需重启</Badge>
            <Badge v-else variant="success">立即生效</Badge>
            <Badge v-if="item.secret" variant="secondary">密钥</Badge>
            <Badge v-if="item.secret && !item.configured" variant="destructive">未配置</Badge>
          </template>
          <template v-else>
            <Badge v-if="item.secret" variant="warning">敏感 · 只写</Badge>
            <Badge v-if="item.source === 'db'" variant="success">页面覆盖</Badge>
            <Badge v-else-if="item.source === 'env'" variant="secondary">环境变量{{ item.env_name ? ` ${item.env_name}` : '' }}</Badge>
            <Badge v-else variant="outline">默认值</Badge>
            <Badge v-if="item.restart_required" variant="warning">改后需重启</Badge>
          </template>
        </div>
        <p v-if="!batch" class="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
          {{ item.key }}<span v-if="item.env_name" class="text-muted-foreground/70"> · env {{ item.env_name }} 回落</span>
        </p>
        <p v-if="item.desc" class="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{{ item.desc }}</p>
        <p v-if="item.warning" class="mt-0.5 text-[12px] leading-relaxed text-destructive">{{ item.warning }}</p>
        <p v-if="!batch && item.updated_at" class="mt-1 text-[11px] text-muted-foreground">
          v{{ item.version ?? 0 }} · {{ item.updated_by ?? '' }} · {{ fmtDate(item.updated_at) }}
        </p>
      </div>

      <div class="flex min-w-0 items-start gap-1.5">
        <div class="min-w-0 flex-1">
        <div v-if="item.type === 'boolean'" class="flex h-9 items-center gap-2">
          <Switch v-model="boolDrafts[item.key]" />
          <span class="text-[12px] text-muted-foreground">{{ boolDrafts[item.key] ? '开启' : '关闭' }}</span>
        </div>
        <Textarea
          v-else-if="item.type === 'json' || (item.secret && String(item.key).includes('private_key'))"
          v-model="drafts[item.key]"
          :rows="item.secret ? 4 : 3"
          class="font-mono text-[12.5px]"
          :placeholder="item.secret ? (batch ? (item.configured ? '已配置，留空不改' : '未配置') : (item.configured ? `已配置（${item.value}），填入新值覆盖，留空不改` : '尚未配置，填入后加密保存')) : ''"
        />
        <Input
          v-else
          v-model="drafts[item.key]"
          :type="item.type === 'number' ? 'number' : item.secret && !batch ? 'password' : 'text'"
          :min="item.min ?? undefined"
          :max="item.max ?? undefined"
          :placeholder="item.secret ? (batch ? (item.configured ? '已配置，留空不改' : '未配置') : (item.configured ? `已配置（${item.value}），填入新值覆盖，留空不改` : '尚未配置，填入后加密保存')) : ''"
          autocomplete="off"
        />
        </div>
        <Button v-if="batch" variant="ghost" size="sm" title="版本历史" @click="openVersions(item)"><History /></Button>
      </div>

      <div v-if="!batch" class="flex gap-1.5">
        <Button size="sm" :disabled="!isDirty(item) || savingKey === item.key" @click="save(item)">
          <Save />{{ savingKey === item.key ? '保存中…' : '保存' }}
        </Button>
        <Button variant="ghost" size="sm" title="版本历史" @click="openVersions(item)"><History /></Button>
      </div>
    </div>
    </div>

    <Dialog v-model:open="versionsOpen" :title="`版本历史 · ${versionsTarget?.label ?? ''}`" :desc="batch ? undefined : versionsTarget?.key" class="max-w-xl">
      <p v-if="versionsLoading" class="text-sm text-muted-foreground">加载中…</p>
      <div v-else-if="!versions.length" class="py-6 text-center text-sm text-muted-foreground">暂无变更记录</div>
      <Table v-else>
        <TableHeader>
          <TableRow><TableHead>版本</TableHead><TableHead>新值</TableHead><TableHead>原因</TableHead><TableHead>操作人</TableHead><TableHead>时间</TableHead><TableHead class="text-right">操作</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in versions" :key="String(v.id ?? v.version)">
            <TableCell class="font-medium">v{{ v.version }}</TableCell>
            <TableCell class="max-w-44 truncate font-mono text-[12px]">{{ v.new_value ?? '—' }}</TableCell>
            <TableCell class="max-w-40 truncate text-muted-foreground">{{ v.reason || '—' }}</TableCell>
            <TableCell>{{ v.updated_by ?? '—' }}</TableCell>
            <TableCell class="text-muted-foreground">{{ fmtDate(v.created_at) }}</TableCell>
            <TableCell class="text-right">
              <Button v-if="!versionsTarget?.secret" variant="ghost" size="sm" @click="rollback(v)">回滚</Button>
              <span v-else class="text-[12px] text-muted-foreground">敏感项不可回滚</span>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <template #footer>
        <Button variant="outline" @click="versionsOpen = false">关闭</Button>
      </template>
    </Dialog>
  </div>
</template>
