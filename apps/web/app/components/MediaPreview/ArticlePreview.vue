<template>
  <!--
    公众号长文 / 图文正文的阅读器。
    这类素材在素材库里被 `video_ready` 判成「没有可播源」，于是详情页只能显示一个封面；
    正文其实一直躺在 sources.fulltext 里，没人读它。
  -->
  <div class="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div class="min-h-0 overflow-y-auto bg-[#111114]">
      <!-- 阅读区：最大宽度限制到 68ch，超过这个宽度长文的行会太长、眼睛回扫困难 -->
      <article ref="articleEl" class="mx-auto w-full max-w-[68ch] px-5 py-6 sm:px-8" data-preview-article>
        <h1 class="text-[20px] font-semibold leading-snug text-white">{{ detail.title || '未命名长文' }}</h1>

        <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-white/55">
          <span v-if="authorName">{{ authorName }}</span>
          <span v-if="detail.published_at">发布 {{ dateOf(detail.published_at) }}</span>
          <span v-if="detail.chars" class="font-mono">{{ detail.chars.toLocaleString('zh-CN') }} 字</span>
          <span
            :class="cn('rounded-full px-2 py-0.5 text-[10.5px]', tone === 'real' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300')"
            data-text-source
          >{{ textSourceLabel(detail.text_source, detail.text_note) }}</span>
        </div>

        <!-- 正文：段落用空白保留，不解析 markdown/HTML —— 抓下来的就是纯文本，再解析一遍反而出错 -->
        <div class="mt-5 text-[14.5px] leading-[1.95] text-white/85">
          <p v-if="body" class="whitespace-pre-wrap break-words">{{ body }}</p>
          <p v-else class="rounded-lg border border-white/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-white/50">
            {{ detail.text_note || '这条素材还没有正文。点「打开原文」可以看原站内容；也可以回到选题页对这条素材「提取全文」。' }}
          </p>
        </div>

        <!-- 配图：正文之后统一列出，不假装它们出现在正文的某个位置 -->
        <section v-if="images.length" class="mt-6 grid gap-2" data-preview-images>
          <h2 class="text-[11px] font-semibold uppercase tracking-wider text-white/45">配图 · {{ images.length }}</h2>
          <img
            v-for="(src, i) in images"
            :key="src"
            :src="src"
            :alt="`配图 ${i + 1}`"
            class="w-full rounded-lg border border-white/10"
            loading="lazy"
            referrerpolicy="no-referrer"
          />
        </section>

        <a
          v-if="detail.url"
          :href="detail.url"
          target="_blank"
          rel="noopener"
          class="mt-7 inline-flex items-center gap-1 text-[12.5px] text-white/65 hover:text-white"
        ><ExternalLink class="h-3.5 w-3.5" />在原站打开</a>
      </article>
    </div>

    <aside class="min-h-0 overflow-y-auto border-t border-white/10 bg-[#0e0e11] p-4 lg:border-l lg:border-t-0" data-preview-info>
      <div class="flex items-start gap-3">
        <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-[13px]">@</div>
        <div class="min-w-0 grid gap-0.5">
          <strong class="truncate text-[13.5px]">{{ authorName }}</strong>
          <span class="text-[11px] text-white/50">{{ sourceLabelOf(detail.source) }}</span>
        </div>
      </div>

      <div class="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-white/60">
        <span v-if="detail.stats?.likes != null">点赞 {{ fmt(detail.stats.likes) }}</span>
        <span v-if="detail.stats?.collects != null">收藏 {{ fmt(detail.stats.collects) }}</span>
        <span v-if="detail.stats?.comments != null">评论 {{ fmt(detail.stats.comments) }}</span>
        <span v-if="detail.createdAt">入库 {{ dateOf(detail.createdAt) }}</span>
      </div>

      <!-- 目录：只有正文里真的存在像标题的短行时才显示，没有就不硬造 -->
      <section v-if="outline.length" class="mt-4">
        <h3 class="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-white/45">目录</h3>
        <ol class="grid gap-1">
          <li v-for="(o, i) in outline" :key="i">
            <button
              type="button"
              class="w-full truncate rounded-md px-2 py-1 text-left text-[12px] text-white/70 transition hover:bg-white/10 hover:text-white"
              @click="jumpTo(o.index)"
            >{{ o.title }}</button>
          </li>
        </ol>
      </section>

      <p v-if="detail.text_note" class="mt-4 rounded-lg border border-white/10 px-2.5 py-2 text-[11px] leading-relaxed text-white/45">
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
import { ExternalLink } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { authorNameOf, dateOf, extractOutline, fmt, sourceLabelOf, textSourceLabel } from './shared';

const props = defineProps<{ detail: any }>();

const articleEl = ref<HTMLElement | null>(null);
const body = computed(() => String(props.detail?.fulltext ?? '').trim());
const outline = computed(() => extractOutline(body.value));
const images = computed<string[]>(() => (Array.isArray(props.detail?.images) ? props.detail.images.filter(Boolean) : []));
/** 作者名：详情接口给字符串，feed 归一后是对象，统一取一次 */
const authorName = computed(() => authorNameOf(props.detail));
/** 有真实正文才算「可信」，元数据兜底要明确标出来 */
const tone = computed(() => (props.detail?.text_source === 'page' || props.detail?.text_source === 'transcript' ? 'real' : 'weak'));

/**
 * 目录跳转：正文是单个 <pre>/<p>，没法按锚点滚。
 * 用行号估算偏移（每行约占同样的行高），比不做任何响应强，也不会跳错到别的素材。
 */
const jumpTo = (lineIndex: number) => {
  const el = articleEl.value;
  if (!el) return;
  const lines = body.value.split('\n');
  const ratio = lines.length > 1 ? lineIndex / lines.length : 0;
  el.scrollTo({ top: el.scrollHeight * ratio, behavior: 'smooth' });
};
</script>
