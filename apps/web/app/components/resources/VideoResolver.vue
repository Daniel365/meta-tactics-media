<template>
  <!--
    解析视频（去水印）：粘贴作品链接 → 解析出标题/作者/封面/无水印直链 → 选码率下载。
    资源页与素材库导入共用这一个组件；embed 模式只出表单与结果卡，不带页面标题，
    嵌进抽屉时由抽屉提供标题。
  -->
  <div class="grid gap-3" data-video-resolver>
    <div v-if="!embed" class="grid gap-1">
      <h2 class="font-serif text-[19px] font-bold leading-tight">解析视频</h2>
      <p class="text-[12px] leading-relaxed text-muted-foreground">
        粘贴作品链接，去掉平台水印取回原片。支持抖音 / 小红书 / B站 / 快手 / 微博 / YouTube / X 等，短链会自动展开。
      </p>
    </div>

    <!-- 输入 -->
    <div class="grid gap-2 rounded-xl border border-border bg-card p-3">
      <div class="flex flex-col gap-2 sm:flex-row">
        <div class="flex-1">
          <Input
            v-model="text"
            :placeholder="hint"
            :disabled="busy"
            aria-label="作品链接"
            @keydown.enter.prevent="run"
          />
        </div>
        <div class="flex items-center gap-2">
          <Button variant="primary" size="sm" :disabled="busy || !text.trim()" @click="run">
            <Link2 class="h-3.5 w-3.5" />{{ busy ? '解析中…' : '解析' }}
          </Button>
          <Button size="sm" :disabled="busy || !text" @click="text = ''">清空</Button>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="text-[11px] text-muted-foreground">支持的链接形态：</span>
        <button
          v-for="s in samples"
          :key="s.host"
          type="button"
          class="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground"
          :title="s.example"
          @click="text = s.example; run()"
        >{{ s.label }}</button>
        <span class="ml-auto text-[10.5px] text-muted-foreground/70">短链 / 口令整段粘贴都行</span>
      </div>
    </div>

    <!-- 错误 -->
    <div v-if="error" class="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[12px] leading-relaxed text-destructive">
      {{ error }}
    </div>

    <!-- 解析中骨架 -->
    <div v-if="busy" class="grid gap-2 rounded-xl border border-border bg-card p-3 sm:grid-cols-[120px_minmax(0,1fr)]">
      <Skeleton variant="line" class="aspect-[3/4] h-auto w-full" />
      <div class="grid content-start gap-2">
        <Skeleton variant="text" class="w-3/4" />
        <Skeleton variant="text" class="w-1/2" />
        <Skeleton variant="text" class="w-full" />
        <Skeleton variant="text" class="w-2/3" />
      </div>
    </div>

    <!-- 解析结果 -->
    <div v-if="result && !busy" class="grid gap-2.5 rounded-xl border border-border bg-card p-3" data-resolve-result>
      <div class="grid gap-3 sm:grid-cols-[132px_minmax(0,1fr)]">
        <div class="relative aspect-[3/4] w-full overflow-hidden rounded-lg bg-secondary">
          <img
            v-if="result.cover_url"
            :src="result.cover_url"
            :alt="result.title"
            class="h-full w-full object-cover"
            referrerpolicy="no-referrer"
          />
          <span v-else class="absolute inset-0 grid place-items-center text-[24px] font-bold text-white/80">{{ (result.title || '作').slice(0, 1) }}</span>
          <span v-if="result.duration" class="absolute bottom-1.5 right-1.5 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10.5px] text-white">
            {{ fmtDuration(result.duration) }}
          </span>
        </div>

        <div class="grid min-w-0 content-start gap-2">
          <h3 class="line-clamp-2 text-[14px] font-semibold leading-snug" :title="result.title">{{ result.title }}</h3>
          <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
            <span class="rounded bg-secondary px-1.5 py-0.5 text-[10.5px]">{{ platformText(result.platform) }}</span>
            <span class="truncate text-foreground/80">{{ result.author || '未知作者' }}</span>
            <span v-if="result.aweme_id" class="font-mono text-[10.5px]">ID {{ result.aweme_id }}</span>
            <span v-if="result.cached" class="rounded bg-secondary px-1.5 py-0.5 text-[10px]">缓存结果</span>
          </p>
          <p class="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
            <span>赞 {{ fmtNum(result.likes) }}</span>
            <span>评 {{ fmtNum(result.comments) }}</span>
            <span>藏 {{ fmtNum(result.collects) }}</span>
            <span>转 {{ fmtNum(result.shares) }}</span>
          </p>
          <p v-if="result.hashtags?.length" class="flex flex-wrap gap-1">
            <span v-for="t in result.hashtags.slice(0, 6)" :key="t" class="rounded-full bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground">#{{ t }}</span>
          </p>
          <a
            v-if="result.url"
            :href="result.url"
            target="_blank"
            rel="noopener"
            class="w-fit text-[11px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
          >查看原作品 ↗</a>
        </div>
      </div>

      <!-- 码率选择 + 下载 -->
      <div class="grid gap-1.5">
        <div class="flex items-center justify-between">
          <Label label="选择清晰度" />
          <span class="text-[10.5px] text-muted-foreground">无水印原片 · 通过取链：{{ resolverLabel }}</span>
        </div>
        <div class="grid gap-1">
          <label
            v-for="f in result.formats"
            :key="f.label + f.url"
            class="flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[12px] transition-colors"
            :class="quality === f.label ? 'border-primary/50 bg-primary/[0.06]' : 'border-border hover:border-ring/50'"
          >
            <input v-model="quality" type="radio" :value="f.label" class="h-3.5 w-3.5 accent-[var(--primary)]" />
            <span class="font-medium">{{ f.label }}</span>
            <span v-if="f.bytes" class="font-mono text-[10.5px] text-muted-foreground">{{ (f.bytes / 1024 / 1024).toFixed(1) }} MB</span>
            <span v-if="!f.has_audio" class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-600">无音轨</span>
            <span v-if="f.width && f.height" class="font-mono text-[10.5px] text-muted-foreground">{{ f.width }}×{{ f.height }}</span>
            <span class="ml-auto text-[10px] text-muted-foreground/70">{{ viaLabel(f.via) }}</span>
          </label>
        </div>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" :disabled="!currentFormat || taskBusy" @click="download">
            <Download class="h-3.5 w-3.5" />{{ taskBusy ? '下载中…' : '去水印下载' }}
          </Button>
          <a
            v-if="currentFormat"
            :href="currentFormat.url"
            target="_blank"
            rel="noopener"
            class="rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-foreground"
          >复制直链自取 ↗</a>
          <Button v-if="canImport" size="sm" variant="outline" :disabled="!result.video_url || importing" @click="importToLibrary">
            <PackagePlus class="h-3.5 w-3.5" />{{ importing ? '导入中…' : '导入素材库' }}
          </Button>
        </div>
      </div>

      <!-- 当前任务的下载进度 / 结果 -->
      <div v-if="task" class="grid gap-2 rounded-lg border border-border bg-secondary/30 p-2.5" data-resource-task>
        <div class="flex flex-wrap items-center gap-2 text-[11.5px]">
          <span class="font-medium">{{ task.title || '原片' }}</span>
          <span class="text-muted-foreground">· {{ task.quality }}</span>
          <span
            class="rounded-full px-1.5 py-0.5 text-[10.5px]"
            :class="task.status === 'done' ? 'bg-emerald-500/10 text-emerald-600' : task.status === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-secondary text-muted-foreground'"
          >{{ STATUS_LABEL[task.status] ?? task.status }}</span>
          <span v-if="task.status === 'done'" class="font-mono text-[10.5px] text-muted-foreground">{{ (task.bytes / 1024 / 1024).toFixed(1) }} MB</span>
          <span class="ml-auto font-mono text-[10.5px] text-muted-foreground">{{ task.progress }}%</span>
        </div>
        <div class="h-1 overflow-hidden rounded-full bg-border">
          <div
            class="h-full rounded-full bg-primary transition-all"
            :class="task.status === 'error' ? 'bg-destructive' : ''"
            :style="{ width: `${Math.max(2, task.progress)}%` }"
          />
        </div>
        <p v-if="task.error" class="text-[11px] leading-relaxed text-destructive">{{ task.error }}</p>
        <div v-if="task.status === 'done'" class="flex flex-wrap items-center gap-2">
          <a :href="fileUrl" class="rounded-md bg-foreground px-2.5 py-1 text-[11.5px] font-medium text-background hover:opacity-90">下载到本机</a>
          <a :href="streamUrl" target="_blank" rel="noopener" class="rounded-md border border-border px-2.5 py-1 text-[11.5px] hover:border-ring/60">在线播放</a>
          <button type="button" class="rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary hover:text-foreground" @click="videoOpen = true">在本页预览</button>
        </div>
      </div>

      <!-- 本页预览（本地文件，Range 分片） -->
      <div v-if="videoOpen && streamUrl" class="overflow-hidden rounded-lg bg-black">
        <video :src="streamUrl" controls autoplay playsinline class="mx-auto max-h-[70vh] w-auto" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Download, Link2, PackagePlus } from 'lucide-vue-next';
import { fmtNum, platformText } from '~/components/media/shared';

const props = withDefaults(
  defineProps<{
    /** 当前工作台：下载记录与导入素材都记在这个台下 */
    workspaceId?: string;
    /** 嵌入模式：不出页面标题 */
    embed?: boolean;
    /** 结果卡是否显示「导入素材库」 */
    canImport?: boolean;
    /** 外部预填的链接（解析历史里点「重新解析」）：变化即自动解析 */
    initialUrl?: string;
  }>(),
  { embed: false, canImport: true, initialUrl: '' },
);

const emit = defineEmits<{ imported: [{ itemId?: string; title?: string }] }>();

const api = useApi();
const text = ref('');
const busy = ref(false);
const error = ref('');
const result = ref<any>(null);
const quality = ref('');
const task = ref<any>(null);
const taskBusy = ref(false);
const importing = ref(false);
const videoOpen = ref(false);

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '下载中', done: '已下载', error: '下载失败',
};
const VIA_LABEL: Record<string, string> = {
  play_endpoint: '播放端点', share_page: '分享页', yt_dlp: 'yt-dlp', page: '页面直链',
};
const viaLabel = (via: string) => VIA_LABEL[via] ?? via;
const hint = 'https://www.douyin.com/video/… 或分享口令整段粘贴';

const samples = [
  { label: '抖音', host: 'douyin', example: 'https://www.douyin.com/video/7670015577763162225' },
  { label: 'B站', host: 'bilibili', example: 'https://www.bilibili.com/video/BV1GJ411x7h7' },
  { label: '小红书', host: 'xhs', example: 'https://www.xiaohongshu.com/explore/66c0a1b2000000001e02f7a3' },
  { label: 'YouTube', host: 'youtube', example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
];

const currentFormat = computed(() => (result.value?.formats ?? []).find((f: any) => f.label === quality.value) ?? result.value?.formats?.[0] ?? null);
const resolverLabel = computed(() => {
  const via = currentFormat.value?.via ?? result.value?.resolver ?? '';
  return VIA_LABEL[via] ?? via ?? '—';
});
const base = computed(() => `/resources/downloads/${task.value?.id}`);
const fileUrl = computed(() => (task.value ? `${base.value}/file` : ''));
const streamUrl = computed(() => (task.value?.status === 'done' ? `${base.value}/stream` : ''));

const fmtDuration = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

const run = async () => {
  const value = text.value.trim();
  if (!value || busy.value) return;
  busy.value = true;
  error.value = '';
  result.value = null;
  task.value = null;
  videoOpen.value = false;
  try {
    const res = await api.post('/resources/resolve', { url: value, workspace_id: props.workspaceId });
    result.value = res;
    // 默认选第一档：抖音是 1080p 原画
    quality.value = res?.formats?.[0]?.label ?? '';
  } catch (e: any) {
    error.value = e.message ?? '解析失败';
  } finally {
    busy.value = false;
  }
};

/** 下载任务：POST 建任务后轮询，直到 done / error */
const poll = async (id: string) => {
  for (let i = 0; i < 180; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const st = await api.get(`/resources/downloads/${id}`);
      task.value = st;
      if (st.status === 'done' || st.status === 'error') return st;
    } catch { /* 轮询失败继续，下一次再取 */ }
  }
  return task.value;
};

const download = async () => {
  if (!result.value || !currentFormat.value || taskBusy.value) return;
  taskBusy.value = true;
  videoOpen.value = false;
  try {
    const created = await api.post('/resources/download', {
      url: result.value.url,
      quality: currentFormat.value.label,
      video_url: currentFormat.value.url,
      title: result.value.title,
      author: result.value.author,
      cover_url: result.value.cover_url,
      duration: result.value.duration,
      aweme_id: result.value.aweme_id,
      workspace_id: props.workspaceId,
    });
    task.value = created;
    await poll(created.id);
    if (task.value?.status === 'done') notify('已下载到本机资源库');
    else if (task.value?.status === 'error') notify(task.value.error || '下载失败');
  } catch (e: any) {
    error.value = e.message ?? '下载失败';
  } finally {
    taskBusy.value = false;
  }
};

/**
 * 导入素材库：把解析到的无水印直链交给素材库导入。
 * 素材库按 aweme/URL 反查已有语料封面，所以这里同时带 cover_url。
 */
const importToLibrary = async () => {
  if (!result.value || importing.value) return;
  const wid = String(props.workspaceId ?? '').trim();
  if (!wid) { notify('请先选择工作台'); return; }
  importing.value = true;
  try {
    // 导入必须落当前工作台：接口挂在 /workspaces/:id 下，由后端校验成员归属
    const res = await api.post(`/workspaces/${encodeURIComponent(wid)}/library/import`, {
      urls: [result.value.url],
      covers: [{ url: result.value.url, cover_url: result.value.cover_url, title: result.value.title }],
    });
    const itemId = res?.results?.[0]?.itemId;
    notify('已导入素材库');
    emit('imported', { itemId, title: result.value.title });
  } catch (e: any) {
    notify(e.message ?? '导入失败');
  } finally {
    importing.value = false;
  }
};

/** 解析历史里点「重新解析」：预填并直接解析，省掉再贴一次 */
watch(() => props.initialUrl, (v) => {
  if (!v) return;
  text.value = v;
  void run();
}, { immediate: true });

defineExpose({ run });
</script>
