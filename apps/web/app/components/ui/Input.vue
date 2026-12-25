<!--
  元弈全能输入框 v1.0.0（2026-12-25，3100 内核；3102 同版本拷贝同步，改一处同步各端）
  能力：clearable 清空 / revealable 小眼睛 / voice 麦克风 / ai 润色 / smart 兼容别名（=voice+ai）
        preset 预设（password=密码+小眼睛，search=放大镜+清空，smart=voice+ai）/ showCount 字数 / prefix 插槽
  动作序固定：清空 → 小眼睛 → 麦克风 → AI；内边距按最大可能动作数预留，动作出现不挤文字。
  互斥：password/密钥永不 voice/ai；search 永不 ai（voice 须显式开）；number/email/url/tel 等不挂 voice/ai；
        disabled/readonly 隐藏全部动作。密码默认不带清空、Esc 默认不清、失焦默认不自动隐藏（George 定版）。
-->
<template>
  <div class="relative min-w-0">
    <span
      v-if="hasPrefix"
      class="pointer-events-none absolute left-2.5 top-1/2 z-10 flex -translate-y-1/2 items-center text-muted-foreground"
      aria-hidden="true"
    >
      <slot name="prefix"><Search v-if="isSearchPreset" class="h-4 w-4" /></slot>
    </span>
    <input
      ref="el"
      :value="modelValue"
      :type="effectiveType"
      :disabled="disabled"
      :readonly="readonly"
      :aria-invalid="invalid || undefined"
      :class="
        cn(
          'w-full rounded-lg border border-input bg-background px-3 text-[13px] text-foreground transition-shadow placeholder:text-muted-foreground/80 focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/20 disabled:opacity-60 read-only:bg-secondary/60 [&::-webkit-search-cancel-button]:hidden',
          sizeClass,
          invalid && 'border-destructive focus:border-destructive focus:ring-destructive/20',
          ($attrs.class as string) ?? '',
        )
      "
      :style="inputStyle"
      v-bind="inputAttrs"
      @input="onInput"
      @keydown="onKeydown"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @blur="onBlur"
    />
    <span
      v-if="showActionBar"
      class="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5"
      @pointerdown.stop
    >
      <span v-if="showCount" class="px-1 text-[11px] tabular-nums text-muted-foreground" aria-hidden="true">{{ countText }}</span>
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
      <button
        v-if="revealableEnabled"
        type="button"
        tabindex="-1"
        class="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        :aria-label="revealed ? '隐藏密码' : '显示密码'"
        :aria-pressed="revealed"
        :title="revealed ? '隐藏' : '显示明文'"
        @pointerdown.prevent
        @click="onToggleReveal"
      >
        <EyeOff v-if="revealed" class="h-4 w-4" />
        <Eye v-else class="h-4 w-4" />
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
        position="input"
      />
      <slot name="suffix" />
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, useSlots, useTemplateRef, watch } from 'vue';
import { Eye, EyeOff, Search, X } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { registerSmartInput } from '~/composables/useSmartInputTargets';
import type { PolishMode, SmartInsertMode } from '~/composables/useSmartInputTargets';
import { createSmartInsert } from '~/composables/useSmartInsert';
import InputActions from './InputActions.vue';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue?: string | number;
    modelModifiers?: { number?: boolean; trim?: boolean; lazy?: boolean };
    size?: 'sm' | 'md' | 'lg';
    type?: string;
    /** 预设：password / search / smart（smart 即 voice+ai，与 smart prop 等价） */
    preset?: 'password' | 'search' | 'smart';
    clearable?: boolean;
    revealable?: boolean;
    voice?: boolean;
    ai?: boolean;
    /** 兼容别名：等价 voice + ai，现有调用一行不改 */
    smart?: boolean;
    showCount?: boolean;
    /** Esc 清空，默认关（避免与弹窗 Esc 关闭冲突） */
    clearOnEsc?: boolean;
    /** 失焦自动恢复掩码，默认关（不打断核对输入） */
    hideOnBlur?: boolean;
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
  { modelValue: '', size: 'md', smart: false, supportsAi: true, aiMode: 'polish' },
);
const emit = defineEmits<{
  'update:modelValue': [value: string | number];
  clear: [];
}>();

const attrs = useAttrs();
const slots = useSlots();
const el = useTemplateRef<HTMLInputElement>('el');
const autoId = useId();
const revealed = ref(false);
const composing = ref(false);

const effectiveTargetId = computed(() => props.targetId || `smart-input-${autoId}`);
const sizeClass = computed(() => ({ sm: 'h-8', md: 'h-9', lg: 'h-10' })[props.size] ?? 'h-9');

const baseType = computed(() => props.type || (props.preset === 'password' ? 'password' : props.preset === 'search' ? 'search' : 'text'));
const isPassword = computed(() => baseType.value === 'password' || props.preset === 'password');
const isSearchPreset = computed(() => props.preset === 'search' || baseType.value === 'search');
const inert = computed(() => !!props.disabled || !!props.readonly);

/** 永不挂 voice/ai 的类型（密码/密钥、数值、邮箱、日期等） */
const NO_VOICE_AI = new Set(['password', 'number', 'email', 'url', 'tel', 'date', 'datetime-local', 'time', 'month', 'week', 'color', 'file', 'checkbox', 'radio', 'hidden', 'range']);
const wantVoice = computed(() => !!(props.voice || props.smart || props.preset === 'smart'));
const wantAi = computed(() => !!(props.ai || props.smart || props.preset === 'smart'));
const voiceEnabled = computed(() => {
  if (inert.value || isPassword.value) return false;
  if (isSearchPreset.value) return !!props.voice; // 搜索框语音须显式开，smart 不带入
  return wantVoice.value && !NO_VOICE_AI.has(baseType.value);
});
const aiEnabled = computed(() => {
  if (inert.value || isPassword.value || isSearchPreset.value) return false;
  return wantAi.value && props.supportsAi !== false && !NO_VOICE_AI.has(baseType.value);
});

const clearableEnabled = computed(() => {
  if (inert.value) return false;
  if (props.clearable !== undefined) return props.clearable;
  return isSearchPreset.value; // 密码默认不带清空（定版），普通文本默认关
});
const clearVisible = computed(() => clearableEnabled.value && String(props.modelValue ?? '') !== '');
const revealableEnabled = computed(() => {
  if (inert.value) return false;
  if (props.revealable !== undefined) return props.revealable;
  return isPassword.value;
});
const effectiveType = computed(() => {
  if (revealableEnabled.value) return revealed.value ? 'text' : 'password';
  if (isPassword.value && revealed.value) return 'text';
  return baseType.value;
});

const hasPrefix = computed(() => !!slots.prefix || isSearchPreset.value);
const hasSuffix = computed(() => !!slots.suffix);
const showActionBar = computed(
  () => !inert.value && (clearableEnabled.value || revealableEnabled.value || voiceEnabled.value || aiEnabled.value || !!props.showCount || hasSuffix.value),
);
/** 按最大可能动作数预留右内边距：清空/小眼睛/麦克风/AI/suffix 各 32px，字数另加 */
const inputStyle = computed(() => {
  const slotsCount =
    (clearableEnabled.value ? 1 : 0) +
    (revealableEnabled.value ? 1 : 0) +
    (voiceEnabled.value ? 1 : 0) +
    (aiEnabled.value ? 1 : 0) +
    (hasSuffix.value ? 1 : 0);
  const style: Record<string, string> = {};
  if (slotsCount || props.showCount) {
    style.paddingRight = `${slotsCount * 32 + (props.showCount ? 52 : 0) + 8}px`;
  }
  if (hasPrefix.value) style.paddingLeft = '34px';
  return style;
});
const countText = computed(() => {
  const len = String(props.modelValue ?? '').length;
  const max = attrs.maxlength ?? attrs.maxLength;
  return max !== undefined && max !== null && max !== '' ? `${len}/${max}` : `${len}`;
});

const inputAttrs = computed(() => {
  const { class: _class, type: _type, ...rest } = attrs;
  return rest;
});

function onInput(ev: Event) {
  let value: string | number = (ev.target as HTMLInputElement).value;
  if (props.modelModifiers?.trim) value = value.trim();
  if (props.modelModifiers?.number) {
    const n = parseFloat(value);
    value = Number.isNaN(n) ? value : n;
  }
  emit('update:modelValue', value);
}

function onClear() {
  if (composing.value) return; // 组合输入期间不清空，等上屏后再处理
  emit('update:modelValue', '');
  emit('clear');
  nextTick(() => {
    el.value?.focus({ preventScroll: true });
    try { el.value?.setSelectionRange(0, 0); } catch { /* password 等类型不支持选区 API 时忽略 */ }
  });
}

function onToggleReveal() {
  const input = el.value;
  const start = input?.selectionStart ?? null;
  const end = input?.selectionEnd ?? null;
  revealed.value = !revealed.value; // 显隐状态不持久化，刷新回到掩码
  nextTick(() => {
    if (!input) return;
    input.focus({ preventScroll: true });
    if (start !== null && end !== null) {
      try { input.setSelectionRange(start, end); } catch { /* 忽略不支持选区的类型 */ }
    }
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
function onBlur() {
  if (props.hideOnBlur) revealed.value = false;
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
    insert: createSmartInsert(input, 'input'),
    supportsAi: aiEnabled.value,
    aiMode: props.aiMode,
    fieldHint: props.fieldHint,
  });
}
onMounted(doRegister);
watch(() => [voiceEnabled.value, aiEnabled.value, effectiveTargetId.value], doRegister);
onBeforeUnmount(() => { unregister?.(); unregister = null; });

// 让模板 ref 能直接聚焦内部原生 input（命令面板等需要程序化 focus 的场景）
defineExpose({ focus: () => el.value?.focus(), el });
</script>
