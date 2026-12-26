import { storeToRefs } from 'pinia';
import { usePipelinesStore } from '~/stores/pipelines';
import type { StageKey } from '~/types/pipeline';

/**
 * 统一流水线读 hook（薄封装）：状态与刷新全部收进全局 Pinia pipelines store，
 * 本文件只保留旧签名，调用方零改动。不要在这里再加定时器/事件订阅——
 * 全站一套对账在 store.start() 里，app.vue 单例启停。
 */
export function usePipeline(workspaceId: MaybeRef<string>) {
  const store = usePipelinesStore();
  const route = useRoute();
  const id = computed(() => unref(workspaceId));
  const { data, summary, loading, error } = storeToRefs(store);

  const ensure = () => {
    if (id.value && store.workspaceId !== id.value) store.start(id.value);
    const threadId = String(route.query.content ?? route.query.threadId ?? '');
    if (threadId && store.currentThreadId !== threadId) store.setCurrentThread(threadId);
  };
  // setup 内调用时挂载即对齐；事件处理函数里临时调用（顶栏新建）不挂 watcher，避免泄漏
  if (getCurrentInstance()) onMounted(ensure);
  else ensure();

  return {
    data, summary, loading, error,
    refresh: async () => { ensure(); await store.refreshPipeline(); },
    refreshSummary: async () => { ensure(); await store.refreshSummary(); },
    create: (title = '') => { ensure(); return store.createPipeline(title); },
    completeSource: (dto: { threadId?: string; sourceId?: string; title?: string }) => { ensure(); return store.completeSource(dto); },
    focus: (threadId: string) => { ensure(); return store.focusPipeline(threadId); },
    skip: (threadId: string, stage: StageKey) => { ensure(); return store.skipStage(threadId, stage); },
    archive: (threadId: string) => { ensure(); return store.archivePipeline(threadId); },
    restore: (threadId: string) => { ensure(); return store.restorePipeline(threadId); },
    remove: (threadId: string) => { ensure(); return store.removePipeline(threadId); },
    batch: (action: 'archive' | 'restore' | 'delete', threadIds: string[]) => { ensure(); return store.batchPipeline(action, threadIds); },
    reconcile: () => { ensure(); return store.reconcilePipeline(); },
  };
}
