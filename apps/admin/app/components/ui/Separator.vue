<script setup lang="ts">
import { Separator as RekaSeparator } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{ class?: string; orientation?: 'horizontal' | 'vertical'; decorative?: boolean }>(),
  { orientation: 'horizontal', decorative: true },
)
</script>

<template>
  <RekaSeparator
    :orientation="orientation"
    :decorative="decorative"
    :class="cn('shrink-0 bg-[var(--border)] data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px', props.class)"
  />
</template>
