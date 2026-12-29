<template>
  <!--
    平台内容卡片：形态决定展现，平台差异只进角标文案。
    竖卡封面统一 3:4 等高（横图在框内完整居中，见 CoverImage）。
    横版卡封面按封面朝向分框：竖封面（短视频/图卡）用 3:4 竖缩略图，
    横封面（长文等）用 16:9——竖图塞横框只会缩小居中、两侧大片模糊垫底；
    card_note 图数徽标、short_video 时长 + 播放、
    rich_article 阅读量、hotspot 热度（点赞）只进角标与指标行。
    页面只组合插槽（badges/actions/footer），不再猜字段。
  -->
  <article
    :class="cn(
      'group relative flex h-full overflow-hidden rounded-xl border bg-card/90 text-left backdrop-blur transition duration-200',
      'hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-md',
      selected ? 'border-primary ring-1 ring-primary/40' : 'border-border',
      horizontal ? 'flex-row' : 'flex-col',
    )"
    :data-content-form="content.form"
    :data-content-id="content.id"
  >
    <div
      :class="cn('relative shrink-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', !horizontal ? 'w-full' : portraitCover ? 'w-[76px] sm:w-[88px]' : 'w-[128px] sm:w-[160px]')"
      :data-cover-orientation="horizontal ? (portraitCover ? 'portrait' : 'landscape') : undefined" 
      role="button"
      tabindex="0"
      :aria-label="`预览 ${content.title}`"
      @click.stop="emit('open')"
      @keydown.enter.prevent.stop="emit('open')"
      @keydown.space.prevent.stop="emit('open')"
    >
      <CoverImage
        :asset="content.cover"
        :title="content.title"
        :platform="content.platform"
        :ratio="horizontal && !portraitCover ? '16:9' : '3:4'"
        class="w-full"
      >
        <div class="absolute left-2 top-2 flex max-w-[78%] flex-wrap items-center gap-1">
          <slot name="badges">
            <span class="truncate rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium leading-[14px] text-white backdrop-blur-sm">
              {{ platformTextOf(content.platform) }}
            </span>
          </slot>
        </div>
        <span
          v-if="content.form === 'card_note' && content.image_count > 1"
          class="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm"
          data-card-image-count
        ><Images class="h-3 w-3" />{{ content.image_count }}</span>
        <span
          v-if="content.form === 'short_video'"
          class="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white backdrop-blur-sm"
          data-card-video-indicator
        ><Play class="h-3 w-3 fill-current" />视频</span>
        <span
          v-if="durLabel"
          class="absolute bottom-1.5 right-1.5 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white backdrop-blur-sm"
          data-card-duration
        >{{ durLabel }}</span>
        <span
          v-if="content.form === 'short_video'"
          class="pointer-events-none absolute inset-0 grid place-items-center bg-black/15 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <span class="grid h-11 w-11 place-items-center rounded-full bg-black/60 text-white shadow-lg backdrop-blur-sm"><Play class="ml-0.5 h-5 w-5 fill-current" /></span>
        </span>
      </CoverImage>
      <div v-if="selectable || favorite !== undefined" class="absolute right-1.5 top-1.5 flex items-center gap-1">
        <button
          v-if="selectable"
          type="button"
          role="checkbox"
          :aria-checked="selected"
          :aria-label="`选择 ${content.title}`"
          :class="cn(
            'grid h-5 w-5 place-items-center rounded-[5px] border transition',
            selected
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-white/60 bg-black/40 text-transparent hover:bg-black/60 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
          )"
          @click.stop="emit('update:selected', !selected)"
        ><Check class="h-3 w-3" stroke-width="3" /></button>
        <button
          v-if="favorite !== undefined"
          type="button"
          :aria-label="favorite ? '取消收藏' : '收藏'"
          :aria-pressed="favorite"
          :class="cn(
            'grid h-5 w-5 place-items-center rounded-[5px] border border-white/50 bg-black/40 backdrop-blur-sm transition hover:bg-black/60',
            favorite ? 'opacity-100' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
          )"
          @click.stop="emit('favorite')"
        ><Star class="h-3 w-3" :class="favorite ? 'fill-primary text-primary' : 'text-white'" /></button>
      </div>
    </div>

    <div
      class="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 p-2.5 text-[14px]"
      @click="emit('open')"
      @keydown.enter.prevent="emit('open')"
    >
      <h3 class="line-clamp-2 min-h-[2.5em] text-[13.5px] font-semibold leading-[1.28] tracking-[-0.005em]" :title="content.title">
        {{ content.title || '未命名内容' }}
      </h3>
      <p v-if="horizontal && content.digest" class="line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">{{ content.digest }}</p>
      <div class="flex min-w-0 items-center gap-1.5 text-[11px] leading-none text-muted-foreground">
        <AuthorLine :author="content.author" class="min-w-0" />
        <span aria-hidden="true" class="shrink-0 text-muted-foreground/35">·</span>
        <span class="shrink-0 font-mono text-[10.5px] tabular-nums">{{ timeLabel }}</span>
        <span class="ml-auto shrink-0 text-[10.5px] text-muted-foreground/75">{{ FORM_LABEL[content.form] }}</span>
      </div>
      <StatsLine :content="content" />
      <!-- footer 操作行：左侧 actions，右侧图标组（actions-right + 打开原文）相邻右对齐。
           图标一律 IconButton 统一 24px/14px，禁止各卡自创图标框或双 ml-auto 撑开 -->
      <div class="mt-auto flex min-h-[24px] flex-wrap items-center gap-1" @click.stop>
        <slot name="actions" />
        <span class="ml-auto flex shrink-0 items-center gap-0.5" data-card-icon-actions>
          <slot name="actions-right" />
          <IconButton
            v-if="content.url"
            as="a"
            :href="content.url"
            target="_blank"
            rel="noopener"
            aria-label="打开原文"
            title="打开原文"
            data-open-original
            @click.stop
          ><ExternalLink /></IconButton>
        </span>
      </div>
      <div v-if="$slots.footer" @click.stop>
        <slot name="footer" />
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { Check, ExternalLink, Images, Play, Star } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import IconButton from '~/components/ui/IconButton.vue';
import CoverImage from './CoverImage.vue';
import AuthorLine from './AuthorLine.vue';
import StatsLine from './StatsLine.vue';
import { FORM_LABEL, fmtDuration, normalizeContent, platformTextOf, type PlatformContent } from './types';

const props = withDefaults(defineProps<{
  /** 统一模型或旧形状行，内部归一一次 */
  item: any;
  layout?: 'vertical' | 'horizontal';
  selectable?: boolean;
  selected?: boolean;
  favorite?: boolean;
}>(), { layout: 'vertical', selectable: false, selected: false });

const emit = defineEmits<{
  open: [];
  'update:selected': [boolean];
  favorite: [];
}>();

const content = computed<PlatformContent>(() => normalizeContent(props.item));
const horizontal = computed(() => props.layout === 'horizontal');
/** 横版卡封面朝向：封面有尺寸按尺寸判；无尺寸按形态默认（短视频/图卡竖、长文/热点横） */
const portraitCover = computed(() => {
  const { width, height } = content.value.cover ?? {};
  if (width && height) return width < height;
  return content.value.form === 'short_video' || content.value.form === 'card_note';
});
const durLabel = computed(() => (content.value.form === 'short_video' ? fmtDuration(content.value.duration_s) : ''));
const timeLabel = computed(() => {
  const raw = content.value.published_at ?? content.value.fetched_at;
  if (!raw) return '—';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
});
</script>
