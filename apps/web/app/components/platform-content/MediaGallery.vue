<template>
  <!-- 图片数组：轮播 + 缩略图条 + 计数；单图代理失败退直链，再失败占位明示 -->
  <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-black" data-media-gallery>
    <div class="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
      <img
        v-if="currentSrc"
        :key="currentSrc"
        :src="currentSrc"
        :alt="`配图 ${index + 1}`"
        :class="cn('max-h-full max-w-full rounded-lg shadow-2xl transition-transform', fit === 'cover' ? 'h-full w-full object-cover' : 'object-contain')"
        referrerpolicy="no-referrer"
        @error="onError"
      />
      <div v-else class="grid place-items-center gap-2 text-center text-white/50">
        <ImageOff class="h-6 w-6" />
        <p class="text-[12px]">{{ images.length ? '这张图未取到' : '暂无配图' }}</p>
      </div>
      <template v-if="images.length > 1">
        <button
          type="button"
          class="absolute left-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/75 disabled:opacity-25"
          :disabled="index <= 0"
          aria-label="上一张"
          @click="step(-1)"
        ><ChevronLeft class="h-5 w-5" /></button>
        <button
          type="button"
          class="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/75 disabled:opacity-25"
          :disabled="index >= images.length - 1"
          aria-label="下一张"
          @click="step(1)"
        ><ChevronRight class="h-5 w-5" /></button>
        <span class="pointer-events-none absolute right-3 top-3 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[11px] text-white/80 backdrop-blur-sm">
          {{ index + 1 }} / {{ images.length }}
        </span>
      </template>
      <button
        v-if="currentSrc"
        type="button"
        class="absolute bottom-3 right-3 rounded-lg bg-black/55 px-2.5 py-1 text-[11px] text-white/85 backdrop-blur-sm transition hover:bg-black/75"
        @click="fit = fit === 'cover' ? 'contain' : 'cover'"
      >{{ fit === 'cover' ? '完整显示' : '铺满画面' }}</button>
    </div>
    <div v-if="images.length > 1" class="shrink-0 border-t border-white/10 bg-[#111114] px-3 py-2">
      <div class="flex gap-1.5 overflow-x-auto pb-0.5 scrollbar-none" data-gallery-thumbs>
        <button
          v-for="(asset, i) in images"
          :key="asset.url || i"
          type="button"
          :class="cn('h-14 w-14 shrink-0 overflow-hidden rounded-md border transition', i === index ? 'border-white/80' : 'border-white/15 opacity-70 hover:opacity-100')"
          :aria-label="`第 ${i + 1} 张`"
          @click="emit('update:index', i)"
        >
          <img :src="thumbSrc(asset, i)" alt="" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { MediaAsset } from './types';

const props = defineProps<{ images: MediaAsset[]; index: number }>();
const emit = defineEmits<{ 'update:index': [number] }>();

const fit = ref<'cover' | 'contain'>('contain');
const proxyFailed = ref<Record<number, boolean>>({});
const failed = ref<Record<number, boolean>>({});
watch(() => props.images, () => { proxyFailed.value = {}; failed.value = {}; fit.value = 'contain'; });

const srcOf = (asset: MediaAsset | undefined, i: number) => {
  if (!asset || failed.value[i]) return '';
  if (asset.proxy_url && !proxyFailed.value[i]) return asset.proxy_url;
  return asset.url;
};
const currentSrc = computed(() => srcOf(props.images[props.index], props.index));
const thumbSrc = (asset: MediaAsset, i: number) => srcOf(asset, i) || asset.url;
const onError = () => {
  const asset = props.images[props.index];
  if (asset?.proxy_url && !proxyFailed.value[props.index] && asset.url && asset.url !== asset.proxy_url) {
    proxyFailed.value = { ...proxyFailed.value, [props.index]: true };
    return;
  }
  failed.value = { ...failed.value, [props.index]: true };
};
const step = (delta: number) => {
  const next = props.index + delta;
  if (next >= 0 && next < props.images.length) emit('update:index', next);
};
</script>
