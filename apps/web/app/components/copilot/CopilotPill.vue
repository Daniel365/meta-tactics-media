<template>
  <button
    type="button"
    class="flex h-9 max-w-[min(92vw,520px)] items-center gap-2 rounded-full border bg-popover/95 px-3.5 shadow-lg backdrop-blur transition-colors"
    :class="waiting ? 'border-amber-500/60' : 'border-border'"
    :aria-label="`展开 AI 助手，${text}`"
    @click="emit('expand')"
  >
    <span class="relative grid h-2 w-2 shrink-0 place-items-center" aria-hidden="true">
      <span v-if="running" class="absolute inset-0 animate-ping rounded-full bg-primary/60" />
      <span class="relative h-2 w-2 rounded-full" :class="waiting ? 'bg-amber-500' : running ? 'bg-primary' : 'bg-muted-foreground/50'" />
    </span>
    <span class="min-w-0 flex-1 truncate text-left text-[12.5px] text-foreground/85">{{ text }}</span>
    <kbd class="shrink-0 rounded border border-border bg-background px-1 py-px font-mono text-[9.5px] text-muted-foreground">⌘J</kbd>
    <ChevronUp class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ text }}</span>
  </button>
</template>

<script setup lang="ts">
import { ChevronUp } from 'lucide-vue-next';
defineProps<{ text: string; waiting: boolean; running: boolean }>();
const emit = defineEmits<{ (e: 'expand'): void }>();
</script>
