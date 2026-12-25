<template>
  <!--
    音色选择下拉：与数字人选择同一形态（PickerDialogShell，锚定选择框），
    标题「共 N 个，可先试听再选用」、搜索、全部/平台/我的专属/女声/男声、两列卡片点击即选用、试听、已选。
    试听为浏览器样例语音（后端无试听合成接口时），与成片音色不完全一致，页面明示。
  -->
  <PickerDialogShell
    :model-value="modelValue"
    :title="`选择音色（共 ${items.length} 个，可先试听再选用）`"
    description="点击卡片即选用。试听为浏览器样例语音，与成片实际音色不完全一致，不扣积分。"
    :anchor="anchor"
    v-model:search="search"
    search-placeholder="搜索音色名称或标签…"
    :filters="filters"
    v-model:active-filter="activeFilter"
    filter-label="音色筛选"
    :shown="shown.length"
    :total="filtered.length"
    empty-title="没有符合条件的音色"
    empty-description="换个关键词或切回「全部」看看；未标注性别的音色只在「全部」中出现。"
    @update:model-value="onOpenChange"
    @load-more="visibleCount += PAGE_SIZE"
  >
    <div class="grid gap-2.5 sm:grid-cols-2" data-voice-picker>
      <article
        v-for="v in shown"
        :key="v.key"
        class="grid cursor-pointer content-start gap-2 rounded-[12px] border bg-background p-3 transition-all hover:border-primary/60 hover:shadow-md"
        :class="v.key === selectedKey ? 'border-primary ring-2 ring-primary/30' : 'border-border'"
        role="button"
        tabindex="0"
        :aria-label="`选用 ${v.label}`"
        @click="pick(v)"
        @keydown.enter.prevent="pick(v)"
        @keydown.space.prevent="pick(v)"
      >
        <div class="flex items-start gap-2.5">
          <span
            class="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[15px] font-semibold"
            :class="normalizeVoiceGender(v.gender) === 'male' ? 'bg-sky-500/15 text-sky-600' : 'bg-rose-500/15 text-rose-600'"
          >{{ v.label.slice(0, 1) }}</span>
          <div class="grid min-w-0 flex-1 gap-0.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <strong class="truncate text-[13.5px] font-semibold">{{ v.label }}</strong>
              <Badge v-if="normalizeVoiceGender(v.gender)" tone="muted">{{ GENDER_LABEL[normalizeVoiceGender(v.gender)] }}</Badge>
              <Badge tone="outline">{{ v.workspace_id ? '我的专属' : '平台' }}</Badge>
              <span
                v-if="v.key === selectedKey"
                class="rounded-full bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground"
              >✓ 已选</span>
            </div>
            <small class="truncate text-[11px] text-muted-foreground">
              {{ v.description || v.key }}
            </small>
          </div>
        </div>
        <div class="flex gap-1.5">
          <Button size="sm" variant="outline" class="flex-1" :aria-label="`试听 ${v.label}`" @click.stop="togglePreview(v)">
            {{ previewingKey === v.key ? '■ 停止' : '▶ 试听' }}
          </Button>
        </div>
      </article>
    </div>
  </PickerDialogShell>
</template>

<script setup lang="ts">
import { GENDER_LABEL, normalizeVoiceGender, type TtsVoice } from '~/composables/useTtsVoices';

const props = defineProps<{
  modelValue: boolean;
  /** 可选音色：与音色页同源（useTtsVoices.selectable） */
  items: TtsVoice[];
  selectedKey: string;
  /** 触发选择框元素，下拉面板锚定其下方 */
  anchor?: HTMLElement | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [boolean];
  select: [TtsVoice];
}>();

const PAGE_SIZE = 20;
const search = ref('');
const activeFilter = ref('all');
const visibleCount = ref(PAGE_SIZE);

const filters = computed(() => [
  { key: 'all', label: '全部', count: props.items.length },
  { key: 'platform', label: '平台', count: props.items.filter((v) => !v.workspace_id).length },
  { key: 'mine', label: '我的专属', count: props.items.filter((v) => !!v.workspace_id).length },
  { key: 'female', label: '女声', count: props.items.filter((v) => normalizeVoiceGender(v.gender) === 'female').length },
  { key: 'male', label: '男声', count: props.items.filter((v) => normalizeVoiceGender(v.gender) === 'male').length },
]);

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return props.items.filter((v) => {
    if (activeFilter.value === 'mine' && !v.workspace_id) return false;
    if (activeFilter.value === 'platform' && v.workspace_id) return false;
    if (activeFilter.value === 'female' && normalizeVoiceGender(v.gender) !== 'female') return false;
    if (activeFilter.value === 'male' && normalizeVoiceGender(v.gender) !== 'male') return false;
    if (q && !`${v.label} ${v.key} ${v.description} ${v.workspace_id ? '我的专属' : '平台'}`.toLowerCase().includes(q)) return false;
    return true;
  });
});
const shown = computed(() => filtered.value.slice(0, visibleCount.value));

watch([search, activeFilter], () => { visibleCount.value = PAGE_SIZE; });

/* ---------------- 试听（浏览器样例语音） ---------------- */
const previewingKey = ref('');
const stopPreview = () => {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  previewingKey.value = '';
};
const togglePreview = (v: TtsVoice) => {
  if (previewingKey.value === v.key) { stopPreview(); return; }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(`你好，我是${v.label}，这是音色试听。欢迎使用元弈梦媒。`);
  utter.lang = 'zh-CN';
  utter.pitch = normalizeVoiceGender(v.gender) === 'male' ? 0.85 : 1.1;
  const baseName = v.key.replace(/[（(].*$/, '').trim().toLowerCase();
  const voices = window.speechSynthesis.getVoices();
  utter.voice = voices.find((x) => baseName && x.name.toLowerCase().includes(baseName))
    ?? voices.find((x) => x.lang?.toLowerCase().startsWith('zh'))
    ?? null;
  utter.onend = () => { previewingKey.value = ''; };
  utter.onerror = () => { previewingKey.value = ''; };
  previewingKey.value = v.key;
  window.speechSynthesis.speak(utter);
};

const pick = (v: TtsVoice) => {
  stopPreview();
  emit('select', v);
  emit('update:modelValue', false);
};

const onOpenChange = (open: boolean) => {
  if (!open) stopPreview();
  emit('update:modelValue', open);
};

onBeforeUnmount(stopPreview);
</script>
