<script setup lang="ts">
import { cn } from '~/lib/utils'
const props = defineProps<{ class?: string }>()
</script>

<template>
  <div :class="cn('flex items-center gap-2 p-4 pt-2', props.class)">
    <slot />
  </div>
</template>
