<template>
  <!--
    选择器共用壳（数字人 / 音色 / 模型统一）：锚定触发选择框的下拉面板，
    跟在选择框正下方、宽度与选择框对齐（下方空间不足时向上展开），不再居中弹窗。
    标题 → 搜索 → 筛选标签 → 卡片区（滚动）→ 加载更多；点卡片即选用（各选择器实现）。
    点面板外 / Esc 关闭；无 anchor 时回落为居中面板（兼容旧用法）。
  -->
  <Teleport to="body">
    <div
      v-if="modelValue"
      ref="panelRef"
      role="dialog"
      :aria-label="title"
      class="@container fixed z-[120] flex flex-col overflow-hidden rounded-[14px] border border-border bg-background shadow-2xl"
      :style="panelStyle"
      data-picker-dropdown
    >
      <div class="flex shrink-0 items-start gap-3 px-3 pb-2 pt-3.5 @min-[560px]:px-4">
        <div class="grid min-w-0 flex-1 gap-0.5">
          <strong class="truncate text-[14px] font-semibold">{{ title }}</strong>
          <p v-if="description" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ description }}</p>
        </div>
        <button
          type="button"
          class="grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          aria-label="关闭"
          @click="emit('update:modelValue', false)"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <div class="grid shrink-0 gap-2.5 border-b border-border px-3 pb-3 @min-[560px]:px-4">
        <div class="relative">
          <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref="searchRef"
            :value="search"
            type="search"
            :placeholder="searchPlaceholder"
            class="h-10 w-full rounded-[10px] border border-border bg-background pl-9 pr-3 text-[13px] outline-none placeholder:text-muted-foreground focus:border-primary/60 focus:ring-2 focus:ring-primary/20"
            @input="emit('update:search', ($event.target as HTMLInputElement).value)"
          />
        </div>

        <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="filterLabel">
          <button
            v-for="f in filters"
            :key="f.key"
            type="button"
            class="h-8 rounded-full border px-3.5 text-[12.5px] transition-colors"
            :class="activeFilter === f.key
              ? 'border-primary bg-primary/10 font-medium text-primary'
              : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground'"
            :aria-pressed="activeFilter === f.key"
            @click="emit('update:activeFilter', f.key)"
          >
            {{ f.label }}<template v-if="f.count !== undefined">（{{ f.count }}）</template>
          </button>
          <slot name="filter-extra" />
        </div>
      </div>

      <!-- splitScroll：左右两栏各自滚动（模型/技能），壳本身不滚，页脚固定；否则整块滚动（数字人/音色） -->
      <div
        class="min-h-0 flex-1 px-3 py-3 @min-[560px]:px-4"
        :class="splitScroll ? 'flex flex-col overflow-hidden' : 'space-y-3 overflow-y-auto overscroll-contain'"
      >
        <div v-if="$slots.preview" :class="splitScroll ? 'shrink-0 pb-3' : ''">
          <slot name="preview" />
        </div>

        <div v-if="!total" class="rounded-[12px] border border-dashed border-border px-4 py-10 text-center">
          <p class="text-[13px] font-medium">{{ emptyTitle }}</p>
          <p class="mt-1 text-[12px] leading-relaxed text-muted-foreground">{{ emptyDescription }}</p>
          <slot name="empty-action" />
        </div>
        <div v-else :class="splitScroll ? 'flex min-h-0 flex-1 flex-col' : ''">
          <slot />
        </div>

        <div v-if="total > shown" class="flex shrink-0 justify-center pt-2">
          <Button variant="outline" @click="emit('load-more')">
            加载更多（已加载 {{ shown }} / {{ total }}）
          </Button>
        </div>
        <p v-else-if="total" class="shrink-0 pt-2 text-center text-[11px] text-muted-foreground">
          已加载 {{ shown }} / {{ total }} · {{ footerHint }}
        </p>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { Search, X } from 'lucide-vue-next';

interface PickerFilter {
  key: string;
  label: string;
  count?: number;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    description?: string;
    search: string;
    searchPlaceholder: string;
    filters: PickerFilter[];
    activeFilter: string;
    filterLabel: string;
    shown: number;
    total: number;
    emptyTitle: string;
    emptyDescription: string;
    /** 触发选择框元素：面板锚定其正下方、宽度对齐；不传则居中 */
    anchor?: HTMLElement | null;
    /** 面板最小宽度（选择框较窄时如页头技能按钮，面板可比选择框宽，左缘仍对齐并钳制在视口内） */
    minWidth?: number;
    /** 面板最大宽度（选择框很宽时不无限拉伸，0 不限） */
    maxWidth?: number;
    footerHint?: string;
    /** 左右两栏选择器（模型/技能）：壳不整块滚动，左列与右列各自 overflow 独立滚动，互不同步 */
    splitScroll?: boolean;
  }>(),
  { description: '', anchor: null, minWidth: 0, maxWidth: 0, footerHint: '点击卡片即选用', splitScroll: false },
);

const emit = defineEmits<{
  'update:modelValue': [boolean];
  'update:search': [string];
  'update:activeFilter': [string];
  'load-more': [];
}>();

const panelRef = ref<HTMLElement | null>(null);
const searchRef = ref<HTMLInputElement | null>(null);
const panelStyle = ref<Record<string, string>>({});

/** 锚定定位：宽度 = 选择框宽度，左缘对齐（钳制在视口内）；下方不够放则向上展开 */
const updatePosition = () => {
  if (typeof window === 'undefined') return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const anchor = props.anchor;
  if (!anchor) {
    const width = Math.min(760, vw - 16);
    panelStyle.value = {
      left: `${Math.max(8, (vw - width) / 2)}px`,
      top: '8vh',
      width: `${width}px`,
      maxHeight: `${vh * 0.84}px`,
    };
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const cap = props.maxWidth || Number.POSITIVE_INFINITY;
  const width = Math.max(240, Math.min(Math.max(rect.width, props.minWidth || 0), cap, vw - 16));
  const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
  const below = vh - rect.bottom - 12;
  const above = rect.top - 12;
  // 高度只用所选方向的真实可用空间，不再保底 240 溢出视口；空间小则面板内滚动
  if (below >= 340 || below >= above) {
    panelStyle.value = {
      left: `${left}px`,
      top: `${rect.bottom + 6}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(160, Math.min(620, below))}px`,
    };
  } else {
    panelStyle.value = {
      left: `${left}px`,
      bottom: `${vh - rect.top + 6}px`,
      width: `${width}px`,
      maxHeight: `${Math.max(160, Math.min(620, above))}px`,
    };
  }
};

const onDocMouseDown = (e: MouseEvent) => {
  const target = e.target as Node;
  if (panelRef.value?.contains(target)) return;
  if (props.anchor?.contains(target)) return; // 选择框自身的点击负责开/关切换
  emit('update:modelValue', false);
};
const onKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') emit('update:modelValue', false);
};
/** 面板内部滚动（左右列各自滚动）不触发重定位，避免滚动时反复算位置发涩；只跟随页面滚动 */
const onScroll = (e: Event) => {
  if (panelRef.value?.contains(e.target as Node)) return;
  updatePosition();
};

watch(
  () => props.modelValue,
  async (open) => {
    if (typeof window === 'undefined') return;
    if (open) {
      updatePosition();
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', onScroll, true);
      document.addEventListener('mousedown', onDocMouseDown);
      document.addEventListener('keydown', onKeyDown);
      await nextTick();
      updatePosition();
      searchRef.value?.focus({ preventScroll: true });
    } else {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', onScroll, true); 
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    }
  },
);

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return;
  window.removeEventListener('resize', updatePosition);
  window.removeEventListener('scroll', onScroll, true);
  document.removeEventListener('mousedown', onDocMouseDown);
  document.removeEventListener('keydown', onKeyDown);
});
</script>
