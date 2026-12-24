import { useRealtimeStore } from '~/stores/realtime';

/**
 * 提取全文的全局任务跟踪。
 *
 * 为什么必须放在全局（useState）而不是页面里：
 * 原来 /sources 页用 `void pollExtract(...)` 轮询，循环绑在组件的闭包里。
 * 用户点完「提取全文」就切去成稿页，组件卸载 → 循环跟着消失，
 * 但后端 job 还在跑。等转写完再回到选题页，页面既不知道有这条任务、
 * 也不会主动去查，结果只能靠下一次手动刷新列表才出现。
 *
 * 这里把「哪些素材在提取中 / 每个素材的最新结果 / 失败原因」提到 useState，
 * 轮询也在这里跑（不依赖任何组件存活）。页面只读这些状态、只负责渲染。
 * 页面重新挂载时调用 `resume()` 向后端要一次运行中的任务列表，
 * 把刷新期间漏掉的（浏览器关掉、切页面）重新接上。
 */

/** 一条提取任务的前端视图：够渲染进度和结果，不存 job 的完整 payload */
export interface ExtractTask {
  /** sources.id */
  sourceId: string;
  /** jobs.id，轮询用 */
  jobId: string;
  title: string;
  status: 'running' | 'success' | 'failed' | 'partial';
  /** 开始时间（ms），用来算已用秒数 */
  startedAt: number;
  /** 完成时的全文；降级交付时这里放的是文案信息 */
  fulltext?: string;
  /** 失败原因 / 降级说明。与 fulltext 分开存：正文里不该混说明文字 */
  error?: string;
  /** 本次是否只拿到文案信息（未取到视频直链） */
  partial?: boolean;
  chars?: number;
}

// 事件驱动为主：job:updated 触发 tick；此处 60s 仅对账兜底（原 3s 轮询已删）
const POLL_INTERVAL = 60_000;

/** jobId -> 立即检查回调（socket 事件到达时触发，模块级单例订阅） */
const jobCheckers = new Map<string, () => void>();
let subscribed = false;
function ensureSubscribed() {
  if (subscribed || import.meta.server) return;
  subscribed = true;
  const realtime = useRealtimeStore();
  realtime.on('job:updated', (p: any) => { jobCheckers.get(String(p?.jobId ?? ''))?.(); });
  realtime.onResync(() => { for (const fn of jobCheckers.values()) fn(); });
}
/** 30 分钟：与后端 intake 的转写上限一致，超过就判超时 */
const MAX_POLL_MS = 30 * 60_000;

/** 判定是不是真正的转写正文；「文案兜底」带「原链接：」且很短，不算 */
export const isRealFulltext = (text: unknown): boolean => {
  const t = String(text ?? '').trim();
  return t.length > 40 && !(t.includes('原链接：') && t.length < 2000);
};

export const useExtractJobs = () => {
  /**
   * 全部提取任务，按 sourceId 索引。
   * 用 useState 而不是模块级 ref：SSR 与水合场景下模块级状态会在服务端和客户端各存一份。
   */
  const tasks = useState<Record<string, ExtractTask>>('extract-tasks', () => ({}));
  /** 已在跑的轮询定时器；不放进响应式状态，它只用来去重 */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 正在轮询中的 sourceId，防止 resume() 与用户点击重复开轮询 */
  const inflight = new Set<string>();

  const api = useApi();

  const stop = (sourceId: string) => {
    const jobId = tasks.value[sourceId]?.jobId;
    if (jobId) jobCheckers.delete(jobId);
    const t = timers.get(sourceId);
    if (t) {
      clearTimeout(t);
      timers.delete(sourceId);
    }
    inflight.delete(sourceId);
  };

  /**
   * 拉一次 job 状态，终态就落库并停表。
   * 用递归 setTimeout 而不是 for 循环：这样每次都能在 `stop()` 后立刻退出，
   * 也不会因为 `await` 挂在循环里导致页面卸载后仍持有闭包。
   */
  const tick = async (workspaceId: string, sourceId: string) => {
    const task = tasks.value[sourceId];
    if (!task) { stop(sourceId); return; }
    if (Date.now() - task.startedAt > MAX_POLL_MS) {
      tasks.value[sourceId] = { ...task, status: 'failed', error: '转写超时，可以重新提取' };
      stop(sourceId);
      return;
    }
    try {
      const job: any = await api.get(`/workspaces/${workspaceId}/jobs/${task.jobId}`);
      const status = job?.status;
      if (status === 'success') {
        const text = String(job?.result?.fulltext ?? '');
        const partial = Boolean(job?.result?.partial);
        const reason = String(job?.result?.reason ?? '');
        tasks.value[sourceId] = {
          ...task,
          status: partial ? 'partial' : 'success',
          fulltext: text,
          chars: text.length,
          partial,
          error: partial ? (reason || '没有取到视频直链，已提取文案信息（非完整口播）') : undefined,
        };
        stop(sourceId);
        notify(partial ? '没有取到视频直链，已提取文案信息' : `${task.title.slice(0, 12)}：转写完成，共 ${text.length} 字`);
        return;
      }
      if (status === 'failed' || status === 'cancelled') {
        tasks.value[sourceId] = { ...task, status: 'failed', error: String(job?.error ?? '转写失败，可以重新提取') };
        stop(sourceId);
        notify(`${task.title.slice(0, 12)}：${job?.error ?? '转写失败'}`);
        return;
      }
    } catch {
      /* 网络抖动：下一轮继续，不判失败 */
    }
    timers.set(sourceId, setTimeout(() => void tick(workspaceId, sourceId), POLL_INTERVAL));
  };

  /** 登记一条新任务并开始轮询 */
  const track = (workspaceId: string, input: { sourceId: string; jobId: string; title: string }) => {
    if (inflight.has(input.sourceId)) return;
    inflight.add(input.sourceId);
    tasks.value[input.sourceId] = {
      sourceId: input.sourceId,
      jobId: input.jobId,
      title: input.title,
      status: 'running',
      startedAt: Date.now(),
    };
    ensureSubscribed();
    jobCheckers.set(input.jobId, () => { void tick(workspaceId, input.sourceId); });
    timers.set(input.sourceId, setTimeout(() => void tick(workspaceId, input.sourceId), POLL_INTERVAL));
  };

  /**
   * 进页面时恢复：把后端仍在跑、前端却没有跟踪的任务接上。
   *
   * 这一步是「切页丢失」的另一半：光把轮询放全局还不够——
   * 浏览器刷新、或者任务是在别的设备上发起的，前端根本没有这条记录，
   * 只有向后端要一次 running 列表才接得回来。
   */
  const resume = async (workspaceId: string) => {
    try {
      const list: any[] = (await api.get(`/workspaces/${workspaceId}/jobs`)) ?? [];
      const running = list.filter((j) => j?.status === 'running' || j?.status === 'queued');
      for (const job of running) {
        const sourceId = String(job?.payload?.source_id ?? '');
        // 只接管「提取全文」这一类；别的任务（改写、生图）由各自页面负责
        if (!sourceId || job.type !== 'transcription') continue;
        if (inflight.has(sourceId)) continue;
        const created = job.created_at ? new Date(job.created_at).getTime() : Date.now();
        inflight.add(sourceId);
        tasks.value[sourceId] = {
          sourceId,
          jobId: String(job.id),
          title: String(job.label ?? '').replace(/^提取全文 · /, '') || '提取全文',
          status: 'running',
          startedAt: Number.isFinite(created) ? created : Date.now(),
        };
        ensureSubscribed();
        jobCheckers.set(String(job.id), () => { void tick(workspaceId, sourceId); });
        timers.set(sourceId, setTimeout(() => void tick(workspaceId, sourceId), POLL_INTERVAL));
      }
      return running.length;
    } catch {
      return 0;
    }
  };

  const isRunning = (sourceId: string) => tasks.value[sourceId]?.status === 'running';
  const taskOf = (sourceId: string) => tasks.value[sourceId] ?? null;
  /** 已用秒数：抽屉里显示「已用 N 秒」，让人看得见它在动 */
  const elapsedOf = (sourceId: string) => {
    const t = tasks.value[sourceId];
    if (!t || t.status !== 'running') return 0;
    return Math.max(0, Math.floor((Date.now() - t.startedAt) / 1000));
  };

  return { tasks, track, resume, stop, isRunning, taskOf, elapsedOf };
};
