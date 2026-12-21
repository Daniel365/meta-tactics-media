<script setup lang="ts">
import { DropdownMenuTrigger as RekaTrigger } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; asChild?: boolean; disabled?: boolean }>()
</script>

<template>
  <RekaTrigger :as-child="asChild" :disabled="disabled" :class="cn('cursor-pointer focus-visible:outline-none', props.class)">
    <slot />
  </RekaTrigger>
</template>
