/**
 * 七点 P2 单测：趋势线不合成、同人人工确认合并/拆分、拆解进流水线带来源标记。
 * 运行：cd apps/api && npx tsx src/benchmark/benchmark-p2.spec.ts
 */
import assert from 'node:assert';
import { buildTrend } from './benchmark-snapshot.service';
import { groupSuspected, BenchmarkIdentityService, type IdentityMember } from './benchmark-identity.service';
import { AccountMonitorService } from './account-monitor.service';

// ---- 趋势：1 天样本不足不画线、不给 delta ----
const one = buildTrend([{ day: '2026-12-29', total: 96 }], 'total');
assert.equal(one.trend_ready, false);
assert.equal(one.delta, null);
assert.match(one.note, /样本不足/);

// ---- 趋势：有几天画几天，缺日只报 gap 不补点 ----
const three = buildTrend([
  { day: '2026-12-29', total: 120 },
  { day: '2026-12-27', total: 96 },
  { day: '2026-12-30', total: 121 },
], 'total');
assert.equal(three.trend_ready, true);
assert.equal(three.sample_days, 3);
assert.equal(three.points.length, 3, '不补造缺失日');
assert.equal(three.gap_days, 1);
assert.equal(three.delta, 25);
assert.deepEqual(three.points.map((p) => p.day), ['2026-12-27', '2026-12-29', '2026-12-30']);

// ---- 趋势：指标缺失 null 不假零，delta 为 null ----
const nullTrend = buildTrend([
  { day: '2026-12-28', median_likes: null },
  { day: '2026-12-29', median_likes: 500 },
], 'median_likes');
assert.equal(nullTrend.delta, null);

// ---- 同人：跨平台同名才疑似，同平台同名不合并提示 ----
const member = (p: Partial<IdentityMember>): IdentityMember => ({
  kind: 'monitor', platform: 'douyin', account_id: 'a1', candidate_id: null,
  author_id: 'x1', name: '同名作者', follower_count: 1000, ...p,
});
const groups = groupSuspected([
  member({}),
  member({ platform: 'xiaohongshu', account_id: 'a2', author_id: 'b'.repeat(24) }),
  member({ name: '只有抖音', account_id: 'a3' }),
  member({ name: '只有抖音', account_id: 'a4', author_id: 'x4' }),
]);
assert.equal(groups.length, 1);
assert.equal(groups[0].status, 'suspected');
assert.deepEqual(groups[0].platforms.sort(), ['douyin', 'xiaohongshu']);

// ---- 同人服务：确认→合并标记→拆出→解散→拒绝→恢复（内存假 DB 只实现用到的 SQL 形态）----
class FakeDb {
  accounts = [
    { id: 'a1', platform: 'douyin', external_uid: 'x1', name: '同名作者', followers: 1000, workspace_id: 'ws1' },
    { id: 'a2', platform: 'xiaohongshu', external_uid: 'b'.repeat(24), name: '同名作者', followers: 2000, workspace_id: 'ws1' },
  ];
  candidates: any[] = [];
  links: any[] = [];
  all(sql: string, ...args: any[]) {
    if (sql.includes('FROM video_intel_accounts')) return this.accounts.filter((a) => a.workspace_id === args[0]);
    if (sql.includes('FROM benchmark_candidates')) return this.candidates;
    if (sql.includes('FROM benchmark_identity_links')) return this.links.filter((l) => l.workspace_id === args[0]);
    return [];
  }
  get(sql: string, ...args: any[]) {
    if (sql.includes("status='confirmed'")) {
      return this.links.find((l) => l.workspace_id === args[0] && l.name_key === args[1] && l.status === 'confirmed');
    }
    if (sql.includes('FROM benchmark_identity_links')) {
      return this.links.find((l) => l.id === args[0] && l.workspace_id === args[1]);
    }
    return undefined;
  }
  run(sql: string, ...args: any[]) {
    if (sql.startsWith('INSERT INTO benchmark_identity_links')) {
      const [id, workspace_id, name_key, display_name, status, members_json, excluded_json, created_at, updated_at] = args;
      const old = this.links.find((l) => l.workspace_id === workspace_id && l.name_key === name_key);
      if (old) Object.assign(old, { display_name, status, members_json, excluded_json, updated_at });
      else this.links.push({ id, workspace_id, name_key, display_name, status, members_json, excluded_json, created_at, updated_at });
    } else if (sql.startsWith('DELETE FROM benchmark_identity_links')) {
      this.links = this.links.filter((l) => !(l.workspace_id === args[0] && l.name_key === args[1]));
    }
    return { changes: 1 };
  }
}
const fakeDb = new FakeDb();
const identity = new BenchmarkIdentityService(fakeDb as any);
assert.equal(identity.list('ws1').suspected.length, 1, '未确认前只是疑似');
assert.equal(identity.identityOf('ws1', 'a1', '同名作者'), null, '未确认不自动合并');
const confirmed = identity.confirm('ws1', '同名作者');
assert.equal(confirmed.status, 'confirmed');
assert.equal(identity.list('ws1').confirmed.length, 1);
assert.ok(identity.identityOf('ws1', 'a1', '同名作者')?.identity_platforms.includes('xiaohongshu'));
// 拆出小红书成员：只剩抖音 → 整组转 split，不再提示
const splitOne = identity.split('ws1', confirmed.id, 'monitor:a2');
assert.equal(splitOne.status, 'split');
assert.equal(identity.list('ws1').suspected.length, 0, '拆分后不反复提示');
assert.equal(identity.list('ws1').dismissed.length, 1);
// 恢复提示 → 重新疑似 → 拒绝 → 不再提示
identity.reset('ws1', '同名作者');
assert.equal(identity.list('ws1').suspected.length, 1);
identity.reject('ws1', '同名作者');
assert.equal(identity.list('ws1').suspected.length, 0);
assert.throws(() => identity.confirm('ws1', '不存在的人'), /不存在/);

// ---- 拆解进流水线：后端重算角度、来源标记、复用防连点、非法角度拒绝 ----
class MonitorFakeDb {
  account = { id: 'm1', workspace_id: 'ws1', name: '对标作者', platform: 'douyin', external_uid: 'x1', url: '', followers: 5000, note: '手动添加', source: 'manual', status: 'active' };
  handoffs: any[] = [];
  threads = new Map<string, any>();
  all(sql: string) {
    if (sql.includes('FROM video_intel ') || sql.includes('FROM video_intel\n')) {
      return [{ id: 'v1', aweme_id: 'aw1', title: '爆款标题示例', hashtags: '["AI写作"]', url: 'https://x/1', cover_url: '', likes: 9000, comments: 10, author_followers: 5000, author_nickname: '对标作者', author_avatar_url: '', fetched_at: new Date().toISOString() }];
    }
    if (sql.includes('FROM sources')) return [];
    if (sql.includes('FROM benchmark_report_handoffs')) return this.handoffs;
    return [];
  }
  get(sql: string, ...args: any[]) {
    if (sql.includes('FROM video_intel_accounts')) return this.account;
    if (sql.includes('FROM benchmark_report_handoffs')) {
      return this.handoffs.find((h) => h.workspace_id === args[0] && h.account_id === args[1] && h.source_work_key === args[2] && h.target === args[3]);
    }
    if (sql.includes('FROM content_threads')) return this.threads.get(args[0]);
    return undefined;
  }
  run(sql: string, ...args: any[]) {
    if (sql.startsWith('INSERT INTO benchmark_report_handoffs')) {
      const [id, workspace_id, account_id, angle_index, source_work_key, angle, evidence, source_url, target, thread_id, created_at] = args;
      const old = this.handoffs.find((h) => h.workspace_id === workspace_id && h.account_id === account_id && h.angle_index === angle_index && h.target === target);
      if (old) Object.assign(old, { source_work_key, angle, evidence, source_url, thread_id });
      else this.handoffs.push({ id, workspace_id, account_id, angle_index, source_work_key, angle, evidence, source_url, target, thread_id, created_at });
    } else if (sql.startsWith('DELETE FROM benchmark_report_handoffs')) {
      this.handoffs = this.handoffs.filter((h) => !(h.workspace_id === args[0] && h.account_id === args[1] && h.source_work_key === args[2] && h.target === args[3]));
    }
    return { changes: 1 };
  }
}
const mdb = new MonitorFakeDb();
let created = 0;
const fakePipeline = {
  createFromHandoff: (_ws: string, dto: any) => {
    created += 1;
    const threadId = `thread-${created}`;
    mdb.threads.set(threadId, { id: threadId, ...dto });
    return { ok: true, threadId, title: dto.title, source_origin: dto.source_origin };
  },
};
const monitors = new AccountMonitorService(
  mdb as any, {} as any, { invalidate: () => {} } as any,
  undefined, { accountTrend: () => ({ sample_days: 1, trend_ready: false, points: [] }) } as any,
  undefined, fakePipeline as any,
);
const report = monitors.report('ws1', 'm1');
assert.equal(report.reusable_angles.length, 1);
assert.equal(report.snapshot_trend.sample_days, 1);
const first = monitors.toPipeline('ws1', 'm1', { angle_index: 0, target: 'writing', angle: '前端伪造的角度不应被采信' });
assert.equal(first.source_origin, 'benchmark_report');
assert.equal(first.reused, false);
assert.match(first.href, /from=benchmark_report/);
assert.ok(!mdb.handoffs[0].angle.includes('前端伪造'), '角度后端重算，不信前端');
const second = monitors.toPipeline('ws1', 'm1', { angle_index: 0, target: 'writing' });
assert.equal(second.reused, true, '连点复用已建流水线');
assert.equal(second.thread_id, first.thread_id);
assert.equal(created, 1);
const repurpose = monitors.toPipeline('ws1', 'm1', { angle_index: 0, target: 'repurpose' });
assert.match(repurpose.href, /^\/repurpose\?content=/);
assert.throws(() => monitors.toPipeline('ws1', 'm1', { angle_index: 9 }), /不存在/);
assert.throws(() => monitors.toPipeline('ws1', 'm1', { angle_index: -1 }), /不存在/);
assert.throws(() => monitors.toPipeline('ws1', 'm1', { source_work_key: 'sources:nope' }), /不存在/);

console.log('benchmark-p2.spec: all assertions passed');
