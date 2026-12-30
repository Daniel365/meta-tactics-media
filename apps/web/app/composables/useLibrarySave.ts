/**
 * 素材库加入/移出（P0 统一口径）。
 * 素材库 = 你挑中的素材：saved 是唯一开关，加入/移出都是幂等设定（不是 toggle），
 * saved_from 记录这条是从哪个入口进来的。后端契约：
 *   POST /workspaces/:id/sources/:sid/save { saved, saved_from } → { saved, saved_at, saved_from }
 *   POST /workspaces/:id/sources/batch-save { ids, saved, saved_from } → { updated, saved }
 */
export type SavedFrom =
  | 'topic_card' | 'detail' | 'batch' | 'import' | 'intake'
  | 'article_parse' | 'migration' | 'write_action' | 'assistant';

export interface SavedChange {
  id: string;
  saved: boolean;
  saved_at: string | null;
  saved_from: string | null;
}

/** 把后端回的 saved 状态写回本地行对象，列表/详情共用同一份状态、不刷新 */
export const applySavedState = (item: any, change: Partial<SavedChange> & { saved: boolean }) => {
  if (!item) return;
  item.saved = change.saved;
  if ('saved_at' in change) item.saved_at = change.saved_at ?? null;
  if ('saved_from' in change) item.saved_from = change.saved_from ?? null;
};

/** 加入时间人话：今天加入 / 昨天加入 / x月x日加入；没有或无效不显假时间 */
export const savedAtLabel = (raw: unknown): string => {
  if (!raw) return '';
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) return '';
  const startOfDay = (v: Date) => new Date(v.getFullYear(), v.getMonth(), v.getDate()).getTime();
  const diffDays = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (diffDays <= 0) return '今天加入';
  if (diffDays === 1) return '昨天加入';
  const year = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : '';
  return `${year}${d.getMonth() + 1}月${d.getDate()}日加入`;
};

export function useLibrarySave() {
  const api = useApi();

  /** 幂等设定一条的加入状态；item 给了就同步写回本地行 */
  const setSaved = async (opts: {
    workspaceId: string;
    id: string;
    saved: boolean;
    saved_from: SavedFrom;
    item?: any;
  }): Promise<SavedChange> => {
    const res: any = await api.post(
      `/workspaces/${encodeURIComponent(opts.workspaceId)}/sources/${encodeURIComponent(opts.id)}/save`,
      { saved: opts.saved, saved_from: opts.saved_from },
    );
    const change: SavedChange = {
      id: String(opts.id),
      saved: Boolean(res?.saved ?? opts.saved),
      saved_at: res?.saved_at ?? (opts.saved ? new Date().toISOString() : null),
      saved_from: res?.saved_from ?? (opts.saved ? opts.saved_from : null),
    };
    applySavedState(opts.item, change);
    return change;
  };

  /** 批量幂等设定；返回后端 updated 条数（拿不到时退回传入条数） */
  const batchSetSaved = async (opts: {
    workspaceId: string;
    ids: string[];
    saved: boolean;
    saved_from: SavedFrom;
  }): Promise<number> => {
    const res: any = await api.post(
      `/workspaces/${encodeURIComponent(opts.workspaceId)}/sources/batch-save`,
      { ids: opts.ids, saved: opts.saved, saved_from: opts.saved_from },
    );
    const updated = Number(res?.updated);
    return Number.isFinite(updated) ? updated : opts.ids.length;
  };

  /**
   * 写动作自动加入明示：未加入先设定加入并 toast「已加入素材库」，再走原动作；
   * 已加入不重复 toast。加入失败只明示、不拦原动作（后端也会兜底自动加入）。
   * 返回 true = 本次新加入。
   */
  const ensureSavedForWrite = async (opts: {
    workspaceId?: string;
    item?: any;
    id?: string;
  }): Promise<boolean> => {
    const id = String(opts.id ?? opts.item?.source_id ?? opts.item?.id ?? '');
    if (!opts.workspaceId || !id || opts.item?.saved) return false;
    try {
      await setSaved({
        workspaceId: opts.workspaceId,
        id,
        saved: true,
        saved_from: 'write_action',
        item: opts.item,
      });
      notify('已加入素材库');
      return true;
    } catch (e: any) {
      notify(e?.message ?? '加入素材库失败，继续当前操作');
      return false;
    }
  };

  return { setSaved, batchSetSaved, ensureSavedForWrite };
}
