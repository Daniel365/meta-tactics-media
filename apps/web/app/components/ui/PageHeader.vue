<template>
  <div class="grid gap-1.5">
    <p v-if="eyebrow" class="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{{ eyebrow }}</p>
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div class="min-w-0 grid gap-2">
        <div class="flex items-center gap-3">
          <!-- 手机版圆形玻璃返回：40px 视觉 + 外扩触控区，chevron 光学居中 -->
          <button v-if="backLabel" type="button" data-page-back :aria-label="`返回${backLabel}`" :title="`返回${backLabel}`"
            class="group relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-full border border-black/[0.06] bg-white/55 text-foreground/75 shadow-[0_1px_2px_rgba(60,45,20,0.06),0_4px_14px_rgba(60,45,20,0.07),inset_0_1px_0_rgba(255,255,255,0.75)] backdrop-blur-md outline-none after:absolute after:-inset-0.5 after:rounded-full hover:bg-white/85 hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/45 focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-95 dark:border-white/10 dark:bg-white/[0.08] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25),0_4px_14px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.14)] dark:hover:bg-white/[0.14] motion-safe:transition-[background-color,color,transform,box-shadow] motion-safe:duration-150"
            @click="$emit('back')">
            <svg class="-ml-0.5 size-[18px] motion-safe:transition-transform motion-safe:duration-150 group-hover:-translate-x-px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg>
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
