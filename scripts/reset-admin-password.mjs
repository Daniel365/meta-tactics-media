#!/usr/bin/env node
/**
 * 元弈梦媒后台管理员密码本机重置（忘记密码时用，与 init-admin.mjs 分工）。
 *
 * - init-admin / 3102 /setup 只在未初始化时可用，已初始化会锁定拒绝，不能重置。
 * - 本脚本只在本机交互终端运行：列出管理员 -> 选账号 -> 隐藏输入新密码两次
 *   -> 先 VACUUM 备份数据库 -> 更新 scrypt 哈希、清该管理员会话、写审计。
 * - 密码不回显、不写文件、不进日志/审计；不要把密码发到聊天里。
 *
 * 用法：双击 scripts/reset-admin-password.command，或 node scripts/reset-admin-password.mjs
 * 可选：--db <path> 指定库（默认 apps/api/data/app.db）
 */
import { randomBytes, randomUUID, scryptSync } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dbIdx = args.indexOf('--db')
const dbPath = path.resolve(dbIdx >= 0 ? args[dbIdx + 1] : path.join(root, 'apps/api/data/app.db'))
const logPath = path.join(root, 'scripts/reset-admin-password.log')

function logResult(line) {
  try { fs.appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`) } catch {}
}
function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`
}

let rl = null
let muted = false
function ask(question, hidden = false) {
  process.stdout.write(question)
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

async function main() {
  if (!process.stdin.isTTY) throw new Error('只能在本机交互终端运行（双击 .command），拒绝管道/远程输入密码')
  if (!fs.existsSync(dbPath)) throw new Error(`数据库文件不存在：${dbPath}`)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const cols = db.prepare('PRAGMA table_info(admin_users)').all()
    if (!cols.length) throw new Error('admin_users 表不存在，尚未初始化，请先走 3102 /setup')
    const hasEmail = cols.some((c) => c.name === 'email')
    const rows = db.prepare(
      `SELECT id, username, ${hasEmail ? 'email' : "'' AS email"}, role_code, status
       FROM admin_users WHERE COALESCE(status,'active') != 'deleted' ORDER BY created_at, id`,
    ).all()
    if (!rows.length) throw new Error('没有管理员账号，请先走 3102 /setup 初始化')
    console.log('现有管理员（不含密码信息）：')
    rows.forEach((r, i) => console.log(`  ${i + 1}. ${r.username}${r.email ? ` <${r.email}>` : '（未绑定邮箱）'}  角色=${r.role_code}  状态=${r.status}`))
    const ident = (await ask('输入要重置的用户名或邮箱（直接回车选第 1 个）: ')).trim()
    const target = ident
      ? rows.find((r) => String(r.username).toLowerCase() === ident.toLowerCase()
          || String(r.email || '').toLowerCase() === ident.toLowerCase())
      : rows[0]
    if (!target) throw new Error(`找不到管理员：${ident}`)
    if (target.status !== 'active') throw new Error(`该账号状态为 ${target.status}，本脚本只重置 active 账号`)
    const confirmName = (await ask(`确认重置 ${target.username} 的密码？再输入一次用户名确认: `)).trim()
    if (confirmName.toLowerCase() !== String(target.username).toLowerCase()) throw new Error('确认用户名不一致，已取消，未做任何修改')
    const password = await ask('新密码（至少 10 位，输入不回显）: ', true)
    const confirm = await ask('再次输入新密码: ', true)
    rl?.close(); rl = null
    if (password.length < 10) throw new Error('密码至少 10 位，已取消，未做任何修改')
    if (password !== confirm) throw new Error('两次输入的密码不一致，已取消，未做任何修改')
    if (password.toLowerCase() === String(target.username).toLowerCase()) throw new Error('密码不能与用户名相同')
    if (target.email && password.toLowerCase() === String(target.email).toLowerCase()) throw new Error('密码不能与邮箱相同')
    if (password === 'admin123456') throw new Error('不能使用旧版种子默认密码')

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const backupPath = `${dbPath}.bak-reset-admin-${stamp}`
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`)
    console.log(`已备份数据库：${backupPath}`)

    const now = new Date().toISOString()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('UPDATE admin_users SET password_hash=?, must_change_password=0 WHERE id=?')
        .run(hashPassword(password), target.id)
      db.exec(`CREATE TABLE IF NOT EXISTS admin_sessions (
        sid TEXT PRIMARY KEY, admin_id TEXT, created_at TEXT, expires_at TEXT);
        CREATE TABLE IF NOT EXISTS admin_audit_logs (
          id TEXT PRIMARY KEY, admin_id TEXT, action TEXT, target TEXT, detail TEXT, created_at TEXT);`)
      db.prepare('DELETE FROM admin_sessions WHERE admin_id=?').run(target.id)
      db.prepare('INSERT INTO admin_audit_logs (id,admin_id,action,target,detail,created_at) VALUES (?,?,?,?,?,?)')
        .run(randomUUID(), target.id, 'admin:password_reset_local', target.username,
          JSON.stringify({ via: 'reset-admin-password-script', backup: path.basename(backupPath) }), now)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    console.log(`完成：${target.username} 密码已重置，旧会话已清除。`)
    console.log('请打开 http://127.0.0.1:3102/login 用用户名或邮箱 + 新密码登录；若仍失败，重启 API（3101）后再试。')
    logResult(`OK reset username=${target.username} backup=${path.basename(backupPath)}`)
  } finally {
    rl?.close()
    db.close()
  }
}

try {
  await main()
} catch (e) {
  console.error(`错误：${e.message}`)
  logResult(`FAIL ${e.message}`)
  process.exit(1)
}
