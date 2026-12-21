/**
 * 插件市场 P0 契约测试（隔离，不碰真实仓库/数据库）。
 * 驱动编译后的 PluginService，mock fetch，验证：
 *   安装（sha256 + 落盘 + scan）→ 升级（版本比较 + config 保留）→ 卸载（删目录 + sqlite）。
 * 运行：node e2e/plugin-market-contract.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(process.cwd());
const SVC = path.join(ROOT, 'apps/api/dist/plugins/plugin.service.js');

// ── 临时目录 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-market-'));
const pluginDir = path.join(tmp, 'plugins');
fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'registry.json'), JSON.stringify({
  version: 1,
  plugins: [{ id: 'test-market-plugin', name: '测试市场插件', description: 'fixture', version: '1.1.0', repo: 'owner/repo' }],
}));
process.env.PLUGINS_DIR = pluginDir;
process.env.DATABASE_PATH = path.join(tmp, 'test.db');

const sha = (s) => createHash('sha256').update(s).digest('hex');

// ── mock 远端 manifest（按 ref / 版本切换）──
let remoteVersion = '1.0.0';
const manifest = (id, version) => JSON.stringify({
  id, name: '测试市场插件', version, description: 'contract fixture',
  capabilities: ['test'], settings: [{ key: 'token', type: 'string', default: 'x' }],
});
let fetchCalls = [];
globalThis.fetch = async (url) => {
  fetchCalls.push(url);
  const m = manifest('test-market-plugin', remoteVersion);
  return {
    ok: true,
    headers: { get: () => 'application/json' },
    arrayBuffer: async () => Buffer.from(m),
  };
};

// ── 最小 StorageService stub ──
const db = new DatabaseSync(process.env.DATABASE_PATH);
db.exec(`CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, enabled INTEGER DEFAULT 1, config TEXT DEFAULT '{}', installed_at TEXT, updated_at TEXT)`);
const storage = {
  run: (sql, ...args) => db.prepare(sql).run(...args),
  get: (sql, ...args) => db.prepare(sql).get(...args),
  all: (sql, ...args) => db.prepare(sql).all(...args),
};

const { PluginService } = await import(SVC);
const svc = new PluginService(storage);
svc.onModuleInit();

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

// ── 1. 安装 ──
const inst = await svc.installFromGithub({ repo: 'owner/repo', ref: 'main' });
check('安装成功', inst.ok === true, JSON.stringify(inst).slice(0, 120));
check('安装落盘 manifest', fs.existsSync(path.join(pluginDir, 'test-market-plugin', 'manifest.json')));
check('安装写入 source.sha256', !!svc.manifests.get('test-market-plugin')?.source?.sha256);
check('安装触发 scan（内存可见）', !!svc.manifests.get('test-market-plugin'));
const savedSha = svc.manifests.get('test-market-plugin')?.source?.sha256;
check('sha256 正确', savedSha === sha(manifest('test-market-plugin', '1.0.0')), savedSha?.slice(0, 12));

// ── 2. 用户改 config ──
await svc.saveConfig('test-market-plugin', { token: 'MY_TOKEN' });
check('用户 config 已写入', svc.parse(svc.row('test-market-plugin').config).token === 'MY_TOKEN');

// ── 3. 无新版本时升级被拒 ──
const noop = await svc.upgrade('test-market-plugin');
check('同版本升级被拒', noop.ok === false, noop.message);

// ── 4. 有更高版本时升级成功且 config 保留 ──
remoteVersion = '1.1.0';
const up = await svc.upgrade('test-market-plugin');
check('升级成功', up.ok === true, up.message);
check('升级后版本更新', svc.manifests.get('test-market-plugin')?.version === '1.1.0');
check('升级保留用户 config', svc.parse(svc.row('test-market-plugin').config).token === 'MY_TOKEN');

// ── 5. 市场条目带安装状态 ──
const market = await svc.marketSearch();
check('市场含已安装条目', market.items.some((i) => i.id === 'test-market-plugin' && i.installed));

// ── 6. 卸载 ──
const un = svc.uninstall('test-market-plugin');
check('卸载成功', un.ok === true, un.message);
check('卸载删目录', !fs.existsSync(path.join(pluginDir, 'test-market-plugin')));
check('卸载删 sqlite 行', !svc.row('test-market-plugin'));

// ── 7. 内置插件拒绝卸载（用一个无 source 的 manifest）──
fs.mkdirSync(path.join(pluginDir, 'builtin-x'), { recursive: true });
fs.writeFileSync(path.join(pluginDir, 'builtin-x', 'manifest.json'), JSON.stringify({
  id: 'builtin-x', name: '内置', version: '1.0.0', description: 'x',
}));
svc.scan();
const rej = svc.uninstall('builtin-x');
check('内置插件拒绝卸载', rej.ok === false, rej.message);

db.close();
fs.rmSync(tmp, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
