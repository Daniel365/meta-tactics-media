<script setup lang="ts">
import { TooltipRoot } from 'reka-ui'

const props = defineProps<{ delayDuration?: number; disableHoverableContent?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <TooltipRoot v-model:open="open" :delay-duration="props.delayDuration" :disable-hoverable-content="props.disableHoverableContent">
    <slot />
  </TooltipRoot>
</template>
