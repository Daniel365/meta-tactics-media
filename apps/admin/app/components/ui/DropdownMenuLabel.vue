<script setup lang="ts">
import { DropdownMenuLabel as RekaLabel } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; inset?: boolean }>()
</script>

<template>
  <RekaLabel :class="cn('px-2 py-1.5 text-sm font-medium', inset && 'pl-8', props.class)">
    <slot />
  </RekaLabel>
</template>
