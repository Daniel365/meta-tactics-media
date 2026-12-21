<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="label"
    :disabled="disabled"
    :class="
      cn(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-4 w-7' : 'h-5 w-9',
        modelValue ? 'bg-primary' : 'bg-input/80 hover:bg-input',
      )
    "
    @click="emit('update:modelValue', !modelValue)"
  >
    <span
      :class="
        cn(
          'pointer-events-none block rounded-full bg-background shadow-sm ring-0 transition-transform',
          size === 'sm' ? 'size-3' : 'size-4',
          size === 'sm'
            ? modelValue
              ? 'translate-x-[14px]'
              : 'translate-x-0.5'
            : modelValue
              ? 'translate-x-[18px]'
              : 'translate-x-0.5',
        )
      "
    />
  </button>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';

withDefaults(
  defineProps<{
    modelValue: boolean;
    disabled?: boolean;
    /** 无障碍名称：如「启用 Claude Code」 */
    label?: string;
    size?: 'sm' | 'md';
  }>(),
  { disabled: false, size: 'md' },
);
const emit = defineEmits<{ 'update:modelValue': [boolean] }>();
</script>
