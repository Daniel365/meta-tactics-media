import { usePipelinesStore, type WaitJobOptions } from '~/stores/pipelines';

/**
 * 异步任务统一等待（薄封装）：等待者登记在全局 pipelines store，
 * 切页卸载不再丢订阅；socket job:updated 唤醒 + store 60s 对账兜底。
 * 调用方签名不变（writing / repurpose 等）。
 */
export type PollJobOptions<T = any> = WaitJobOptions<T>;

export const pollJob = async <T = any>(
  workspaceId: string,
  jobId: string,
  options: PollJobOptions<T> = {},
): Promise<T | null> => usePipelinesStore().waitForJob<T>(workspaceId, jobId, options);

export const useJobPolling = () => ({ pollJob });
