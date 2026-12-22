<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { boolLabel, fmtDate, isTruthy, pick, shortId, toPaged } from '~/utils/format'
import { BENEFIT_TYPE_OPTIONS } from '~/utils/options'
import type { Row } from '~/types/admin'

/**
 * 权益模板：模板 CRUD + 版本发布/回滚 + 绑定矩阵简化版（模板 × 商品勾选）。
 * 权益内容以 JSON 编辑（折扣/发放规则等），发布生成新版本。
 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const products = ref<Row[]>([])

async function load() {
  loading.value = true
  error.value = ''
  try {
    // GET /benefits 返回 { types, templates, bindings }，模板在 templates 里
    const data = await api.get('/benefits', { silent: true })
    items.value = Array.isArray(data?.templates) ? data.templates : toPaged(data).items
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看权益模板' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
  // 绑定矩阵需要商品列表，失败不阻断主列表
  try {
    products.value = toPaged(await api.get('/products', { silent: true })).items
  } catch { products.value = [] }
}
onMounted(load)

/* 状态呈现：enabled + latest_version → 已停用 / 已发布 / 未发布 */
const isEnabled = (b: Row) => isTruthy(pick(b, ['enabled'], true))
const latestVersion = (b: Row): number | null => {
  const v = b.latest_version?.version ?? pick(b, ['current_version', 'version'], null)
  return v === null || v === undefined || v === '' ? null : Number(v)
}
function benefitStatus(b: Row): { label: string, variant: 'success' | 'warning' | 'secondary' } {
  if (!isEnabled(b)) return { label: '已停用', variant: 'secondary' }
  return latestVersion(b) ? { label: '已发布', variant: 'success' } : { label: '未发布', variant: 'warning' }
}
const boundSkus = (b: Row): string[] =>
  Array.isArray(b.bound_product_skus) ? b.bound_product_skus.map(String) : []

/* 新建 / 编辑 */
const formOpen = ref(false)
const editingId = ref<string | null>(null)
const busy = ref(false)
const form = reactive({ name: '', code: '', type: 'discount', description: '', enabled: true, content: '{\n  "discount_rate": 0.5,\n  "grant_credits": 0\n}' })
function openCreate() {
  editingId.value = null
  Object.assign(form, { name: '', code: '', type: 'discount', description: '', enabled: true, content: '{\n  "discount_rate": 0.5,\n  "grant_credits": 0\n}' })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingId.value = String(row.id)
  // 后端模板配置字段是 config（对象），优先回填它
  const content = pick(row, ['config', 'content', 'rules', 'payload'], {})
  Object.assign(form, {
    name: String(pick(row, ['name', 'label', 'title'])),
    code: String(pick(row, ['code', 'key'])),
    type: String(pick(row, ['type'], 'discount')),
    description: String(pick(row, ['description', 'desc'])),
    enabled: isEnabled(row),
    content: typeof content === 'string' ? content : JSON.stringify(content, null, 2),
  })
  formOpen.value = true
}
async function submitForm() {
  if (!form.name.trim()) { toast.error('模板名称必填'); return }
  if (!editingId.value && !form.code.trim()) { toast.error('新建模板编码必填（小写字母开头）'); return }
  let config: unknown
  try {
    config = JSON.parse(form.content || '{}')
  } catch {
    toast.error('权益配置不是合法 JSON')
    return
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) { toast.error('权益配置必须是 JSON 对象'); return }
  const payload: Row = {
    name: form.name.trim(),
    type: form.type,
    description: form.description.trim(),
    enabled: form.enabled,
    config,
  }
  // code 是稳定标识，后端不允许改名：仅新建时提交
  if (!editingId.value) payload.code = form.code.trim()
  const ok = await confirm({
    title: editingId.value ? '保存权益模板？' : '新建权益模板？',
    desc: '保存只更新草稿内容，需点击「发布」才生成新版本并对后续发放生效。',
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    if (editingId.value) await api.put(`/benefits/${encodeURIComponent(editingId.value)}`, payload)
    else await api.post('/benefits', payload)
    toast.success('模板已保存（草稿）')
    formOpen.value = false
    await load()
  } finally {
    busy.value = false
  }
}

async function publish(row: Row) {
  const ok = await confirm({
    title: `发布权益模板「${pick(row, ['name', 'id'])}」？`,
    desc: '将以当前内容生成新版本。策略 follow_discount_lock_grant：折扣类跟随新版本、发放类锁定购买时版本。',
    confirmText: '确认发布',
  })
  if (!ok) return
  const res = await api.post(`/benefits/${encodeURIComponent(row.id)}/publish`, {})
  toast.success('已发布', res?.version ? `新版本 v${res.version}` : undefined)
  await load()
}

/* 版本历史 / 回滚 */
const versionsOpen = ref(false)
const versionsTarget = ref<Row | null>(null)
const versions = ref<Row[]>([])
const versionsLoading = ref(false)
async function openVersions(row: Row) {
  versionsTarget.value = row
  versionsOpen.value = true
  versionsLoading.value = true
  try {
    const data = await api.get(`/benefits/${encodeURIComponent(row.id)}/versions`)
    versions.value = toPaged(data).items.length ? toPaged(data).items : (data?.versions ?? [])
  } catch {
    versions.value = []
  } finally {
    versionsLoading.value = false
  }
}
async function rollback(v: Row) {
  if (!versionsTarget.value) return
  const version = pick(v, ['version', 'id'])
  const reason = await confirm({
    title: `回滚到版本 v${version}？`,
    desc: '回滚会以该版本内容生成一个新版本并发布，不改历史记录。',
    confirmText: '确认回滚',
    requireReason: true,
    reasonLabel: '回滚原因',
  })
  if (!reason) return
  await api.post(`/benefits/${encodeURIComponent(versionsTarget.value.id)}/rollback`, { version, reason })
  toast.success(`已回滚到 v${version} 内容`)
  versionsOpen.value = false
  await load()
}

/* 绑定矩阵（简化版）：行=权益模板，列=商品，勾选即绑定 */
const matrixBusy = ref('')
function isBound(benefit: Row, product: Row): boolean {
  const ids = (product.benefit_ids ?? product.benefits ?? []).map((b: any) => String(typeof b === 'object' ? b.id : b))
  return ids.includes(String(benefit.id))
}
async function toggleMatrix(benefit: Row, product: Row) {
  const ids = (product.benefit_ids ?? product.benefits ?? []).map((b: any) => String(typeof b === 'object' ? b.id : b))
  const next = ids.includes(String(benefit.id)) ? ids.filter((x: string) => x !== String(benefit.id)) : [...ids, String(benefit.id)]
  matrixBusy.value = `${benefit.id}:${product.sku}`
  try {
    await api.put(`/products/${encodeURIComponent(product.sku)}/benefits`, { benefit_ids: next })
    product.benefit_ids = next
    // 同步模板行的 bound_product_skus，让「绑定商品数」即时更新
    const bound = boundSkus(benefit)
    benefit.bound_product_skus = next.includes(String(benefit.id))
      ? [...new Set([...bound, String(product.sku)])]
      : bound.filter((sku) => sku !== String(product.sku))
    toast.success('绑定已更新', `${product.sku} ↔ ${pick(benefit, ['name', 'id'])}`)
  } finally {
    matrixBusy.value = ''
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="权益模板" desc="会员权益定义、版本发布与商品绑定；发布后对后续发放生效">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新建模板</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无权益模板" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>模板</TableHead><TableHead>编码</TableHead><TableHead>类型</TableHead><TableHead>状态</TableHead>
              <TableHead>当前版本</TableHead><TableHead>绑定商品数</TableHead><TableHead>更新时间</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="b in items" :key="String(b.id)">
              <TableCell>
                <p class="font-medium">{{ pick(b, ['name', 'label', 'title'], '—') }}</p>
                <p class="max-w-64 truncate text-[12px] text-muted-foreground">{{ pick(b, ['description', 'desc'], shortId(b.id, 16)) }}</p>
              </TableCell>
              <TableCell class="font-mono text-[12px]">{{ pick(b, ['code', 'key'], '—') }}</TableCell>
              <TableCell><OptionLabel :options="BENEFIT_TYPE_OPTIONS" :value="b.type" badge /></TableCell>
              <TableCell><Badge :variant="benefitStatus(b).variant">{{ benefitStatus(b).label }}</Badge></TableCell>
              <TableCell>
                <template v-if="latestVersion(b)">
                  v{{ latestVersion(b) }}
                  <span v-if="b.latest_version?.published_at" class="block text-[11px] text-muted-foreground">{{ fmtDate(b.latest_version.published_at) }}</span>
                </template>
                <span v-else class="text-muted-foreground">未发布</span>
              </TableCell>
              <TableCell :title="boundSkus(b).join('、') || undefined">{{ boundSkus(b).length }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(b.updated_at ?? b.created_at) }}</TableCell>
              <TableCell>
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" @click="openEdit(b)">编辑</Button>
                  <Button variant="ghost" size="sm" @click="publish(b)">发布</Button>
                  <Button variant="ghost" size="sm" @click="openVersions(b)">版本</Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Card v-if="items.length && products.length">
      <CardHeader>
        <CardTitle>绑定矩阵（简化版）</CardTitle>
        <p class="text-[13px] text-muted-foreground">勾选即把权益模板绑定到商品，取消勾选即解绑，立即保存。</p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>权益模板 \ 商品</TableHead>
              <TableHead v-for="p in products" :key="String(p.sku)" class="text-center">
                {{ pick(p, ['label', 'name'], String(p.sku)) }}
                <span class="block font-mono text-[10px] font-normal">{{ p.sku }}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="b in items" :key="String(b.id)">
              <TableCell class="font-medium">{{ pick(b, ['name', 'label'], String(b.id)) }}</TableCell>
              <TableCell v-for="p in products" :key="String(p.sku)" class="text-center">
                <Checkbox
                  :model-value="isBound(b, p)"
                  :disabled="matrixBusy === `${b.id}:${p.sku}`"
                  :aria-label="`${pick(b, ['name', 'label'], String(b.id))} 绑定到 ${pick(p, ['label', 'name'], String(p.sku))}`"
                  @update:model-value="toggleMatrix(b, p)"
                />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="formOpen" :title="editingId ? '编辑权益模板' : '新建权益模板'" desc="保存为草稿，发布后生成新版本" class="max-w-xl">
      <div class="grid gap-4">
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>模板名称</Label>
            <Input v-model="form.name" placeholder="如 会员五折写稿" />
          </div>
          <div class="grid gap-2">
            <Label required>编码{{ editingId ? '（不可改）' : '' }}</Label>
            <Input v-model="form.code" :disabled="!!editingId" placeholder="如 member_discount" />
          </div>
          <div class="grid gap-2">
            <Label>类型</Label>
            <Select v-model="form.type" :options="BENEFIT_TYPE_OPTIONS" />
          </div>
          <div class="flex items-center gap-2 pt-6">
            <Switch v-model="form.enabled" />
            <span class="text-sm">启用（{{ boolLabel(form.enabled) }}）</span>
          </div>
        </div>
        <div class="grid gap-2">
          <Label>描述</Label>
          <Input v-model="form.description" placeholder="权益说明" />
        </div>
        <div class="grid gap-2">
          <Label required>权益配置 config（JSON）</Label>
          <Textarea v-model="form.content" :rows="8" class="font-mono text-[12.5px]" />
          <p class="text-[12px] text-muted-foreground">字段以实际权益引擎为准，如 discount_rate（折扣）、grant_credits（发放积分）等。</p>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitForm">{{ busy ? '保存中…' : '保存草稿' }}</Button>
      </template>
    </Dialog>

    <Dialog v-model:open="versionsOpen" :title="`版本历史 · ${pick(versionsTarget ?? {}, ['name', 'id'])}`" class="max-w-xl">
      <p v-if="versionsLoading" class="text-sm text-muted-foreground">加载中…</p>
      <div v-else-if="!versions.length" class="py-6 text-center text-sm text-muted-foreground">暂无已发布版本</div>
      <Table v-else>
        <TableHeader>
          <TableRow><TableHead>版本</TableHead><TableHead>发布人</TableHead><TableHead>发布时间</TableHead><TableHead>备注</TableHead><TableHead class="text-right">操作</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in versions" :key="String(v.id ?? v.version)">
            <TableCell class="font-medium">v{{ pick(v, ['version', 'id']) }}</TableCell>
            <TableCell>{{ pick(v, ['published_by', 'created_by', 'updated_by'], '—') }}</TableCell>
            <TableCell class="text-muted-foreground">{{ fmtDate(v.published_at ?? v.created_at) }}</TableCell>
            <TableCell class="max-w-48 truncate text-muted-foreground">{{ pick(v, ['reason', 'note', 'remark'], '—') }}</TableCell>
            <TableCell class="text-right">
              <Button variant="ghost" size="sm" @click="rollback(v)">回滚到此版</Button>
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
