<script setup lang="ts">
import { TooltipArrow, TooltipContent as RekaContent, TooltipPortal } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{
    class?: string
    side?: 'top' | 'right' | 'bottom' | 'left'
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
    alignOffset?: number
  }>(),
  { side: 'top', align: 'center', sideOffset: 4, alignOffset: 0 },
)
</script>

<template>
  <TooltipPortal>
    <RekaContent
      :side="side"
      :align="align"
      :side-offset="sideOffset"
      :align-offset="alignOffset"
      :class="cn('glass-float ui-pop z-50 max-w-xs rounded-md border border-line-subtle px-3 py-1.5 text-sm text-popover-foreground', props.class)"
    >
      <slot />
      <TooltipArrow class="fill-[var(--surface-raised)]" :width="10" :height="5" />
    </RekaContent>
  </TooltipPortal>
</template>
