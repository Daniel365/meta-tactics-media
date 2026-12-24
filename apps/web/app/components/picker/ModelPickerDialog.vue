<template>
  <!--
    模型选择下拉（统一封装，锚定选择框）：左侧供应商、右侧模型，点击模型卡片即选用。
    供应商读结构化字段 providerSlug/providerLabel/origin（modelOptionGroups 产出），
    不再从组名反解析；仅旧分组缺结构化字段时走组名兜底。搜索/用途筛选/已选与
    数字人、音色选择同一形态（PickerDialogShell）。
  -->
  <PickerDialogShell
    :model-value="modelValue"
    :title="title || `选择模型（共 ${allItems.length} 个）`"
    :description="description"
    v-model:search="search"
    search-placeholder="搜索模型名称、供应商或标签…"
    :filters="filters"
    v-model:active-filter="activeFilter"
    filter-label="模型用途筛选"
    :shown="shown.length"
    :total="filtered.length"
    empty-title="没有符合条件的模型"
    empty-description="换个关键词、切回「全部」用途，或在左侧切换供应商看看。"
    :anchor="anchor"
    :min-width="680"
    :max-width="860"
    split-scroll
    @update:model-value="emit('update:modelValue', $event)"
    @load-more="visibleCount += PAGE_SIZE"
  >
    <!-- 按面板宽度（容器查询）分档，不看视口：窄面板单列+顶部横向供应商条，≥560 左右分栏 -->
    <div class="grid max-h-[min(480px,56vh)] min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 @min-[560px]:grid-cols-[212px_minmax(0,1fr)] @min-[560px]:grid-rows-[minmax(0,1fr)]" data-model-picker>
      <!-- 左侧：供应商（自身 overflow 独立滚动，不与右侧同步；悬停 title 看全名；已选为右上角对勾） -->
      <nav class="flex min-h-0 min-w-0 gap-1.5 overflow-x-auto overscroll-contain pb-1 @min-[560px]:h-full @min-[560px]:flex-col @min-[560px]:overflow-x-hidden @min-[560px]:overflow-y-auto @min-[560px]:pb-0 @min-[560px]:pr-1" aria-label="供应商">
        <button
          v-for="p in providers"
          :key="p.key"
          type="button"
          :title="p.label"
          class="relative flex shrink-0 items-center gap-2 rounded-[10px] border px-3 py-2 text-left text-[12.5px] transition-colors @min-[560px]:w-full"
          :class="[
            activeProvider === p.key
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
            p.hasSelected ? 'pr-7' : '',
          ]"
          :aria-pressed="activeProvider === p.key"
          @click="activeProvider = p.key"
        >
          <ProviderIcon v-if="p.key !== 'all'" :provider-key="p.key" :provider-label="p.label" :size="24" />
          <span v-else class="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-secondary text-[12px] font-semibold text-foreground">全</span>
          <span class="min-w-0 flex-1 truncate">{{ p.label }}</span>
          <span class="shrink-0 text-[11px] text-muted-foreground">{{ p.count }}</span>
          <span v-if="p.hasSelected" class="absolute right-1.5 top-1.5 grid h-[18px] w-[18px] place-items-center rounded-full bg-primary text-primary-foreground" aria-label="已选模型在此供应商">
            <Check class="h-3 w-3" />
          </span>
        </button>
      </nav>

      <!-- 右侧：模型（自身 overflow 独立滚动，滚右侧不带动左侧） -->
      <div class="grid min-h-0 min-w-0 content-start gap-2.5 overflow-y-auto overscroll-contain pr-1 @min-[760px]:grid-cols-2">
        <article
          v-for="m in shown"
          :key="m.key"
          class="relative grid min-w-0 cursor-pointer content-start gap-2 rounded-[12px] border bg-background p-3 transition-all hover:border-primary/60 hover:shadow-md" 
          :class="m.key === selectedKey ? 'border-primary ring-2 ring-primary/30' : 'border-border'"
          role="button"
          tabindex="0"
          :aria-label="`选用 ${m.label}`"
          @click="pick(m)"
          @keydown.enter.prevent="pick(m)"
          @keydown.space.prevent="pick(m)"
        >
          <div class="flex items-start gap-2.5">
            <ProviderIcon :provider-key="m.providerKey" :provider-label="m.providerLabel" :name="m.label" :size="40" />
            <div class="grid min-w-0 flex-1 gap-1">
              <!-- 名称独占一行截断，已选时右侧留白避开右上角对勾；徽标另起一行不挤名称 -->
              <strong class="block min-w-0 truncate text-[13.5px] font-semibold" :class="m.key === selectedKey ? 'pr-7' : ''" :title="m.label">{{ m.label }}</strong>
              <div v-if="m.usage || m.isCustom" class="flex flex-wrap items-center gap-1.5">
                <Badge v-if="m.usage" tone="muted">{{ USAGE_LABEL[m.usage] || m.usage }}</Badge>
                <Badge v-if="m.isCustom" tone="outline">自定义</Badge>
              </div>
              <small class="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{{ m.providerLabel }}<template v-if="m.description"> · {{ m.description }}</template></small>
            </div>
          </div>
          <span v-if="m.key === selectedKey" class="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-primary text-primary-foreground" aria-label="已选">
            <Check class="h-3.5 w-3.5" />
          </span>
        </article>
      </div>
    </div>
  </PickerDialogShell>
</template>

<script setup lang="ts">
import { Check } from 'lucide-vue-next';
import type { ModelOptionGroup } from '~/constants/catalog';

const props = withDefaults(defineProps<{
  modelValue: boolean;
  /** 模型分组（modelOptionGroups 产物）：结构化 providerSlug/providerLabel 派生左侧供应商列 */
  groups: ModelOptionGroup[];
  selectedKey: string;
  title?: string;
  description?: string;
  /** 触发选择框元素，下拉面板锚定其下方 */
  anchor?: HTMLElement | null;
}>(), { title: '', description: '左侧选供应商，点击模型卡片即选用；搜索可跨供应商查找。', anchor: null });

const emit = defineEmits<{
  'update:modelValue': [boolean];
  select: [string];
}>();

const USAGE_LABEL: Record<string, string> = { video: '视频', image: '图片', text: '文本' };
const PAGE_SIZE = 30;
const search = ref('');
const activeFilter = ref('all');
const activeProvider = ref('all');
const visibleCount = ref(PAGE_SIZE);

interface PickerModel {
  key: string;
  label: string;
  providerKey: string;
  providerLabel: string;
  usage?: string;
  description?: string;
  isCustom: boolean;
  searchText: string;
}

/** 分组 → 供应商：结构化 providerSlug 分组，providerLabel 展示，origin 判自定义徽标 */
const allItems = computed<PickerModel[]>(() => {
  const items: PickerModel[] = [];
  for (const g of props.groups) {
    for (const o of g.options) {
      // 隐藏/停用（单模型展示开关关、或引擎整体停用）不进选择；当前已选保留并可看见停用状态
      if (o.enabled === false && o.key !== props.selectedKey) continue;
      // 结构化字段优先；旧分组（无 providerSlug）才走组名兜底解析
      let providerLabel = o.providerLabel || g.providerLabel || '';
      let providerKey = o.providerSlug || g.providerSlug || '';
      const origin = o.origin || g.origin || '';
      if (!providerLabel) {
        providerLabel = g.label;
        if (g.label === '内置') providerLabel = '即梦';
        else if (g.label === '自定义') providerLabel = o.hint || '自建';
        else if (g.label.startsWith('字幕断句（文本）· ')) providerLabel = g.label.slice('字幕断句（文本）· '.length);
      }
      if (!providerKey) providerKey = providerLabel;
      const isCustom = origin ? !['platform', 'template'].includes(origin) : g.label === '自定义';
      // 模型名不拼供应商前缀（存量 label 可能带「供应商 · 」）：只留模型名，供应商在副标题
      const prefix = `${providerLabel} · `;
      const name = o.label.startsWith(prefix) ? o.label.slice(prefix.length) : o.label;
      items.push({
        key: o.key,
        label: name,
        providerKey,
        providerLabel,
        usage: o.usage,
        description: o.description,
        isCustom,
        searchText: `${o.label} ${o.key} ${providerLabel} ${o.hint ?? ''} ${o.description ?? ''}`.toLowerCase(),
      });
    }
  }
  return items;
});

const providers = computed(() => {
  const map = new Map<string, { key: string; label: string; count: number; hasSelected: boolean }>();
  for (const m of allItems.value) {
    const p = map.get(m.providerKey) ?? { key: m.providerKey, label: m.providerLabel, count: 0, hasSelected: false };
    p.count += 1;
    if (m.key === props.selectedKey) p.hasSelected = true;
    map.set(m.providerKey, p);
  }
  return [
    { key: 'all', label: '全部供应商', count: allItems.value.length, hasSelected: false },
    ...map.values(),
  ];
});

const filters = computed(() => {
  const usages = [...new Set(allItems.value.map((m) => m.usage).filter(Boolean))] as string[];
  return [
    { key: 'all', label: '全部', count: allItems.value.length },
    ...usages.map((u) => ({
      key: u,
      label: USAGE_LABEL[u] || u,
      count: allItems.value.filter((m) => m.usage === u).length,
    })),
  ];
});

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return allItems.value.filter((m) => {
    // 搜索跨供应商；无搜索词时按左侧供应商过滤
    if (!q && activeProvider.value !== 'all' && m.providerKey !== activeProvider.value) return false;
    if (activeFilter.value !== 'all' && m.usage !== activeFilter.value) return false;
    if (q && !m.searchText.includes(q)) return false;
    return true;
  });
});
const shown = computed(() => filtered.value.slice(0, visibleCount.value));

watch([search, activeFilter, activeProvider], () => { visibleCount.value = PAGE_SIZE; });

/** 每次打开：清搜索、定位到已选模型所在供应商 */
watch(() => props.modelValue, (open) => {
  if (!open) return;
  search.value = '';
  activeFilter.value = 'all';
  const sel = allItems.value.find((m) => m.key === props.selectedKey);
  activeProvider.value = sel ? sel.providerKey : 'all';
});

const pick = (m: PickerModel) => {
  emit('select', m.key);
  emit('update:modelValue', false);
};
</script>
