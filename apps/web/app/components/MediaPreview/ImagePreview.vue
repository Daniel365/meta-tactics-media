<template>
  <!--
    图文 / 图片素材的详情层。
    上一版这类素材被当成「没有可播源」压成一张小封面，图文里的配图与正文都没地方看。
    这里左侧主图 + 底部缩略图条，右侧信息栏放正文摘要与元信息。
  -->
  <div class="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div class="relative flex min-h-0 flex-col overflow-hidden bg-black">
      <!-- 主图区：object-contain 保证长图不被裁切；点击切 1:1 / 适应 -->
      <div class="relative flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
        <img
          v-if="currentSrc"
          :key="currentSrc"
          :src="currentSrc"
          :alt="`配图 ${imageIndex + 1}`"
          :class="cn('max-h-full max-w-full rounded-lg shadow-2xl transition-transform', fit === 'cover' ? 'h-full w-full object-cover' : 'object-contain')"
          referrerpolicy="no-referrer"
          @error="onImageError"
        />
        <div v-else class="grid place-items-center gap-2 text-center text-white/50">
          <ImageOff class="h-6 w-6" />
          <p class="text-[12px]">暂无配图</p>
        </div>

        <!-- 多图：左右切图。键盘 ←→ 同效 -->
        <template v-if="images.length > 1">
          <button
            type="button"
            class="absolute left-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/75 disabled:opacity-25"
            :disabled="imageIndex <= 0"
            aria-label="上一张"
            @click="stepImage(-1)"
          ><ChevronLeft class="h-5 w-5" /></button>
          <button
            type="button"
            class="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition hover:bg-black/75 disabled:opacity-25"
            :disabled="imageIndex >= images.length - 1"
            aria-label="下一张"
            @click="stepImage(1)"
          ><ChevronRight class="h-5 w-5" /></button>
          <span class="pointer-events-none absolute right-3 top-3 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[11px] text-white/80 backdrop-blur-sm">
            {{ imageIndex + 1 }} / {{ images.length }}
          </span>
        </template>

        <button
          v-if="currentSrc"
          type="button"
          class="absolute bottom-3 right-3 rounded-lg bg-black/55 px-2.5 py-1 text-[11px] text-white/85 backdrop-blur-sm transition hover:bg-black/75"
          @click="fit = fit === 'cover' ? 'contain' : 'cover'"
        >{{ fit === 'cover' ? '完整显示' : '铺满画面' }}</button>
      </div>

      <!-- 缩略图条：多图才有意义 -->
      <div v-if="images.length > 1" class="shrink-0 border-t border-white/10 bg-[#111114] px-3 py-2">
        <div class="flex gap-1.5 overflow-x-auto pb-0.5" data-preview-thumbs>
          <button
            v-for="(src, i) in images"
            :key="src"
            type="button"
            :class="cn(
              'h-14 w-14 shrink-0 overflow-hidden rounded-md border transition',
              i === imageIndex ? 'border-white/80' : 'border-white/15 opacity-70 hover:opacity-100',
            )"
            :aria-label="`第 ${i + 1} 张`"
            @click="imageIndex = i"
          >
            <img :src="src" alt="" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
          </button>
        </div>
      </div>
    </div>

    <aside class="min-h-0 overflow-y-auto border-t border-white/10 bg-[#111114] p-4 lg:border-l lg:border-t-0" data-preview-info>
      <div class="flex items-start gap-3">
        <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-[13px]">@</div>
        <div class="min-w-0 grid gap-0.5">
          <strong class="truncate text-[13.5px]">{{ authorName }}</strong>
          <span class="text-[11px] text-white/50">{{ sourceLabelOf(detail.source) }}</span>
        </div>
      </div>

      <h2 class="mt-3 text-[14px] font-semibold leading-snug">{{ detail.title }}</h2>

      <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-white/60">
        <span v-if="detail.stats?.likes != null">点赞 {{ fmt(detail.stats.likes) }}</span>
        <span v-if="detail.stats?.collects != null">收藏 {{ fmt(detail.stats.collects) }}</span>
        <span v-if="detail.stats?.comments != null">评论 {{ fmt(detail.stats.comments) }}</span>
        <span v-if="detail.published_at">发布 {{ dateOf(detail.published_at) }}</span>
        <span v-if="detail.createdAt">入库 {{ dateOf(detail.createdAt) }}</span>
        <span v-if="images.length">{{ images.length }} 张配图</span>
      </div>

      <section v-if="excerpt" class="mt-3 rounded-lg bg-white/5 p-3">
        <h3 class="mb-1 text-[11px] font-semibold uppercase tracking-wider text-white/50">正文</h3>
        <p class="whitespace-pre-wrap text-[12px] leading-relaxed text-white/80">{{ excerpt }}</p>
        <p v-if="detail.chars > excerpt.length" class="mt-1.5 text-[11px] text-white/40">共 {{ detail.chars.toLocaleString('zh-CN') }} 字</p>
      </section>

      <p v-else-if="detail.text_note" class="mt-3 rounded-lg border border-white/10 px-3 py-2 text-[11.5px] leading-relaxed text-white/45">
        {{ detail.text_note }}
      </p>

      <a
        v-if="detail.url"
        :href="detail.url"
        target="_blank"
        rel="noopener"
        class="mt-4 inline-flex items-center gap-1 text-[12px] text-white/70 hover:text-white"
      ><ExternalLink class="h-3.5 w-3.5" />在原站打开</a>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { authorNameOf, dateOf, fmt, sourceLabelOf } from './shared';

const props = defineProps<{ detail: any; imageIndex: number }>();
const emit = defineEmits<{ 'update:imageIndex': [number] }>();

/** 铺满 vs 完整显示：长图/宽图两种看法，默认完整（不裁掉内容） */
const fit = ref<'cover' | 'contain'>('contain');
const failed = ref<Record<number, boolean>>({});

/**
 * 配图地址三级回退：代理地址 → 原站直链 → 空。
 * 代理可能因为 Referer/签名拉不到，直链在浏览器里有时反而能出图。
 */
const images = computed<string[]>(() => {
  const proxied = Array.isArray(props.detail?.images) ? props.detail.images.filter(Boolean) : [];
  const raw = Array.isArray(props.detail?.image_sources) ? props.detail.image_sources.filter(Boolean) : [];
  return proxied.map((src: string, i: number) => (failed.value[i] ? raw[i] ?? '' : src)).filter(Boolean);
});
const currentSrc = computed(() => images.value[props.imageIndex] ?? '');
const excerpt = computed(() => {
  const text = String(props.detail?.excerpt ?? '').trim();
  return text.length > 4 ? text : '';
});
/** 作者名：详情接口给字符串，feed 归一后是对象，统一取一次 */
const authorName = computed(() => authorNameOf(props.detail));

const onImageError = () => {
  // 代理挂了换直链，直链也挂了就留空占位（不反复重试同一张）
  failed.value = { ...failed.value, [props.imageIndex]: true };
};
const stepImage = (delta: number) => {
  const next = props.imageIndex + delta;
  if (next >= 0 && next < images.value.length) emit('update:imageIndex', next);
};

// 切到别的素材时回到第一张、回到完整显示
watch(() => props.detail?.id, () => {
  failed.value = {};
  fit.value = 'contain';
  emit('update:imageIndex', 0);
});
</script>
