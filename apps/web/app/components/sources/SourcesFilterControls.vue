<template>
  <!--
    筛选控件主体：抽屉 / 左侧栏 / 主区 三处共用同一份模板，
    控件通过 emit 写回父层的共享 filters，不建本地副本（P0 红线：单一状态源）。
    这样上面筛选条和下面左侧栏读的是同一份 state，不会再出现「上面选了下面不跟」。
  -->
  <div class="grid gap-3.5" data-filter-controls>
    <!-- 搜索：直接读写共享 keyword -->
    <section class="grid gap-1.5">
      <Label label="搜索" />
      <SearchBox
        :model-value="filters.keyword"
        size="sm"
        placeholder="搜索标题、作者、关键词（含历史）"
        test-id="drawer-keyword"
        @update:model-value="setField('keyword', String($event))"
      />
    </section>

    <!-- 选题 / 内容来源 / 类型 -->
    <section
      v-for="group in FACET_GROUPS"
      :key="group.key"
      class="grid gap-1.5"
      :data-testid="`facet-${group.key}`"
    >
      <Label :label="group.label" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          :data-testid="`facet-${group.key}-all`"
          :aria-pressed="groupValues(group.key).length === 0"
          :class="chipClass(groupValues(group.key).length === 0)"
          @click="clearGroup(group.key)"
        >{{ group.allLabel }}</button>
        <button
          v-for="item in group.items"
          :key="item.key"
          type="button"
          :data-testid="`facet-${group.key}-${item.key}`"
          :aria-pressed="groupValues(group.key).includes(item.key)"
          :class="chipClass(groupValues(group.key).includes(item.key))"
          :title="item.hint"
          @click="toggleFacet(group.key, item.key)"
        >
          {{ item.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ countByTaxonomy(group.key, item.key) }}</span>
        </button>
      </div>
    </section>

    <!-- 精确形态（热点分析图9下钻同口径） -->
    <section class="grid gap-1.5" data-testid="facet-form">
      <Label label="形态" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="form-all"
          :aria-pressed="filters.forms.length === 0"
          :class="chipClass(filters.forms.length === 0)"
          @click="setField('forms', [])"
        >全部形态</button>
        <button
          v-for="opt in FORM_OPTIONS"
          :key="opt.key"
          type="button"
          :data-testid="`form-${opt.key}`"
          :aria-pressed="filters.forms.includes(opt.key)"
          :class="chipClass(filters.forms.includes(opt.key))"
          @click="toggleForm(opt.key)"
        >{{ opt.label }}</button>
      </div>
    </section>

    <!-- 平台多选 -->
    <section class="grid gap-1.5">
      <Label label="平台" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="platform-all"
          :aria-pressed="filters.platforms.length === 0"
          :class="chipClass(filters.platforms.length === 0)"
          @click="togglePlatform('all')"
        >全部</button>
        <button
          v-for="p in SOURCE_PLATFORMS"
          :key="p.key"
          type="button"
          :data-testid="`platform-${p.key}`"
          :aria-pressed="filters.platforms.includes(p.key)"
          :class="chipClass(filters.platforms.includes(p.key))"
          @click="togglePlatform(p.key)"
        >
          {{ p.label }}<span class="ml-1 font-mono text-[9.5px] opacity-70">{{ countByPlatform(p.key) }}</span>
        </button>
      </div>
    </section>

    <!-- 发布时间 -->
    <section class="grid gap-1.5">
      <Label label="发布时间" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="opt in DAYS_OPTIONS"
          :key="opt"
          type="button"
          :data-testid="`days-${opt}`"
          :aria-pressed="filters.days === opt"
          :class="chipClass(filters.days === opt)"
          @click="setField('days', opt)"
        >{{ opt }}</button>
      </div>
    </section>

    <!-- 排序 -->
    <section class="grid gap-1.5">
      <Label label="排序" />
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="opt in sortOptions"
          :key="opt.key"
          type="button"
          :data-testid="`sort-${opt.key}`"
          :aria-pressed="filters.sort === opt.key"
          :class="chipClass(filters.sort === opt.key)"
          @click="setField('sort', opt.key)"
        >{{ opt.label }}</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import {
  DAYS_OPTIONS,
  FACET_GROUPS,
  FORM_OPTIONS,
  SOURCE_PLATFORMS,
  type SourcesFilterState,
} from '~/composables/useSourcesFilter';

type FacetKey = 'topic' | 'source' | 'kind';

const props = defineProps<{
  filters: SourcesFilterState;
  countByPlatform: (key: string) => number;
  countByTaxonomy: (groupKey: FacetKey, itemKey: string) => number;
}>();

const emit = defineEmits<{
  'update:filters': [value: SourcesFilterState];
}>();

const sortOptions = [
  { key: 'heat' as const, label: '互动热度' },
  { key: 'ratio' as const, label: '赞粉比' },
  { key: 'new' as const, label: '最新发布' },
];

const FIELD: Record<FacetKey, 'topics' | 'contents' | 'kinds'> = {
  topic: 'topics',
  source: 'contents',
  kind: 'kinds',
};

const setField = <K extends keyof SourcesFilterState>(field: K, value: SourcesFilterState[K]) => {
  emit('update:filters', { ...props.filters, [field]: value });
};

const groupValues = (key: FacetKey) => props.filters[FIELD[key]];

const toggleFacet = (group: FacetKey, itemKey: string) => {
  const field = FIELD[group];
  const current = props.filters[field];
  const next = current.includes(itemKey)
    ? current.filter((v) => v !== itemKey)
    : [...current, itemKey];
  setField(field, next);
};

const clearGroup = (group: FacetKey) => setField(FIELD[group], []);

const toggleForm = (key: string) => {
  const forms = props.filters.forms.includes(key)
    ? props.filters.forms.filter((f) => f !== key)
    : [...props.filters.forms, key];
  setField('forms', forms);
};

const togglePlatform = (key: string) => {
  const platforms = key === 'all'
    ? []
    : props.filters.platforms.includes(key)
      ? props.filters.platforms.filter((p) => p !== key)
      : [...props.filters.platforms, key];
  setField('platforms', platforms);
};

const chipClass = (active: boolean) => cn(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
  active ? 'border-foreground bg-foreground font-semibold text-background' : 'border-border text-muted-foreground hover:border-ring',
);
</script>
