/**
 * AI 助手 P1 管理端单测/eval（无外部依赖，内存 SQLite + 真 DynamicConfigService）：
 * dry-run 不改值、确认才改、回滚恢复且幂等、敏感键拒绝、operator 只读、
 * 参数哈希/过期快照失效、巡检不写业务、晨报每日一次/开关。
 * 运行：cd apps/api && npx tsx src/admin/admin-assistant-p1.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { AdminAssistantP1Service } from './admin-assistant-p1.service';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

/* ---- 内存库 + 最小业务表（巡检聚合对象） ---- */
const raw = new DatabaseSync(':memory:');
raw.exec(`
  CREATE TABLE jobs (id TEXT PRIMARY KEY, type TEXT, status TEXT, created_at TEXT);
  CREATE TABLE ledger (id TEXT PRIMARY KEY, kind TEXT, delta INTEGER, created_at TEXT);
  CREATE TABLE orders (id TEXT PRIMARY KEY, status TEXT, created_at TEXT, paid_at TEXT);
  CREATE TABLE users (id TEXT PRIMARY KEY);
  CREATE TABLE admin_plugin_proposals (id TEXT PRIMARY KEY, status TEXT);
  CREATE TABLE assistant_confirmations (id TEXT PRIMARY KEY, status TEXT, surface TEXT);
  INSERT INTO jobs VALUES ('j1','production','failed',datetime('now'));
  INSERT INTO jobs VALUES ('j2','writing','running',datetime('now'));
  INSERT INTO ledger VALUES ('l1','charge',-12,datetime('now'));
  INSERT INTO users VALUES ('u1');
  INSERT INTO admin_plugin_proposals VALUES ('p1','pending');
`);
const fakeDb: any = {
  db: raw,
  get: (sql: string, ...p: any[]) => raw.prepare(sql).get(...p),
  all: (sql: string, ...p: any[]) => raw.prepare(sql).all(...p),
  run: (sql: string, ...p: any[]) => raw.prepare(sql).run(...p),
  tx: (fn: () => any) => { raw.exec('BEGIN'); try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
};
const audits: any[] = [];
const fakeAdminService: any = { audit: (id: string, action: string, target: string, detail: any) => audits.push({ id, action, target, detail }) };
const broadcasts: any[] = [];
const notifications: any[] = [];
let registeredTask: any = null;
const fakeRealtime: any = {
  registerTask: (def: any) => { registeredTask = def; },
  listTasks: () => registeredTask ? [{ id: registeredTask.id, title: registeredTask.title, enabled: true, last_status: 'ok' }] : [],
  notifyAllAdmins: (input: any) => notifications.push(input),
  broadcastSurface: (kind: string, event: string, payload: any) => broadcasts.push({ kind, event, payload }),
};

const config = new DynamicConfigService(fakeDb);
const svc = new AdminAssistantP1Service(fakeDb, config, fakeAdminService, fakeRealtime);
svc.onModuleInit();

const superAdmin: any = { id: 'admin-super', username: 'admin', role_code: 'super_admin', status: 'active' };
const operator: any = { id: 'admin-op', username: 'op', role_code: 'operator', status: 'active' };
const finance: any = { id: 'admin-fin', username: 'fin', role_code: 'finance', status: 'active' };
const throwsWith = (fn: () => void, re: RegExp) =>
  assert.throws(fn, (e: any) => re.test(String(e?.message ?? e)));

check('scheduler: assistant-admin-patrol registered', () => {
  assert.equal(registeredTask?.id, 'assistant-admin-patrol');
  assert.equal(registeredTask?.intervalMs, 60_000);
});

let proposalId = '';
check('dry-run: creates diff only, config value unchanged', () => {
  const before = config.get('site.name');
  const r = svc.createConfigProposal(superAdmin, { key: 'site.name', value: '元弈梦媒测试站', reason: 'eval' });
  assert.equal(r.dryRun, true);
  proposalId = r.proposal.id;
  assert.equal(r.proposal.oldValue, before);
  assert.equal(r.proposal.newValue, '元弈梦媒测试站');
  assert.equal(r.proposal.riskLevel, 'low');
  assert.ok(r.proposal.impact.scope);
  assert.ok(r.proposal.argsHash.length === 64);
  assert.equal(r.proposal.status, 'pending');
  assert.equal(config.get('site.name'), before); // dry-run 不改值
});

check('operator read-only: cannot create/decide/rollback, can list', () => {
  throwsWith(() => svc.createConfigProposal(operator, { key: 'site.name', value: 'x' }), /仅超级管理员/);
  throwsWith(() => svc.decideConfigProposal(operator, proposalId, { approved: true }), /仅超级管理员/);
  throwsWith(() => svc.rollbackConfigProposal(operator, proposalId), /仅超级管理员/);
  assert.ok(svc.listConfigProposals().proposals.length >= 1);
  assert.equal(svc.getConfigProposal(proposalId).proposal.id, proposalId);
});

check('secret key rejected: no proposal, no plaintext echo', () => {
  const n0 = svc.listConfigProposals().proposals.length;
  throwsWith(
    () => svc.createConfigProposal(superAdmin, { key: 'gateway.api_key', value: 'sk-should-not-echo' }),
    /禁止经助手修改/);
  assert.equal(svc.listConfigProposals().proposals.length, n0);
  assert.ok(!JSON.stringify(audits).includes('sk-should-not-echo'));
});

check('args hash mismatch invalidates confirm', () => {
  throwsWith(
    () => svc.decideConfigProposal(superAdmin, proposalId, { approved: true, argsHash: 'deadbeef' }),
    /参数哈希不一致/);
  assert.notEqual(config.get('site.name'), '元弈梦媒测试站');
});

check('confirm executes host-side with readback + audit; repeat is CAS no-op', () => {
  const p = svc.getConfigProposal(proposalId).proposal;
  const r = svc.decideConfigProposal(superAdmin, proposalId,
    { approved: true, version: p.version, argsHash: p.argsHash });
  assert.equal(r.ok, true);
  assert.equal(r.executed, true);
  assert.equal(r.verified, true);
  assert.equal(config.get('site.name'), '元弈梦媒测试站'); // 确认才改
  assert.equal(r.proposal.status, 'executed');
  assert.equal(r.proposal.readback.value, '元弈梦媒测试站');
  assert.ok(audits.some((a) => a.action === 'assistant:config_proposal_execute'));
  const vAfter = config.snapshot('site.name').version;
  const again = svc.decideConfigProposal(superAdmin, proposalId, { approved: true });
  assert.equal(again.alreadyDecided, true);
  assert.equal(config.snapshot('site.name').version, vAfter); // 不重复写
});

check('rollback restores old value; repeat rollback idempotent', () => {
  const r = svc.rollbackConfigProposal(superAdmin, proposalId);
  assert.equal(r.ok, true);
  assert.equal(r.verified, true);
  assert.notEqual(config.get('site.name'), '元弈梦媒测试站');
  assert.equal(r.proposal.status, 'rolled_back');
  assert.ok(audits.some((a) => a.action === 'assistant:config_proposal_rollback'));
  const vAfter = config.snapshot('site.name').version;
  const again = svc.rollbackConfigProposal(superAdmin, proposalId);
  assert.equal(again.alreadyRolledBack, true);
  assert.equal(config.snapshot('site.name').version, vAfter); // 幂等不重复写
});

check('stale snapshot: value changed since proposal -> confirm rejected, not overwritten', () => {
  const r = svc.createConfigProposal(superAdmin,
    { key: 'credits.single_charge_cap', value: 60, reason: 'eval stale' });
  assert.equal(r.proposal.riskLevel, 'high');
  config.set('credits.single_charge_cap', 55, 'eval-manual'); // 期间人工改动
  throwsWith(
    () => svc.decideConfigProposal(superAdmin, r.proposal.id, { approved: true }),
    /已变化.*失效/);
  assert.equal(config.get('credits.single_charge_cap'), 55);
  assert.equal(svc.getConfigProposal(r.proposal.id).proposal.status, 'expired');
});

check('rollback conflict: changed again after execute -> refused', () => {
  const r = svc.createConfigProposal(superAdmin,
    { key: 'membership.expire_remind_days', value: 7, reason: 'eval rb conflict' });
  svc.decideConfigProposal(superAdmin, r.proposal.id, { approved: true });
  config.set('membership.expire_remind_days', 9, 'eval-manual');
  throwsWith(() => svc.rollbackConfigProposal(superAdmin, r.proposal.id), /已被再次修改/);
  assert.equal(config.get('membership.expire_remind_days'), 9);
});

check('reject path: decided without executing', () => {
  const before = config.get('site.customer_service');
  const r = svc.createConfigProposal(superAdmin,
    { key: 'site.customer_service', value: 'wx-eval', reason: 'eval reject' });
  const d = svc.decideConfigProposal(superAdmin, r.proposal.id, { approved: false });
  assert.equal(d.executed, false);
  assert.equal(d.proposal.status, 'rejected');
  assert.equal(config.get('site.customer_service'), before);
});

check('patrol: read-only, writes report+notification only, no business mutation', () => {
  const jobs0 = fakeDb.get('SELECT COUNT(*) AS n FROM jobs').n;
  const ledger0 = fakeDb.get('SELECT COUNT(*) AS n FROM ledger').n;
  const cap0 = config.get('credits.single_charge_cap');
  const notify0 = notifications.length;
  const report = svc.runPatrolNow(operator); // operator 可手动触发只读巡检
  assert.ok(report.id);
  assert.ok(report.summary.includes('巡检晨报'));
  assert.equal(report.metrics.jobs.failed24h, 1);
  assert.equal(report.metrics.proposals.adminPluginPending, 1);
  assert.equal(fakeDb.get('SELECT COUNT(*) AS n FROM jobs').n, jobs0);
  assert.equal(fakeDb.get('SELECT COUNT(*) AS n FROM ledger').n, ledger0);
  assert.equal(config.get('credits.single_charge_cap'), cap0);
  assert.equal(fakeDb.get("SELECT COUNT(*) AS n FROM admin_plugin_proposals WHERE status='pending'").n, 1);
  assert.equal(notifications.length, notify0 + 1);
  assert.ok(broadcasts.some((b) => b.event === 'assistant:patrol'));
  throwsWith(() => svc.runPatrolNow(finance), /仅超级管理员\/运营/);
});

check('patrol schedule: due once per day, disabled switch skips', () => {
  config.set('assistant.patrol_enabled', true, 'eval');
  config.set('assistant.patrol_time', '00:00', 'eval');
  const first: any = svc.patrolTick('schedule');
  assert.ok(first.id, 'due schedule should run');
  const second: any = svc.patrolTick('schedule');
  assert.equal(second.skipped, true);
  assert.equal(second.reason, 'already_ran_today');
  config.set('assistant.patrol_enabled', false, 'eval');
  // 新一天也受开关控制：直接验 tick 在 disabled 时跳过（不依赖日期）
  const disabled: any = svc.patrolTick('schedule');
  assert.equal(disabled.reason, 'patrol_disabled');
  const status = svc.patrolStatus();
  assert.equal(status.taskId, 'assistant-admin-patrol');
  assert.equal(status.enabled, false);
  assert.ok(status.latestReport);
});

console.log(`admin-assistant-p1 spec: ${passed} passed`);
