/**
 * 监控博主表格排序（纯函数，可单测）。
 * 默认序：未读新作优先 → 最近发布倒序；点表头 降序→升序→回默认序。
 * 缺失值（null）升降都沉底，不假零。快捷排序是人话预设，落到同一套比较器。
 */
export type MonitorSortKey =
  | 'follower_count'
  | 'median_performance'
  | 'best_performance'
  | 'work_count'
  | 'outlier_count'
  | 'max_multiplier'
  | 'last_effective_at';
export type MonitorSortDir = 'desc' | 'asc';
export interface MonitorSortState { key: MonitorSortKey | null; dir: MonitorSortDir }

export const MONITOR_SORT_LABELS: Record<MonitorSortKey, string> = {
  follower_count: '粉丝数',
  median_performance: '中位表现（平台口径）',
  best_performance: '最高表现（平台口径）',
  work_count: '已采作品',
  outlier_count: '爆款',
  max_multiplier: '最高倍数',
  last_effective_at: '最近发布',
};

export function nextMonitorSort(state: MonitorSortState, key: MonitorSortKey): MonitorSortState {
  if (state.key !== key) return { key, dir: 'desc' };
  if (state.dir === 'desc') return { key, dir: 'asc' };
  return { key: null, dir: 'desc' };
}

const valueOf = (row: Record<string, any>, key: MonitorSortKey): number | null => {
  const v = row[key];
  if (v === null || v === undefined || v === '') return null;
  if (key === 'last_effective_at') {
    const t = new Date(String(v)).getTime();
    return Number.isFinite(t) ? t : null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (key === 'follower_count' && n <= 0) return null;
  return n;
};

/** 未读新作：最近有效时间在 7 天内且晚于上次查看标记（无标记按新作算，稀疏期不误报太多） */
export const isUnreadNew = (row: Record<string, any>, seenAt: string | null, nowMs = Date.now()): boolean => {
  const at = row.last_effective_at;
  if (!at) return false;
  const t = new Date(String(at)).getTime();
  if (!Number.isFinite(t) || nowMs - t > 7 * 864e5) return false;
  if (!seenAt) return true;
  return t > new Date(seenAt).getTime();
};

export function sortMonitors<T extends Record<string, any>>(
  rows: T[],
  state: MonitorSortState,
  seenAt: string | null = null,
): T[] {
  const indexed = rows.map((row, index) => ({ row, index }));
  if (!state.key) {
    return indexed.sort((a, b) => {
      const ua = isUnreadNew(a.row, seenAt) ? 1 : 0;
      const ub = isUnreadNew(b.row, seenAt) ? 1 : 0;
      if (ua !== ub) return ub - ua;
      const ta = valueOf(a.row, 'last_effective_at');
      const tb = valueOf(b.row, 'last_effective_at');
      if (ta === null && tb === null) return a.index - b.index;
      if (ta === null) return 1;
      if (tb === null) return -1;
      return tb - ta || a.index - b.index;
    }).map((x) => x.row);
  }
  const key = state.key;
  const sign = state.dir === 'desc' ? -1 : 1;
  return indexed
    .map((x) => ({ ...x, value: valueOf(x.row, key) }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) return a.index - b.index;
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      if (a.value !== b.value) return sign * (a.value - b.value);
      return a.index - b.index;
    })
    .map((x) => x.row);
}

export type MonitorQuickSort = 'recent' | 'outliers' | 'performance' | 'followers' | 'needs_sync';
export const MONITOR_QUICK_SORTS: Array<{ key: MonitorQuickSort; label: string }> = [
  { key: 'recent', label: '最近更新' },
  { key: 'outliers', label: '爆款优先' },
  { key: 'performance', label: '表现最高' },
  { key: 'followers', label: '粉丝最多' },
  { key: 'needs_sync', label: '待补采' },
];

export function quickSortMonitors<T extends Record<string, any>>(rows: T[], quick: MonitorQuickSort): T[] {
  if (quick === 'recent') return sortMonitors(rows, { key: 'last_effective_at', dir: 'desc' });
  if (quick === 'performance') return sortMonitors(rows, { key: 'median_performance', dir: 'desc' });
  if (quick === 'followers') return sortMonitors(rows, { key: 'follower_count', dir: 'desc' });
  if (quick === 'outliers') {
    return [...rows].sort((a, b) =>
      ((b.max_multiplier ?? -1) - (a.max_multiplier ?? -1))
      || ((b.outlier_count ?? 0) - (a.outlier_count ?? 0)));
  }
  // 待补采：无作品/基线不足/同步失败/不支持同步排前面，完整度低优先
  const need = (r: Record<string, any>) =>
    (r.last_error ? 4 : 0)
    + ((r.work_count ?? 0) === 0 ? 3 : 0)
    + (r.baseline_ready ? 0 : 2)
    + (r.sync_supported === false ? 1 : 0)
    + (r.completeness_pct === null || r.completeness_pct === undefined ? 1 : (100 - r.completeness_pct) / 100);
  return [...rows].sort((a, b) => need(b) - need(a));
}
