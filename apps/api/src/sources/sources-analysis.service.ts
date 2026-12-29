import { Injectable, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { normalizePlatform, platformLabel } from '../common/catalog/catalog';
import { deriveForm } from '../content/platform-content';
import { DEFAULT_PLATFORM_MIN_LIKES, DEFAULT_PLATFORM_MIN_READS } from '../workspaces/templates';

/**
 * 热点分析聚合（P0）：后端一次算完整页，前端只渲染。
 * 口径硬规矩（思考文档 §6）：分平台原生指标不混算、null 不进分位、
 * 中位数不用均值、published_at 与 created_at（入库/采集）分开、
 * 关键词可重复计数、结论数字与图表同源。
 */

const num = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const pos = (v: any): number | null => { const n = num(v); return n != null && n > 0 ? n : null; };
const ts = (v: any): number | null => { const t = new Date(v ?? '').getTime(); return Number.isFinite(t) ? t : null; };
const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());
const parseJson = (v: any, fallback: any) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };

export function percentile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx); const hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}
export const median = (values: number[]) => percentile([...values].sort((a, b) => a - b), 0.5);

/** 平台原生指标：公众号看阅读，B站/YouTube 看播放，视频号看在看（无在看回落点赞并标明），其余点赞 */
export function nativeMetricOf(platform: string, rows: any[]): { key: string; label: string } {
  if (platform === 'wechat') return { key: 'reads', label: '阅读' };
  if (platform === 'bilibili' || platform === 'youtube') return { key: 'plays', label: '播放' };
  if (platform === 'wechat_channels') {
    return rows.some((r) => num(r.watch) != null) ? { key: 'watch', label: '在看' } : { key: 'likes', label: '点赞' };
  }
  return { key: 'likes', label: '点赞' };
}
const metricValue = (r: any, key: string) => (key === 'plays' || key === 'fans' ? pos(r[key]) : num(r[key]));

/** 形态构成（图9）：form 四类；热点线索单列，不与作品混算占比。下钻带 forms 精确形态，不再压成粗粒度 kinds */
export const FORM_META: Record<string, { label: string }> = {
  card_note: { label: '图文笔记' },
  rich_article: { label: '富文本长文' },
  short_video: { label: '短视频' },
  hotspot: { label: '热点线索' },
};

/**
 * 网关 HotWord → 分析页 hot_words[]（纯函数可单测）。
 * source 只认上游两路：platform_fields.live=正在起量、rising=趋势建议；内部字段不进 UI 文案；
 * 原始 platform_fields 不下发（体积大且含上游原文），hot_value 缺失保持 null 不假零。
 */
export function mapHotWords(words: any[], platform: string): any[] {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const w of Array.isArray(words) ? words : []) {
    const word = String(w?.word ?? '').trim();
    if (!word || seen.has(word)) continue;
    seen.add(word);
    const pf = w?.platform_fields && typeof w.platform_fields === 'object' ? w.platform_fields : {};
    out.push({
      word,
      hot_value: num(w?.hot_value),
      rank: num(w?.rank),
      platform,
      platform_label: platformLabel(platform as any),
      source: pf.rising ? 'gxai_rising' : 'gxai_radar',
      source_label: pf.rising ? '趋势建议' : '正在起量',
      fetched_at: w?.fetched_at ?? null,
      url: typeof w?.url === 'string' ? w.url : null,
    });
  }
  return out;
}


/**
 * 双窗变化聚合（七点 P0-7，§7）：本期 vs 上期等长窗，主题=采集关键词。
 * 诚实口径：只数已入库素材的发布时间，缺失时间不进双窗并报覆盖率；
 * 涨跌只报条数差不用百分比（小样本百分比误导）；样本不足明示降级，
 * 不估算基线、不合成环比/曲线（旧飙升合成数已下线）。
 * 抽屉（精简）与 insights 变化区（全量）共用这一份，数字同源。
 */
export function computeTrend(
  rows: any[],
  rules: { keywords: string[]; low_fans_max: number; low_fans_min_likes: number },
  windowDays: number,
  nowMs: number = Date.now(),
) {
  const w = [1, 3, 7, 14].includes(windowDays) ? windowDays : 7;
  const W = w * 864e5;
  const curFrom = nowMs - W;
  const prevFrom = nowMs - 2 * W;
  const isLowFans = (r: any) => {
    const fans = pos(r.fans); const likes = num(r.likes);
    return fans != null && likes != null && fans <= rules.low_fans_max && likes >= rules.low_fans_min_likes && likes / fans >= 1;
  };
  const dated = rows.filter((r) => ts(r.published_at) != null);
  const inWin = (r: any, from: number, to: number) => { const t = ts(r.published_at); return t != null && t >= from && t < to; };
  const current = dated.filter((r) => inWin(r, curFrom, nowMs + 1));
  const previous = dated.filter((r) => inWin(r, prevFrom, curFrom));
  const fresh24 = dated.filter((r) => inWin(r, nowMs - 864e5, nowMs + 1));

  // 平台列：双窗内出现过的平台，按双窗总量排序（抽屉小表与 insights 全量同列序）
  const platTotals = new Map<string, { current: number; previous: number }>();
  for (const r of current) { const e = platTotals.get(r.platform) ?? { current: 0, previous: 0 }; e.current++; platTotals.set(r.platform, e); }
  for (const r of previous) { const e = platTotals.get(r.platform) ?? { current: 0, previous: 0 }; e.previous++; platTotals.set(r.platform, e); }
  const platforms = [...platTotals.entries()]
    .map(([platform, v]) => ({ platform, label: platformLabel(platform as any), current: v.current, previous: v.previous, diff: v.current - v.previous }))
    .sort((a, b) => (b.current + b.previous) - (a.current + a.previous));

  // 参考原作挑选：原生指标除以该平台本期中位数再比，公众号阅读不碾压抖音点赞
  const nativeMedian = new Map<string, number>();
  for (const p of platforms) {
    const list = current.filter((r) => r.platform === p.platform);
    const native = nativeMetricOf(p.platform, list);
    const values = list.map((r) => metricValue(r, native.key)).filter((v): v is number => v != null);
    nativeMedian.set(p.platform, Math.max(1, median(values) ?? 1));
  }
  const referenceOf = (hits: any[]) => {
    if (!hits.length) return null;
    const scored = hits.map((r) => {
      const native = nativeMetricOf(r.platform, [r]);
      const value = metricValue(r, native.key);
      return { r, native, value, score: (isLowFans(r) ? 1000 : 0) + (value ?? 0) / (nativeMedian.get(r.platform) ?? 1) };
    }).sort((a, b) => b.score - a.score || (ts(b.r.published_at) ?? 0) - (ts(a.r.published_at) ?? 0));
    const { r, native, value } = scored[0];
    return {
      id: r.id, title: r.title ?? '', platform: r.platform, platform_label: platformLabel(r.platform as any),
      author: r.author ?? null, url: r.url ?? null, published_at: r.published_at ?? null,
      native_label: native.label, native_value: value, low_fans: isLowFans(r),
    };
  };

  const hay = (r: any) => `${r.title ?? ''} ${r.digest ?? ''} ${r.author ?? ''} ${(parseJson(r.topics_json, []) as any[]).join(' ')}`.toLowerCase();
  const themes = rules.keywords.map((keyword) => {
    const kw = keyword.toLowerCase();
    const curHits = current.filter((r) => hay(r).includes(kw));
    const prevHits = previous.filter((r) => hay(r).includes(kw));
    const by_platform = platforms.map((p) => {
      const c = curHits.filter((r) => r.platform === p.platform).length;
      const pv = prevHits.filter((r) => r.platform === p.platform).length;
      return { platform: p.platform, label: p.label, current: c, previous: pv, diff: c - pv };
    });
    // 跨平台机会：同主题一平台本期已成量（≥3）、另一平台几乎没跟上（≤1）
    const hot = [...by_platform].sort((a, b) => b.current - a.current)[0];
    const cold = [...by_platform].sort((a, b) => a.current - b.current)[0];
    const cross = hot && cold && hot.platform !== cold.platform && hot.current >= 3 && cold.current <= 1
      ? { hot_platform: hot.platform, hot_label: hot.label, hot_current: hot.current, cold_platform: cold.platform, cold_label: cold.label, cold_current: cold.current }
      : null;
    const diff = curHits.length - prevHits.length;
    const sufficient = curHits.length + prevHits.length >= 3;
    const lowFans = curHits.filter(isLowFans).length;
    let advice: string;
    if (!sufficient) advice = '样本太少，先别下判断，采一批再看。';
    else if (cross) advice = `${cross.hot_label}先热、${cross.cold_label}还没跟上，去${cross.cold_label}补位写这个方向。`;
    else if (diff >= 3 || (diff > 0 && curHits.length >= 5)) advice = '正在变多，今天优先写，抢在同题材堆满之前。';
    else if (diff <= -3) advice = '在变少，除非有新角度，先放一放。';
    else if (curHits.length === 0 && prevHits.length > 0) advice = '这期没采到，可能凉了，也可能关键词没覆盖到。';
    else if (curHits.length >= 5) advice = '量一直不小，找一个差异化切口再写。';
    else advice = '基本持平，有好角度可以写，不用抢。';
    return {
      keyword, current: curHits.length, previous: prevHits.length, diff, sufficient,
      low_fans_current: lowFans,
      fresh_24h: curHits.filter((r) => inWin(r, nowMs - 864e5, nowMs + 1)).length,
      by_platform, cross_platform: cross, advice,
      reference: referenceOf(curHits),
      drill: { keyword },
    };
  }).sort((a, b) => b.diff - a.diff || b.current - a.current);

  const sampleSufficient = current.length + previous.length >= 10 && previous.length >= 3;
  const topRising = themes.find((t) => t.sufficient && t.diff > 0);
  const topCurrent = [...themes].sort((a, b) => b.current - a.current)[0];
  let conclusion: string;
  if (!rules.keywords.length) conclusion = '还没配采集关键词，先在选题页配好关键词采一批，这里才会按主题算变化。';
  else if (!sampleSufficient) conclusion = `这${w}天和上个${w}天的样本还不够（本期 ${current.length} 条、上期 ${previous.length} 条），先按规则采一批，再看哪个主题在变多。`;
  else if (topRising) {
    const crossPart = topRising.cross_platform
      ? `，${topRising.cross_platform.hot_label}先热、${topRising.cross_platform.cold_label}还没跟上`
      : '';
    conclusion = `这${w}天「${topRising.keyword}」明显变多（上期 ${topRising.previous} 条 → 本期 ${topRising.current} 条）${crossPart}，今天优先写这个方向。`;
  } else if (topCurrent && topCurrent.current > 0) {
    conclusion = `这${w}天没有哪个主题明显变多，「${topCurrent.keyword}」量最大（本期 ${topCurrent.current} 条），找差异化切口写，或者先采一批新的。`;
  } else conclusion = `这${w}天按你的关键词没采到新素材，先采一批再看变化。`;

  const crossTheme = themes.find((t) => t.cross_platform);
  const cross = crossTheme?.cross_platform ?? null;
  const lowFansCurrent = current.filter(isLowFans).length;
  const change_cards = [
    topRising
      ? { kind: 'rising', title: '涨得最快的主题', text: `「${topRising.keyword}」上期 ${topRising.previous} 条 → 本期 ${topRising.current} 条（+${topRising.diff}）`, evidence_value: topRising.diff, evidence_label: '条增量', drill: { keyword: topRising.keyword } }
      : { kind: 'rising', title: '涨得最快的主题', text: sampleSufficient ? '这期没有主题明显变多，先看量最大的主题或采一批新的。' : '样本不足，暂时算不出哪个主题在涨，先采一批。', evidence_value: null, evidence_label: null, drill: {} },
    cross && crossTheme
      ? { kind: 'cross_platform', title: '跨平台机会', text: `「${crossTheme.keyword}」${cross.hot_label}本期 ${cross.hot_current} 条，${cross.cold_label}只有 ${cross.cold_current} 条，去${cross.cold_label}补位。`, evidence_value: cross.hot_current, evidence_label: `${cross.hot_label}本期条数`, drill: { keyword: crossTheme.keyword, platforms: [cross.cold_platform] } }
      : { kind: 'cross_platform', title: '跨平台机会', text: '这期没有明显的「一平台热、一平台冷」补位窗口。', evidence_value: null, evidence_label: null, drill: {} },
    { kind: 'freshness', title: '新鲜度', text: `近 24 小时新增 ${fresh24.length} 条，本期低粉爆款 ${lowFansCurrent} 条——小账号也能爆的题材先挑。`, evidence_value: fresh24.length, evidence_label: '近24小时新增', drill: { kinds: ['低粉爆款'] } },
  ];

  const templates = [
    (t: any) => t.cross_platform ? `「${t.keyword}」：${t.cross_platform.cold_label}上还没讲透的 3 个实操点` : `「${t.keyword}」正在变多：新手先跑通这一步`,
    (t: any) => t.low_fans_current > 0 ? `小账号靠「${t.keyword}」起量，它做对了什么` : `「${t.keyword}」：一个今天就能照做的完整流程`,
    (t: any) => `「${t.keyword}」别只看热闹：普通人能直接抄的打法`,
  ];
  const suggestions = themes
    .filter((t) => t.current > 0)
    .sort((a, b) => Number(b.sufficient) - Number(a.sufficient) || b.diff - a.diff || b.current - a.current)
    .slice(0, 3)
    .map((t, i) => ({
      keyword: t.keyword,
      title: templates[i % templates.length](t),
      why: `上期 ${t.previous} 条 → 本期 ${t.current} 条${t.low_fans_current ? `，其中低粉爆款 ${t.low_fans_current} 条` : ''}。${t.advice}`,
      reference: t.reference,
      drill: { keyword: t.keyword },
    }));

  return {
    window_days: w,
    generated_at: new Date(nowMs).toISOString(),
    range: {
      current_from: iso(curFrom), current_to: iso(nowMs),
      previous_from: iso(prevFrom), previous_to: iso(curFrom),
    },
    sample: {
      workspace_total: rows.length,
      dated_total: dated.length,
      published_at_missing: rows.length - dated.length,
      coverage: rows.length ? dated.length / rows.length : 0,
      current_total: current.length,
      previous_total: previous.length,
      sufficient: sampleSufficient,
      insufficient_reason: sampleSufficient ? null : '双窗样本太少，涨跌只报条数、不下趋势判断；多采几批后自动恢复。',
    },
    totals: { current: current.length, previous: previous.length, diff: current.length - previous.length, by_platform: platforms },
    quality: {
      fresh_24h: fresh24.length,
      low_fans_current: lowFansCurrent,
      likes_over_1000_current: current.filter((r) => (num(r.likes) ?? 0) >= 1000).length,
      reads_over_1000_current: current.filter((r) => (num(r.reads) ?? 0) >= 1000).length,
    },
    conclusion,
    change_cards,
    themes,
    suggestions,
    platforms: platforms.map(({ platform, label }) => ({ platform, label })),
    basis: `按已入库素材的发布时间算：近 ${w} 天 vs 前 ${w} 天；主题是你的采集关键词，一条素材可命中多个主题；发布时间缺失的 ${rows.length - dated.length} 条不进双窗。只报条数差，不用百分比。`,
  };
}

@Injectable()
export class SourcesAnalysisService {
  constructor(
    private readonly db: StorageService,
    @Optional() private readonly gateway?: GatewayProxyService,
  ) {}

  /** 热词内存缓存：上游本身有缓存，梦媒再挡一层防页面反复刷新打网关 */
  private hotWordsCache = new Map<string, { at: number; value: any }>();

  private rules(workspaceId: string) {
    const row = this.db.get('SELECT collect_rules FROM workspace_settings WHERE workspace_id = ?', workspaceId) as any;
    const parsed = parseJson(row?.collect_rules, {});
    const clampMap = (v: any, defaults: Record<string, number>) => {
      const out: Record<string, number> = { ...defaults };
      if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) {
        const n = Number(val); if (Number.isFinite(n)) out[normalizePlatform(k)] = Math.max(0, Math.round(n));
      }
      return out;
    };
    const int = (v: any, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : d; };
    return {
      keywords: (Array.isArray(parsed.keywords) ? parsed.keywords : []).map((k: any) => String(k).trim()).filter(Boolean).slice(0, 20),
      exclude: (Array.isArray(parsed.exclude) ? parsed.exclude : []).map((k: any) => String(k).trim()).filter(Boolean).slice(0, 20),
      days: int(parsed.days, 7),
      per_platform: int(parsed.per_platform, 10),
      platform_min_likes: clampMap(parsed.platform_min_likes, DEFAULT_PLATFORM_MIN_LIKES),
      platform_min_reads: clampMap(parsed.platform_min_reads, DEFAULT_PLATFORM_MIN_READS),
      low_fans_max: int(parsed.low_fans_max, 10000),
      low_fans_min_likes: int(parsed.low_fans_min_likes, 1000),
    };
  }

  private completeness(r: any, imageCount: number) {
    const stored = parseJson(r.completeness_json, null);
    const missing: string[] = [];
    const hasBody = String(r.fulltext ?? '').trim().length > 40;
    if (!String(r.cover_url ?? '').trim() && !imageCount) missing.push('cover');
    if ((r.form === 'rich_article' || r.form === 'card_note') && !hasBody) missing.push('body');
    if (r.form === 'card_note' && !imageCount) missing.push('images');
    if (r.form === 'short_video' && !String(r.video_url ?? '').trim()) missing.push('video');
    if (!String(r.author_avatar_url ?? '').trim()) missing.push('author_avatar');
    if (stored?.level && Array.isArray(stored.missing)) return { level: stored.level, missing: stored.missing };
    const core = missing.filter((m) => m !== 'author_avatar');
    const level = !core.length ? 'full' : core.includes('body') && core.includes('cover') ? 'stub' : 'summary';
    return { level, missing };
  }

  analysis(workspaceId: string, q: { days?: string; platforms?: string }) {
    const days = [1, 7, 30].includes(Number(q.days)) ? Number(q.days) : 7;
    const platforms = String(q.platforms ?? '').split(',').map((p) => p.trim()).filter(Boolean).map((p) => normalizePlatform(p));
    const rules = this.rules(workspaceId);
    const all = this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId) as any[];
    const imageCounts = new Map<string, number>();
    try {
      for (const r of this.db.all(
        'SELECT si.source_id AS id, COUNT(*) AS n FROM source_images si JOIN sources s ON s.id=si.source_id WHERE s.workspace_id=? GROUP BY si.source_id',
        workspaceId) as any[]) imageCounts.set(String(r.id), Number(r.n) || 0);
    } catch { /* 无图集表时按 0 */ }

    const cut = Date.now() - days * 864e5;
    const rows = all.filter((r) => {
      if (platforms.length && !platforms.includes(r.platform)) return false;
      const p = ts(r.published_at);
      return p == null || p >= cut; // 发布时间缺失不冒充、单列计数，不直接丢弃
    });
    const isLowFans = (r: any) => {
      const fans = pos(r.fans); const likes = num(r.likes);
      return fans != null && likes != null && fans <= rules.low_fans_max && likes >= rules.low_fans_min_likes && likes / fans >= 1;
    };
    const enriched = rows.map((r) => ({ r, low: isLowFans(r), comp: this.completeness(r, imageCounts.get(String(r.id)) ?? 0) }));

    // 平台构成 + 原生指标分位
    const byPlatformMap = new Map<string, any[]>();
    for (const { r } of enriched) byPlatformMap.set(r.platform, [...(byPlatformMap.get(r.platform) ?? []), r]);
    const by_platform = [...byPlatformMap.entries()].map(([platform, list]) => {
      const native = nativeMetricOf(platform, list);
      const values = list.map((r) => metricValue(r, native.key)).filter((v): v is number => v != null).sort((a, b) => a - b);
      const enough = values.length >= 10;
      return {
        platform, label: platformLabel(platform as any), count: list.length,
        share: rows.length ? list.length / rows.length : 0,
        native_metric: native.key, native_label: native.label,
        metric_sample: values.length, metric_coverage: list.length ? values.length / list.length : 0,
        median: enough || values.length ? percentile(values, 0.5) : null,
        p25: enough ? percentile(values, 0.25) : null,
        p75: enough ? percentile(values, 0.75) : null,
        p90: enough ? percentile(values, 0.9) : null,
        max: values.length ? values[values.length - 1] : null,
        low_fans_count: list.filter(isLowFans).length,
      };
    }).sort((a, b) => b.count - a.count);

    // 关键词成效（含零产出已配词；一词多命中重复计数）
    const hay = (r: any) => `${r.title ?? ''} ${r.digest ?? ''} ${r.author ?? ''} ${(parseJson(r.topics_json, []) as any[]).join(' ')}`.toLowerCase();
    const by_keyword = rules.keywords.map((keyword: string) => {
      const hit = enriched.filter(({ r }) => hay(r).includes(keyword.toLowerCase()));
      const counts = new Map<string, number>();
      for (const { r } of hit) counts.set(r.platform, (counts.get(r.platform) ?? 0) + 1);
      const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      const native = dominant ? nativeMetricOf(dominant, hit.map((h) => h.r)) : null;
      const values = dominant && native
        ? hit.filter(({ r }) => r.platform === dominant).map(({ r }) => metricValue(r, native.key)).filter((v): v is number => v != null)
        : [];
      return {
        keyword, count: hit.length, low_fans_count: hit.filter((h) => h.low).length,
        dominant_platform: dominant, native_label: native?.label ?? null,
        median_native: values.length ? median(values) : null, median_sample: values.length,
      };
    }).sort((a: any, b: any) => b.count - a.count);

    // 发布时间桶（published_at；缺失单列）
    const buckets = new Map<string, Record<string, number>>();
    const bucketKeys: string[] = [];
    const nowDate = new Date();
    if (days === 1) {
      for (let i = 23; i >= 0; i--) { const d = new Date(nowDate.getTime() - i * 36e5); bucketKeys.push(`${String(d.getHours()).padStart(2, '0')}:00`); }
    } else {
      // 滚动窗边缘日是半天：桶键多带一天（days+1 个），否则边缘日素材进 KPI 不进图，图表与结论不同源
      for (let i = days; i >= 0; i--) { const d = new Date(nowDate.getTime() - i * 864e5); bucketKeys.push(`${d.getMonth() + 1}/${d.getDate()}`); }
    }
    for (const k of bucketKeys) buckets.set(k, {});
    let publishedMissing = 0;
    for (const { r } of enriched) {
      const p = ts(r.published_at);
      if (p == null) { publishedMissing++; continue; }
      const d = new Date(p);
      const key = days === 1 ? `${String(d.getHours()).padStart(2, '0')}:00` : `${d.getMonth() + 1}/${d.getDate()}`;
      const bucket = buckets.get(key); if (!bucket) continue;
      bucket[r.platform] = (bucket[r.platform] ?? 0) + 1;
    }
    const publish_buckets = bucketKeys.map((bucket) => ({
      bucket, by_platform: buckets.get(bucket) ?? {},
      total: Object.values(buckets.get(bucket) ?? {}).reduce((n, v) => n + v, 0),
    }));

    // 低粉散点（粉丝/点赞都非 null 才画）
    const lowPointsAll = enriched.filter(({ r }) => pos(r.fans) != null && num(r.likes) != null);
    const low_fans_points = lowPointsAll.slice(0, 200).map(({ r, low }) => ({
      id: r.id, platform: r.platform, label: platformLabel(r.platform as any),
      fans: pos(r.fans), likes: num(r.likes), title: r.title ?? '', low_fans: low,
    }));

    // 完整度
    const byLevel = { full: 0, summary: 0, stub: 0 } as Record<string, number>;
    const missingRank = new Map<string, number>();
    const compByPlatform = new Map<string, Record<string, number>>();
    for (const { r, comp } of enriched) {
      byLevel[comp.level] = (byLevel[comp.level] ?? 0) + 1;
      for (const m of comp.missing) missingRank.set(m, (missingRank.get(m) ?? 0) + 1);
      const rec = compByPlatform.get(r.platform) ?? { full: 0, summary: 0, stub: 0, total: 0 };
      rec[comp.level]++; rec.total++; compByPlatform.set(r.platform, rec);
    }
    const completeness = {
      by_level: byLevel,
      missing_rank: [...missingRank.entries()].map(([field, count]) => ({ field, count })).sort((a, b) => b.count - a.count),
      by_platform: [...compByPlatform.entries()].map(([platform, v]): any => ({ platform, label: platformLabel(platform as any), ...v })),
    };

    // 形态构成（图9）：热点线索单列；作品占比分母剔除热点线索并明示
    const formCounts = new Map<string, number>();
    for (const { r } of enriched) {
      // 与选题列表 decorate/toPlatformContent 同一 deriveForm 口径，图上条数下钻后才对得上
      const form = deriveForm({
        form: r.form, kind: r.kind, platform: r.platform,
        has_video: Boolean(r.video_url), video_url: r.video_url ?? null,
        image_count: imageCounts.get(String(r.id)) ?? 0, duration_s: pos(r.duration),
      });
      formCounts.set(form, (formCounts.get(form) ?? 0) + 1);
    }
    const hotspotCount = formCounts.get('hotspot') ?? 0;
    const worksTotal = Math.max(0, rows.length - hotspotCount);
    const by_form = [...formCounts.entries()].map(([form, count]) => ({
      form, label: FORM_META[form].label, count,
      share: rows.length ? count / rows.length : 0,
      share_of_works: form === 'hotspot' ? null : (worksTotal ? count / worksTotal : 0),
      is_hotspot: form === 'hotspot',
      drill: { forms: [form] },
    })).sort((a, b) => b.count - a.count);

    // 采集批次（图7 近 N 批）：读 collect_runs 落库行；表未建/无批次时空数组明示
    let collect_runs: any[] = [];
    try {
      const runRows = this.db.all(
        `SELECT * FROM collect_runs WHERE workspace_id = ?
         ORDER BY finished_at DESC, started_at DESC LIMIT 8`,
        workspaceId,
      ) as any[];
      collect_runs = runRows.map((r) => {
        const summary = parseJson(r.channel_summary, {});
        const { cost_fen: _costFen, ...channelSummary } = summary ?? {};
        const filteredTotal = ['filtered_exclude', 'filtered_min_likes', 'filtered_min_reads', 'filtered_days', 'filtered_unavailable']
          .reduce((n, k) => n + (Number(r[k]) || 0), 0);
        return {
          id: r.id, workspace_id: r.workspace_id,
          started_at: r.started_at, finished_at: r.finished_at, mode: r.mode,
          trigger: r.trigger === 'schedule' ? 'schedule' : 'manual',
          trigger_label: r.trigger === 'schedule' ? '定时' : '手动',
          mode_label: ({ rules: '按规则采集', hot: '热点采集', incremental: '增量同步' } as Record<string, string>)[r.mode] ?? r.mode,
          fetched: Number(r.fetched) || 0, added: Number(r.added) || 0, updated: Number(r.updated) || 0,
          filtered_exclude: Number(r.filtered_exclude) || 0,
          filtered_min_likes: Number(r.filtered_min_likes) || 0,
          filtered_min_reads: Number(r.filtered_min_reads) || 0,
          filtered_days: Number(r.filtered_days) || 0,
          filtered_unavailable: Number(r.filtered_unavailable) || 0,
          filtered_total: filteredTotal,
          degraded: Boolean(r.degraded),
          channel_summary: channelSummary,
        };
      });
    } catch { collect_runs = []; }

    const latestPublished = Math.max(...rows.map((r) => ts(r.published_at) ?? -Infinity), -Infinity);
    const lastRunAt = collect_runs.length ? ts(collect_runs[0].finished_at) : null;
    const lastCollected = lastRunAt ?? Math.max(...all.map((r) => ts(r.created_at) ?? -Infinity), -Infinity);
    const lowFansCount = enriched.filter((e) => e.low).length;
    const kpis = {
      total: rows.length, platform_count: by_platform.length,
      latest_published_at: Number.isFinite(latestPublished) ? iso(latestPublished) : null,
      last_collected_at: Number.isFinite(lastCollected) ? iso(lastCollected) : null,
      low_fans_count: lowFansCount,
      full_ratio: rows.length ? byLevel.full / rows.length : 0,
      published_at_missing: publishedMissing,
      fans_missing: enriched.filter(({ r }) => pos(r.fans) == null).length,
    };

    // 结论卡（规则生成，数字与图表同源）
    const conclusions: any[] = [];
    if (lowFansCount > 0) {
      const top = [...by_platform].sort((a, b) => b.low_fans_count - a.low_fans_count)[0];
      conclusions.push({
        kind: 'opportunity',
        text: `近 ${days === 1 ? '24 小时' : `${days} 天`}有 ${lowFansCount} 条低粉爆款${top?.low_fans_count ? `，${top.label}占大头` : ''}——小账号也能爆的题材在这里，先挑这类。`,
        evidence: { value: lowFansCount, label: '低粉爆款' },
        drill: { kinds: ['低粉爆款'], sort: 'ratio', days: days === 1 ? '近 24 小时' : `近 ${days} 天` },
        drill_label: `去挑这 ${lowFansCount} 条`,
      });
    }
    const bestKeyword = by_keyword.find((k: any) => k.count >= 3);
    if (bestKeyword) conclusions.push({
      kind: 'keyword',
      text: `「${bestKeyword.keyword}」这批产出最好：入库 ${bestKeyword.count} 条${bestKeyword.median_native != null ? `，${bestKeyword.native_label}中位数 ${Math.round(bestKeyword.median_native)}` : ''}。`,
      evidence: { value: bestKeyword.count, label: '入库条数' },
      drill: { keyword: bestKeyword.keyword }, drill_label: '看这批素材',
    });
    const wechat = completeness.by_platform.find((p: any) => p.platform === 'wechat');
    const staleDays = Number.isFinite(lastCollected) ? Math.floor((Date.now() - lastCollected) / 864e5) : null;
    if (wechat && wechat.total && wechat.full / wechat.total < 0.5) conclusions.push({
      kind: 'health',
      text: `公众号这批 ${wechat.total} 条里只有 ${wechat.full} 条信息完整，多数缺正文——挑中后可能要打开原文手动粘贴补正文。`,
      evidence: { value: wechat.total - wechat.full, label: '公众号待补' },
      drill: { platforms: ['wechat'] }, drill_label: '看公众号素材',
    });
    else if (staleDays != null && staleDays >= 2) conclusions.push({
      kind: 'health',
      text: `最近一次采集是 ${staleDays} 天前，热点可能已凉——先按规则采一批再看。`,
      evidence: { value: staleDays, label: '天未采集' }, drill: {}, drill_label: '去选题页采集',
    });
    else if (rows.length && kpis.full_ratio < 0.4) conclusions.push({
      kind: 'health',
      text: `这批只有 ${Math.round(kpis.full_ratio * 100)}% 能直接用，其余缺正文/图集/封面，卡片上可点「补采详情」。`,
      evidence: { value: Math.round(kpis.full_ratio * 100), label: '% 可直接用' },
      drill: {}, drill_label: '去选题页挑素材',
    });

    // Top 素材：分平台各取原生指标前 3，不跨平台混排
    const top_items: any[] = [];
    for (const p of by_platform) {
      const list = enriched.filter(({ r }) => r.platform === p.platform)
        .sort((a, b) => (metricValue(b.r, p.native_metric) ?? -1) - (metricValue(a.r, p.native_metric) ?? -1)
          || (ts(b.r.published_at) ?? 0) - (ts(a.r.published_at) ?? 0))
        .slice(0, 3);
      for (const { r, low, comp } of list) top_items.push({
        id: r.id, platform: r.platform, platform_label: p.label, form: r.form, kind: r.kind,
        title: r.title, author: r.author, url: r.url, published_at: r.published_at, created_at: r.created_at,
        cover: String(r.cover_url ?? '').startsWith('/api/images/') ? r.cover_url
          : r.cover_url ? `/api/workspaces/${encodeURIComponent(workspaceId)}/sources/${encodeURIComponent(r.id)}/cover` : '',
        cover_url: r.cover_url ?? '', likes: num(r.likes), fans: pos(r.fans), low_fans: low,
        metrics: { likes: num(r.likes), collects: num(r.collects), comments: num(r.comments), shares: num(r.shares), plays: pos(r.plays), reads: num(r.reads), watch: num(r.watch) },
        stats: { likes: num(r.likes), collects: num(r.collects), comments: num(r.comments), shares: num(r.shares), plays: pos(r.plays), reads: num(r.reads), watch: num(r.watch) },
        completeness: comp, native_label: p.native_label, native_value: metricValue(r, p.native_metric),
        content: {
          id: r.id, platform: r.platform, form: r.form ?? 'card_note', kind: r.kind ?? 'work', source_id: r.id,
          url: r.url ?? '', title: r.title ?? '', body: null, digest: r.digest ?? null, blocks: null,
          topics: parseJson(r.topics_json, []),
          cover: r.cover_url ? { url: r.cover_url, proxy_url: String(r.cover_url).startsWith('/api/images/') ? r.cover_url : `/api/workspaces/${encodeURIComponent(workspaceId)}/sources/${encodeURIComponent(r.id)}/cover`, width: null, height: null, ratio: null, expires_at: null, source: 'platform' } : null,
          images: [], image_count: imageCounts.get(String(r.id)) ?? 0, video: null, duration_s: pos(r.duration),
          author: { id: r.author_id ?? null, nickname: r.author ?? null, avatar_url: r.author_avatar_url ?? null, follower_count: pos(r.fans), verified: r.author_verified == null ? null : !!r.author_verified },
          stats: { likes: num(r.likes), collects: num(r.collects), comments: num(r.comments), shares: num(r.shares), plays: pos(r.plays), reads: num(r.reads), watch: num(r.watch) },
          published_at: r.published_at ?? null, fetched_at: r.created_at ?? null, completeness: comp, enrichable: comp.level !== 'full',
        },
      });
      if (top_items.length >= 10) break;
    }

    return {
      range: { days, platforms, generated_at: new Date().toISOString(), sample_total: rows.length, workspace_total: all.length },
      conclusions: conclusions.slice(0, 3), kpis, by_platform, by_keyword, by_form, collect_runs, publish_buckets,
      low_fans_points, low_fans_points_total: lowPointsAll.length,
      completeness, rules_snapshot: rules, top_items: top_items.slice(0, 10),
    };
  }

  /** 双窗变化聚合（P0-7）：抽屉与 insights 变化区共用，window 支持 3/7/14（默认 7） */
  trend(workspaceId: string, q: { window?: string } = {}) {
    const rules = this.rules(workspaceId);
    const rows = this.db.all('SELECT * FROM sources WHERE workspace_id = ?', workspaceId) as any[];
    return computeTrend(rows, rules, Number(q.window) || 7);
  }

  /**
   * 热词区（图8，单独接口异步加载）：上游 live/rising 透传，对外只说赛道趋势词、非官方热榜。
   * 只走 gxai_topics（成本 0）；网关未配置/通道失败逐平台降级明示，不拖垮整页。
   * 平台范围：显式 platforms 优先，否则工作台采集规则平台；最多 3 个平台防慢接口堆叠。
   */
  async hotWords(workspaceId: string, q: { platforms?: string } = {}) {
    const rules = this.rules(workspaceId);
    const requested = String(q.platforms ?? '').split(',').map((p) => p.trim()).filter(Boolean)
      .map((p) => normalizePlatform(p));
    void rules;
    const platforms = (requested.length ? requested : ['douyin', 'xiaohongshu', 'wechat'])
      .filter((p, i, arr) => arr.indexOf(p) === i).slice(0, 3);
    const generatedAt = new Date().toISOString();
    if (!this.gateway?.configured) {
      return {
        hot_words: [], generated_at: generatedAt, degraded: true,
        reason: '趋势词本轮未取到，作品分析不受影响，可稍后重新取词。',
        source_note: '按你的赛道整理的趋势词，不是平台官方热榜；热度值只在同平台内可比',
        per_platform: platforms.map((platform) => ({ platform, platform_label: platformLabel(platform as any), count: 0, error: '该平台本轮未取到' })),
      };
    }
    const cacheKey = `${workspaceId}|${platforms.join(',')}`;
    const cached = this.hotWordsCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
    const settled = await Promise.allSettled(
      platforms.map((platform) => this.gateway!.hotWords(platform, 15, { workspaceId })),
    );
    const hotWords: any[] = [];
    const perPlatform: any[] = [];
    settled.forEach((res, i) => {
      const platform = platforms[i];
      if (res.status === 'fulfilled') {
        const mapped = mapHotWords(res.value.words, platform);
        hotWords.push(...mapped);
        perPlatform.push({
          platform, platform_label: platformLabel(platform as any), count: mapped.length,
          channel: res.value.channel, cached: res.value.cached, fetched_at: res.value.fetched_at,
          notes: res.value.notes, error: null,
        });
      } else {
        // 上游错误原文只进日志，不上屏（可能带上游字样/登录态等内部信息）
        console.warn(`[hot-words] ${platform} 取词失败:`, String((res.reason as Error)?.message ?? res.reason ?? '热词通道失败').slice(0, 300));
        perPlatform.push({
          platform, platform_label: platformLabel(platform as any), count: 0,
          channel: null, cached: false, fetched_at: null, notes: [],
          error: '该平台本轮未取到',
        });
      }
    });
    const degraded = perPlatform.some((p) => p.error) || !hotWords.length;
    const value = {
      hot_words: hotWords.slice(0, 45),
      generated_at: generatedAt,
      degraded,
      reason: hotWords.length
        ? (perPlatform.some((p) => p.error) ? '部分平台本轮未取到，见下方各平台行。' : '')
        : '趋势词本轮未取到，作品分析不受影响，可稍后重新取词。',
      source_note: '按你的赛道整理的趋势词，不是平台官方热榜；热度值只在同平台内可比',
      per_platform: perPlatform,
    };
    if (hotWords.length) this.hotWordsCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }
}
