<script setup lang="ts">
import { PopoverContent as RekaContent, PopoverPortal } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{
    class?: string
    side?: 'top' | 'right' | 'bottom' | 'left'
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
    alignOffset?: number
  }>(),
  { side: 'bottom', align: 'center', sideOffset: 4, alignOffset: 0 },
)
</script>

<template>
  <PopoverPortal>
    <RekaContent
      :side="side"
      :align="align"
      :side-offset="sideOffset"
      :align-offset="alignOffset"
      :class="cn('glass-float ui-pop z-50 w-72 rounded-md border border-line-subtle p-4 text-popover-foreground outline-none', props.class)"
    >
      <slot />
    </RekaContent>
  </PopoverPortal>
</template>
