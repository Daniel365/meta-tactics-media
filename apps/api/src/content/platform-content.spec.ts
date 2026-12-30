import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksFromText, classifyDetailError, classifyDetailLink, completenessOf, deriveForm, detailDue, kindOfForm, parseManualPaste, sanitizeDetailReason, toAssets, videoDownloadEligible } from './platform-content';

test('存量 detail_reason 净化：带上游名的旧文案不展示', () => {
  assert.doesNotMatch(sanitizeDetailReason('genesis-gateway 评论接口暂不可用') ?? '', /genesis/i);
  assert.equal(sanitizeDetailReason('原作可能已删除/失效，详情取不到，不再自动补采'), '原作可能已删除/失效，详情取不到，不再自动补采');
  assert.equal(sanitizeDetailReason(''), null);
});

test('形态判定：平台+媒体事实，不靠页面猜', () => {
  assert.equal(deriveForm({ platform: 'xiaohongshu', image_count: 6 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu', has_video: true }), 'short_video');
  assert.equal(deriveForm({ platform: 'wechat', kind: 'work' }), 'rich_article');
  // 图片数量永不作形态证据：抖音无信号按平台默认视频，明确图文 kind 才落图卡
  assert.equal(deriveForm({ platform: 'douyin', image_count: 9 }), 'short_video');
  assert.equal(deriveForm({ platform: 'douyin', kind: 'image', image_count: 9 }), 'card_note');
  assert.equal(deriveForm({ kind: 'hot' }), 'hotspot');
  assert.equal(deriveForm({ form: 'rich_article', platform: 'douyin' }), 'rich_article');
  assert.equal(kindOfForm('card_note'), 'image');
});

test('小红书视频笔记五例：直链 > 类型 > 时长 > 图文信号 > 平台默认', () => {
  // ① kind=note + videoUrl → short_video
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', video_url: 'https://v/x.mp4' }), 'short_video');
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', form: 'card_note', has_video: true }), 'short_video');
  // ② 有图 + duration>0 → short_video
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', image_count: 3, duration_s: 42 }), 'short_video');
  // ③ type=video 无直链 → short_video + missing video
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'video' }), 'short_video');
  const noUrl = completenessOf({
    form: 'short_video', cover: toAssets(['https://x/c.jpg'])[0], video: null,
    author_avatar_url: 'https://x/a.jpg',
  });
  assert.deepEqual(noUrl.missing, ['video']);
  assert.notEqual(noUrl.level, 'full');
  // ④ type=normal 多图 → card_note（明确图文类型可推翻时长）
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'normal', image_count: 6 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', type: 'normal', duration_s: 42 }), 'card_note');
  // ⑤ 无信号 → card_note
  assert.equal(deriveForm({ platform: 'xiaohongshu', kind: 'note', image_count: 1 }), 'card_note');
  assert.equal(deriveForm({ platform: 'xiaohongshu' }), 'card_note');
});

test('form_probe：形态未探明判非 full，探明后不再带', () => {
  const probe = completenessOf({
    form: 'card_note', body: '文案', images: toAssets(['https://x/1.jpg']),
    author_avatar_url: 'https://x/a.jpg', form_probe: true,
  });
  assert.deepEqual(probe.missing, ['form_probe']);
  assert.equal(probe.level, 'summary');
  const confirmed = completenessOf({
    form: 'card_note', body: '文案', images: toAssets(['https://x/1.jpg']),
    author_avatar_url: 'https://x/a.jpg', form_probe: false,
  });
  assert.equal(confirmed.level, 'full');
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

test('手动粘贴净化：富文本只抽段落与图片，脚本/事件/javascript 链接不落库', () => {
  const html = '<section><h2>小节标题</h2><p onclick="alert(1)">第一段 &amp; 正文</p>'
    + '<script>alert(2)</script><p><img data-src="https://mmbiz.qpic.cn/a.jpg" alt="配图" onerror="alert(3)"></p>'
    + '<p><a href="javascript:alert(4)">链接文字</a>第二段</p>'
    + '<img src="javascript:alert(5)"></section>';
  const got = parseManualPaste({ html, text: '纯文本兜底不应优先' });
  assert.ok(got);
  assert.equal(got!.blocks[0].type, 'heading');
  assert.ok(got!.body.includes('第一段 & 正文'));
  assert.ok(got!.body.includes('链接文字第二段'));
  assert.ok(!got!.body.includes('alert'));
  assert.equal(got!.image_count, 1);
  assert.equal(got!.images[0].url, 'https://mmbiz.qpic.cn/a.jpg');
  assert.equal(got!.images[0].source, 'manual_paste');
  const imgAt = got!.blocks.findIndex((b) => b.type === 'image');
  assert.ok(imgAt > 1 && imgAt < got!.blocks.length - 1, '图片保留在段落之间');
  const plain = parseManualPaste({ text: '第一段。\n\n第二段。' });
  assert.equal(plain!.paragraph_count, 2);
  assert.equal(parseManualPaste({ text: '   ' }), null);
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


test('P1 分因与 download 资格：无令牌 vs 上游不给直链，仅手动 force 付费', () => {
  const blocked = classifyDetailError('小红书分享页被安全验证拦截（/404/sec_x）', 'xiaohongshu');
  assert.equal(blocked.status, 'upstream_blocked');
  assert.match(blocked.reason, /无分享令牌/);
  // 展示文案不暴露上游名/内部参数名
  assert.doesNotMatch(blocked.reason, /xsec_token|上游|genesis|gateway/i);
  assert.doesNotMatch(classifyDetailError('gateway: something broke').reason, /gateway|something/i);
  // 已判视频无直链 + force → 可调 download；自动永不调
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'short_video', force: true }), true);
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'short_video', force: false }), false);
  // 疑似视频（时长信号）也可；形态未探明图文不白烧
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'card_note', duration_s: 30, force: true }), true);
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'card_note', force: true }), false);
  // 已有直链不调；失效刷新（refresh）才调；本次已拿到新直链不重复调
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'short_video', video_url: 'https://v/x.mp4', force: true }), false);
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'short_video', video_url: 'https://v/x.mp4', force: true, refresh_video: true }), true);
  assert.equal(videoDownloadEligible({ platform: 'xiaohongshu', form: 'short_video', force: true, refresh_video: true, has_fresh_video_url: true }), false);
  assert.equal(videoDownloadEligible({ platform: 'douyin', form: 'short_video', force: true }), false);
});
