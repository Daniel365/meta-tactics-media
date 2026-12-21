<template>
  <!--
    素材库筛选控件：左侧栏与窄屏折叠区共用这一份模板。
    所有控件即时写回父层 filters（不再有「应用筛选」按钮），
    和选题页 SourcesFilterControls 保持同一套交互口径。
  -->
  <div class="grid gap-3.5" data-library-filter-controls>
    <SearchBox
      :model-value="keyword"
      size="sm"
      placeholder="搜索标题、作者或链接"
      test-id="library-keyword"
      @update:model-value="emit('update:keyword', String($event ?? ''))"
    />

    <section class="grid gap-1.5">
      <Label label="来源" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          :aria-pressed="!modelValue.sources.length"
          :class="chipClass(!modelValue.sources.length)"
          @click="emit('update:modelValue', { ...modelValue, sources: [] })"
        >全部来源<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ total }}</span></button>
        <button
          v-for="g in platformGroups"
          :key="`s-${g.value}`"
          type="button"
          :aria-pressed="modelValue.sources.includes(g.value)"
          :class="chipClass(modelValue.sources.includes(g.value))"
          @click="toggle('sources', g.value)"
        >
          <span class="h-1.5 w-1.5 rounded-full" :class="sourceColor(g.value)" />{{ g.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ g.count }}</span>
        </button>
      </div>
    </section>

    <section class="grid gap-1.5">
      <Label label="类型" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          :aria-pressed="!modelValue.types.length"
          :class="chipClass(!modelValue.types.length)"
          @click="emit('update:modelValue', { ...modelValue, types: [] })"
        >全部类型</button>
        <button
          v-for="g in typeGroups"
          :key="`t-${g.value}`"
          type="button"
          :aria-pressed="modelValue.types.includes(g.value)"
          :class="chipClass(modelValue.types.includes(g.value))"
          @click="toggle('types', g.value)"
        >
          {{ g.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ g.count }}</span>
        </button>
      </div>
    </section>

    <section class="grid gap-1.5">
      <Label label="收藏" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="option in favoriteOptions"
          :key="option.value"
          type="button"
          :aria-pressed="modelValue.favorite === option.value"
          :class="chipClass(modelValue.favorite === option.value)"
          @click="emit('update:modelValue', { ...modelValue, favorite: option.value })"
        >
          <Star v-if="option.value === 'true'" class="h-3 w-3" :class="modelValue.favorite === 'true' ? 'fill-current' : ''" />
          {{ option.label }}<span v-if="option.value === 'true'" class="ml-1 font-mono text-[9.5px] opacity-70">{{ favoriteCount }}</span>
        </button>
      </div>
    </section>

    <section class="grid gap-1.5">
      <Label label="采集时间" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="option in rangeOptions"
          :key="option.value"
          type="button"
          :aria-pressed="modelValue.range === option.value"
          :class="chipClass(modelValue.range === option.value)"
          @click="emit('update:modelValue', { ...modelValue, range: option.value })"
        >{{ option.label }}</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { Star } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { sourceColor } from './shared';
import type { FavoriteFilter, LibraryFilters, RangeFilter, SideTreeGroup } from './shared';

const props = defineProps<{
  modelValue: LibraryFilters;
  keyword: string;
  total: number;
  favoriteCount: number;
  platformGroups: SideTreeGroup[];
  typeGroups: SideTreeGroup[];
}>();

const emit = defineEmits<{
  'update:modelValue': [LibraryFilters];
  'update:keyword': [string];
}>();

const favoriteOptions: { value: FavoriteFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'true', label: '已收藏' },
  { value: 'false', label: '未收藏' },
];
const rangeOptions: { value: RangeFilter; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
];

const toggle = (field: 'sources' | 'types', value: string) => {
  const current = props.modelValue[field];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  emit('update:modelValue', { ...props.modelValue, [field]: next });
};

const chipClass = (active: boolean) => cn(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
  active ? 'border-foreground bg-foreground font-semibold text-background' : 'border-border text-muted-foreground hover:border-ring',
);
</script>
