<template>
  <!--
    封面三级回退全站一处实现：代理 → 直链 → 平台色首字牌。
    失败文案「封面未取到」，不冒充原作失效。
  -->
  <div :class="cn('relative overflow-hidden bg-secondary', ratioClass, props.class)" data-cover-image>
    <img
      v-if="src && !failed"
      :src="src"
      :alt="alt"
      class="absolute inset-0 h-full w-full object-cover"
      loading="lazy"
      decoding="async"
      referrerpolicy="no-referrer"
      @error="onError"
    />
    <div v-else class="absolute inset-0" :style="{ background: placeholderBg }" aria-hidden="true">
      <span class="absolute inset-0 bg-[radial-gradient(120%_75%_at_50%_0%,rgba(255,255,255,0.16),transparent_65%)]" />
      <span
        v-if="!failed"
        class="absolute inset-0 grid place-items-center select-none font-serif text-[40px] font-bold leading-none text-white/90 drop-shadow-sm"
      >{{ initial }}</span>
      <span v-else class="absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center" data-cover-unavailable>
        <ImageOff class="h-4 w-4 text-white/75" stroke-width="1.75" />
        <span class="text-[10.5px] font-medium leading-tight text-white/90">封面未取到</span>
      </span>
    </div>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { ImageOff } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { MediaAsset } from './types';

const props = withDefaults(defineProps<{
  asset?: MediaAsset | null;
  /** 旧形状直传：proxy 优先，direct 回退 */
  proxyUrl?: string;
  directUrl?: string;
  title?: string;
  platform?: string;
  ratio?: '3:4' | '4:5' | '16:9' | '2.35:1' | 'none';
  class?: string;
}>(), { ratio: '3:4' });

const alt = computed(() => props.title ?? '');
const proxy = computed(() => String(props.asset?.proxy_url ?? props.proxyUrl ?? '').trim());
const direct = computed(() => String(props.asset?.url ?? props.directUrl ?? '').trim());
const proxyFailed = ref(false);
const failed = ref(false);
watch([proxy, direct], () => { proxyFailed.value = false; failed.value = false; });

const src = computed(() => {
  if (proxy.value && !proxyFailed.value) return proxy.value;
  return direct.value;
});
const onError = () => {
  if (!proxyFailed.value && proxy.value && direct.value && direct.value !== proxy.value) {
    proxyFailed.value = true;
    return;
  }
  failed.value = true;
};

const ratioClass = computed(() => ({
  '3:4': 'aspect-[3/4]', '4:5': 'aspect-[4/5]', '16:9': 'aspect-video',
  '2.35:1': 'aspect-[2.35/1]', none: '',
}[props.ratio]));

const PLATFORM_GRADIENTS: Record<string, string> = {
  douyin: 'linear-gradient(160deg,#2b3445,#10141c 70%)',
  xiaohongshu: 'linear-gradient(160deg,#ff5a72,#c81e3a 75%)',
  wechat: 'linear-gradient(160deg,#38d07f,#0d8f4e 75%)',
  wechat_channels: 'linear-gradient(160deg,#38d07f,#0d8f4e 75%)',
  x: 'linear-gradient(160deg,#2f3336,#0b0b0d 75%)',
  youtube: 'linear-gradient(160deg,#ff4b5c,#b30014 75%)',
};
const placeholderBg = computed(() => {
  const fixed = PLATFORM_GRADIENTS[props.platform ?? ''];
  if (fixed) return fixed;
  let h = 0;
  const seed = `${props.platform}:${props.title}`;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const hue = Math.abs(h) % 360;
  return `linear-gradient(135deg, hsl(${hue} 42% 58%), hsl(${(hue + 42) % 360} 46% 36%))`;
});
const initial = computed(() => String(props.title ?? '').trim().charAt(0) || '素');
</script>
