<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { boolLabel, fenToYuan, isTruthy, num, pick, toPaged, yuanToFen } from '~/utils/format'
import { BENEFIT_TYPE_OPTIONS, PRODUCT_TYPE_OPTIONS } from '~/utils/options'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
/** 权益模板（GET /benefits 返回 { types, templates, bindings }），用于把 benefit_ids 映射成名称 */
const benefitTemplates = ref<Row[]>([])
const benefitsError = ref('')

async function fetchBenefitTemplates(): Promise<Row[]> {
  const data = await api.get('/benefits', { silent: true })
  const templates = Array.isArray(data?.templates) ? data.templates : toPaged(data).items
  benefitTemplates.value = templates
  benefitsError.value = ''
  return templates
}

async function load() {
  loading.value = true
  error.value = ''
  // 商品与权益模板同时拉：模板失败不阻断商品列表，只影响绑定权益名称展示
  const [productsRes, benefitsRes] = await Promise.allSettled([
    api.get('/products', { silent: true }),
    fetchBenefitTemplates(),
  ])
  if (productsRes.status === 'fulfilled') {
    items.value = toPaged(productsRes.value).items
    if (kindFilter.value !== 'all' && !items.value.some((p) => productKind(p) === kindFilter.value)) {
      kindFilter.value = 'all'
    }
  } else {
    const e: any = productsRes.reason
    error.value = e?.status === 403 ? '无权限查看商品' : (e?.message ?? '加载失败')
  }
  if (benefitsRes.status === 'rejected') {
    const e: any = benefitsRes.reason
    benefitsError.value = e?.status === 403 ? '无权限查看权益模板' : (e?.message ?? '权益模板加载失败')
  }
  loading.value = false
}
onMounted(load)

/* 类型筛选 Tabs：只列实际存在的类型，未知 kind 保留（label 回退原值） */
const productKind = (p: Row) => String(pick(p, ['kind', 'type', 'category'], ''))
const kindFilter = ref('all')
const kindCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const p of items.value) counts.set(productKind(p), (counts.get(productKind(p)) ?? 0) + 1)
  return counts
})
const kindTabs = computed(() => {
  const known = PRODUCT_TYPE_OPTIONS.filter((o) => kindCounts.value.has(o.value))
  const unknown = [...kindCounts.value.keys()]
    .filter((k) => k && !PRODUCT_TYPE_OPTIONS.some((o) => o.value === k))
    .map((k) => ({ label: k, value: k }))
  return [{ label: '全部', value: 'all' }, ...known, ...unknown]
})
const filteredItems = computed(() =>
  kindFilter.value === 'all' ? items.value : items.value.filter((p) => productKind(p) === kindFilter.value),
)

/* 绑定权益名称：benefit_ids → 模板名称（id / code 都建索引，兼容两种引用） */
const benefitNameById = computed(() => {
  const map = new Map<string, string>()
  for (const b of benefitTemplates.value) {
    const name = String(pick(b, ['name', 'label', 'title'], String(b.code ?? b.id ?? '')))
    if (b.id !== undefined && b.id !== null) map.set(String(b.id), name)
    if (b.code) map.set(String(b.code), name)
  }
  return map
})
function benefitIdsOf(p: Row): string[] {
  const raw = p.benefit_ids ?? p.benefits ?? []
  return Array.isArray(raw) ? raw.map((b: any) => String(typeof b === 'object' && b !== null ? b.id : b)) : []
}
function benefitNamesOf(p: Row): string[] {
  return benefitIdsOf(p).map((id) => benefitNameById.value.get(id) ?? id)
}
/** 列表展示：最多 3 个名称，超过标注共 N 项；title 里放全部 */
function benefitSummary(p: Row): string {
  const names = benefitNamesOf(p)
  if (!names.length) return '—'
  return names.length <= 3 ? names.join('、') : `${names.slice(0, 3).join('、')}（共 ${names.length} 项）`
}

/* 新建 / 编辑（表单内部字段名与后端 kind/label/amount_fen 在 submit 时对齐） */
const formOpen = ref(false)
const editingSku = ref<string | null>(null)
const busy = ref(false)
const form = reactive({
  sku: '', name: '', type: 'membership', price_yuan: '', credits: '', days: '',
  sort_order: '0', description: '', enabled: true,
})
function openCreate() {
  editingSku.value = null
  Object.assign(form, { sku: '', name: '', type: 'membership', price_yuan: '', credits: '', days: '', sort_order: '0', description: '', enabled: true })
  formOpen.value = true
}
function openEdit(row: Row) {
  editingSku.value = String(row.sku)
  Object.assign(form, {
    sku: String(row.sku ?? ''),
    name: String(pick(row, ['label', 'name', 'title'])),
    type: String(pick(row, ['kind', 'type', 'category'], 'membership')),
    price_yuan: String((Number(pick(row, ['amount_fen', 'price_fen'], 0)) || 0) / 100),
    credits: String(pick(row, ['credits', 'grant_credits'], '')),
    days: String(pick(row, ['days', 'duration_days', 'valid_days'], '')),
    sort_order: String(row.sort_order ?? 0),
    description: String(pick(row, ['description', 'desc'])),
    enabled: isTruthy(pick(row, ['enabled', 'active'], true)),
  })
  formOpen.value = true
}
async function submitForm() {
  if (!form.sku.trim() || !form.name.trim()) { toast.error('SKU 与名称必填'); return }
  // 后端 kind 只接受 membership / credits（addon 等历史类型需先改选）
  if (!PRODUCT_TYPE_OPTIONS.slice(0, 2).some((o) => o.value === form.type)) {
    toast.error('请选择商品类型（会员套餐 / 积分充值包）')
    return
  }
  const payload: Row = {
    sku: form.sku.trim(),
    kind: form.type,
    label: form.name.trim(),
    amount_fen: yuanToFen(form.price_yuan),
    credits: Number(form.credits) || 0,
    days: Number(form.days) || 0,
    sort_order: Number(form.sort_order) || 0,
    description: form.description.trim(),
    enabled: form.enabled,
  }
  const ok = await confirm({
    title: editingSku.value ? `保存商品 ${editingSku.value}？` : `新建商品 ${payload.sku}？`,
    desc: `售价 ${fenToYuan(payload.amount_fen)}，到账 ${payload.credits} 积分${payload.days ? `，会员 ${payload.days} 天` : ''}。`,
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    if (editingSku.value) await api.put(`/products/${encodeURIComponent(editingSku.value)}`, payload)
    else await api.post('/products', payload)
    toast.success('商品已保存')
    formOpen.value = false
    await load()
  } finally {
    busy.value = false
  }
}

async function toggle(row: Row) {
  const enabled = isTruthy(pick(row, ['enabled', 'active'], true))
  const ok = await confirm({
    title: enabled ? `下架商品 ${row.sku}？` : `上架商品 ${row.sku}？`,
    desc: enabled ? '下架后前台收银台不再展示该商品，已购用户不受影响。' : '上架后前台收银台可购买该商品。',
    confirmText: enabled ? '确认下架' : '确认上架',
    danger: enabled,
  })
  if (!ok) return
  await api.post(`/products/${encodeURIComponent(row.sku)}/toggle`, { enabled: !enabled })
  toast.success(enabled ? '已下架' : '已上架')
  await load()
}

/* 绑定权益模板：勾选模板 id，保存到 PUT /products/:sku/benefits */
const benefitsOpen = ref(false)
const benefitsTarget = ref<Row | null>(null)
const selectedBenefits = ref<string[]>([])
const benefitsBusy = ref(false)
const benefitsLoading = ref(false)
const benefitsLoadError = ref('')
const benefitOptions = computed(() => benefitTemplates.value)
/** 已选里不在模板列表中的 id（模板被删/未加载到），保存时后端会校验报错，先提示 */
const orphanSelected = computed(() =>
  benefitsLoading.value || benefitsLoadError.value
    ? []
    : selectedBenefits.value.filter((id) => !benefitOptions.value.some((b) => String(b.id) === id)),
)
async function loadBenefitOptions() {
  benefitsLoading.value = true
  benefitsLoadError.value = ''
  try {
    await fetchBenefitTemplates()
  } catch (e: any) {
    benefitsLoadError.value = e?.status === 403 ? '无权限查看权益模板' : (e?.message ?? '权益模板加载失败')
  } finally {
    benefitsLoading.value = false
  }
}
async function openBenefits(row: Row) {
  benefitsTarget.value = row
  selectedBenefits.value = benefitIdsOf(row)
  benefitsOpen.value = true
  await loadBenefitOptions()
}
function toggleBenefit(id: string) {
  selectedBenefits.value = selectedBenefits.value.includes(id)
    ? selectedBenefits.value.filter((x) => x !== id)
    : [...selectedBenefits.value, id]
}
async function submitBenefits() {
  if (!benefitsTarget.value) return
  benefitsBusy.value = true
  try {
    await api.put(`/products/${encodeURIComponent(benefitsTarget.value.sku)}/benefits`, { benefit_ids: selectedBenefits.value })
    toast.success('权益绑定已保存')
    benefitsOpen.value = false
    await load()
  } finally {
    benefitsBusy.value = false
  }
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="商品套餐" desc="会员套餐与积分充值包，价格以元录入、后端以分存储">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
        <Button size="sm" @click="openCreate"><Plus />新建商品</Button>
      </template>
    </PageHeader>

    <Card>
      <CardHeader v-if="items.length" class="pb-3">
        <Tabs v-model="kindFilter">
          <TabsList class="flex-wrap">
            <TabsTrigger v-for="t in kindTabs" :key="t.value" :value="t.value">
              {{ t.label }}
              <span class="text-[11px] text-muted-foreground">{{ t.value === 'all' ? items.length : (kindCounts.get(t.value) ?? 0) }}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <p v-if="benefitsError" class="text-[12px] text-muted-foreground">
          权益模板加载失败（{{ benefitsError }}），绑定权益列暂以 ID 展示。
        </p>
      </CardHeader>
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无商品，点击右上角新建" @retry="load" />
        <div v-if="!loading && !error && items.length && !filteredItems.length" class="py-8 text-center text-sm text-muted-foreground">
          当前类型下暂无商品
        </div>
        <Table v-if="!loading && !error && filteredItems.length">
          <TableHeader>
            <TableRow>
              <TableHead>SKU</TableHead><TableHead>名称</TableHead><TableHead>类型</TableHead>
              <TableHead>售价</TableHead><TableHead>到账积分</TableHead><TableHead>会员天数</TableHead>
              <TableHead>绑定权益</TableHead><TableHead>排序</TableHead><TableHead>状态</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in filteredItems" :key="String(p.sku)">
              <TableCell class="font-mono text-[12px]">{{ p.sku }}</TableCell>
              <TableCell class="font-medium">{{ pick(p, ['label', 'name', 'title']) }}</TableCell>
              <TableCell><OptionLabel :options="PRODUCT_TYPE_OPTIONS" :value="productKind(p)" badge /></TableCell>
              <TableCell>{{ fenToYuan(pick(p, ['amount_fen', 'price_fen'])) }}</TableCell>
              <TableCell>{{ num(pick(p, ['credits', 'grant_credits'])) }}</TableCell>
              <TableCell>{{ num(pick(p, ['days', 'duration_days', 'valid_days'])) }}</TableCell>
              <TableCell
                class="max-w-72 truncate text-muted-foreground"
                :title="benefitNamesOf(p).join('、') || undefined"
              >
                {{ benefitSummary(p) }}
              </TableCell>
              <TableCell>{{ p.sort_order ?? 0 }}</TableCell>
              <TableCell>
                <Badge :variant="isTruthy(pick(p, ['enabled', 'active'], true)) ? 'success' : 'secondary'">
                  {{ isTruthy(pick(p, ['enabled', 'active'], true)) ? '上架中' : '已下架' }}
                </Badge>
              </TableCell>
              <TableCell>
                <div class="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" @click="openEdit(p)">编辑</Button>
                  <Button variant="ghost" size="sm" @click="openBenefits(p)">绑权益</Button>
                  <Button variant="ghost" size="sm" @click="toggle(p)">
                    {{ isTruthy(pick(p, ['enabled', 'active'], true)) ? '下架' : '上架' }}
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <Dialog v-model:open="formOpen" :title="editingSku ? `编辑商品 ${editingSku}` : '新建商品'" class="max-w-xl">
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="grid gap-2">
          <Label required>SKU</Label>
          <Input v-model="form.sku" :disabled="!!editingSku" placeholder="如 member_monthly" />
        </div>
        <div class="grid gap-2">
          <Label required>名称</Label>
          <Input v-model="form.name" placeholder="如 月度创作会员" />
        </div>
        <div class="grid gap-2">
          <Label>类型</Label>
          <Select v-model="form.type" :options="PRODUCT_TYPE_OPTIONS.slice(0, 2)" />
        </div>
        <div class="grid gap-2">
          <Label required>售价（元）</Label>
          <Input v-model="form.price_yuan" type="number" placeholder="如 29.9" />
        </div>
        <div class="grid gap-2">
          <Label>到账积分</Label>
          <Input v-model="form.credits" type="number" placeholder="如 300" />
        </div>
        <div class="grid gap-2">
          <Label>会员天数</Label>
          <Input v-model="form.days" type="number" placeholder="积分包填 0" />
        </div>
        <div class="grid gap-2">
          <Label>排序（越小越靠前）</Label>
          <Input v-model="form.sort_order" type="number" />
        </div>
        <div class="flex items-center gap-2 pt-6">
          <Switch v-model="form.enabled" />
          <span class="text-sm">上架（{{ boolLabel(form.enabled) }}）</span>
        </div>
        <div class="grid gap-2 sm:col-span-2">
          <Label>描述</Label>
          <Textarea v-model="form.description" placeholder="前台收银台展示的卖点文案" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="formOpen = false">取消</Button>
        <Button :disabled="busy" @click="submitForm">{{ busy ? '保存中…' : '保存' }}</Button>
      </template>
    </Dialog>

    <Dialog v-model:open="benefitsOpen" :title="`绑定权益 · ${benefitsTarget?.sku ?? ''}`" desc="勾选该商品购买后发放的权益模板" class="max-w-lg">
      <div v-if="benefitsLoading" class="py-6 text-center text-sm text-muted-foreground">
        权益模板加载中…
      </div>
      <div v-else-if="benefitsLoadError && !benefitOptions.length" class="grid justify-items-center gap-3 py-6 text-center">
        <p class="text-sm text-muted-foreground">权益模板加载失败：{{ benefitsLoadError }}</p>
        <Button variant="outline" size="sm" @click="loadBenefitOptions"><RefreshCw />重试</Button>
      </div>
      <div v-else-if="!benefitOptions.length" class="py-6 text-center text-sm text-muted-foreground">
        暂无权益模板，请先到「权益模板」页新建。
      </div>
      <div v-else class="grid gap-2">
        <div class="flex items-center justify-between text-[13px] text-muted-foreground">
          <span>已选 {{ selectedBenefits.length }} / 共 {{ benefitOptions.length }} 项</span>
          <span v-if="benefitsLoadError">刷新失败：{{ benefitsLoadError }}（以下为上次加载结果）</span>
        </div>
        <p v-if="orphanSelected.length" class="text-[12px] text-muted-foreground">
          另有 {{ orphanSelected.length }} 项已绑定权益不在模板列表中（{{ orphanSelected.join('、') }}），保存时后端会校验。
        </p>
        <div class="grid max-h-80 gap-1 overflow-y-auto">
          <div
            v-for="b in benefitOptions"
            :key="String(b.id)"
            class="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-muted"
          >
            <Checkbox
              :id="`benefit-${b.id}`"
              :model-value="selectedBenefits.includes(String(b.id))"
              @update:model-value="toggleBenefit(String(b.id))"
            />
            <div class="min-w-0 flex-1">
              <Label :for="`benefit-${b.id}`" class="cursor-pointer font-medium">{{ pick(b, ['name', 'label', 'title'], String(b.id)) }}</Label>
              <p class="truncate font-mono text-[11px] text-muted-foreground">{{ b.code ?? b.id }}</p>
            </div>
            <OptionLabel :options="BENEFIT_TYPE_OPTIONS" :value="b.type" badge />
            <Badge :variant="isTruthy(pick(b, ['enabled'], true)) ? 'success' : 'secondary'">
              {{ isTruthy(pick(b, ['enabled'], true)) ? '已启用' : '已停用' }}
            </Badge>
          </div>
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="benefitsOpen = false">取消</Button>
        <Button
          :disabled="benefitsBusy || benefitsLoading || (!!benefitsLoadError && !benefitOptions.length)"
          @click="submitBenefits"
        >
          {{ benefitsBusy ? '保存中…' : `保存绑定（已选 ${selectedBenefits.length} 项）` }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>
