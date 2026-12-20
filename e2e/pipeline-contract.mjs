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

  // ---- 10b. 自动 focus 跳过已完成线：造一条 error 进行中线，清 focus 后应被选中 ----
  const TID_FOCUS_ERR = TID + '_focus_err';
  insertThread(TID_FOCUS_ERR, WS); created.push({ type: 'thread', id: TID_FOCUS_ERR });
  patch(TID_FOCUS_ERR, { body: '这是一段用于验证自动主推跳过完成线的正文内容，长度超过二十个字。', status: 'error' });
  await reconcile(WS);
  await fetch(`${API}/workspaces/${WS}/pipeline/focus`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: '' }),
  });
  const dAuto = await pipeline(WS);
  const autoItem = byId(dAuto, dAuto.focusThreadId);
  assert.ok(autoItem, '自动主推选中一条有效线');
  assert.notEqual(dAuto.focusThreadId, TID, '已完成线不应被自动选为主推');
  assert.notEqual(autoItem.currentStage, null, '自动主推选中的是未完成线');
  log('✓ 10b. 自动主推跳过已完成线：选中的是未完成线');

  // ---- 10c. 新建空流水线：停在选题段 + 设为主推 + 成稿复用同一条线 ----
  const createRes = await fetch(`${API}/workspaces/${WS}/pipeline/create`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.ok([200, 201].includes(createRes.status), 'pipeline/create http');
  const createdLine = await createRes.json();
  const NEWID = createdLine.threadId;
  assert.ok(NEWID, 'create 返回 threadId');
  created.push({ type: 'thread', id: NEWID });
  const dNew = await pipeline(WS);
  assert.equal(dNew.focusThreadId, NEWID, '新建线自动设为主推');
  const newItem = byId(dNew, NEWID);
  assert.ok(newItem, '新线出现在流水线');
  assert.equal(newItem.currentStage, 'sources', '新线停在「选题」段（待开始）');
  assert.equal(newItem.stepProgress, '0/7', '新线进度 0/7');
  // 成稿 start 带 content_id → 复用这条线（先不跑 AI，只验证 job入队返回的 content_id 与线一致）
  const writeRes = await fetch(`${API}/workspaces/${WS}/writing`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'original', topic: 'E2E 新线复用验证', content_id: NEWID }),
  });
  assert.ok([200, 201].includes(writeRes.status), 'writing start http');
  const wbody = await writeRes.json();
  assert.equal(wbody.content_id, NEWID, '写作复用新建空线，不另建 contentId');
  log('✓ 10c. 新建空线停选题段+主推+成稿复用同一条线');

  // ---- 10d. 选题「带入成稿改写 →」：complete-source 直接标选题段 done（同成稿保存定稿路径） ----
  // 复用 10c 的空线：调接口写主表 → 不跑 reconcile，GET pipeline 即见 sources done、current=writing、1/7
  const srcId = 'topic:e2e-rewrite-' + Date.now();
  const csRes = await fetch(`${API}/workspaces/${WS}/pipeline/complete-source`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId: NEWID, sourceId: srcId, title: 'E2E选题改写标题' }),
  });
  assert.ok([200, 201].includes(csRes.status), 'complete-source http');
  const csBody = await csRes.json();
  assert.equal(csBody.ok, true, 'complete-source ok');
  assert.equal(csBody.threadId, NEWID, '复用当前线，不另建');
  const dAfter = await pipeline(WS);
  const afterItem = byId(dAfter, NEWID);
  assert.ok(afterItem, 'complete-source 后线仍在');
  assert.equal(afterItem.stages.sources.state, 'done', '选题段 done（无需 reconcile）');
  assert.equal(afterItem.currentStage, 'writing', '下一段=成稿');
  assert.equal(afterItem.stepProgress, '1/7', '进度 1/7');
  assert.equal(dAfter.focusThreadId, NEWID, '设为主推');
  const csRow = db.prepare('SELECT source_id, source_origin, title FROM content_threads WHERE id=?').get(NEWID);
  assert.equal(csRow.source_id, srcId, 'source_id 写入');
  assert.equal(csRow.source_origin, 'source', 'source_origin=source');
  assert.equal(csRow.title, 'E2E选题改写标题', 'title 写入');
  // 无 threadId 时按 sourceId 新建线并标 done
  const csRes2 = await fetch(`${API}/workspaces/${WS}/pipeline/complete-source`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sourceId: srcId, title: 'E2E选题改写标题' }),
  });
  const csBody2 = await csRes2.json();
  assert.equal(csBody2.threadId, NEWID, '按 sourceId 命中已有线，不重复建线');
  log('✓ 10d. complete-source 标选题 done（同保存定稿路径）+ 按 sourceId 不重复建线');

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

  // ---- 16. 结果集按内容线隔离：成片/封面列表带 content_id、runs 历史、失败不降级、删除回落 ----
  const TID_RES = TID + '_res';
  const TID_RES2 = TID + '_res2';
  insertThread(TID_RES, WS); created.push({ type: 'thread', id: TID_RES });
  insertThread(TID_RES2, WS); created.push({ type: 'thread', id: TID_RES2 });
  const resFileOk = TID_RES + '_ok.mp4';
  const resFileOld = TID_RES + '_old.mp4';
  const resPng = TID_RES + '_c1.png';
  for (const [dir, name] of [[PROD_DIR, resFileOk], [PROD_DIR, resFileOld], [PUB_DIR, resPng]]) {
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, name);
    fs.writeFileSync(p, Buffer.from('e2e-result-' + name)); created.push({ type: 'file', path: p });
  }
  // 线 A：当前生效=成功 v-ok，runs 里还有一条更早的成功 v-old、一条失败的 v-fail
  patch(TID_RES, {
    video: JSON.stringify({
      id: 'v-ok-' + TID_RES, status: 'success', output_name: resFileOk, created_at: '2026-12-20T10:00:00.000Z',
      runs: [
        { id: 'v-fail-' + TID_RES, status: 'failed', error: '渲染超时', created_at: '2026-12-20T11:00:00.000Z' },
        { id: 'v-old-' + TID_RES, status: 'success', output_name: resFileOld, created_at: '2026-12-20T09:00:00.000Z' },
      ],
    }),
  });
  // 封面：当前生效=成功批次，runs 里有更早批次
  patch(TID_RES, {
    cover: JSON.stringify({
      id: 'c-run1-' + TID_RES, run_id: 'c-run1-' + TID_RES, status: 'success', created_at: '2026-12-20T10:00:00.000Z',
      payload: { title: '线A封面标题' },
      images: [{ index: 0, file: resPng, title: '线A封面', placeholder: false }],
      runs: [{ id: 'c-run0-' + TID_RES, run_id: 'c-run0-' + TID_RES, status: 'success', created_at: '2026-12-20T09:00:00.000Z',
        payload: { title: '线A旧封面' }, images: [{ index: 0, file: resPng, title: '线A旧封面', placeholder: false }] }],
    }),
  });
  // 线 B：只有封面的另一条线，用于验证过滤隔离
  patch(TID_RES2, {
    cover: JSON.stringify({
      id: 'c-runB-' + TID_RES2, run_id: 'c-runB-' + TID_RES2, status: 'success', created_at: '2026-12-20T10:10:00.000Z',
      payload: { title: '线B封面标题' },
      images: [{ index: 0, file: resPng, title: '线B封面', placeholder: false }],
    }),
  });
  const vListA = await (await fetch(`${API}/workspaces/${WS}/production/jobs?content_id=${TID_RES}`)).json();
  assert.ok(Array.isArray(vListA), 'jobs list with content_id returns array');
  assert.ok(vListA.every((j) => j.content_id === TID_RES), '成片结果集只含该内容线');
  assert.ok(vListA.some((j) => j.id === 'v-ok-' + TID_RES), '成片结果集含当前生效任务');
  assert.ok(vListA.some((j) => j.id === 'v-old-' + TID_RES), '成片结果集展开 runs 里的历史成功版本');
  assert.ok(vListA.some((j) => j.id === 'v-fail-' + TID_RES), '成片结果集含失败历史 run');
  const vListB = await (await fetch(`${API}/workspaces/${WS}/production/jobs?content_id=${TID_RES2}`)).json();
  assert.equal(vListB.length, 0, '线B无成片 → 列表为空，不串线');
  const cListA = await (await fetch(`${API}/workspaces/${WS}/video-covers?content_id=${TID_RES}`)).json();
  assert.ok(cListA.every((c) => c.content_id === TID_RES), '封面结果集只含该内容线');
  assert.ok(cListA.some((c) => c.run_id === 'c-run1-' + TID_RES), '封面结果集含当前批次');
  assert.ok(cListA.some((c) => c.run_id === 'c-run0-' + TID_RES), '封面结果集展开 runs 历史批次');
  const cListB = await (await fetch(`${API}/workspaces/${WS}/video-covers?content_id=${TID_RES2}`)).json();
  assert.ok(cListB.every((c) => c.content_id === TID_RES2), '线B封面结果集只含线B');
  assert.ok(!cListB.some((c) => c.content_id === TID_RES), '线B封面结果集不串线A');
  // 进度：当前 success → done；把当前换成失败 run（历史仍有成功）→ done+stale 不降级
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_RES);
  assert.equal(item.stages.production.state, 'done', '当前成片成功 → done');
  assert.equal(item.stages.cover.state, 'done', '当前封面成功 → done');
  patch(TID_RES, {
    video: JSON.stringify({
      id: 'v-fail-' + TID_RES, status: 'failed', error: '渲染超时', created_at: '2026-12-20T11:00:00.000Z',
      runs: [
        { id: 'v-ok-' + TID_RES, status: 'success', output_name: resFileOk, created_at: '2026-12-20T10:00:00.000Z' },
        { id: 'v-old-' + TID_RES, status: 'success', output_name: resFileOld, created_at: '2026-12-20T09:00:00.000Z' },
      ],
    }),
  });
  patch(TID_RES, {
    cover: JSON.stringify({
      id: 'c-fail-' + TID_RES, run_id: 'c-fail-' + TID_RES, status: 'failed', error: '出图超时', created_at: '2026-12-20T11:00:00.000Z',
      payload: {}, images: [],
      runs: [{ id: 'c-run1-' + TID_RES, run_id: 'c-run1-' + TID_RES, status: 'success', created_at: '2026-12-20T10:00:00.000Z',
        payload: { title: '线A封面标题' }, images: [{ index: 0, file: resPng, title: '线A封面', placeholder: false }] }],
    }),
  });
  await reconcile(WS);
  item = byId(await pipeline(WS), TID_RES);
  assert.equal(item.stages.production.state, 'done', '重跑失败但历史有成功成片 → 仍 done');
  assert.equal(item.stages.production.stale, true, '成片 stale 警告');
  assert.equal(item.stages.cover.state, 'done', '重跑失败但历史有成功封面 → 仍 done');
  assert.equal(item.stages.cover.stale, true, '封面 stale 警告');
  // 删除历史成片 run：只移除该 run，顶层与其他 run 保留
  const delRes = await fetch(`${API}/workspaces/${WS}/production/jobs/v-old-${TID_RES}`, { method: 'DELETE' });
  assert.ok([200, 204].includes(delRes.status), '删除历史成片 run http');
  const vAfterDel = await (await fetch(`${API}/workspaces/${WS}/production/jobs?content_id=${TID_RES}`)).json();
  assert.ok(!vAfterDel.some((j) => j.id === 'v-old-' + TID_RES), '历史 run 已从结果集移除');
  assert.ok(vAfterDel.some((j) => j.id === 'v-ok-' + TID_RES), '删除历史 run 不动其他 run');
  log('✓ 16. 结果集：成片/封面按 content_id 隔离 + runs 历史展开 + 失败不降级(done+stale) + 删历史 run 不动其他');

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
