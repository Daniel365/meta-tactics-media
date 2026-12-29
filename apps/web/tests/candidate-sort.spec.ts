import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextCandidateSort, sortCandidates } from '../app/components/sources/candidateSort.ts';

const rows = [
  { id: 'a', follower_count: 500, median_likes: 100, best_likes: 900, work_count: 2, low_fans_hits: 1 },
  { id: 'b', follower_count: null, median_likes: 300, best_likes: 300, work_count: 3, low_fans_hits: 0 },
  { id: 'c', follower_count: 9000, median_likes: null, best_likes: null, work_count: 1, low_fans_hits: 0 },
  { id: 'd', follower_count: 0, median_likes: 0, best_likes: 0, work_count: 2, low_fans_hits: 2 },
];
const ids = (list: typeof rows) => list.map((r) => r.id).join('');

test('默认保持系统推荐序，不改原数组', () => {
  assert.equal(ids(sortCandidates(rows, { key: null, dir: 'desc' })), 'abcd');
  assert.equal(ids(rows), 'abcd');
});

test('粉丝降序/升序：null 与 0（未取到）都沉底且保持原序', () => {
  assert.equal(ids(sortCandidates(rows, { key: 'follower_count', dir: 'desc' })), 'cabd');
  assert.equal(ids(sortCandidates(rows, { key: 'follower_count', dir: 'asc' })), 'acbd');
});

test('中位点赞：缺失沉底，真实 0 参与排序', () => {
  assert.equal(ids(sortCandidates(rows, { key: 'median_likes', dir: 'desc' })), 'badc');
  assert.equal(ids(sortCandidates(rows, { key: 'median_likes', dir: 'asc' })), 'dabc');
});

test('已采作品/低粉爆款并列保持推荐序', () => {
  assert.equal(ids(sortCandidates(rows, { key: 'work_count', dir: 'desc' })), 'badc');
  assert.equal(ids(sortCandidates(rows, { key: 'low_fans_hits', dir: 'desc' })), 'dabc');
});

test('表头三态循环：降序→升序→回推荐序，换列重新降序', () => {
  let s = nextCandidateSort({ key: null, dir: 'desc' }, 'follower_count');
  assert.deepEqual(s, { key: 'follower_count', dir: 'desc' });
  s = nextCandidateSort(s, 'follower_count');
  assert.deepEqual(s, { key: 'follower_count', dir: 'asc' });
  s = nextCandidateSort(s, 'follower_count');
  assert.deepEqual(s, { key: null, dir: 'desc' });
  assert.deepEqual(nextCandidateSort({ key: 'median_likes', dir: 'asc' }, 'best_likes'), { key: 'best_likes', dir: 'desc' });
});
