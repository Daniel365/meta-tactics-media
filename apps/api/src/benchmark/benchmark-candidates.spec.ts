/**
 * 七点 P1 对标候选单测。运行：cd apps/api && npx tsx src/benchmark/benchmark-candidates.spec.ts
 */
import assert from 'node:assert';
import { aggregateCandidates, type AuthorWork } from './benchmark-candidates.service';
import { parseProfileInput, profileUrlOf } from './benchmark-profile';

const nowMs = Date.now();
const recent = new Date(nowMs - 2 * 864e5).toISOString();
const work = (p: Partial<AuthorWork>): AuthorWork => ({
  platform: 'douyin', author_id: 'a1', name: '低粉作者', avatar_url: null,
  follower_count: 1000, likes: 5000, at: recent, title: 'AI 写作爆款', url: 'https://x/1', ...p,
});

// 四类理由：低粉 + 高产出 + 跨平台 + 黑马
const works: AuthorWork[] = [
  work({}), work({ title: '第二条', likes: 4000 }), work({ title: '第三条', likes: 3000 }),
  work({ platform: 'xiaohongshu', author_id: 'b'.repeat(24), likes: 2000 }),
  work({ author_id: 'a2', name: '普通作者', follower_count: 500000, likes: 100 }),
  work({ author_id: 'a3', name: '缺数据作者', follower_count: null, likes: null }),
];
const out = aggregateCandidates('ws1', works, {
  low_fans_max: 10000, low_fans_min_likes: 1000,
  dark_horse_names: new Set(['低粉作者']), now_ms: nowMs,
});
const douyin = out.find((c) => c.platform === 'douyin' && c.name === '低粉作者');
assert.ok(douyin, '低粉作者应入选');
assert.ok(douyin.reason_codes.includes('low_fans_hit'));
assert.ok(douyin.reason_codes.includes('cross_platform'), '同名跨平台应标记疑似同人');
assert.ok(douyin.reason_codes.includes('dark_horse'));
assert.equal(douyin.work_count, 3);
assert.equal(douyin.low_fans_hits, 3);
assert.ok(douyin.reasons.every((r) => /\d/.test(r)), '理由必须摆数字门槛');
assert.ok(!out.some((c) => c.name === '普通作者'), '无理由不推荐');
assert.ok(!out.some((c) => c.name === '缺数据作者'), '粉丝/点赞缺失不假零、不进判定');

// 已监控不推
const excluded = aggregateCandidates('ws1', works, {
  low_fans_max: 10000, low_fans_min_likes: 1000,
  monitored_keys: new Set(['douyin|a1']), now_ms: nowMs,
});
assert.ok(!excluded.some((c) => c.platform === 'douyin' && c.author_id === 'a1'));

// 高产出：近30天≥3 且中位进前25%
const many: AuthorWork[] = [];
for (let i = 0; i < 4; i++) many.push(work({ author_id: 'top', name: '高产作者', follower_count: 900000, likes: 9000 }));
for (let i = 0; i < 6; i++) many.push(work({ author_id: `low${i}`, name: `低产${i}`, follower_count: 900000, likes: 10 }));
const high = aggregateCandidates('ws1', many, { low_fans_max: 10000, low_fans_min_likes: 1000, now_ms: nowMs });
assert.ok(high.find((c) => c.name === '高产作者')?.reason_codes.includes('high_output'));

// 粘贴识别
assert.equal(parseProfileInput('https://www.douyin.com/user/MS4wLjABAAAAxyz').platform, 'douyin');
assert.equal(parseProfileInput('https://www.xiaohongshu.com/user/profile/' + 'a'.repeat(24)).platform, 'xiaohongshu');
assert.equal(parseProfileInput('a'.repeat(24)).platform, 'xiaohongshu');
assert.equal(parseProfileInput('某公众号', 'wechat').platform, 'wechat');
assert.equal(parseProfileInput('douyin_id_123', 'douyin').author_id, 'douyin_id_123');
assert.equal(parseProfileInput('https://mp.weixin.qq.com/s?__biz=Mz123&mid=1').author_id, 'Mz123');
assert.throws(() => parseProfileInput('https://v.douyin.com/abc/'), /识别不到账号/);
assert.throws(() => parseProfileInput('https://www.xiaohongshu.com/explore/123'), /识别不到账号/);
assert.throws(() => parseProfileInput('随便一段话'), /识别不了/);

// 查看主页：只认 sec_uid / hex userId，抖音号与公众号不拼假链接
assert.equal(profileUrlOf('douyin', 'MS4wLjABAAAAxyz'), 'https://www.douyin.com/user/MS4wLjABAAAAxyz');
assert.equal(profileUrlOf('xiaohongshu', 'a'.repeat(24)), `https://www.xiaohongshu.com/user/profile/${'a'.repeat(24)}`);
assert.equal(profileUrlOf('douyin', 'douyin_id_123'), '');
assert.equal(profileUrlOf('wechat', 'Mz123'), '');
assert.equal(profileUrlOf('douyin', ''), '');
assert.equal(douyin.profile_url, '', 'author_id 非 sec_uid 时不拼主页');

console.log('benchmark-candidates.spec: all assertions passed');
