<!--
  元弈全能输入框 v1.0.0（2026-12-25，3100 预设）
  PasswordInput = Input preset="password"：掩码 + 小眼睛默认开，默认不带清空，永不挂麦克风/AI。
  密钥框复用本预设（autocomplete="off"）；只读展示已保存密钥走后端打码，组件不拿明文显隐。
-->
<template>
  <Input
    ref="inner"
    v-bind="attrs"
    :model-value="modelValue"
    preset="password"
    :size="size"
    :revealable="revealable"
    :clearable="clearable"
    :disabled="disabled"
    :readonly="readonly"
    :placeholder="placeholder"
    :autocomplete="autocomplete"
    @update:model-value="emit('update:modelValue', String($event ?? ''))"
    @clear="emit('clear')"
  />
</template>

<script setup lang="ts">
import { ref, useAttrs } from 'vue';
import Input from './Input.vue';

defineOptions({ inheritAttrs: false });

withDefaults(
  defineProps<{
    modelValue?: string;
    size?: 'sm' | 'md' | 'lg';
    /** 关掉小眼睛（只读展示等场景） */
    revealable?: boolean;
    /** 密码默认不带清空（定版），显式开才有 */
    clearable?: boolean;
    placeholder?: string;
    disabled?: boolean;
    readonly?: boolean;
    autocomplete?: string;
  }>(),
  { modelValue: '', size: 'md', revealable: true, clearable: false },
);
const emit = defineEmits<{
  'update:modelValue': [value: string];
  clear: [];
}>();

const attrs = useAttrs();
const inner = ref<{ focus: () => void } | null>(null);
defineExpose({ focus: () => inner.value?.focus() });
</script>
