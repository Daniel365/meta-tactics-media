<script setup lang="ts">
import { DropdownMenuContent as RekaContent, DropdownMenuPortal } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{
    class?: string
    side?: 'top' | 'right' | 'bottom' | 'left'
    align?: 'start' | 'center' | 'end'
    sideOffset?: number
    alignOffset?: number
  }>(),
  { side: 'bottom', align: 'end', sideOffset: 4, alignOffset: 0 },
)
</script>

<template>
  <DropdownMenuPortal>
    <RekaContent
      :side="side"
      :align="align"
      :side-offset="sideOffset"
      :align-offset="alignOffset"
      :class="cn('glass-float ui-pop z-50 min-w-[8rem] overflow-hidden rounded-md border border-line-subtle p-1 text-popover-foreground', props.class)"
    >
      <slot />
    </RekaContent>
  </DropdownMenuPortal>
</template>
