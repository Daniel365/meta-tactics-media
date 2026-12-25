<!--
  元弈全能输入框 v1.0.0（2026-12-25，3102 预设）
  SearchBox = Input preset="search"：放大镜 prefix + 清空默认开，永不 AI；
  voice 接口与 3100 统一，但 3102 无管理员转写鉴权/记账，不挂载（dev 告警）。
  trigger 形态为只读触发按钮，点击 emit('activate')；回车 emit('submit')，清空 emit('clear')。
-->
<template>
  <button
    v-if="trigger"
    type="button"
    role="search"
    :data-testid="testId"
    :class="cn('flex h-9 items-center gap-2 rounded-md border border-input bg-[var(--field)] px-3 text-sm text-muted-foreground transition-colors hover:text-foreground', props.class)"
    @click="emit('activate')"
  >
    <Search class="size-4 shrink-0" />
    <span class="min-w-0 flex-1 truncate text-left">{{ placeholder }}</span>
    <kbd v-if="shortcut" class="hidden shrink-0 rounded border border-border px-1 py-0.5 font-mono text-[10px] lg:inline">{{ shortcut }}</kbd>
  </button>

  <Input
    v-else
    ref="inner"
    v-bind="inputAttrs"
    v-model="model"
    preset="search"
    :class="props.class"
    :size="size"
    :placeholder="placeholder"
    :aria-label="($attrs['aria-label'] as string) || placeholder"
    :data-testid="testId"
    :disabled="disabled"
    :readonly="readonly"
    :voice="voice"
    :clearable="clearable"
    @clear="emit('clear')"
    @keydown.enter="emit('submit')"
  />
</template>

<script setup lang="ts">
import { Search } from 'lucide-vue-next'
import { cn } from '~/lib/utils'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    class?: string
    size?: 'sm' | 'md' | 'lg'
    placeholder?: string
    testId?: string
    autofocus?: boolean
    trigger?: boolean
    shortcut?: string
    disabled?: boolean
    readonly?: boolean
    /** 3102 不挂载（无管理员转写鉴权/记账），仅 dev 告警 */
    voice?: boolean
    /** 输入后显示清空 X，默认开 */
    clearable?: boolean
  }>(),
  { trigger: false, voice: false, clearable: true },
)
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ activate: []; submit: []; clear: [] }>()

const attrs = useAttrs()
const inner = ref<{ focus: () => void } | null>(null)
const inputAttrs = computed(() => {
  const { class: _class, 'data-testid': _testId, ...rest } = attrs
  return rest
})

onMounted(() => {
  if (props.autofocus && !props.trigger) nextTick(() => inner.value?.focus())
})

defineExpose({ focus: () => inner.value?.focus() })
</script>
