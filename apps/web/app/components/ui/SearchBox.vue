<template>
  <!--
    统一搜索框：只做「搜索」这一件事——放大镜 + 输入 + 一键清除。
    刻意不挂 smart / VoiceInput / AI：搜索过滤框不需要语音听写与文案润色，
    之前误用 smart 会在搜索框右侧冒出麦克风按钮（全局弹窗、素材库筛选都中招）。

    两种形态共用同一套视觉：
    - trigger：只读触发按钮（顶栏入口），点击 emit('activate') 打开全局弹窗；
    - 默认：受控输入框，v-model + 回车 emit('submit')，有值时显示清除按钮。

    可选能力都由调用方"打开"才出现，不打开就完全不渲染（像清空按钮那样按需出现）：
    - 清空：modelValue 有值时才显示 X，一键清空；
    - 语音：voice=true 时才渲染 VoiceInput 麦克风，点按说话把转写文本写回 v-model。
    默认 voice=false，框内没有任何麦克风/静音图标；仅全局搜索弹窗传 voice。
  -->
  <button
    v-if="trigger"
    type="button"
    role="search"
    :data-testid="testId"
    :class="
      cn(
        'flex items-center gap-2 rounded-lg border border-border bg-background px-3 text-[12.5px] text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground',
        sizeClass,
        ($attrs.class as string) ?? '',
      )
    "
    @click="emit('activate')"
  >
    <Search class="h-3.5 w-3.5 shrink-0" />
    <span class="hidden min-w-0 flex-1 truncate text-left md:inline">{{ placeholder }}</span>
    <kbd v-if="shortcut" class="hidden shrink-0 rounded border border-border px-1 py-0.5 font-mono text-[10px] lg:inline">{{ shortcut }}</kbd>
  </button>

  <div
    v-else
    :class="
      cn(
        'flex items-center gap-2 rounded-lg border border-input bg-background px-3 transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20',
        sizeClass,
        ($attrs.class as string) ?? '',
      )
    "
  >
    <Search class="h-4 w-4 shrink-0 text-muted-foreground" />
    <input
      ref="inputEl"
      v-bind="inputAttrs"
      :value="modelValue"
      :placeholder="placeholder"
      :aria-label="placeholder"
      :data-testid="testId"
      type="text"
      class="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/80"
      @input="onInput"
      @keydown.enter="emit('submit')"
    />
    <button
      v-if="modelValue"
      type="button"
      class="grid h-5 w-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      aria-label="清空搜索"
      title="清空搜索"
      @click="clear"
    >
      <X class="h-3.5 w-3.5" />
    </button>

    <!-- 语音入口：voice=true（调用方打开功能）才渲染麦克风；默认不渲染，无任何静音图标 -->
    <VoiceInput
      v-if="voice && !trigger"
      v-model="modelValueProxy"
      test-id="input-voice-btn"
      trigger="tap-toggle"
      insert-mode="replace"
      anchor="input"
      aria-label="语音搜索"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useAttrs, useTemplateRef } from 'vue';
import { Search, X } from 'lucide-vue-next';
import VoiceInput from '~/components/ui/VoiceInput.vue';
import { cn } from '~/lib/utils';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    placeholder?: string;
    size?: 'sm' | 'md' | 'lg';
    testId?: string;
    autofocus?: boolean;
    trigger?: boolean;
    shortcut?: string;
     /** 是否渲染语音按钮（默认 false；打开才渲染麦克风，关闭则框内无任何语音图标） */
     voice?: boolean;
  }>(),
  { modelValue: '', size: 'md', trigger: false },
);
const emit = defineEmits<{
  'update:modelValue': [value: string];
  activate: [];
  submit: [];
}>();

const attrs = useAttrs();
const inputEl = useTemplateRef<HTMLInputElement>('inputEl');

/** VoiceInput v-model 代理：转写文本整段写回外部 modelValue */
const modelValueProxy = computed({
  get: () => props.modelValue,
  set: (v: string) => emit('update:modelValue', String(v ?? '')),
});

const sizeClass = computed(() => ({ sm: 'h-8', md: 'h-9', lg: 'h-10' })[props.size] ?? 'h-9');
const inputAttrs = computed(() => {
  const { class: _class, 'data-testid': _testId, ...rest } = attrs;
  return rest;
});

function onInput(ev: Event) {
  emit('update:modelValue', (ev.target as HTMLInputElement).value);
}

function clear() {
  emit('update:modelValue', '');
  nextTick(() => inputEl.value?.focus());
}

onMounted(() => {
  if (props.autofocus && !props.trigger) nextTick(() => inputEl.value?.focus());
});

defineExpose({ focus: () => inputEl.value?.focus() });
</script>
