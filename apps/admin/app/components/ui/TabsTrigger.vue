<script setup lang="ts">
import { TabsTrigger as RekaTrigger } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; value: string; disabled?: boolean }>()
</script>

<template>
  <RekaTrigger
    :value="value"
    :disabled="disabled"
    :class="cn('inline-flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-[var(--surface-raised)] data-[state=active]:text-foreground data-[state=active]:shadow-sm [&_svg]:size-4 [&_svg]:shrink-0', props.class)"
  >
    <slot />
  </RekaTrigger>
</template>
