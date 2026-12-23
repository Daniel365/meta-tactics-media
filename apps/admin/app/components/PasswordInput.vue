<script setup lang="ts">
/**
 * 带「小眼睛」的密码框（对齐官网 3200 同名组件）：点一下在掩码 / 明文之间切换。
 * 包一层 Input 而不是自己写 input：id / autocomplete / aria-invalid / disabled
 * 等属性原样透传，调用处用法不变。默认掩码，明文只是临时状态、不持久化。
 */
import { Eye, EyeOff } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    /** 关掉小眼睛（例如只读展示场景） */
    revealable?: boolean
    class?: string
    placeholder?: string
    disabled?: boolean
    autocomplete?: string
  }>(),
  { revealable: true },
)

const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ (e: 'input', ev: Event): void }>()

const revealed = ref(false)
const attrs = useAttrs()

/** 根节点是 div（小眼睛要绝对定位），把真 input 的 focus 暴露给调用方回焦用 */
const inner = ref<{ $el?: HTMLInputElement } | null>(null)
defineExpose({
  focus: () => {
    const el = inner.value?.$el
    if (el instanceof HTMLInputElement) el.focus()
  },
})

const inputClass = computed(() => cn(props.revealable && 'pr-10', props.class))
</script>

<template>
  <div class="pwd">
    <Input
      ref="inner"
      v-bind="attrs"
      v-model="model"
      :type="revealed ? 'text' : 'password'"
      :placeholder="placeholder"
      :disabled="disabled"
      :autocomplete="autocomplete"
      :class="inputClass"
      @input="emit('input', $event)"
    />
    <button
      v-if="revealable"
      type="button"
      class="pwd__eye"
      :disabled="disabled"
      :aria-label="revealed ? '隐藏密码' : '显示密码'"
      :aria-pressed="revealed"
      :title="revealed ? '隐藏' : '显示明文'"
      tabindex="-1"
      @click="revealed = !revealed"
    >
      <component :is="revealed ? EyeOff : Eye" class="size-4" />
    </button>
  </div>
</template>

<style scoped>
.pwd { position: relative; display: block; width: 100%; }
.pwd__eye {
  position: absolute;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  color: var(--text-tertiary);
  background: transparent;
  border: 0;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}
.pwd__eye:hover:not(:disabled) { color: var(--text-primary); background: var(--accent); }
.pwd__eye:disabled { cursor: not-allowed; opacity: 0.5; }
.pwd__eye:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
  color: var(--text-primary);
}
</style>
