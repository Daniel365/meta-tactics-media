/**
 * 热点分析聚合单测。运行：cd apps/api && npx tsx src/sources/sources-analysis.spec.ts
 */
import assert from 'node:assert';
import { SourcesAnalysisService, percentile, nativeMetricOf } from './sources-analysis.service';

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
const fakeDb: any = {
  get: () => ({ collect_rules: JSON.stringify({ keywords: ['AI 写作', '零产出词'], low_fans_max: 10000, low_fans_min_likes: 1000 }) }),
  all: (sql: string) => (sql.includes('source_images') ? [] : rows),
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
// 滚动窗边缘日（6.9 天前，仍在近 7 天内）必须进发布时间桶，桶和 + 时间未知 = 总数
const edgeRow = { ...rows[0], id: '4', published_at: new Date(Date.now() - 6.9 * 864e5).toISOString() };
const edgeDb: any = { get: fakeDb.get, all: (sql: string) => (sql.includes('source_images') ? [] : [edgeRow]) };
const edgeOut: any = new SourcesAnalysisService(edgeDb).analysis('ws1', { days: '7' });
assert.equal(edgeOut.kpis.total, 1);
assert.equal(edgeOut.publish_buckets.reduce((n: number, b: any) => n + b.total, 0) + edgeOut.kpis.published_at_missing, 1);
console.log('sources-analysis.spec ok');
