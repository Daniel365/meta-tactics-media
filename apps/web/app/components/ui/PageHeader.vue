<template>
  <div class="grid gap-1.5">
    <p v-if="eyebrow" class="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{{ eyebrow }}</p>
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div class="min-w-0 grid gap-2">
        <h1 :class="cn('font-serif font-bold leading-[1.2]', size === 'lg' ? 'text-[30px] sm:text-[34px]' : 'text-[24px] sm:text-[28px]')">
          {{ title }}
        </h1>
        <p v-if="description" class="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="flex flex-wrap items-center gap-2.5 pt-1"><slot name="actions" /></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

withDefaults(defineProps<{ title: string; description?: string; eyebrow?: string; size?: 'lg' | 'md' }>(), { size: 'md' });
</script>
