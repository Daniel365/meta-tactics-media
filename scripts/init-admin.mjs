#!/usr/bin/env node
/**
 * 元弈梦媒后台管理员初始化（本机互补脚本，与 3102 /setup 引导页同口径）。
 *
 * 用法：
 *   node scripts/init-admin.mjs              # 优先走本机 API（3101）初始化
 *   node scripts/init-admin.mjs --status     # 只看初始化状态
 *   node scripts/init-admin.mjs --db <path>  # API 未启动时直写 SQLite（须显式给库路径）
 *   ADMIN_API_BASE=http://127.0.0.1:3101 node scripts/init-admin.mjs
 *
 * 安全口径：仅未初始化时可执行（无管理员 / 旧版种子 admin 仍默认密码未认领），
 * 已初始化直接拒绝，不提供重置他人密码功能；密码只在终端隐藏输入，
 * 不写文件、不进日志/审计。忘记已初始化管理员密码时，请停 API 后备份数据库，
 * 再由超管在后台「系统用户」重置，或人工核对 admin_users 后处理——本脚本不绕过。
 */
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as readline from 'node:readline'

const SEED_DEFAULT_PASSWORD = 'admin123456'
const API_BASE = (process.env.ADMIN_API_BASE || 'http://127.0.0.1:3101').replace(/\/$/, '')
const args = process.argv.slice(2)
const statusOnly = args.includes('--status')
const dbIdx = args.indexOf('--db')
const dbPath = dbIdx >= 0 ? args[dbIdx + 1] : process.env.DATABASE_PATH || ''

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false
  const [salt, hex] = stored.split(':')
  const a = scryptSync(password, salt, 64)
  const b = Buffer.from(hex, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}
function validate(username, email, password, confirm) {
  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) return '用户名需为 2-32 位字母、数字、下划线、点或连字符'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '管理员邮箱必填且格式需正确'
  if (password.length < 10) return '管理员密码至少 10 位'
  if (password === SEED_DEFAULT_PASSWORD) return '不能使用旧版种子默认密码'
  if (password.toLowerCase() === username.toLowerCase()) return '密码不能与用户名相同'
  if (password !== confirm) return '两次输入的密码不一致'
  return ''
}

/** 终端提问：TTY 用 readline（hidden 关回显）；管道输入用行迭代器，避免缓冲行丢失 */
let rl = null
let muted = false
let lineIter = null
async function ask(question, hidden = false) {
  process.stdout.write(question)
  if (!process.stdin.isTTY) {
    if (!lineIter) {
      rl = readline.createInterface({ input: process.stdin })
      lineIter = rl[Symbol.asyncIterator]()
    }
    const { value, done } = await lineIter.next()
    return done ? '' : value
  }
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    const orig = rl._writeToOutput.bind(rl)
    rl._writeToOutput = (chunk) => { if (!muted) orig(chunk) }
  }
  return new Promise((resolve) => {
    rl.question('', (answer) => {
      muted = false
      if (hidden) process.stdout.write('\n')
      resolve(answer)
    })
    if (hidden) muted = true
  })
}
function closeAsk() { rl?.close(); rl = null; lineIter = null }

async function promptCredentials() {
  const username = (await ask('管理员用户名 [admin]: ')).trim() || 'admin'
  const email = (await ask('管理员邮箱（可邮箱登录）: ')).trim().toLowerCase()
  const password = await ask('管理员密码（至少 10 位，输入不回显）: ', true)
  const confirm = await ask('再次输入密码: ', true)
  closeAsk()
  const err = validate(username, email, password, confirm)
  if (err) throw new Error(err)
  return { username, email, password }
}

async function apiSetup() {
  const statusRes = await fetch(`${API_BASE}/api/admin/setup/status`)
  const status = await statusRes.json().catch(() => ({}))
  if (!statusRes.ok) {
    throw new Error(`查询初始化状态失败（${statusRes.status}）：${status.message || '请确认在本机运行且 API 已启动'}`)
  }
  console.log(`初始化状态：${status.needs_setup ? `未初始化（${status.reason}）` : '已初始化，引导已锁定'}`)
  if (!status.needs_setup || statusOnly) return
  const { username, email, password } = await promptCredentials()
  const res = await fetch(`${API_BASE}/api/admin/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password, confirm_password: password }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`初始化失败（${res.status}）：${data.message || res.statusText}`)
  console.log(`完成：超级管理员 ${data.username} 已创建，setup 已锁定。请打开后台 3102 登录验证。`)
}

async function dbSetup() {
  const file = path.resolve(dbPath)
  if (!fs.existsSync(file)) throw new Error(`数据库文件不存在：${file}（请先启动一次 API 建库，或核对 --db 路径）`)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE, email TEXT, password_hash TEXT, role_code TEXT,
      status TEXT DEFAULT 'active', must_change_password INTEGER DEFAULT 0,
      last_login_at TEXT, created_at TEXT);
      CREATE TABLE IF NOT EXISTS admin_sessions (
        sid TEXT PRIMARY KEY, admin_id TEXT, created_at TEXT, expires_at TEXT);
      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id TEXT PRIMARY KEY, admin_id TEXT, action TEXT, target TEXT, detail TEXT, created_at TEXT);`)
    const rows = db.prepare(
      "SELECT * FROM admin_users WHERE COALESCE(status,'active') != 'deleted' ORDER BY created_at, id",
    ).all()
    const only = rows.length === 1 ? rows[0] : null
    const isSeedDefault = !!only
      && String(only.username).toLowerCase() === 'admin'
      && only.role_code === 'super_admin'
      && only.status === 'active'
      && only.must_change_password === 1
      && verifyPassword(SEED_DEFAULT_PASSWORD, only.password_hash)
    const reason = rows.length === 0 ? 'no_admin' : isSeedDefault ? 'seed_default_password' : 'initialized'
    console.log(`初始化状态（直写库 ${file}）：${reason === 'initialized' ? '已初始化，引导已锁定' : `未初始化（${reason}）`}`)
    if (reason === 'initialized' || statusOnly) return
    console.log('注意：直写模式请先停止 API（3101），避免与运行中进程争锁；完成后重启 API。')
    // 存量库补 email 列（与 API 迁移同口径）
    const cols = db.prepare('PRAGMA table_info(admin_users)').all()
    if (!cols.some((c) => c.name === 'email')) db.exec('ALTER TABLE admin_users ADD COLUMN email TEXT')
    const { username, email, password } = await promptCredentials()
    const emailClash = db.prepare("SELECT id FROM admin_users WHERE email = ? COLLATE NOCASE AND COALESCE(status,'active') != 'deleted' LIMIT 1").get(email)
    if (emailClash && (!only || emailClash.id !== only.id)) throw new Error('该邮箱已被其他管理员使用，请换一个邮箱')
    const clash = db.prepare('SELECT id FROM admin_users WHERE username = ? COLLATE NOCASE LIMIT 1').get(username)
    if (clash && (!only || clash.id !== only.id)) throw new Error('该用户名已被占用，请换一个用户名')
    const now = new Date().toISOString()
    db.exec('BEGIN IMMEDIATE')
    try {
      let adminId
      if (isSeedDefault) {
        adminId = only.id
        db.prepare(`UPDATE admin_users SET username=?, email=?, password_hash=?, role_code='super_admin',
          status='active', must_change_password=0, last_login_at=NULL WHERE id=?`)
          .run(username, email, hashPassword(password), adminId)
        db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(adminId)
      } else {
        adminId = randomUUID()
        db.prepare(`INSERT INTO admin_users (id,username,email,password_hash,role_code,status,must_change_password,last_login_at,created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(adminId, username, email, hashPassword(password), 'super_admin', 'active', 0, null, now)
      }
      db.prepare('INSERT INTO admin_audit_logs (id,admin_id,action,target,detail,created_at) VALUES (?,?,?,?,?,?)')
        .run(randomUUID(), adminId, 'admin:setup_initialize', username, JSON.stringify({ reason, via: 'init-admin-script-db' }), now)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    console.log(`完成：超级管理员 ${username} 已创建。请重启 API 后打开后台 3102 登录验证。`)
  } finally {
    db.close()
  }
}

try {
  if (dbIdx >= 0 || (dbPath && args.includes('--db'))) await dbSetup()
  else {
    try {
      await apiSetup()
    } catch (e) {
      if (e?.cause?.code === 'ECONNREFUSED' || /fetch failed/.test(String(e?.message))) {
        console.error(`无法连接本机 API（${API_BASE}）。请先启动 API 后重试，或停 API 后用直写模式：`)
        console.error('  node scripts/init-admin.mjs --db apps/api/data/app.db')
        process.exit(1)
      }
      throw e
    }
  }
} catch (e) {
  console.error(`错误：${e.message}`)
  process.exit(1)
}
