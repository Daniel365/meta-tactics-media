#!/usr/bin/env node
/**
 * 忘记密码邮箱找回 · 隔离验证（不碰真实库、不发真实邮件）：
 * 临时空库 + 本地假 SMTP 起一份 API（3199），实测：
 * 未配置 SMTP 明示 503 / 存在与不存在邮箱恒定响应 / 冷却限流 / 日上限 /
 * 错误·过期·重复使用令牌拒绝 / 弱密码不消费令牌 / 重置后踢全部会话 /
 * 管理员绑定邮箱找回 + 清 must_change_password / 审计不记令牌明文。
 * 用法：先构建 API（pnpm --filter @metadream/api build），再 node scripts/verify-password-reset.mjs
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiMain = path.join(root, 'apps/api/dist/main.js');
if (!fs.existsSync(apiMain)) {
  console.error('✖ 未找到 apps/api/dist/main.js，请先构建 API');
  process.exit(1);
}
const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}/api`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-pwd-reset-'));
const dbPath = path.join(tmp, 'app.db');
const suffix = randomBytes(4).toString('hex');
const userEmail = `reset-user-${suffix}@example.com`;
const ghostEmail = `reset-ghost-${suffix}@example.com`;
const adminEmail = `reset-admin-${suffix}@example.com`;
const userOldPw = `Old-${randomBytes(6).toString('hex')}`;
const userNewPw = `New-${randomBytes(6).toString('hex')}`;
const adminOldPw = `AdminOld-${randomBytes(6).toString('hex')}`;
const adminNewPw = `AdminNew-${randomBytes(6).toString('hex')}`;

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? '✔' : '✖'} ${name}${extra ? `（${extra}）` : ''}`);
  if (!cond) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, p, body, cookie) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') ?? '' };
}

/* ---------------- 假 SMTP（捕获邮件，不外发） ---------------- */
const mails = [];
let smtpAuthSeen = false;
const smtp = net.createServer((socket) => {
  socket.setEncoding('utf8');
  let buf = '';
  let inData = false;
  let dataBuf = '';
  let rcpt = '';
  let authStep = 0; // 1=等用户名 2=等密码
  socket.write('220 fake.local ESMTP\r\n');
  socket.on('data', (chunk) => {
    if (inData) {
      dataBuf += chunk;
      if (dataBuf.includes('\r\n.\r\n')) {
        mails.push({ rcpt, data: dataBuf.split('\r\n.\r\n')[0] });
        inData = false;
        dataBuf = '';
        socket.write('250 OK queued\r\n');
      }
      return;
    }
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const upper = line.toUpperCase();
      if (authStep === 1) { authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n'); }
      else if (authStep === 2) { authStep = 0; socket.write('235 Authentication successful\r\n'); }
      else if (upper.startsWith('EHLO') || upper.startsWith('HELO')) socket.write('250-fake.local\r\n250 AUTH LOGIN\r\n');
      else if (upper === 'AUTH LOGIN') { smtpAuthSeen = true; authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
      else if (upper.startsWith('MAIL FROM')) socket.write('250 OK\r\n');
      else if (upper.startsWith('RCPT TO')) { rcpt = line; socket.write('250 OK\r\n'); }
      else if (upper === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
      else if (upper === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
      else socket.write('250 OK\r\n');
    }
  });
  socket.on('error', () => {});
});
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
const smtpPort = smtp.address().port;

function tokenFromMail(mail) {
  // MIME 双格式 base64：逐段尝试解码后找重置链接
  for (const part of mail.data.split(/\r?\n\r?\n/)) {
    const compact = part.replace(/[^A-Za-z0-9+/=]/g, '');
    if (compact.length < 40) continue;
    try {
      const decoded = Buffer.from(compact, 'base64').toString('utf8');
      const m = decoded.match(/reset-password\?token=([A-Za-z0-9_-]+)/);
      if (m) return { token: decodeURIComponent(m[1]), decoded };
    } catch { /* 继续下一段 */ }
  }
  const m = mail.data.match(/reset-password\?token=([A-Za-z0-9_-]+)/);
  return m ? { token: decodeURIComponent(m[1]), decoded: mail.data } : null;
}

async function waitMail(toPart, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const mail = mails.find((m) => m.rcpt.includes(toPart));
    if (mail) return mail;
    await sleep(150);
  }
  return null;
}

/* ---------------- API 子进程 ---------------- */
let child = null;
async function startApi(extraEnv) {
  child = spawn(process.execPath, [apiMain], {
    cwd: path.join(root, 'apps/api'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DATABASE_PATH: dbPath,
      // 显式占位，挡住 apps/api/.env 里可能的真实 SMTP 回落
      SMTP_ENABLED: '', SMTP_HOST: '', SMTP_PORT: '', SMTP_SECURE: '',
      SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (child.exitCode !== null) throw new Error(`API 提前退出：\n${log.slice(-2000)}`);
    try {
      const r = await req('GET', '/auth/status');
      if (r.status === 200) return;
    } catch { /* 未就绪 */ }
    await sleep(300);
  }
  throw new Error(`API 启动超时：\n${log.slice(-2000)}`);
}
async function stopApi() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(5000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  child = null;
}

function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 64).toString('hex')}`;
}

try {
  /* ---- 阶段一：SMTP 未配置 ---- */
  await startApi({});
  let r = await req('GET', '/auth/password/reset-status');
  check('未配置时用户端 status 明示 mail_configured=false', r.status === 200 && r.data.mail_configured === false);
  r = await req('GET', '/admin/auth/password/reset-status');
  check('未配置时管理端 status 明示 mail_configured=false', r.status === 200 && r.data.mail_configured === false);
  r = await req('POST', '/auth/password/forgot', { email: `noconfig-${suffix}@example.com` });
  check('未配置时用户找回 503 + MAIL_NOT_CONFIGURED', r.status === 503 && r.data.code === 'MAIL_NOT_CONFIGURED', `status=${r.status}`);
  r = await req('POST', '/admin/auth/password/forgot', { email: `noconfig-admin-${suffix}@example.com` });
  check('未配置时管理员找回 503 + 明示联系超管/重置脚本', r.status === 503 && String(r.data.message).includes('重置脚本'));
  await stopApi();

  /* ---- 阶段二：SMTP 指向假服务器 ---- */
  await startApi({
    SMTP_ENABLED: '1',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(smtpPort),
    SMTP_SECURE: '0',
    SMTP_USER: 'reset-test@example.com',
    SMTP_PASS: 'fake-smtp-pass',
    SMTP_FROM: '元弈梦媒 <reset-test@example.com>',
    ADMIN_SITE_URL: 'http://127.0.0.1:3102',
  });
  r = await req('GET', '/auth/password/reset-status');
  check('配置后 status mail_configured=true', r.data.mail_configured === true);

  // 建用户并拿到会话
  r = await req('POST', '/auth/email/login', { email: userEmail, password: userOldPw });
  check('测试用户注册登录', r.status === 200 || r.status === 201);
  const userCookie = (r.setCookie.match(/metadream_sid=[^;]+/) ?? [''])[0];
  check('拿到用户会话 cookie', Boolean(userCookie));

  // 防枚举：存在 vs 不存在恒定响应，且只给存在者发信
  const forgotReal = await req('POST', '/auth/password/forgot', { email: userEmail });
  const forgotGhost = await req('POST', '/auth/password/forgot', { email: ghostEmail });
  check('存在邮箱找回 200', forgotReal.status === 200);
  check('不存在邮箱找回同状态码同文案', forgotGhost.status === forgotReal.status && forgotGhost.data.message === forgotReal.data.message);
  const userMail = await waitMail(userEmail);
  check('存在邮箱收到找回邮件', Boolean(userMail));
  await sleep(600);
  check('不存在邮箱未发信', !mails.some((m) => m.rcpt.includes(ghostEmail)));
  check('SMTP 走了 AUTH LOGIN', smtpAuthSeen);
  const extracted = userMail ? tokenFromMail(userMail) : null;
  check('邮件含重置链接令牌', Boolean(extracted?.token));
  const userToken = extracted.token;

  // 冷却限流
  r = await req('POST', '/auth/password/forgot', { email: userEmail });
  check('冷却期内重复申请 429 RATE_LIMITED', r.status === 429 && r.data.code === 'RATE_LIMITED');

  // 错误令牌 / 弱密码不消费令牌
  r = await req('POST', '/auth/password/reset', { token: randomBytes(32).toString('base64url'), new_password: userNewPw, confirm_password: userNewPw });
  check('错误令牌拒绝 400 RESET_TOKEN_INVALID', r.status === 400 && r.data.code === 'RESET_TOKEN_INVALID');
  r = await req('POST', '/auth/password/reset', { token: userToken, new_password: '123', confirm_password: '123' });
  check('弱密码拒绝且不消费令牌', r.status === 400);

  // 正常重置 + 单次使用 + 踢会话 + 新旧密码
  r = await req('POST', '/auth/password/reset', { token: userToken, new_password: userNewPw, confirm_password: userNewPw });
  check('用户重置成功', r.status === 200 && r.data.ok === true);
  r = await req('POST', '/auth/password/reset', { token: userToken, new_password: `${userNewPw}x`, confirm_password: `${userNewPw}x` });
  check('令牌重复使用拒绝', r.status === 400 && r.data.code === 'RESET_TOKEN_INVALID');
  r = await req('GET', '/auth/me', null, userCookie);
  check('重置后旧会话被踢（me 401）', r.status === 401);
  r = await req('POST', '/auth/email/login', { email: userEmail, password: userOldPw });
  check('旧密码登录失败', r.status === 401);
  r = await req('POST', '/auth/email/login', { email: userEmail, password: userNewPw });
  check('新密码登录成功', r.status === 200 || r.status === 201);

  /* ---- 直连临时库：过期令牌 / 日上限 / 管理员种子 ---- */
  const db = new DatabaseSync(dbPath);
  const userRow = db.prepare('SELECT id FROM users WHERE email = ?').get(userEmail);
  const expiredToken = randomBytes(32).toString('base64url');
  db.prepare(
    `INSERT INTO password_reset_tokens (id,account_type,account_id,token_hash,email_hash,request_ip,created_at,expires_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(), 'user', userRow.id,
    createHash('sha256').update(expiredToken).digest('hex'),
    createHash('sha256').update(userEmail).digest('hex'),
    '127.0.0.1', new Date(Date.now() - 3600e3).toISOString(), new Date(Date.now() - 60e3).toISOString(),
  );
  r = await req('POST', '/auth/password/reset', { token: expiredToken, new_password: `${userNewPw}y`, confirm_password: `${userNewPw}y` });
  check('过期令牌拒绝', r.status === 400 && r.data.code === 'RESET_TOKEN_INVALID');

  const dailyEmail = `reset-daily-${suffix}@example.com`;
  const dailyHash = createHash('sha256').update(dailyEmail).digest('hex');
  for (let i = 0; i < 5; i += 1) {
    db.prepare('INSERT INTO password_reset_attempts (id,kind,account_type,email_hash,ip,created_at) VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), 'forgot', 'user', dailyHash, '10.0.0.9', new Date(Date.now() - (i + 2) * 3600e3).toISOString());
  }
  r = await req('POST', '/auth/password/forgot', { email: dailyEmail });
  check('单邮箱日上限 429', r.status === 429 && r.data.code === 'RATE_LIMITED');

  // 管理员：已绑定邮箱 + must_change_password=1 + 一个存量会话
  const adminId = randomUUID();
  db.prepare(
    `INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,last_login_at,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(adminId, `resetadmin${suffix}`, adminEmail, hashPassword(adminOldPw), 'super_admin', 'active', 1, null, new Date().toISOString());
  const adminSid = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO admin_sessions (sid,admin_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(adminSid, adminId, new Date().toISOString(), new Date(Date.now() + 3600e3).toISOString());

  const forgotAdmin = await req('POST', '/admin/auth/password/forgot', { email: adminEmail });
  const forgotAdminGhost = await req('POST', '/admin/auth/password/forgot', { email: `unbound-${suffix}@example.com` });
  check('管理员绑定邮箱找回 200', forgotAdmin.status === 200);
  check('管理员未绑定/不存在邮箱同文案（含未绑定提示）',
    forgotAdminGhost.status === 200 && forgotAdminGhost.data.message === forgotAdmin.data.message
    && String(forgotAdmin.data.message).includes('未绑定邮箱'));
  const adminMail = await waitMail(adminEmail);
  check('管理员收到找回邮件', Boolean(adminMail));
  const adminExtracted = adminMail ? tokenFromMail(adminMail) : null;
  check('管理员邮件链接指向后台 3102', Boolean(adminExtracted?.decoded?.includes('127.0.0.1:3102/reset-password')));
  const adminToken = adminExtracted.token;

  r = await req('POST', '/admin/auth/password/reset', { token: adminToken, new_password: 'short123', confirm_password: 'short123' });
  check('管理员弱密码（<10）拒绝', r.status === 400);
  r = await req('POST', '/admin/auth/password/reset', { token: adminToken, new_password: adminNewPw, confirm_password: adminNewPw });
  check('管理员重置成功', r.status === 200 && r.data.ok === true);
  r = await req('POST', '/admin/auth/password/reset', { token: adminToken, new_password: `${adminNewPw}x`, confirm_password: `${adminNewPw}x` });
  check('管理员令牌重复使用拒绝', r.status === 400);
  r = await req('GET', '/admin/auth/me', null, `metadream_admin_sid=${adminSid}`);
  check('管理员重置后旧会话被踢（me 401）', r.status === 401);
  r = await req('POST', '/admin/auth/login', { identifier: adminEmail, password: adminNewPw });
  check('管理员新密码登录成功且 must_change_password 已清',
    r.status === 200 && r.data.admin?.must_change_password === false);

  // 审计与令牌存储：无明文
  const auditCount = db.prepare('SELECT COUNT(*) AS n FROM password_reset_audit_logs').get().n;
  const auditLeak = db.prepare(
    'SELECT COUNT(*) AS n FROM password_reset_audit_logs WHERE detail LIKE ? OR detail LIKE ?',
  ).get(`%${userToken}%`, `%${adminToken}%`).n;
  const tokenPlain = db.prepare(
    'SELECT COUNT(*) AS n FROM password_reset_tokens WHERE token_hash IN (?,?)',
  ).get(userToken, adminToken).n;
  const adminMirror = db.prepare(
    "SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action LIKE 'password_reset:%'",
  ).get().n;
  check('审计日志已记录申请/成功/失败', auditCount >= 8, `rows=${auditCount}`);
  check('审计不记令牌明文', auditLeak === 0);
  check('令牌表只存哈希', tokenPlain === 0);
  check('管理员事件镜像 admin_audit_logs', adminMirror >= 2, `rows=${adminMirror}`);
  db.close();
} catch (e) {
  failures += 1;
  console.error(`✖ 验证异常：${e?.stack ?? e}`);
} finally {
  await stopApi();
  smtp.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failures ? `\n结果：${failures} 项失败` : '\n结果：全部通过');
process.exit(failures ? 1 : 0);
