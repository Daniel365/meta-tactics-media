<template>
  <div class="relative pl-6">
    <div class="absolute left-[7px] top-2 bottom-2 w-px bg-border" aria-hidden="true" />
    <section v-for="group in groups" :key="group.key" class="relative pb-5 last:pb-0">
      <span class="absolute -left-[23px] top-1.5 h-[9px] w-[9px] rounded-full border-2 border-primary bg-card shadow-sm" aria-hidden="true" />
      <header class="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 class="text-[15px] font-semibold leading-snug">{{ group.label }}</h3>
        <span v-if="group.sublabel" class="text-[11px] text-muted-foreground">{{ group.sublabel }}</span>
        <span class="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">{{ group.items.length }} 条</span>
      </header>
      <div class="grid gap-1.5">
        <article
          v-for="item in group.items"
          :key="item.id"
          class="flex items-start gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2 transition-colors hover:border-ring/50 hover:bg-secondary/30"
        >
          <label class="mt-0.5 flex items-center">
            <input
              type="checkbox"
              class="h-3.5 w-3.5 accent-primary"
              :checked="selectedIds.includes(item.id)"
              :aria-label="`选择 ${item.title}`"
              @change="emit('update:selected', item.id, ($event.target as HTMLInputElement).checked)"
            />
          </label>
          <CoverImage :asset="normalizeContent(item).cover" :title="item.title" :platform="item.source" ratio="none" class="h-12 w-12 shrink-0 rounded-md" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <Star v-if="item.favorite" class="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
              <a :href="item.url" target="_blank" rel="noreferrer" class="truncate text-[12.5px] font-medium hover:text-primary hover:underline">{{ item.title }}</a>
            </div>
            <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
              <span class="inline-flex items-center gap-1"><span class="h-1.5 w-1.5 rounded-full" :class="sourceColor(item.source)" />{{ sourceLabel(item.source) }}</span>
              <AuthorLine :author="normalizeContent(item).author" />
              <StatsLine :content="normalizeContent(item)" />
              <span class="font-mono">{{ formatTime(item.createdAt) }}</span>
            </div>
          </div>
          <div class="flex shrink-0 gap-1">
            <Button size="sm" variant="ghost" :aria-label="item.favorite ? '取消收藏' : '收藏'" @click="emit('toggle-favorite', item)">
              <Star class="h-3.5 w-3.5" :class="item.favorite ? 'fill-amber-400 text-amber-400' : ''" />
            </Button>
            <Button size="sm" variant="ghost" aria-label="删除" @click="emit('remove', item.id)">
              <Trash2 class="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
            </Button>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { Star, Trash2 } from 'lucide-vue-next';
import type { LibraryItem, TimelineGroup } from './shared';
import { formatTime, sourceColor, sourceLabel } from './shared';
import CoverImage from '~/components/platform-content/CoverImage.vue';
import AuthorLine from '~/components/platform-content/AuthorLine.vue';
import StatsLine from '~/components/platform-content/StatsLine.vue';
import { normalizeContent } from '~/components/platform-content/types';

defineProps<{ groups: TimelineGroup[]; selectedIds: number[] }>();
const emit = defineEmits<{
  'update:selected': [id: number, checked: boolean];
  'toggle-favorite': [item: LibraryItem];
  remove: [id: number];
}>();
</script>
