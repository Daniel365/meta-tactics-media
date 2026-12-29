#!/usr/bin/env node
/**
 * 存量外链图片回填转存（一次性/可重跑，幂等）：
 * - 覆盖 sources 封面/作者头像/正文 blocks/正文 fulltext 内嵌图、source_images 图片数组、
 *   video_intel 封面/头像、resource_resolves/resource_downloads 封面、
 *   content_threads 的 repurpose/cover JSON 内图片（普通采集图一并纳入）。
 * - 复用 ImageStoreService.transfer：sha256 命名去重、单图 10MB、失败保留外链不阻断、
 *   SSRF 内网拒绝；原外链落 original_url / cover_original_url /
 *   author_avatar_original_url 反查，不丢来源。
 * - example.com 等测试/无效链接跳过不打上游；死链保留外链并计数明示。
 * - 限速：每批 50 张串行、批内并发 4（服务内），批间停顿 300ms。
 * - 默认 dry-run 只统计；--apply 先 VACUUM INTO 备份 DB 再转存落库。
 * 用法（apps/api 目录，需先 build 出 dist）：
 *   node scripts/backfill-stored-images.mjs           # 只统计
 *   node scripts/backfill-stored-images.mjs --apply   # 备份+转存+落库
 */
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = path.join(apiRoot, 'data', 'app.db');
const apply = process.argv.includes('--apply');

const { ImageStoreService, isTransferableImageUrl, isStoredImageUrl, rewriteImageUrls } =
  require(path.join(apiRoot, 'dist', 'image-store', 'image-store.service.js'));

const db = new DatabaseSync(dbPath);
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const ensureCol = (t, c) => {
  if (cols(t).length && !cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} TEXT`);
};

const isTestUrl = (u) => /example\.(com|org|net)/i.test(u) || /\.invalid\b/i.test(u);
const urlRe = /https?:\/\/[^\s"'\\)\]}<>]+/g;
const trimUrl = (u) => u.replace(/[，。；、]+$/, '');

/** 收集全部外链引用：refs 按字段计数，unique 去重保序 */
const refs = {}; // field -> count
const unique = [];
const seen = new Set();
const addRef = (field, raw) => {
  const u = String(raw ?? '').trim();
  if (!u || isStoredImageUrl(u) || !/^https?:\/\//i.test(u)) return;
  refs[field] = (refs[field] ?? 0) + 1;
  if (!seen.has(u)) { seen.add(u); unique.push(u); }
};
// 内嵌文本里只收图片形态链接（扩展名或已知图片域名），原文/视频链接不打上游
const imageLike = (u) => /\.(jpg|jpeg|png|webp|gif|avif)(\?|#|$)/i.test(u)
  || /(mmbiz|qpic\.cn|xhscdn|douyinpic|qlogo\.cn|hdslb|picsum\.photos|wxapp\.tc\.qq\.com|finder\.video\.qq\.com|shunchi\.vip|sns-img)/i.test(u);
const addEmbedded = (field, text) => {
  for (const m of String(text ?? '').match(urlRe) ?? []) {
    const u = trimUrl(m);
    if (imageLike(u)) addRef(field, u);
  }
};
const walkStrings = (field, v) => {
  if (typeof v === 'string') addEmbedded(field, v);
  else if (Array.isArray(v)) v.forEach((x) => walkStrings(field, x));
  else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (k === 'original_url' || k === 'cover_original_url' || k === 'author_avatar_original_url') continue;
      walkStrings(field, val);
    }
  }
};

const sources = db.prepare('SELECT id, platform, cover_url, author_avatar_url, blocks_json, fulltext FROM sources').all();
for (const r of sources) {
  addRef(`sources.cover_url[${r.platform ?? '?'}]`, r.cover_url);
  addRef(`sources.author_avatar_url[${r.platform ?? '?'}]`, r.author_avatar_url);
  try { walkStrings('sources.blocks_json', JSON.parse(r.blocks_json || '[]')); } catch { /* 坏 JSON 跳过 */ }
  addEmbedded('sources.fulltext', r.fulltext);
}
for (const r of db.prepare('SELECT url FROM source_images').all()) addRef('source_images.url', r.url);
for (const r of db.prepare('SELECT cover_url, author_avatar_url FROM video_intel').all()) {
  addRef('video_intel.cover_url', r.cover_url);
  addRef('video_intel.author_avatar_url', r.author_avatar_url);
}
for (const r of db.prepare('SELECT cover_url FROM resource_resolves').all()) addRef('resource_resolves.cover_url', r.cover_url);
for (const r of db.prepare('SELECT cover_url FROM resource_downloads').all()) addRef('resource_downloads.cover_url', r.cover_url);
for (const r of db.prepare('SELECT repurpose, cover FROM content_threads').all()) {
  for (const f of ['repurpose', 'cover']) {
    try { walkStrings(`content_threads.${f}`, JSON.parse(r[f] || 'null')); }
    catch { addEmbedded(`content_threads.${f}`, r[f]); }
  }
}

const skippedTest = unique.filter(isTestUrl);
const skippedInvalid = unique.filter((u) => !isTestUrl(u) && !isTransferableImageUrl(u));
const queue = unique.filter((u) => !isTestUrl(u) && isTransferableImageUrl(u));
console.log(JSON.stringify({
  mode: apply ? 'apply' : 'dry-run',
  refs_by_field: refs,
  unique_external: unique.length,
  to_transfer: queue.length,
  skipped_test: skippedTest.length,
  skipped_invalid_or_private: skippedInvalid.length,
}, null, 2));
if (!apply) { db.close(); process.exit(0); }

// 落库前备份（VACUUM INTO 含 WAL 已提交数据）
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = path.join(apiRoot, 'data', `app.db.bak-image-backfill-${stamp}`);
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
console.log(`backup: ${backup} (${fs.statSync(backup).size} bytes)`);

ensureCol('sources', 'author_avatar_original_url');
ensureCol('video_intel', 'cover_original_url');
ensureCol('video_intel', 'author_avatar_original_url');
ensureCol('resource_resolves', 'cover_original_url');
ensureCol('resource_downloads', 'cover_original_url');

const svc = new ImageStoreService();
const map = {};
let transferred = 0;
for (let i = 0; i < queue.length; i += 50) {
  const batch = queue.slice(i, i + 50);
  const res = await svc.transfer(batch, { max_count: 50 });
  Object.assign(map, res.map);
  transferred += res.transferred_count;
  console.log(`batch ${i / 50 + 1}/${Math.ceil(queue.length / 50)}: +${res.transferred_count} ok, ${res.kept_external_count} kept (total ok ${transferred}/${queue.length})`);
  await new Promise((r) => setTimeout(r, 300));
}
const failed = queue.filter((u) => !map[u]);
const failHosts = {};
for (const u of failed) { try { const h = new URL(u).hostname; failHosts[h] = (failHosts[h] ?? 0) + 1; } catch { /* ignore */ } }

const updated = {};
const bump = (k, n) => { updated[k] = (updated[k] ?? 0) + n; };
const replaceEmbedded = (text) => {
  let out = String(text ?? '');
  for (const u of Object.keys(map).sort((a, b) => b.length - a.length)) {
    if (out.includes(u)) out = out.split(u).join(map[u]);
  }
  return out;
};
const rewriteDeep = (v) => {
  if (typeof v === 'string') return replaceEmbedded(v);
  if (Array.isArray(v)) return v.map(rewriteDeep);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = (k === 'original_url' || k === 'cover_original_url' || k === 'author_avatar_original_url')
        ? val : rewriteDeep(val);
    }
    if (typeof v.url === 'string' && map[v.url] && !out.original_url) out.original_url = v.url;
    if (typeof v.image_url === 'string' && map[v.image_url] && !out.original_url) out.original_url = v.image_url;
    if (typeof v.cover_url === 'string' && map[v.cover_url] && !out.cover_original_url) out.cover_original_url = v.cover_url;
    return out;
  }
  return v;
};

db.exec('BEGIN');
try {
  for (const r of db.prepare('SELECT id, cover_url, cover_original_url, author_avatar_url, author_avatar_original_url, blocks_json, fulltext FROM sources').all()) {
    const sets = []; const args = [];
    if (map[r.cover_url]) {
      sets.push('cover_url=?'); args.push(map[r.cover_url]);
      if (!r.cover_original_url) { sets.push('cover_original_url=?'); args.push(r.cover_url); }
      bump('sources.cover_url', 1);
    }
    if (map[r.author_avatar_url]) {
      sets.push('author_avatar_url=?'); args.push(map[r.author_avatar_url]);
      if (!r.author_avatar_original_url) { sets.push('author_avatar_original_url=?'); args.push(r.author_avatar_url); }
      bump('sources.author_avatar_url', 1);
    }
    if (r.blocks_json) {
      try {
        const next = JSON.stringify(rewriteImageUrls(JSON.parse(r.blocks_json), map));
        if (next !== r.blocks_json) { sets.push('blocks_json=?'); args.push(next); bump('sources.blocks_json', 1); }
      } catch { /* 坏 JSON 不动 */ }
    }
    if (r.fulltext) {
      const next = replaceEmbedded(r.fulltext);
      if (next !== r.fulltext) { sets.push('fulltext=?'); args.push(next); bump('sources.fulltext', 1); }
    }
    if (sets.length) db.prepare(`UPDATE sources SET ${sets.join(',')} WHERE id=?`).run(...args, r.id);
  }
  for (const r of db.prepare('SELECT id, url, original_url FROM source_images').all()) {
    if (map[r.url]) {
      db.prepare('UPDATE source_images SET url=?, original_url=COALESCE(NULLIF(original_url,\'\'),?) WHERE id=?')
        .run(map[r.url], r.url, r.id);
      bump('source_images.url', 1);
    }
  }
  const simple = [
    ['video_intel', 'cover_url', 'cover_original_url'],
    ['video_intel', 'author_avatar_url', 'author_avatar_original_url'],
    ['resource_resolves', 'cover_url', 'cover_original_url'],
    ['resource_downloads', 'cover_url', 'cover_original_url'],
  ];
  for (const [t, col, orig] of simple) {
    for (const r of db.prepare(`SELECT id, ${col} AS v, ${orig} AS o FROM ${t}`).all()) {
      if (map[r.v]) {
        db.prepare(`UPDATE ${t} SET ${col}=?, ${orig}=COALESCE(NULLIF(${orig},''),?) WHERE id=?`)
          .run(map[r.v], r.v, r.id);
        bump(`${t}.${col}`, 1);
      }
    }
  }
  for (const r of db.prepare('SELECT id, repurpose, cover FROM content_threads').all()) {
    const sets = []; const args = [];
    for (const f of ['repurpose', 'cover']) {
      if (!r[f]) continue;
      try {
        const next = JSON.stringify(rewriteDeep(JSON.parse(r[f])));
        if (next !== r[f]) { sets.push(`${f}=?`); args.push(next); bump(`content_threads.${f}`, 1); }
      } catch {
        const next = replaceEmbedded(r[f]);
        if (next !== r[f]) { sets.push(`${f}=?`); args.push(next); bump(`content_threads.${f}`, 1); }
      }
    }
    if (sets.length) db.prepare(`UPDATE content_threads SET ${sets.join(',')} WHERE id=?`).run(...args, r.id);
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}

console.log(JSON.stringify({
  transferred_unique: transferred,
  failed_kept_external: failed.length,
  failed_hosts: failHosts,
  skipped_test: skippedTest.length,
  skipped_invalid_or_private: skippedInvalid.length,
  updated_rows_by_field: updated,
  backup,
}, null, 2));
db.close();
