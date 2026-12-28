import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInheritedCardImages, inheritedCardSequence, insertInheritedArticleImages, sourceRefOf,
  type InheritedAssets,
} from './repurpose.service';

const assets: InheritedAssets = {
  source_id: 'src1', platform: 'xiaohongshu', form: 'card_note',
  url: 'https://www.xiaohongshu.com/explore/x', author: '作者甲',
  cover_url: 'https://img/cover.jpg',
  images: [
    { url: 'https://img/cover.jpg', width: 900, height: 1200, position_ratio: 0 },
    { url: 'https://img/2.jpg', width: null, height: null, position_ratio: 0.5 },
    { url: 'https://img/3.jpg', width: null, height: null, position_ratio: 1 },
  ],
  topics: ['效率'],
};

test('图卡继承：封面打头去重，逐卡原图 ready，缺图留 planned', () => {
  assert.deepEqual(inheritedCardSequence(assets), [
    'https://img/cover.jpg', 'https://img/2.jpg', 'https://img/3.jpg',
  ]);
  const cards = Array.from({ length: 5 }, (_, i) => ({ index: i + 1, image_url: '', status: 'planned' }));
  const got = applyInheritedCardImages(cards, assets);
  assert.equal(got.inherited_count, 3);
  assert.equal(got.cards[0].image_url, 'https://img/cover.jpg');
  assert.equal(got.cards[0].image_source, 'inherited');
  assert.equal(got.cards[0].status, 'ready');
  assert.equal(got.cards[4].image_url, '');
  assert.equal(got.cards[4].status, 'planned');
  assert.equal(applyInheritedCardImages(cards, null).inherited_count, 0);
});

test('长文继承：配图按原位置比例插入，不堆文末，超额截断', () => {
  const blocks = [
    { type: 'paragraph', text: '一' }, { type: 'paragraph', text: '二' },
    { type: 'paragraph', text: '三' }, { type: 'paragraph', text: '四' },
  ];
  const got = insertInheritedArticleImages(blocks, assets, 2);
  assert.equal(got.inherited_count, 2);
  const imgAt = got.blocks.map((b, i) => (b.type === 'image' ? i : -1)).filter((i) => i >= 0);
  assert.equal(imgAt.length, 2);
  assert.ok(imgAt[0] < got.blocks.length - 1, '第一张不在文末');
  assert.equal(got.blocks[imgAt[0]].source, 'original');
  assert.equal(got.blocks[imgAt[0]].image_source, 'inherited');
  const ref = sourceRefOf(assets, 2);
  assert.equal(ref.inherited_count, 2);
  assert.equal(ref.image_count, 3);
  assert.equal(sourceRefOf(null, 0), null);
});

test('继承已转存图：/api/images 自有地址不被过滤，original_url 保留', () => {
  const stored = `/api/images/${'d'.repeat(64)}.jpg`;
  const a: InheritedAssets = {
    ...assets,
    cover_url: stored,
    cover_original_url: 'https://mmbiz.qpic.cn/cover/0',
    images: [{ url: stored, original_url: 'https://mmbiz.qpic.cn/cover/0', width: null, height: null, position_ratio: 0 }],
  };
  assert.deepEqual(inheritedCardSequence(a), [stored]);
  const got = applyInheritedCardImages([{ index: 1, image_url: '', status: 'planned' }], a);
  assert.equal(got.cards[0].image_url, stored);
  assert.equal(got.cards[0].original_url, 'https://mmbiz.qpic.cn/cover/0');
  const ref = sourceRefOf(a, 1, {
    map: {}, transferred_count: 1, kept_external_count: 0, already_stored_count: 0, total_count: 1,
  });
  assert.equal(ref.image_transfer.transferred_count, 1);
  assert.equal(ref.cover_original_url, 'https://mmbiz.qpic.cn/cover/0');
});
