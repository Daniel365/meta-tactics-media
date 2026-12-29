<template>
  <!--
    平台内容详情：按 form 路由（废除无条件 video）。
    card_note 图卡轮播+文案 / rich_article 文章块流+内文图 /
    short_video 视频播放+文案 / hotspot 热点线索。
    打开时 completeness 非 full 且可补采 → 自动补采一次，原按钮 loading，完成后刷新。
  -->
  <div class="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]" data-content-detail :data-form="content.form">
    <!-- 主区 -->
    <div class="flex min-h-0 flex-col overflow-hidden">
      <MediaGallery
        v-if="content.form === 'card_note'"
        :images="galleryImages"
        :index="imageIndex"
        @update:index="imageIndex = $event"
      />
      <div v-else-if="content.form === 'rich_article'" class="min-h-0 flex-1 overflow-y-auto bg-[#111114]">
        <article class="mx-auto w-full max-w-[68ch] px-5 py-6 text-[14px] sm:px-8" data-detail-article>
          <h1 class="text-[20px] font-semibold leading-snug text-white">{{ content.title || '未命名长文' }}</h1>
          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px] text-white/55">
            <AuthorLine :author="content.author" show-fans dark />
            <span v-if="content.published_at">发布 {{ dateLabel }}</span>
          </div>
          <p v-if="content.digest" class="mt-4 rounded-lg bg-white/5 px-3 py-2.5 text-[12.5px] leading-relaxed text-white/65">{{ content.digest }}</p>
          <div v-if="content.blocks?.length" class="mt-5 grid gap-4 text-[14px] leading-[1.9] text-white/85">
            <template v-for="(block, i) in content.blocks" :key="i">
              <h2 v-if="block.type === 'heading' && block.level === 2" class="text-[16px] font-semibold text-white">{{ block.text }}</h2>
              <h3 v-else-if="block.type === 'heading'" class="text-[14.5px] font-semibold text-white">{{ block.text }}</h3>
              <p v-else-if="block.type === 'paragraph'" class="whitespace-pre-wrap break-words">{{ block.text }}</p>
              <blockquote v-else-if="block.type === 'quote'" class="border-l-2 border-white/25 pl-3 text-white/70">{{ block.text }}</blockquote>
              <ul v-else-if="block.type === 'list'" class="list-disc pl-5">
                <li v-for="(li, j) in block.items" :key="j">{{ li }}</li>
              </ul>
              <figure v-else-if="block.type === 'image'" class="grid gap-1">
                <img :src="blockImageSrc(block.asset)" :alt="block.caption ?? ''" class="w-full rounded-lg border border-white/10" loading="lazy" referrerpolicy="no-referrer" />
                <figcaption v-if="block.caption" class="text-center text-[11px] text-white/45">{{ block.caption }}</figcaption>
              </figure>
              <hr v-else class="border-white/10" />
            </template>
          </div>
          <p v-else-if="content.body" class="mt-5 whitespace-pre-wrap break-words text-[14px] leading-[1.9] text-white/85">{{ content.body }}</p>
          <!-- 冷却/降级原因只在右侧信息栏 CompletenessHint 出现一处，主区不重复 -->
          <div v-else class="mt-5 rounded-lg border border-white/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-white/50">
            <p>这条素材还没有正文。自动补采取不到时不会稍后自动补齐，请打开原文复制后，在右侧「粘贴正文回填」。</p>
            <a
              v-if="content.url"
              :href="content.url"
              target="_blank"
              rel="noopener"
              class="mt-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-white/85 underline decoration-white/30 underline-offset-4 hover:text-white"
              data-open-original
            ><ExternalLink class="h-3.5 w-3.5" />打开原文</a>
          </div>
        </article>
      </div>
      <div v-else-if="content.form === 'short_video'" class="relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-black p-3">
        <video
          v-if="content.video?.url && !videoFailed"
          :key="content.video.url"
          :src="content.video.url"
          class="max-h-full max-w-full rounded-lg"
          controls
          playsinline
          referrerpolicy="no-referrer"
          :poster="content.cover?.proxy_url ?? content.cover?.url"
          data-detail-video
          @error="onVideoError"
        />
        <!-- 无直链 / 直链失效回退：封面按实际比例（小红书竖版默认 3:4）+ 分因提示，不黑屏 -->
        <div v-else class="grid gap-3 text-center" :class="coverFrameClass" data-video-fallback>
          <CoverImage
            :asset="content.cover"
            :title="content.title"
            :platform="content.platform"
            ratio="none"
            class="max-h-[62vh] w-full rounded-lg"
            :style="{ aspectRatio: coverAspect }"
          />
          <p class="text-[12px] leading-relaxed text-white/55">{{ videoFailed
            ? '视频直链已失效或当前浏览器播不了（可能是直链过期、防盗链或编码不支持）。重新补采可尝试取新直链，或打开原作观看。'
            : '视频直链未取到。手动重新补采会依次尝试详情与下载接口取直链，或打开原作观看。' }}</p>
          <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
            <button
              v-if="videoFailed || content.completeness.level === 'full'"
              type="button"
              class="inline-flex items-center gap-1 rounded-md border border-white/20 px-2.5 py-1.5 text-[12.5px] font-medium text-white/90 hover:bg-white/10 disabled:opacity-50"
              :disabled="enriching"
              data-video-reenrich
              @click="enrich(true)"
            >{{ enriching ? '补采中…' : '重新补采' }}</button>
            <a
              v-if="content.url"
              :href="content.url"
              target="_blank"
              rel="noopener"
              class="inline-flex w-fit items-center gap-1 text-[12.5px] font-medium text-white/85 underline decoration-white/30 underline-offset-4 hover:text-white"
              data-open-original
            ><ExternalLink class="h-3.5 w-3.5" />打开原作</a>
          </div>
        </div>
      </div>
      <div v-else class="min-h-0 flex-1 overflow-y-auto bg-[#111114] p-5">
        <div class="mx-auto grid w-full max-w-[68ch] gap-3">
          <CoverImage :asset="content.cover" :title="content.title" :platform="content.platform" ratio="16:9" class="rounded-lg" />
          <h1 class="text-[18px] font-semibold leading-snug text-white">{{ content.title }}</h1>
          <p class="text-[13px] leading-relaxed text-white/70">{{ content.digest || content.body || '热点线索：只有词与热度，还没有对应作品正文。' }}</p>
          <div v-if="content.topics.length" class="flex flex-wrap gap-1.5">
            <span v-for="t in content.topics" :key="t" class="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/70">#{{ t }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 信息栏 -->
    <aside class="min-h-0 overflow-y-auto border-t border-white/10 bg-[#111114] p-4 text-[14px] lg:border-l lg:border-t-0" data-detail-info>
      <div class="grid gap-1">
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span class="text-[11px] text-white/50">{{ platformTextOf(content.platform) }} · {{ FORM_LABEL[content.form] }}</span>
          <a
            v-if="content.url"
            :href="content.url"
            target="_blank"
            rel="noopener"
            class="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-white/80 hover:text-white"
            data-open-original
          ><ExternalLink class="h-3.5 w-3.5" />在原站打开</a>
        </div>
        <AuthorLine :author="content.author" show-fans dark class="text-[13px]" />
      </div>
      <h2 v-if="content.form !== 'rich_article'" class="mt-3 text-[14px] font-semibold leading-snug text-white">{{ content.title || '未命名素材' }}</h2>
      <StatsLine :content="content" variant="full" dark class="mt-3" />
      <CompletenessHint :content="content" :loading="enriching" class="mt-3" @enrich="enrich(true)" />
      <p v-if="content.body_source === 'manual_paste'" class="mt-2 text-[11.5px] text-emerald-300/90" data-manual-paste-mark>正文已手动回填</p>
      <section v-if="content.form === 'rich_article' && workspaceId" class="mt-3 grid gap-2" data-manual-paste>
        <button
          type="button"
          class="w-fit rounded-md border border-white/15 px-2.5 py-1.5 text-[12px] text-white/85 hover:bg-white/10"
          data-manual-paste-toggle
          @click="pasteOpen = !pasteOpen"
        >{{ content.body ? '重新粘贴正文' : '粘贴正文回填' }}</button>
        <div v-if="pasteOpen" class="grid gap-2 rounded-lg border border-white/10 bg-white/5 p-3">
          <p class="text-[11.5px] leading-relaxed text-white/55">
            <a
              v-if="content.url"
              :href="content.url"
              target="_blank"
              rel="noopener"
              class="mr-1 inline-flex items-center gap-1 font-medium text-white/85 underline decoration-white/30 underline-offset-4 hover:text-white"
              data-open-original
            ><ExternalLink class="h-3.5 w-3.5" />打开原文</a>
            复制正文后粘贴到这里，段落与图片链接会保留；先预览、确认保存时图片转存到自有存储（预览不转存，失败保留原链接）。
          </p>
          <div @paste="onPaste">
            <Textarea
              v-model="pasteText"
              rows="8"
              placeholder="粘贴原文正文…"
              data-manual-paste-input
              @input="pastePreview = null"
            />
          </div>
          <p v-if="pasteError" class="text-[11.5px] leading-relaxed text-amber-300/90">{{ pasteError }}</p>
          <div v-if="pastePreview" class="grid gap-1 rounded-md bg-black/25 px-2.5 py-2 text-[11.5px] leading-relaxed text-white/70" data-manual-paste-preview>
            <span>预览：{{ pastePreview.paragraph_count }} 段 · {{ pastePreview.image_count }} 张图</span>
            <span class="line-clamp-3 whitespace-pre-wrap">{{ pastePreview.body }}</span>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="rounded-md border border-white/15 px-2.5 py-1.5 text-[12px] text-white/85 hover:bg-white/10 disabled:opacity-50"
              :disabled="pasteBusy || !pasteText.trim()"
              data-manual-paste-preview-button
              @click="previewPaste"
            >{{ pasteBusy === 'preview' ? '预览中…' : '预览' }}</button>
            <button
              v-if="pastePreview"
              type="button"
              class="rounded-md bg-white px-2.5 py-1.5 text-[12px] font-medium text-black disabled:opacity-50"
              :disabled="pasteBusy"
              data-manual-paste-save
              @click="savePaste"
            >{{ pasteBusy === 'save' ? '保存并转存图片中…' : '确认保存回填' }}</button>
          </div>
        </div>
      </section>
      <p v-if="showEnrichNote" class="mt-2 text-[11.5px] leading-relaxed text-amber-300/80">{{ enrichNote }}</p>
      <section v-if="(content.form === 'card_note' || content.form === 'short_video') && (content.body || content.digest)" class="mt-3 rounded-lg bg-white/5 p-3">
        <h3 class="mb-1 text-[11px] font-semibold uppercase tracking-wider text-white/50">文案</h3>
        <p class="whitespace-pre-wrap text-[12.5px] leading-relaxed text-white/80">{{ content.body || content.digest }}</p>
      </section>
      <div v-if="content.topics.length" class="mt-3 flex flex-wrap gap-1.5">
        <span v-for="t in content.topics" :key="t" class="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/70">#{{ t }}</span>
      </div>
      <p v-if="content.published_at" class="mt-3 text-[11.5px] text-white/45">发布 {{ dateLabel }}</p>
      <p v-if="loading" class="mt-3 text-[11.5px] text-white/45" role="status">加载详情…</p>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { ExternalLink } from 'lucide-vue-next';
import CoverImage from './CoverImage.vue';
import AuthorLine from './AuthorLine.vue';
import StatsLine from './StatsLine.vue';
import MediaGallery from './MediaGallery.vue';
import CompletenessHint from './CompletenessHint.vue';
import { FORM_LABEL, normalizeContent, platformTextOf, type MediaAsset, type PlatformContent } from './types';

const props = defineProps<{
  item: any;
  workspaceId?: string;
  /** source = 选题 sources 详情；library = 素材库详情（同一真源） */
  kind?: 'source' | 'library';
}>();
const emit = defineEmits<{ loaded: [content: PlatformContent] }>();

const api = useApi();
const detail = ref<any>(null);
const loading = ref(false);
const enriching = ref(false);
const enrichNote = ref('');
const imageIndex = ref(0);
const pasteOpen = ref(false);
const pasteText = ref('');
const pasteHtml = ref('');
const pastePreview = ref<any>(null);
const pasteError = ref('');
const pasteBusy = ref<'' | 'preview' | 'save'>('');
const videoErrorUrl = ref('');
let seq = 0;
let enrichTriedFor = '';

const content = computed<PlatformContent>(() => normalizeContent(detail.value ?? props.item));
const galleryImages = computed<MediaAsset[]>(() =>
  content.value.images.length ? content.value.images : (content.value.cover ? [content.value.cover] : []),
);
const dateLabel = computed(() => {
  const raw = content.value.published_at;
  if (!raw) return '';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
});
/** enrich_note 与 CompletenessHint 里的 detail_reason 同文案时只显一处（右侧提示） */
const showEnrichNote = computed(() => {
  const note = enrichNote.value.trim();
  if (!note) return false;
  const reason = String(content.value.detail_reason ?? '').trim();
  if (content.value.completeness.level !== 'full' && reason
    && (note === reason || reason.includes(note) || note.includes(reason))) return false;
  return true;
});
/** 直链播不了（过期/防盗链/编码）→ 回退封面，不黑屏；新直链进来自动恢复播放 */
const videoFailed = computed(() =>
  Boolean(content.value.video?.url && videoErrorUrl.value === content.value.video.url));
const onVideoError = () => { videoErrorUrl.value = content.value.video?.url ?? ''; };
/** 无直链封面框按封面实际比例；无尺寸时小红书竖版 3:4、其余 16:9 */
const coverAspect = computed(() => {
  const cover = content.value.cover;
  if (cover?.width && cover?.height) return `${cover.width} / ${cover.height}`;
  const m = String(cover?.ratio ?? '').match(/^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/);
  if (m) return `${m[1]} / ${m[2]}`;
  return content.value.platform === 'xiaohongshu' ? '3 / 4' : '16 / 9';
});
const coverFrameClass = computed(() => {
  const [w, h] = coverAspect.value.split('/').map((x) => Number(x.trim()));
  return w && h && w / h < 1 ? 'w-[min(340px,86vw)]' : 'w-[min(640px,92vw)]';
});
const blockImageSrc = (asset: MediaAsset) => {
  const hit = content.value.images.find((a) => a.url === asset.url);
  return hit?.proxy_url ?? asset.proxy_url ?? asset.url;
};

const detailPath = () => {
  const id = String(props.item?.source_id ?? props.item?.id ?? '');
  if (!id || !props.workspaceId) return '';
  const ws = encodeURIComponent(props.workspaceId);
  return props.kind === 'library'
    ? `/workspaces/${ws}/library/${encodeURIComponent(id)}/detail`
    : `/workspaces/${ws}/sources/${encodeURIComponent(id)}/detail`;
};

const load = async () => {
  const mySeq = ++seq;
  detail.value = null;
  enrichNote.value = '';
  imageIndex.value = 0;
  pasteOpen.value = false;
  pasteText.value = '';
  pasteHtml.value = '';
  pastePreview.value = null;
  pasteError.value = '';
  videoErrorUrl.value = '';
  const path = detailPath();
  if (!path) return;
  loading.value = true;
  try {
    const res = await api.get(path);
    if (mySeq !== seq) return;
    detail.value = res;
    emit('loaded', content.value);
    // 点开补：非 full 且可补采时自动补一次（后端有冷却，不重复打上游）
    const key = `${props.workspaceId}:${content.value.id}`;
    if (content.value.completeness.level !== 'full' && content.value.enrichable && enrichTriedFor !== key) {
      enrichTriedFor = key;
      void enrich();
    }
  } catch (e: any) {
    if (mySeq === seq) enrichNote.value = e?.message ?? '详情加载失败';
  } finally {
    if (mySeq === seq) loading.value = false;
  }
};

const enrich = async (force = false) => {
  const id = String(props.item?.source_id ?? props.item?.id ?? '');
  if (!id || !props.workspaceId || enriching.value) return;
  enriching.value = true;
  enrichNote.value = '';
  try {
    const res = await api.post(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/${encodeURIComponent(id)}/enrich`,
      { force },
    );
    detail.value = res;
    if (res?.enrich_note) enrichNote.value = res.enrich_note;
    emit('loaded', content.value);
  } catch (e: any) {
    enrichNote.value = e?.message ?? '补采失败，稍后再试';
  } finally {
    enriching.value = false;
  }
};

const onPaste = (e: ClipboardEvent) => {
  // 富文本粘贴保留 HTML 给后端净化抽段落/图片；纯文本由 textarea 正常承接
  pasteHtml.value = e.clipboardData?.getData('text/html') ?? '';
  pastePreview.value = null;
  pasteError.value = '';
};
const pastePath = () => {
  const id = String(props.item?.source_id ?? props.item?.id ?? content.value.id ?? '');
  if (!id || !props.workspaceId) return '';
  return `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/${encodeURIComponent(id)}/manual-paste`;
};
const previewPaste = async () => {
  const path = pastePath();
  if (!path || pasteBusy.value) return;
  pasteBusy.value = 'preview';
  pasteError.value = '';
  try {
    const res = await api.post(path, { text: pasteText.value, html: pasteHtml.value, preview_only: true });
    pastePreview.value = res?.preview ?? null;
    if (!pastePreview.value) pasteError.value = '没有可预览的正文段落';
  } catch (e: any) {
    pasteError.value = e?.message ?? '预览失败';
  } finally {
    pasteBusy.value = '';
  }
};
const savePaste = async () => {
  const path = pastePath();
  if (!path || pasteBusy.value || !pastePreview.value) return;
  pasteBusy.value = 'save';
  pasteError.value = '';
  try {
    const res = await api.post(path, { text: pasteText.value, html: pasteHtml.value });
    detail.value = res;
    pasteOpen.value = false;
    pasteText.value = '';
    pasteHtml.value = '';
    pastePreview.value = null;
    const t = res?.manual_paste?.image_transfer;
    enrichNote.value = t
      ? `正文已手动回填；图片转存 ${t.transferred_count + t.already_stored_count}/${t.total_count} 张${t.kept_external_count ? `，${t.kept_external_count} 张保留原链接` : ''}`
      : '正文已手动回填';
    emit('loaded', content.value);
  } catch (e: any) {
    pasteError.value = e?.message ?? '保存回填失败';
  } finally {
    pasteBusy.value = '';
  }
};

watch(() => [props.item?.id, props.item?.source_id, props.workspaceId], load, { immediate: true });
defineExpose({ enrich, content, getImageIndex: () => imageIndex.value, setImageIndex: (n: number) => { imageIndex.value = n; } });
</script>
