<script setup lang="ts">
import { cn } from '~/lib/utils'

const props = withDefaults(
  defineProps<{ class?: string; type?: string; placeholder?: string; disabled?: boolean; autocomplete?: string }>(),
  { type: 'text' },
)
const model = defineModel<string | number>({ default: '' })
</script>

<template>
  <input
    v-model="model"
    :type="type"
    :placeholder="placeholder"
    :disabled="disabled"
    :autocomplete="autocomplete"
    :class="cn('flex h-9 w-full min-w-0 rounded-md border border-input bg-[var(--field)] px-3 py-1 text-base shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/30', props.class)"
  >
</template>
