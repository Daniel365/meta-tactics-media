<template>
  <!--
    封面回退全站一处实现：代理 → 直链 → 平台无图底图 → 中性占位。
    有图居中不丢主体：与框比例接近时 object-cover 铺满；
    比例差大（如公众号 2.35:1 横图进 3:4 竖框）时同图模糊垫底 +
    前景 object-contain 完整居中。无图底图按平台配置（cover-fallback.ts，
    默认小红书红底 logo），同样 contain 完整居中 + 同图模糊垫底，不裁字；
    没配底图的平台走中性占位：中性面随亮暗主题 + 细平台色条 + 小号首字。
    compact（横版卡小缩略图）：无图底图不整片铺满，以接近封面列宽的
    大号底图居中于中性底（太小看不清平台字样）；真实横图模糊垫底
    弱化，竖图轻裁时焦点偏上不切头。
    失败文案「封面未取到」，不冒充原作失效。
  -->
  <div :class="cn('@container relative overflow-hidden bg-secondary', ratioClass, props.class)" data-cover-image>
    <template v-if="src && !failed">
      <img
        v-if="needsContain"
        :src="src"
        alt=""
        aria-hidden="true"
        :class="cn('absolute inset-0 h-full w-full scale-110 object-cover object-center blur-xl', compact ? 'opacity-40 saturate-100' : 'opacity-70 saturate-150')" 
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
      />
      <img
        :src="src"
        :alt="alt"
        :class="cn(
          'absolute inset-0 h-full w-full',
          needsContain ? 'object-contain object-center' : compact ? 'object-cover object-[center_22%]' : 'object-cover object-center',
        )"
        :data-cover-fit="needsContain ? 'contain' : 'cover'"
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        @load="onLoad"
        @error="onError"
      />
    </template>
    <!-- 平台无图底图 compact：中性底 + 细平台色条 + 大号底图居中（约占封面列宽 88%，平台字样可读），不整片饱和色块 -->
    <div v-else-if="compact && fallbackUrl && !fallbackFailed" class="absolute inset-0 grid place-items-center bg-subtle" aria-hidden="true" data-cover-fallback-compact>
      <span class="absolute inset-x-0 top-0 h-[3px]" :style="{ background: platformColor }" />
      <img
        :src="fallbackUrl"
        alt=""
        class="w-[88%] max-w-[104px] rounded-md object-contain shadow-sm ring-1 ring-black/10" data-cover-fallback-size="large"
        loading="lazy"
        decoding="async"
        data-cover-fallback
        @error="fallbackFailed = true"
      />
    </div>
    <!-- 平台无图底图（大卡）：完整居中不裁主体，同图模糊垫底补齐竖框 -->
    <template v-else-if="fallbackUrl && !fallbackFailed">
      <img
        :src="fallbackUrl"
        alt=""
        aria-hidden="true"
        class="absolute inset-0 h-full w-full scale-110 object-cover object-center opacity-80 blur-xl saturate-150"
        loading="lazy"
        decoding="async"
        data-cover-fallback-bg
      />
      <img
        :src="fallbackUrl"
        alt=""
        aria-hidden="true"
        class="absolute inset-0 h-full w-full object-contain object-center"
        loading="lazy"
        decoding="async"
        data-cover-fallback
        @error="fallbackFailed = true"
      />
    </template>
    <!-- bg-subtle 才是浅中性面；本项目 bg-muted 映射 muted-foreground 灰字色 -->
    <div v-else class="absolute inset-0 bg-subtle" aria-hidden="true" data-cover-placeholder>
      <span class="absolute inset-x-0 top-0 h-[3px]" :style="{ background: platformColor }" />
      <span
        v-if="!failed"
        class="absolute inset-0 grid place-items-center select-none font-serif text-[clamp(12px,16cqw,28px)] font-semibold leading-none text-muted-foreground/60"
      >{{ initial }}</span>
      <span v-else class="absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center" data-cover-unavailable>
        <ImageOff class="h-4 w-4 text-muted-foreground/70" stroke-width="1.75" />
        <span class="text-[10.5px] font-medium leading-tight text-muted-foreground">封面未取到</span>
      </span>
    </div>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { ImageOff } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { coverFallbackOf } from './cover-fallback';
import type { MediaAsset } from './types';

const props = withDefaults(defineProps<{
  asset?: MediaAsset | null;
  /** 旧形状直传：proxy 优先，direct 回退 */
  proxyUrl?: string;
  directUrl?: string;
  title?: string;
  platform?: string;
  ratio?: '3:4' | '4:5' | '16:9' | '2.35:1' | 'none';
  /** 横版卡小缩略图：fallback 大号底图（约列宽 88%）中性底、垫底弱化、轻裁焦点偏上 */
  compact?: boolean;
  class?: string;
}>(), { ratio: '3:4', compact: false });

const alt = computed(() => props.title ?? '');
const proxy = computed(() => String(props.asset?.proxy_url ?? props.proxyUrl ?? '').trim());
const direct = computed(() => String(props.asset?.url ?? props.directUrl ?? '').trim());
const proxyFailed = ref(false);
const failed = ref(false);
const fallbackFailed = ref(false);
const imageRatio = ref<number | null>(null);
/** 平台无图底图（cover-fallback.ts 配置，未配为 ''） */
const fallbackUrl = computed(() => coverFallbackOf(props.platform)?.fallback_url ?? '');
watch([proxy, direct, fallbackUrl], () => { proxyFailed.value = false; failed.value = false; fallbackFailed.value = false; imageRatio.value = null; });

const src = computed(() => {
  if (proxy.value && !proxyFailed.value) return proxy.value;
  return direct.value;
});
const onLoad = (e: Event) => {
  const img = e.target as HTMLImageElement;
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    imageRatio.value = img.naturalWidth / img.naturalHeight;
  }
};
const onError = () => {
  if (!proxyFailed.value && proxy.value && direct.value && direct.value !== proxy.value) {
    proxyFailed.value = true;
    imageRatio.value = null;
    return;
  }
  failed.value = true;
};

const ratioClass = computed(() => ({
  '3:4': 'aspect-[3/4]', '4:5': 'aspect-[4/5]', '16:9': 'aspect-video',
  '2.35:1': 'aspect-[2.35/1]', none: '',
}[props.ratio]));
const frameRatio = computed<number | null>(() => ({
  '3:4': 3 / 4, '4:5': 4 / 5, '16:9': 16 / 9, '2.35:1': 2.35, none: null,
}[props.ratio]));
/** 与框比例差超过约 35% 就完整居中，避免 cover 把主体裁掉 */
const needsContain = computed(() => {
  if (!imageRatio.value || !frameRatio.value) return false;
  const diff = imageRatio.value / frameRatio.value;
  return diff > 1.35 || diff < 1 / 1.35;
});

const PLATFORM_COLORS: Record<string, string> = {
  douyin: '#3a4356',
  xiaohongshu: '#e0334f',
  wechat: '#1aad5c',
  wechat_channels: '#1aad5c',
  x: '#3f4347',
  youtube: '#e02b3c',
};
const platformColor = computed(() => {
  const fixed = PLATFORM_COLORS[props.platform ?? ''];
  if (fixed) return fixed;
  let h = 0;
  const seed = `${props.platform}:${props.title}`;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(h) % 360} 42% 52%)`;
});
const initial = computed(() => String(props.title ?? '').trim().charAt(0) || '素');
</script>
