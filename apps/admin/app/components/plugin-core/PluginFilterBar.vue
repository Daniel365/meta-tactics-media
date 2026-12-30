<template>
  <!--
    插件筛选共享组件（插件中心 / 插件市场 / 管理端同一形态）：
    第一层 搜索 + 排行（分段轨道，排序不是筛选）；第二层 分类 / 状态 / 价格（chips）。
    做减法：零计数选项不露（激活项保留）、激活才露清除；计数弱化 tabular-nums。
    选中态只用一个 accent（primary）；间距全走 4px 节奏；窄窗换行不横滚。
  -->
  <div class="grid gap-3" data-plugin-filter-bar>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="min-w-[240px] flex-1 basis-full sm:basis-auto">
        <SearchBox
          :model-value="query"
          size="sm"
          :placeholder="searchPlaceholder"
          class="w-full"
          @update:model-value="emit('update:query', String($event ?? ''))"
        />
      </div>

      <!-- 排行：分段轨道，与筛选 chips 层级分开 -->
      <div v-if="sort" class="ml-auto flex shrink-0 flex-wrap items-center gap-2">
        <span class="text-xs text-muted-foreground">{{ sort.label }}</span>
        <div
          class="inline-flex flex-wrap gap-1 rounded-lg bg-secondary/70 p-1"
          role="group"
          :aria-label="`${sort.label}方式`"
        >
          <button
            v-for="o in sort.options"
            :key="o.key"
            type="button"
            :aria-pressed="sort.active === o.key"
            :class="sortClass(sort.active === o.key)"
            @click="emit('update:sort', o.key)"
          >
            {{ o.label }}
          </button>
        </div>
      </div>

      <div v-else class="ml-auto flex items-center gap-3">
        <span class="text-xs tabular-nums text-muted-foreground">{{ shown }} / {{ total }} 个</span>
        <button v-if="hasActive" type="button" :class="clearClass" @click="emit('clear')">清除筛选</button>
      </div>
    </div>

    <div v-if="visibleGroups.length" class="flex flex-wrap items-center gap-x-6 gap-y-2">
      <section
        v-for="g in visibleGroups"
        :key="g.key"
        class="flex flex-wrap items-center gap-2"
        :aria-label="`${g.label}筛选`"
      >
        <span class="shrink-0 text-xs font-medium text-muted-foreground">{{ g.label }}</span>
        <div class="flex flex-wrap items-center gap-1" role="group" :aria-label="`${g.label}筛选`">
          <button
            v-for="o in g.options"
            :key="o.key"
            type="button"
            :aria-pressed="g.active === o.key"
            :class="chipClass(g.active === o.key)"
            @click="pick(g.key, o.key)"
          >
            {{ o.label }}
            <span v-if="o.count !== undefined" class="text-[11px] font-normal tabular-nums opacity-60">{{ o.count }}</span>
          </button>
        </div>
      </section>

      <div v-if="sort" class="ml-auto flex items-center gap-3">
        <span class="text-xs tabular-nums text-muted-foreground">{{ shown }} / {{ total }} 个</span>
        <button v-if="hasActive" type="button" :class="clearClass" @click="emit('clear')">清除筛选</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

export interface PluginFilterOption { key: string; label: string; count?: number }
export interface PluginFilterGroup {
  key: string;
  label: string;
  active: string;
  /** 默认值（一般 'all'），偏离才算激活筛选 */
  default_key?: string;
  options: PluginFilterOption[];
}
export interface PluginFilterSort {
  label: string;
  active: string;
  options: Array<{ key: string; label: string }>;
}

const props = withDefaults(
  defineProps<{
    query: string;
    searchPlaceholder?: string;
    total: number;
    shown: number;
    /** 新用法：任意筛选组（市场 分类/价格） */
    groups?: PluginFilterGroup[];
    /** 排行分段（市场）；排序不计入清除筛选 */
    sort?: PluginFilterSort | null;
    /** 旧用法（插件中心 / 管理端）：分类 + 状态 + 价格 */
    category?: string;
    categories?: PluginFilterOption[];
    state?: string;
    states?: PluginFilterOption[];
    price?: string;
    prices?: PluginFilterOption[];
  }>(),
  { searchPlaceholder: '搜索插件名称、提供方、用途', sort: null },
);
const emit = defineEmits<{
  'update:query': [string];
  'update:group': [string, string];
  'update:sort': [string];
  'update:category': [string];
  'update:state': [string];
  'update:price': [string];
  clear: [];
}>();

const allGroups = computed<PluginFilterGroup[]>(() => {
  if (props.groups?.length) return props.groups;
  const legacy: PluginFilterGroup[] = [];
  if (props.categories) legacy.push({ key: 'category', label: '分类', active: props.category ?? 'all', options: props.categories });
  if (props.states) legacy.push({ key: 'state', label: '状态', active: props.state ?? 'all', options: props.states });
  if (props.prices) legacy.push({ key: 'price', label: '价格', active: props.price ?? 'all', options: props.prices });
  return legacy;
});

/** 做减法：零计数选项不占位（当前激活的保留，避免选中项消失）；整组只剩「全部」则整组不露 */
const visibleGroups = computed(() =>
  allGroups.value
    .map((g) => ({
      ...g,
      options: g.options.filter(
        (o) => o.count === undefined || o.key === (g.default_key ?? 'all') || o.count > 0 || o.key === g.active,
      ),
    }))
    .filter((g) => g.options.length > 1),
);

const hasActive = computed(
  () =>
    !!props.query.trim() ||
    allGroups.value.some((g) => g.active !== (g.default_key ?? 'all')),
);

const pick = (groupKey: string, optionKey: string) => {
  if (props.groups?.length) return emit('update:group', groupKey, optionKey);
  if (groupKey === 'category') return emit('update:category', optionKey);
  if (groupKey === 'state') return emit('update:state', optionKey);
  if (groupKey === 'price') return emit('update:price', optionKey);
};

const clearClass =
  'text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-sm';

const chipClass = (active: boolean) =>
  cn(
    'inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[13px] leading-none transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
    active
      ? 'border-primary bg-primary/10 font-medium text-primary'
      : 'border-border text-muted-foreground hover:border-ring/50 hover:bg-secondary/50 hover:text-foreground',
  );

const sortClass = (active: boolean) =>
  cn(
    'inline-flex h-7 items-center rounded-md px-3 text-[13px] leading-none transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
    active
      ? 'bg-background font-medium text-primary shadow-sm ring-1 ring-border/60'
      : 'text-muted-foreground hover:text-foreground',
  );
</script>
