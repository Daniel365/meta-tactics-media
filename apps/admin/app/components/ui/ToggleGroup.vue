<script setup lang="ts">
import { ToggleGroupRoot } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{
    class?: string
    type?: 'single' | 'multiple'
    variant?: 'default' | 'outline'
    size?: 'default' | 'sm' | 'lg'
    disabled?: boolean
    orientation?: 'horizontal' | 'vertical'
  }>(),
  { type: 'single', variant: 'default', size: 'default', orientation: 'horizontal' },
)
const model = defineModel<string | string[]>({ default: undefined })

provide('admin-toggle-group', computed(() => ({ variant: props.variant, size: props.size })))
</script>

<template>
  <ToggleGroupRoot
    v-model="model"
    :type="type"
    :disabled="disabled"
    :orientation="orientation"
    :class="cn('flex items-center gap-1', orientation === 'vertical' && 'flex-col items-stretch', props.class)"
  >
    <slot />
  </ToggleGroupRoot>
</template>
