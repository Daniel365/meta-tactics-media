<template>
  <Teleport to="body">
    <!--
      素材详情主组件：只做四件事 —— 开关、键盘、滚动锁、按类型选子组件。
      具体怎么渲染交给 VideoPreview / ImagePreview / ArticlePreview / TextPreview。

      为什么要拆：上一版只有一个 VideoPreview，素材库的图文和公众号长文
      被 `video_ready` 判成「没有可播源」，落到「只记录了封面与链接」那一支，
      正文明明在 sources.fulltext 里却没人读。
    -->
    <div v-if="open && current" class="fixed inset-0 z-[130] flex flex-col bg-[#0b0b0d] text-white" role="dialog" aria-modal="true" data-media-preview @click.self="close">
      <header class="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <div class="flex items-center gap-3 text-[13px]">
          <strong class="font-semibold">{{ modeLabel }}</strong>
          <span class="font-mono text-white/60">{{ index + 1 }} / {{ items.length }}</span>
          <span v-if="detailError" class="text-[11.5px] text-amber-300/80">{{ detailError }}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index <= 0" aria-label="上一条" @click="move(-1)"><ChevronUp class="h-5 w-5" /></button>
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index >= items.length - 1" aria-label="下一条" @click="move(1)"><ChevronDown class="h-5 w-5" /></button>
          <button type="button" class="ml-2 rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="关闭预览" @click="close"><X class="h-5 w-5" /></button>
        </div>
      </header>

      <!-- 加载态：视频支自己管骨架，其余三支共用这条 -->
      <div v-if="loading && !detail" class="grid flex-1 place-items-center">
        <div class="grid w-[min(560px,86vw)] gap-3">
          <Skeleton variant="text" class="!bg-white/10 w-1/2" />
          <Skeleton variant="text" class="!bg-white/10 w-2/3" />
          <Skeleton class="!bg-white/10 h-40" />
        </div>
      </div>

      <!--
        视频支：VideoPreview 以 embedded 模式渲染，只出「左视频 + 右信息栏」，
        遮罩与 header 由这里提供，避免叠两层 fixed 容器。
      -->
      <VideoPreview
        v-else-if="mode === 'video'"
        embedded
        :open="open"
        :items="items"
        :index="index"
        :workspace-id="workspaceId"
        @update:open="emit('update:open', $event)"
        @update:index="emit('update:index', $event)"
      />

      <ImagePreview
        v-else-if="mode === 'image'"
        :detail="detail ?? current"
        :image-index="imageIndex"
        @update:image-index="imageIndex = $event"
      />
      <ArticlePreview v-else-if="mode === 'article'" :detail="detail ?? current" />
      <TextPreview v-else :detail="detail ?? current" />

      <div class="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-[10.5px] text-white/60">
        {{ hint }}
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import VideoPreview from './VideoPreview.vue';
import ImagePreview from './ImagePreview.vue';
import ArticlePreview from './ArticlePreview.vue';
import TextPreview from './TextPreview.vue';
import {
  fetchPreviewDetail,
  normaliseItem,
  resolvePreviewMode,
  resolvePreviewRoute,
  type PreviewMode,
} from './shared';

/**
 * props / emit 与改造前的 VideoPreview 完全一致，三处接入点只改组件名，不改传参。
 * `__preview_kind` 决定数据通路，`type` + 详情正文决定渲染形态。
 */
const props = defineProps<{ open: boolean; items: any[]; index: number; workspaceId?: string }>();
const emit = defineEmits<{ 'update:open': [boolean]; 'update:index': [number] }>();

const api = useApi();
const detail = ref<any>(null);
const loading = ref(false);
const detailError = ref('');
const imageIndex = ref(0);
let loadSeq = 0;

const current = computed(() => props.items[props.index] ?? null);
const route = computed(() => resolvePreviewRoute(current.value));
const mode = computed<PreviewMode>(() => resolvePreviewMode(current.value, detail.value));
const modeLabel = computed(() => ({ video: '视频预览', image: '图文预览', article: '长文预览', text: '素材预览' })[mode.value]);
const hint = computed(() => (mode.value === 'image' && (detail.value?.images?.length ?? 0) > 1
  ? '↑ / ↓ 切换素材 · ← / → 切换配图 · Esc 关闭'
  : '↑ / ↓ 切换素材 · Esc 关闭'));

const close = () => emit('update:open', false);
const move = (delta: number) => {
  const next = props.index + delta;
  if (next >= 0 && next < props.items.length) emit('update:index', next);
};

/**
 * 视频支的详情由 VideoPreview 自己拉（它还要管 stream 重试与比例），
 * 这里只拉另外三种形态需要的数据，避免同一条素材发两次请求。
 */
const loadDetail = async () => {
  const seq = ++loadSeq;
  const item = current.value;
  detail.value = null;
  detailError.value = '';
  imageIndex.value = 0;
  if (!item) return;
  if (route.value === 'video-intel' || (item.__preview_kind === 'media' && item.video_ready)) {
    // 视频支：只留 feed 已有字段做占位，不重复请求
    detail.value = normaliseItem(item);
    return;
  }
  // 素材库的图文/文章：先展示列表已有字段，避免请求期间空白
  detail.value = normaliseItem(item);
  loading.value = true;
  try {
    const res = await fetchPreviewDetail(api, item, route.value, props.workspaceId);
    if (seq !== loadSeq) return; // 用户已切到下一条，丢弃过期响应
    if (res) detail.value = normaliseItem(res);
  } catch (e: any) {
    if (seq !== loadSeq) return;
    detailError.value = e?.message ?? '详情加载失败';
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
};

const onKey = (e: KeyboardEvent) => {
  if (!props.open) return;
  if (e.key === 'Escape') { e.preventDefault(); close(); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return; }
  // 左右只在图文支有意义；视频支交给 <video> 自己的进度条
  if (mode.value === 'image' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const total = detail.value?.images?.length ?? 0;
    const next = imageIndex.value + (e.key === 'ArrowLeft' ? -1 : 1);
    if (next >= 0 && next < total) { e.preventDefault(); imageIndex.value = next; }
  }
};

let savedOverflow = '';
watch(() => props.open, (v) => {
  if (v) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    document.body.style.overflow = savedOverflow;
  }
});
watch([() => props.open, () => props.index, () => props.workspaceId], ([v]) => { if (v) void loadDetail(); }, { immediate: true });
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  document.body.style.overflow = savedOverflow;
});
</script>
