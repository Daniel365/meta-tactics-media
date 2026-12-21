<script setup lang="ts">
import { TabsList as RekaList } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string }>()
</script>

<template>
  <RekaList :class="cn('inline-flex h-9 w-fit items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground', props.class)">
    <slot />
  </RekaList>
</template>
