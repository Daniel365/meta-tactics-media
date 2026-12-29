/**
 * 网关定时采集三层契约对齐单测。
 * 运行：cd apps/api && npx tsx src/collect/gateway-proxy.spec.ts
 */
import assert from 'node:assert';
import { collectScheduleBody, isCollectBackoffError, radarUnchangedOf } from './gateway-proxy.service';

// 三层请求体：只带网关认的 trigger/schedule_tier/source，不带旧 incremental/free_only
assert.deepEqual(
  collectScheduleBody({ trigger: 'scheduled' }, { source: null, schedule_tier: 'hot_check' }),
  { trigger: 'scheduled', schedule_tier: 'hot_check' },
);
assert.deepEqual(
  collectScheduleBody({ trigger: 'scheduled' }, { source: 'gxai_topics', schedule_tier: 'gxai_radar' }),
  { trigger: 'scheduled', schedule_tier: 'gxai_radar', source: 'gxai_topics' },
);
assert.deepEqual(
  collectScheduleBody({ trigger: 'scheduled' }, { schedule_tier: 'keyword_full' }),
  { trigger: 'scheduled', schedule_tier: 'keyword_full' },
);
// 手动默认 manual、不带 tier，不碎缓存键
assert.deepEqual(collectScheduleBody({}, {}), { trigger: 'manual' });
assert.deepEqual(collectScheduleBody({ trigger: 'manual' }, {}), { trigger: 'manual' });

// 退避识别：只认 collect_backoff，风控限流不算退避
assert.equal(isCollectBackoffError({ collect_backoff: true }), true);
assert.equal(isCollectBackoffError({ detail: { collect_backoff: true, retry_after_at: 'x' } }), true);
assert.equal(isCollectBackoffError({ status: 429, detail: { risk_code: 'COLLECT_RISK_THROTTLED' } }), false);
assert.equal(isCollectBackoffError(new Error('boom')), false);

// 雷达未变：meta.radar_unchanged 优先
assert.equal(radarUnchangedOf({ meta: { radar_unchanged: true } }), true);
assert.equal(radarUnchangedOf({ meta: { radar_unchanged: false }, unchanged: true }), false);
assert.equal(radarUnchangedOf({ unchanged: true }), true);
assert.equal(radarUnchangedOf({ meta: {} }), false);
assert.equal(radarUnchangedOf(null), false);

console.log('gateway-proxy.spec ok');
