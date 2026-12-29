<template>
  <Teleport to="body">
    <!--
      详情层：按 form 路由（废除 resolvePreviewMode 无条件 video）。
      short_video 且有可播源 → VideoPreview（stream 重签/评论）；
      其余形态 → 平台内容组件 ContentDetail（图卡轮播/文章块流/热点线索/视频文案）。
    -->
    <div v-if="open && current" class="fixed inset-0 z-[130] flex flex-col bg-[#0b0b0d] text-white" role="dialog" aria-modal="true" data-media-preview @click.self="close">
      <header class="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <div class="flex items-center gap-3 text-[13px]">
          <strong class="font-semibold">{{ modeLabel }}</strong>
          <span class="font-mono text-white/60">{{ index + 1 }} / {{ items.length }}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index <= 0" aria-label="上一条" @click="move(-1)"><ChevronUp class="h-5 w-5" /></button>
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index >= items.length - 1" aria-label="下一条" @click="move(1)"><ChevronDown class="h-5 w-5" /></button>
          <button type="button" class="ml-2 rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="关闭预览" @click="close"><X class="h-5 w-5" /></button>
        </div>
      </header>

      <VideoPreview
        v-if="useVideoPlayer"
        embedded
        :open="open"
        :items="items"
        :index="index"
        :workspace-id="workspaceId"
        @update:open="emit('update:open', $event)"
        @update:index="emit('update:index', $event)"
      />
      <ContentDetail
        v-else
        ref="detailRef"
        :item="current"
        :workspace-id="workspaceId"
        :kind="current.__preview_kind === 'media' ? 'library' : 'source'"
      />

      <div class="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-[10.5px] text-white/60">
        {{ hint }}
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ChevronDown, ChevronUp, X } from 'lucide-vue-next';
import VideoPreview from './VideoPreview.vue';
import ContentDetail from '~/components/platform-content/ContentDetail.vue';
import { FORM_LABEL, normalizeContent } from '~/components/platform-content/types';
import { isTopOverlay, pushOverlay, removeOverlay } from '~/composables/useOverlayStack';

const props = defineProps<{ open: boolean; items: any[]; index: number; workspaceId?: string }>();
const emit = defineEmits<{ 'update:open': [boolean]; 'update:index': [number] }>();

const detailRef = ref<any>(null);
const current = computed(() => props.items[props.index] ?? null);
const content = computed(() => (current.value ? normalizeContent(current.value) : null));
/** 只有真视频形态且有可播源才进播放器；图文/长文/热点永远走形态详情 */
const useVideoPlayer = computed(() => {
  if (!current.value || !content.value) return false;
  if (current.value.__preview_kind === 'videoIntel') return true;
  return content.value.form === 'short_video'
    && Boolean(current.value.video_ready || content.value.video?.url || content.value.platform === 'douyin');
});
const modeLabel = computed(() => (content.value ? `${FORM_LABEL[content.value.form]}预览` : '素材预览'));
const hint = computed(() => (content.value?.form === 'card_note' && content.value.image_count > 1
  ? '↑ / ↓ 切换素材 · ← / → 切换配图 · Esc 关闭'
  : '↑ / ↓ 切换素材 · Esc 关闭'));

const close = () => emit('update:open', false);
const move = (delta: number) => {
  const next = props.index + delta;
  if (next >= 0 && next < props.items.length) emit('update:index', next);
};

/* 注册进全局 ESC 栈：详情盖在抽屉/Dialog 上时，一次 Esc 只关详情、不连底下一起关 */
const overlayId = `media-preview:${useId()}`;
const onKey = (e: KeyboardEvent) => {
  if (!props.open) return;
  if (e.key === 'Escape') {
    if (!isTopOverlay(overlayId)) return;
    e.preventDefault();
    e.stopPropagation();
    close();
    return;
  }
  if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return; }
  if (content.value?.form === 'card_note' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    const total = detailRef.value?.content?.images?.length ?? content.value.image_count;
    const cur = detailRef.value?.getImageIndex?.() ?? 0;
    const next = cur + (e.key === 'ArrowLeft' ? -1 : 1);
    if (next >= 0 && next < total) detailRef.value?.setImageIndex?.(next);
  }
};

let savedOverflow = '';
watch(() => props.open, (v) => {
  if (v) {
    pushOverlay(overlayId);
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    removeOverlay(overlayId);
    document.body.style.overflow = savedOverflow;
  }
});
onMounted(() => {
  window.addEventListener('keydown', onKey);
  if (props.open) pushOverlay(overlayId);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  removeOverlay(overlayId);
  document.body.style.overflow = savedOverflow;
});
</script>
