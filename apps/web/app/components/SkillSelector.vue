<template>
  <!--
    技能选择（参考模型选择）：选择框 + 锚定其下方的下拉面板（SkillPickerDialog，
    左来源右技能、搜索/筛选、点击卡片勾选多选）。variant=button 为页头紧凑框，
    variant=inline 为页面内整宽框；两者同一选择形态，不再用抽屉/平铺 chips。
  -->
  <div v-if="variant === 'inline'" class="grid gap-1.5" data-skill-inline>
    <div class="flex flex-wrap items-center gap-2 text-[12px] text-muted">
      {{ label || '技能' }}
      <span class="font-mono text-[10.5px] opacity-70">{{ selectedIds.length }}/{{ skills.length }}</span>
    </div>
    <div
      ref="fieldRef"
      class="flex cursor-pointer items-center gap-3 rounded-[12px] border border-border p-2.5 transition-colors hover:border-primary/50"
      :class="open ? 'border-primary/60 ring-2 ring-primary/20' : ''"
      role="button"
      tabindex="0"
      aria-haspopup="dialog"
      :aria-expanded="open"
      data-skill-picker-field
      @click="open = !open"
      @keydown.enter.prevent="open = !open"
      @keydown.space.prevent="open = !open"
    >
      <span class="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-primary/10 text-primary"><Sparkles class="h-4 w-4" /></span>
      <span class="grid min-w-0 flex-1 gap-0.5">
        <strong class="truncate text-[13.5px] font-semibold">{{ summaryTitle }}</strong>
        <small class="truncate text-[11px] text-muted-foreground">{{ summaryHint }}</small>
      </span>
      <ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground transition-transform" :class="open ? 'rotate-180' : ''" />
    </div>
  </div>

  <div
    v-else
    ref="fieldRef"
    class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] border border-border bg-background px-3 text-[12.5px] transition-colors hover:border-primary/50"
    :class="open ? 'border-primary/60 ring-2 ring-primary/20' : ''"
    role="button"
    tabindex="0"
    aria-haspopup="dialog"
    :aria-expanded="open"
    data-skill-quick-open
    @click="open = !open"
    @keydown.enter.prevent="open = !open"
    @keydown.space.prevent="open = !open"
  >
    <Sparkles class="h-3.5 w-3.5" />
    {{ label || '技能' }}
    <span class="font-mono text-[10.5px] opacity-70">{{ selectedIds.length }}/{{ skills.length }}</span>
    <ChevronDown class="h-3.5 w-3.5 text-muted-foreground transition-transform" :class="open ? 'rotate-180' : ''" />
  </div>

  <SkillPickerDialog
    v-model="open"
    :skills="skills"
    :selected-ids="selectedIds"
    :title="`${surfaceLabel}环节技能（已选 ${selectedIds.length} / 共 ${skills.length} 个）`"
    :anchor="fieldRef"
    @update:selected-ids="selectedIds = $event"
    @select-all="selectAll"
    @clear-all="clearAll"
  />
</template>

<script setup lang="ts">
import { ChevronDown, Sparkles } from 'lucide-vue-next';
import { SURFACE_LABEL, type SkillItem, type SkillSurface } from '~/composables/useSkills';

const props = withDefaults(
  defineProps<{
    surface: SkillSurface;
    size?: 'sm' | 'md';
    variant?: 'button' | 'inline';
    label?: string;
    /** 回填勾选项；缺省且当前无选中时默认全选该环节技能（跟 writing 现状一致） */
    initialSelected?: string[];
    /** 页面自己管默认值（如 writing 按规则配默认技能）时置 true：组件只校验失效 id，不默认全选 */
    noDefault?: boolean;
  }>(),
  { size: 'md', variant: 'button', label: '', noDefault: false },
);

/** v-model:skills —— 勾选的技能 id 数组，随请求以 skills[] 传给后端 */
const skillsModel = defineModel<string[]>('skills', { default: () => [] });

const selectedIds = computed<string[]>({
  get: () => skillsModel.value ?? [],
  set: (v: string[]) => {
    skillsModel.value = v;
  },
});

const api = useSkills();
const open = ref(false);
const fieldRef = ref<HTMLElement | null>(null);
const loading = ref(false);
const skills = ref<SkillItem[]>([]);
const initialized = ref(false);

const surfaceLabel = computed(() => SURFACE_LABEL[props.surface] ?? props.surface);
const selectedNames = computed(() =>
  selectedIds.value
    .map((id) => skills.value.find((s) => s.id === id))
    .filter(Boolean)
    .map((s) => (s as SkillItem).displayName || (s as SkillItem).name),
);
const summaryTitle = computed(() => {
  if (loading.value) return '技能加载中…';
  if (!skills.value.length) return `${surfaceLabel.value}环节还没有可用技能`;
  if (!selectedNames.value.length) return '未挂载技能';
  return selectedNames.value.slice(0, 3).join('、') + (selectedNames.value.length > 3 ? ` 等 ${selectedNames.value.length} 个` : '');
});
const summaryHint = computed(() =>
  skills.value.length
    ? '点击选择框从下拉里勾选，勾选即挂载'
    : '请联系管理员在后台「技能中心」启用或安装',
);

async function load() {
  loading.value = true;
  try {
    const res = await api.list(props.surface);
    skills.value = (res.skills ?? []).filter((s) => s.enabled);
    if (!initialized.value) {
      const preferred = props.initialSelected;
      if (preferred !== undefined) {
        // 回填：只保留仍在该环节且已启用的技能
        selectedIds.value = skills.value.filter((s) => preferred.includes(s.id)).map((s) => s.id);
      } else if (props.noDefault) {
        // 页面自己管默认值：只剔除失效 id，不覆盖页面已设的默认技能
        selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
      } else if (!selectedIds.value.length) {
        // 无回填且当前未选：默认全选
        selectedIds.value = skills.value.map((s) => s.id);
      } else {
        // 已有勾选：剔除失效 id
        selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
      }
      initialized.value = true;
    } else {
      selectedIds.value = selectedIds.value.filter((id) => skills.value.some((s) => s.id === id));
    }
  } catch (e: any) {
    skills.value = [];
    notify(`加载环节技能失败：${e?.message ?? '未知错误'}`);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function selectAll() {
  selectedIds.value = skills.value.map((s) => s.id);
}
function clearAll() {
  selectedIds.value = [];
}
</script>
