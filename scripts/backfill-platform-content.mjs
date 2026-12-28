#!/usr/bin/env node
/**
 * 存量回填：平台内容统一模型（规划 P0）。
 * cover_url→cover（读时归一）/ source_images→images / author 字符串→nickname /
 * kind+platform→form / kind 写形态 / completeness 重算。不要求用户重采，幂等可重跑。
 * 用法：node scripts/backfill-platform-content.mjs [dbPath]
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.argv[2] || path.join(root, 'apps/api/data/app.db');
const db = new DatabaseSync(dbPath);

const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const srcCols = cols('sources');
const defs = {
  form: 'TEXT', digest: 'TEXT', author_id: 'TEXT', author_avatar_url: 'TEXT',
  author_verified: 'INTEGER', reads: 'INTEGER', watch: 'INTEGER', video_url: 'TEXT',
  topics_json: 'TEXT', blocks_json: 'TEXT', completeness_json: 'TEXT',
};
for (const [col, def] of Object.entries(defs)) {
  if (!srcCols.includes(col)) db.exec(`ALTER TABLE sources ADD COLUMN ${col} ${def}`);
}
for (const col of ['width', 'height']) {
  if (!cols('source_images').includes(col)) db.exec(`ALTER TABLE source_images ADD COLUMN ${col} INTEGER`);
}

const articlePlatforms = new Set(['wechat', 'wechat_mp', 'zhihu', 'juejin', 'baijiahao', 'toutiao']);
const videoPlatforms = new Set(['douyin', 'wechat_channels', 'shipinhao', 'bilibili', 'youtube', 'kuaishou']);
const kindOf = { card_note: 'image', rich_article: 'article', short_video: 'video', hotspot: 'hot' };

const rows = db.prepare(
  `SELECT s.*, (SELECT COUNT(*) FROM source_images si WHERE si.source_id = s.id) AS image_count FROM sources s`,
).all();
const upd = db.prepare('UPDATE sources SET form=?, kind=?, completeness_json=?, reads=?, plays=? WHERE id=?');
const counts = { total: rows.length, updated: 0, by_form: {}, by_level: {}, with_cover: 0, with_images: 0, with_author_avatar: 0, migrated_plays_to_reads: 0, reads_zero_to_null: 0 };
for (const r of rows) {
  const kind = String(r.kind ?? '').toLowerCase();
  const platform = String(r.platform ?? '').toLowerCase();
  let form = ['card_note', 'rich_article', 'short_video', 'hotspot'].includes(r.form) ? r.form : '';
  if (!form) {
    if ((kind === 'hot' || kind === 'hotspot') && !r.aweme_id) form = 'hotspot';
    else if (kind === 'image' || kind === 'note' || kind === 'post') form = 'card_note';
    else if (kind === 'article') form = 'rich_article';
    else if (kind === 'video') form = 'short_video';
    else if (articlePlatforms.has(platform)) form = 'rich_article';
    else if (r.video_url) form = 'short_video';
    else if (platform === 'xiaohongshu') form = Number(r.duration) > 0 && !Number(r.image_count) ? 'short_video' : 'card_note';
    else if (videoPlatforms.has(platform)) form = 'short_video';
    else form = 'card_note';
  }
  // 指标口径迁移：文章旧 plays 是阅读量 -> reads 并清 plays；reads=0 是未取得 -> null
  let reads = r.reads;
  let plays = r.plays;
  if ((form === 'rich_article' || ['wechat', 'wechat_mp', 'gongzhonghao'].includes(platform)) && Number(plays) > 0) {
    if (!Number(reads)) { reads = plays; counts.migrated_plays_to_reads++; }
    plays = null;
  }
  if (reads === 0) { reads = null; counts.reads_zero_to_null++; }
  const missing = [];
  const hasBody = Boolean(String(r.fulltext ?? '').trim());
  if (form === 'card_note') {
    if (!Number(r.image_count)) missing.push('images');
    if (!hasBody) missing.push('body');
  } else if (form === 'rich_article') {
    if (!hasBody) missing.push('body');
    if (!r.cover_url && !Number(r.image_count)) missing.push('cover');
  } else if (form === 'short_video') {
    if (!r.cover_url) missing.push('cover');
    if (!r.video_url) missing.push('video');
  }
  if (!r.author_avatar_url) missing.push('author_avatar');
  const core = missing.filter((m) => m !== 'author_avatar');
  const level = !core.length ? 'full' : (hasBody || r.digest || r.cover_url || Number(r.image_count) ? 'summary' : 'stub');
  const completeness = JSON.stringify({ level, missing });
  counts.by_form[form] = (counts.by_form[form] ?? 0) + 1;
  counts.by_level[level] = (counts.by_level[level] ?? 0) + 1;
  if (r.cover_url) counts.with_cover++;
  if (Number(r.image_count)) counts.with_images++;
  if (r.author_avatar_url) counts.with_author_avatar++;
  if (r.form !== form || r.kind !== kindOf[form] || r.completeness_json !== completeness || r.reads !== reads || r.plays !== plays) {
    upd.run(form, kindOf[form], completeness, reads, plays, r.id);
    counts.updated++;
  }
}
console.log(JSON.stringify({ db: dbPath, ...counts }, null, 2));
