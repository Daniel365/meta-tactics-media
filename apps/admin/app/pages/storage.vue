<script setup lang="ts">
import { RefreshCw } from 'lucide-vue-next'
import { fmtDate, num } from '~/utils/format'

/**
 * 存储治理（边界项 6）：用量按工作台/类型盘点、配额配置、临时文件清理。
 * 清理只清临时/过期文件：先 dry-run 预览拿到 plan_token，再二次确认
 * （必填原因）执行；成片/封面/形象图/下载原片/数据库不在候选集。
 * 配额本批只做治理与超限标记，不拦截上传/生成。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const data = ref<any>(null)

async function load() {
  loading.value = true
  error.value = ''
  try {
    data.value = await api.get('/storage', { silent: true })
    syncQuotaForm()
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看存储治理（需要 storage:read）' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const GB = 1024 * 1024 * 1024
function fmtBytes(v: unknown): string {
  const n = Number(v) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < GB) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / GB).toFixed(2)} GB`
}
const bytesToGb = (v: unknown) => {
  const n = Number(v) || 0
  return n ? String(Math.round((n / GB) * 100) / 100) : ''
}
const gbToBytes = (v: string) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n * GB) : 0
}

const TYPE_LABELS: Record<string, string> = {
  video: '视频', image: '图片', audio: '音频', subtitle: '字幕',
  archive: '压缩包', database: '数据库', data: '文本数据', other: '其他',
}

/* 配额表单（GB 输入，0/空 = 不限） */
const quotaForm = reactive({ global: '', defaultWorkspace: '', retentionDays: '7' })
const wsQuota = reactive<Record<string, string>>({})
const quotaBusy = ref('')
function syncQuotaForm() {
  const q = data.value?.quotas
  if (!q) return
  quotaForm.global = bytesToGb(q.global_quota_bytes)
  quotaForm.defaultWorkspace = bytesToGb(q.default_workspace_quota_bytes)
  quotaForm.retentionDays = String(q.temp_retention_days ?? 7)
  for (const w of data.value?.by_workspace ?? []) {
    wsQuota[w.workspace_id] = bytesToGb(q.per_workspace?.[w.workspace_id])
  }
}
async function saveQuota(scope: string, quotaBytes: number, workspaceId?: string) {
  const reason = await confirm({
    title: '保存存储配额？',
    desc: '配额只做治理与超限标记，不会拦截上传或生成，也不会自动删除文件。',
    confirmText: '保存配额',
    requireReason: true,
    reasonLabel: '调整原因',
  })
  if (!reason) return
  quotaBusy.value = scope + (workspaceId ?? '')
  try {
    await api.put('/storage/quota', { scope, workspace_id: workspaceId, quota_bytes: quotaBytes, reason })
    toast.success('配额已保存')
    await load()
  } finally {
    quotaBusy.value = ''
  }
}

/* 清理：dry-run 预览 → 二次确认执行 */
const retentionDays = ref('7')
const dryRun = ref<any>(null)
const cleanupBusy = ref(false)
async function previewCleanup() {
  cleanupBusy.value = true
  try {
    dryRun.value = await api.post('/storage/cleanup/dry-run', {
      retention_days: Number(retentionDays.value) || undefined,
    })
    if (!dryRun.value.total_files) toast.success('没有可清理的临时/过期文件')
  } finally {
    cleanupBusy.value = false
  }
}
async function executeCleanup() {
  if (!dryRun.value?.plan_token || !dryRun.value.total_files) return
  const reason = await confirm({
    title: `清理 ${dryRun.value.total_files} 个临时文件（${fmtBytes(dryRun.value.total_bytes)}）？`,
    desc: '只删除预览清单里的临时/过期文件，不动成片、封面、形象图与下载原片。删除不可恢复，操作将记入审计日志。',
    confirmText: '确认清理',
    danger: true,
    requireReason: true,
    reasonLabel: '清理原因',
  })
  if (!reason) return
  cleanupBusy.value = true
  try {
    const res = await api.post('/storage/cleanup', {
      plan_token: dryRun.value.plan_token,
      retention_days: dryRun.value.retention_days,
      confirm: true,
      reason,
    })
    toast.success(`已清理 ${res.deleted_files} 个文件`, `释放 ${fmtBytes(res.deleted_bytes)}`)
    dryRun.value = null
    await load()
  } catch {
    // plan_token 失效等错误已由 api 层 toast；清掉旧预览，强制重新 dry-run
    dryRun.value = null
  } finally {
    cleanupBusy.value = false
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="存储治理" desc="文件用量按工作台与类型盘点、配额配置与临时文件清理">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <DataState :loading="loading" :error="error" :empty="false" @retry="load" />

    <template v-if="!loading && !error && data">
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="总占用" :value="fmtBytes(data.total_bytes)" :hint="`${num(data.total_files)} 个文件 · ${fmtDate(data.scanned_at)} 扫描`" />
        <StatCard
          label="全站配额"
          :value="data.global_quota_bytes ? fmtBytes(data.global_quota_bytes) : '不限'"
          :hint="data.global_over_quota ? '已超配额（仅标记，不拦截）' : '超限仅标记，不自动删文件'"
        />
        <StatCard label="未归属占用" :value="fmtBytes(data.unattributed_bytes)" hint="数据库、全局形象图与临时文件等" />
        <StatCard label="临时文件保留" :value="`${data.quotas.temp_retention_days} 天`" hint="超期残留才进清理候选" />
      </div>

      <div class="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>按类型</CardTitle></CardHeader>
          <CardContent class="p-0 pb-2">
            <Table>
              <TableHeader><TableRow><TableHead>目录</TableHead><TableHead class="text-right">文件</TableHead><TableHead class="text-right">占用</TableHead></TableRow></TableHeader>
              <TableBody>
                <TableRow v-for="c in data.by_category" :key="c.category">
                  <TableCell>
                    <p class="font-medium">{{ c.label }}</p>
                    <p class="font-mono text-[11px] text-muted-foreground">{{ c.category }}{{ c.workspace_scoped ? ' · 按工作台' : '' }}</p>
                  </TableCell>
                  <TableCell class="text-right">{{ num(c.files) }}</TableCell>
                  <TableCell class="text-right font-medium">{{ fmtBytes(c.bytes) }}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <div class="flex flex-wrap gap-1.5 px-4 pt-3">
              <Badge v-for="t in data.by_type" :key="t.type" variant="outline">
                {{ TYPE_LABELS[t.type] ?? t.type }} {{ fmtBytes(t.bytes) }}
              </Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>配额配置</CardTitle>
            <p class="text-[13px] text-muted-foreground">单位 GB，留空或 0 = 不限。配额只做治理标记，不拦截上传/生成。</p>
          </CardHeader>
          <CardContent class="grid gap-3">
            <div class="flex flex-wrap items-end gap-2">
              <div class="grid gap-1.5">
                <Label>全站配额（GB）</Label>
                <Input v-model="quotaForm.global" type="number" min="0" class="w-36" placeholder="不限" />
              </div>
              <Button size="sm" :disabled="quotaBusy === 'global'" @click="saveQuota('global', gbToBytes(quotaForm.global))">保存</Button>
              <div class="grid gap-1.5">
                <Label>工作台默认配额（GB）</Label>
                <Input v-model="quotaForm.defaultWorkspace" type="number" min="0" class="w-36" placeholder="不限" />
              </div>
              <Button size="sm" :disabled="quotaBusy === 'default_workspace'" @click="saveQuota('default_workspace', gbToBytes(quotaForm.defaultWorkspace))">保存</Button>
            </div>
            <div class="flex flex-wrap items-end gap-2 border-t border-border pt-3">
              <div class="grid gap-1.5">
                <Label>临时文件保留天数</Label>
                <Input v-model="quotaForm.retentionDays" type="number" min="1" max="365" class="w-36" />
              </div>
              <Button
                size="sm" variant="outline" :disabled="quotaBusy === 'temp_retention_days'"
                @click="saveQuota('temp_retention_days', Number(quotaForm.retentionDays) || 7)"
              >保存保留策略</Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>按工作台</CardTitle></CardHeader>
        <CardContent class="p-0 pb-2">
          <div v-if="!data.by_workspace.length" class="py-8 text-center text-sm text-muted-foreground">暂无工作台文件</div>
          <Table v-else>
            <TableHeader>
              <TableRow>
                <TableHead>工作台</TableHead><TableHead class="text-right">文件</TableHead>
                <TableHead class="text-right">占用</TableHead><TableHead>配额</TableHead><TableHead class="text-right">单独配额（GB）</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="w in data.by_workspace" :key="w.workspace_id">
                <TableCell class="max-w-72">
                  <p class="font-medium">{{ w.workspace_name }}</p>
                  <p class="font-mono text-[11px] text-muted-foreground">{{ w.workspace_id }}{{ w.known_workspace ? '' : ' · 工作台已不存在' }}</p>
                </TableCell>
                <TableCell class="text-right">{{ num(w.files) }}</TableCell>
                <TableCell class="text-right font-medium">{{ fmtBytes(w.bytes) }}</TableCell>
                <TableCell>
                  <Badge :variant="w.over_quota ? 'destructive' : 'secondary'">
                    {{ w.quota_bytes ? `${fmtBytes(w.quota_bytes)} · ${w.usage_percent}%` : '不限' }}
                  </Badge>
                  <span class="ml-1 text-[12px] text-muted-foreground">{{ w.quota_source === 'workspace' ? '单独设定' : '默认' }}</span>
                </TableCell>
                <TableCell class="text-right whitespace-nowrap">
                  <Input v-model="wsQuota[w.workspace_id]" type="number" min="0" class="mr-1 inline-flex w-24" placeholder="默认" />
                  <Button
                    size="sm" variant="ghost" :disabled="quotaBusy === 'workspace' + w.workspace_id"
                    @click="saveQuota('workspace', gbToBytes(wsQuota[w.workspace_id] ?? ''), w.workspace_id)"
                  >保存</Button>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>临时文件清理</CardTitle>
          <p class="text-[13px] text-muted-foreground">
            只清：{{ data.cleanup_policy.eligible.join('；') }}。
            永不清：{{ data.cleanup_policy.never.join('、') }}。先预览，再二次确认执行。
          </p>
        </CardHeader>
        <CardContent class="grid gap-3">
          <div class="flex flex-wrap items-end gap-2">
            <div class="grid gap-1.5">
              <Label>保留天数</Label>
              <Input v-model="retentionDays" type="number" min="1" max="365" class="w-28" />
            </div>
            <Button size="sm" variant="outline" :disabled="cleanupBusy" @click="previewCleanup">dry-run 预览</Button>
            <Button
              size="sm" variant="destructive" :disabled="cleanupBusy || !dryRun?.total_files"
              @click="executeCleanup"
            >执行清理{{ dryRun?.total_files ? `（${dryRun.total_files} 个 · ${fmtBytes(dryRun.total_bytes)}）` : '' }}</Button>
          </div>
          <template v-if="dryRun">
            <p class="text-[13px] text-muted-foreground">
              预览结果：{{ dryRun.total_files }} 个候选 · 共 {{ fmtBytes(dryRun.total_bytes) }} ·
              截止 {{ fmtDate(dryRun.cutoff) }} 前的临时文件{{ dryRun.candidates_truncated ? '（清单只显示前 200 个，执行按同一计划全量处理）' : '' }}
            </p>
            <Table v-if="dryRun.candidates.length">
              <TableHeader><TableRow><TableHead>文件</TableHead><TableHead>原因</TableHead><TableHead class="text-right">大小</TableHead><TableHead>修改时间</TableHead></TableRow></TableHeader>
              <TableBody>
                <TableRow v-for="c in dryRun.candidates" :key="c.rel">
                  <TableCell class="max-w-md truncate font-mono text-[12px]">{{ c.rel }}</TableCell>
                  <TableCell>{{ c.reason }}</TableCell>
                  <TableCell class="text-right">{{ fmtBytes(c.bytes) }}</TableCell>
                  <TableCell class="text-muted-foreground">{{ fmtDate(c.modified_at) }}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </template>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>最大文件</CardTitle></CardHeader>
        <CardContent class="p-0 pb-2">
          <Table>
            <TableHeader><TableRow><TableHead>文件</TableHead><TableHead>类型</TableHead><TableHead class="text-right">大小</TableHead><TableHead>修改时间</TableHead></TableRow></TableHeader>
            <TableBody>
              <TableRow v-for="f in data.largest_files" :key="f.rel">
                <TableCell class="max-w-md truncate font-mono text-[12px]">{{ f.rel }}</TableCell>
                <TableCell>{{ f.category }}</TableCell>
                <TableCell class="text-right font-medium">{{ fmtBytes(f.bytes) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(f.modified_at) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </template>
  </div>
</template>
