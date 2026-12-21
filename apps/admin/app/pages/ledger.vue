<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate, num, pick, queryString, shortId, toPaged } from '~/utils/format'
import type { Row } from '~/types/admin'

/** 积分账本：只读流水，调账请到用户管理页操作 */
const api = useAdminApi()

const kind = ref('')
const userId = ref('')
const q = ref('')
const page = ref(1)
const pageSize = ref(20)
const loading = ref(true)
const error = ref('')
const items = ref<Row[]>([])
const total = ref(0)

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.get(
      `/ledger${queryString({ kind: kind.value, user_id: userId.value, q: q.value, page: page.value, page_size: pageSize.value })}`,
      { silent: true },
    )
    const paged = toPaged(data, page.value, pageSize.value)
    items.value = paged.items
    total.value = paged.total
  } catch (e: any) {
    error.value = e?.status === 403 ? '无权限查看积分账本' : (e?.message ?? '加载失败')
  } finally {
    loading.value = false
  }
}
function search() { if (page.value === 1) load(); else page.value = 1 }
/* 改每页条数回第 1 页；与改页码合并监听，单次只触发一次 load */
watch([page, pageSize], ([p, ps], [, prevPs]) => {
  if (ps !== prevPs && p !== 1) { page.value = 1; return }
  load()
})
onMounted(load)

const KIND_LABELS: Record<string, string> = {
  purchase: '购买到账', grant: '系统发放', consume: '功能消费', refund: '退款回收',
  adjust: '管理员调账', invite_bonus: '邀请奖励', redeem: '兑换码', expire: '到期清零',
  membership: '会员到账', bonus: '活动奖励',
}
function deltaOf(row: Row): number {
  return Number(pick(row, ['delta', 'amount', 'credits', 'change'], 0)) || 0
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="积分账本" desc="全部积分变动流水（只读）；人工调账请到「用户管理」操作并填写原因">
      <template #actions>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-52 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索备注 / 关联单号" />
          </div>
          <Input v-model="userId" class="w-52" placeholder="用户 ID（精确）" />
          <Select v-model="kind" class="w-36" :options="[
            { value: '', label: '全部类型' },
            { value: 'purchase', label: '购买到账' },
            { value: 'consume', label: '功能消费' },
            { value: 'adjust', label: '管理员调账' },
            { value: 'invite_bonus', label: '邀请奖励' },
            { value: 'redeem', label: '兑换码' },
            { value: 'refund', label: '退款回收' },
            { value: 'grant', label: '系统发放' },
          ]" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的账本流水" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead><TableHead>用户</TableHead><TableHead>类型</TableHead>
                <TableHead>变动积分</TableHead><TableHead>变动后余额</TableHead><TableHead>关联</TableHead><TableHead>备注</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="r in items" :key="String(r.id)">
                <TableCell class="text-muted-foreground">{{ fmtDate(r.created_at) }}</TableCell>
                <TableCell>{{ pick(r, ['user_email', 'email'], shortId(r.user_id, 14)) }}</TableCell>
                <TableCell>
                  <Badge variant="outline">{{ KIND_LABELS[String(pick(r, ['kind', 'type']))] ?? pick(r, ['kind', 'type'], '—') }}</Badge>
                </TableCell>
                <TableCell :class="deltaOf(r) >= 0 ? 'font-medium text-emerald-700' : 'font-medium text-destructive'">
                  {{ deltaOf(r) > 0 ? '+' : '' }}{{ num(deltaOf(r)) }}
                </TableCell>
                <TableCell>{{ num(pick(r, ['balance_after', 'balance', 'after_balance'])) }}</TableCell>
                <TableCell class="font-mono text-[12px] text-muted-foreground">
                  {{ shortId(pick(r, ['ref_id', 'order_id', 'related_id', 'biz_id']), 16) }}
                </TableCell>
                <TableCell class="max-w-64 truncate text-muted-foreground">{{ pick(r, ['reason', 'remark', 'note', 'description'], '—') }}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>
  </div>
</template>
