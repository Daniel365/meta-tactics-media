import type { PipelineData, PipelineSummary, StageKey } from '~/types/pipeline';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * 统一流水线读 hook（docs/PIPELINE_REDESIGN.md §5.5.6）。
 * - data/summary 走 Nuxt 共享 state：/today 全量页与顶栏 ProgressCenter 看到同一份数据。
 * - 事件驱动：socket pipeline:updated/job:updated 触发刷新，保留 60s 对账兜底；
 *   全站只起一套对账定时器（引用计数），不因多组件挂载而重复。
 */
let pollRefs = 0;
let sharedTimer: ReturnType<typeof setInterval> | null = null;

export function usePipeline(workspaceId: MaybeRef<string>) {
  const api = useApi();
  const route = useRoute();
  const id = computed(() => unref(workspaceId));
  /** 当前正在看的线：URL ?content=（兼容 ?threadId=），summary 按此线返回 current（B6） */
  const currentThreadId = computed(() => String(route.query.content ?? route.query.threadId ?? ''));
  const data = useState<PipelineData | null>('pipeline-data', () => null);
  const summary = useState<PipelineSummary | null>('pipeline-summary', () => null);
  const loading = ref(false);
  const error = ref('');
  // 模块级轮询器要记住当前 wsId，避免不同组件传不同 id 时拉错工作台
  const pollerWs = { id: '' };

  const base = computed(() => `/workspaces/${encodeURIComponent(id.value)}/pipeline`);

  async function refresh() {
    if (!id.value) return;
    // 轮询时不闪 loading，只在首次无数据时展示
    if (!data.value) loading.value = true;
    error.value = '';
    try {
      data.value = await api.get<PipelineData>(base.value);
    } catch (e: any) {
      error.value = e?.message ?? '加载流水线失败';
    } finally {
      loading.value = false;
    }
  }

  let summarySeq = 0;
  async function refreshSummary() {
    if (!id.value) return;
    const seq = ++summarySeq;
    const threadId = currentThreadId.value;
    const qs = threadId ? `?threadId=${encodeURIComponent(threadId)}` : '';
    try {
      const next = await api.get<PipelineSummary>(`${base.value}/summary${qs}`);
      // 切线后旧请求晚回来不能覆盖新线的 summary
      if (seq === summarySeq) summary.value = next;
    } catch { /* 某一轮失败沿用上次数据，不阻塞任务列表 */ }
  }

  let offEvents: Array<() => void> = [];
  function startPolling() {
    pollerWs.id = id.value;
    if (sharedTimer) { pollRefs += 1; return; }
    void refreshSummary();
    const realtime = useRealtimeStore();
    const onEvent = (p: any) => {
      if (p?.workspaceId && pollerWs.id && String(p.workspaceId) !== pollerWs.id) return;
      void refresh();
      void refreshSummary();
    };
    offEvents = [
      realtime.on('pipeline:updated', onEvent),
      realtime.on('job:updated', onEvent),
      realtime.onResync(() => { void refresh(); void refreshSummary(); }),
    ];
    // 60s 对账兜底断线漏推（原 3s 轮询已删）
    sharedTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refresh();
      void refreshSummary();
    }, 60_000);
    pollRefs = 1;
  }

  function stopPolling() {
    pollRefs = Math.max(0, pollRefs - 1);
    if (pollRefs === 0 && sharedTimer) {
      clearInterval(sharedTimer); sharedTimer = null;
      for (const off of offEvents) off();
      offEvents = [];
    }
  }

  /** 新建一条空流水线（停在「选题」段）并设为主推，返回新线 id */
  async function create(title = ''): Promise<string> {
    const res = await api.post<{ ok: boolean; threadId: string }>(`${base.value}/create`, { title });
    await refresh();
    await refreshSummary();
    return String(res?.threadId ?? '');
  }

  /** 选题页「带入成稿改写 →」：标记选题段完成（同成稿「保存定稿」的落库路径），返回线 id */
  async function completeSource(dto: { threadId?: string; sourceId?: string; title?: string }): Promise<string> {
    const res = await api.post<{ ok: boolean; threadId?: string; message?: string }>(
      `${base.value}/complete-source`,
      { threadId: dto.threadId || undefined, sourceId: dto.sourceId || undefined, title: dto.title || undefined },
    );
    await refresh();
    await refreshSummary();
    return String(res?.threadId ?? '');
  }

  async function focus(threadId: string) {
    await api.post(`${base.value}/focus`, { threadId });
    await refresh();
    await refreshSummary();
  }

  async function skip(threadId: string, stage: StageKey) {
    await api.post(`${base.value}/${encodeURIComponent(threadId)}/skip`, { stage });
    await refresh();
    await refreshSummary();
  }

  async function archive(threadId: string) {
    await api.post(`${base.value}/${encodeURIComponent(threadId)}/archive`);
    await refresh();
    await refreshSummary();
  }

  async function restore(threadId: string) {
    await api.post(`${base.value}/${encodeURIComponent(threadId)}/restore`);
    await refresh();
    await refreshSummary();
  }

  async function remove(threadId: string) {
    await api.post(`${base.value}/${encodeURIComponent(threadId)}/delete`);
    await refresh();
    await refreshSummary();
  }

  async function batch(action: 'archive' | 'restore' | 'delete', threadIds: string[]) {
    await api.post(`${base.value}/batch`, { action, threadIds });
    await refresh();
    await refreshSummary();
  }

  async function reconcile() {
    await api.post(`${base.value}/reconcile`);
    await refresh();
    await refreshSummary();
  }

  /** §5.3：回前台且有 running 的任务才拉全量，避免空转（summary 由共享轮询负责） */
  function onVisibility() {
    if (typeof document === 'undefined' || document.hidden) return;
    if (summary.value?.running?.length) void refresh();
  }

  onMounted(() => {
    void refresh();
    startPolling();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  });
  onUnmounted(() => {
    stopPolling();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  });
  watch(id, (next) => {
    pollerWs.id = next;
    void refresh();
    void refreshSummary();
  });
  // 切到另一条线（URL content 变化）立刻按新线拉 summary，不等下一轮轮询
  watch(currentThreadId, () => { void refreshSummary(); });

  return {
    data, summary, loading, error,
    refresh, refreshSummary, create, completeSource, focus, skip, archive, restore, remove, batch, reconcile,
  };
}
