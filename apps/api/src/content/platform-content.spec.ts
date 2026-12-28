import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksFromText, completenessOf, deriveForm, kindOfForm, toAssets } from './platform-content';

test('形态判定：平台+媒体事实，不靠页面猜', () => {
  assert.equal(deriveForm({ platform: 'xiaohongshu', image_count: 6 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu', has_video: true }), 'short_video');
  assert.equal(deriveForm({ platform: 'wechat', kind: 'work' }), 'rich_article');
  assert.equal(deriveForm({ platform: 'douyin', image_count: 9 }), 'card_note');
  assert.equal(deriveForm({ kind: 'hot' }), 'hotspot');
  assert.equal(deriveForm({ form: 'rich_article', platform: 'douyin' }), 'rich_article');
  assert.equal(kindOfForm('card_note'), 'image');
});

test('完整度：缺什么明说，摘要级不冒充完整', () => {
  const c = completenessOf({ form: 'card_note', digest: '摘要', cover: null, images: [], body: null });
  assert.equal(c.level, 'summary');
  assert.deepEqual(c.missing, ['images', 'body', 'author_avatar']);
  const full = completenessOf({
    form: 'rich_article', body: '正文', cover: toAssets(['https://x/c.jpg'])[0],
    author_avatar_url: 'https://x/a.jpg',
  });
  assert.equal(full.level, 'full');
});

test('块序列：内文图按位置进块，未定位图补文末不丢', () => {
  const images = toAssets(['https://x/1.jpg', 'https://x/2.jpg']);
  const blocks = blocksFromText('## 小节\n\n第一段\n\n![图注](https://x/1.jpg)\n\n- 甲\n- 乙', images);
  assert.equal(blocks?.[0].type, 'heading');
  assert.ok(blocks?.some((b) => b.type === 'image' && b.caption === '图注'));
  assert.ok(blocks?.some((b) => b.type === 'list'));
  const last = blocks?.[blocks.length - 1];
  assert.equal(last?.type, 'image');
});
