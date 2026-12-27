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
