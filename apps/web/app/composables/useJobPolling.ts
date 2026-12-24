import { useRealtimeStore } from '~/stores/realtime';

/**
 * 一稿多吃 / 成稿 / 封面等异步任务的统一等待封装（事件驱动）。
 * 原 400ms 轮询已删：订阅 socket job:updated，终态事件到达才重拉 job 详情；
 * 保留 60s 低频对账兜底断线漏推。总超时仍按 interval×maxAttempts 计算，
 * 调用方签名不变。
 */
export interface PollJobOptions<T = any> {
  /** 旧轮询间隔（ms），现仅用于推导总超时，默认 400 */
  interval?: number;
  /** 最大尝试次数（与 interval 一起推导总超时），默认 60 */
  maxAttempts?: number;
  /** 是否立即查一次（恢复等待时） */
  immediate?: boolean;
  onSuccess?: (job: T) => void | Promise<void>;
  onFailure?: (job: T) => void | Promise<void>;
  onTimeout?: () => void;
}

export const pollJob = async <T = any>(
  workspaceId: string,
  jobId: string,
  options: PollJobOptions<T> = {},
): Promise<T | null> => {
  const api = useApi();
  const interval = options.interval ?? 400;
  const maxAttempts = options.maxAttempts ?? 60;
  const deadline = Date.now() + Math.max(interval * maxAttempts, 60_000);

  const fetchJob = async (): Promise<T | null> => {
    try {
      return await api.get<T>(`/workspaces/${workspaceId}/jobs/${jobId}`);
    } catch {
      return null;
    }
  };
  const settle = async (job: T | null): Promise<{ done: boolean; job: T | null }> => {
    const status = (job as any)?.status;
    if (status === 'success') { await options.onSuccess?.(job as T); return { done: true, job }; }
    if (status === 'failed' || status === 'cancelled') { await options.onFailure?.(job as T); return { done: true, job }; }
    return { done: false, job: null };
  };

  if (options.immediate) {
    const r = await settle(await fetchJob());
    if (r.done) return r.job;
  }

  return await new Promise<T | null>((resolve) => {
    let finished = false;
    const realtime = useRealtimeStore();
    const finish = (job: T | null) => {
      if (finished) return;
      finished = true;
      off();
      offResync();
      clearInterval(reconcile);
      clearTimeout(timeout);
      resolve(job);
    };
    const check = async () => {
      const r = await settle(await fetchJob());
      if (r.done) finish(r.job);
    };
    const off = realtime.on('job:updated', (p: any) => {
      if (String(p?.jobId ?? '') === jobId) void check();
    });
    const offResync = realtime.onResync(() => { void check(); });
    // 60s 对账兜底（断线漏推时靠它收敛，不再 400ms 刷接口）
    const reconcile = setInterval(() => { void check(); }, 60_000);
    const timeout = setTimeout(() => {
      (options.onTimeout ?? (() => notify('生成超时，可在任务与成果里查看')))();
      finish(null);
    }, Math.max(0, deadline - Date.now()));
    // 订阅前任务可能已终态：先查一次防竞态
    void check();
  });
};

/** composable 形式：页面里 `const { pollJob } = useJobPolling()` 与直接 import pollJob 等价。 */
export const useJobPolling = () => ({ pollJob });
