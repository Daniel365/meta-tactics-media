/**
 * 选题定时采集判定单测。运行：cd apps/api && npx tsx src/sources/topic-collect-schedule.spec.ts
 */
import assert from 'node:assert';
import { decideTopicCollect, nextSyncAt, parseWorkspaceList } from './topic-collect-schedule.service';

const H = 3600_000;
const M = 60_000;
const now = Date.parse('2026-12-29T12:00:00.000Z');
const iso = (t: number) => new Date(t).toISOString();
const base = {
  now_ms: now, interval_minutes: 30, full_interval_hours: 12,
  budget_exceeded: false, retry_at: null,
};

// 从未采过：到期且全量
let d = decideTopicCollect({ ...base, last_ok_at: null, last_full_ok_at: null });
assert.equal(d.due, true); assert.equal(d.mode, 'rules');

// 10 分钟前刚同步、全量 1 小时前：未到期
 d = decideTopicCollect({ ...base, last_ok_at: iso(now - 10 * M), last_full_ok_at: iso(now - H) });
assert.equal(d.due, false); assert.equal(d.reason, 'not_due');

// 31 分钟前同步、全量 1 小时前：增量到期
 d = decideTopicCollect({ ...base, last_ok_at: iso(now - 31 * M), last_full_ok_at: iso(now - H) });
assert.equal(d.due, true); assert.equal(d.mode, 'incremental');

// 全量满 12 小时：全量到期
 d = decideTopicCollect({ ...base, last_ok_at: iso(now - 31 * M), last_full_ok_at: iso(now - 12 * H) });
assert.equal(d.due, true); assert.equal(d.mode, 'rules'); assert.equal(d.full_due, true);

// 全量到期但日预算超限：降级增量只免费，且标 budget_downgraded（不推进 last_full_ok）
 d = decideTopicCollect({ ...base, budget_exceeded: true, last_ok_at: iso(now - 31 * M), last_full_ok_at: iso(now - 13 * H) });
assert.equal(d.due, true); assert.equal(d.mode, 'incremental'); assert.equal(d.budget_downgraded, true);

// 失败重试闸门未过：不到期（手动立即跑可越过）
 d = decideTopicCollect({ ...base, retry_at: iso(now + 20 * M), last_ok_at: iso(now - 2 * H), last_full_ok_at: iso(now - H) });
assert.equal(d.due, false); assert.equal(d.reason, 'retry_gate');
 d = decideTopicCollect({ ...base, force: true, retry_at: iso(now + 20 * M), last_ok_at: iso(now - M), last_full_ok_at: iso(now - H) });
assert.equal(d.due, true); assert.equal(d.mode, 'incremental');

// 下次同步明示：关停为 null；闸门优先；否则 last_ok + 间隔
assert.equal(nextSyncAt({ enabled: false, now_ms: now, last_ok_at: iso(now), retry_at: null, interval_minutes: 30 }), null);
assert.equal(nextSyncAt({ enabled: true, now_ms: now, last_ok_at: iso(now - 2 * H), retry_at: iso(now + 20 * M), interval_minutes: 30 }), iso(now + 20 * M));
assert.equal(nextSyncAt({ enabled: true, now_ms: now, last_ok_at: iso(now - 10 * M), retry_at: null, interval_minutes: 30 }), iso(now + 20 * M));
assert.equal(nextSyncAt({ enabled: true, now_ms: now, last_ok_at: null, retry_at: null, interval_minutes: 30 }), iso(now));

assert.deepEqual(parseWorkspaceList(' ws-a, ws-b，ws-c '), ['ws-a', 'ws-b', 'ws-c']);
assert.deepEqual(parseWorkspaceList(''), []);

console.log('topic-collect-schedule.spec ok');
