import { normalizePlatform, platformLabel, platformsFor } from '~/constants/catalog';

export interface LibraryItem {
  /** sources.id（TEXT 主键）；素材库是当前工作台 sources 的视图，id 与 sources 行一致 */
  id: string;
  title: string;
  url: string;
  source: string;
  type?: string;
  author?: string;
  cover?: string;
  /** 原始封面直链：本地代理失败时的二级回退 */
  cover_source_url?: string;
  /** 对应 sources 行 id：有值说明这条素材能反查到原视频，预览可走视频情报 */
  source_id?: string;
  /** 是否有可播在线源：签名直链过期后不可播，只有上游稳定封面才可播 */
  video_ready?: boolean;
  /** 库内精选星标（后端 library_favorite；favorite 是旧字段兼容） */
  favorite: boolean;
  library_favorite?: boolean;
  /** 素材库成员开关：库内列表只回 saved=1 */
  saved?: boolean;
  saved_at?: string | null;
  saved_from?: string | null;
  createdAt: string;
  form?: string;
  kind?: string;
  platform?: string;
  author_info?: any;
  stats?: any;
  cover_asset?: any;
  image_count?: number;
  digest?: string | null;
  topics?: string[];
  completeness?: any;
  enrichable?: boolean;
  content?: any;
}

export type RangeFilter = 'all' | '7d' | '30d';
export type FavoriteFilter = 'all' | 'true' | 'false';
export interface LibraryFilters {
  sources: string[];
  favorite: FavoriteFilter;
  range: RangeFilter;
  types: string[];
}

/** 素材库来源选项由目录 library surface 派生，中文名不再写死。 */
export const sourceOptions = platformsFor('library').map((p) => ({ value: p.key, label: p.label }));

export const sourceLabel = (s: string) => {
  const key = normalizePlatform(s);
  return sourceOptions.find((o) => o.value === key)?.label ?? platformLabel(key) ?? '—';
};

const SOURCE_COLOR: Record<string, string> = {
  douyin: 'bg-rose-400', xiaohongshu: 'bg-red-400', wechat: 'bg-emerald-400',
  wechat_channels: 'bg-emerald-500', bilibili: 'bg-sky-400', kuaishou: 'bg-orange-400',
  weibo: 'bg-red-400', zhihu: 'bg-blue-500', youtube: 'bg-red-500', x: 'bg-foreground',
  other: 'bg-muted-foreground', saved: 'bg-muted-foreground',
};

export const sourceColor = (s: string) => SOURCE_COLOR[normalizePlatform(s)] ?? 'bg-muted-foreground';

/** 时间格式统一在 media/shared 里，这里只是保持原有导出名 */
export { formatTime } from '~/components/media/shared';

export interface SideTreeGroup {
  value: string;
  label: string;
  count: number;
}

export interface TimelineGroup {
  key: string;
  label: string;
  sublabel?: string;
  items: LibraryItem[];
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 是否精选：认后端 library_favorite，旧 favorite 字段兜底 */
export const isLibraryFavorite = (item: LibraryItem) => Boolean(item.library_favorite ?? item.favorite);

/** 分组时间：优先加入时间 saved_at（素材库按加入倒序），没有才退回创建时间 */
export const libraryItemTime = (item: LibraryItem) => item.saved_at || item.createdAt;

/** 按加入时间倒序分组：今天 / 昨天 / 近 7 天（按日） / 更早（按月）。 */
export const groupByTimeline = (items: LibraryItem[], now = new Date()): TimelineGroup[] => {
  const sorted = [...items].sort((a, b) => new Date(libraryItemTime(b)).getTime() - new Date(libraryItemTime(a)).getTime());
  const today = startOfDay(now);
  const groups: TimelineGroup[] = [];
  const byKey = new Map<string, TimelineGroup>();

  for (const item of sorted) {
    const date = new Date(libraryItemTime(item));
    // 时间无效的条目不能丢：归到「时间未知」，否则封面卡按时间分组会少卡片
    if (Number.isNaN(date.getTime())) {
      let unknown = byKey.get('unknown');
      if (!unknown) {
        unknown = { key: 'unknown', label: '时间未知', items: [] };
        byKey.set('unknown', unknown);
        groups.push(unknown);
      }
      unknown.items.push(item);
      continue;
    }
    const dayStart = startOfDay(date);
    const diffDays = Math.round((today - dayStart) / 86400000);

    let key: string;
    let label: string;
    let sublabel: string | undefined;
    if (diffDays <= 0) {
      key = 'today'; label = '今天';
    } else if (diffDays === 1) {
      key = 'yesterday'; label = '昨天';
    } else if (diffDays < 7) {
      key = `day-${dayStart}`;
      label = date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
    } else {
      key = `month-${date.getFullYear()}-${date.getMonth()}`;
      label = date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' });
      sublabel = '更早';
    }

    let group = byKey.get(key);
    if (!group) {
      group = { key, label, sublabel, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
};
