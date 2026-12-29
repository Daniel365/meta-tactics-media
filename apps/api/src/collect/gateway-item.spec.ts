import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toVideoItem, unavailableReasonOf } from './gateway-item';

test('失效/下架/违规明确信号被识别，正常标题不误杀', () => {
  assert.ok(unavailableReasonOf('该作品已失效'));
  assert.ok(unavailableReasonOf('普通标题', { radar_review_excluded: true }));
  assert.ok(unavailableReasonOf('普通标题', { is_deleted: true }));
  assert.ok(unavailableReasonOf('普通标题', {}, { availability_status: 'unavailable', unavailable_reason: '已下架' }));
  assert.equal(unavailableReasonOf('平台通报违规账号处理结果'), null);
  assert.equal(unavailableReasonOf('普通标题', { status: 1 }), null);
});

test('小红书 heif 封面换 webp，避免浏览器解不了误报失效', () => {
  const v = toVideoItem({ id: 'x1', title: '笔记', media: [{ cover_url: 'https://sns-na-i27.xhscdn.com/a?imageView2/2/w/576/format/heif/q/58' }] }, 'keyword');
  assert.ok(v.cover_url.includes('format/webp'));
  assert.ok(!v.cover_url.includes('heif'));
});

test('toVideoItem 透传 unavailable_reason 与 published_at', () => {
  const v = toVideoItem({ id: '1', title: '该视频已下架', url: 'https://x/1', published_at: '2026-12-28T00:00:00.000Z', platform_fields: {} }, 'keyword');
  assert.ok(v.unavailable_reason);
  assert.equal(v.published_at, '2026-12-28T00:00:00.000Z');
});

test('统一模型新字段透传：form/cover/images/author/stats.reads/watch/completeness', () => {
  const v = toVideoItem({
    id: 'n1', platform: 'xiaohongshu', form: 'card_note', title: '图文笔记',
    cover: { url: 'https://sns-na-i27.xhscdn.com/c?format/heif' },
    images: [{ url: 'https://sns-na-i27.xhscdn.com/1?format/heif', width: 1080, height: 1440 }, { url: 'https://x/2.jpg' }],
    digest: '摘要', body: '文案正文',
    author: { id: 'u1', nickname: '作者', avatar_url: 'https://x/a.jpg', follower_count: 1200, verified: true },
    stats: { likes: 10, collects: 3, comments: 2, shares: 1, reads: 500, watch: 7 },
    completeness: { level: 'full', missing: [] },
  }, 'keyword');
  assert.equal(v.form, 'card_note');
  assert.equal(v.images?.length, 2);
  assert.ok(v.cover_url.includes('format/webp'));
  assert.equal(v.author.avatar_url, 'https://x/a.jpg');
  assert.equal(v.stats.reads, 500);
  assert.equal(v.stats.watch, 7);
  assert.equal(v.completeness?.level, 'full');
});

test('公众号旧 play 是阅读量：搬 reads、plays 清零不混装', () => {
  const v = toVideoItem({
    id: 'w2', platform: 'wechat', form: 'rich_article', title: '公众号',
    stats: { like: 530, play: 60709 },
  }, 'keyword');
  assert.equal(v.stats.reads, 60709);
  assert.equal(v.stats.plays, 0);
});

test('小红书视频笔记：类型信号透传，gxai 无信号标 form_probe', () => {
  const gxai = toVideoItem({
    id: 'xg1', platform: 'xiaohongshu', kind: 'note', form: 'card_note', title: '未知形态',
    cover: { url: 'https://x/c.jpg' }, images: [{ url: 'https://x/c.jpg' }], body: '文案',
    author: { id: 'u1', nickname: '作者', avatar_url: 'https://x/a.jpg' },
    platform_fields: { gxai_source: 'radar' },
    completeness: { level: 'full', missing: [] },
  }, 'keyword');
  assert.equal(gxai.form, 'card_note');
  assert.equal(gxai.form_probe, true);
  assert.ok(gxai.completeness?.missing.includes('form_probe'));
  assert.notEqual(gxai.completeness?.level, 'full');

  const typedVideo = toVideoItem({
    id: 'xv1', platform: 'xiaohongshu', kind: 'note', title: '视频无直链',
    cover: { url: 'https://x/c.jpg' }, images: [{ url: 'https://x/c.jpg' }],
    platform_fields: { workType: 'video' },
  }, 'keyword');
  assert.equal(typedVideo.form, 'short_video');
  assert.equal(typedVideo.upstream_type, 'video');
  assert.equal(typedVideo.form_probe, false);
  assert.ok(typedVideo.completeness?.missing.includes('video'));

  const normal = toVideoItem({
    id: 'xn1', platform: 'xiaohongshu', kind: 'note', title: '图文',
    images: [{ url: 'https://x/1.jpg' }, { url: 'https://x/2.jpg' }], body: '文案',
    platform_fields: { gxai_source: 'radar', type: 'normal' },
  }, 'keyword');
  assert.equal(normal.form, 'card_note');
  assert.equal(normal.form_probe, false);
});

test('旧字段回退：media 图片数组与 read_count 仍能读', () => {
  const v = toVideoItem({
    id: 'w1', platform: 'wechat', title: '公众号', read_count: 9000,
    media: [{ type: 'image', url: 'https://x/1.jpg' }, { type: 'image', url: 'https://x/2.jpg' }],
    stats: { like: 5 },
  }, 'keyword');
  assert.equal(v.form, 'rich_article');
  assert.equal(v.images?.length, 2);
  assert.equal(v.stats.reads, 9000);
  assert.equal(v.stats.likes, 5);
});
