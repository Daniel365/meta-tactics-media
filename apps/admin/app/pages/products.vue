<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { boolLabel, fenToYuan, isTruthy, num, pick, toPaged, yuanToFen } from '~/utils/format'
import type { Row } from '~/types/admin'

const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])

async function load() {
  loading.value = true
  error.value = ''
  try {
    items.value = toPaged(await api.get('/products', { silent: true })).items
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看商品' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
onMounted(load)

/* 新建 / 编辑 */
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
    name: String(pick(row, ['name', 'label', 'title'])),
    type: String(pick(row, ['type', 'kind', 'category'], 'membership')),
    price_yuan: String((Number(pick(row, ['price_fen', 'amount_fen'], 0)) || 0) / 100),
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
  const payload: Row = {
    sku: form.sku.trim(),
    name: form.name.trim(),
    type: form.type,
    price_fen: yuanToFen(form.price_yuan),
    credits: Number(form.credits) || 0,
    days: Number(form.days) || 0,
    sort_order: Number(form.sort_order) || 0,
    description: form.description.trim(),
    enabled: form.enabled,
  }
  const ok = await confirm({
    title: editingSku.value ? `保存商品 ${editingSku.value}？` : `新建商品 ${payload.sku}？`,
    desc: `售价 ${fenToYuan(payload.price_fen)}，到账 ${payload.credits} 积分${payload.days ? `，会员 ${payload.days} 天` : ''}。`,
    confirmText: '确认保存',
  })
  if (!ok) return
  busy.value = true
  try {
    if (editingSku.value) await api.put(`/products/${encodeURIComponent(editingSku.value)}`, payload)
    else await api.post('/products', payload)
    toast.success('商品已保存')
    formOpen.value = false
    load()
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
  load()
}

/* 绑定权益模板（简化：多选权益 ID，逗号分隔亦可） */
const benefitsOpen = ref(false)
const benefitsTarget = ref<Row | null>(null)
const benefitOptions = ref<Row[]>([])
const selectedBenefits = ref<string[]>([])
const benefitsBusy = ref(false)
async function openBenefits(row: Row) {
  benefitsTarget.value = row
  selectedBenefits.value = (row.benefit_ids ?? row.benefits ?? []).map((b: any) => String(typeof b === 'object' ? b.id : b))
  benefitsOpen.value = true
  try {
    benefitOptions.value = toPaged(await api.get('/benefits', { silent: true })).items
  } catch {
    benefitOptions.value = []
  }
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
    load()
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
      <CardContent class="p-0 pb-2">
        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="暂无商品，点击右上角新建" @retry="load" />
        <Table v-if="!loading && !error && items.length">
          <TableHeader>
            <TableRow>
              <TableHead>SKU</TableHead><TableHead>名称</TableHead><TableHead>类型</TableHead>
              <TableHead>售价</TableHead><TableHead>到账积分</TableHead><TableHead>会员天数</TableHead>
              <TableHead>绑定权益</TableHead><TableHead>排序</TableHead><TableHead>状态</TableHead>
              <TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="p in items" :key="String(p.sku)">
              <TableCell class="font-mono text-[12px]">{{ p.sku }}</TableCell>
              <TableCell class="font-medium">{{ pick(p, ['name', 'label', 'title']) }}</TableCell>
              <TableCell>{{ pick(p, ['type', 'kind', 'category'], '—') }}</TableCell>
              <TableCell>{{ fenToYuan(pick(p, ['price_fen', 'amount_fen'])) }}</TableCell>
              <TableCell>{{ num(pick(p, ['credits', 'grant_credits'])) }}</TableCell>
              <TableCell>{{ num(pick(p, ['days', 'duration_days', 'valid_days'])) }}</TableCell>
              <TableCell class="text-muted-foreground">
                {{ (p.benefit_ids ?? p.benefits ?? []).length ? `${(p.benefit_ids ?? p.benefits).length} 项` : '—' }}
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
          <Select v-model="form.type" :options="[
            { value: 'membership', label: '会员套餐' },
            { value: 'credits', label: '积分充值包' },
            { value: 'addon', label: '增值包' },
          ]" />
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

    <Dialog v-model:open="benefitsOpen" :title="`绑定权益 · ${benefitsTarget?.sku ?? ''}`" desc="勾选该商品购买后发放的权益模板" class="max-w-md">
      <div v-if="!benefitOptions.length" class="py-4 text-center text-sm text-muted-foreground">
        暂无权益模板，请先到「权益模板」页新建。
      </div>
      <div v-else class="grid max-h-72 gap-1 overflow-y-auto">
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
          <Label :for="`benefit-${b.id}`" class="cursor-pointer font-medium">{{ pick(b, ['name', 'label', 'title'], String(b.id)) }}</Label>
          <span class="font-mono text-[11px] text-muted-foreground">{{ b.id }}</span>
          <StatusBadge :value="b.status ?? 'draft'" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="benefitsOpen = false">取消</Button>
        <Button :disabled="benefitsBusy" @click="submitBenefits">{{ benefitsBusy ? '保存中…' : `保存绑定（${selectedBenefits.length} 项）` }}</Button>
      </template>
    </Dialog>
  </div>
</template>
