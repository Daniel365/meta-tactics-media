<script setup lang="ts">
import { AvatarFallback as RekaFallback } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; delayMs?: number }>()
</script>

<template>
  <RekaFallback
    :delay-ms="delayMs"
    :class="cn('flex size-full items-center justify-center rounded-full bg-brand-soft text-sm font-medium text-brand-strong', props.class)"
  >
    <slot />
  </RekaFallback>
</template>
