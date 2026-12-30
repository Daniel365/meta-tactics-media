import type { Ref } from 'vue';
// 相对导入：让 tests/sources-filter.spec.ts 能在 Nuxt 外直接跑归一化回归
import { SOURCE_TAXONOMY, matchTaxonomy, taxonomyLabel } from '../components/sources/sourceTaxonomy';
import { PLATFORMS, normalizePlatform } from '../constants/catalog';

/**
 * sources 页的平铺筛选状态。
 * 「选题 / 内容来源 / 类型」三类从分类树迁入筛选抽屉，和平台、时间、排序共用同一份 state，
 * 空数组代表「全部」。
 */
export interface SourcesFilterState {
  platforms: string[];
  /** 选题：热门工具 / 小白AI入门 / … */
  topics: string[];
  /** 内容来源：博主内容 / 官方资讯 */
  contents: string[];
  /** 类型：具体作品 / 图文 / 热点线索 / 低粉爆款 / 上升热点 */
  kinds: string[];
  /** 精确形态：card_note / rich_article / short_video / hotspot（热点分析图9下钻） */
  forms: string[];
  keyword: string;
  /** 兼容副驾旧参数（低粉/上升/热搜），不作为主 UI */
  angle: string;
  source: string;
  kind: string;
  days: string;
  sort: 'heat' | 'ratio' | 'new';
  /** 采集规则（原 Dialog 内容，改为平铺展开） */
  keywords: string;
  limit: number;
}

/** 选项从统一 catalog 派生（sources 业务面），保留 saved 虚拟筛选项 */
export const SOURCE_PLATFORMS = PLATFORMS.filter((p) =>
  p.surfaces?.includes('sources') || p.key === 'saved',
).map((p) => ({ key: p.key, label: p.shortLabel }));

export const ANGLE_OPTIONS = ['全部', '低粉爆款', '上升热点', '今日热搜'] as const;
export const SOURCE_OPTIONS = ['全部', '已采榜单', '已加入素材库'] as const;
export const KIND_OPTIONS = ['全部', '视频', '图文'] as const;
export const DAYS_OPTIONS = ['全部', '近 24 小时', '近 7 天', '近 30 天'] as const;

/** 精确形态选项（与后端 FORM_META / 统一内容模型 form 同口径） */
export const FORM_OPTIONS = [
  { key: 'card_note', label: '图文笔记' },
  { key: 'rich_article', label: '富文本长文' },
  { key: 'short_video', label: '短视频' },
  { key: 'hotspot', label: '热点线索' },
] as const;

/** 抽屉里的三组分类 chips（顺序即产品要求：选题 → 内容来源 → 类型） */
export const FACET_GROUPS = SOURCE_TAXONOMY.map((g) => ({
  key: g.key,
  label: g.label,
  allLabel: g.allLabel,
  items: g.items.map((i) => ({ key: i.key, label: i.label, hint: i.hint })),
}));

export const createSourcesFilters = (): SourcesFilterState => ({
  platforms: [],
  topics: [],
  contents: [],
  kinds: [],
  forms: [],
  keyword: '',
  angle: '全部',
  source: '全部',
  kind: '全部',
  days: '全部',
  sort: 'new', // 默认最新发布在前（2026-12-28 定版）
  keywords: 'AI 写作, 自媒体',
  limit: 10,
});

const normalized = (v: unknown) => String(v ?? '').toLowerCase();

/** Copilot 注入的 setFilter 参数；字段名与服务端 tool schema 一致。 */
export interface SourcesFilterBridgeParams {
  platforms?: string[] | string;
  keyword?: string;
  days?: string;
  angle?: string;
  sort?: string;
  topics?: string[] | string;
  contents?: string[] | string;
  kinds?: string[] | string;
  forms?: string[] | string;
}

type SourcesFilterBridge = (params: SourcesFilterBridgeParams) => void;
let sourcesFilterBridge: SourcesFilterBridge | null = null;

/** sources.vue 在 setup 内注册；copilot 在 setup 外也能安全调用。 */
export function registerSourcesFilterBridge(bridge: SourcesFilterBridge | null) {
  sourcesFilterBridge = bridge;
}
export function unregisterSourcesFilterBridge(bridge?: SourcesFilterBridge) {
  if (!bridge || sourcesFilterBridge === bridge) sourcesFilterBridge = null;
}
export function applySourcesFilterFromCopilot(params: SourcesFilterBridgeParams): boolean {
  if (!sourcesFilterBridge) return false;
  sourcesFilterBridge(params);
  return true;
}

const asList = (v: unknown) =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[,，\s]+/).filter(Boolean) : [];
const pickFacet = (groupKey: 'topic' | 'source' | 'kind', values: unknown) => {
  const group = SOURCE_TAXONOMY.find((g) => g.key === groupKey);
  if (!group) return [];
  return asList(values)
    .map((v) => group.items.find((i) => i.key === v || i.label === v)?.key ?? '')
    .filter(Boolean);
};

/**
 * 把 Copilot 的结构化参数归一化为 SourcesFilterState。
 * 兼容中文平台别名 / 中文时间别名 / sort 别名；未知值忽略，不破坏现有 UI。
 */
export function normalizeSourcesFilterPatch(params: SourcesFilterBridgeParams): Partial<SourcesFilterState> {
  const patch: Partial<SourcesFilterState> = {};
  const rawPlatforms = Array.isArray(params.platforms)
    ? params.platforms
    : typeof params.platforms === 'string'
      ? params.platforms.split(/[,，\s]+/)
      : [];
  // 别名归一统一走 catalog 的 normalizePlatform（xhs/红书/视频号等别名由目录维护）
  // 空串代表「不带平台下钻」，必须先剔除：normalizePlatform('') 会归一成未知平台 other，多出「其他」chip 且筛出 0 条
  const platforms = Array.from(new Set(
    rawPlatforms
      .map((p) => String(p ?? '').trim())
      .filter(Boolean)
      .map((p) => normalizePlatform(p))
      .filter((key) => SOURCE_PLATFORMS.some((o) => o.key === key)),
  ));
  if (platforms.length) patch.platforms = platforms;

  const topics = pickFacet('topic', params.topics);
  if (topics.length) patch.topics = topics;
  const contents = pickFacet('source', params.contents);
  if (contents.length) patch.contents = contents;
  const kinds = pickFacet('kind', params.kinds);
  if (kinds.length) patch.kinds = kinds;
  const forms = Array.from(new Set(
    asList(params.forms)
      .map((v) => FORM_OPTIONS.find((o) => o.key === v || o.label === v)?.key ?? '')
      .filter(Boolean),
  ));
  if (forms.length) patch.forms = forms;

  if (typeof params.keyword === 'string') patch.keyword = params.keyword.trim();

  if (typeof params.days === 'string') {
    const d = params.days.trim();
    if ((DAYS_OPTIONS as readonly string[]).includes(d)) patch.days = d;
    else if (/最近|近期|近一周|7/.test(d)) patch.days = '近 7 天';
    else if (/今天|今日|24/.test(d)) patch.days = '近 24 小时';
    else if (/30/.test(d)) patch.days = '近 30 天';
    else if (/全部|所有/.test(d)) patch.days = '全部';
  }

  // 旧参数 angle：低粉/上升/热搜 直接落到「类型」分类，抽屉里能看到同一条 chip
  if (typeof params.angle === 'string') {
    const a = params.angle.trim();
    const mapped = pickFacet('kind', [a]);
    if (mapped.length) patch.kinds = Array.from(new Set([...(patch.kinds ?? []), ...mapped]));
    else if (/全部|所有/.test(a)) patch.angle = '全部';
  }

  if (typeof params.sort === 'string') {
    const s = params.sort.trim().toLowerCase();
    if (s === 'heat' || s === 'ratio' || s === 'new') patch.sort = s;
    else if (/热|热度/.test(s)) patch.sort = 'heat';
    else if (/比|爆款比/.test(s)) patch.sort = 'ratio';
    else if (/新|最新/.test(s)) patch.sort = 'new';
  }

  return patch;
}

/** 一条可单独移除的已选条件 */
export interface SourcesChip {
  id: string;
  label: string;
  group: 'platforms' | 'topics' | 'contents' | 'kinds' | 'forms' | 'days' | 'keyword' | 'angle' | 'source' | 'kind';
  value?: string;
}

/**
 * sources 页的平铺筛选状态；平台为多选，空数组代表「全部」。
 */
export function useSourcesFilter(items: Ref<any[]>) {
  const filters = ref<SourcesFilterState>(createSourcesFilters());

  const platformLabel = (key: string) =>
    key === 'all' ? '全部' : SOURCE_PLATFORMS.find((p) => p.key === key)?.label ?? key;

  const countByPlatform = (key: string) =>
    key === 'saved'
      ? items.value.filter((i) => i.saved).length
      : items.value.filter((i) => i.platform === key).length;

  const countByTaxonomy = (groupKey: 'topic' | 'source' | 'kind', itemKey: string) =>
    items.value.filter((i) => matchTaxonomy(i, groupKey, itemKey)).length;

  const filtered = computed(() => {
    const f = filters.value;
    let list = [...items.value];

    if (f.platforms.length) {
      list = list.filter((i) => f.platforms.some((p) => (p === 'saved' ? !!i.saved : i.platform === p)));
    }

    // 三组分类：组内 OR、组间 AND
    if (f.topics.length) list = list.filter((i) => f.topics.some((k) => matchTaxonomy(i, 'topic', k)));
    if (f.contents.length) list = list.filter((i) => f.contents.some((k) => matchTaxonomy(i, 'source', k)));
    if (f.kinds.length) list = list.filter((i) => f.kinds.some((k) => matchTaxonomy(i, 'kind', k)));
    if (f.forms.length) list = list.filter((i) => f.forms.includes(i.form ?? i.content?.form));

    // 低粉爆款以后端判定为准（门槛来自工作台规则，缺数据不判）。
    // 原来这里自己算了一遍 `fans < 10000 && likes >= fans`，漏了 fans > 0 与点赞门槛，
    // 结果没粉丝数据的素材会被当成低粉爆款，和后端卡片角标对不上。
    if (f.angle === '低粉爆款') list = list.filter((i) => i.low_fans || i.selection_eligibility?.low_fans);
    else if (f.angle === '上升热点') list = list.filter((i) => i.kind === 'hot' || Number(i.growth) > 0);
    else if (f.angle === '今日热搜') list = list.filter((i) => i.kind === 'hot' || i.today_hot || Boolean(i.is_today));

    // 旧文案「我的收藏」兼容：副驾/旧链接可能还传旧值，口径同已加入素材库
    if (f.source === '已加入素材库' || f.source === '我的收藏') list = list.filter((i) => i.saved);
    else if (f.source === '已采榜单') list = list.filter((i) => !i.saved && !i.imported);

    if (f.kind === '视频') list = list.filter((i) => i.kind !== 'image');
    else if (f.kind === '图文') list = list.filter((i) => i.kind === 'image');

    // 与热点分析页同口径：按 published_at 精确切窗，发布时间缺失不丢弃（单列计数、不冒充），下钻条数才对得上图上数字
    const withinDays = (days: number) => (i: any) => {
      const t = new Date(i.published_at ?? '').getTime();
      return !Number.isFinite(t) || t >= Date.now() - days * 864e5;
    };
    if (f.days === '近 24 小时') list = list.filter(withinDays(1));
    else if (f.days === '近 7 天') list = list.filter(withinDays(7));
    else if (f.days === '近 30 天') list = list.filter(withinDays(30));

    const q = normalized(f.keyword).trim();
    if (q) {
      list = list.filter((i) => {
        const history = Array.isArray(i.keywords) ? i.keywords.join(' ') : (i.history ?? '');
        return normalized(`${i.title ?? ''} ${i.author ?? ''} ${i.fulltext ?? ''} ${history}`).includes(q);
      });
    }

    // 排序口径跟着真实数据走：
    //  - heat  只按点赞（原来把折算出来的评论数也加了进去，数字本身就不真）
    //  - ratio 用后端算好的赞粉比；缺粉丝数的一律排在最后，
    //          不再用 Math.max(1, fans) 把「没有粉丝数据」当成粉丝数 1 顶到榜首
    if (f.sort === 'heat') list.sort((a, b) => (b.metrics?.likes ?? b.likes ?? 0) - (a.metrics?.likes ?? a.likes ?? 0));
    else if (f.sort === 'ratio') list.sort((a, b) => {
      const ra = a.data_analysis?.ratio ?? (a.likes != null && a.fans ? a.likes / a.fans : null);
      const rb = b.data_analysis?.ratio ?? (b.likes != null && b.fans ? b.likes / b.fans : null);
      if (ra === null && rb === null) return 0;
      if (ra === null) return 1;
      if (rb === null) return -1;
      return rb - ra;
    });
    else list.sort((a, b) => {
      // 最新发布在前：按 published_at 精确排（hours 是取整小时，同小时内会乱序）
      const ts = (v: any) => { const t = new Date(v ?? '').getTime(); return Number.isFinite(t) ? t : -Infinity; };
      return ts(b.published_at) - ts(a.published_at) || ts(b.created_at) - ts(a.created_at);
    });

    return list;
  });

  /** 已选条件：每一项都能单项移除，避免只能「清除全部」 */
  const activeChips = computed<SourcesChip[]>(() => {
    const f = filters.value;
    const out: SourcesChip[] = [];
    for (const p of f.platforms) {
      if (p === 'saved') out.push({ id: `platform:saved`, label: '已加入素材库', group: 'platforms', value: p });
      else out.push({ id: `platform:${p}`, label: platformLabel(p), group: 'platforms', value: p });
    }
    for (const k of f.topics) out.push({ id: `topic:${k}`, label: taxonomyLabel('topic', k), group: 'topics', value: k });
    for (const k of f.contents) out.push({ id: `content:${k}`, label: taxonomyLabel('source', k), group: 'contents', value: k });
    for (const k of f.kinds) out.push({ id: `kind:${k}`, label: taxonomyLabel('kind', k), group: 'kinds', value: k });
    for (const k of f.forms) out.push({ id: `form:${k}`, label: FORM_OPTIONS.find((o) => o.key === k)?.label ?? k, group: 'forms', value: k });
    if (f.angle !== '全部') out.push({ id: `angle:${f.angle}`, label: f.angle, group: 'angle', value: f.angle });
    if (f.source !== '全部') out.push({ id: `source:${f.source}`, label: f.source === '我的收藏' ? '已加入素材库' : f.source, group: 'source', value: f.source });
    if (f.kind !== '全部') out.push({ id: `type:${f.kind}`, label: f.kind, group: 'kind', value: f.kind });
    if (f.days !== '全部') out.push({ id: `days:${f.days}`, label: f.days, group: 'days', value: f.days });
    const q = f.keyword.trim();
    if (q) out.push({ id: `keyword`, label: `“${q}”`, group: 'keyword', value: q });
    return out;
  });

  const activeFilters = computed(() => activeChips.value.map((c) => c.label));
  const activeCount = computed(() => activeFilters.value.length);

  const removeChip = (chip: SourcesChip) => {
    const f = filters.value;
    if (chip.group === 'keyword') f.keyword = '';
    else if (chip.group === 'days') f.days = '全部';
    else if (chip.group === 'angle') f.angle = '全部';
    else if (chip.group === 'source') f.source = '全部';
    else if (chip.group === 'kind') f.kind = '全部';
    else if (chip.value) f[chip.group] = (f[chip.group] as string[]).filter((v) => v !== chip.value);
  };

  const reset = () => { filters.value = createSourcesFilters(); };

  return {
    filters,
    filtered,
    activeFilters,
    activeChips,
    activeCount,
    platformLabel,
    countByPlatform,
    countByTaxonomy,
    removeChip,
    reset,
  };
}
