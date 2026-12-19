<template>
  <!--
    短内容兜底：小红书 note / X 动态 / 抓不到正文的链接。
    它的存在就是为了让「这条素材只记录了封面与链接」那句说明彻底消失——
    至少给到封面大图、标题、一句正文和「打开原文」。
  -->
  <div class="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div class="relative flex min-h-0 items-center justify-center overflow-hidden bg-black p-2 sm:p-4">
      <div class="relative h-full max-h-full w-full max-w-[560px] overflow-hidden rounded-lg bg-neutral-900 shadow-2xl" data-preview-cover>
        <img
          v-if="cover"
          :src="cover"
          alt="封面"
          class="h-full w-full object-contain"
          referrerpolicy="no-referrer"
          @error="coverFailed = true"
        />
        <div v-else class="grid h-full w-full place-items-center gap-2 text-white/45">
          <ImageOff class="h-6 w-6" />
          <p class="text-[12px]">{{ coverFailed ? '封面加载失败' : '暂无封面' }}</p>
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

      <h2 class="mt-3 text-[14px] font-semibold leading-snug">{{ detail.title || '未命名素材' }}</h2>

      <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-white/60">
        <span v-if="detail.stats?.likes != null">点赞 {{ fmt(detail.stats.likes) }}</span>
        <span v-if="detail.stats?.collects != null">收藏 {{ fmt(detail.stats.collects) }}</span>
        <span v-if="detail.stats?.comments != null">评论 {{ fmt(detail.stats.comments) }}</span>
        <span v-if="detail.published_at">发布 {{ dateOf(detail.published_at) }}</span>
        <span v-if="detail.createdAt">入库 {{ dateOf(detail.createdAt) }}</span>
      </div>

      <p v-if="excerpt" class="mt-3 whitespace-pre-wrap rounded-lg bg-white/5 p-3 text-[12px] leading-relaxed text-white/80">{{ excerpt }}</p>
      <p v-else class="mt-3 text-[11.5px] leading-relaxed text-white/45">
        {{ detail.text_note || '这条素材只记录了标题与链接，原站有完整内容。' }}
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
import { ExternalLink, ImageOff } from 'lucide-vue-next';
import { authorNameOf, dateOf, fmt, sourceLabelOf } from './shared';

const props = defineProps<{ detail: any }>();
const coverFailed = ref(false);
const cover = computed(() => String(props.detail?.cover ?? props.detail?.cover_source_url ?? '').trim());
const excerpt = computed(() => String(props.detail?.excerpt ?? props.detail?.fulltext ?? '').trim());
/** 作者名：详情接口给字符串，feed 归一后是对象，统一取一次 */
const authorName = computed(() => authorNameOf(props.detail));
watch(() => props.detail?.id, () => { coverFailed.value = false; });
</script>
