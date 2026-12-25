<!--
  元弈全能输入框 v1.0.0（2026-12-25，3102 内核；与 3100 同版本拷贝同步，改一处同步各端）
  能力：clearable 清空 / revealable 小眼睛 / preset 预设（password/search/smart）/ showCount 字数 / prefix 插槽。
  voice/ai/smart 接口与 3100 统一，但 3102 无管理员转写鉴权与记账：不实际挂载（渲染空 + dev 告警），不借用户账号。
  动作序固定：清空 → 小眼睛 →（麦克风 → AI，3102 不挂）；内边距按最大可能动作数预留。
  互斥：password/密钥永不 voice/ai；search 永不 ai；number/email/url/tel 等不挂 voice/ai；disabled/readonly 隐藏全部动作。
  密码默认不带清空、Esc 默认不清、失焦默认不自动隐藏（George 定版）。
-->
<template>
  <div :class="cn('relative min-w-0', layoutClass)">
    <span
      v-if="hasPrefix"
      class="pointer-events-none absolute left-2.5 top-1/2 z-10 flex -translate-y-1/2 items-center text-muted-foreground"
      aria-hidden="true"
    >
      <slot name="prefix"><Search v-if="isSearchPreset" class="size-4" /></slot>
    </span>
    <input
      ref="el"
      :value="modelValue"
      :type="effectiveType"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :autocomplete="autocomplete"
      :aria-invalid="invalid || undefined"
      :class="cn('flex w-full min-w-0 rounded-md border border-input bg-[var(--field)] px-3 py-1 text-base shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/30 [&::-webkit-search-cancel-button]:hidden', sizeClass, fieldClass)"
      :style="inputStyle"
      v-bind="inputAttrs"
      @input="onInput"
      @keydown="onKeydown"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @blur="onBlur"
    >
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
        class="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="清空"
        title="清空"
        @pointerdown.prevent
        @click="onClear"
      >
        <X class="size-4" />
      </button>
      <button
        v-if="revealableEnabled"
        type="button"
        tabindex="-1"
        class="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        :aria-label="revealed ? '隐藏密码' : '显示密码'"
        :aria-pressed="revealed"
        :title="revealed ? '隐藏' : '显示明文'"
        @pointerdown.prevent
        @click="onToggleReveal"
      >
        <EyeOff v-if="revealed" class="size-4" />
        <Eye v-else class="size-4" />
      </button>
      <slot name="suffix" />
    </span>
  </div>
</template>

<script setup lang="ts">
import { Eye, EyeOff, Search, X } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    class?: string
    size?: 'sm' | 'md' | 'lg'
    type?: string
    placeholder?: string
    disabled?: boolean
    readonly?: boolean
    autocomplete?: string
    /** 预设：password / search / smart（smart 即 voice+ai，3102 不挂载仅告警） */
    preset?: 'password' | 'search' | 'smart'
    clearable?: boolean
    revealable?: boolean
    voice?: boolean
    ai?: boolean
    /** 兼容别名：等价 voice + ai（3102 不挂载仅告警） */
    smart?: boolean
    showCount?: boolean
    clearOnEsc?: boolean
    hideOnBlur?: boolean
    invalid?: boolean
  }>(),
  { type: undefined, smart: false, size: 'md' },
)
const model = defineModel<string | number>({ default: '' })
const emit = defineEmits<{ clear: [] }>()

const attrs = useAttrs()
const slots = useSlots()
const el = useTemplateRef<HTMLInputElement>('el')
const revealed = ref(false)
const composing = ref(false)

const sizeClass = computed(() => ({ sm: 'h-8', md: 'h-9', lg: 'h-10' })[props.size] ?? 'h-9')
const baseType = computed(() => props.type || (props.preset === 'password' ? 'password' : props.preset === 'search' ? 'search' : 'text'))
const isPassword = computed(() => baseType.value === 'password' || props.preset === 'password')
const isSearchPreset = computed(() => props.preset === 'search' || baseType.value === 'search')
const inert = computed(() => !!props.disabled || !!props.readonly)

/** 3102 无管理员转写鉴权/记账：voice/ai 只告警不挂载（不借用户账号） */
onMounted(() => {
  if ((props.voice || props.ai || props.smart || props.preset === 'smart') && import.meta.dev) {
    console.warn('[元弈全能输入框] 3102 未接管理员转写鉴权与记账，voice/ai 不挂载；补齐接口/鉴权/成本限流后再启用。')
  }
})

const clearableEnabled = computed(() => {
  if (inert.value) return false
  if (props.clearable !== undefined) return props.clearable
  return isSearchPreset.value
})
const clearVisible = computed(() => clearableEnabled.value && String(model.value ?? '') !== '')
const revealableEnabled = computed(() => {
  if (inert.value) return false
  if (props.revealable !== undefined) return props.revealable
  return isPassword.value
})
const effectiveType = computed(() => {
  if (revealableEnabled.value) return revealed.value ? 'text' : 'password'
  if (isPassword.value && revealed.value) return 'text'
  return baseType.value
})
const hasPrefix = computed(() => !!slots.prefix || isSearchPreset.value)
const hasSuffix = computed(() => !!slots.suffix)
const showActionBar = computed(() => !inert.value && (clearableEnabled.value || revealableEnabled.value || !!props.showCount || hasSuffix.value))
const inputStyle = computed(() => {
  const slotsCount = (clearableEnabled.value ? 1 : 0) + (revealableEnabled.value ? 1 : 0) + (hasSuffix.value ? 1 : 0)
  const style: Record<string, string> = {}
  if (slotsCount || props.showCount) style.paddingRight = `${slotsCount * 32 + (props.showCount ? 52 : 0) + 8}px`
  if (hasPrefix.value) style.paddingLeft = '34px'
  return style
})
const countText = computed(() => {
  const len = String(model.value ?? '').length
  const max = attrs.maxlength ?? attrs.maxLength
  return max !== undefined && max !== null && max !== '' ? `${len}/${max}` : `${len}`
})

/** class 拆分：布局类（宽/边距/flex）给外层，其余给真 input，避免 flex 行里宽度塌陷 */
const LAYOUT_RE = /^(?:(?:sm|md|lg|xl):)?(?:w-|min-w-|max-w-|flex-|basis-|grow|shrink|order-|col-span-|row-span-|m[trblxy]?-|inline-flex$|inline-block$|block$)/
const layoutClass = computed(() => (props.class ?? '').split(/\s+/).filter((t) => t && LAYOUT_RE.test(t)).join(' '))
const fieldClass = computed(() => (props.class ?? '').split(/\s+/).filter((t) => t && !LAYOUT_RE.test(t)).join(' '))

const inputAttrs = computed(() => {
  const { class: _class, ...rest } = attrs
  return rest
})

function onInput(ev: Event) {
  model.value = (ev.target as HTMLInputElement).value
}
function onClear() {
  if (composing.value) return
  model.value = ''
  emit('clear')
  nextTick(() => {
    el.value?.focus({ preventScroll: true })
    try { el.value?.setSelectionRange(0, 0) } catch { /* 忽略不支持选区的类型 */ }
  })
}
function onToggleReveal() {
  const input = el.value
  const start = input?.selectionStart ?? null
  const end = input?.selectionEnd ?? null
  revealed.value = !revealed.value
  nextTick(() => {
    if (!input) return
    input.focus({ preventScroll: true })
    if (start !== null && end !== null) {
      try { input.setSelectionRange(start, end) } catch { /* 忽略 */ }
    }
  })
}
function onKeydown(ev: KeyboardEvent) {
  if (props.clearOnEsc && ev.key === 'Escape' && !composing.value && String(model.value ?? '') !== '') {
    ev.preventDefault()
    ev.stopPropagation()
    onClear()
  }
}
function onCompositionStart() {
  composing.value = true
  if (el.value) el.value.dataset.composing = '1'
}
function onCompositionEnd() {
  composing.value = false
  if (el.value) delete el.value.dataset.composing
}
function onBlur() {
  if (props.hideOnBlur) revealed.value = false
}

defineExpose({ focus: () => el.value?.focus(), el })
</script>
