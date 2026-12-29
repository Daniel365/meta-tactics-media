/**
 * 监控博主统一账号聚合（P0 最强分析地基）。
 * 01 候选 / 赛道下钻 / 02 列表 / 详情 / 快照共用同一套：
 * - 作品匹配后统一成 WorkRow，平台原生指标：公众号=阅读，其余=点赞（播放取不到不冒充）
 * - 缺失保持 null，永不假零；中位/最高只算有指标的样本
 * - 爆款倍数按 平台+形态 分开：作品原生指标 / 此前同形态最近 30 条中位数，
 *   至少 8 条基线才出正式倍数，绝对下限防小基数误报，累计口径明示
 * 纯函数，无服务依赖，可单测。
 */
export const DAY_MS = 864e5;

export interface WorkRow {
  work_key: string;
  source_kind: 'video_intel' | 'sources';
  row_id: string;
  platform: string;
  form: string;
  title: string;
  url: string;
  cover_url: string | null;
  likes: number | null;
  reads: number | null;
  comments: number | null;
  collects: number | null;
  shares: number | null;
  plays: number | null;
  follower_count: number | null;
  topics: string[];
  published_at: string | null;
  fetched_at: string | null;
  duration_s: number | null;
  video_url: string | null;
  body_excerpt: string | null;
  author_avatar_url?: string | null;
}

export const numOrNull = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
export const posOrNull = (v: any): number | null => {
  const n = numOrNull(v);
  return n !== null && n > 0 ? n : null;
};

export const metricNameOf = (platform: string): 'reads' | 'likes' =>
  platform === 'wechat' ? 'reads' : 'likes';
export const metricLabelOf = (platform: string): string =>
  platform === 'wechat' ? '阅读' : '点赞';

export const nativeMetric = (w: Pick<WorkRow, 'platform' | 'likes' | 'reads'>): number | null =>
  w.platform === 'wechat' ? w.reads : w.likes;

/** 有效时间：发布时间优先，没有才用采集观测时间（口径随行标注，不冒充） */
export const effectiveAt = (w: Pick<WorkRow, 'published_at' | 'fetched_at'>): string | null =>
  w.published_at || w.fetched_at || null;
export const timeBasisOf = (w: Pick<WorkRow, 'published_at' | 'fetched_at'>): 'published_at' | 'fetched_at' | 'missing' =>
  w.published_at ? 'published_at' : w.fetched_at ? 'fetched_at' : 'missing';

export const medianOf = (nums: number[]): number | null => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** 爆款绝对下限（常量配置，后台可调项的默认值；防「平时 10 阅读这次 100」误报 10x） */
export const OUTLIER_FLOORS: Record<string, number> = {
  douyin: 500,
  xiaohongshu: 100,
  wechat: 1000,
};
export const BASELINE_MIN = 8;
export const BASELINE_WINDOW = 30;

export type OutlierLevel = 'watch' | 'notable' | 'hit' | 'strong' | null;
export const outlierLevelOf = (multiplier: number | null): OutlierLevel => {
  if (multiplier === null) return null;
  if (multiplier >= 5) return 'strong';
  if (multiplier >= 3) return 'hit';
  if (multiplier >= 2) return 'notable';
  if (multiplier >= 1.5) return 'watch';
  return null;
};
export const OUTLIER_LEVEL_LABEL: Record<string, string> = {
  watch: '值得关注', notable: '明显跑出', hit: '爆款', strong: '强爆款',
};

export interface WorkWithMultiplier extends WorkRow {
  metric_name: 'reads' | 'likes';
  metric_value: number | null;
  effective_at: string | null;
  time_basis: 'published_at' | 'fetched_at' | 'missing';
  multiplier: number | null;
  baseline_median: number | null;
  baseline_sample: number;
  outlier_level: OutlierLevel;
  multiplier_note: string;
}

/**
 * 给每条作品算爆款倍数：基线 = 此前（有效时间更早）同平台+同形态最近 30 条
 * 有指标作品的中位数；不足 8 条 multiplier=null 并报积累进度。
 * 同一时刻的作品互不进基线（按时间分组推进），避免自己算自己。
 */
export function withMultipliers(works: WorkRow[], floors: Record<string, number> = OUTLIER_FLOORS): WorkWithMultiplier[] {
  const sorted = [...works].sort((a, b) =>
    String(effectiveAt(a) ?? '').localeCompare(String(effectiveAt(b) ?? '')));
  const history = new Map<string, number[]>(); // platform|form -> 此前指标（时间序）
  const out: WorkWithMultiplier[] = [];
  let i = 0;
  while (i < sorted.length) {
    const at = effectiveAt(sorted[i]) ?? '';
    let j = i;
    while (j < sorted.length && (effectiveAt(sorted[j]) ?? '') === at) j += 1;
    const batch = sorted.slice(i, j);
    for (const w of batch) {
      const metric = nativeMetric(w);
      const key = `${w.platform}|${w.form}`;
      const prior = (history.get(key) ?? []).slice(-BASELINE_WINDOW);
      const baselineMedian = prior.length >= BASELINE_MIN ? medianOf(prior) : null;
      const floor = floors[w.platform] ?? 100;
      let multiplier: number | null = null;
      let note: string;
      if (metric === null) {
        note = `${metricLabelOf(w.platform)}未取到，不算倍数`;
      } else if (prior.length < BASELINE_MIN) {
        note = `基线积累中（${prior.length}/${BASELINE_MIN}），满 ${BASELINE_MIN} 条同形态作品开始算倍数`;
      } else if (!baselineMedian || baselineMedian <= 0) {
        note = '基线中位为 0，不算倍数（防除零误报）';
      } else if (metric < floor) {
        note = `未达绝对下限 ${floor} ${metricLabelOf(w.platform)}，不报倍数（防小基数误报）`;
      } else {
        multiplier = Math.round((metric / baselineMedian) * 100) / 100;
        note = `累计口径：${metric} ${metricLabelOf(w.platform)} ÷ 此前同形态 ${prior.length} 条中位 ${baselineMedian}`;
      }
      out.push({
        ...w,
        metric_name: metricNameOf(w.platform),
        metric_value: metric,
        effective_at: effectiveAt(w),
        time_basis: timeBasisOf(w),
        multiplier,
        baseline_median: baselineMedian,
        baseline_sample: prior.length,
        outlier_level: outlierLevelOf(multiplier),
        multiplier_note: note,
      });
    }
    for (const w of batch) {
      const metric = nativeMetric(w);
      if (metric === null) continue;
      const key = `${w.platform}|${w.form}`;
      const arr = history.get(key) ?? [];
      arr.push(metric);
      history.set(key, arr);
    }
    i = j;
  }
  return out;
}

export interface AccountAggregate {
  work_count: number;
  recent_30d_count: number;
  period_count: number;
  period_days: number;
  metric_name: 'reads' | 'likes';
  metric_label: string;
  median_performance: number | null;
  best_performance: number | null;
  best_work: { title: string; url: string; metric_value: number | null; work_key: string } | null;
  /** 兼容旧字段名（同口径数值，公众号即阅读中位/最高） */
  median_likes: number | null;
  best_likes: number | null;
  follower_count: number | null;
  last_published_at: string | null;
  last_fetched_at: string | null;
  last_effective_at: string | null;
  outlier_count: number;
  max_multiplier: number | null;
  baseline_sample: number;
  baseline_ready: boolean;
  baseline_note: string;
  low_fans_hits: number;
  metric_coverage: number;
  published_coverage: number;
  completeness_pct: number | null;
}

export function aggregateAccount(
  works: WorkRow[],
  opts: {
    platform: string;
    period_days?: number;
    now_ms?: number;
    follower_count?: number | null;
    low_fans_max?: number;
    low_fans_min_metric?: number;
    floors?: Record<string, number>;
  },
): { aggregate: AccountAggregate; works: WorkWithMultiplier[] } {
  const nowMs = opts.now_ms ?? Date.now();
  const periodDays = [7, 28, 90].includes(Number(opts.period_days)) ? Number(opts.period_days) : 28;
  const withM = withMultipliers(works, opts.floors);
  const metrics = withM.map((w) => w.metric_value).filter((n): n is number => n !== null);
  const median = medianOf(metrics);
  const best = [...withM].sort((a, b) => (b.metric_value ?? -1) - (a.metric_value ?? -1))[0] ?? null;
  const inDays = (w: WorkWithMultiplier, days: number) => {
    if (!w.effective_at) return false;
    const t = new Date(w.effective_at).getTime();
    return Number.isFinite(t) && nowMs - t <= days * DAY_MS && t <= nowMs + DAY_MS;
  };
  const periodWorks = withM.filter((w) => inDays(w, periodDays));
  const outliers = periodWorks.filter((w) => (w.multiplier ?? 0) >= 3);
  const multipliers = periodWorks.map((w) => w.multiplier).filter((n): n is number => n !== null);
  // 基线样本：同平台+形态里最大的那组有指标作品数（决定倍数能不能算）
  const formCounts = new Map<string, number>();
  for (const w of withM) {
    if (w.metric_value === null) continue;
    const k = `${w.platform}|${w.form}`;
    formCounts.set(k, (formCounts.get(k) ?? 0) + 1);
  }
  const baselineSample = formCounts.size ? Math.max(...formCounts.values()) : 0;
  const baselineReady = baselineSample > BASELINE_MIN;
  const follower = posOrNull(opts.follower_count)
    ?? (works.map((w) => posOrNull(w.follower_count)).filter((n): n is number => n !== null)
      .sort((a, b) => b - a)[0] ?? null);
  const lowMax = opts.low_fans_max ?? 10000;
  const lowMin = opts.low_fans_min_metric ?? 1000;
  const lowFansHits = withM.filter((w) => {
    const fans = posOrNull(w.follower_count) ?? follower;
    return fans !== null && w.metric_value !== null
      && fans <= lowMax && w.metric_value >= lowMin && w.metric_value / fans >= 1;
  }).length;
  const publishedAts = withM.map((w) => w.published_at).filter(Boolean).sort() as string[];
  const fetchedAts = withM.map((w) => w.fetched_at).filter(Boolean).sort() as string[];
  const effectiveAts = withM.map((w) => w.effective_at).filter(Boolean).sort() as string[];
  const metricCoverage = withM.length ? metrics.length / withM.length : 0;
  const publishedCoverage = withM.length
    ? withM.filter((w) => w.published_at).length / withM.length : 0;
  const aggregate: AccountAggregate = {
    work_count: withM.length,
    recent_30d_count: withM.filter((w) => inDays(w, 30)).length,
    period_count: periodWorks.length,
    period_days: periodDays,
    metric_name: metricNameOf(opts.platform),
    metric_label: metricLabelOf(opts.platform),
    median_performance: median,
    best_performance: metrics.length ? Math.max(...metrics) : null,
    best_work: best && best.metric_value !== null
      ? { title: best.title, url: best.url, metric_value: best.metric_value, work_key: best.work_key } : null,
    median_likes: median,
    best_likes: metrics.length ? Math.max(...metrics) : null,
    follower_count: follower,
    last_published_at: publishedAts.length ? publishedAts[publishedAts.length - 1] : null,
    last_fetched_at: fetchedAts.length ? fetchedAts[fetchedAts.length - 1] : null,
    last_effective_at: effectiveAts.length ? effectiveAts[effectiveAts.length - 1] : null,
    outlier_count: outliers.length,
    max_multiplier: multipliers.length ? Math.max(...multipliers) : null,
    baseline_sample: baselineSample,
    baseline_ready: baselineReady,
    baseline_note: baselineReady
      ? `基线已建立（同形态 ${baselineSample} 条有指标作品），倍数为累计口径`
      : `基线积累中（${baselineSample}/${BASELINE_MIN}），满 ${BASELINE_MIN} 条同形态作品开始算爆款倍数`,
    low_fans_hits: lowFansHits,
    metric_coverage: Math.round(metricCoverage * 100) / 100,
    published_coverage: Math.round(publishedCoverage * 100) / 100,
    completeness_pct: withM.length
      ? Math.round(((metricCoverage + publishedCoverage) / 2) * 100) : null,
  };
  return { aggregate, works: withM };
}

/** 选题模式表：按话题标签聚类（topics_json/hashtags 已统一进 topics），无标签归「未标注」明示 */
export interface TopicPattern {
  topic: string;
  work_count: number;
  share_pct: number;
  median_performance: number | null;
  max_multiplier: number | null;
  outlier_rate_pct: number | null;
  recent_count: number;
  trend: 'rising' | 'falling' | 'flat' | 'unknown';
  sample_title: string;
  sample_url: string;
}

export function topicPatterns(works: WorkWithMultiplier[], nowMs = Date.now()): TopicPattern[] {
  const groups = new Map<string, WorkWithMultiplier[]>();
  for (const w of works) {
    const topics = w.topics.length ? w.topics.slice(0, 3) : ['未标注选题'];
    for (const t of topics) {
      const arr = groups.get(t) ?? [];
      arr.push(w);
      groups.set(t, arr);
    }
  }
  const total = works.length || 1;
  return [...groups.entries()].map(([topic, list]) => {
    const metrics = list.map((w) => w.metric_value).filter((n): n is number => n !== null);
    const mults = list.map((w) => w.multiplier).filter((n): n is number => n !== null);
    const recent = list.filter((w) => w.effective_at && nowMs - new Date(w.effective_at).getTime() <= 28 * DAY_MS).length;
    const previous = list.filter((w) => {
      if (!w.effective_at) return false;
      const d = nowMs - new Date(w.effective_at).getTime();
      return d > 28 * DAY_MS && d <= 56 * DAY_MS;
    }).length;
    const best = [...list].sort((a, b) => (b.metric_value ?? -1) - (a.metric_value ?? -1))[0];
    return {
      topic,
      work_count: list.length,
      share_pct: Math.round((list.length / total) * 1000) / 10,
      median_performance: medianOf(metrics),
      max_multiplier: mults.length ? Math.max(...mults) : null,
      outlier_rate_pct: mults.length
        ? Math.round((mults.filter((m) => m >= 3).length / mults.length) * 1000) / 10 : null,
      recent_count: recent,
      trend: (!recent && !previous) ? 'unknown' as const
        : recent > previous ? 'rising' as const : recent < previous ? 'falling' as const : 'flat' as const,
      sample_title: best?.title ?? '',
      sample_url: best?.url ?? '',
    };
  }).sort((a, b) => b.work_count - a.work_count).slice(0, 12);
}

/** 发布节奏：只用 published_at；无发布时间的作品不进节奏统计并明示样本量，不冒充采集时间 */
export function publishRhythm(works: WorkWithMultiplier[], nowMs = Date.now()) {
  const dated = works.filter((w) => w.published_at)
    .sort((a, b) => String(a.published_at).localeCompare(String(b.published_at)));
  const sample = dated.length;
  const gaps: number[] = [];
  for (let i = 1; i < dated.length; i += 1) {
    gaps.push((new Date(dated[i].published_at!).getTime() - new Date(dated[i - 1].published_at!).getTime()) / DAY_MS);
  }
  const heatmap: Array<{ weekday: number; bucket: string; count: number; median_performance: number | null }> = [];
  const buckets = ['凌晨 0-6', '上午 6-12', '下午 12-18', '晚上 18-24'];
  for (let wd = 0; wd < 7; wd += 1) {
    for (const bucket of buckets) {
      const list = dated.filter((w) => {
        const d = new Date(w.published_at!);
        const h = d.getHours();
        const b = h < 6 ? buckets[0] : h < 12 ? buckets[1] : h < 18 ? buckets[2] : buckets[3];
        return d.getDay() === wd && b === bucket;
      });
      heatmap.push({
        weekday: wd, bucket, count: list.length,
        median_performance: medianOf(list.map((w) => w.metric_value).filter((n): n is number => n !== null)),
      });
    }
  }
  const formCounts = new Map<string, number>();
  for (const w of works) formCounts.set(w.form, (formCounts.get(w.form) ?? 0) + 1);
  const last = dated.length ? dated[dated.length - 1].published_at : null;
  const daysSinceLast = last ? Math.floor((nowMs - new Date(last).getTime()) / DAY_MS) : null;
  const avgGap = gaps.length ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10 : null;
  return {
    sample_count: sample,
    total_count: works.length,
    note: sample
      ? `节奏只按 ${sample} 条有发布时间的作品算（共 ${works.length} 条）；时段与表现是相关不是因果，不宣称「这个时段发导致爆款」。`
      : '已采作品都没有发布时间，发布节奏无法计算；采集时间不冒充发布时间。',
    avg_gap_days: avgGap,
    median_gap_days: gaps.length ? medianOf(gaps.map((g) => Math.round(g * 10) / 10)) : null,
    max_gap_days: gaps.length ? Math.round(Math.max(...gaps) * 10) / 10 : null,
    days_since_last: daysSinceLast,
    stalled: avgGap !== null && daysSinceLast !== null && avgGap > 0 && daysSinceLast > avgGap * 2,
    heatmap,
    form_mix: [...formCounts.entries()].map(([form, count]) => ({
      form, count, share_pct: works.length ? Math.round((count / works.length) * 1000) / 10 : 0,
    })),
    weekday_median: [0, 1, 2, 3, 4, 5, 6].map((wd) => {
      const list = dated.filter((w) => new Date(w.published_at!).getDay() === wd);
      return {
        weekday: wd, count: list.length,
        median_performance: medianOf(list.map((w) => w.metric_value).filter((n): n is number => n !== null)),
      };
    }),
  };
}

/** 一句结论（规则生成、每句可追溯到数字；数据不足明说，不用形容词堆砌） */
export function conclusionOf(
  agg: AccountAggregate,
  patterns: TopicPattern[],
  periodDays = 28,
): { text: string; evidence: string[] } {
  const evidence: string[] = [];
  if (!agg.work_count) {
    return { text: '还没有匹配到已采作品，先等采集匹配或手动补采，再看规律。', evidence: ['已采作品 0 条'] };
  }
  if (agg.work_count < BASELINE_MIN) {
    evidence.push(`已采作品 ${agg.work_count} 条`, agg.baseline_note);
    return {
      text: `已采作品 ${agg.work_count} 条，还看不出规律，先积累到 ${BASELINE_MIN} 条同形态作品再算爆款倍数。`,
      evidence,
    };
  }
  const topTopic = patterns.find((p) => p.topic !== '未标注选题' && p.outlier_rate_pct !== null && p.outlier_rate_pct > 0)
    ?? patterns.find((p) => p.topic !== '未标注选题');
  const parts: string[] = [`近 ${periodDays} 天发 ${agg.period_count} 条`];
  evidence.push(`近 ${periodDays} 天作品 ${agg.period_count} 条`, `中位${agg.metric_label} ${agg.median_performance ?? '未取到'}`);
  if (agg.outlier_count > 0) {
    parts.push(`${agg.outlier_count} 条达到 3x 以上${agg.max_multiplier ? `（最高 ${agg.max_multiplier}x）` : ''}`);
    evidence.push(`爆款 ${agg.outlier_count} 条`, `最高倍数 ${agg.max_multiplier ?? '—'}x`);
  } else if (agg.max_multiplier !== null) {
    parts.push(`暂无 3x 爆款，最高 ${agg.max_multiplier}x`);
    evidence.push(`最高倍数 ${agg.max_multiplier}x`);
  } else {
    parts.push('倍数基线仍在积累');
    evidence.push(agg.baseline_note);
  }
  if (topTopic) {
    parts.push(`跑出来的主要是「${topTopic.topic}」`);
    evidence.push(`选题「${topTopic.topic}」${topTopic.work_count} 条、爆款率 ${topTopic.outlier_rate_pct ?? '—'}%`);
  }
  return { text: `${parts.join('，')}。`, evidence };
}

/** 里程碑：峰值作品 / 爆发期 / 停更期，纯已入库数据 */
export function milestonesOf(works: WorkWithMultiplier[]) {
  const out: Array<{ at: string; kind: string; label: string; url: string }> = [];
  const best = [...works].filter((w) => w.effective_at && w.metric_value !== null)
    .sort((a, b) => (b.metric_value ?? 0) - (a.metric_value ?? 0))[0];
  if (best) out.push({
    at: best.effective_at!, kind: 'peak',
    label: `峰值作品《${best.title.slice(0, 28)}》${best.metric_value} ${metricLabelOf(best.platform)}${best.multiplier ? `（${best.multiplier}x）` : ''}`,
    url: best.url,
  });
  for (const w of works.filter((x) => (x.multiplier ?? 0) >= 5 && x.effective_at).slice(0, 3)) {
    out.push({ at: w.effective_at!, kind: 'strong_outlier', label: `强爆款 ${w.multiplier}x《${w.title.slice(0, 28)}》`, url: w.url });
  }
  const dated = works.filter((w) => w.published_at)
    .sort((a, b) => String(a.published_at).localeCompare(String(b.published_at)));
  for (let i = 1; i < dated.length; i += 1) {
    const gap = (new Date(dated[i].published_at!).getTime() - new Date(dated[i - 1].published_at!).getTime()) / DAY_MS;
    if (gap >= 14) out.push({
      at: dated[i].published_at!, kind: 'stall',
      label: `停更 ${Math.round(gap)} 天后恢复更新`, url: dated[i].url,
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
}
