<script setup lang="ts">
import { RefreshCw, Search } from 'lucide-vue-next'
import { fmtDate, num, pick, queryString, shortId, toPaged } from '~/utils/format'
import { LEDGER_KIND_OPTIONS, optionLabel } from '~/utils/options'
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
/** 后端 kinds 全量聚合：[{ kind, n, delta_sum }]，给类型筛选带计数 */
const kindCounts = ref<Array<{ kind: string; n: number; delta_sum?: number }>>([])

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
    if (Array.isArray(data?.kinds)) kindCounts.value = data.kinds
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

/**
 * 类型筛选与列表徽章共用 LEDGER_KIND_OPTIONS：
 * 有后端计数时只列实际出现的类型并带条数，未知 kind 追加原值选项保证可筛；
 * 计数未到（首屏/旧后端）时回退全量 options。
 */
const kindFilterOptions = computed(() => {
  const allCount = kindCounts.value.reduce((s, k) => s + (Number(k.n) || 0), 0)
  const head = { value: '', label: allCount ? `全部类型（${num(allCount)}）` : '全部类型' }
  if (!kindCounts.value.length) {
    return [head, ...LEDGER_KIND_OPTIONS.map(({ label, value }) => ({ label, value }))]
  }
  const countByKind = new Map(kindCounts.value.map((k) => [String(k.kind), Number(k.n) || 0]))
  const known = LEDGER_KIND_OPTIONS
    .filter((o) => countByKind.has(o.value) || o.value === kind.value)
    .map((o) => ({
      value: o.value,
      label: countByKind.has(o.value) ? `${o.label}（${num(countByKind.get(o.value))}）` : o.label,
    }))
  const unknown = kindCounts.value
    .filter((k) => !LEDGER_KIND_OPTIONS.some((o) => o.value === String(k.kind)))
    .map((k) => ({ value: String(k.kind), label: `${optionLabel(LEDGER_KIND_OPTIONS, k.kind)}（${num(k.n)}）` }))
  return [head, ...known, ...unknown]
})

function deltaOf(row: Row): number {
  return Number(pick(row, ['delta', 'amount', 'credits', 'change'], 0)) || 0
}
function deltaClass(row: Row): string {
  const d = deltaOf(row)
  if (d > 0) return 'font-medium text-emerald-700'
  if (d < 0) return 'font-medium text-destructive'
  return 'font-medium text-muted-foreground'
}
</script>

<template>
  <div class="grid gap-5">
    <PageHeader title="积分账本" desc="全部积分变动流水（只读）；人工调账请到「用户管理」操作并填写原因">
      <template #actions>
        <!-- 管理插件行操作 slot 入口：积分异常检测在插件页扫描并生成提议 -->
        <NuxtLink to="/plugins"><Button variant="outline" size="sm">积分异常检测</Button></NuxtLink>
        <Button variant="outline" size="sm" :disabled="loading" @click="load"><RefreshCw />刷新</Button>
      </template>
    </PageHeader>

    <Card>
      <CardContent class="grid gap-4 p-5">
        <form class="flex flex-wrap items-center gap-2" @submit.prevent="search">
          <div class="relative min-w-52 flex-1 sm:max-w-xs">
            <Search class="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input v-model="q" class="pl-8" placeholder="搜索说明 / 关联单号 / 用户邮箱" />
          </div>
          <Input v-model="userId" class="w-52" placeholder="用户 ID（精确）" />
          <Select v-model="kind" class="w-48" :options="kindFilterOptions" />
          <Button type="submit" size="sm">查询</Button>
        </form>

        <DataState :loading="loading" :error="error" :empty="!loading && !error && !items.length" empty-text="没有符合条件的账本流水" @retry="load" />

        <template v-if="!loading && !error && items.length">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead><TableHead>用户</TableHead><TableHead>类型</TableHead>
                <TableHead>变动积分</TableHead><TableHead>变动后余额</TableHead><TableHead>关联</TableHead><TableHead>说明</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="r in items" :key="String(r.id)">
                <TableCell class="text-muted-foreground">{{ fmtDate(r.created_at) }}</TableCell>
                <TableCell>{{ pick(r, ['user_email', 'email'], shortId(r.user_id, 14)) }}</TableCell>
                <TableCell>
                  <OptionLabel :options="LEDGER_KIND_OPTIONS" :value="pick(r, ['kind', 'type'])" badge />
                </TableCell>
                <TableCell :class="deltaClass(r)">
                  {{ deltaOf(r) > 0 ? '+' : '' }}{{ num(deltaOf(r)) }}
                </TableCell>
                <TableCell>{{ num(pick(r, ['balance_after', 'balance', 'after_balance'])) }}</TableCell>
                <TableCell class="font-mono text-[12px] text-muted-foreground">
                  {{ shortId(pick(r, ['reference', 'ref_id', 'order_id', 'related_id', 'biz_id']), 16) }}
                </TableCell>
                <TableCell class="max-w-64 truncate text-muted-foreground" :title="String(pick(r, ['label', 'reason', 'remark', 'note', 'description'], ''))">
                  {{ pick(r, ['label', 'reason', 'remark', 'note', 'description'], '—') }}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <Pagination v-model:page="page" v-model:page-size="pageSize" :total="total" />
        </template>
      </CardContent>
    </Card>
  </div>
</template>
