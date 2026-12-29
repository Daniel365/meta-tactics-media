/**
 * 监控博主统一聚合单测。运行：cd apps/api && npx tsx src/benchmark/benchmark-aggregate.spec.ts
 */
import assert from 'node:assert';
import {
  aggregateAccount, conclusionOf, publishRhythm, topicPatterns, withMultipliers,
  type WorkRow,
} from './benchmark-aggregate';

const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 864e5).toISOString();
const work = (p: Partial<WorkRow>): WorkRow => ({
  work_key: `k${Math.random()}`, source_kind: 'sources', row_id: 'r', platform: 'douyin',
  form: 'short_video', title: '作品', url: 'https://x/1', cover_url: null,
  likes: 1000, reads: null, comments: null, collects: null, shares: null, plays: null,
  follower_count: 50000, topics: ['AI工具'], published_at: iso(10), fetched_at: iso(9),
  duration_s: null, video_url: null, body_excerpt: null, ...p,
});

// 倍数：8 条基线（中位 1000）后 6000 = 6x 强爆款；基线不足不算
const base = Array.from({ length: 8 }, (_, i) => work({ likes: 1000, published_at: iso(40 - i), title: `基线${i}` }));
const hit = work({ likes: 6000, published_at: iso(2), title: '爆款' });
const withM = withMultipliers([...base, hit]);
const hitM = withM.find((w) => w.title === '爆款')!;
assert.equal(hitM.baseline_sample, 8);
assert.equal(hitM.baseline_median, 1000);
assert.equal(hitM.multiplier, 6);
assert.equal(hitM.outlier_level, 'strong');
assert.ok(withM[0].multiplier === null && /基线积累中/.test(withM[0].multiplier_note), '基线不足明示积累');

// 形态分开：图卡不进视频基线
const mixed = withMultipliers([
  ...base,
  work({ form: 'card_note', platform: 'xiaohongshu', likes: 9000, published_at: iso(1), title: '图卡' }),
]);
assert.equal(mixed.find((w) => w.title === '图卡')!.multiplier, null, '跨形态不混算');

// 绝对下限：基线中位 10、作品 100（10x）但未达抖音下限 500，不报倍数
const tiny = withMultipliers([
  ...Array.from({ length: 8 }, (_, i) => work({ likes: 10, published_at: iso(40 - i) })),
  work({ likes: 100, published_at: iso(1), title: '小基数' }),
]);
const tinyM = tiny.find((w) => w.title === '小基数')!;
assert.equal(tinyM.multiplier, null);
assert.ok(/绝对下限/.test(tinyM.multiplier_note));

// 公众号用阅读不用点赞；缺失 null 不假零
const wechat = aggregateAccount([
  work({ platform: 'wechat', form: 'rich_article', likes: 5, reads: 20000, published_at: iso(3) }),
  work({ platform: 'wechat', form: 'rich_article', likes: 3, reads: null, published_at: iso(2) }),
], { platform: 'wechat', now_ms: now });
assert.equal(wechat.aggregate.median_performance, 20000, '公众号中位用阅读');
assert.equal(wechat.aggregate.metric_name, 'reads');
assert.equal(wechat.aggregate.work_count, 2);
const empty = aggregateAccount([], { platform: 'douyin', now_ms: now });
assert.equal(empty.aggregate.median_performance, null, '无作品中位 null 不假零');
assert.equal(empty.aggregate.follower_count, null);
assert.equal(empty.aggregate.completeness_pct, null);

// 聚合计数与倍数一致：近28天爆款数/最高倍数
const agg = aggregateAccount([...base, hit], { platform: 'douyin', period_days: 28, now_ms: now });
assert.equal(agg.aggregate.work_count, 9);
assert.equal(agg.aggregate.outlier_count, 1);
assert.equal(agg.aggregate.max_multiplier, 6);
assert.equal(agg.aggregate.median_performance, 1000);
assert.equal(agg.aggregate.best_performance, 6000);
assert.ok(agg.aggregate.baseline_ready);

// 选题模式 + 结论可追溯
const patterns = topicPatterns(agg.works, now);
assert.equal(patterns[0].topic, 'AI工具');
assert.ok(patterns[0].outlier_rate_pct !== null);
const concl = conclusionOf(agg.aggregate, patterns, 28);
assert.ok(/3x/.test(concl.text) && concl.evidence.length >= 2, '结论带证据');
const sparse = conclusionOf(empty.aggregate, [], 28);
assert.ok(/还没有/.test(sparse.text), '稀疏明说');

// 节奏只用发布时间：无 published_at 不进样本
const rhythm = publishRhythm(withMultipliers([
  work({ published_at: iso(14) }), work({ published_at: iso(7) }),
  work({ published_at: null, fetched_at: iso(1) }),
]), now);
assert.equal(rhythm.sample_count, 2);
assert.equal(rhythm.total_count, 3);
assert.ok(/相关不是因果/.test(rhythm.note));

console.log('benchmark-aggregate.spec PASS');
