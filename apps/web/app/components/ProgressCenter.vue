<template>
  <div class="relative inline-flex">
    <button
      type="button"
      class="relative inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-colors hover:border-ring/50 hover:text-foreground"
      :class="hasFailed ? 'border-destructive/60 text-destructive' : ''"
      :aria-expanded="open"
      aria-label="任务进度中心"
      :title="buttonTitle"
      @click="toggle"
    >
      <Activity class="h-3.5 w-3.5" />
      <span class="hidden sm:inline">{{ buttonText }}</span>
      <span
        v-if="runningCount"
        class="inline-flex min-w-[17px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] leading-[17px] text-primary-foreground"
        :class="hasFailed ? 'bg-destructive text-destructive-foreground' : ''"
      >{{ runningCount }}</span>
      <span v-else-if="focus" class="h-1.5 w-1.5 rounded-full" :class="dotClass" />
    </button>

    <SideDrawer
      v-model="open"
      size="lg"
      storage-key="progress-center"
      title="任务进度"
      :description="`${runningCount} 个进行中 · ${focus?.stepProgress ?? '—'}`"
      :padded="false"
    >
      <template #header-extra>
        <button type="button" class="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground" data-progress-refresh @click="refreshAll">刷新</button>
      </template>

      <div data-progress-center-drawer>
        <!-- ① 当前位置卡：进面板先看这条，不用在任务列表里翻 -->
        <section class="border-b border-border px-3.5 py-3">
          <template v-if="focus">
            <div class="flex items-start justify-between gap-2">
              <p class="truncate text-[13px] font-semibold">《{{ focus.title }}》</p>
              <span class="shrink-0 font-mono text-[11px] text-muted-foreground">{{ focus.stepProgress }}</span>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-1">
              <template v-for="(key, idx) in enabledKeyList" :key="key">
                <span class="rounded px-1.5 py-0.5 text-[10.5px]"
                  :class="focusStageState(key) === 'done' ? 'bg-emerald-500/10 text-emerald-600' :
                          focusStageState(key) === 'running' ? 'bg-blue-500/10 text-blue-600' :
                          focusStageState(key) === 'failed' ? 'bg-red-500/10 text-red-600' :
                          focusStageState(key) === 'skipped' ? 'opacity-40' : 'text-muted-foreground'">
                  {{ STATE_ICON[focusStageState(key)] }} {{ STAGE_LABEL[key] }}
                </span>
                <span v-if="idx < enabledKeyList.length - 1" class="text-muted-foreground text-[10px]">›</span>
              </template>
            </div>
            <p class="mt-2 text-[11.5px]" :class="focus.currentState === 'failed' ? 'text-destructive' : 'text-muted-foreground'">{{ focusMessage }}</p>
            <div class="mt-2 flex items-center gap-2">
              <button type="button" class="rounded-md bg-primary px-2.5 py-1 text-[11px] text-primary-foreground hover:opacity-90" @click="goNext">
                {{ focus.nextLabel }} →
              </button>
              <button
                v-if="focus.currentStage === 'repurpose'"
                type="button"
                class="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary"
                @click="doSkip"
              >跳过此段</button>
              <button type="button" class="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary" @click="navigateTo('/today')">去工作台</button>
            </div>
          </template>
          <Empty v-else mark="务" title="还没有进行中的内容线" description="去 /today 立项，或从选题页开始一条内容。" />
        </section>

        <!-- ② 正在跑的任务 -->
        <div v-if="runningTasks.length" class="border-b border-border px-3.5 py-2">
          <p class="mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">正在跑的任务 · {{ runningTasks.length }}</p>
          <div class="grid gap-1.5">
            <div v-for="task in runningTasks" :key="task.key" class="grid gap-1 rounded-lg border border-border/70 px-2 py-1.5">
              <div class="flex items-center gap-2">
                <component :is="kindConfig(task.type).icon" class="h-3.5 w-3.5 shrink-0" :class="kindConfig(task.type).color" />
                <button
                  v-if="taskHref(task)"
                  type="button"
                  class="min-w-0 flex-1 truncate text-left text-[12px] hover:text-primary hover:underline"
                  :title="taskHref(task)"
                  @click="goTask(task)"
                >{{ task.name }}</button>
                <p v-else class="min-w-0 flex-1 truncate text-[12px]">{{ task.name }}</p>
                <span class="shrink-0 font-mono text-[10px] text-muted-foreground">{{ statusLabel(task.status) }}</span>
                <button v-if="isRunning(task.status) && task.cancellable" type="button" class="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" :aria-label="`取消 ${task.name}`" @click="cancel(task)"><X class="h-3 w-3" /></button>
              </div>
              <div class="flex items-center gap-2">
                <div class="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
                  <!-- 没有真实百分比时用不确定进度条（来回滑动），不要画成误导性的满格 -->
                  <div v-if="task.progress == null" class="indeterminate-bar h-full w-1/3 rounded-full" :class="barColor(task.status, task.type)" />
                  <div v-else class="h-full rounded-full transition-all" :class="barColor(task.status, task.type)" :style="{ width: `${task.progress}%` }" />
                </div>
                <span class="w-8 shrink-0 text-right font-mono text-[10px] text-muted-foreground">{{ task.progress == null ? '…' : `${Math.round(task.progress)}%` }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- ③ 刚刚结束 -->
        <div v-if="finishedTasks.length" class="border-b border-border px-3.5 py-2">
          <p class="mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">刚刚结束 · {{ finishedTasks.length }}</p>
          <div class="grid gap-1">
            <div v-for="task in finishedTasks" :key="task.key" class="flex items-center gap-2 rounded px-1 py-1 text-[11.5px]">
              <span :class="task.status === 'error' || task.status === 'failed' ? 'text-destructive' : 'text-emerald-600'">{{ task.status === 'error' || task.status === 'failed' ? '⚠' : '✅' }}</span>
              <p class="min-w-0 flex-1 truncate">{{ task.name }}</p>
              <button v-if="taskHref(task)" type="button" class="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-secondary" @click="goTask(task)">查看 →</button>
            </div>
          </div>
        </div>

        <!-- ④ 其他在制：切主推 -->
        <div v-if="summary?.attention?.length" class="px-3.5 py-2">
          <p class="mb-1.5 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">需要留意</p>
          <div class="grid gap-1">
            <button v-for="a in summary.attention" :key="a.threadId" type="button" class="flex items-center gap-2 rounded px-1 py-1 text-left text-[11.5px] hover:bg-secondary" @click="navigateTo(a.href)">
              <span class="text-destructive">⚠</span>
              <span class="min-w-0 flex-1 truncate">{{ a.title }} · {{ a.blocker || a.stage }}</span>
              <span class="shrink-0 text-muted-foreground">→</span>
            </button>
          </div>
        </div>

        <div v-if="!focus && !runningTasks.length && !finishedTasks.length && !summary?.attention?.length" class="px-3.5 py-4">
          <Empty mark="务" title="暂时没有任务" description="导入素材、成稿分析或成片渲染时，进度会在这里汇总。" />
        </div>
      </div>
    </SideDrawer>
  </div>
</template>

<script setup lang="ts">
/**
 * 全局任务进度中心（顶栏右上角，方案 §5.5）。
 * ① 当前位置卡（pipeline summary）+ ② 正在跑 + ③ 刚刚结束 + ④ 需要留意；
 * socket 事件驱动刷新 + 60s 对账，任务终态时以 stage.state 判完成（不认 job.success）。
 */
import {
  Activity, CheckCircle2, Clock, FileText, Film, Loader2, Mic, Upload, X, XCircle,
} from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { usePipeline } from '~/composables/usePipeline';
import { useRealtimeStore } from '~/stores/realtime';
import { useProgressCenter, PROGRESS_CENTER_OPEN_EVENT } from '~/composables/useProgressCenter';
import { STAGE_LABEL, STAGE_HREF, STATE_ICON } from '~/types/pipeline';
import type { PipelineSummary, StageKey, StageState } from '~/types/pipeline';

type TaskSource = 'library' | 'job' | 'production';
interface UnifiedTask {
  key: string;
  source: TaskSource;
  id: string | number;
  type: string;
  name: string;
  status: string;
  progress: number | null;
  createdAt?: string;
  updatedAt?: string;
  threadId?: string;
  outputId?: string;
  stage?: StageKey;
  cancellable: boolean;
}

const api = useApi();
const workspace = useWorkspace();
const wsId = computed(() => String(workspace.value?.id ?? ''));
const { pending } = useProgressCenter();
const pipeline = usePipeline(wsId);

const open = ref(false);
const tasks = ref<UnifiedTask[]>([]);
const prodJobs = ref<any[]>([]);
const jobs = ref<any[]>([]);
const prevStatuses = new Map<string, string>();
const notified = useState<Record<string, boolean>>('pipeline-notified', () => ({}));

const kindMap: Record<string, { icon: any; color: string; label: string }> = {
  import: { icon: Upload, color: 'text-primary', label: '导入素材' },
  analysis: { icon: FileText, color: 'text-amber-400', label: '成稿分析' },
  render: { icon: Film, color: 'text-violet-400', label: '成片渲染' },
  writing: { icon: FileText, color: 'text-amber-400', label: '成稿' },
  writing_variants: { icon: FileText, color: 'text-amber-400', label: '成稿 · 三版' },
  deep_article: { icon: FileText, color: 'text-amber-400', label: '一稿多吃' },
  transcription: { icon: Mic, color: 'text-sky-400', label: '口播转写' },
  knowledge_analysis: { icon: FileText, color: 'text-amber-400', label: '成稿分析' },
  collection: { icon: Activity, color: 'text-emerald-400', label: '素材采集' },
  production: { icon: Film, color: 'text-violet-400', label: '成片渲染' },
  cover: { icon: Film, color: 'text-violet-400', label: '封面渲染' },
};
const kindConfig = (type: string) => kindMap[type] ?? { icon: Activity, color: 'text-primary', label: type || '任务' };

const isRunning = (status: string) => status === 'queued' || status === 'running' || status === 'processing';
const runningTasks = computed(() => tasks.value.filter((t) => isRunning(t.status)));
const finishedTasks = computed(() => tasks.value.filter((t) => !isRunning(t.status)).slice(0, 20));
const runningCount = computed(() => runningTasks.value.length);
const route = useRoute();
/**
 * 当前位置卡跟随正在看的这条线（B6）：以 summary 接口的 current 为准
 * （usePipeline 按 URL ?content= 带 threadId 拉取）。
 * summary 还没跟上切线时，暂用 pipeline.data 派生兜底，避免闪回主推线；
 * 无 content 时 current 即主推 focus。
 */
const focus = computed(() => {
  const cid = String(route.query.content ?? '');
  const current = (pipeline.summary.value as any)?.current ?? null;
  if (current && (!cid || current.threadId === cid)) return current;
  if (cid) {
    const t = pipeline.data.value?.active.find((x) => x.threadId === cid || x.contentId === cid);
    if (t) {
      return {
        threadId: t.threadId, title: t.title, currentStage: t.currentStage, currentLabel: t.currentLabel,
        isCurrentDone: t.isCurrentDone, currentState: t.currentState, stepProgress: t.stepProgress,
        nextLabel: t.nextLabel, nextHref: t.nextHref, blocker: t.blocker,
      };
    }
  }
  return pipeline.summary.value?.focus ?? null;
});
const hasFailed = computed(() => runningTasks.value.some((t) => t.status === 'failed') || Boolean(pipeline.summary.value?.counts?.error));

const enabledKeyList = computed<StageKey[]>(() => {
  const keys = pipeline.summary.value?.enabledStages;
  return keys?.length ? keys : ['sources', 'writing', 'production', 'cover', 'repurpose', 'distribute', 'review'];
});
const focusStageState = (key: StageKey): StageState => {
  const f = focus.value;
  if (!f) return 'todo';
  // summary.current 自带各段状态（B6），优先用它；旧接口/派生兜底时再读 pipeline.data
  const fromSummary = (f as any).stages?.[key];
  if (fromSummary) return fromSummary as StageState;
  const s = pipeline.data.value?.active.find((t) => t.threadId === f.threadId)?.stages?.[key];
  if (s) return s.state;
  if (f.currentStage === key) return f.currentState ?? 'todo';
  const order = enabledKeyList.value;
  const ci = order.indexOf(f.currentStage ?? 'sources');
  const ki = order.indexOf(key);
  if (ci >= 0 && ki < ci) return 'done';
  return 'todo';
};

const focusMessage = computed(() => {
  const f = focus.value;
  if (!f) return '';
  if (f.currentState === 'failed') return `这一步没完成：${f.blocker || '点进去看看'}`;
  if (f.currentState === 'running') {
    const run = pipeline.summary.value?.running?.find((r) => r.threadId === f.threadId);
    const pct = run ? `${run.progress}%` : '';
    return `这一步还没完成：${f.currentLabel}${pct ? ` ${pct}` : ''}`;
  }
  if (f.currentState === 'skipped') return `已跳过（可选） 下一步：${f.nextLabel}`;
  if (f.currentState === 'done' || !f.currentStage) return f.isCurrentDone ? '全部完成 ✓ 已进复盘' : `这一步已完成 ✓ 下一步：${f.nextLabel}`;
  return `这一步还没开始：${f.nextLabel}`;
});

const currentStateOf = () => focus.value?.currentState ?? 'todo';
const dotClass = computed(() => {
  const s = currentStateOf();
  return s === 'running' ? 'bg-blue-500' : s === 'failed' ? 'bg-red-500' : s === 'done' ? 'bg-emerald-500' : 'bg-muted-foreground/50';
});
const buttonText = computed(() => (focus.value?.currentLabel ? `进度 · ${focus.value.currentLabel}` : '进度'));
const buttonTitle = computed(() => (focus.value ? `《${focus.value.title}》· ${focus.value.stepProgress} · ${focusMessage.value}` : '任务进度中心'));

const statusLabel = (status: string) => ({
  queued: '排队中', running: '进行中', processing: '进行中', done: '已完成', success: '已完成',
  error: '失败', failed: '失败', cancelled: '已取消',
}[status] ?? status ?? '—');

const barColor = (status: string, type: string) => {
  if (status === 'error' || status === 'failed') return 'bg-destructive';
  if (status === 'done' || status === 'success') return 'bg-success';
  if (status === 'cancelled') return 'bg-muted-foreground/50';
  return cn('bg-primary', kindConfig(type).color.replace('text-', 'bg-'));
};

/** 任务 → 线程映射（§5.5.4）：成片用 source_id / content_id，成稿用 payload.contentId，封面用 payload.contentId */
const resolveThreadOfTask = (task: UnifiedTask): { threadId?: string; outputId?: string; stage?: StageKey } => {
  if (task.source === 'production') {
    const job = prodJobs.value.find((p) => String(p.id) === String(task.id));
    const raw = job?.content_id ?? (String(job?.source_id ?? '').startsWith('content:') ? String(job.source_id).slice(8) : job?.source_id);
    return { threadId: raw ? String(raw) : undefined, stage: 'production' };
  }
  if (task.source === 'job') {
    const job = jobs.value.find((j) => String(j.id) === String(task.id));
    const t = String(job?.type ?? '');
    // deep_article 是一稿多吃任务，不是成稿：查看必须跳一稿多吃栏目并带产物 id
    const stage: StageKey | undefined = t === 'cover' ? 'cover'
      : t === 'deep_article' ? 'repurpose'
      : ['writing', 'writing_variants'].includes(t) ? 'writing' : undefined;
    const raw = job?.payload?.contentId ?? job?.payload?.content_id ?? job?.result?.contentId ?? job?.source_id;
    const outputId = job?.payload?.outputId ?? job?.payload?.output_id;
    return { threadId: raw ? String(raw) : undefined, outputId: outputId ? String(outputId) : undefined, stage };
  }
  return {};
};

const normalizeAll = (lib: any[], jbs: any[], prods: any[]): UnifiedTask[] => {
  const out: UnifiedTask[] = [];
  for (const t of Array.isArray(lib) ? lib : []) {
    out.push({ key: `lib:${t.id}`, source: 'library', id: t.id, type: t.type ?? 'import', name: t.name || '素材任务', status: t.status, progress: typeof t.progress === 'number' ? t.progress : null, createdAt: t.createdAt, updatedAt: t.updatedAt ?? t.createdAt, cancellable: true });
  }
  for (const j of jbs) {
    out.push({ key: `job:${j.id}`, source: 'job', id: j.id, type: j.type ?? 'writing', name: j.label || kindConfig(j.type).label, status: j.status, progress: null, createdAt: j.created_at, updatedAt: j.finished_at || j.created_at, cancellable: true });
  }
  for (const p of prods) {
    out.push({ key: `prod:${p.id}`, source: 'production', id: p.id, type: 'production', name: p.title || '成片渲染', status: p.status, progress: typeof p.progress === 'number' ? p.progress : null, createdAt: p.created_at, updatedAt: p.updated_at || p.created_at, cancellable: false });
  }
  return out.map((t) => ({ ...t, ...resolveThreadOfTask(t) })).sort((a, b) => {
    const ra = isRunning(a.status) ? 1 : 0;
    const rb = isRunning(b.status) ? 1 : 0;
    if (ra !== rb) return rb - ra;
    const ta = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    return tb - ta;
  });
};

/** 终态联动（§5.5.5）：由 stage.state 判完成，任务 success 不认；只提示一次 */
const handleTransitions = async (next: UnifiedTask[]) => {
  const transitions = next.filter((t) => {
    const prev = prevStatuses.get(t.key);
    return prev && isRunning(prev) && !isRunning(t.status);
  });
  for (const t of next) prevStatuses.set(t.key, t.status);
  if (!transitions.length) return;
  await pipeline.refresh();
  await pipeline.refreshSummary();
  for (const t of transitions) {
    const noteKey = `${t.key}:${t.status}`;
    if (notified.value[noteKey]) continue;
    notified.value[noteKey] = true;
    const thread = pipeline.data.value?.active.find((x) => x.threadId === t.threadId);
    const stage = t.stage && thread?.stages?.[t.stage];
    const title = thread?.title ?? t.name;
    if (stage?.state === 'done') {
      notify(`《${title}》${STAGE_LABEL[t.stage!]}完成 ✓`, 'pipeline-done');
    } else if (stage?.state === 'failed') {
      notify(`《${title}》这一步没完成：${stage.blocker || '看进度中心'}`, 'pipeline-fail');
    } else if (t.status === 'success' || t.status === 'done') {
      notify(`《${title}》任务结束了，但产物没识别到，去看看`, 'pipeline-noprod');
    }
  }
};

const refresh = async () => {
  const wid = wsId.value;
  const [lib, jbs, prods] = await Promise.all([
    wid ? api.get<any[]>(`/workspaces/${wid}/library/tasks`).catch(() => []) : Promise.resolve([]),
    wid ? api.get<any[]>(`/workspaces/${wid}/jobs`).catch(() => []) : Promise.resolve([]),
    wid ? api.get<any[]>(`/workspaces/${wid}/production/jobs`).catch(() => []) : Promise.resolve([]),
  ]);
  jobs.value = jbs;
  prodJobs.value = prods;
  const next = normalizeAll(lib, jbs, prods);
  tasks.value = next;
  await handleTransitions(next);
};

const refreshAll = async () => { await Promise.all([refresh(), pipeline.refresh(), pipeline.refreshSummary()]); };

const cancel = async (task: UnifiedTask) => {
  try {
    if (task.source === 'library' && wsId.value) await api.post(`/workspaces/${wsId.value}/library/tasks/${task.id}/cancel`, {});
    else if (task.source === 'job' && wsId.value) await api.post(`/workspaces/${wsId.value}/jobs/${task.id}/cancel`, {});
    await refresh();
  } catch { /* 静默刷新即可 */ }
};

const close = () => { open.value = false; pending.value = false; };
const toggle = () => { open.value ? close() : (open.value = true, pending.value = false, void refresh()); };
const goNext = () => { const href = focus.value?.nextHref; open.value = false; if (href) navigateTo(href); };
const doSkip = async () => { if (focus.value) { await pipeline.skip(focus.value.threadId, 'repurpose'); await refreshAll(); } };
const taskHref = (task: UnifiedTask) => {
  if (task.stage === 'repurpose' && task.outputId) return `/repurpose?output=${encodeURIComponent(task.outputId)}${task.threadId ? `&content=${encodeURIComponent(task.threadId)}` : ''}&from=progress`;
  if (task.threadId && task.stage) return `${STAGE_HREF[task.stage]}?content=${task.threadId}&from=progress`;
  // 没有 contentId 的孤儿 job（如按主题原创）：至少回到对应创作环节，不让整条变成死路
  return task.stage ? STAGE_HREF[task.stage] : '';
};
const goTask = (task: UnifiedTask) => { const href = taskHref(task); open.value = false; if (href) navigateTo(href); };

/**
 * 抽屉由 SideDrawer 的遮罩/Esc 负责关闭，这里不再做「点外面关闭」。
 * 旧下拉窗时期的 document.mousedown 监听在 Teleport 到 body 后会把抽屉内所有点击
 * 误判为「点外面」（抽屉不在 rootRef 内），导致点一下就收起、任务名点不动。
 */
const onOpenEvent = () => { open.value = true; pending.value = false; void refresh(); };

let timer: ReturnType<typeof setInterval> | null = null;
let offEvents: Array<() => void> = [];
onMounted(() => {
  window.addEventListener(PROGRESS_CENTER_OPEN_EVENT, onOpenEvent);
  void refresh();
  // 事件驱动刷新（job/pipeline），60s 对账兜底；原 3s 轮询已删
  const realtime = useRealtimeStore();
  offEvents = [
    realtime.on('job:updated', () => { void refresh(); }),
    realtime.on('pipeline:updated', () => { void refresh(); }),
    realtime.onResync(() => { void refresh(); }),
  ];
  timer = setInterval(() => { if (typeof document !== 'undefined' && document.hidden) return; void refresh(); }, 60_000);
});
onBeforeUnmount(() => {
  window.removeEventListener(PROGRESS_CENTER_OPEN_EVENT, onOpenEvent);
  if (timer) clearInterval(timer);
  for (const off of offEvents) off();
});
watch(pending, (v) => { if (v) onOpenEvent(); });
watch(wsId, () => { void refresh(); });

defineExpose({ refresh });
</script>
