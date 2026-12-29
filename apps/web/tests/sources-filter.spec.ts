import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSourcesFilterPatch } from '../app/composables/useSourcesFilter';

/** 图9下钻缺陷回归：空平台不得变「其他」，forms 精确形态透传 */
test('不带平台下钻：platforms 空串不产生 other', () => {
  const patch = normalizeSourcesFilterPatch({ platforms: '', keyword: '', kinds: '', forms: 'short_video', days: '近 7 天', sort: '' });
  assert.equal(patch.platforms, undefined);
  assert.deepEqual(patch.forms, ['short_video']);
  assert.equal(patch.days, '近 7 天');
});

test('结论卡/关键词/热词等不带平台下钻同样不出 other', () => {
  assert.equal(normalizeSourcesFilterPatch({ keyword: 'AI写作' }).platforms, undefined);
  assert.equal(normalizeSourcesFilterPatch({ platforms: [] }).platforms, undefined);
  assert.equal(normalizeSourcesFilterPatch({ platforms: ' , ' }).platforms, undefined);
  assert.deepEqual(normalizeSourcesFilterPatch({ platforms: 'douyin' }).platforms, ['douyin']);
});

test('forms 只认四形态，中文标签可归一，未知值忽略', () => {
  assert.deepEqual(normalizeSourcesFilterPatch({ forms: 'rich_article,图文笔记' }).forms, ['rich_article', 'card_note']);
  assert.equal(normalizeSourcesFilterPatch({ forms: 'unknown' }).forms, undefined);
});
