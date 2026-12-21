<script setup lang="ts">
import { ProgressIndicator, ProgressRoot } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(defineProps<{ class?: string; max?: number }>(), { max: 100 })
const model = defineModel<number | null>({ default: 0 })
const pct = computed(() => {
  const v = model.value ?? 0
  return Math.min(100, Math.max(0, (v / (props.max || 100)) * 100))
})
</script>

<template>
  <ProgressRoot
    v-model="model"
    :max="max"
    :class="cn('relative h-2 w-full overflow-hidden rounded-full bg-brand-soft', props.class)"
  >
    <ProgressIndicator
      class="h-full flex-1 bg-primary transition-transform duration-300 ease-out"
      :style="{ transform: `translateX(-${100 - pct}%)` }"
    />
  </ProgressRoot>
</template>
