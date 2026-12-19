/**
 * 进度中心的全局打开入口（方案 §5.5.7）。
 * ProgressCenter.vue 直接消费 pending 信号 + window 事件，不再靠 DOM 点击兜底。
 */
export const PROGRESS_CENTER_OPEN_EVENT = 'metadream:progress-center-open';

export const useProgressCenter = () => {
  const pending = useState<boolean>('progress-center-pending-open', () => false);

  const requestOpenProgressCenter = () => {
    pending.value = true;
    if (import.meta.client) window.dispatchEvent(new CustomEvent(PROGRESS_CENTER_OPEN_EVENT));
  };

  /** 触发打开：组件已消费 pending 信号；组件未挂载（窄屏收进菜单）时退化为任务页 */
  const openProgressCenter = () => {
    requestOpenProgressCenter();
    if (!import.meta.client) return;
    // 让组件一个 tick 内响应 pending；若没有组件消费，跳 /tasks
    setTimeout(() => {
      if (pending.value) void navigateTo('/tasks');
    }, 50);
  };

  return { pending, requestOpenProgressCenter, openProgressCenter };
};
