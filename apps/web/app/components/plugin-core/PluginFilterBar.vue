<template>
  <!--
    插件列表筛选（用户端/管理端同一形态，参考素材库 LibraryFilterControls）：
    一行搜索 + 一行分组 chips，做减法——零计数选项不露、激活才露清除。
    chips 激活态用素材库同款 foreground 反色，计数 mono 小字。
  -->
  <div class="grid gap-2.5" data-plugin-filter-bar>
    <div class="flex flex-wrap items-center gap-2">
      <SearchBox
        :model-value="query"
        size="sm"
        placeholder="搜索插件名称、提供方、用途…"
        class="min-w-[200px] flex-1 sm:max-w-sm"
        @update:model-value="emit('update:query', String($event ?? ''))"
      />
      <span class="text-[11.5px] text-muted-foreground">{{ shown }} / {{ total }} 个</span>
      <button
        v-if="hasActive"
        type="button"
        class="text-[11.5px] text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
        @click="emit('clear')"
      >清除筛选</button>
    </div>

    <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
      <section v-if="visibleCategories.length > 1" class="flex flex-wrap items-center gap-1.5" aria-label="分类筛选">
        <span class="text-[11px] font-medium text-muted-foreground">分类</span>
        <button
          v-for="c in visibleCategories" :key="c.key" type="button"
          :aria-pressed="category === c.key" :class="chipClass(category === c.key)"
          @click="emit('update:category', c.key)"
        >{{ c.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ c.count }}</span></button>
      </section>

      <section class="flex flex-wrap items-center gap-1.5" aria-label="状态筛选">
        <span class="text-[11px] font-medium text-muted-foreground">状态</span>
        <button
          v-for="f in visibleStates" :key="f.key" type="button"
          :aria-pressed="state === f.key" :class="chipClass(state === f.key)"
          @click="emit('update:state', f.key)"
        >
          <span v-if="f.key !== 'all'" class="h-1.5 w-1.5 rounded-full" :class="stateDot(f.key)" />{{ f.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ f.count }}</span>
        </button>
      </section>

      <section v-if="visiblePrices.length > 1" class="flex flex-wrap items-center gap-1.5" aria-label="价格类型筛选">
        <span class="text-[11px] font-medium text-muted-foreground">价格</span>
        <button
          v-for="f in visiblePrices" :key="f.key" type="button"
          :aria-pressed="price === f.key" :class="chipClass(price === f.key)"
          @click="emit('update:price', f.key)"
        >
          <span v-if="f.key !== 'all'" class="h-1.5 w-1.5 rounded-full" :class="priceDot(f.key)" />{{ f.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ f.count }}</span>
        </button>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

export interface PluginFilterOption { key: string; label: string; count: number }

const props = defineProps<{
  query: string;
  category: string;
  categories: PluginFilterOption[];
  state: string;
  states: PluginFilterOption[];
  price: string;
  prices: PluginFilterOption[];
  total: number;
  shown: number;
}>();
const emit = defineEmits<{
  'update:query': [string];
  'update:category': [string];
  'update:state': [string];
  'update:price': [string];
  clear: [];
}>();

/** 做减法：零计数选项不占位（当前激活的保留，避免选中项消失） */
const visible = (opts: PluginFilterOption[], active: string) =>
  opts.filter((o) => o.key === 'all' || o.count > 0 || o.key === active);
const visibleCategories = computed(() => visible(props.categories, props.category));
const visibleStates = computed(() => visible(props.states, props.state));
const visiblePrices = computed(() => visible(props.prices, props.price));
const hasActive = computed(() =>
  !!props.query.trim() || props.category !== 'all' || props.state !== 'all' || props.price !== 'all');

const chipClass = (active: boolean) => cn(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
  active
    ? 'border-foreground bg-foreground font-semibold text-background'
    : 'border-border text-muted-foreground hover:border-ring hover:text-foreground',
);
const stateDot = (key: string) => ({
  ready: 'bg-emerald-500',
  not_ready: 'bg-amber-500',
  not_enabled: 'bg-muted-foreground/50',
  not_installed: 'bg-muted-foreground/30',
}[key] ?? 'bg-muted-foreground/50');
const priceDot = (key: string) => ({
  free: 'bg-emerald-500',
  points: 'bg-primary',
  member: 'bg-amber-500',
}[key] ?? 'bg-muted-foreground/50');
</script>
