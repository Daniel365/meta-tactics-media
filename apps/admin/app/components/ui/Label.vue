<script setup lang="ts">
import { Label as RekaLabel } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; required?: boolean; for?: string; asChild?: boolean }>()
</script>

<template>
  <RekaLabel
    :for="props.for"
    :as-child="asChild"
    :class="cn('text-[13px] font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70', props.class)"
  >
    <slot /><span v-if="required" class="ml-0.5 text-destructive" aria-hidden="true">*</span>
  </RekaLabel>
</template>
