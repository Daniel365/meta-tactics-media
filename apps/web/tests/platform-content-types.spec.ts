import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveForm, normalizeContent } from '../app/components/platform-content/types';

/** 小红书视频笔记五例（与网关 deriveContentForm / 梦媒 deriveForm 同口径） */
test('前端形态判定五例：直链 > 类型 > 时长 > 图文信号 > 平台默认', () => {
  // ① kind=note + videoUrl → short_video
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', video_url: 'https://v/x.mp4' }), 'short_video');
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', form: 'card_note', video: { url: 'https://v/x.mp4' } }), 'short_video');
  // ② 有图 + duration>0 → short_video（图片数量不作证据）
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', image_count: 3, duration_s: 42 }), 'short_video');
  // ③ type=video 无直链 → short_video（缺直链由 completeness 明示）
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'video' }), 'short_video');
  const noUrl = normalizeContent({
    platform: 'xiaohongshu', kind: 'note', type: 'video', title: '视频无直链',
    completeness: { level: 'summary', missing: ['video'] },
  });
  assert.equal(noUrl.form, 'short_video');
  assert.ok(noUrl.completeness.missing.includes('video'));
  // ④ type=normal 多图 → card_note（明确图文类型可推翻时长）
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'normal', image_count: 6 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'normal', duration_s: 42 }), 'card_note');
  // ⑤ 无信号 → card_note
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', image_count: 1 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu' }), 'card_note');
});
