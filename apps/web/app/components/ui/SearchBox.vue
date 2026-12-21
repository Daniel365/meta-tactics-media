<template>
  <!--
    统一搜索框：只做「搜索」这一件事——放大镜 + 输入 + 一键清除。
    刻意不挂 smart / VoiceInput / AI：搜索过滤框不需要语音听写与文案润色，
    之前误用 smart 会在搜索框右侧冒出麦克风按钮（全局弹窗、素材库筛选都中招）。

    两种形态共用同一套视觉：
    - trigger：只读触发按钮（顶栏入口），点击 emit('activate') 打开全局弹窗；
    - 默认：受控输入框，v-model + 回车 emit('submit')，有值时显示清除按钮。

    语音（可选）：voice=true 时在框内右侧显示一个默认关闭的语音开关；
    点开后才渲染 VoiceInput 麦克风，长按说话把转写文本写回 v-model。
    默认 voice=false，其余搜索框（素材库/来源抽屉）不提供语音入口。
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

    <!-- 语音入口：默认关闭，点 MicOff 开启后才挂载 VoiceInput；关闭弹窗时随组件卸载自动复位 -->
    <template v-if="voice && !trigger">
      <button
        v-if="!voiceOn"
        type="button"
        class="grid h-6 w-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="开启语音输入"
        title="开启语音输入"
        data-testid="search-voice-toggle-on"
        @click="voiceOn = true"
      >
        <MicOff class="h-3.5 w-3.5" />
      </button>
      <template v-else>
        <VoiceInput
          v-model="modelValueProxy"
          test-id="input-voice-btn"
          trigger="tap-toggle"
          insert-mode="replace"
          anchor="input"
          aria-label="语音搜索"
        />
        <button
          type="button"
          class="grid h-6 w-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          aria-label="关闭语音输入"
          title="关闭语音输入"
          data-testid="search-voice-toggle-off"
          @click="voiceOn = false"
        >
          <MicOff class="h-3.5 w-3.5" />
        </button>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useAttrs, useTemplateRef } from 'vue';
import { MicOff, Search, X } from 'lucide-vue-next';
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
    /** 是否在框内提供语音入口（默认关闭，点开关后才启用 VoiceInput） */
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
const voiceOn = ref(false);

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
