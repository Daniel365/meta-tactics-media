<script setup lang="ts">
import { RadioGroupRoot } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{ class?: string; disabled?: boolean; orientation?: 'horizontal' | 'vertical' }>(),
  { orientation: 'vertical' },
)
const model = defineModel<string>({ default: '' })
</script>

<template>
  <RadioGroupRoot
    v-model="model"
    :disabled="disabled"
    :orientation="orientation"
    :class="cn('grid gap-2', orientation === 'horizontal' && 'flex flex-wrap items-center gap-x-4', props.class)"
  >
    <slot />
  </RadioGroupRoot>
</template>
