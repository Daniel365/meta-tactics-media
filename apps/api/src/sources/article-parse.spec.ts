/**
 * 文章解析契约单测（网关未就绪时先以 §4 契约 mock 验证梦媒侧）。
 * 运行：cd apps/api && npx tsx src/sources/article-parse.spec.ts
 */
import assert from 'node:assert';
import {
  validateArticleUrls,
  mapArticlePlatform,
  humanizeParseError,
  toArticlePreview,
  articleDedupeKey,
  ARTICLE_PARSE_MAX,
} from './article-parse';

// 每行一链 + 分享文案抽链 + 坏行逐行拒绝不拖垮整批
const rows = validateArticleUrls({
  text: [
    'https://mp.weixin.qq.com/s/abc123',
    '好文分享 https://juejin.cn/post/7300000000000000000，快看',
    '不是链接的一行',
    'http://127.0.0.1:3101/admin',
    'https://mp.weixin.qq.com/s/abc123',
    '',
  ].join('\n'),
});
assert.equal(rows.length, 5);
assert.equal(rows[0].url, 'https://mp.weixin.qq.com/s/abc123');
assert.equal(rows[1].url, 'https://juejin.cn/post/7300000000000000000');
assert.match(rows[2].reason ?? '', /没有 http/);
assert.match(rows[3].reason ?? '', /内网/);
assert.match(rows[4].reason ?? '', /重复/);

// 篇数上限后端判，不信前端
const many = validateArticleUrls({
  urls: Array.from({ length: ARTICLE_PARSE_MAX + 2 }, (_, i) => `https://example.com/a/${i}`),
});
assert.equal(many.filter((r) => r.url).length, ARTICLE_PARSE_MAX);
assert.match(many[ARTICLE_PARSE_MAX].reason ?? '', /最多解析/);

// 平台映射：网关 wechat_mp → 梦媒 wechat；未知按域名兜底
assert.equal(mapArticlePlatform('wechat_mp'), 'wechat');
assert.equal(mapArticlePlatform('juejin'), 'juejin');
assert.equal(mapArticlePlatform('', 'https://zhuanlan.zhihu.com/p/1'), 'zhihu');
assert.equal(mapArticlePlatform('generic', 'https://blog.example.com/x'), 'other');

// 失败人话
assert.match(humanizeParseError('verification_required'), /验证/);
assert.match(humanizeParseError('login_required'), /登录/);
assert.equal(humanizeParseError('unknown_code', 'gateway: 上游 502'), '上游 502');

// §4 ParsedContent mock → 预览
const preview = toArticlePreview(
  {
    content_type: 'article',
    platform: 'wechat_mp',
    canonical_url: 'https://mp.weixin.qq.com/s/abc123',
    source_url: 'https://mp.weixin.qq.com/s/abc123?scene=1',
    title: '标题示例',
    author: { name: '作者甲' },
    publisher: { name: '示例公众号' },
    published_at: '2026-12-25T00:00:00+08:00',
    summary: null,
    markdown: '# 标题示例\n\n正文第一段，讲**重点**。\n\n![图](https://img.example.com/1.png)',
    text: '标题示例 正文第一段，讲重点。',
    cover_url: 'https://img.example.com/cover.png',
    images: [{ url: 'https://img.example.com/1.png', order: 1 }],
    word_count: 3200,
    provenance: { channel: 'direct_wechat', cache_hit: true },
  },
  'https://mp.weixin.qq.com/s/abc123?scene=1',
);
assert.equal(preview.platform, 'wechat');
assert.equal(preview.platform_label, '微信公众号');
assert.equal(preview.title, '标题示例');
assert.equal(preview.author, '作者甲');
assert.equal(preview.publisher, '示例公众号');
assert.equal(preview.word_count, 3200);
assert.equal(preview.image_count, 1);
assert.equal(preview.cache_hit, true);
assert.ok(!preview.excerpt.includes('!['), '摘要不带 markdown 图片语法');
assert.ok(preview.excerpt.includes('正文第一段'));

// 去重键：跟踪参数不算新篇，公众号定位参数保留
assert.equal(
  articleDedupeKey('https://juejin.cn/post/1?utm_source=share&from=timeline'),
  articleDedupeKey('https://juejin.cn/post/1/'),
);
assert.notEqual(
  articleDedupeKey('https://mp.weixin.qq.com/s?__biz=A&mid=1&idx=1&sn=x'),
  articleDedupeKey('https://mp.weixin.qq.com/s?__biz=A&mid=2&idx=1&sn=y'),
);

console.log('article-parse.spec: all assertions passed');
