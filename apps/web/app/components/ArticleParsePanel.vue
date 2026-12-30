<template>
  <!--
    文章解析共用面板：导入抽屉 article tab 与解析管理 resources?tab=article 同一套。
    ≤5 篇同步预览；>5 篇后端建 async 任务，这里轮询逐篇进度，可取消/重试失败，
    完成后按 job_id 保存（服务端按 job 结果入库，不回传正文）。
  -->
  <section class="grid min-w-0 gap-2" data-article-parse-panel>
    <Label label="文章链接（每行一条）">
      <Textarea
        :model-value="text"
        rows="5"
        placeholder="https://mp.weixin.qq.com/s/…&#10;https://juejin.cn/post/…&#10;https://zhuanlan.zhihu.com/p/…"
        @update:model-value="text = $event"
      />
    </Label>
    <p class="text-[11px] leading-relaxed text-muted-foreground">
      支持公众号 / 掘金 / 知乎等公开文章，一次最多 20 篇；5 篇以内直接解析，超过自动排队异步解析并显示进度。解析只预览，保存后才加入素材库。
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <Button variant="primary" size="sm" :disabled="busy || saving || jobActive || !lineCount || !workspaceId" @click="submitParse">
        <FileText class="h-3.5 w-3.5" />{{ busy ? '提交中…' : jobActive ? '解析中…' : '解析文章' }}
      </Button>
      <Button
        v-if="succeededCount"
        size="sm"
        :disabled="busy || saving || jobActive"
        @click="saveParsed"
      >
        <Save class="h-3.5 w-3.5" />{{ saving ? '加入中…' : `加入素材库 ${succeededCount} 篇` }}
      </Button>
      <Button v-if="jobActive" size="sm" :disabled="cancelling" @click="cancelJob">
        {{ cancelling ? '取消中…' : '取消任务' }}
      </Button>
      <Button v-if="jobId && !jobActive && failedCount" size="sm" :disabled="retrying || saving" @click="retryJob">
        {{ retrying ? '重试中…' : `重试失败 ${failedCount} 篇` }}
      </Button>
      <Button size="sm" :disabled="busy || saving || jobActive || !text" @click="reset">清空</Button>
      <span v-if="error" class="text-[11.5px] text-destructive">{{ error }}</span>
      <span v-else-if="lineCount" class="text-[11px] text-muted-foreground">{{ lineCount }} 篇</span>
    </div>

    <div v-if="jobId" class="grid gap-1" data-article-parse-progress>
      <div class="flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
        <span>{{ jobStatusLabel }}</span>
        <span class="font-mono text-[11px]">{{ doneCount }}/{{ jobTotal }} · {{ progressPct }}%</span>
        <span v-if="succeededCount">成功 {{ succeededCount }}</span>
        <span v-if="failedCount" class="text-destructive">失败 {{ failedCount }}</span>
        <span v-if="cancelledCount">已取消 {{ cancelledCount }}</span>
      </div>
      <div class="h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" :aria-valuenow="progressPct" aria-valuemin="0" aria-valuemax="100">
        <div class="h-full rounded-full bg-foreground transition-all duration-500" :style="{ width: `${progressPct}%` }" />
      </div>
    </div>

    <ul v-if="rows.length" class="grid min-w-0 gap-1.5">
      <li
        v-for="(row, i) in rows"
        :key="`${i}-${row.url || row.input}`"
        class="min-w-0 rounded-lg border border-border bg-card px-3 py-2"
      >
        <div class="flex min-w-0 items-center gap-2">
          <Badge :tone="badgeTone(row.status)">{{ statusLabel(row.status) }}</Badge>
          <span class="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
            {{ row.preview?.title || row.url || row.input }}
          </span>
        </div>
        <p v-if="row.preview" class="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
          {{ row.preview.platform_label }}<template v-if="row.preview.publisher || row.preview.author"> · {{ row.preview.publisher || row.preview.author }}</template><template v-if="row.preview.word_count"> · {{ row.preview.word_count.toLocaleString('zh-CN') }} 字</template><template v-if="row.preview.image_count"> · {{ row.preview.image_count }} 图</template>
        </p>
        <p v-if="row.preview?.excerpt" class="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
          {{ row.preview.excerpt }}
        </p>
        <p v-if="row.error" class="mt-1 text-[11.5px] leading-relaxed text-destructive">{{ row.error }}</p>
        <a
          v-if="row.preview?.canonical_url || row.url"
          :href="row.preview?.canonical_url || row.url"
          target="_blank"
          rel="noopener noreferrer"
          class="mt-1 block truncate text-[11px] text-muted-foreground underline-offset-2 hover:underline"
        >{{ row.preview?.canonical_url || row.url }}</a>
        <div v-if="(row.status === 'saved' || row.status === 'duplicate') && row.id" class="mt-2 flex flex-wrap items-center gap-2">
          <span class="text-[11px] text-muted-foreground">已加入素材库</span>
          <button type="button" class="text-[12px] font-semibold text-accent hover:underline" @click="goRepurpose(row)">去一稿多吃改写 →</button>
        </div>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { FileText, Save } from 'lucide-vue-next';
import { useLibrarySave } from '~/composables/useLibrarySave';

const { ensureSavedForWrite } = useLibrarySave();

const props = defineProps<{ workspaceId?: string }>();
const emit = defineEmits<{ saved: [] }>();

const api = useApi();

/** 一稿多吃是写动作：未加入先自动加入素材库明示，再跳转改写 */
const goRepurpose = async (row: ArticleRow) => {
  if (!row.id) return;
  await ensureSavedForWrite({ workspaceId: props.workspaceId, item: row, id: row.id });
  await navigateTo(`/repurpose?source=${row.id}`);
};

interface ArticleRow {
  input: string;
  url: string;
  id?: string;
  saved?: boolean;
  saved_at?: string | null;
  saved_from?: string | null;
  status: 'parsing' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'saved' | 'duplicate';
  error?: string;
  preview?: {
    platform_label: string;
    title: string;
    author: string;
    publisher: string;
    word_count: number | null;
    excerpt: string;
    canonical_url: string;
    image_count: number;
  };
}

interface JobView {
  job_id: string;
  status: string;
  terminal: boolean;
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  pending: number;
  progress_pct: number;
  retried?: number;
  results: ArticleRow[];
}

const text = ref('');
const error = ref('');
const busy = ref(false);
const saving = ref(false);
const cancelling = ref(false);
const retrying = ref(false);
const rows = ref<ArticleRow[]>([]);
const jobId = ref('');
const jobStatus = ref('');
const jobTerminal = ref(true);
const jobTotal = ref(0);
const progressPct = ref(0);
let pollTimer: ReturnType<typeof setInterval> | null = null;

const lines = computed(() => text.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
const lineCount = computed(() => lines.value.length);
const succeededCount = computed(() => rows.value.filter((r) => r.status === 'succeeded').length);
const failedCount = computed(() => rows.value.filter((r) => r.status === 'failed' && r.url).length);
const cancelledCount = computed(() => rows.value.filter((r) => r.status === 'cancelled').length);
const doneCount = computed(() => rows.value.filter((r) => ['succeeded', 'failed', 'cancelled', 'saved', 'duplicate'].includes(r.status) && r.url).length);
const jobActive = computed(() => !!jobId.value && !jobTerminal.value);
const jobStatusLabel = computed(() =>
  ({ queued: '排队中', running: '解析中', succeeded: '解析完成', partial: '部分成功', failed: '解析失败', cancelled: '已取消' } as Record<string, string>)[jobStatus.value]
  ?? '解析中',
);

const statusLabel = (s: ArticleRow['status']) =>
  ({ parsing: '解析中', queued: '排队中', running: '解析中', succeeded: '可加入', failed: '失败', cancelled: '已取消', saved: '已加入素材库', duplicate: '已在素材库' })[s];
const badgeTone = (s: ArticleRow['status']) =>
  s === 'succeeded' || s === 'saved' ? 'success' : s === 'failed' ? 'danger' : 'muted';

const stopPoll = () => {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
};

/** 轮询结果只含进 job 的有效链接；本地坏行（无 url）保留在列表里不被冲掉 */
const applyJobView = (view: JobView) => {
  const localOnly = rows.value.filter((r) => !r.url);
  const savedByUrl = new Map(
    rows.value.filter((r) => r.status === 'saved' || r.status === 'duplicate').map((r) => [r.url, r]),
  );
  rows.value = [
    ...(view.results ?? []).map((r) => savedByUrl.get(r.url) ?? r),
    ...localOnly,
  ];
  jobStatus.value = view.status;
  jobTerminal.value = !!view.terminal;
  jobTotal.value = view.total;
  progressPct.value = view.progress_pct;
  if (view.terminal) {
    stopPoll();
    if (view.succeeded) notify(`解析成功 ${view.succeeded} 篇，确认后加入素材库`);
    else if (view.status !== 'cancelled') error.value = '没有解析成功的文章，原因见下方逐篇状态';
  }
};

const pollOnce = async () => {
  if (!jobId.value || !props.workspaceId) return;
  try {
    const view = await api.get<JobView>(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/article-parse/jobs/${encodeURIComponent(jobId.value)}`,
    );
    applyJobView(view);
  } catch (e: any) {
    // 轮询单次失败不杀任务：下一轮再试；连续失败由用户取消/刷新兜底
    error.value = e?.message ?? '查询解析进度失败，正在重试…';
  }
};

const startPoll = () => {
  stopPoll();
  pollTimer = setInterval(() => { void pollOnce(); }, 2000);
  void pollOnce();
};

const reset = () => {
  stopPoll();
  text.value = '';
  error.value = '';
  rows.value = [];
  jobId.value = '';
  jobStatus.value = '';
  jobTerminal.value = true;
  jobTotal.value = 0;
  progressPct.value = 0;
};

const submitParse = async () => {
  if (busy.value || jobActive.value || !lineCount.value || !props.workspaceId) return;
  error.value = '';
  busy.value = true;
  stopPoll();
  jobId.value = '';
  // 先逐篇亮「解析中」，后端逐篇结果回来再对齐替换（顺序与粘贴行一致）
  rows.value = lines.value.map((input) => ({ input, url: '', status: 'parsing' as const }));
  try {
    const res = await api.post<any>(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/article-parse`,
      { text: text.value },
    );
    rows.value = Array.isArray(res?.results) ? res.results : [];
    if (res?.mode === 'async' && res?.job_id) {
      jobId.value = res.job_id;
      jobStatus.value = res.status ?? 'queued';
      jobTerminal.value = false;
      jobTotal.value = rows.value.filter((r) => r.url).length;
      progressPct.value = 0;
      notify('已提交异步解析，进度见下方');
      startPoll();
    } else if (res?.succeeded) {
      notify(`解析成功 ${res.succeeded} 篇，确认后加入素材库`);
    } else {
      error.value = '没有解析成功的文章，原因见下方逐篇状态';
    }
  } catch (e: any) {
    rows.value = lines.value.map((input) => ({
      input,
      url: '',
      status: 'failed' as const,
      error: e?.message ?? '解析失败',
    }));
    error.value = e?.message ?? '解析失败';
  } finally {
    busy.value = false;
  }
};

const cancelJob = async () => {
  if (!jobId.value || cancelling.value || !props.workspaceId) return;
  cancelling.value = true;
  error.value = '';
  try {
    const view = await api.post<JobView>(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/article-parse/jobs/${encodeURIComponent(jobId.value)}/cancel`,
      {},
    );
    applyJobView(view);
    if (!view.terminal) startPoll();
    notify('已取消未开始的解析，已完成的保留');
  } catch (e: any) {
    error.value = e?.message ?? '取消失败';
  } finally {
    cancelling.value = false;
  }
};

const retryJob = async () => {
  if (!jobId.value || retrying.value || !props.workspaceId) return;
  retrying.value = true;
  error.value = '';
  try {
    const view = await api.post<JobView>(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/article-parse/jobs/${encodeURIComponent(jobId.value)}/retry-failed`,
      {},
    );
    // 重试后失败行回到排队：本地先标 queued，轮询再对齐真实状态
    rows.value = rows.value.map((r) => (r.status === 'failed' && r.url ? { ...r, status: 'queued' as const, error: undefined } : r));
    jobTerminal.value = false;
    applyJobView({ ...view, terminal: false });
    notify(`已重试 ${view.retried ?? failedCount.value} 篇`);
    startPoll();
  } catch (e: any) {
    error.value = e?.message ?? '重试失败';
  } finally {
    retrying.value = false;
  }
};

const saveParsed = async () => {
  const urls = rows.value.filter((r) => r.status === 'succeeded' && r.url).map((r) => r.url);
  if (saving.value || !urls.length || !props.workspaceId) return;
  error.value = '';
  saving.value = true;
  try {
    // async 按 job_id 保存（服务端按 job 结果入库）；同步只回传链接服务端重解析。
    // 两条路都不回传标题/正文，后端不信任前端。
    const res = await api.post<{ saved: number; duplicates: number; failed: number; results: ArticleRow[] }>(
      `/workspaces/${encodeURIComponent(props.workspaceId)}/sources/article-parse/save`,
      jobId.value ? { job_id: jobId.value, urls } : { urls },
    );
    const byUrl = new Map((res?.results ?? []).map((r) => [r.url, r]));
    rows.value = rows.value.map((row) => {
      const hit = row.url ? byUrl.get(row.url) : undefined;
      return hit ? { ...row, id: hit.id, status: hit.status, error: hit.error, preview: hit.preview ?? row.preview, saved: hit.saved ?? (hit.status === 'saved' || hit.status === 'duplicate') } : row;
    });
    notify(`已加入素材库 ${res?.saved ?? 0} 篇${res?.duplicates ? `，${res.duplicates} 篇已在素材库` : ''}，可去一稿多吃改写`);
    emit('saved');
  } catch (e: any) {
    error.value = e?.message ?? '保存失败';
  } finally {
    saving.value = false;
  }
};

watch(() => props.workspaceId, () => { reset(); });
onBeforeUnmount(stopPoll);
</script>
