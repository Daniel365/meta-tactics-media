#!/usr/bin/env node
/**
 * 存量重判：小红书被吞的视频笔记（card_note 但有 video_url 或 duration>0）
 * → form=short_video / kind=video，并按新形态重算 completeness。纯本地，不打上游。
 *
 * 用法：
 *   node scripts/backfill-xhs-video-form.mjs            # 默认 dry-run，只报四类计数
 *   node scripts/backfill-xhs-video-form.mjs --apply    # 备份 DB 后回填，复跑计数
 *   node scripts/backfill-xhs-video-form.mjs --apply [dbPath]
 * 幂等：swallowed 归零后重跑 updated=0。
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apply = process.argv.includes('--apply');
const dbPath = process.argv.find((a) => a.endsWith('.db'))
  || path.join(root, 'apps/api/data/app.db');

const COUNT_SQL = `
  SELECT COUNT(*) AS total,
    COALESCE(SUM(form='short_video' AND video_url IS NOT NULL AND video_url<>''),0) AS video_with_url,
    COALESCE(SUM(form='short_video' AND (video_url IS NULL OR video_url='')),0) AS video_no_url,
    COALESCE(SUM(form='card_note' AND ((video_url IS NOT NULL AND video_url<>'') OR duration>0)),0) AS swallowed_video,
    COALESCE(SUM(form='card_note' AND (video_url IS NULL OR video_url='') AND (duration IS NULL OR duration=0)),0) AS card_or_unknown
  FROM sources WHERE platform='xiaohongshu'`;

function counts(db) {
  const total = db.prepare(COUNT_SQL).get();
  const byWorkspace = db.prepare(`
    SELECT s.workspace_id, COALESCE(w.name,'') AS workspace_name, COUNT(*) AS total,
      COALESCE(SUM(s.form='short_video' AND s.video_url IS NOT NULL AND s.video_url<>''),0) AS video_with_url,
      COALESCE(SUM(s.form='short_video' AND (s.video_url IS NULL OR s.video_url='')),0) AS video_no_url,
      COALESCE(SUM(s.form='card_note' AND ((s.video_url IS NOT NULL AND s.video_url<>'') OR s.duration>0)),0) AS swallowed_video,
      COALESCE(SUM(s.form='card_note' AND (s.video_url IS NULL OR s.video_url='') AND (s.duration IS NULL OR s.duration=0)),0) AS card_or_unknown
    FROM sources s LEFT JOIN workspaces w ON w.id = s.workspace_id
    WHERE s.platform='xiaohongshu' GROUP BY s.workspace_id ORDER BY total DESC`).all();
  return { total, by_workspace: byWorkspace };
}

if (!apply) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  console.log(JSON.stringify({ mode: 'dry-run', db: dbPath, counts: counts(db) }, null, 2));
  db.close();
  process.exit(0);
}

const db = new DatabaseSync(dbPath);
const before = counts(db);
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupPath = `${dbPath}.bak-xhs-video-form-${stamp}`;
db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);

const rows = db.prepare(`
  SELECT s.*, (SELECT COUNT(*) FROM source_images si WHERE si.source_id = s.id) AS image_count
  FROM sources s
  WHERE s.platform='xiaohongshu' AND s.form='card_note'
    AND ((s.video_url IS NOT NULL AND s.video_url<>'') OR s.duration>0)`).all();
const upd = db.prepare("UPDATE sources SET form='short_video', kind='video', completeness_json=? WHERE id=?");
db.exec('BEGIN');
try {
  for (const r of rows) {
    const missing = [];
    if (!String(r.cover_url ?? '').trim() && !Number(r.image_count)) missing.push('cover');
    if (!String(r.video_url ?? '').trim()) missing.push('video');
    if (!String(r.author_avatar_url ?? '').trim()) missing.push('author_avatar');
    const core = missing.filter((m) => m !== 'author_avatar');
    const hasBody = Boolean(String(r.fulltext ?? '').trim());
    const level = !core.length ? 'full'
      : (hasBody || r.digest || r.cover_url || Number(r.image_count) ? 'summary' : 'stub');
    upd.run(JSON.stringify({ level, missing }), r.id);
  }
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}
const after = counts(db);
console.log(JSON.stringify({
  mode: 'apply', db: dbPath, backup: backupPath, updated: rows.length, before, after,
}, null, 2));
db.close();
