import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const DB = path.join(ROOT, 'apps/api/data/app.db');
const API = 'http://127.0.0.1:3101/api';
const WS = 'f4a0b135053e435cbc28156140a8c8a2';       // 7 段全开
const WS5 = '8d971d89a55dc1a269e5285f';               // production/cover 已关 → 5 段
const TID = 'e2e_pipeline_thread_' + Date.now();
const TID5 = TID + '_5seg';
const PROD_DIR = path.join(ROOT, 'apps/api/data/production', WS);
const PUB_DIR = path.join(ROOT, 'apps/api/data/publish', WS);
const created = [];

const db = new DatabaseSync(DB);
const now = () => new Date().toISOString();
const log = (...a) => console.log(...a);

function insertThread(id, ws) {
  db.prepare(`INSERT INTO content_threads
    (id,workspace_id,source_id,source_origin,parent_id,title,body,mode,revision,status,
     script,writing_variants,video,cover,repurpose,publish,review,archived_at,deleted_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, ws, 'topic:e2e', 'manual', '', 'E2E 验证内容线', '', 'original', '', 'draft',
    '', '[]', '{}', '{}', '[]', '{}', '[]', '', '', now(), now());
}
function patch(id, fields) {
  const keys = Object.keys(fields);
  const sets = keys.map(k => `${k}=?`).join(',');
  db.prepare(`UPDATE content_threads SET ${sets}, updated_at=? WHERE id=?`).run(
    ...keys.map(k => fields[k]), now(), id);
}
async function reconcile(ws) {
  const r = await fetch(`${API}/workspaces/${ws}/pipeline/reconcile`, { method: 'POST' });
  assert.ok([200,201].includes(r.status), 'reconcile http');
  return r.json();
}
async function pipeline(ws) {
  const r = await fetch(`${API}/workspaces/${ws}/pipeline`);
  assert.equal(r.status, 200, 'pipeline http');
  return r.json();
}
function byId(data, id) { return data.active.find(i => i.threadId === id); }

try {
  // ---- 0. 前置：确认两 workspace 存在 ----
  for (const ws of [WS, WS5]) {
    const row = db.prepare('SELECT id FROM workspaces WHERE id=?').get(ws);
    assert.ok(row, `workspace ${ws} 必须存在`);
  }
  log('✓ 0. 两个 workspace 就绪');

  // ---- 1. 造一条只有标题的线 → sources=done, current=writing ----
  insertThread(TID, WS); created.push({ type: 'thread', id: TID });
  await reconcile(WS);
  let data = await pipeline(WS);
  let item = byId(data, TID);
  assert.ok(item, 'pipeline 能查到新线');
  assert.equal(item.stages.sources.state, 'done', '选题 done');
  assert.equal(item.stages.writing.state, 'todo', '成稿 todo');
  assert.equal(item.currentStage, 'writing', '当前阶段=成稿');
  assert.equal(item.currentLabel, '成稿');
  assert.equal(item.stepProgress, '1/7');
  assert.equal(item.nextHref, `/writing?content=${TID}&from=pipeline`);
  assert.equal(data.enabledStages.length, 7, '主 workspace 7 段');
  log('✓ 1. 立项线：sources=done / current=writing / 1/7 / nextHref 正确');

  // ---- 2. 定稿 → writing done, current=production ----
  patch(TID, { body: '这是一段用于端到端验证的正文内容，长度已经超过二十个字的要求。', status: 'final', revision: 'v1' });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.writing.state, 'done', '成稿 done');
  assert.equal(item.currentStage, 'production');
  assert.equal(item.stepProgress, '2/7');
  log('✓ 2. 定稿：writing=done / current=production / 2/7');

  // ---- 3. 成片落盘 → production done, current=cover ----
  fs.mkdirSync(PROD_DIR, { recursive: true });
  const vfile = path.join(PROD_DIR, TID + '.mp4');
  fs.writeFileSync(vfile, Buffer.from('fake-mp4-for-e2e')); created.push({ type: 'file', path: vfile });
  patch(TID, { video: JSON.stringify({ status: 'success', output_name: TID + '.mp4', job_id: 'job-e2e' }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.production.state, 'done', '成片 done（文件落盘判据）');
  assert.equal(item.stages.production.jobId, 'job-e2e');
  assert.equal(item.currentStage, 'cover');
  assert.equal(item.stepProgress, '3/7');
  log('✓ 3. 成片：文件落盘 → production=done / current=cover / 3/7');

  // ---- 4. 成片失败且无旧产物 → failed + blocker，current 卡在 production（§5.5 假完成防护） ----
  patch(TID, { video: JSON.stringify({ status: 'failed', output_name: 'gone_' + TID + '.mp4', error: '重跑失败' }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.production.state, 'failed', '失败且无旧成片 → failed');
  assert.equal(item.currentStage, 'production', 'current 卡在成片');
  assert.ok(item.blocker && item.blocker.includes('重跑失败'), 'blocker 带错误原因');
  assert.equal(item.status, 'error', '整条线状态=error');
  log('✓ 4. 假完成防护：失败无旧片 → failed / current 卡住 / status=error / blocker 透出');

  // ---- 4b. last_failed 里有旧成片 → done+stale 警告 ----
  patch(TID, { video: JSON.stringify({ status: 'failed', output_name: 'gone_' + TID + '.mp4',
    last_failed: { output_name: TID + '.mp4' }, error: '重跑失败' }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.production.state, 'done', '有旧成片 → done');
  assert.equal(item.stages.production.stale, true, '标记 stale 警告');
  assert.equal(item.status, 'warning', '整条线状态=warning');
  log('✓ 4b. 重跑失败但旧片在 → done+stale / status=warning');

  // 恢复成功态继续
  patch(TID, { video: JSON.stringify({ status: 'success', output_name: TID + '.mp4', job_id: 'job-e2e' }) });

  // ---- 5. 封面落盘 → cover done, current=repurpose ----
  fs.mkdirSync(PUB_DIR, { recursive: true });
  const cfile = path.join(PUB_DIR, TID + '.png');
  fs.writeFileSync(cfile, Buffer.from('fake-png-for-e2e')); created.push({ type: 'file', path: cfile });
  patch(TID, { cover: JSON.stringify({ images: [{ file: TID + '.png', placeholder: false }] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.cover.state, 'done');
  assert.equal(item.currentStage, 'repurpose');
  assert.equal(item.stepProgress, '4/7');
  log('✓ 5. 封面：文件落盘 → cover=done / current=repurpose / 4/7');

  // ---- 6. 跳过一稿多吃 → repurpose skipped（不计入分母） ----
  let r = await fetch(`${API}/workspaces/${WS}/pipeline/${TID}/skip`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stage: 'repurpose' }),
  });
  assert.ok([200,201].includes(r.status));
  const skipRes = await r.json();
  assert.equal(skipRes.skipped, true);
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.repurpose.state, 'skipped');
  assert.equal(item.currentStage, 'distribute');
  assert.equal(item.stepProgress, '4/6', '跳过段不计入分母');
  log('✓ 6. 跳过 repurpose：state=skipped / current=distribute / 4/6（分母减 1）');

  // 取消跳过，继续走完整链路
  await fetch(`${API}/workspaces/${WS}/pipeline/${TID}/skip`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stage: 'repurpose' }),
  });
  patch(TID, { repurpose: JSON.stringify([{ id: 'r1', type: 'wechat', text: '改写稿' }]) });
  await reconcile(WS);

  // ---- 7. 发布成功 → distribute done, current=review ----
  patch(TID, { publish: JSON.stringify({ jobs: [{ status: 'success', platforms: [{ key: 'wechat', status: 'success' }] }] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.repurpose.state, 'done');
  assert.equal(item.stages.distribute.state, 'done');
  assert.equal(item.currentStage, 'review');
  assert.equal(item.stepProgress, '6/7');
  log('✓ 7. 发布：distribute=done / current=review / 6/7');

  // ---- 8. 复盘 → 全 done, current=null, 已完成 ----
  patch(TID, { review: JSON.stringify([{ id: 'v1', metric: 'views', value: 1000 }]) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID);
  assert.equal(item.stages.review.state, 'done');
  assert.equal(item.currentStage, null);
  assert.equal(item.currentLabel, '已完成');
  assert.equal(item.stepProgress, '7/7');
  assert.ok(item.nextHref.includes('/publish?content='));
  log('✓ 8. 全链路：7/7 / current=null / 已完成 / nextHref→复盘');

  // ---- 8b. reconcile 幂等：重算前后进度语义字段无漂移（§8 验收） ----
  const sig = () => db.prepare(
    `SELECT group_concat(content_id||'|'||stage||'|'||state||'|'||evidence||'|'||blocker||'|'||skipped||'|'||stale, ';') s
     FROM (SELECT * FROM content_progress WHERE content_id=? ORDER BY stage)`
  ).get(TID).s;
  const before = sig();
  await reconcile(WS);
  const after = sig();
  assert.equal(after, before, 'reconcile 重算前后进度语义字段无漂移');
  log('✓ 8b. reconcile 幂等：重算前后进度语义字段无漂移');

  // ---- 9. 段集开关：关了 production/cover 的 workspace 只返回 5 段 ----
  insertThread(TID5, WS5); created.push({ type: 'thread', id: TID5 });
  patch(TID5, { body: '这是一段用于验证五段段集开关的正文内容，长度超过二十个字。', status: 'final', revision: 'v1' });
  await reconcile(WS5);
  const d5 = await pipeline(WS5);
  const i5 = byId(d5, TID5);
  assert.equal(d5.enabledStages.length, 5, '关两段的 workspace = 5 段');
  assert.deepEqual(d5.enabledStages, ['sources', 'writing', 'repurpose', 'distribute', 'review']);
  assert.equal(i5.stages.production, undefined, 'production 不出现在 stages');
  assert.equal(i5.stages.cover, undefined, 'cover 不出现在 stages');
  assert.equal(i5.currentStage, 'repurpose', '关闭段被跳过，current 前进到 repurpose');
  assert.equal(i5.stepProgress, '2/5', '段集分母=5');
  log('✓ 9. 段集开关：5 段 / production+cover 不渲染 / current=repurpose / 2/5');

  // ---- 10. 主推 focus 钉住 ----
  await fetch(`${API}/workspaces/${WS}/pipeline/focus`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: TID }),
  });
  const dFocus = await pipeline(WS);
  assert.equal(dFocus.focusThreadId, TID, 'focus 钉住生效');
  log('✓ 10. 主推 focus 钉住生效');

  // ---- 11. 旧 7 表不存在 ----
  for (const t of ['contents','production_jobs','cover_projects','repurpose_outputs','review_posts','publish_jobs','publish_job_items']) {
    const c = db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name=?").get(t).n;
    assert.equal(c, 0, `旧表 ${t} 应不存在`);
  }
  log('✓ 11. 旧 7 表在库中均不存在');

  // ---- 12. 真实发布回执口径：done/partial + 平台 success 也算 distribute done（P1 假绿修复） ----
  const TID_PUB = TID + '_pub';
  insertThread(TID_PUB, WS); created.push({ type: 'thread', id: TID_PUB });
  patch(TID_PUB, { body: '这是一段用于验证发布回执自动推进的正文内容，长度超过二十个字。', status: 'final' });
  patch(TID_PUB, { publish: JSON.stringify({ jobs: [{ id: 'pj-e2e', status: 'done', platforms: [{ id: 'i1', platform: 'wechat', status: 'success' }] }] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_PUB);
  assert.equal(item.stages.distribute.state, 'done', 'done + 平台 success → distribute done（旧码只认 success）');
  patch(TID_PUB, { publish: JSON.stringify({ jobs: [{ id: 'pj-e2e', status: 'partial', platforms: [{ id: 'i1', platform: 'wechat', status: 'success' }, { id: 'i2', platform: 'xhs', status: 'failed' }] }] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_PUB);
  assert.equal(item.stages.distribute.state, 'done', 'partial 且至少一个平台 success → distribute done');
  patch(TID_PUB, { publish: JSON.stringify({ jobs: [{ id: 'pj-e2e', status: 'failed', platforms: [{ id: 'i1', platform: 'wechat', status: 'failed' }] }] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_PUB);
  assert.notEqual(item.stages.distribute.state, 'done', '全部失败 → distribute 非 done');
  log('✓ 12. 发布回执口径：done/partial+平台 success → distribute done；全败 → 非 done');

  // ---- 13. cover running/failed 接进度（P1-①） ----
  const TID_COV = TID + '_cov';
  insertThread(TID_COV, WS); created.push({ type: 'thread', id: TID_COV });
  patch(TID_COV, { cover: JSON.stringify({ id: 'cover-e2e', status: 'running', images: [] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_COV);
  assert.equal(item.stages.cover.state, 'running', '封面 running → 进度 running');
  patch(TID_COV, { cover: JSON.stringify({ id: 'cover-e2e', status: 'failed', error: '出图超时', images: [] }) });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_COV);
  assert.equal(item.stages.cover.state, 'failed', '封面 failed → 进度 failed');
  assert.ok(item.stages.cover.blocker?.includes('出图超时'), 'blocker 透出封面错误');
  log('✓ 13. cover running/failed 接进度 + blocker 透出');

  // ---- 14. 健康度 error 优先排前 + 漂移健康端点（P2-②） ----
  const TID_ERR = TID + '_err';
  insertThread(TID_ERR, WS); created.push({ type: 'thread', id: TID_ERR });
  patch(TID_ERR, { video: JSON.stringify({ status: 'failed', output_name: 'gone.mp4', error: '崩了' }) });
  await reconcile(WS);
  const healthRes = await fetch(`${API}/workspaces/${WS}/pipeline/health`);
  assert.equal(healthRes.status, 200, 'health 端点 200');
  const health = await healthRes.json();
  assert.equal(health.content_progress_drift, 0, '重算后漂移=0');
  const sum = await (await fetch(`${API}/workspaces/${WS}/pipeline/summary`)).json();
  assert.ok(sum.attention.some((a) => a.threadId === TID_ERR), '失败线进 attention 汇总');
  log('✓ 14. 健康端点 drift=0 + 失败线进 attention 汇总');

  // ---- 15. 复盘按标题自动挂线 + 未关联提示数据（P1-②/P2-①） ----
  const TID_REV = TID + '_rev';
  insertThread(TID_REV, WS); created.push({ type: 'thread', id: TID_REV });
  patch(TID_REV, { title: 'E2E复盘标题匹配测试' });
  const accId = 'e2e_rev_acc_' + Date.now();
  db.prepare("INSERT INTO review_accounts (id,workspace_id,platform,handle,followers,created_at) VALUES (?,?,?,?,?,?)")
    .run(accId, WS, 'douyin', 'e2e-fixture', 0, now());
  created.push({ type: 'reviewAccount', id: accId });
  const importRes = await fetch(`${API}/workspaces/${WS}/review-accounts/${accId}/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rows: [{ title: 'E2E复盘标题匹配测试', plays: 100, likes: 10 }] }),
  });
  assert.ok([200,201].includes(importRes.status), 'review import http');
  const imported = await importRes.json();
  assert.equal(imported.imported, 1);
  assert.equal(imported.linked, 1, '按标题自动挂到内容线');
  assert.equal(imported.unlinked, 0);
  // 挂线后 TID_REV 的 review 段应为 done（linked=true）
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_REV);
  assert.equal(item.stages.review.state, 'done', '已关联复盘 → review=done');
  // 未关联：标题完全不相干 → 建孤立线，linked=false，不误算完成
  const imp2 = await (await fetch(`${API}/workspaces/${WS}/review-accounts/${accId}/import`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rows: [{ title: '完全无关的独特标题XYZ987', plays: 1 }] }),
  })).json();
  assert.equal(imp2.unlinked, 1, '不匹配标题 → unlinked=1（前端提示）');
  log('✓ 15. 复盘按标题自动挂线（review=done）+ 未关联计数供提示');

  log('\n========== 全部 19 组断言通过 ==========');
} catch (e) {
  console.error('\n✗ E2E 失败:', e.message);
  console.error(e.stack);
  process.exitCode = 1;
} finally {
  // 清理：删除测试线、产物文件、恢复 focus
  for (const { type, id, path: p } of created) {
    if (type === 'thread') { db.prepare('DELETE FROM content_progress WHERE content_id=?').run(id); db.prepare('DELETE FROM content_threads WHERE id=?').run(id); }
    if (type === 'reviewAccount') db.prepare('DELETE FROM review_accounts WHERE id=?').run(id);
    if (type === 'file') { try { fs.unlinkSync(p); } catch {} }
  }
  try { db.prepare(`UPDATE workspace_settings SET pipeline_focus='' WHERE workspace_id=?`).run(WS); } catch {}
  db.close();
  log('（测试数据已清理）');
}
