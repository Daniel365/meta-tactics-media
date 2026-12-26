<template>
  <div class="relative grid content-start justify-items-center gap-3 text-[14px]">
    <!-- 双模式切换：形态决定模式组，平台只影响称呼与约束 -->
    <div class="flex flex-wrap items-center justify-center gap-1.5" role="group" :aria-label="`${platformLabelText}预览模式`">
      <button
        v-for="m in modes"
        :key="m.key"
        type="button"
        :aria-pressed="mode === m.key"
        :class="cn(
          'rounded-full border px-3 py-1 text-[12.5px] transition-colors',
          mode === m.key ? 'border-accent bg-selected font-semibold text-accent' : 'border-border text-muted hover:text-ink',
        )"
        @click="mode = m.key"
      >{{ m.label }}</button>
    </div>

    <!-- 手机壳 -->
    <div class="relative w-full max-w-[375px] overflow-hidden rounded-[38px] border-[7px] border-[#1b1824] bg-white text-[#1f1f23] shadow-lg">
      <!-- 状态栏 + 灵动岛 -->
      <div class="relative flex items-center justify-between px-6 pb-1 pt-2.5 text-[11px] font-semibold">
        <span>9:41</span>
        <span class="absolute left-1/2 top-1.5 h-[18px] w-[86px] -translate-x-1/2 rounded-full bg-[#1b1824]" aria-hidden="true" />
        <span class="flex items-center gap-1 text-[#1f1f23]">
          <Signal class="h-3 w-3" /><Wifi class="h-3 w-3" /><BatteryFull class="h-3.5 w-3.5" />
        </span>
      </div>

      <!-- ============ 图卡笔记 · 信息流 ============ -->
      <div v-if="form === 'card_note' && mode === 'feed'" class="h-[min(600px,72vh)] overflow-y-auto bg-[#f7f7f8] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div class="sticky top-0 z-10 flex items-center justify-between bg-white/95 px-4 py-2.5 backdrop-blur">
          <span class="flex gap-4 text-[13px] text-neutral-500">
            <span>关注</span>
            <span class="relative font-bold text-neutral-900">发现<span class="absolute -bottom-1.5 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-[#ff2442]" /></span>
            <span>附近</span>
          </span>
          <Search class="h-4.5 w-4.5 text-neutral-700" />
        </div>

        <div v-if="isEmpty" class="grid place-items-center gap-2 px-8 py-24 text-center">
          <span class="grid h-11 w-11 place-items-center rounded-2xl bg-neutral-100 text-[15px] font-bold text-neutral-400">卡</span>
          <p class="text-[13px] font-semibold text-neutral-700">还没有图卡内容</p>
          <p class="text-[12px] leading-relaxed text-neutral-400">生成或编辑图卡后，这里会按{{ platformLabelText }}信息流的样子实时预览封面与标题。</p>
        </div>

        <!-- 双列瀑布流：左列是本条笔记，右列是灰色占位卡（只示意信息流密度，不冒充真实内容） -->
        <div v-else class="grid grid-cols-2 items-start gap-2 p-2">
          <article class="overflow-hidden rounded-xl bg-white shadow-[0_1px_4px_rgba(0,0,0,0.06)]">
            <div class="relative aspect-[3/4] w-full overflow-hidden bg-neutral-100">
              <img v-if="coverCard?.image_url" :src="coverCard.image_url" :alt="coverCard.heading || displayTitle" class="h-full w-full object-cover" />
              <div v-else class="flex h-full flex-col justify-between p-3" :style="{ background: cardGradient(coverCard) }">
                <span class="w-fit rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-semibold text-neutral-600">封面占位</span>
                <div class="grid gap-1.5">
                  <p class="text-[17px] font-extrabold leading-snug text-neutral-900">{{ coverCard?.heading || displayTitle || '封面大字' }}</p>
                  <p v-if="coverCard?.text" class="line-clamp-3 text-[11px] leading-relaxed text-neutral-600">{{ coverCard.text }}</p>
                </div>
              </div>
              <span v-if="coverCard?.status && coverCard.status !== 'ready'" :class="statusPillClass(coverCard.status)">{{ cardStatusLabel(coverCard.status) }}</span>
            </div>
            <div class="grid gap-1.5 p-2.5">
              <h3 class="line-clamp-2 min-h-[36px] text-[13px] font-semibold leading-snug">{{ displayTitle || '未填写标题' }}</h3>
              <div class="flex items-center gap-1.5 text-[11px] text-neutral-500">
                <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#ff2442]/10 text-[10px] font-bold text-[#ff2442]">{{ authorInitial }}</span>
                <span class="min-w-0 flex-1 truncate">{{ authorName }}</span>
                <Heart class="h-3.5 w-3.5 shrink-0" /><span>—</span>
              </div>
            </div>
          </article>

          <div class="grid gap-2" aria-hidden="true">
            <div v-for="(h, i) in [150, 190, 130]" :key="i" class="overflow-hidden rounded-xl bg-white shadow-[0_1px_4px_rgba(0,0,0,0.06)]">
              <div class="w-full bg-neutral-200/80" :style="{ height: `${h}px` }" />
              <div class="grid gap-1.5 p-2.5">
                <div class="h-3 w-11/12 rounded bg-neutral-200" />
                <div class="h-3 w-2/3 rounded bg-neutral-200" />
                <div class="mt-0.5 flex items-center gap-1.5">
                  <span class="h-5 w-5 rounded-full bg-neutral-200" />
                  <span class="h-2.5 w-14 rounded bg-neutral-200" />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- ============ 图卡笔记 · 详情 ============ -->
      <div v-else-if="form === 'card_note'" class="flex h-[min(600px,72vh)] flex-col bg-white">
        <div class="flex items-center gap-2.5 px-3.5 py-2.5">
          <ChevronLeft class="h-5 w-5 text-neutral-700" />
          <span class="grid h-8 w-8 place-items-center rounded-full bg-[#ff2442]/10 text-[12px] font-bold text-[#ff2442]">{{ authorInitial }}</span>
          <span class="min-w-0 flex-1 truncate text-[13px] font-semibold">{{ authorName }}</span>
          <span class="rounded-full bg-[#ff2442] px-3.5 py-1 text-[12px] font-semibold text-white">关注</span>
          <Share2 class="h-4.5 w-4.5 text-neutral-700" />
        </div>

        <div v-if="isEmpty" class="grid flex-1 place-items-center gap-2 px-8 text-center">
          <div class="grid justify-items-center gap-2">
            <span class="grid h-11 w-11 place-items-center rounded-2xl bg-neutral-100 text-[15px] font-bold text-neutral-400">卡</span>
            <p class="text-[13px] font-semibold text-neutral-700">还没有图卡内容</p>
            <p class="text-[12px] leading-relaxed text-neutral-400">生成图卡后，这里按详情页的样子预览：先看图轮播，再看标题与文案，图与文分离。</p>
          </div>
        </div>

        <template v-else>
          <div class="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <!-- 图轮播：左右滑 + 页码点 + 左右按钮 -->
            <div class="relative bg-neutral-100">
              <div
                ref="carouselRef"
                class="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                @scroll.passive="onCarouselScroll"
              >
                <div v-for="(card, i) in cards" :key="i" class="relative aspect-[3/4] w-full shrink-0 snap-center overflow-hidden">
                  <img v-if="card.image_url" :src="card.image_url" :alt="card.heading || `图卡 ${i + 1}`" class="h-full w-full object-cover" />
                  <div v-else class="flex h-full flex-col justify-between p-5" :style="{ background: cardGradient(card) }">
                    <span class="w-fit rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-semibold text-neutral-600">{{ i === 0 ? '封面' : `图卡 ${i + 1}` }} · 占位</span>
                    <div class="grid gap-2">
                      <p class="text-[22px] font-extrabold leading-snug text-neutral-900">{{ card.heading || (i === 0 ? displayTitle : '') || '卡片标题' }}</p>
                      <p v-if="card.text" class="whitespace-pre-wrap text-[13px] leading-relaxed text-neutral-600">{{ card.text }}</p>
                    </div>
                    <span class="text-[10px] text-neutral-400">{{ card.style || '默认风格' }}</span>
                  </div>
                  <span v-if="card.status && card.status !== 'ready'" :class="statusPillClass(card.status)">{{ cardStatusLabel(card.status) }}</span>
                </div>
              </div>
              <span v-if="cards.length > 1" class="absolute right-3 top-3 rounded-full bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white">{{ carouselIndex + 1 }}/{{ cards.length }}</span>
              <template v-if="cards.length > 1">
                <button type="button" aria-label="上一张" class="absolute left-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full bg-black/35 text-white disabled:opacity-30" :disabled="carouselIndex === 0" @click="goCard(carouselIndex - 1)"><ChevronLeft class="h-4 w-4" /></button>
                <button type="button" aria-label="下一张" class="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full bg-black/35 text-white disabled:opacity-30" :disabled="carouselIndex >= cards.length - 1" @click="goCard(carouselIndex + 1)"><ChevronRight class="h-4 w-4" /></button>
                <div class="absolute bottom-2.5 left-1/2 flex -translate-x-1/2 gap-1.5">
                  <button
                    v-for="(_, i) in cards"
                    :key="i"
                    type="button"
                    :aria-label="`第 ${i + 1} 张`"
                    :class="cn('h-1.5 rounded-full transition-all', i === carouselIndex ? 'w-4 bg-[#ff2442]' : 'w-1.5 bg-black/25')"
                    @click="goCard(i)"
                  />
                </div>
              </template>
            </div>

            <!-- 文案区：与图分离 -->
            <div class="grid gap-2 px-4 py-3.5">
              <h3 class="text-[16px] font-bold leading-snug">{{ displayTitle || '未填写标题' }}</h3>
              <p v-if="payload?.caption" class="whitespace-pre-wrap text-[13.5px] leading-relaxed text-neutral-800">{{ payload.caption }}</p>
              <p v-else class="text-[13px] text-neutral-400">还没有发布文案，编辑后实时同步到这里。</p>
              <p v-if="tags.length" class="flex flex-wrap gap-x-2 gap-y-1 text-[13px] font-medium text-[#2e4a7a]">
                <span v-for="t in tags" :key="t">#{{ t.replace(/^#/, '') }}</span>
              </p>
              <p class="text-[11px] text-neutral-400">{{ todayLabel }} · {{ platformLabelText }}预览</p>
            </div>
          </div>

          <!-- 底部互动栏占位 -->
          <div class="flex items-center gap-3 border-t border-neutral-100 px-3.5 py-2.5 text-neutral-600">
            <span class="flex h-8 flex-1 items-center gap-1.5 rounded-full bg-neutral-100 px-3 text-[12px] text-neutral-400"><PenLine class="h-3.5 w-3.5" />说点什么…</span>
            <span class="flex items-center gap-1 text-[12px]"><Heart class="h-5 w-5" />—</span>
            <span class="flex items-center gap-1 text-[12px]"><Star class="h-5 w-5" />—</span>
            <span class="flex items-center gap-1 text-[12px]"><MessageCircle class="h-5 w-5" />—</span>
          </div>
        </template>
      </div>

      <!-- ============ 富文本长文 · 文章页 ============ -->
      <div v-else-if="mode === 'article'" class="h-[min(600px,72vh)] overflow-y-auto bg-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div v-if="isEmpty" class="grid place-items-center gap-2 px-8 py-24 text-center">
          <span class="grid h-11 w-11 place-items-center rounded-2xl bg-neutral-100 text-[15px] font-bold text-neutral-400">文</span>
          <p class="text-[13px] font-semibold text-neutral-700">还没有长文内容</p>
          <p class="text-[12px] leading-relaxed text-neutral-400">洗稿或编辑正文后，这里会按{{ platformLabelText }}文章页的样子实时预览封面、标题与图文块流。</p>
        </div>
        <template v-else>
          <!-- 2.35:1 封面 -->
          <div class="relative aspect-[2.35/1] w-full overflow-hidden bg-neutral-100">
            <img v-if="payload?.cover?.image_url" :src="payload.cover.image_url" :alt="displayTitle" class="h-full w-full object-cover" />
            <div v-else class="flex h-full flex-col justify-between bg-gradient-to-br from-emerald-50 via-neutral-50 to-amber-50 p-4">
              <span class="w-fit rounded-full bg-white/75 px-2 py-0.5 text-[10px] font-semibold text-neutral-500">封面占位 · 2.35:1</span>
              <p class="line-clamp-2 text-[17px] font-extrabold leading-snug text-neutral-800">{{ displayTitle || '文章标题' }}</p>
            </div>
          </div>
          <div class="grid gap-3 px-5 py-4">
            <h3 class="text-[20px] font-bold leading-snug text-neutral-900">{{ displayTitle || '未填写标题' }}</h3>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-neutral-400">
              <span class="font-semibold text-[#576b95]">{{ accountName }}</span>
              <span>{{ todayLabel }}</span>
              <span v-if="payload?.digest" class="w-full leading-relaxed text-neutral-500">{{ payload.digest }}</span>
            </div>

            <div v-if="payload?.html" class="rich-preview text-[14.5px] leading-[1.85] text-neutral-800" v-html="payload.html" />
            <template v-else v-for="(block, i) in blocks" :key="i">
              <h4 v-if="block.type === 'heading'" :class="block.level === 3 ? 'mt-1 text-[15px] font-bold text-neutral-900' : 'mt-2 border-l-[3px] border-emerald-600 pl-2.5 text-[16.5px] font-bold text-neutral-900'">{{ block.text }}</h4>
              <p v-else-if="block.type === 'paragraph'" class="whitespace-pre-wrap text-[14.5px] leading-[1.85] text-neutral-800">{{ block.text }}</p>
              <blockquote v-else-if="block.type === 'quote'" class="rounded-r-lg border-l-[3px] border-neutral-300 bg-neutral-50 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-neutral-600">{{ block.text }}</blockquote>
              <ul v-else-if="block.type === 'list'" class="grid gap-1.5 text-[14.5px] leading-relaxed text-neutral-800">
                <li v-for="(item, j) in block.items ?? []" :key="j" class="flex gap-2"><span class="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" /><span>{{ item }}</span></li>
              </ul>
              <figure v-else-if="block.type === 'image'" class="grid gap-1.5">
                <div class="relative overflow-hidden rounded-lg bg-neutral-100">
                  <img v-if="block.image_url" :src="block.image_url" :alt="block.caption || '配图'" class="w-full object-cover" />
                  <div v-else class="grid aspect-[4/3] place-items-center gap-1 bg-gradient-to-br from-neutral-50 to-neutral-200/70 text-center">
                    <ImageIcon class="h-6 w-6 text-neutral-300" />
                    <span class="text-[11px] text-neutral-400">配图占位{{ block.source ? ` · ${imageSourceLabel(block.source)}` : '' }}</span>
                  </div>
                  <span v-if="block.status && block.status !== 'ready'" :class="statusPillClass(block.status)">{{ cardStatusLabel(block.status) }}</span>
                </div>
                <figcaption v-if="block.caption" class="text-center text-[11.5px] leading-relaxed text-neutral-400">{{ block.caption }}</figcaption>
              </figure>
              <div v-else-if="block.type === 'divider'" class="flex items-center gap-3 py-1" aria-hidden="true">
                <span class="h-px flex-1 bg-neutral-200" /><span class="h-1.5 w-1.5 rotate-45 bg-neutral-300" /><span class="h-px flex-1 bg-neutral-200" />
              </div>
              <p v-else-if="block.text" class="whitespace-pre-wrap text-[14.5px] leading-[1.85] text-neutral-800">{{ block.text }}</p>
            </template>

            <p v-if="!blocks.length" class="text-[13px] leading-relaxed text-neutral-400">正文块为空，编辑后图片会按块位置出现在这里，图注在图下方。</p>
            <div class="mt-2 flex items-center justify-between border-t border-neutral-100 pt-3 text-[12px] text-neutral-400">
              <span>阅读 —</span>
              <span class="flex items-center gap-3"><ThumbsUp class="h-4 w-4" /><Star class="h-4 w-4" /><Share2 class="h-4 w-4" /></span>
            </div>
          </div>
        </template>
      </div>

      <!-- ============ 富文本长文 · 分享卡 ============ -->
      <div v-else class="h-[min(600px,72vh)] overflow-y-auto bg-[#ededed] px-4 py-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <p class="mb-3 text-center text-[11px] text-neutral-400">转发到聊天 / 朋友圈时的样子</p>
        <div v-if="isEmpty" class="grid place-items-center gap-2 rounded-xl bg-white px-6 py-16 text-center shadow-sm">
          <span class="grid h-11 w-11 place-items-center rounded-2xl bg-neutral-100 text-[15px] font-bold text-neutral-400">文</span>
          <p class="text-[13px] font-semibold text-neutral-700">还没有可分享的文章</p>
          <p class="text-[12px] leading-relaxed text-neutral-400">填好标题与封面后，这里预览 1:1 封面分享卡。</p>
        </div>
        <article v-else class="overflow-hidden rounded-xl bg-white shadow-sm">
          <div class="relative aspect-square w-full overflow-hidden bg-neutral-100">
            <img v-if="payload?.cover?.image_url" :src="payload.cover.image_url" :alt="displayTitle" class="h-full w-full object-cover" />
            <div v-else class="flex h-full flex-col justify-between bg-gradient-to-br from-emerald-50 via-neutral-50 to-amber-50 p-4">
              <span class="w-fit rounded-full bg-white/75 px-2 py-0.5 text-[10px] font-semibold text-neutral-500">封面占位 · 1:1</span>
              <p class="line-clamp-3 text-[19px] font-extrabold leading-snug text-neutral-800">{{ displayTitle || '文章标题' }}</p>
            </div>
          </div>
          <div class="grid gap-1.5 p-3.5">
            <h3 class="line-clamp-2 text-[15px] font-semibold leading-snug text-neutral-900">{{ displayTitle || '未填写标题' }}</h3>
            <p v-if="payload?.digest" class="line-clamp-2 text-[12px] leading-relaxed text-neutral-400">{{ payload.digest }}</p>
            <div class="mt-1 flex items-center gap-1.5 border-t border-neutral-100 pt-2.5 text-[11.5px] text-neutral-400">
              <span class="grid h-5 w-5 place-items-center rounded bg-emerald-600 text-[10px] font-bold text-white">{{ accountInitial }}</span>
              <span class="min-w-0 flex-1 truncate">{{ accountName }}</span>
              <span>{{ platformLabelText }}</span>
            </div>
          </div>
        </article>
      </div>
    </div>

    <div v-if="loading" class="pointer-events-none absolute inset-x-0 top-24 z-20 mx-auto grid w-[min(330px,88%)] gap-3 rounded-2xl bg-white/85 p-4 shadow-lg backdrop-blur" aria-busy="true">
      <div class="h-5 w-2/3 animate-pulse rounded bg-neutral-200" />
      <div class="h-4 w-full animate-pulse rounded bg-neutral-200/80" />
      <div class="h-4 w-5/6 animate-pulse rounded bg-neutral-200/80" />
      <div class="h-32 w-full animate-pulse rounded-xl bg-neutral-200/70" />
      <p class="flex items-center justify-center gap-2 text-[12px] font-medium text-neutral-500"><Loader2 class="h-3.5 w-3.5 animate-spin" />生成中，预览稍后自动更新</p>
    </div>

    <!-- 约束检查条：超限标红，只提示不拦截（约束真源在后端/适配器配置） -->
    <div v-if="!isEmpty" class="flex max-w-[375px] flex-wrap justify-center gap-x-3 gap-y-1 text-center text-[11.5px] text-muted">
      <span v-for="c in checks" :key="c.label" :class="c.over ? 'font-semibold text-destructive' : ''">{{ c.label }} {{ c.value }}{{ c.over ? ' · 超限' : '' }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 手机预览（公共组件）：形态决定渲染，平台决定称呼与约束提示。
 * 纯 props 渲染，编辑区改动即实时同步；不发请求、不持有业务状态（只有预览模式与轮播页码）。
 *
 * payload 结构（与后端产物一致）：
 * - card_note:    { title, caption, tags, cards: [{ heading, text, image_url, style, status }] }
 * - rich_article: { title, digest, cover: { image_url }, blocks: [{ type, text, level, items, image_url, caption, source, status }] }
 */
import {
  BatteryFull,
  ChevronLeft,
  ChevronRight,
  Heart,
  Loader2,
  Image as ImageIcon,
  MessageCircle,
  PenLine,
  Search,
  Share2,
  Signal,
  Star,
  ThumbsUp,
  Wifi,
} from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { normalizePlatform, platformLabel } from '~/constants/catalog';

export interface PhonePreviewCard {
  heading?: string;
  text?: string;
  image_url?: string;
  style?: string;
  status?: string;
}
export interface PhonePreviewBlock {
  type: string;
  text?: string;
  level?: number;
  items?: string[];
  image_url?: string;
  caption?: string;
  source?: string;
  status?: string;
}
export interface PhonePreviewPayload {
  title?: string;
  caption?: string;
  tags?: string[];
  cards?: PhonePreviewCard[];
  digest?: string;
  cover?: { image_url?: string; prompt?: string } | null;
  html?: string;
  blocks?: PhonePreviewBlock[];
}

const props = withDefaults(
  defineProps<{
    form: 'card_note' | 'rich_article';
    platform?: string;
    payload?: PhonePreviewPayload | null;
    title?: string;
    /** 平台适配器约束（adapters 下发）；缺省用小红书/公众号默认值 */
    constraints?: { title_max?: number | null; caption_max?: number | null; digest_max?: number | null; card_max?: number | null; tags_max?: number | null };
    loading?: boolean;
  }>(),
  { platform: '', payload: null, title: '', constraints: undefined, loading: false },
);

const mode = ref<'feed' | 'detail' | 'article' | 'share'>(props.form === 'card_note' ? 'feed' : 'article');
const modes = computed(() =>
  props.form === 'card_note'
    ? [
        { key: 'feed' as const, label: '信息流' },
        { key: 'detail' as const, label: '详情' },
      ]
    : [
        { key: 'article' as const, label: '文章页' },
        { key: 'share' as const, label: '分享卡' },
      ],
);
watch(
  () => props.form,
  (f) => {
    mode.value = f === 'card_note' ? 'feed' : 'article';
    carouselIndex.value = 0;
  },
);

const platformLabelText = computed(() => {
  if (props.platform) return platformLabel(normalizePlatform(props.platform));
  return props.form === 'card_note' ? '小红书' : '公众号';
});
const displayTitle = computed(() => (props.title || props.payload?.title || '').trim());
const cards = computed<PhonePreviewCard[]>(() => (Array.isArray(props.payload?.cards) ? props.payload!.cards! : []));
const blocks = computed<PhonePreviewBlock[]>(() => (Array.isArray(props.payload?.blocks) ? props.payload!.blocks! : []));
const tags = computed<string[]>(() => (Array.isArray(props.payload?.tags) ? props.payload!.tags!.filter(Boolean) : []));
const coverCard = computed(() => cards.value[0] ?? null);
const isEmpty = computed(() =>
  props.form === 'card_note'
    ? !displayTitle.value && !cards.value.length && !props.payload?.caption
    : !displayTitle.value && !blocks.value.length && !props.payload?.cover?.image_url,
);

/** 作者/公众号名没有真源时用占位称呼，不冒充真实账号 */
const authorName = computed(() => '我的账号');
const authorInitial = computed(() => authorName.value.slice(0, 1));
const accountName = computed(() => (props.platform && normalizePlatform(props.platform) !== 'wechat' ? platformLabelText.value : '公众号名称'));
const accountInitial = computed(() => accountName.value.slice(0, 1));
const todayLabel = computed(() => {
  const d = new Date();
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
});

/* ---------- 图卡轮播 ---------- */
const carouselRef = ref<HTMLElement | null>(null);
const carouselIndex = ref(0);
const onCarouselScroll = () => {
  const el = carouselRef.value;
  if (!el || !el.clientWidth) return;
  carouselIndex.value = Math.min(cards.value.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)));
};
const goCard = (i: number) => {
  const el = carouselRef.value;
  const next = Math.min(cards.value.length - 1, Math.max(0, i));
  carouselIndex.value = next;
  el?.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' });
};
watch(
  () => cards.value.length,
  (n) => {
    if (carouselIndex.value > n - 1) carouselIndex.value = Math.max(0, n - 1);
  },
);

/* ---------- 占位与状态 ---------- */
const GRADIENTS = [
  'linear-gradient(150deg,#fff7ed,#ffe4e6)',
  'linear-gradient(150deg,#ecfdf5,#dbeafe)',
  'linear-gradient(150deg,#fefce8,#ffedd5)',
  'linear-gradient(150deg,#f5f3ff,#fce7f3)',
  'linear-gradient(150deg,#eff6ff,#ecfeff)',
];
const cardGradient = (card?: PhonePreviewCard | null) => {
  const seed = `${card?.style ?? ''}${card?.heading ?? ''}`;
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  return GRADIENTS[hash % GRADIENTS.length];
};
const cardStatusLabel = (s: string) =>
  ({ planned: '待出图', generating: '出图中…', ready: '已就绪', failed: '出图失败', pending: '待出图', running: '生成中…' } as Record<string, string>)[s] ?? s;
const statusPillClass = (s: string) =>
  cn(
    'absolute left-2.5 top-2.5 rounded-full px-2 py-0.5 text-[10.5px] font-semibold text-white',
    s === 'failed' ? 'bg-red-500/90' : 'bg-black/50',
  );
const imageSourceLabel = (s: string) =>
  ({ original: '原图', redrawn: '重绘', generated: '生成', uploaded: '上传' } as Record<string, string>)[s] ?? s;

/* ---------- 约束检查（默认值，超限标红） ---------- */
const checks = computed(() => {
  const c = props.constraints ?? {};
  if (props.form === 'card_note') {
    const titleMax = c.title_max ?? 20;
    const cardMax = c.card_max ?? 18;
    const captionMax = c.caption_max ?? 1000;
    const tagsMax = c.tags_max ?? 10;
    return [
      { label: '标题', value: `${displayTitle.value.length}/${titleMax} 字`, over: displayTitle.value.length > titleMax },
      { label: '图卡', value: `${cards.value.length} 张`, over: cards.value.length > cardMax },
      { label: '文案', value: `${(props.payload?.caption ?? '').length}/${captionMax} 字`, over: (props.payload?.caption ?? '').length > captionMax },
      { label: '话题', value: `${tags.value.length} 个`, over: tags.value.length > tagsMax },
    ];
  }
  const pendingImages = blocks.value.filter((b) => b.type === 'image' && !b.image_url).length;
  const titleMax = c.title_max ?? 64;
  const digestMax = c.digest_max ?? c.caption_max ?? 120;
  return [
    { label: '标题', value: `${displayTitle.value.length}/${titleMax} 字`, over: displayTitle.value.length > titleMax },
    { label: '摘要', value: `${(props.payload?.digest ?? '').length}/${digestMax} 字`, over: (props.payload?.digest ?? '').length > digestMax },
    { label: '正文块', value: `${blocks.value.length} 块`, over: false },
    { label: '未就绪配图', value: `${pendingImages} 张`, over: pendingImages > 0 },
  ];
});
</script>

<style scoped>
.rich-preview :deep(h2) { margin: 14px 0 6px; border-left: 3px solid #059669; padding-left: 10px; font-size: 16.5px; font-weight: 700; color: #171717; }
.rich-preview :deep(h3) { margin: 12px 0 4px; font-size: 15px; font-weight: 700; color: #171717; }
.rich-preview :deep(p) { margin: 0 0 10px; white-space: pre-wrap; }
.rich-preview :deep(blockquote) { margin: 0 0 10px; border-left: 3px solid #d4d4d4; background: #fafafa; padding: 10px 14px; color: #525252; }
.rich-preview :deep(ul), .rich-preview :deep(ol) { margin: 0 0 10px; padding-left: 20px; }
.rich-preview :deep(img) { max-width: 100%; border-radius: 8px; }
.rich-preview :deep(a) { color: #576b95; }
</style>
