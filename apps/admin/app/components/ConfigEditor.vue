<script setup lang="ts">
import { History, Save } from 'lucide-vue-next'
import { fmtDate } from '~/utils/format'
import type { ConfigItem, Row } from '~/types/admin'

/**
 * 动态配置项编辑器（配置中心 / 支付配置 / 邀请分佣规则共用）。
 * - 敏感项（secret）后端只回掩码：输入框留空表示不修改，填入新值才覆盖（只写）。
 * - 保存走 PUT /configs/:key {value, reason}，原因必填并记审计。
 * - 版本历史 GET /configs/:key/versions，回滚 POST /configs/:key/rollback（敏感项后端拒绝）。
 */
const props = defineProps<{ items: ConfigItem[] }>()
const emit = defineEmits<{ saved: [key: string] }>()

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const drafts = reactive<Record<string, string>>({})
const boolDrafts = reactive<Record<string, boolean>>({})
const savingKey = ref('')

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
    title: `回滚 ${versionsTarget.value.key} 到 v${v.version}？`,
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
  <div class="grid divide-y">
    <div v-for="item in items" :key="item.key" class="grid gap-2 py-3.5 first:pt-1 last:pb-1 lg:grid-cols-[300px_1fr_auto] lg:items-start lg:gap-4">
      <div class="min-w-0">
        <p class="text-sm font-medium">
          {{ item.label }}<span v-if="item.required" class="ml-0.5 text-destructive">*</span>
          <Badge v-if="item.secret" variant="warning" class="ml-2">敏感 · 只写</Badge>
          <Badge v-if="item.source === 'db'" variant="success" class="ml-1.5">页面覆盖</Badge>
          <Badge v-else-if="item.source === 'env'" variant="secondary" class="ml-1.5">环境变量{{ item.env_name ? ` ${item.env_name}` : '' }}</Badge>
          <Badge v-else variant="outline" class="ml-1.5">默认值</Badge>
          <Badge v-if="item.restart_required" variant="warning" class="ml-1.5">改后需重启</Badge>
        </p>
        <p class="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
          {{ item.key }}<span v-if="item.env_name" class="text-muted-foreground/70"> · env {{ item.env_name }} 回落</span>
        </p>
        <p v-if="item.desc" class="mt-1 text-[12px] leading-relaxed text-muted-foreground">{{ item.desc }}</p>
        <p v-if="item.updated_at" class="mt-1 text-[11px] text-muted-foreground">
          v{{ item.version ?? 0 }} · {{ item.updated_by ?? '' }} · {{ fmtDate(item.updated_at) }}
        </p>
      </div>

      <div class="min-w-0">
        <div v-if="item.type === 'boolean'" class="flex items-center gap-2 pt-1">
          <Switch v-model="boolDrafts[item.key]" />
          <span class="text-sm">{{ boolDrafts[item.key] ? '开启' : '关闭' }}</span>
        </div>
        <Textarea
          v-else-if="item.type === 'json' || (item.secret && String(item.key).includes('private_key'))"
          v-model="drafts[item.key]"
          :rows="item.secret ? 4 : 3"
          class="font-mono text-[12.5px]"
          :placeholder="item.secret ? (item.configured ? `已配置（${item.value}），填入新值覆盖，留空不改` : '尚未配置，填入后加密保存') : ''"
        />
        <Input
          v-else
          v-model="drafts[item.key]"
          :type="item.type === 'number' ? 'number' : item.secret ? 'password' : 'text'"
          :placeholder="item.secret ? (item.configured ? `已配置（${item.value}），填入新值覆盖，留空不改` : '尚未配置，填入后加密保存') : ''"
          autocomplete="off"
        />
      </div>

      <div class="flex gap-1.5">
        <Button size="sm" :disabled="!isDirty(item) || savingKey === item.key" @click="save(item)">
          <Save />{{ savingKey === item.key ? '保存中…' : '保存' }}
        </Button>
        <Button variant="ghost" size="sm" title="版本历史" @click="openVersions(item)"><History /></Button>
      </div>
    </div>

    <Dialog v-model:open="versionsOpen" :title="`版本历史 · ${versionsTarget?.label ?? ''}`" :desc="versionsTarget?.key" class="max-w-xl">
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
