<script setup lang="ts">
import { TooltipProvider as RekaProvider } from 'reka-ui'

const props = withDefaults(
  defineProps<{ delayDuration?: number; skipDelayDuration?: number; disableHoverableContent?: boolean }>(),
  { delayDuration: 300, skipDelayDuration: 300 },
)
</script>

<template>
  <RekaProvider
    :delay-duration="props.delayDuration"
    :skip-delay-duration="props.skipDelayDuration"
    :disable-hoverable-content="props.disableHoverableContent"
  >
    <slot />
  </RekaProvider>
</template>
