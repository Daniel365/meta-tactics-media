import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksFromText, classifyDetailError, classifyDetailLink, completenessOf, deriveForm, detailDue, kindOfForm, toAssets } from './platform-content';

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

test('详情降级分类：无效链接不打上游，壳页/安全页/失效分开停手', () => {
  assert.equal(classifyDetailLink('douyin', 'https://example.com/e2e-1', '')?.status, 'invalid_link');
  assert.equal(classifyDetailLink('douyin', 'https://www.douyin.com/video/null', 'null')?.status, 'invalid_link');
  assert.equal(classifyDetailLink('douyin', 'https://www.douyin.com/video/7723183108085927218', '7723183108085927218'), null);
  assert.equal(classifyDetailLink('xiaohongshu', 'https://www.xiaohongshu.com/explore/6b28a2950000000014022b64', ''), null);
  assert.equal(classifyDetailLink('xiaohongshu', '', '')?.status, 'invalid_link');
  assert.equal(classifyDetailError('未找到 _ROUTER_DATA').status, 'risk_shell');
  assert.equal(classifyDetailError('小红书分享页被安全验证拦截（/404/sec_x）').status, 'upstream_blocked');
  assert.equal(classifyDetailError('作品不存在').status, 'not_found');
  assert.equal(detailDue('invalid_link', null), false);
  assert.equal(detailDue('upstream_blocked', new Date(Date.now() + 86400e3).toISOString()), false);
  assert.equal(detailDue('upstream_blocked', new Date(Date.now() - 1000).toISOString()), true);
  assert.equal(detailDue(null, null), true);
});
