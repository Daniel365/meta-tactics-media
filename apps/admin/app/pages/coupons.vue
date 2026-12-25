<script setup lang="ts">
import { Plus, RefreshCw } from 'lucide-vue-next'
import { fmtDate, num, pick, queryString, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

/** 兑换码：批次（生成/禁用）+ 码明细 */
const api = useAdminApi()
const toast = useToast()
const { confirm } = useConfirm()

const route = useRoute()
const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const tab = ref<'batches' | 'codes'>(q.value ? 'codes' : 'batches')

const bLoading = ref(true)
const bError = ref('')
const batches = ref<Row[]>([])
async function loadBatches() {
  bLoading.value = true
  bError.value = ''
  try {
    batches.value = toPaged(await api.get('/coupons/batches', { silent: true })).items
  } catch (e: any) {
    bError.value = e?.status === 403 ? '无权限查看兑换码批次' : (e?.message ?? '加载失败')
  } finally {
    bLoading.value = false
  }
}

const cPage = ref(1)
const cPageSize = ref(20)
const cLoading = ref(true)
const cError = ref('')
const codes = ref<Row[]>([])
const cTotal = ref(0)
const cStatus = ref('')
async function loadCodes() {
  cLoading.value = true
  cError.value = ''
  try {
    const data = await api.get(`/coupons${queryString({ status: cStatus.value, q: q.value, page: cPage.value, page_size: cPageSize.value })}`, { silent: true })
    const paged = toPaged(data, cPage.value, cPageSize.value)
    codes.value = paged.items
    cTotal.value = paged.total
  } catch (e: any) {
    cError.value = e?.status === 403 ? '无权限查看兑换码' : (e?.message ?? '加载失败')
  } finally {
    cLoading.value = false
  }
}
function searchCodes() { if (cPage.value === 1) loadCodes(); else cPage.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 loadCodes */
watch([cPage, cPageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { cPage.value = 1; return }
  loadCodes()
})
watch(() => route.query.q, (v) => { q.value = typeof v === 'string' ? v : ''; tab.value = 'codes'; searchCodes() })
onMounted(() => { loadBatches(); loadCodes() })

/* 生成批次 */
const createOpen = ref(false)
const createBusy = ref(false)
const form = reactive({
  name: '', type: 'credits', credits: '300', days: '', count: '100',
  prefix: '', expires_at: '',
})
async function submitCreate() {
  const count = Number(form.count)
  if (!form.name.trim()) { toast.error('批次名称必填'); return }
  if (!Number.isInteger(count) || count <= 0 || count > 10000) { toast.error('生成数量须为 1~10000 的整数'); return }
  const ok = await confirm({
    title: `生成 ${count} 个兑换码？`,
    desc: `批次「${form.name.trim()}」：${form.type === 'credits' ? `每码 ${form.credits || 0} 积分` : `每码会员 ${form.days || 0} 天`}。`,
    confirmText: '确认生成',
  })
  if (!ok) return
  createBusy.value = true
  try {
    await api.post('/coupons/batches', {
      name: form.name.trim(),
      type: form.type,
      credits: form.type === 'credits' ? Number(form.credits) || 0 : undefined,
      days: form.type === 'membership' ? Number(form.days) || 0 : undefined,
      count,
      prefix: form.prefix.trim() || undefined,
      expires_at: form.expires_at || undefined,
    })
    toast.success('兑换码批次已生成')
    createOpen.value = false
    loadBatches()
    loadCodes()
  } finally {
    createBusy.value = false
  }
}

async function disableBatch(row: Row) {
  const reason = await confirm({
    title: `禁用批次「${pick(row, ['name', 'id'])}」？`,
    desc: '禁用后该批次未使用的兑换码将不可兑换，已兑换的不受影响。',
    confirmText: '确认禁用',
    danger: true,
    requireReason: true,
    reasonLabel: '禁用原因',
  })
  if (!reason) return
  await api.post(`/coupons/batches/${encodeURIComponent(row.id)}/disable`, { reason })
  toast.success('批次已禁用')
  loadBatches()
  loadCodes()
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="兑换码" desc="积分 / 会员兑换码批次生成与核销查询">
      <template #actions>
        <Button variant="outline" size="sm" @click="loadBatches(); loadCodes()"><RefreshCw />刷新</Button>
        <Button size="sm" @click="createOpen = true"><Plus />生成批次</Button>
      </template>
    </PageHeader>

    <Tabs v-model="tab" class="grid gap-5">
      <TabsList class="sm:w-fit">
        <TabsTrigger value="batches">批次</TabsTrigger>
        <TabsTrigger value="codes">码明细</TabsTrigger>
      </TabsList>

    <TabsContent value="batches" class="mt-0">
    <Card>
      <CardContent class="p-0 pb-2">
        <DataState :loading="bLoading" :error="bError" :empty="!bLoading && !bError && !batches.length" empty-text="暂无兑换码批次" @retry="loadBatches" />
        <Table v-if="!bLoading && !bError && batches.length">
          <TableHeader>
            <TableRow>
              <TableHead>批次</TableHead><TableHead>类型</TableHead><TableHead>面额</TableHead>
              <TableHead>总数 / 已用</TableHead><TableHead>过期时间</TableHead><TableHead>状态</TableHead>
              <TableHead>创建时间</TableHead><TableHead class="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="b in batches" :key="String(b.id)">
              <TableCell>
                <p class="font-medium">{{ pick(b, ['name', 'label'], '—') }}</p>
                <p class="font-mono text-[11px] text-muted-foreground">{{ b.id }}</p>
              </TableCell>
              <TableCell>{{ pick(b, ['type', 'kind']) === 'membership' ? '会员天数' : '积分' }}</TableCell>
              <TableCell>
                {{ pick(b, ['type', 'kind']) === 'membership'
                  ? `${num(pick(b, ['days', 'member_days']))} 天`
                  : `${num(pick(b, ['credits', 'amount']))} 积分` }}
              </TableCell>
              <TableCell>{{ num(pick(b, ['total', 'count'])) }} / {{ num(pick(b, ['used', 'used_count', 'redeemed'])) }}</TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(pick(b, ['expires_at', 'expire_at'])) }}</TableCell>
              <TableCell><StatusBadge :value="b.status ?? 'active'" /></TableCell>
              <TableCell class="text-muted-foreground">{{ fmtDate(b.created_at) }}</TableCell>
              <TableCell class="text-right">
                <Button v-if="!['disabled', 'inactive'].includes(String(b.status))" variant="ghost" size="sm" class="text-destructive" @click="disableBatch(b)">
                  禁用批次
                </Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    </TabsContent>

    <TabsContent value="codes" class="mt-0">
    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="searchCodes">
          <SearchBox v-model="q" class="w-52" placeholder="兑换码码值" @clear="searchCodes" />
          <Select v-model="cStatus" class="w-36" :options="[
            { value: '', label: '全部状态' },
            { value: 'unused', label: '未使用' },
            { value: 'used', label: '已使用' },
            { value: 'disabled', label: '已禁用' },
            { value: 'expired', label: '已过期' },
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>
        <DataState :loading="cLoading" :error="cError" :empty="!cLoading && !cError && !codes.length" empty-text="暂无兑换码" @retry="loadCodes" />
        <template v-if="!cLoading && !cError && codes.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>兑换码</TableHead><TableHead>批次</TableHead><TableHead>状态</TableHead>
                <TableHead>兑换用户</TableHead><TableHead>兑换时间</TableHead><TableHead>过期时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="c in codes" :key="String(c.id ?? c.code)">
                <TableCell class="font-mono text-[12.5px] font-medium">{{ pick(c, ['code']) }}</TableCell>
                <TableCell>{{ pick(c, ['batch_name', 'batch_id'], '—') }}</TableCell>
                <TableCell><StatusBadge :value="c.status ?? (c.used_at ? 'used' : 'unused')" /></TableCell>
                <TableCell>{{ pick(c, ['used_by_email', 'used_by', 'user_email'], '—') }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(pick(c, ['used_at', 'redeemed_at'])) }}</TableCell>
                <TableCell class="text-muted-foreground">{{ fmtDate(pick(c, ['expires_at', 'expire_at'])) }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="cPage" v-model:page-size="cPageSize" :total="cTotal" />
        </template>
      </CardContent>
    </Card>
    </TabsContent>
    </Tabs>

    <Dialog v-model:open="createOpen" title="生成兑换码批次" class="max-w-md">
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label required>批次名称</Label>
          <Input v-model="form.name" placeholder="如 新春活动 300 积分" />
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label>类型</Label>
            <Select v-model="form.type" :options="[
              { value: 'credits', label: '积分' },
              { value: 'membership', label: '会员天数' },
            ]" />
          </div>
          <div v-if="form.type === 'credits'" class="grid gap-2">
            <Label required>每码积分</Label>
            <Input v-model="form.credits" type="number" />
          </div>
          <div v-else class="grid gap-2">
            <Label required>每码会员天数</Label>
            <Input v-model="form.days" type="number" placeholder="如 30" />
          </div>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div class="grid gap-2">
            <Label required>生成数量</Label>
            <Input v-model="form.count" type="number" />
          </div>
          <div class="grid gap-2">
            <Label>码前缀（可选）</Label>
            <Input v-model="form.prefix" placeholder="如 MD2026" />
          </div>
        </div>
        <div class="grid gap-2">
          <Label>过期时间（可选）</Label>
          <Input v-model="form.expires_at" type="datetime-local" />
        </div>
      </div>
      <template #footer>
        <Button variant="outline" @click="createOpen = false">取消</Button>
        <Button :disabled="createBusy" @click="submitCreate">{{ createBusy ? '生成中…' : '生成' }}</Button>
      </template>
    </Dialog>
  </div>
</template>
