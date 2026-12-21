<script setup lang="ts">
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui'
import { Check, ChevronDown } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

/**
 * 保留 options API 的 shadcn Select（reka 原语）。
 * reka 不允许 item value 为空字符串：内部用哨兵值映射 ''（如「全部」选项），
 * 对外 v-model 仍是原始 string，页面无感知。
 */
const EMPTY = '__admin_empty_value__'

const props = defineProps<{
  class?: string
  disabled?: boolean
  placeholder?: string
  id?: string
  name?: string
  options: { value: string; label: string; disabled?: boolean }[]
}>()
const model = defineModel<string>({ default: '' })

const selected = computed(() => props.options.find((o) => o.value === model.value))
/** reka 的 SelectValue 标签靠 item 挂载后注册，首次打开前为空；这里按 options 直接渲染，保证初始值可见 */
const displayText = computed(() => selected.value?.label ?? props.placeholder ?? model.value)

const inner = computed({
  get: () => (model.value === '' ? EMPTY : model.value),
  set: (v: string) => {
    model.value = v === EMPTY ? '' : v
  },
})
</script>

<template>
  <SelectRoot v-model="inner" :disabled="disabled" :name="name">
    <SelectTrigger
      :id="id"
      :class="cn('flex h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-md border border-input bg-[var(--field)] px-3 py-2 text-base shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1 cursor-pointer', !selected && 'text-muted-foreground', props.class)"
    >
      <SelectValue :placeholder="placeholder">{{ displayText }}</SelectValue>
      <ChevronDown class="size-4 shrink-0 opacity-50" />
    </SelectTrigger>
    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="4"
        class="glass-float ui-pop relative z-50 max-h-[var(--reka-select-content-available-height)] min-w-[8rem] w-[var(--reka-select-trigger-width)] overflow-hidden rounded-md border border-line-subtle text-popover-foreground"
      >
        <SelectViewport class="max-h-[min(320px,var(--reka-select-content-available-height))] overflow-y-auto p-1">
          <SelectItem
            v-for="o in options"
            :key="o.value"
            :value="o.value === '' ? EMPTY : o.value"
            :disabled="o.disabled"
            class="relative flex w-full cursor-pointer select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-base outline-none transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
          >
            <SelectItemText>{{ o.label }}</SelectItemText>
            <SelectItemIndicator class="absolute right-2 flex size-4 items-center justify-center">
              <Check class="size-4" />
            </SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
