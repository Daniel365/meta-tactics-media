<template>
  <!--
    平台内容卡片：形态决定展现，平台差异只进角标文案。
    竖卡封面统一 3:4 等高（横图在框内完整居中，见 CoverImage）。
    横版卡统一规范（2026-12-29 定版，不再按封面朝向分框）：
      · 封面一律定宽 112px、通高拉伸与卡片顶底对齐，所有平台同框；
        真实封面在框内居中完整（比例差大时模糊垫底弱化 + 前景 contain，
        比例接近时 cover 轻裁且焦点偏上不切头），无图用 600×800 竖向
        平台底图整列撑满（见 CoverImage compact）。
      · 名次/平台徽标在文字区首行，不压封面；封面只留时长/图数小角标
        与可选的精选星标/选择钮，视频形态不再叠「视频」文字牌。
      · 文字区行高写死：徽标行 18 / 标题两行 / 作者行 20 / 指标行 18 /
        操作行 24，作者与指标单行不换行，同轨卡片等高、基线对齐。
      · 整卡点击（封面区 + 文字区）emit open 弹详情，卡内按钮 stop 冒泡；
        写稿等业务动作走 actions 插槽显式按钮，不占用卡片点击。
    页面只组合插槽（badges/actions/footer），不再猜字段。
  -->
  <article
    :class="cn(
      'group relative flex h-full overflow-hidden rounded-xl border bg-card/90 text-left backdrop-blur transition duration-200',
      'hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-md',
      selected ? 'border-primary ring-1 ring-primary/40' : 'border-border',
      horizontal ? 'min-h-[164px] flex-row' : 'flex-col',
    )"
    :data-content-form="content.form"
    :data-content-id="content.id"
    :data-card-layout="layout"
  >
    <div
      :class="cn(
        'relative shrink-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        horizontal ? 'w-[112px] self-stretch' : 'w-full',
      )"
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
        ratio="3:4"
        :compact="horizontal"
        :class="horizontal ? 'h-full w-full' : 'w-full'"
      >
        <div v-if="!horizontal" class="absolute left-2 top-2 flex max-w-[78%] flex-wrap items-center gap-1">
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
          v-if="!horizontal && content.form === 'short_video'"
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
          :aria-label="favorite ? `取消${favoriteLabel}` : favoriteLabel"
          :title="favorite ? `取消${favoriteLabel}` : favoriteLabel"
          :aria-pressed="favorite"
          data-card-favorite
          :class="cn(
            'grid h-5 w-5 place-items-center rounded-[5px] border border-white/50 bg-black/40 backdrop-blur-sm transition hover:bg-black/60',
            favorite ? 'opacity-100' : 'sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100',
          )"
          @click.stop="emit('favorite')"
        ><Star class="h-3 w-3" :class="favorite ? 'fill-primary text-primary' : 'text-white'" /></button>
      </div>
    </div>

    <div
      class="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 p-3 text-[14px]"
      @click="emit('open')"
    >
      <!-- 横版徽标行：名次/平台在文字区首行，形态标右对齐，不压封面主体 -->
      <div v-if="horizontal" class="flex h-[18px] min-w-0 items-center gap-1" data-card-badges>
        <slot name="badges">
          <span class="truncate rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium leading-[14px] text-foreground/80">
            {{ platformTextOf(content.platform) }}
          </span>
        </slot>
        <span class="ml-auto shrink-0 text-[10.5px] leading-none text-muted-foreground/75">{{ FORM_LABEL[content.form] }}</span>
      </div>
      <h3 class="line-clamp-2 min-h-[2.56em] text-[13.5px] font-semibold leading-[1.28] tracking-[-0.005em]" :title="content.title">
        {{ content.title || '未命名内容' }}
      </h3>
      <div class="flex h-5 min-w-0 flex-nowrap items-center gap-1.5 text-[11px] leading-none text-muted-foreground" data-card-author-row>
        <AuthorLine :author="content.author" class="min-w-0 flex-1" />
        <span class="shrink-0 font-mono text-[10.5px] tabular-nums">{{ timeLabel }}</span>
        <span v-if="!horizontal" class="shrink-0 text-[10.5px] text-muted-foreground/75">{{ FORM_LABEL[content.form] }}</span>
      </div>
      <div class="flex h-[18px] min-w-0 items-center overflow-hidden" data-card-stats-row>
        <StatsLine :content="content" :nowrap="horizontal" />
      </div>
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
  /** 星标语义文案：素材库内是「精选」，不再叫收藏（加入素材库走显式按钮，不用星标） */
  favoriteLabel?: string;
}>(), { layout: 'vertical', selectable: false, selected: false, favoriteLabel: '精选' });

const emit = defineEmits<{
  open: [];
  'update:selected': [boolean];
  favorite: [];
}>();

const content = computed<PlatformContent>(() => normalizeContent(props.item));
const horizontal = computed(() => props.layout === 'horizontal');
/** 封面朝向只留作诊断属性，横版卡框体不再随朝向变化 */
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
