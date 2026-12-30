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
          <!-- 加入素材库：与选题卡同一按钮态（未加入描边、已加入实心打勾）；
               只有能定位到 sources 行且属当前工作台时才显示，视频情报行不冒充 -->
          <button
            v-if="librarySourceId"
            type="button"
            :aria-pressed="Boolean(current.saved)"
            :title="current.saved ? '已在素材库，点击移出（选题池里还在）' : '把这条挑进素材库'"
            :disabled="savingLibrary"
            :class="current.saved
              ? 'bg-white font-semibold text-black hover:bg-white/90'
              : 'border border-white/25 text-white hover:bg-white/10'"
            class="mr-1 inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium transition-colors disabled:opacity-60"
            data-save-to-library
            @click="toggleLibrarySaved"
          >
            <Check v-if="current.saved && !savingLibrary" class="h-3.5 w-3.5" />
            <Plus v-else-if="!savingLibrary" class="h-3.5 w-3.5" />
            {{ savingLibrary ? (current.saved ? '移出中…' : '加入中…') : current.saved ? '已加入素材库' : '加入素材库' }}
          </button>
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
import { Check, ChevronDown, ChevronUp, Plus, X } from 'lucide-vue-next';
import VideoPreview from './VideoPreview.vue';
import ContentDetail from '~/components/platform-content/ContentDetail.vue';
import { FORM_LABEL, normalizeContent } from '~/components/platform-content/types';
import { isTopOverlay, pushOverlay, removeOverlay } from '~/composables/useOverlayStack';
import { useLibrarySave, type SavedChange } from '~/composables/useLibrarySave';

const props = defineProps<{ open: boolean; items: any[]; index: number; workspaceId?: string }>();
const emit = defineEmits<{
  'update:open': [boolean];
  'update:index': [number];
  /** 详情里加入/移出素材库后通知父列表同步同一条的状态 */
  'saved-change': [change: SavedChange];
}>();

const { setSaved } = useLibrarySave();
const savingLibrary = ref(false);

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

/**
 * 当前条对应的 sources 行 id：选题/素材库/监控/热点详情都打了 __preview_kind，
 * 视频情报行（videoIntel 且无 source_id）不是 sources 行，不显示加入按钮。
 */
const librarySourceId = computed(() => {
  const item = current.value;
  if (!item || !props.workspaceId) return '';
  if (item.source_id) return String(item.source_id);
  if (item.__preview_kind === 'source' || item.__preview_kind === 'media') return String(item.id ?? '');
  return '';
});
/** 详情加入/移出：幂等设定（saved_from=detail），状态写回当前条并 emit 父列表同步 */
const toggleLibrarySaved = async () => {
  const item = current.value;
  const id = librarySourceId.value;
  if (!item || !id || !props.workspaceId || savingLibrary.value) return;
  const target = !item.saved;
  savingLibrary.value = true;
  try {
    const change = await setSaved({
      workspaceId: props.workspaceId,
      id,
      saved: target,
      saved_from: 'detail',
      item,
    });
    emit('saved-change', change);
    notify(change.saved ? '已加入素材库' : '已移出素材库');
  } catch (e: any) {
    notify(e?.message ?? '操作失败');
  } finally {
    savingLibrary.value = false;
  }
};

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
