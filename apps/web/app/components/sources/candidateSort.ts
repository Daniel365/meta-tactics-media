/**
 * 系统推荐候选表格排序（纯函数，可单测）。
 * 默认保持后端系统推荐序；点表头 降序 → 升序 → 回推荐序。
 * 缺失值（null/undefined/NaN，粉丝数 0 视为未取到）升降都沉底，不假零参与比较；
 * 点赞 0 是真实值，正常参与。并列保持推荐序（稳定）。
 */
export type CandidateSortKey =
  | 'follower_count'
  | 'median_likes'
  | 'best_likes'
  | 'work_count'
  | 'low_fans_hits';
export type CandidateSortDir = 'desc' | 'asc';
export interface CandidateSortState { key: CandidateSortKey | null; dir: CandidateSortDir }

export const CANDIDATE_SORT_LABELS: Record<CandidateSortKey, string> = {
  follower_count: '粉丝数',
  median_likes: '中位表现（平台口径）',
  best_likes: '最高表现（平台口径）',
  work_count: '已采作品',
  low_fans_hits: '低粉爆款',
};

/** 点击表头三态循环：新列先降序，同列降→升→回默认推荐序 */
export function nextCandidateSort(state: CandidateSortState, key: CandidateSortKey): CandidateSortState {
  if (state.key !== key) return { key, dir: 'desc' };
  if (state.dir === 'desc') return { key, dir: 'asc' };
  return { key: null, dir: 'desc' };
}

const valueOf = (row: Record<string, unknown>, key: CandidateSortKey): number | null => {
  const v = row[key];
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  // 后端粉丝 pos() 口径：0/负数即未取到；其余列 0 是真实计数
  if (key === 'follower_count' && n <= 0) return null;
  return n;
};

export function sortCandidates<T extends Record<string, unknown>>(rows: T[], state: CandidateSortState): T[] {
  if (!state.key) return [...rows];
  const key = state.key;
  const sign = state.dir === 'desc' ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: valueOf(row, key) }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) return a.index - b.index;
      if (a.value === null) return 1; // 缺失沉底（升降都）
      if (b.value === null) return -1;
      if (a.value !== b.value) return sign * (a.value - b.value);
      return a.index - b.index;
    })
    .map((x) => x.row);
}
