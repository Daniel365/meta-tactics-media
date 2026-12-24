<script setup lang="ts">
/**
 * 供应商品牌图标：provider slug/名称 → /provider-icons/<key>.svg
 * （Lobe Icons MIT 自托管子集，商标归各厂商，仅标识对应供应商）。
 * 未知/自定义供应商回落首字头像，不留空。
 */
const props = withDefaults(defineProps<{
  providerKey?: string | null
  providerLabel?: string | null
  name?: string
  size?: number
}>(), { providerKey: null, providerLabel: null, name: '', size: 28 })

const ALIAS: Record<string, string> = {
  'volcengine-ark': 'volcengine-ark', volcengine: 'volcengine-ark', '火山方舟': 'volcengine-ark', '火山引擎': 'volcengine-ark',
  openai: 'openai', anthropic: 'anthropic', claude: 'anthropic',
  'google-gemini': 'google-gemini', gemini: 'google-gemini', google: 'google-gemini',
  deepseek: 'deepseek', siliconflow: 'siliconflow', siliconcloud: 'siliconflow', '硅基流动': 'siliconflow',
  openrouter: 'openrouter',
  meta: 'meta', llama: 'meta', kimi: 'kimi', moonshot: 'kimi', '月之暗面': 'kimi',
  zai: 'zai', 'z.ai': 'zai', zhipu: 'zai', '智谱': 'zai', glm: 'zai',
  minimax: 'minimax', 'xiaomi-mimo': 'xiaomi-mimo', xiaomi: 'xiaomi-mimo', mimo: 'xiaomi-mimo', '小米': 'xiaomi-mimo',
  qwen: 'qwen', dashscope: 'qwen', bailian: 'qwen', '通义千问': 'qwen', '百炼': 'qwen',
  'local-codebuddy': 'local-codebuddy', codebuddy: 'local-codebuddy', 'codebuddy code': 'local-codebuddy',
  'local-codex': 'local-codex', codex: 'local-codex', 'codex cli': 'local-codex',
  'local-opencode': 'local-opencode', opencode: 'local-opencode',
  'local-pi': 'local-pi', pi: 'local-pi',
  jimeng: 'jimeng', '即梦': 'jimeng',
}
const failed = ref(false)
watch(() => [props.providerKey, props.providerLabel], () => { failed.value = false })
const displayName = computed(() => props.providerLabel || props.name || props.providerKey || '')
const src = computed(() => {
  if (failed.value) return ''
  const raw = (props.providerKey ?? '').trim()
  if (/^(https?:)?\/\//.test(raw) || raw.startsWith('/')) return raw
  const key = ALIAS[raw.toLowerCase()] || ALIAS[(props.providerLabel ?? '').trim().toLowerCase()]
    || ALIAS[(props.providerLabel ?? '').trim()]
  return key ? `/provider-icons/${key}.svg` : ''
})
</script>

<template>
  <span
    class="grid shrink-0 place-items-center overflow-hidden rounded-full bg-white ring-1 ring-border"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :title="displayName"
  >
    <img
      v-if="src" :src="src" :alt="displayName" loading="lazy" draggable="false"
      class="object-contain" :style="{ width: `${Math.round(size * 0.72)}px`, height: `${Math.round(size * 0.72)}px` }"
      @error="failed = true"
    >
    <span v-else class="font-semibold text-muted-foreground" :style="{ fontSize: `${Math.round(size * 0.42)}px` }">{{ displayName.slice(0, 1) }}</span>
  </span>
</template>
