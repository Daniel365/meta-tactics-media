<template>
  <!-- 主区结果条：条数 +「筛选」+「选题推荐」入口 + 已选条件 chips + 排序快捷项。
       选题推荐（飙升选题 + 今日推荐）收进右侧抽屉，入口紧挨筛选，不再压看板上方 -->
  <div class="grid gap-1.5">
    <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <strong class="text-[13px] font-semibold">共 {{ visible }} 条选题</strong>
      <span v-if="total !== visible" class="text-[11.5px] text-muted-foreground">/ {{ total }} 条素材</span>

      <Button
        size="sm"
        variant="ghost"
        class="ml-1 h-8 border border-border px-2.5 text-[12px]"
        data-testid="open-filter-drawer"
        :aria-label="`筛选，已选 ${activeCount} 项`"
        @click="emit('open')"
      >
        <SlidersHorizontal class="mr-1 h-3.5 w-3.5" />筛选
        <span
          v-if="activeCount"
          class="ml-1 inline-flex min-w-[16px] items-center justify-center rounded-full bg-foreground px-1 font-mono text-[10px] font-semibold leading-4 text-background"
          data-testid="filter-badge"
        >{{ activeCount }}</span>
      </Button>

      <Button
        size="sm"
        variant="ghost"
        class="h-8 border border-border px-2.5 text-[12px]"
        data-testid="open-topic-drawer"
        aria-label="打开选题推荐（飙升选题与今日推荐）"
        @click="emit('open-topics')"
      >
        <Flame class="mr-1 h-3.5 w-3.5" />选题推荐
      </Button>

      <div class="ml-auto flex items-center gap-1 rounded-lg border border-border p-0.5" role="group" aria-label="排序">
        <button
          v-for="opt in SORTS"
          :key="opt.key"
          type="button"
          :aria-pressed="sort === opt.key"
          :class="sortClass(sort === opt.key)"
          @click="emit('sort', opt.key)"
        >{{ opt.label }}</button>
      </div>
    </div>

    <div v-if="activeChips.length" class="flex flex-wrap items-center gap-1.5">
      <button
        v-for="chip in activeChips"
        :key="chip.id"
        type="button"
        class="group inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-foreground transition-colors hover:border-ring/60"
        :aria-label="`移除筛选 ${chip.label}`"
        @click="emit('remove', chip)"
      >
        {{ chip.label }}
        <X class="h-3 w-3 text-muted-foreground transition-colors group-hover:text-foreground" />
      </button>
      <button type="button" class="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" @click="emit('clear')">清除</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Flame, SlidersHorizontal, X } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { SourcesChip } from '~/composables/useSourcesFilter';

defineProps<{
  activeCount: number;
  total: number;
  visible: number;
  activeChips: SourcesChip[];
  sort: 'heat' | 'ratio' | 'new';
}>();

const emit = defineEmits<{
  open: [];
  'open-topics': [];
  remove: [chip: SourcesChip];
  clear: [];
  sort: [sort: 'heat' | 'ratio' | 'new'];
}>();

const SORTS = [
  { key: 'heat' as const, label: '热度' },
  { key: 'ratio' as const, label: '赞粉比' },
  { key: 'new' as const, label: '最新' },
];

const sortClass = (active: boolean) => cn(
  'rounded-md px-2 py-0.5 text-[11.5px] transition-colors',
  active ? 'bg-foreground font-semibold text-background' : 'text-muted-foreground hover:text-foreground',
);
</script>
