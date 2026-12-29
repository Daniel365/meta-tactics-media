/**
 * 热点分析聚合单测。运行：cd apps/api && npx tsx src/sources/sources-analysis.spec.ts
 */
import assert from 'node:assert';
import { SourcesAnalysisService, percentile, nativeMetricOf, mapHotWords, computeTrend } from './sources-analysis.service';

assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
assert.equal(percentile([], 0.5), null);
assert.equal(nativeMetricOf('wechat', []).key, 'reads');
assert.equal(nativeMetricOf('douyin', []).key, 'likes');

const now = new Date().toISOString();
const rows = [
  { id: '1', platform: 'douyin', form: 'short_video', kind: 'work', title: 'AI 写作爆款', author: 'a', url: 'https://x/1', fans: 1000, likes: 5000, reads: null, published_at: now, created_at: now, cover_url: 'https://img/1', video_url: 'https://v/1', fulltext: 'x'.repeat(60), topics_json: '[]', completeness_json: null },
  { id: '2', platform: 'douyin', form: 'short_video', kind: 'work', title: '普通', author: 'b', url: 'https://x/2', fans: null, likes: null, reads: null, published_at: now, created_at: now, cover_url: '', video_url: '', fulltext: '', topics_json: '[]', completeness_json: null },
  { id: '3', platform: 'wechat', form: 'rich_article', kind: 'work', title: 'AI 写作长文', author: 'c', url: 'https://mp.weixin.qq.com/s/3', fans: null, likes: 10, reads: 20000, published_at: now, created_at: now, cover_url: '', video_url: '', fulltext: '', topics_json: '[]', completeness_json: null },
];
const runRows = [
  { id: 'run2', workspace_id: 'ws1', started_at: now, finished_at: now, mode: 'rules', fetched: 20, added: 3, updated: 2, filtered_exclude: 1, filtered_min_likes: 10, filtered_min_reads: 0, filtered_days: 4, filtered_unavailable: 0, degraded: 0, channel_summary: JSON.stringify({ per_platform: { douyin: { fetched: 20 } }, cost_fen: 12, cache_hits: 1 }) },
  { id: 'run1', workspace_id: 'ws1', started_at: now, finished_at: now, mode: 'hot', fetched: 5, added: 0, updated: 0, filtered_exclude: 0, filtered_min_likes: 5, filtered_min_reads: 0, filtered_days: 0, filtered_unavailable: 0, degraded: 1, channel_summary: '{}' },
];
const fakeDb: any = {
  get: () => ({ collect_rules: JSON.stringify({ keywords: ['AI 写作', '零产出词'], low_fans_max: 10000, low_fans_min_likes: 1000 }) }),
  all: (sql: string) => (sql.includes('source_images') ? [] : sql.includes('collect_runs') ? runRows : rows),
};
const out: any = new SourcesAnalysisService(fakeDb).analysis('ws1', { days: '7' });
assert.equal(out.kpis.total, 3);
assert.equal(out.kpis.low_fans_count, 1);
const wechat = out.by_platform.find((p: any) => p.platform === 'wechat');
assert.equal(wechat.native_metric, 'reads');
assert.equal(wechat.median, 20000); // 公众号只出阅读，不混点赞
const douyin = out.by_platform.find((p: any) => p.platform === 'douyin');
assert.equal(douyin.metric_sample, 1); // null 点赞不进分位
assert.equal(douyin.median, 5000);
assert.equal(out.by_keyword.find((k: any) => k.keyword === '零产出词').count, 0);
assert.equal(out.by_keyword.find((k: any) => k.keyword === 'AI 写作').count, 2);
assert.ok(out.conclusions.length >= 1 && out.conclusions.length <= 3);
assert.equal(out.low_fans_points.length, 1); // 缺粉丝不进散点
assert.ok(out.top_items.length >= 2);
// 图9 形态构成：短视频 2 / 长文 1，热点线索 0 时不出现假扇区
assert.equal(out.by_form.find((f: any) => f.form === 'short_video').count, 2);
assert.equal(out.by_form.find((f: any) => f.form === 'rich_article').share_of_works, 1 / 3);
assert.ok(!out.by_form.some((f: any) => f.form === 'hotspot'));
// 图9下钻带 forms 精确形态（短视频/长文不再都压成「具体作品」）
assert.deepEqual(out.by_form.find((f: any) => f.form === 'short_video').drill, { forms: ['short_video'] });
assert.deepEqual(out.by_form.find((f: any) => f.form === 'rich_article').drill, { forms: ['rich_article'] });
// 发布时间缺失进样本（选题页同口径保留）；原始 form 缺失按列表同款 deriveForm 派生，不落 unknown
const missingRow = { ...rows[2], id: '5', form: null, published_at: null };
const missingDb: any = { get: fakeDb.get, all: (sql: string) => (sql.includes('source_images') || sql.includes('collect_runs') ? [] : [missingRow]) };
const missingOut: any = new SourcesAnalysisService(missingDb).analysis('ws1', { days: '7' });
assert.equal(missingOut.kpis.total, 1);
assert.equal(missingOut.kpis.published_at_missing, 1);
assert.equal(missingOut.by_form.find((f: any) => f.form === 'rich_article').count, 1); // wechat 平台默认长文，与列表一致
// 图7 批次：数字原样透传、filtered_total 后端算、成本不下发创作者
assert.equal(out.collect_runs.length, 2);
assert.equal(out.collect_runs[0].fetched, 20);
assert.equal(out.collect_runs[0].filtered_total, 15);
assert.equal(out.collect_runs[0].channel_summary.cost_fen, undefined);
assert.equal(out.collect_runs[1].degraded, true);
// 图8 热词映射：来源标记、null 不假零、去重
const mapped = mapHotWords([
  { word: 'AI智能体', hot_value: 88, rank: 1, platform_fields: { live: { word: 'AI智能体' } } },
  { word: 'AI智能体', hot_value: 1, rank: 2, platform_fields: { live: {} } },
  { word: '一人公司', hot_value: null, rank: null, platform_fields: { rising: {}, cross_platform: true } },
], 'douyin');
assert.equal(mapped.length, 2);
assert.equal(mapped[0].source, 'gxai_radar');
assert.equal(mapped[1].source, 'gxai_rising');
assert.equal(mapped[1].hot_value, null);
// 滚动窗边缘日（6.9 天前，仍在近 7 天内）必须进发布时间桶，桶和 + 时间未知 = 总数
const edgeRow = { ...rows[0], id: '4', published_at: new Date(Date.now() - 6.9 * 864e5).toISOString() };
const edgeDb: any = { get: fakeDb.get, all: (sql: string) => (sql.includes('source_images') || sql.includes('collect_runs') ? [] : [edgeRow]) };
const edgeOut: any = new SourcesAnalysisService(edgeDb).analysis('ws1', { days: '7' });
assert.equal(edgeOut.kpis.total, 1);
assert.equal(edgeOut.publish_buckets.reduce((n: number, b: any) => n + b.total, 0) + edgeOut.kpis.published_at_missing, 1);
// P0-7 双窗 trend：手算对账。now 固定，近7天 vs 前7天
{
  const t0 = new Date('2026-12-29T12:00:00+08:00').getTime();
  const day = 864e5;
  const mk = (id: string, platform: string, title: string, daysAgo: number | null, extra: any = {}) => ({
    id, platform, title, digest: '', author: 'a', topics_json: '[]',
    published_at: daysAgo == null ? null : new Date(t0 - daysAgo * day).toISOString(),
    likes: 100, fans: 50000, reads: null, ...extra,
  });
  const tRows = [
    // AI写作：本期抖音4+小红书0，上期抖音1 -> 跨平台机会(抖音热/小红书冷)需小红书列存在
    mk('a1','douyin','AI写作教程',1,{likes:5000,fans:1000}),
    mk('a2','douyin','AI写作实操',2), mk('a3','douyin','AI写作避坑',3), mk('a4','douyin','AI写作复盘',6),
    mk('a5','douyin','AI写作旧文',10),
    // 数字人：本期小红书2，上期小红书2 -> 持平
    mk('b1','xiaohongshu','数字人带货',1), mk('b2','xiaohongshu','数字人口播',4),
    mk('b3','xiaohongshu','数字人旧1',8), mk('b4','xiaohongshu','数字人旧2',12),
    // 零产出词无行；缺失时间行不进双窗
    mk('c1','douyin','AI写作无时间',null),
    mk('d1','wechat','AI写作长文',2,{likes:10,reads:20000}),
  ];
  const trend = computeTrend(tRows, { keywords: ['AI写作','数字人','零产出词'], low_fans_max: 10000, low_fans_min_likes: 1000 }, 7, t0);
  const ai = trend.themes.find((t: any) => t.keyword === 'AI写作');
  assert.equal(ai.current, 5); // 抖音4+公众号1，无时间行不算
  assert.equal(ai.previous, 1);
  assert.equal(ai.diff, 4);
  assert.equal(ai.by_platform.find((x: any) => x.platform === 'douyin').current, 4);
  assert.equal(ai.by_platform.find((x: any) => x.platform === 'xiaohongshu').current, 0);
  assert.ok(ai.cross_platform); // 抖音4 vs 小红书0
  assert.equal(ai.low_fans_current, 1);
  assert.equal(ai.reference.id, 'a1'); // 低粉爆款优先作参考原作
  const dh = trend.themes.find((t: any) => t.keyword === '数字人');
  assert.equal(dh.current, 2); assert.equal(dh.previous, 2); assert.equal(dh.diff, 0);
  assert.equal(trend.themes.find((t: any) => t.keyword === '零产出词').current, 0);
  assert.equal(trend.sample.published_at_missing, 1);
  assert.equal(trend.sample.current_total, 7);
  assert.equal(trend.sample.previous_total, 3);
  assert.ok(trend.conclusion.includes('AI写作'));
  assert.ok(!JSON.stringify(trend).includes('%')); // 不用百分比造势
  assert.ok(trend.suggestions.length >= 1 && trend.suggestions[0].reference);
  // 样本不足降级：只有本期1条
  const thin = computeTrend([mk('x1','douyin','AI写作',1)], { keywords: ['AI写作'], low_fans_max: 10000, low_fans_min_likes: 1000 }, 7, t0);
  assert.equal(thin.sample.sufficient, false);
  assert.ok(thin.conclusion.includes('样本还不够'));
  assert.equal(thin.themes[0].sufficient, false);
}
console.log('sources-analysis.spec ok');
