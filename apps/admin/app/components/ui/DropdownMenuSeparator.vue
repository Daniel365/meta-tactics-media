<script setup lang="ts">
import { DropdownMenuSeparator as RekaSeparator } from 'reka-ui'
import { cn } from '~/lib/utils'

const props = defineProps<{ class?: string }>()
</script>

<template>
  <RekaSeparator :class="cn('-mx-1 my-1 h-px bg-[var(--border-subtle)]', props.class)" />
</template>
