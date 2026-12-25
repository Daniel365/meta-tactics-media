<!--
  元弈全能输入框 v1.0.0（2026-12-25，3100 预设）
  SearchBox = Input preset="search"：放大镜 prefix + 清空默认开，永不挂 AI；
  语音须显式 voice=true 才渲染麦克风（点按切换、整段替换，保留原全局搜索语义）。
  trigger 形态为只读触发按钮（顶栏入口），点击 emit('activate')。
-->
<template>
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

  <Input
    v-else
    ref="inner"
    v-bind="inputAttrs"
    :model-value="modelValue"
    preset="search"
    :size="size"
    :placeholder="placeholder"
    :aria-label="($attrs['aria-label'] as string) || placeholder"
    :data-testid="testId"
    :voice="voice"
    :clearable="clearable"
    voice-trigger="tap-toggle"
    voice-insert-mode="replace"
    @update:model-value="emit('update:modelValue', String($event ?? ''))"
    @clear="emit('clear')"
    @keydown.enter="emit('submit')"
  />
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useAttrs } from 'vue';
import { Search } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import Input from './Input.vue';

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
    /** 是否渲染语音按钮（默认 false；仅全局搜索弹窗打开） */
    voice?: boolean;
    /** 输入后显示清空 X，默认开 */
    clearable?: boolean;
  }>(),
  { modelValue: '', size: 'md', trigger: false, voice: false, clearable: true },
);
const emit = defineEmits<{
  'update:modelValue': [value: string];
  activate: [];
  submit: [];
  clear: [];
}>();

const attrs = useAttrs();
const inner = ref<{ focus: () => void } | null>(null);
const sizeClass = computed(() => ({ sm: 'h-8', md: 'h-9', lg: 'h-10' })[props.size] ?? 'h-9');
const inputAttrs = computed(() => {
  const { 'data-testid': _testId, ...rest } = attrs;
  return rest;
});

onMounted(() => {
  if (props.autofocus && !props.trigger) nextTick(() => inner.value?.focus());
});

defineExpose({ focus: () => inner.value?.focus() });
</script>
