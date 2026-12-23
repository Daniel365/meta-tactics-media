<template>
  <!-- 模型选择框（统一封装）：点击选择框，下拉面板锚定其下方展开（ModelPickerDialog），成片/封面/一稿多吃/工作台规则复用 -->
  <div
    ref="fieldRef"
    class="flex cursor-pointer items-center gap-3 rounded-[12px] border border-border p-2.5 transition-colors hover:border-primary/50"
    :class="open ? 'border-primary/60 ring-2 ring-primary/20' : ''"
    role="button"
    tabindex="0"
    aria-haspopup="dialog"
    :aria-expanded="open"
    data-model-picker-field
    @click="open = !open"
    @keydown.enter.prevent="open = !open"
    @keydown.space.prevent="open = !open"
  >
    <span class="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-primary/10 text-[15px] font-semibold text-primary">{{ (selected?.label || '模').slice(0, 1) }}</span>
    <span class="grid min-w-0 flex-1 gap-0.5">
      <strong class="truncate text-[13.5px] font-semibold">{{ selected?.label || '未选择模型' }}</strong>
      <small class="truncate text-[11px] text-muted-foreground">{{ summary }}</small>
    </span>
    <ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground transition-transform" :class="open ? 'rotate-180' : ''" />
    <ModelPickerDialog
      v-model="open"
      :groups="groups"
      :selected-key="selectedKey"
      :title="title"
      :description="description"
      :anchor="fieldRef"
      @select="emit('select', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next';
import type { ModelOptionGroup } from '~/constants/catalog';

const props = withDefaults(defineProps<{
  groups: ModelOptionGroup[];
  selectedKey: string;
  title?: string;
  description?: string;
}>(), { title: '', description: undefined });

const emit = defineEmits<{ select: [string] }>();
const open = ref(false);
const fieldRef = ref<HTMLElement | null>(null);

const USAGE_LABEL: Record<string, string> = { video: '视频模型', image: '图片模型', text: '文本模型' };
const selected = computed(() => {
  for (const g of props.groups) {
    const hit = g.options.find((o) => o.key === props.selectedKey);
    if (hit) return { ...hit, groupLabel: g.label };
  }
  return undefined;
});
const summary = computed(() => {
  if (!selected.value) return '点击选择框从下拉里选用';
  const provider = selected.value.providerLabel
    || (selected.value.groupLabel === '内置'
      ? '即梦'
      : selected.value.groupLabel === '自定义'
        ? (selected.value.hint || '自建')
        : selected.value.groupLabel.replace(/^字幕断句（文本）· /, ''));
  const usage = selected.value.usage ? USAGE_LABEL[selected.value.usage] || selected.value.usage : '';
  return [provider, usage].filter(Boolean).join(' · ') || '点击选择框更换';
});
</script>
