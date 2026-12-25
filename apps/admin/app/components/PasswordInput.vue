<!--
  元弈全能输入框 v1.0.0（2026-12-25，3102 预设）
  PasswordInput = Input preset="password" 转调内核：小眼睛默认开、默认不带清空、永不 voice/ai。
  调用处用法不变：id / autocomplete / aria-invalid / disabled / @input 原样透传。
-->
<template>
  <Input
    ref="inner"
    v-bind="attrs"
    v-model="model"
    preset="password"
    :class="props.class"
    :size="size"
    :placeholder="placeholder"
    :disabled="disabled"
    :readonly="readonly"
    :autocomplete="autocomplete"
    :revealable="revealable"
    :clearable="clearable"
    @input="emit('input', $event)"
    @clear="emit('clear')"
  />
</template>

<script setup lang="ts">
defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    /** 关掉小眼睛（例如只读展示场景） */
    revealable?: boolean
    /** 密码默认不带清空（定版），显式开才有 */
    clearable?: boolean
    class?: string
    size?: 'sm' | 'md' | 'lg'
    placeholder?: string
    disabled?: boolean
    readonly?: boolean
    autocomplete?: string
  }>(),
  { revealable: true, clearable: false },
)

const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ (e: 'input', ev: Event): void; (e: 'clear'): void }>()

const attrs = useAttrs()
const inner = ref<{ focus: () => void } | null>(null)
defineExpose({ focus: () => inner.value?.focus() })
</script>
