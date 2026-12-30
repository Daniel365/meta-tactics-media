<template>
  <!--
    插件列表表格（用户端/管理端同一形态，shadcn/ui Table）：
    列 = 插件 / 状态 / 价格 / 说明 / 操作；名称与状态可排序（表头点击切换升降序，
    默认保持宿主给定的稳定顺序，探测回来的状态变化不重排行，避免闪烁跳动）。
    行点击展开详情，操作列点击不误触行；窄窗说明并入插件列，不横向滚动。
  -->
  <div class="overflow-hidden rounded-[10px] border border-border" data-plugin-table>
    <Table class="table-fixed text-[13px]" container-class="overflow-x-hidden">
      <colgroup>
        <col class="w-[42%] sm:w-[30%]" />
        <col class="w-[80px] sm:w-[92px]" />
        <col class="hidden sm:table-column sm:w-[104px]" />
        <col class="hidden sm:table-column" />
        <col class="w-[100px] sm:w-[132px]" />
      </colgroup>
      <TableHeader>
        <TableRow class="hover:bg-transparent">
          <TableHead :aria-sort="ariaSort('name')">
            <button type="button" class="inline-flex items-center gap-1 hover:text-foreground" @click="toggleSort('name')">
              插件
              <ArrowUp v-if="sortKey === 'name' && sortDir === 1" class="size-3" />
              <ArrowDown v-else-if="sortKey === 'name'" class="size-3" />
              <ArrowUpDown v-else class="size-3 opacity-40" />
            </button>
          </TableHead>
          <TableHead :aria-sort="ariaSort('state')">
            <button type="button" class="inline-flex items-center gap-1 hover:text-foreground" @click="toggleSort('state')">
              状态
              <ArrowUp v-if="sortKey === 'state' && sortDir === 1" class="size-3" />
              <ArrowDown v-else-if="sortKey === 'state'" class="size-3" />
              <ArrowUpDown v-else class="size-3 opacity-40" />
            </button>
          </TableHead>
          <TableHead class="hidden sm:table-cell">价格</TableHead>
          <TableHead class="hidden sm:table-cell">说明</TableHead>
          <TableHead class="text-right">操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="row in sortedRows" :key="row.id">
          <TableRow
            :data-plugin-row="row.id"
            class="cursor-pointer"
            :class="expanded?.[row.id] && 'bg-muted/50'"
            @click="emit('row-click', row)"
          >
            <TableCell class="min-w-0 whitespace-normal">
              <div class="flex min-w-0 items-center gap-2.5">
                <span
                  class="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground"
                  :class="row.state === 'not_enabled' && 'opacity-45 grayscale'"
                >
                  <slot name="icon" :row="row" />
                </span>
                <span class="grid min-w-0 gap-0.5">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <button
                      type="button"
                      class="truncate text-left text-[13px] font-medium leading-tight text-foreground hover:underline"
                      :aria-label="`查看 ${row.name} 详情`"
                      :aria-expanded="expanded ? !!expanded[row.id] : undefined"
                      @click.stop="emit('row-click', row)"
                    >{{ row.name }}</button>
                    <slot name="badges" :row="row" />
                  </span>
                  <span class="truncate text-[11px] leading-tight text-muted-foreground">
                    {{ row.categoryLabel }}<template v-if="row.typeLabel"> · {{ row.typeLabel }}</template>
                  </span>
                  <span class="flex items-center gap-1.5 sm:hidden">
                    <PluginPriceBadges :price-types="row.priceTypes" :pricing="row.pricing" />
                  </span>
                  <span class="truncate text-[11px] leading-tight text-muted-foreground sm:hidden">
                    {{ row.statusMessage || row.description }}
                  </span>
                </span>
              </div>
            </TableCell>
            <TableCell class="whitespace-nowrap">
              <PluginStatusBadge :state="row.state" />
            </TableCell>
            <TableCell class="hidden whitespace-normal sm:table-cell">
              <span class="flex flex-wrap gap-1">
                <PluginPriceBadges :price-types="row.priceTypes" :pricing="row.pricing" />
              </span>
            </TableCell>
            <TableCell class="hidden min-w-0 whitespace-normal sm:table-cell">
              <span class="line-clamp-2 text-[12px] leading-snug text-muted-foreground" :title="row.statusMessage || row.description">
                {{ row.statusMessage || row.description }}
              </span>
            </TableCell>
            <TableCell class="whitespace-normal text-right" @click.stop>
              <span class="inline-flex items-center justify-end gap-1.5">
                <slot name="actions" :row="row" />
              </span>
            </TableCell>
          </TableRow>
          <TableRow v-if="expanded?.[row.id]" class="hover:bg-transparent">
            <TableCell colspan="5" class="whitespace-normal bg-muted/30 px-3 py-3">
              <slot name="detail" :row="row" />
            </TableCell>
          </TableRow>
        </template>
      </TableBody>
    </Table>
  </div>
</template>

<script setup lang="ts">
/** plugin-core 规范层：插件列表表格。只消费 view 行与回调，不碰 API/路由。 */
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-vue-next'

export interface PluginTableRow {
  id: string
  name: string
  description: string
  categoryLabel: string
  typeLabel: string
  state: 'not_installed' | 'not_enabled' | 'not_ready' | 'ready'
  statusMessage: string
  priceTypes: Array<'free' | 'points' | 'member'>
  pricing?: any
}

export type PluginSortKey = '' | 'name' | 'state'

const props = withDefaults(
  defineProps<{
    rows: PluginTableRow[]
    sortKey?: PluginSortKey
    sortDir?: 1 | -1
    expanded?: Record<string, boolean>
  }>(),
  { sortKey: '', sortDir: 1, expanded: undefined },
)
const emit = defineEmits<{
  'row-click': [PluginTableRow]
  'update:sortKey': [PluginSortKey]
  'update:sortDir': [1 | -1]
}>()

const STATE_RANK: Record<string, number> = { ready: 0, not_ready: 1, not_enabled: 2, not_installed: 3 }
const sortedRows = computed(() => {
  if (!props.sortKey) return props.rows
  const dir = props.sortDir
  return [...props.rows].sort((a, b) =>
    props.sortKey === 'name'
      ? dir * a.name.localeCompare(b.name, 'zh')
      : dir * ((STATE_RANK[a.state] ?? 9) - (STATE_RANK[b.state] ?? 9)) ||
        a.name.localeCompare(b.name, 'zh'),
  )
})
const toggleSort = (key: 'name' | 'state') => {
  if (props.sortKey === key) emit('update:sortDir', props.sortDir === 1 ? -1 : 1)
  else {
    emit('update:sortKey', key)
    emit('update:sortDir', 1)
  }
}
const ariaSort = (key: 'name' | 'state') =>
  props.sortKey === key ? (props.sortDir === 1 ? 'ascending' : 'descending') : undefined
</script>
