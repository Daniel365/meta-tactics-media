/**
 * 素材库 P0 单测：setSaved/batch 幂等、library 只列 saved=1、删除被引用 409。
 * 真 sqlite 内存库（node:sqlite），不碰真实库。
 * 运行：cd apps/api && npx tsx src/library/library-saved.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { SourcesService } from '../sources/sources.service';
import { LibraryService } from './library.service';

const raw = new DatabaseSync(':memory:');
raw.exec(`
CREATE TABLE sources (
  id TEXT PRIMARY KEY, workspace_id TEXT, platform TEXT, title TEXT, author TEXT,
  url TEXT, kind TEXT, form TEXT, fulltext TEXT, saved INTEGER DEFAULT 0,
  saved_at TEXT, saved_from TEXT, library_favorite INTEGER DEFAULT 0,
  created_at TEXT, cover_url TEXT, aweme_id TEXT, author_id TEXT,
  author_avatar_url TEXT, author_verified INTEGER, fans INTEGER, likes INTEGER,
  collects INTEGER, comments INTEGER, shares INTEGER, plays INTEGER,
  reads INTEGER, watch INTEGER, digest TEXT, completeness_json TEXT,
  topics_json TEXT, video_url TEXT, duration REAL, published_at TEXT,
  detail_status TEXT, detail_next_retry_at TEXT
);
CREATE TABLE content_threads (
  id TEXT PRIMARY KEY, workspace_id TEXT, source_id TEXT DEFAULT '', repurpose TEXT DEFAULT '[]'
);
CREATE TABLE source_images (id TEXT PRIMARY KEY, source_id TEXT, url TEXT, position INTEGER);
`);
const db: any = {
  db: raw,
  all: (sql: string, ...p: any[]) => raw.prepare(sql).all(...p),
  get: (sql: string, ...p: any[]) => raw.prepare(sql).get(...p),
  run: (sql: string, ...p: any[]) => raw.prepare(sql).run(...p),
};
const seed = (id: string, ws: string, saved: number, savedAt: string | null, created: string) => {
  raw.prepare(
    'INSERT INTO sources (id,workspace_id,platform,title,author,url,form,saved,saved_at,saved_from,created_at)'
    + ' VALUES (?,?,?,?,?,?,?,?,?,?,?)',
  ).run(id, ws, 'douyin', 't-' + id, '作者', '', 'short_video', saved, savedAt,
    saved ? 'topic_card' : null, created);
};
seed('a', 'ws1', 0, null, '2026-01-01T00:00:00.000Z');
seed('b', 'ws1', 0, null, '2026-01-01T00:00:00.000Z');
seed('other', 'ws2', 0, null, '2026-01-01T00:00:00.000Z');

const sources = new SourcesService(db, {} as any, {} as any, {} as any, {} as any, undefined, undefined);
const library = new LibraryService(db, sources as any);

// setSaved 幂等：重复置 1 不刷新 saved_at/saved_from
const first = sources.setSaved('a', 'ws1', true, 'detail');
assert.equal(first.saved, true);
assert.equal(first.saved_from, 'detail');
assert.ok(first.saved_at);
assert.equal(first.changed, true);
const again = sources.setSaved('a', 'ws1', true, 'batch');
assert.equal(again.changed, false);
assert.equal(again.saved_at, first.saved_at);
assert.equal(again.saved_from, 'detail');
// 非法 saved_from 回落 topic_card
const illegal = sources.setSaved('b', 'ws1', true, 'whatever');
assert.equal(illegal.saved_from, 'topic_card');
// 置 0 清空且幂等
const off = sources.setSaved('b', 'ws1', false);
assert.deepEqual([off.saved, off.saved_at, off.saved_from, off.changed], [false, null, null, true]);
assert.equal(sources.setSaved('b', 'ws1', false).changed, false);

// batch-save 幂等不反向：只动本工作台，重复调用 updated=0 且状态不变
const batch1 = sources.batchSetSaved(['a', 'b', 'missing', 'other'], 'ws1', true, 'batch');
assert.deepEqual(batch1, { updated: 1, saved: true }); // a 已在库，只 b 真改
const batch2 = sources.batchSetSaved(['a', 'b'], 'ws1', true, 'batch');
assert.deepEqual(batch2, { updated: 0, saved: true });
assert.equal((sources.detail('a', 'ws1') as any).saved, 1);
assert.equal((sources.detail('other', 'ws2') as any).saved, 0);

// library 只列 saved=1，按 saved_at 倒序、空值靠后
seed('x', 'ws1', 1, '2026-01-02T00:00:00.000Z', '2026-01-05T00:00:00.000Z');
seed('y', 'ws1', 1, '2026-01-03T00:00:00.000Z', '2026-01-04T00:00:00.000Z');
seed('z', 'ws1', 1, null, '2026-01-06T00:00:00.000Z');
seed('w', 'ws1', 0, null, '2026-01-07T00:00:00.000Z');
const listed = library.list('ws1', { pageSize: 50 });
const ids = listed.items.map((i) => i.id);
assert.ok(!ids.includes('w'), 'saved=0 不进素材库');
assert.deepEqual(ids.filter((id) => ['x', 'y', 'z'].includes(id)), ['y', 'x', 'z']);
assert.equal(ids[ids.length - 1], 'z', 'saved_at 空靠后');
const itemY = listed.items.find((i) => i.id === 'y')!;
assert.equal(itemY.saved, true);
assert.equal(itemY.saved_at, '2026-01-03T00:00:00.000Z');
assert.equal(itemY.saved_from, 'topic_card');
assert.equal(itemY.library_favorite, false);
assert.equal(itemY.favorite, false);

// 删除被引用 -> 409；批量删除跳过被引用
raw.prepare('INSERT INTO content_threads (id,workspace_id,source_id) VALUES (?,?,?)')
  .run('thread1', 'ws1', 'x');
assert.throws(
  () => library.remove('ws1', 'x'),
  (e: any) => e.getStatus?.() === 409 && /已被流水线\/一稿多吃引用/.test(e.message),
);
const batchRemove = library.removeBatch('ws1', ['x', 'w', 'missing']);
assert.deepEqual(batchRemove.deleted, ['w']);
assert.equal(batchRemove.skipped.length, 2);
assert.match(batchRemove.skipped[0].reason, /已被流水线/);

// toggleSave 兼容：翻转并记录来源
const toggled: any = sources.toggleSave('b', 'ws1', 'assistant');
assert.equal(toggled.saved, 0);
const toggledBack: any = sources.toggleSave('b', 'ws1', 'assistant');
assert.equal(toggledBack.saved, 1);
assert.equal(toggledBack.saved_from, 'assistant');

console.log('library-saved.spec: all assertions passed');
