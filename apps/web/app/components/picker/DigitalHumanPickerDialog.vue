<template>
  <!--
    数字人选择弹窗：复用 /digital-humans 的列表数据（useDigitalHumans.selectable，
    平台 + 我的专属（workspace_id 非空）、启用+已授权）与卡片形态，统一走弹窗选择，不再在成片页内联筛选+下拉。
    锚定选择框的下拉面板：标题（已加载/总数）、搜索、筛选标签、点击卡片即选用、试看、已选徽标、加载更多。
  -->
  <PickerDialogShell
    :model-value="modelValue"
    :title="`选择数字人形象（已加载 ${shown.length} / ${filtered.length}）`"
    description="平台数字人与我的专属均可出片：本地形象合成，非真口型驱动。点击卡片即选用，可先试看。"
    :anchor="anchor"
    v-model:search="search"
    search-placeholder="搜索形象名称或标签（如：商务、坐姿、国风）…"
    :filters="filters"
    v-model:active-filter="activeFilter"
    filter-label="数字人筛选"
    :shown="shown.length"
    :total="filtered.length"
    empty-title="没有符合条件的数字人"
    empty-description="换个关键词或切回「全部」看看；未标注性别的形象只在「全部」中出现。"
    @update:model-value="onOpenChange"
    @load-more="visibleCount += PAGE_SIZE"
  >
    <template #preview>
      <!-- 试看区：有样片视频播视频；没有则形象图动效 + 浏览器样例语音，明示非真口型 -->
      <div v-if="trial" class="flex flex-col gap-3 rounded-[12px] border border-border bg-secondary/40 p-3 sm:flex-row">
        <div class="relative aspect-[3/4] w-36 shrink-0 overflow-hidden rounded-[10px] bg-secondary">
          <video
            v-if="trialVideo"
            :src="trialVideo"
            class="h-full w-full object-cover"
            controls
            autoplay
            playsinline
          />
          <img
            v-else-if="imgOf(trial)"
            :src="imgOf(trial)"
            :alt="trial.name"
            class="trial-zoom h-full w-full object-cover"
          />
          <span v-else class="grid h-full w-full place-items-center text-[20px] font-semibold text-muted-foreground">{{ trial.name.slice(0, 1) }}</span>
          <span class="absolute left-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            {{ trialVideo ? '样片试看' : '形象合成 / 非真口型' }}
          </span>
        </div>
        <div class="grid min-w-0 flex-1 content-start gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <strong class="text-[14px] font-semibold">{{ trial.name }} · 试看</strong>
            <Badge v-if="normalizeGender(trial.gender)" tone="muted">{{ normalizeGender(trial.gender) === 'female' ? '女性' : '男性' }}</Badge>
            <Badge tone="outline">{{ trial.workspace_id ? '我的专属' : '平台' }}</Badge>
          </div>
          <p class="rounded-[8px] bg-black/70 px-2.5 py-1.5 text-[12.5px] text-white">{{ trialText }}</p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            <template v-if="trialVideo">样片为平台供给的试看视频，成片以所选音色与口播稿为准。</template>
            <template v-else>暂无样片视频：上方为形象图动效，语音为浏览器样例音色，仅供试看节奏；成片配音以所选音色为准，非真口型驱动。</template>
          </p>
          <div class="flex flex-wrap gap-1.5">
            <Button v-if="!trialVideo" size="sm" variant="outline" @click="toggleTrialVoice">
              {{ trialSpeaking ? '停止' : '▶ 播放试看' }}
            </Button>
            <Button size="sm" variant="ghost" @click="closeTrial">关闭试看</Button>
          </div>
        </div>
      </div>
    </template>

    <div class="grid grid-cols-2 gap-2.5 @min-[560px]:grid-cols-3 @min-[820px]:grid-cols-4" data-digital-human-picker>
      <article
        v-for="a in shown"
        :key="a.id"
        class="grid content-start gap-2 overflow-hidden rounded-[12px] border bg-background transition-all"
        :class="[
          a.id === selectedId ? 'border-primary ring-2 ring-primary/30' : 'border-border',
          a.driver_available ? 'cursor-pointer hover:border-primary/60 hover:shadow-md' : 'cursor-not-allowed opacity-60',
        ]"
        role="button"
        :tabindex="a.driver_available ? 0 : -1"
        :aria-label="`选用 ${a.name}`"
        :aria-disabled="!a.driver_available"
        @click="a.driver_available && pick(a)"
        @keydown.enter.prevent="a.driver_available && pick(a)"
        @keydown.space.prevent="a.driver_available && pick(a)"
      >
        <div class="relative aspect-[3/4] bg-secondary">
          <img
            v-if="imgOf(a)"
            :src="imgOf(a)"
            :alt="a.name"
            loading="lazy"
            class="h-full w-full object-cover"
            @error="broken.add(a.id)"
          />
          <span v-else class="grid h-full w-full place-items-center bg-gradient-to-br from-secondary to-background">
            <span class="grid place-items-center gap-1.5 text-center">
              <span class="grid h-12 w-12 place-items-center rounded-full bg-background/70 text-[18px] font-semibold text-muted-foreground">{{ a.name.slice(0, 1) }}</span>
              <span class="text-[11px] text-muted-foreground">无预览图</span>
            </span>
          </span>
          <span
            v-if="a.id === selectedId"
            class="absolute right-1.5 top-1.5 rounded-full bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground"
          >✓ 已选</span>
          <span class="absolute left-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
            {{ a.workspace_id ? '我的专属' : '平台' }}
          </span>
        </div>
        <div class="grid gap-1.5 p-2.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <strong class="truncate text-[13px] font-semibold">{{ a.name }}</strong>
            <Badge v-if="normalizeGender(a.gender)" tone="muted">{{ normalizeGender(a.gender) === 'female' ? '女性' : '男性' }}</Badge>
          </div>
          <small class="truncate text-[11px] text-muted-foreground">
            {{ a.description || (a.workspace_id ? '我的专属 · 已授权' : '平台供给 · 形象合成') }}
          </small>
          <small v-if="!a.driver_available" class="text-[11px] leading-snug text-amber-600">驱动不可用，暂不可出片</small>
          <div class="flex gap-1.5 pt-0.5">
            <Button size="sm" variant="outline" class="flex-1" :aria-label="`试看 ${a.name}`" @click.stop="openTrial(a)">▶ 试看</Button>
          </div>
        </div>
      </article>
    </div>
  </PickerDialogShell>
</template>

<script setup lang="ts">
import { normalizeGender, type DigitalHuman } from '~/composables/useDigitalHumans';

const props = defineProps<{
  modelValue: boolean;
  /** 可选形象：与 /digital-humans 同源（useDigitalHumans.selectable） */
  items: DigitalHuman[];
  selectedId: string;
  /** 触发选择框元素，下拉面板锚定其下方 */
  anchor?: HTMLElement | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [boolean];
  select: [DigitalHuman];
}>();

const PAGE_SIZE = 20;
const search = ref('');
const activeFilter = ref('all');
const visibleCount = ref(PAGE_SIZE);
const broken = reactive(new Set<string>());

/** 描述里真实出现的场景标签才生成筛选项，不虚构分类 */
const TAG_WORDS = ['真人实拍', '商务', '坐姿', '站姿', '国风', '教师', '大健康', '休闲', '专业', '知性'];
const presentTags = computed(() =>
  TAG_WORDS.filter((t) => props.items.some((a) => `${a.name} ${a.description}`.includes(t))),
);

const filters = computed(() => [
  { key: 'all', label: '全部', count: props.items.length },
  { key: 'platform', label: '平台', count: props.items.filter((a) => !a.workspace_id).length },
  { key: 'mine', label: '我的专属', count: props.items.filter((a) => !!a.workspace_id).length },
  ...presentTags.value.map((t) => ({
    key: `tag:${t}`,
    label: t,
    count: props.items.filter((a) => `${a.name} ${a.description}`.includes(t)).length,
  })),
  { key: 'female', label: '女性', count: props.items.filter((a) => normalizeGender(a.gender) === 'female').length },
  { key: 'male', label: '男性', count: props.items.filter((a) => normalizeGender(a.gender) === 'male').length },
]);

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  return props.items.filter((a) => {
    if (activeFilter.value === 'mine' && !a.workspace_id) return false;
    if (activeFilter.value === 'platform' && a.workspace_id) return false;
    if (activeFilter.value === 'female' && normalizeGender(a.gender) !== 'female') return false;
    if (activeFilter.value === 'male' && normalizeGender(a.gender) !== 'male') return false;
    if (activeFilter.value.startsWith('tag:') && !`${a.name} ${a.description}`.includes(activeFilter.value.slice(4))) return false;
    if (q && !`${a.name} ${a.description} ${a.workspace_id ? '我的专属' : '平台'}`.toLowerCase().includes(q)) return false;
    return true;
  });
});
const shown = computed(() => filtered.value.slice(0, visibleCount.value));

watch([search, activeFilter], () => { visibleCount.value = PAGE_SIZE; });

/** 形象图：后端相对路径补 /api 前缀（与数字人页一致），绝对 URL 原样 */
const imgOf = (a: DigitalHuman): string => {
  if (!a.image_url || broken.has(a.id)) return '';
  return a.image_url.startsWith('http') || a.image_url.startsWith('/api') ? a.image_url : `/api${a.image_url}`;
};

/* ---------------- 试看 ---------------- */
const trial = ref<DigitalHuman | null>(null);
const trialSpeaking = ref(false);
const trialText = computed(() => (trial.value ? `你好，我是${trial.value.name}，欢迎使用元弈梦媒。` : ''));
const trialVideo = computed(() => {
  const v = (trial.value as any)?.sample_video_url || (trial.value as any)?.sample_url || (trial.value as any)?.video_url || '';
  if (!v) return '';
  return String(v).startsWith('http') || String(v).startsWith('/api') ? String(v) : `/api${v}`;
});

const stopTrialVoice = () => {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  trialSpeaking.value = false;
};
const toggleTrialVoice = () => {
  if (!trial.value) return;
  if (trialSpeaking.value) { stopTrialVoice(); return; }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(trialText.value);
  utter.lang = 'zh-CN';
  utter.pitch = normalizeGender(trial.value.gender) === 'male' ? 0.85 : 1.1;
  const voices = window.speechSynthesis.getVoices();
  utter.voice = voices.find((v) => v.lang?.toLowerCase().startsWith('zh')) ?? null;
  utter.onend = () => { trialSpeaking.value = false; };
  utter.onerror = () => { trialSpeaking.value = false; };
  trialSpeaking.value = true;
  window.speechSynthesis.speak(utter);
};
const openTrial = (a: DigitalHuman) => {
  stopTrialVoice();
  trial.value = a;
};
const closeTrial = () => {
  stopTrialVoice();
  trial.value = null;
};

const pick = (a: DigitalHuman) => {
  emit('select', a);
  closeTrial();
  emit('update:modelValue', false);
};

const onOpenChange = (open: boolean) => {
  if (!open) closeTrial();
  emit('update:modelValue', open);
};

onBeforeUnmount(stopTrialVoice);
</script>

<style scoped>
.trial-zoom {
  animation: trial-zoom 6s ease-in-out infinite alternate;
}
@keyframes trial-zoom {
  from { transform: scale(1); }
  to { transform: scale(1.06); }
}
@media (prefers-reduced-motion: reduce) {
  .trial-zoom { animation: none; }
}
</style>
