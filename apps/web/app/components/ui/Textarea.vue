<!--
  元弈全能输入框 v1.0.0（2026-12-25，3100 内核 Textarea；3102 同版本拷贝同步）
  能力：clearable / voice / ai / smart 别名（=voice+ai）/ preset="smart" / showCount / prefix 插槽。
  动作序：清空 → 麦克风 → AI，固定右下角；字数统计左下角不重叠；底部内边距预留不挤文字。
  disabled/readonly 隐藏全部动作；组合输入期间清空/语音插入不执行。
-->
<template>
  <div class="relative min-w-0">
    <span
      v-if="hasPrefix"
      class="pointer-events-none absolute left-2.5 top-2 z-10 flex items-center text-muted-foreground"
      aria-hidden="true"
    >
      <slot name="prefix" />
    </span>
    <textarea
      ref="el"
      :value="modelValue"
      :disabled="disabled"
      :readonly="readonly"
      :aria-invalid="invalid || undefined"
      :class="
        cn(
          'w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-[13px] leading-6 text-foreground transition-shadow placeholder:text-muted-foreground/80 focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/20 disabled:opacity-60 read-only:bg-secondary/60',
          invalid && 'border-destructive focus:border-destructive focus:ring-destructive/20',
          ($attrs.class as string) ?? '',
          (showActionBar || showCount) && 'pb-9',
          hasPrefix && 'pl-9',
        )
      "
      v-bind="inputAttrs"
      @input="onInput"
      @keydown="onKeydown"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
    />
    <span
      v-if="showCount && !inert"
      class="pointer-events-none absolute bottom-2 left-3 text-[11px] tabular-nums text-muted-foreground"
      aria-hidden="true"
    >{{ countText }}</span>
    <span
      v-if="showActionBar"
      class="absolute bottom-1 right-1 flex items-center gap-0.5"
      @pointerdown.stop
    >
      <button
        v-if="clearVisible"
        type="button"
        tabindex="-1"
        class="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="清空"
        title="清空"
        @pointerdown.prevent
        @click="onClear"
      >
        <X class="h-4 w-4" />
      </button>
      <InputActions
        v-if="(voiceEnabled || aiEnabled) && effectiveTargetId"
        inline
        :target-id="effectiveTargetId"
        :voice="voiceEnabled"
        :supports-ai="aiEnabled"
        :ai-mode="aiMode"
        :field-hint="fieldHint"
        :voice-trigger="voiceTrigger"
        :voice-insert-mode="voiceInsertMode"
        position="textarea"
      />
      <slot name="suffix" />
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, useSlots, useTemplateRef, watch } from 'vue';
import { X } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { registerSmartInput } from '~/composables/useSmartInputTargets';
import type { PolishMode, SmartInsertMode } from '~/composables/useSmartInputTargets';
import { createSmartInsert } from '~/composables/useSmartInsert';
import InputActions from './InputActions.vue';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    preset?: 'smart';
    clearable?: boolean;
    voice?: boolean;
    ai?: boolean;
    /** 兼容别名：等价 voice + ai */
    smart?: boolean;
    showCount?: boolean;
    clearOnEsc?: boolean;
    invalid?: boolean;
    disabled?: boolean;
    readonly?: boolean;
    targetId?: string;
    supportsAi?: boolean;
    aiMode?: PolishMode;
    fieldHint?: string;
    voiceTrigger?: 'press-and-hold' | 'tap-toggle';
    voiceInsertMode?: SmartInsertMode;
  }>(),
  { modelValue: '', smart: false, supportsAi: true, aiMode: 'polish' },
);
const emit = defineEmits<{
  'update:modelValue': [value: string];
  clear: [];
}>();

const attrs = useAttrs();
const slots = useSlots();
const el = useTemplateRef<HTMLTextAreaElement>('el');
const autoId = useId();
const composing = ref(false);

const effectiveTargetId = computed(() => props.targetId || `smart-textarea-${autoId}`);
const inert = computed(() => !!props.disabled || !!props.readonly);
const voiceEnabled = computed(() => !inert.value && !!(props.voice || props.smart || props.preset === 'smart'));
const aiEnabled = computed(() => !inert.value && !!(props.ai || props.smart || props.preset === 'smart') && props.supportsAi !== false);
const clearableEnabled = computed(() => !inert.value && !!props.clearable);
const clearVisible = computed(() => clearableEnabled.value && String(props.modelValue ?? '') !== '');
const hasPrefix = computed(() => !!slots.prefix);
const showActionBar = computed(() => !inert.value && (clearableEnabled.value || voiceEnabled.value || aiEnabled.value || !!slots.suffix));
const countText = computed(() => {
  const len = String(props.modelValue ?? '').length;
  const max = attrs.maxlength ?? attrs.maxLength;
  return max !== undefined && max !== null && max !== '' ? `${len}/${max}` : `${len}`;
});
const inputAttrs = computed(() => {
  const { class: _class, ...rest } = attrs;
  return rest;
});

function onInput(ev: Event) {
  emit('update:modelValue', (ev.target as HTMLTextAreaElement).value);
}
function onClear() {
  if (composing.value) return;
  emit('update:modelValue', '');
  emit('clear');
  nextTick(() => {
    el.value?.focus({ preventScroll: true });
    el.value?.setSelectionRange(0, 0);
  });
}
function onKeydown(ev: KeyboardEvent) {
  if (props.clearOnEsc && ev.key === 'Escape' && !composing.value && String(props.modelValue ?? '') !== '') {
    ev.preventDefault();
    ev.stopPropagation();
    onClear();
  }
}
function onCompositionStart() {
  composing.value = true;
  if (el.value) el.value.dataset.composing = '1';
}
function onCompositionEnd() {
  composing.value = false;
  if (el.value) delete el.value.dataset.composing;
}

let unregister: (() => void) | null = null;
function doRegister() {
  unregister?.();
  unregister = null;
  if ((!voiceEnabled.value && !aiEnabled.value) || !el.value) return;
  const input = el.value;
  unregister = registerSmartInput({
    id: effectiveTargetId.value,
    el: input,
    getValue: () => input.value,
    insert: createSmartInsert(input, 'textarea'),
    supportsAi: aiEnabled.value,
    aiMode: props.aiMode,
    fieldHint: props.fieldHint,
  });
}
onMounted(doRegister);
watch(() => [voiceEnabled.value, aiEnabled.value, effectiveTargetId.value], doRegister);
onBeforeUnmount(() => { unregister?.(); unregister = null; });

defineExpose({ focus: () => el.value?.focus(), el });
</script>
