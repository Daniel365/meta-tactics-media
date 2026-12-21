<template>
  <span
    :class="
      cn(
        'grid shrink-0 place-items-center rounded-lg border border-border/60 bg-muted/40',
        sizeClass,
        muted && 'opacity-50 grayscale',
      )
    "
  >
    <span v-if="!url" :class="cn(iconClass, 'text-muted-foreground')" aria-hidden="true">
      <Terminal class="size-full" />
    </span>
    <span
      v-else-if="MONO_ENGINE_IDS.has(engineId)"
      :class="cn(iconClass, 'bg-foreground')"
      :style="logoStyle"
      aria-hidden="true"
    />
    <img
      v-else
      :src="url"
      :alt="label ? `${label} 图标` : ''"
      :class="cn(iconClass, 'object-contain')"
      loading="lazy"
      @error="failed = true"
    />
  </span>
</template>

<script setup lang="ts">
/**
 * 本地引擎品牌图标：与插件中心「本地桥接」保持一致，供模型管理等页面复用。
 * 彩色 SVG 走 <img>；单色图标用 CSS mask 跟随主题色；加载失败/未知引擎回退 Terminal。
 */
import { Terminal } from 'lucide-vue-next';
import { cn } from '~/lib/utils';

const props = withDefaults(
  defineProps<{
    engineId: string;
    label?: string;
    size?: 'sm' | 'md' | 'lg';
    muted?: boolean;
  }>(),
  { label: '', size: 'md', muted: false },
);

/** 这些供应商的图标是单色 currentColor，用 CSS mask 跟随主题色；其余是彩色 SVG 走 <img> */
const MONO_ENGINE_IDS = new Set(['grok', 'hermes', 'opencode']);

const ENGINE_LOGO_MODULES = import.meta.glob('../assets/icons/engines/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const ENGINE_LOGOS: Record<string, string> = Object.fromEntries(
  Object.entries(ENGINE_LOGO_MODULES).map(([path, url]) => [path.split('/').pop()!.replace(/\.svg$/, ''), url]),
);

const failed = ref(false);
watch(
  () => props.engineId,
  () => {
    failed.value = false;
  },
);

const url = computed(() => (failed.value ? '' : (ENGINE_LOGOS[props.engineId] ?? '')));
const sizeClass = computed(() => ({ sm: 'size-6', md: 'size-8', lg: 'size-9' })[props.size]);
const iconClass = computed(() => ({ sm: 'size-3.5', md: 'size-[18px]', lg: 'size-5' })[props.size]);
/** mask url 必须带双引号：小图标会被 Vite 内联成含单引号的 data URI */
const logoStyle = computed(() => {
  const mask = `url("${url.value}")`;
  return {
    maskImage: mask,
    maskSize: 'contain',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskImage: mask,
    WebkitMaskSize: 'contain',
    WebkitMaskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
  };
});
</script>
