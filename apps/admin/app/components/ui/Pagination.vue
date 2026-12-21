<script setup lang="ts">
import {
  PaginationEllipsis,
  PaginationFirst,
  PaginationLast,
  PaginationList,
  PaginationListItem,
  PaginationNext,
  PaginationPrev,
  PaginationRoot,
} from 'reka-ui'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, MoreHorizontal } from 'lucide-vue-next'
import { cn } from '~/lib/utils'
import Input from './Input.vue'
import Select from './Select.vue'

/**
 * 统一分页：左「共 N 条」+ 每页条数，中间页码（省略号），右跳至页。
 * v-model:page / v-model:page-size；旧用法 :page-size 单向传参亦兼容（内部变更只发事件）。
 */
const props = withDefaults(
  defineProps<{
    total: number
    pageSizeOptions?: number[]
    showSizeChanger?: boolean
    showJumper?: boolean
    class?: string
  }>(),
  { pageSizeOptions: () => [10, 20, 50, 100], showSizeChanger: true, showJumper: true },
)
const page = defineModel<number>('page', { default: 1 })
const pageSize = defineModel<number>('pageSize', { default: 20 })

const pages = computed(() => Math.max(1, Math.ceil(props.total / Math.max(1, pageSize.value))))
const sizeOptions = computed(() =>
  props.pageSizeOptions.map((n) => ({ value: String(n), label: `${n} 条/页` })),
)
const sizeStr = computed({
  get: () => String(pageSize.value),
  set: (v: string) => {
    pageSize.value = Number(v) || pageSize.value
  },
})

// 改每页条数后页码可能越界，夹回最后一页
watch(pageSize, () => {
  if (page.value > pages.value) page.value = pages.value
})
watch(pages, (p) => {
  if (page.value > p) page.value = p
})

const jumper = ref('')
function jump() {
  const n = Number.parseInt(jumper.value, 10)
  if (!Number.isNaN(n)) page.value = Math.min(pages.value, Math.max(1, n))
  jumper.value = ''
}

const btnClass =
  'inline-flex h-8 min-w-8 cursor-pointer items-center justify-center rounded-md px-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0'
</script>

<template>
  <div :class="cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 py-3 text-sm text-muted-foreground', props.class)">
    <div class="flex items-center gap-3">
      <span class="whitespace-nowrap">共 {{ total }} 条</span>
      <Select
        v-if="showSizeChanger"
        v-model="sizeStr"
        :options="sizeOptions"
        class="h-8 w-[104px] text-sm"
        aria-label="每页条数"
      />
    </div>

    <PaginationRoot
      v-model:page="page"
      :total="Math.max(total, 1)"
      :items-per-page="pageSize"
      :sibling-count="1"
      show-edges
      class="flex items-center gap-1"
    >
      <PaginationFirst :class="btnClass" aria-label="第一页"><ChevronsLeft /></PaginationFirst>
      <PaginationPrev :class="btnClass" aria-label="上一页"><ChevronLeft /></PaginationPrev>
      <PaginationList v-slot="{ items }" class="flex items-center gap-1">
        <template v-for="(item, index) in items" :key="index">
          <PaginationListItem
            v-if="item.type === 'page'"
            :value="item.value"
            :class="cn(btnClass, 'data-[selected=true]:border data-[selected=true]:border-input data-[selected=true]:bg-[var(--field)] data-[selected=true]:text-foreground data-[selected=true]:shadow-sm')"
          >
            {{ item.value }}
          </PaginationListItem>
          <PaginationEllipsis v-else :index="index" class="flex h-8 w-8 items-center justify-center">
            <MoreHorizontal class="size-4" />
          </PaginationEllipsis>
        </template>
      </PaginationList>
      <PaginationNext :class="btnClass" aria-label="下一页"><ChevronRight /></PaginationNext>
      <PaginationLast :class="btnClass" aria-label="最后一页"><ChevronsRight /></PaginationLast>
    </PaginationRoot>

    <div v-if="showJumper" class="flex items-center gap-1.5">
      <span>跳至</span>
      <Input
        v-model="jumper"
        type="number"
        inputmode="numeric"
        :placeholder="String(page)"
        class="h-8 w-14 px-2 text-center text-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        aria-label="跳至页码"
        @keydown.enter="jump"
        @blur="jump"
      />
      <span>页</span>
    </div>
    <div v-else class="w-px" aria-hidden="true" />
  </div>
</template>
