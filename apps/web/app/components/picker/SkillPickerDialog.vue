<template>
  <!--
    技能选择下拉（参考模型选择）：左侧来源、右侧技能卡片，点击卡片勾选/取消（多选，不关面板）。
    锚定选择框下方展开，搜索/筛选与模型、音色、数字人同一形态（PickerDialogShell）。
  -->
  <PickerDialogShell
    :model-value="modelValue"
    :title="title || `选择技能（已选 ${selectedIds.length} / 共 ${skills.length} 个）`"
    description="左侧选来源，点击技能卡片勾选或取消，可多选；勾选即挂载，生成时按这些技能的写法来做。"
    v-model:search="search"
    search-placeholder="搜索技能名称或描述…"
    :filters="filters"
    v-model:active-filter="activeFilter"
    filter-label="技能筛选"
    :shown="shown.length"
    :total="filtered.length"
    empty-title="没有符合条件的技能"
    empty-description="换个关键词、切回「全部」，或在左侧切换来源看看。"
    :anchor="anchor"
    :min-width="680"
    :max-width="860"
    split-scroll
    footer-hint="点击卡片勾选 / 取消 · 可多选"
    @update:model-value="emit('update:modelValue', $event)"
    @load-more="visibleCount += PAGE_SIZE"
  >
    <template #filter-extra>
      <span class="ml-auto flex items-center gap-2.5 text-[12px]">
        <button type="button" class="text-accent hover:underline" @click="emit('select-all')">全选</button>
        <button type="button" class="text-accent hover:underline" @click="emit('clear-all')">清空</button>
      </span>
    </template>

    <!-- 按面板宽度（容器查询）分档，不看视口：窄面板单列+顶部横向来源条，≥560 左右分栏 -->
    <div class="grid max-h-[min(480px,56vh)] min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 @min-[560px]:grid-cols-[212px_minmax(0,1fr)] @min-[560px]:grid-rows-[minmax(0,1fr)]" data-skill-picker>
      <!-- 左侧：来源（自身 overflow 独立滚动，不与右侧同步；悬停 title 看全名；只显示总数，已选看顶部筛选与右侧卡片对勾） -->
      <nav class="flex min-h-0 min-w-0 gap-1.5 overflow-x-auto overscroll-contain pb-1 @min-[560px]:h-full @min-[560px]:flex-col @min-[560px]:overflow-x-hidden @min-[560px]:overflow-y-auto @min-[560px]:pb-0 @min-[560px]:pr-1" aria-label="技能来源">
        <button
          v-for="c in categories"
          :key="c.key"
          type="button"
          :title="c.label"
          class="flex shrink-0 items-center gap-1.5 rounded-[10px] border px-2 py-2 text-left text-[12.5px] transition-colors @min-[560px]:w-full"
          :class="activeCategory === c.key
            ? 'border-primary bg-primary/10 font-medium text-primary'
            : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground'"
          :aria-pressed="activeCategory === c.key"
          @click="activeCategory = c.key"
        >
          <span class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold text-foreground">{{ c.label.slice(0, 1) }}</span>
          <span class="min-w-0 flex-1 truncate">{{ c.label }}</span>
          <span class="shrink-0 text-[11px] text-muted-foreground">{{ c.count }}</span>
        </button>
      </nav>

      <!-- 右侧：技能（自身 overflow 独立滚动，滚右侧不带动左侧） -->
      <div class="grid min-h-0 min-w-0 content-start gap-2.5 overflow-y-auto overscroll-contain pr-1 @min-[760px]:grid-cols-2">
        <article
          v-for="s in shown"
          :key="s.id"
          class="relative grid min-w-0 cursor-pointer content-start gap-2 rounded-[12px] border bg-background p-3 transition-all hover:border-primary/60 hover:shadow-md" 
          :class="selectedIds.includes(s.id) ? 'border-primary ring-2 ring-primary/30' : 'border-border'"
          role="checkbox"
          :aria-checked="selectedIds.includes(s.id)"
          tabindex="0"
          :aria-label="`技能 ${displayName(s)}`"
          :data-skill-id="s.id"
          @click="toggle(s)"
          @keydown.enter.prevent="toggle(s)"
          @keydown.space.prevent="toggle(s)"
        >
          <div class="flex items-start gap-2.5">
            <span class="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-primary/10 text-[15px] font-semibold text-primary">{{ displayName(s).slice(0, 1) }}</span>
            <div class="grid min-w-0 flex-1 gap-0.5">
              <div class="flex flex-wrap items-center gap-1.5" :class="selectedIds.includes(s.id) ? 'pr-6' : ''">
                <strong class="min-w-0 max-w-full truncate text-[13.5px] font-semibold" :title="displayName(s)">{{ displayName(s) }}</strong>
                <Badge tone="muted">{{ s.scope === 'workspace' ? '我的技能' : '平台内置' }}</Badge>
              </div>
              <small class="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{{ s.description || '暂无描述' }}</small>
            </div>
          </div>
          <span v-if="selectedIds.includes(s.id)" class="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-primary text-primary-foreground" aria-label="已选">
            <Check class="h-3.5 w-3.5" />
          </span>
        </article>
      </div>
    </div>
  </PickerDialogShell>
</template>

<script setup lang="ts">
import { Check } from 'lucide-vue-next';
import type { SkillItem } from '~/composables/useSkills';

const props = withDefaults(defineProps<{
  modelValue: boolean;
  skills: SkillItem[];
  selectedIds: string[];
  title?: string;
  anchor?: HTMLElement | null;
}>(), { title: '', anchor: null });

const emit = defineEmits<{
  'update:modelValue': [boolean];
  'update:selectedIds': [string[]];
  'select-all': [];
  'clear-all': [];
}>();

const PAGE_SIZE = 30;
const search = ref('');
const activeFilter = ref('all');
const activeCategory = ref('all');
const visibleCount = ref(PAGE_SIZE);

const displayName = (s: SkillItem) => s.displayName || s.name;
const categoryOf = (s: SkillItem) => (s.scope === 'workspace' ? 'mine' : 'platform');

const categories = computed(() => {
  const defs = [
    { key: 'all', label: '全部技能' },
    { key: 'platform', label: '平台内置' },
    { key: 'mine', label: '我的技能' },
  ];
  return defs.map((d) => {
    const pool = d.key === 'all' ? props.skills : props.skills.filter((s) => categoryOf(s) === d.key);
    return { ...d, count: pool.length };
  }).filter((c) => c.key === 'all' || c.count > 0);
});

const filters = computed(() => [
  { key: 'all', label: '全部', count: props.skills.length },
  { key: 'selected', label: '已选', count: props.selectedIds.length },
  { key: 'unselected', label: '未选', count: props.skills.length - props.selectedIds.length },
]);

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return props.skills.filter((s) => {
    if (!q && activeCategory.value !== 'all' && categoryOf(s) !== activeCategory.value) return false;
    if (activeFilter.value === 'selected' && !props.selectedIds.includes(s.id)) return false;
    if (activeFilter.value === 'unselected' && props.selectedIds.includes(s.id)) return false;
    if (q && !`${displayName(s)} ${s.name} ${s.id} ${s.description ?? ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
});
const shown = computed(() => filtered.value.slice(0, visibleCount.value));

watch([search, activeFilter, activeCategory], () => { visibleCount.value = PAGE_SIZE; });
watch(() => props.modelValue, (open) => {
  if (!open) return;
  search.value = '';
  activeFilter.value = 'all';
  activeCategory.value = 'all';
});

const toggle = (s: SkillItem) => {
  emit('update:selectedIds', props.selectedIds.includes(s.id)
    ? props.selectedIds.filter((id) => id !== s.id)
    : [...props.selectedIds, s.id]);
};
</script>
