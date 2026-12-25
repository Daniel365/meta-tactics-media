<!--
  元弈全能输入框 v1.0.0（2026-12-25，3102 内核 Textarea；与 3100 同版本拷贝同步）
  clearable / showCount / prefix；voice/ai/smart 接口统一但 3102 无管理员转写鉴权与记账，不挂载（dev 告警）。
  动作固定右下角，字数左下角不重叠；disabled/readonly 隐藏动作；组合输入期间不清空。
-->
<template>
  <div :class="cn('relative min-w-0', layoutClass)">
    <span
      v-if="hasPrefix"
      class="pointer-events-none absolute left-2.5 top-2 z-10 flex items-center text-muted-foreground"
      aria-hidden="true"
    >
      <slot name="prefix" />
    </span>
    <textarea
      ref="el"
      :value="model"
      :rows="rows"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :aria-invalid="invalid || undefined"
      :class="cn('flex min-h-16 w-full min-w-0 rounded-md border border-input bg-[var(--field)] px-3 py-2 text-base shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/30', fieldClass, (showActionBar || showCount) && 'pb-9', hasPrefix && 'pl-9')"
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
        class="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="清空"
        title="清空"
        @pointerdown.prevent
        @click="onClear"
      >
        <X class="size-4" />
      </button>
      <slot name="suffix" />
    </span>
  </div>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    class?: string
    placeholder?: string
    disabled?: boolean
    readonly?: boolean
    rows?: number
    preset?: 'smart'
    clearable?: boolean
    voice?: boolean
    ai?: boolean
    smart?: boolean
    showCount?: boolean
    clearOnEsc?: boolean
    invalid?: boolean
  }>(),
  { rows: 3, smart: false },
)
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ clear: [] }>()

const attrs = useAttrs()
const slots = useSlots()
const el = useTemplateRef<HTMLTextAreaElement>('el')
const composing = ref(false)

onMounted(() => {
  if ((props.voice || props.ai || props.smart || props.preset === 'smart') && import.meta.dev) {
    console.warn('[元弈全能输入框] 3102 未接管理员转写鉴权与记账，voice/ai 不挂载；补齐接口/鉴权/成本限流后再启用。')
  }
})

const inert = computed(() => !!props.disabled || !!props.readonly)
const clearableEnabled = computed(() => !inert.value && !!props.clearable)
const clearVisible = computed(() => clearableEnabled.value && String(model.value ?? '') !== '')
const hasPrefix = computed(() => !!slots.prefix)
const showActionBar = computed(() => !inert.value && (clearableEnabled.value || !!slots.suffix))
const countText = computed(() => {
  const len = String(model.value ?? '').length
  const max = attrs.maxlength ?? attrs.maxLength
  return max !== undefined && max !== null && max !== '' ? `${len}/${max}` : `${len}`
})
const LAYOUT_RE = /^(?:(?:sm|md|lg|xl):)?(?:w-|min-w-|max-w-|flex-|basis-|grow|shrink|order-|col-span-|row-span-|m[trblxy]?-|inline-flex$|inline-block$|block$)/
const layoutClass = computed(() => (props.class ?? '').split(/\s+/).filter((t) => t && LAYOUT_RE.test(t)).join(' '))
const fieldClass = computed(() => (props.class ?? '').split(/\s+/).filter((t) => t && !LAYOUT_RE.test(t)).join(' '))
const inputAttrs = computed(() => {
  const { class: _class, ...rest } = attrs
  return rest
})

function onInput(ev: Event) {
  model.value = (ev.target as HTMLTextAreaElement).value
}
function onClear() {
  if (composing.value) return
  model.value = ''
  emit('clear')
  nextTick(() => {
    el.value?.focus({ preventScroll: true })
    el.value?.setSelectionRange(0, 0)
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

defineExpose({ focus: () => el.value?.focus(), el })
</script>
