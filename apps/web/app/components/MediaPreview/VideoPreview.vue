<template>
  <!--
    两种用法：
      · 单独用（选题雷达 / 视频情报的老调用点）：自己 Teleport + 画 header；
      · 被 MediaPreview 当子组件用（embedded）：外层已经有遮罩和 header，
        这里只渲染「左视频 + 右信息栏」，不再叠一层 fixed 容器。
  -->
  <Teleport to="body" :disabled="embedded">
    <div
      v-if="(open || embedded) && current"
      :class="embedded ? 'flex min-h-0 flex-1 flex-col' : 'fixed inset-0 z-[130] flex flex-col bg-[#0b0b0d] text-white'"
      :role="embedded ? undefined : 'dialog'"
      :aria-modal="embedded ? undefined : 'true'"
      data-video-preview
      @click.self="close"
    >
      <header v-if="!embedded" class="flex h-12 shrink-0 items-center justify-between border-b border-white/10 px-4">
        <div class="flex items-center gap-3 text-[13px]">
          <strong class="font-semibold">视频预览</strong>
          <span class="font-mono text-white/60">{{ index + 1 }} / {{ items.length }}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index <= 0" aria-label="上一条" @click="move(-1)"><ChevronUp class="h-5 w-5" /></button>
          <button type="button" class="rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-30" :disabled="index >= items.length - 1" aria-label="下一条" @click="move(1)"><ChevronDown class="h-5 w-5" /></button>
          <button type="button" class="ml-2 rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white" aria-label="关闭预览" @click="close"><X class="h-5 w-5" /></button>
        </div>
      </header>

      <div class="grid min-h-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div class="relative flex min-h-0 items-center justify-center overflow-hidden bg-black p-2 sm:p-4">
          <!--
            视频框按实际宽高比自适应：抖音竖屏 9:16 占满高度，
            横屏教程/口播则铺满宽度 —— 固定 9:16 会让横屏视频上下留大片黑边。
            未知比例时先按 9:16 占位，metadata 到达后切换。
          -->
          <div
            class="relative max-h-full overflow-hidden rounded-lg bg-neutral-900 shadow-2xl"
            :style="frameStyle"
          >
            <video
              v-if="videoSrc"
              :key="`${current.id}-${videoKey}`"
              ref="videoEl"
              class="h-full w-full bg-black object-contain"
              controls
              autoplay
              playsinline
              loop
              :src="videoSrc"
              :poster="posterSrc"
              @error="onVideoError"
              @loadeddata="videoFailed = false"
              @loadedmetadata="onLoadedMetadata"
            />
            <div v-if="videoFailed || !videoSrc" class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 p-5 text-center">
              <img v-if="posterSrc" :src="posterSrc" alt="封面" class="absolute inset-0 h-full w-full object-cover opacity-60" />
              <div class="relative z-10 grid gap-2">
                <p class="text-[13px] font-medium">视频暂时无法播放</p>
                <p class="text-[11px] text-white/60">在线播放源连接失败，可重试或打开原视频查看。</p>
                <div class="flex items-center justify-center gap-2">
                  <button v-if="isStreamSource" type="button" class="inline-flex items-center justify-center gap-1 rounded-lg bg-white/15 px-3 py-1.5 text-[12px] hover:bg-white/25" @click="retryStream"><RotateCw class="h-3.5 w-3.5" />重试播放</button>
                  <a :href="detail?.url || current.url || `https://www.douyin.com/video/${current.aweme_id || ''}`" target="_blank" rel="noopener" class="inline-flex items-center justify-center gap-1 rounded-lg bg-white/15 px-3 py-1.5 text-[12px] hover:bg-white/25"><ExternalLink class="h-3.5 w-3.5" />打开原视频</a>
                </div>
              </div>
            </div>
          </div>
        </div>

        <aside class="min-h-0 overflow-y-auto border-t border-white/10 bg-[#111114] p-4 lg:border-l lg:border-t-0" data-preview-info>
          <!-- 已有列表行信息时详情请求中不清空标题区（此前 loading 骨架盖掉标题/平台标） -->
          <div v-if="loading && !detail" class="grid gap-3"><Skeleton variant="text" class="!bg-white/10 w-1/2" /><Skeleton variant="text" class="!bg-white/10 w-2/3" /><Skeleton class="!bg-white/10 h-24" /></div>
          <template v-else-if="detail">
            <div class="grid gap-1">
              <span class="text-[11px] text-white/50">{{ sourceLabelOf(videoContent.platform) }} · {{ FORM_LABEL[videoContent.form] }}</span>
              <AuthorLine :author="videoContent.author" show-fans dark class="text-[13.5px]" />
            </div>
            <h2 class="mt-3 text-[14px] font-semibold leading-snug text-white">{{ videoTitle }}</h2>
            <p v-if="loading" class="mt-1 text-[11px] text-white/45" role="status">加载详情…</p>
            <StatsLine :content="videoContent" variant="full" dark class="mt-2">
              <span v-if="detail.duration" class="text-[11px] text-white/50">时长 {{ Math.round(detail.duration) }}s</span>
            </StatsLine>
            <div v-if="displayTags.length" class="mt-2 flex flex-wrap gap-1.5">
              <span v-for="tag in displayTags" :key="tag" class="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/70">{{ tag.startsWith('#') ? tag : `#${tag}` }}</span>
            </div>
            <p v-if="videoContent.published_at" class="mt-3 text-[11.5px] text-white/45">发布 {{ publishedLabel }}</p>
            <div v-if="!detail.synthetic" class="mt-4 flex gap-2">
              <button type="button" class="rounded-lg border border-white/15 px-3 py-1.5 text-[12px] hover:bg-white/10" @click="gen('summary')">{{ detail.summary ? '刷新摘要' : '生成摘要' }}</button>
              <button type="button" class="rounded-lg border border-white/15 px-3 py-1.5 text-[12px] hover:bg-white/10" @click="gen('breakdown')">{{ detail.breakdown ? '刷新拆解' : '结构拆解' }}</button>
            </div>
            <section v-if="detail.summary" class="mt-3 rounded-lg bg-white/5 p-3"><h3 class="mb-1 text-[11px] font-semibold uppercase tracking-wider text-white/50">摘要</h3><p class="whitespace-pre-wrap text-[12px] leading-relaxed text-white/80">{{ detail.summary }}</p></section>
            <section v-if="detail.breakdown" class="mt-2 rounded-lg bg-white/5 p-3"><h3 class="mb-1 text-[11px] font-semibold uppercase tracking-wider text-white/50">拆解</h3><p class="whitespace-pre-wrap text-[12px] leading-relaxed text-white/80">{{ detail.breakdown }}</p></section>
            <section class="mt-4">
              <div class="flex items-center justify-between"><h3 class="text-[12px] font-semibold">热评 <span class="font-normal text-white/40">({{ detail.comments?.length || 0 }})</span></h3><span class="text-[10px] text-white/40">{{ commentSourceLabel }}</span></div>
              <p v-if="commentNote" class="mt-1 text-[11px] text-white/45">{{ commentNote }}</p>
              <ul v-if="detail.comments?.length" class="mt-2 grid gap-2.5" data-preview-comments>
                <li v-for="c in detail.comments" :key="c.id" class="flex gap-2 text-[12px]">
                  <img v-if="c.avatar_url" :src="c.avatar_url" alt="" class="h-6 w-6 shrink-0 rounded-full object-cover" referrerpolicy="no-referrer" />
                  <div class="min-w-0"><b class="font-medium text-white/85">{{ c.author }}</b><p class="whitespace-pre-wrap text-white/70">{{ c.content }}</p><span class="text-[10px] text-white/40">♥ {{ fmt(c.likes) }}</span></div>
                </li>
              </ul>
            </section>
            <a :href="detail.url || `https://www.douyin.com/video/${detail.aweme_id || ''}`" target="_blank" rel="noopener" class="mt-5 inline-flex items-center gap-1 text-[12px] text-white/60 hover:text-white"><ExternalLink class="h-3.5 w-3.5" />在原站打开</a>
          </template>
          <p v-else class="text-[12px] text-white/50">没有可预览的视频。</p>
        </aside>
      </div>
      <div v-if="!embedded" class="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-[10.5px] text-white/60">↑ / ↓ 切换 · Esc 关闭</div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ChevronDown, ChevronUp, ExternalLink, RotateCw, X } from 'lucide-vue-next';
import { normalizePlatform, platformLabel } from '~/constants/catalog';
import AuthorLine from '~/components/platform-content/AuthorLine.vue';
import StatsLine from '~/components/platform-content/StatsLine.vue';
import { FORM_LABEL, fmtStat, normalizeContent } from '~/components/platform-content/types'; 

const props = withDefaults(defineProps<{
  open: boolean;
  items: any[];
  index: number;
  workspaceId?: string;
  /** true = 被 MediaPreview 当子组件用：不画遮罩/header，键盘与滚动锁交给外层 */
  embedded?: boolean;
}>(), { embedded: false });
const emit = defineEmits<{ 'update:open': [boolean]; 'update:index': [number] }>();
const api = useApi();
const detail = ref<any>(null);
const loading = ref(false);
const detailError = ref('');
const videoFailed = ref(false);
const videoKey = ref(0);
let loadSeq = 0;
const videoEl = ref<HTMLVideoElement | null>(null);
const current = computed(() => props.items[props.index] ?? null);
/**
 * 播放源优先级：
 * 1. stream_url —— 本地代理 → 上游实时重签 CDN 直链，不会过期（根治方案）
 * 2. video_url  —— 采集时固化的签名直链，可能已过期（兜底）
 * 上游 stream 端点按 upstream id 工作；雷达卡片无本地行时 preview 会解析出 stream_url。
 */
const videoSrc = computed(() => detail.value?.stream_url || current.value?.stream_url || detail.value?.video_url || current.value?.video_url || '');
const isStreamSource = computed(() => /\/video-intel\/stream\//.test(videoSrc.value));

/**
 * 视频框比例：按 metadata 的真实宽高比渲染，未知时用 9:16 占位。
 * 竖屏抖音视频天生 9:16，横屏教程视频会因此铺满可用宽度，不再上下压黑边。
 */
const videoRatio = ref(9 / 16);
const frameStyle = computed(() => {
  const ratio = videoRatio.value;
  // 竖屏：限高为主，宽度由比例反推；横屏：限宽为主，高度由比例反推。
  return ratio >= 1
    ? { aspectRatio: String(ratio), width: '100%', maxWidth: `calc((100vh - 96px) * ${ratio})` }
    : { aspectRatio: String(ratio), height: '100%', maxHeight: 'calc(100vh - 96px)' };
});
const onLoadedMetadata = (e: Event) => {
  const el = e.target as HTMLVideoElement;
  const w = el?.videoWidth ?? 0;
  const h = el?.videoHeight ?? 0;
  if (w > 0 && h > 0) videoRatio.value = Math.max(0.4, Math.min(2.6, w / h));
};
// 切到下一条时回到竖屏占位，等新视频 metadata 到达再纠正比例
watch(() => props.index, () => { videoRatio.value = 9 / 16; });
const posterSrc = computed(() => detail.value?.preview_url || current.value?.cover || detail.value?.cover_url || current.value?.cover_url || '');
/**
 * 真视频入口：本地代理封面、稳定上游 id、aweme_id 或后端标记 video_ready，
 * 都说明这条素材能反查到视频；否则只按纯素材展示，不发无意义的预览请求。
 */
const canResolveSource = (item: any) => item?.__preview_kind === 'source';
const normaliseItem = (item: any) => ({
  ...item,
  stats: item?.stats ?? { likes: item?.likes, comments: item?.comments, plays: item?.plays, shares: item?.shares, collects: item?.collects },
  author: typeof item?.author === 'object' && item?.author !== null
    ? item.author
    : { nickname: item?.author ?? item?.author_nickname ?? '未知作者', follower_count: item?.fans ?? item?.author_followers ?? 0, avatar_url: item?.author_avatar_url ?? '' },
  comments: [],
  comments_source: 'unavailable',
});
const fmt = fmtStat;
const videoContent = computed(() => normalizeContent({
  ...current.value, ...detail.value, form: 'short_video',
  platform: detail.value?.platform || current.value?.platform || current.value?.source || 'douyin',
  title: detail.value?.title || detail.value?.desc || current.value?.title || current.value?.content?.title || current.value?.desc || '',
}));
const videoTitle = computed(() => videoContent.value.title || '未命名视频');
const displayTags = computed<string[]>(() => {
  const tags = detail.value?.hashtags?.length ? detail.value.hashtags : videoContent.value.topics;
  return (tags ?? []).map(String).filter(Boolean);
});
const publishedLabel = computed(() => {
  const raw = videoContent.value.published_at;
  if (!raw) return '';
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
});
const sourceLabelOf = (v?: string) => platformLabel(normalizePlatform(v ?? 'other')) || '其他来源';
const commentSourceLabel = computed(() => ({ upstream: '来自上游', apify: '来自热评抓取', upstream_empty: '上游暂无评论', unavailable: '评论暂不可用' }[detail.value?.comments_source] ?? '评论'));
const commentNote = computed(() => detail.value?.comments_source === 'unavailable' || detail.value?.comments_source === 'upstream_empty' ? (detail.value?.comments_note ?? '评论区暂不可用') : '');

const close = () => emit('update:open', false);
// 上游直链过期时会回「后台刷新中，请数秒后重试」(502)，刷新需要几秒。
// 递增重试 3 次（2s/4s/7s）覆盖这个窗口；token 真失效时自然落到降级 UI。
const STREAM_RETRY_DELAYS = [2000, 4000, 7000];
let retryCount = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const resetRetries = () => {
  retryCount = 0;
  retryTimer && clearTimeout(retryTimer);
  retryTimer = null;
};
const onVideoError = () => {
  videoEl.value?.pause();
  if (isStreamSource.value && retryCount < STREAM_RETRY_DELAYS.length) {
    const delay = STREAM_RETRY_DELAYS[retryCount++];
    retryTimer && clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      videoFailed.value = false;
      videoKey.value++;
    }, delay);
    return;
  }
  videoFailed.value = true;
};
/** 手动重试播放：重建 <video>，重置自动重试额度 */
const retryStream = () => {
  resetRetries();
  videoFailed.value = false;
  videoKey.value++;
};
const move = (delta: number) => {
  const next = props.index + delta;
  if (next >= 0 && next < props.items.length) emit('update:index', next);
};

const loadDetail = async () => {
  const seq = ++loadSeq;
  const item = current.value;
  detail.value = null;
  detailError.value = '';
  videoFailed.value = false;
  resetRetries();
  videoKey.value++;
  videoEl.value?.pause();
  if (!item) return;
  // 先展示 feed 已有信息，避免详情请求期间空白；再拉全量字段与评论
  detail.value = normaliseItem(item);
  // 素材库 item 只用现有字段展示大封面，不发无意义的视频情报预览请求
  if (item?.__preview_kind === 'library') return;
  if (!item.id || !props.workspaceId) return;
  loading.value = true;
  try {
    const base = `/workspaces/${props.workspaceId}/video-intel/videos/${item.id}/preview`;
    detail.value = canResolveSource(item)
      ? await api.post(base, { source: item })
      : await api.get(base);
    if (seq !== loadSeq) return; // 用户已切到下一条，丢弃过期响应
    detail.value = normaliseItem(detail.value);
    videoFailed.value = false;
  } catch (e: any) {
    if (seq !== loadSeq) return;
    detailError.value = e?.message ?? '详情加载失败';
    if (canResolveSource(item)) {
      detail.value = { ...detail.value, comments_source: 'unavailable', comments_note: '该选题未关联原视频情报，可点「打开原视频」查看' };
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
};

const gen = async (kind: 'summary' | 'breakdown') => {
  if (!detail.value?.id || !props.workspaceId || loading.value) return;
  loading.value = true;
  try {
    const res = await api.post(`/workspaces/${props.workspaceId}/video-intel/videos/${detail.value.id}/${kind}`, {});
    detail.value[kind] = res[kind];
  } catch (e: any) { detailError.value = e?.message ?? '生成失败'; }
  finally { loading.value = false; }
};

const onKey = (e: KeyboardEvent) => {
  if (!props.open) return;
  if (e.key === 'Escape') { e.preventDefault(); close(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
};

let savedOverflow = '';
// embedded 时外层已经在管 body 溢出锁，这里不能重复设置：
// 两层各自保存/恢复会让「先关一层」把另一层的锁也解掉，背景跟着滚。
watch(() => props.open, (v) => {
  if (props.embedded) return;
  if (v) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    document.body.style.overflow = savedOverflow;
  }
});
watch([() => props.open, () => props.index, () => props.workspaceId], ([v]) => { if (v || props.embedded) void loadDetail(); }, { immediate: true });
// 同理，键盘监听在 embedded 模式下只由外层注册，否则一次按键会触发两次切换
onMounted(() => { if (!props.embedded) window.addEventListener('keydown', onKey); });
onBeforeUnmount(() => {
  if (!props.embedded) window.removeEventListener('keydown', onKey);
  // 没设置过溢出锁时 savedOverflow 是 ''，写回去等于「不锁」，不会把别人的锁解掉
  if (!props.embedded) document.body.style.overflow = savedOverflow;
  retryTimer && clearTimeout(retryTimer);
  videoEl.value?.pause();
});
</script>
