<template>
  <div class="grid gap-1.5">
    <p v-if="eyebrow" class="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{{ eyebrow }}</p>
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div class="min-w-0 grid gap-2">
        <div class="flex items-center gap-1">
          <!-- 纯图标返回（George 定版不要圆圈白底）：触控高 44px、宽收窄贴标题，视觉间距约 7px -->
          <button v-if="backLabel" type="button" data-page-back :aria-label="`返回${backLabel}`" :title="`返回${backLabel}`"
            class="group -ml-1 grid h-11 w-7 shrink-0 cursor-pointer place-items-center rounded-full bg-transparent text-foreground/65 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/45 active:scale-90 active:opacity-70 motion-safe:transition-[color,transform,opacity] motion-safe:duration-150"
            @click="$emit('back')">
            <svg class="size-[22px] motion-safe:transition-transform motion-safe:duration-150 group-hover:-translate-x-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg>
          </button>
          <h1 :class="cn('font-serif font-bold leading-[1.2]', size === 'lg' ? 'text-[30px] sm:text-[34px]' : 'text-[24px] sm:text-[28px]')">
            {{ title }}
          </h1>
        </div>
        <p v-if="description" class="max-w-2xl text-[13px] leading-relaxed text-muted-foreground">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="flex flex-wrap items-center gap-2.5 pt-1"><slot name="actions" /></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

withDefaults(defineProps<{ title: string; description?: string; eyebrow?: string; size?: 'lg' | 'md'; backLabel?: string }>(), { size: 'md' });
defineEmits<{ back: [] }>();
</script>
