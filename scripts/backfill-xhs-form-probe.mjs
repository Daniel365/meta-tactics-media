#!/usr/bin/env node
/**
 * 存量追溯：已判 full 的小红书图文笔记，若无任何形态信号，补标 form_probe。
 *
 * 背景：gxai 雷达只给标题/封面/文案（desc 进正文、封面进单图），无类型/直链/时长，
 * 旧入库把这类行判成 card_note 且 completeness=full，形态其实未探明——可能是视频笔记。
 * 新入库已由 gateway-item 标 form_probe（判非 full，详情打开时免费直连探一次，
 * 自动路径永不付费、10 分钟冷却、失败降级 upstream_blocked 7 天防连打；
 * 付费 download 只在用户手动 force 且已判/疑似视频时才调，form_probe 不调）。
 * 本脚本只追溯存量，不打上游、不改 form/kind。
 *
 * 只标「无形态信号」：platform=xiaohongshu、form=card_note、kind=image、
 * 无 video_url、无 duration、completeness.level=full 且 missing 未含 form_probe、
 * 图片数 <=1（gxai 单封面形态）、detail_attempts 为空（从未探过；探过的不动，
 * 可能已确认图文）、detail_status 为空（未降级）。sources 表未存 upstream_type，
 * 无法区分 gxai 与明确 normal 来源，故以以上信号组合为准，宁缺毋滥。
 * 非 full 行本就非 full、到期会自动补采，不重复标。
 *
 * 用法：
 *   node scripts/backfill-xhs-form-probe.mjs           # 默认 dry-run，只报计数
 *   node scripts/backfill-xhs-form-probe.mjs --apply   # 备份 DB 后标记，复跑计数
 * 幂等：标记后 missing 含 form_probe 且 level=summary，重跑 candidate=0。
 */
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apply = process.argv.includes('--apply');
const dbPath = process.argv.find((a) => a.endsWith('.db'))
  || path.join(root, 'apps/api/data/app.db');

const CANDIDATE_WHERE = `
  s.platform='xiaohongshu' AND s.form='card_note' AND s.kind='image'
  AND (s.video_url IS NULL OR s.video_url='')
  AND (s.duration IS NULL OR s.duration=0)
  AND json_extract(s.completeness_json,'$.level')='full'
  AND s.completeness_json NOT LIKE '%form_probe%'
  AND (s.detail_attempts IS NULL OR s.detail_attempts=0)
  AND (s.detail_status IS NULL OR s.detail_status='')
  AND (SELECT COUNT(*) FROM source_images si WHERE si.source_id=s.id) <= 1`;

function counts(db) {
  const total = db.prepare(`
    SELECT COUNT(*) AS xhs_total,
      COALESCE(SUM(json_extract(completeness_json,'$.level')='full'),0) AS full_total,
      COALESCE(SUM(completeness_json LIKE '%form_probe%'),0) AS form_probe_marked
    FROM sources WHERE platform='xiaohongshu'`).get();
  const candidate = db.prepare(
    `SELECT COUNT(*) AS c FROM sources s WHERE ${CANDIDATE_WHERE}`).get().c;
  const held = db.prepare(`
    SELECT COUNT(*) AS c FROM sources s
    WHERE s.platform='xiaohongshu' AND s.form='card_note'
      AND json_extract(s.completeness_json,'$.level')='full'
      AND s.completeness_json NOT LIKE '%form_probe%'
      AND NOT (${CANDIDATE_WHERE})`).get().c;
  const byWorkspace = db.prepare(`
    SELECT s.workspace_id, COALESCE(w.name,'') AS workspace_name, COUNT(*) AS candidate
    FROM sources s LEFT JOIN workspaces w ON w.id=s.workspace_id
    WHERE ${CANDIDATE_WHERE} GROUP BY s.workspace_id ORDER BY candidate DESC`).all();
  return { ...total, candidate, full_held_not_candidate: held, by_workspace: byWorkspace };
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
const backupPath = `${dbPath}.bak-xhs-form-probe-${stamp}`;
db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);

const rows = db.prepare(
  `SELECT s.id, s.completeness_json FROM sources s WHERE ${CANDIDATE_WHERE}`).all();
const upd = db.prepare('UPDATE sources SET completeness_json=? WHERE id=?');
db.exec('BEGIN');
try {
  for (const r of rows) {
    const comp = JSON.parse(r.completeness_json || '{}');
    const missing = Array.isArray(comp.missing) ? comp.missing.map(String) : [];
    if (!missing.includes('form_probe')) missing.push('form_probe');
    // 与 completenessOf 同口径：form_probe 是 core 缺项，full 降 summary
    upd.run(JSON.stringify({ level: 'summary', missing }), r.id);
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
