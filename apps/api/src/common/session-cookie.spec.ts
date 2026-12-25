/**
 * 登录 cookie 专属名专项（无外部依赖，内存 SQLite + 真 Auth/Admin/Realtime 服务）：
 * 新名 metadream_sid/metadream_admin_sid 优先、旧名 sid/admin_sid 仅 DB 有效才认
 * 并补写新名迁移、网关同名值不认、登出只清新名（旧名等于当前会话才清）、
 * 剩余不足 TTL 一半滑动续期（用户 30 天 / 管理员默认 12h）。
 * 运行：cd apps/api && npx tsx src/common/session-cookie.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import {
  clearSessionCookies, sessionCandidates, sessionRenewal,
  USER_SESSION_TTL_MS,
} from './session-cookie';
import { AuthService } from '../auth/auth.service';
import { AdminService } from '../admin/admin.service';
import { RealtimeService } from '../realtime/realtime.service';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const DAY = 86400_000;
const HOUR = 3600_000;

function fakeRes() {
  const written: { name: string; value: string; opts: any }[] = [];
  const cleared: string[] = [];
  return {
    written,
    cleared,
    cookie(name: string, value: string, opts: any) { written.push({ name, value, opts }); },
    clearCookie(name: string) { cleared.push(name); },
  };
}

/* ---- helper 纯函数 ---- */
check('候选顺序：新名优先、旧名在后，同值去重', () => {
  const c = sessionCandidates({ cookies: { metadream_sid: 'new1', sid: 'old1' } }, 'user');
  assert.deepEqual(c.map((x) => [x.value, x.legacy]), [['new1', false], ['old1', true]]);
  const same = sessionCandidates({ cookies: { metadream_sid: 'x', sid: 'x' } }, 'user');
  assert.equal(same.length, 1);
  assert.equal(same[0].legacy, false);
});
check('原始 Cookie 头兜底（Socket 握手）', () => {
  const c = sessionCandidates('sid=old1; metadream_admin_sid=adm1; admin_sid=adm0', 'admin');
  assert.deepEqual(c.map((x) => x.value), ['adm1', 'adm0']);
});
check('登出清 cookie：旧名不等于当前会话不清（防踢网关），等于才清', () => {
  const res1 = fakeRes();
  clearSessionCookies(res1, 'user', sessionCandidates({ cookies: { metadream_sid: 'mine', sid: 'gateway' } }, 'user'), 'mine');
  assert.deepEqual(res1.cleared, ['metadream_sid']);
  const res2 = fakeRes();
  clearSessionCookies(res2, 'user', sessionCandidates({ cookies: { sid: 'mine' } }, 'user'), 'mine');
  assert.deepEqual(res2.cleared, ['metadream_sid', 'sid']);
});
check('续期判定：剩余 >= TTL/2 不续，< TTL/2 续到 now+TTL', () => {
  const now = Date.now();
  assert.equal(sessionRenewal(iso(20 * DAY), USER_SESSION_TTL_MS, now).renew, false);
  const r = sessionRenewal(iso(1 * DAY), USER_SESSION_TTL_MS, now);
  assert.equal(r.renew, true);
  assert.ok(Math.abs(Date.parse(r.expiresAt) - (now + USER_SESSION_TTL_MS)) < 1000);
});

/* ---- 内存库 + 真服务 ---- */
const raw = new DatabaseSync(':memory:');
raw.exec(`
  CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, wechat_openid TEXT, status TEXT DEFAULT 'active');
  CREATE TABLE sessions (sid TEXT PRIMARY KEY, user_id TEXT, created_at TEXT, expires_at TEXT);
  CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT, theme TEXT, created_at TEXT);
  CREATE TABLE members (workspace_id TEXT, user_id TEXT, role TEXT);
  INSERT INTO users (id,email,name) VALUES ('u1','a@test.local','甲'),('u2','b@test.local','乙');
`);
const fakeDb: any = {
  db: raw,
  get: (sql: string, ...p: any[]) => raw.prepare(sql).get(...p),
  all: (sql: string, ...p: any[]) => raw.prepare(sql).all(...p),
  run: (sql: string, ...p: any[]) => raw.prepare(sql).run(...p),
  tx: (fn: () => any) => { raw.exec('BEGIN'); try { const r = fn(); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
};
const addSession = (sid: string, userId: string, expMsFromNow: number) =>
  raw.prepare('INSERT OR REPLACE INTO sessions (sid,user_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(sid, userId, iso(-DAY), iso(expMsFromNow));
const sessionExp = (sid: string) =>
  (raw.prepare('SELECT expires_at FROM sessions WHERE sid=?').get(sid) as any)?.expires_at as string | undefined;

const auth = new AuthService(fakeDb);
const realtime = new RealtimeService(fakeDb);

check('旧名 sid DB 有效：status 认 + 补写新名 + 剩余<一半滑动续期到 30 天', () => {
  addSession('old-valid', 'u1', 1 * DAY);
  const res = fakeRes();
  const st = auth.status(sessionCandidates({ cookies: { sid: 'old-valid' } }, 'user'), res);
  assert.equal(st.authenticated, true);
  assert.deepEqual(res.written.map((w) => [w.name, w.value]), [['metadream_sid', 'old-valid']]);
  assert.equal(res.written[0].opts.maxAge, USER_SESSION_TTL_MS);
  assert.ok(Date.parse(sessionExp('old-valid')!) > Date.now() + 29 * DAY);
});
check('网关 sid 值（本仓 DB 无此会话）：不认、不补写', () => {
  const res = fakeRes();
  const st = auth.status(sessionCandidates({ cookies: { sid: 'gateway-value' } }, 'user'), res);
  assert.equal(st.authenticated, false);
  assert.equal(res.written.length, 0);
});
check('新名优先于旧名；新名无效时旧名有效仍可迁移', () => {
  addSession('new-u2', 'u2', 29 * DAY);
  addSession('old-u1', 'u1', 29 * DAY);
  const me = auth.me(sessionCandidates({ cookies: { metadream_sid: 'new-u2', sid: 'old-u1' } }, 'user'));
  assert.equal(me.user.id, 'u2');
  const res = fakeRes();
  const st = auth.status(sessionCandidates({ cookies: { metadream_sid: 'stale', sid: 'old-u1' } }, 'user'), res);
  assert.equal(st.authenticated, true);
  assert.deepEqual(res.written.map((w) => [w.name, w.value]), [['metadream_sid', 'old-u1']]);
});
check('剩余 >= 一半不续期、不重复写 cookie', () => {
  addSession('fresh', 'u1', 29 * DAY);
  const before = sessionExp('fresh');
  const res = fakeRes();
  auth.status(sessionCandidates({ cookies: { metadream_sid: 'fresh' } }, 'user'), res);
  assert.equal(sessionExp('fresh'), before);
  assert.equal(res.written.length, 0);
});
check('登出：只清新名、删当前会话，旧名装网关值不清', () => {
  addSession('mine', 'u1', 29 * DAY);
  const res = fakeRes();
  auth.logout(sessionCandidates({ cookies: { metadream_sid: 'mine', sid: 'gateway-value' } }, 'user'), res);
  assert.deepEqual(res.cleared, ['metadream_sid']);
  assert.equal(sessionExp('mine'), undefined);
});
check('登出：旧名等于当前会话时一并清旧名', () => {
  addSession('legacy-mine', 'u1', 29 * DAY);
  const res = fakeRes();
  auth.logout(sessionCandidates({ cookies: { sid: 'legacy-mine' } }, 'user'), res);
  assert.deepEqual(res.cleared, ['metadream_sid', 'sid']);
  assert.equal(sessionExp('legacy-mine'), undefined);
});
check('Socket 握手候选（原始头）：旧名有效认 + 无 res 至少延 DB', () => {
  addSession('sock-old', 'u1', 2 * DAY);
  const p = realtime.resolveUserSession(sessionCandidates('sid=sock-old', 'user'));
  assert.equal(p?.id, 'u1');
  assert.equal(p?.legacyCookie, true);
  assert.ok(Date.parse(sessionExp('sock-old')!) > Date.now() + 29 * DAY);
  assert.equal(realtime.resolveUserSession(sessionCandidates('sid=gateway-value', 'user')), null);
});

/* ---- 管理员 ---- */
const adminSvc = new AdminService(fakeDb);
adminSvc.resolveSession('warmup'); // 触发 ensureReady 建表+种子
raw.prepare(`INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,created_at)
  VALUES ('adm1','admin','a@test.local','x:y','super_admin','active',0,?)`).run(iso(-DAY));
const addAdminSession = (sid: string, expMsFromNow: number) =>
  raw.prepare('INSERT OR REPLACE INTO admin_sessions (sid,admin_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(sid, 'adm1', iso(-HOUR), iso(expMsFromNow));
const adminExp = (sid: string) =>
  (raw.prepare('SELECT expires_at FROM admin_sessions WHERE sid=?').get(sid) as any)?.expires_at as string | undefined;

check('管理员旧名 admin_sid 有效：认 + 补写新名 + 剩余<6h 续期到 12h', () => {
  addAdminSession('adm-old', 1 * HOUR);
  const res = fakeRes();
  const admin = adminSvc.resolveSession(sessionCandidates({ cookies: { admin_sid: 'adm-old' } }, 'admin'), res);
  assert.equal(admin?.id, 'adm1');
  assert.deepEqual(res.written.map((w) => [w.name, w.value]), [['metadream_admin_sid', 'adm-old']]);
  assert.equal(res.written[0].opts.maxAge, 12 * HOUR);
  assert.ok(Date.parse(adminExp('adm-old')!) > Date.now() + 11 * HOUR);
});
check('管理员网关 admin_sid 值不认；新名优先', () => {
  const res = fakeRes();
  assert.equal(adminSvc.resolveSession(sessionCandidates({ cookies: { admin_sid: 'gateway-admin' } }, 'admin'), res), null);
  assert.equal(res.written.length, 0);
  addAdminSession('adm-new', 11 * HOUR);
  const detail = adminSvc.resolveSessionDetail(
    sessionCandidates({ cookies: { metadream_admin_sid: 'adm-new', admin_sid: 'adm-old' } }, 'admin'));
  assert.equal(detail?.sid, 'adm-new');
});
check('管理员登出：只清新名，旧名装网关值不清', () => {
  addAdminSession('adm-mine', 11 * HOUR);
  const res = fakeRes();
  adminSvc.logout(sessionCandidates({ cookies: { metadream_admin_sid: 'adm-mine', admin_sid: 'gateway-admin' } }, 'admin'), res);
  assert.deepEqual(res.cleared, ['metadream_admin_sid']);
  assert.equal(adminExp('adm-mine'), undefined);
});
check('管理员 Socket 握手：旧名有效认 + 延 DB', () => {
  addAdminSession('adm-sock', 1 * HOUR);
  const p = realtime.resolveAdminSession(sessionCandidates('admin_sid=adm-sock', 'admin'));
  assert.equal(p?.id, 'adm1');
  assert.ok(Date.parse(adminExp('adm-sock')!) > Date.now() + 11 * HOUR);
});

console.log(`\nsession-cookie spec: ${passed} passed`);
