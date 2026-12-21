<script setup lang="ts">
import { TabsContent as RekaContent } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string; value: string }>()
</script>

<template>
  <RekaContent :value="value" :class="cn('flex-1 outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md', props.class)">
    <slot />
  </RekaContent>
</template>
