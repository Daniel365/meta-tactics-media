<script setup lang="ts">
import { findOption, type OptionItem } from '~/utils/options'
import type { BadgeTone } from '~/utils/format'

/**
 * Option 映射展示组件：在 options 里 find value 对应项展示 label。
 * 未知值回退原值，空值展示 fallback。
 * badge=true 时以徽章渲染，色调取 option.tone（可被 tone prop 覆盖）。
 *
 * 用法：
 *   <OptionLabel :options="ASSET_KIND_OPTIONS" :value="a.kind" badge />
 *   <OptionLabel :options="ASSET_STATUS_OPTIONS" :value="a.status" badge />
 */
const props = withDefaults(
  defineProps<{
    options: readonly OptionItem[]
    value: unknown
    badge?: boolean
    tone?: BadgeTone
    fallback?: string
    class?: string
  }>(),
  { badge: false, fallback: '—' },
)

const matched = computed(() => findOption(props.options, props.value))
const label = computed(() => {
  if (props.value === null || props.value === undefined || props.value === '') return props.fallback
  return matched.value?.label ?? String(props.value)
})
const variant = computed<BadgeTone>(() => props.tone ?? matched.value?.tone ?? 'outline')
</script>

<template>
  <Badge v-if="badge" :variant="variant" :class="props.class">{{ label }}</Badge>
  <span v-else :class="props.class">{{ label }}</span>
</template>
