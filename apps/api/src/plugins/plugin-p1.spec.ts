/**
 * 插件中心 P1 后端探针（内存 SQLite，不碰真实库）：
 * basic>5 拦 / 内网地址拒 / 未授权能力拒 / 分享未审核标识与篡改拒绝 /
 * 技能不并入插件列表 / 会员门槛引导 / 敏感加密脱敏 / 审计双视图。
 * 运行：cd apps/api && npx tsx src/plugins/plugin-p1.spec.ts
 * （需先 build meta-plugin-core，media_api build 已含）
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { PluginService } from './plugin.service';

process.env.CONFIG_MASTER_KEY = 'spec-master-key';

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec: (sql: string) => db.exec(sql),
    run: (sql: string, ...p: any[]) => db.prepare(sql).run(...p),
    get: (sql: string, ...p: any[]) => db.prepare(sql).get(...p),
    all: (sql: string, ...p: any[]) => db.prepare(sql).all(...p),
  } as any;
}

async function main() {
  const storage = fakeStorage();
  storage.exec(`
    CREATE TABLE balances (user_id TEXT PRIMARY KEY, credits INTEGER DEFAULT 0, member_sku TEXT, member_expires_at TEXT);
    INSERT INTO balances (user_id, credits) VALUES ('u1', 0), ('u2', 0);
    CREATE TABLE skills (id TEXT PRIMARY KEY, name TEXT);
    INSERT INTO skills VALUES ('builtin-script-polish','口播稿润色'), ('ws-abc','我的技能');
    CREATE TABLE skill_mounts (skill_id TEXT, surface TEXT, enabled INTEGER DEFAULT 1);
    INSERT INTO skill_mounts VALUES ('builtin-script-polish','writing',1);
  `);
  const svc = new PluginService(storage, undefined);
  svc.onModuleInit();

  const connector = JSON.parse(JSON.stringify(svc.templates().find((t) => t.key === 'connector')!.manifest));
  connector.id = 'zhangsan.my-connector';
  connector.name = '张三连接器';

  await check('basic>5 字段 manifest 被拦', () => {
    const m = JSON.parse(JSON.stringify(connector));
    m.config_schema = Array.from({ length: 6 }, (_, i) => ({
      key: `field_${i}`, label: `字段${i}`, type: 'text', group: 'basic',
    }));
    const r = svc.validateCustomManifest(m, 'u1');
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /basic 组 6/);
  });

  await check('内网地址声明被拒（域名白名单/连接器地址）', () => {
    const m = JSON.parse(JSON.stringify(connector));
    m.declarative.network_domains = ['127.0.0.1'];
    m.declarative.connector.base_url = 'https://169.254.169.254/latest/meta-data';
    const r = svc.validateCustomManifest(m, 'u1');
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /内网/);
  });

  await check('冒名内置名被拦', () => {
    const m = JSON.parse(JSON.stringify(connector));
    m.name = 'Obsidian';
    const r = svc.validateCustomManifest(m, 'u1');
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /内置名保留/);
  });

  await check('导入自制连接器：默认未启用、权限默认全关', async () => {
    const r = await svc.importCustomManifest(connector, 'u1');
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.plugin.enabled, false);
    assert.equal(r.plugin.permissions['data.read'], false);
    assert.equal(r.plugin.review_status, 'unreviewed');
    assert.ok(r.plugin.author_identity.author_id.startsWith('author_'));
  });

  await check('未授权能力调用被服务端拒绝', async () => {
    await svc.toggle(connector.id, true, 'u1');
    const r = await svc.invoke(connector.id, 'knowledge.read', {}, 'u1');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'permission_denied');
    const undeclared = await svc.invoke(connector.id, 'text.generate', {}, 'u1');
    assert.equal(undeclared.ok, false);
    assert.equal(undeclared.code, 'capability_not_declared');
  });

  await check('敏感配置加密落库、脱敏回显、审计不含正文', async () => {
    const saved = await svc.saveSettings(connector.id, { api_key: 'sk-secret-1234', page_size: 30, hacker: 'x' }, 'u1');
    assert.deepEqual(saved.errors, []);
    assert.deepEqual(saved.unknown_keys, ['hacker']);
    assert.match(String((saved.plugin.config as any).api_key), /\*+1234/);
    const row = storage.get('SELECT config FROM plugin_user_state WHERE owner_user_id=? AND plugin_id=?', 'u1', connector.id);
    assert.match(row.config, /enc:v1:/);
    assert.doesNotMatch(row.config, /sk-secret/);
    const logs = svc.auditLogs('u1', 'user', 'user', connector.id);
    assert.ok(logs.length >= 2);
    assert.doesNotMatch(JSON.stringify(logs), /sk-secret/);
  });

  await check('授权后调用仍挡路径穿越（内网/穿越防线）', async () => {
    await svc.setPermissions(connector.id, { 'data.read': true, 'network.fetch': true }, 'u1');
    const r = await svc.invoke(connector.id, 'knowledge.read', { path: '/../etc/passwd' }, 'u1');
    assert.equal(r.ok, false);
    assert.match(r.message, /path 不合法/);
  });

  await check('分享生成与导入：未审核标识 + 来源哈希，篡改拒绝', async () => {
    const created = svc.createShare(connector.id, 'u1');
    assert.equal(created.ok, true);
    assert.equal(created.share!.review_status, 'unreviewed');
    assert.equal(created.share!.review_label, '用户分享，未经审核');
    assert.ok(created.share!.manifest_hash.length === 64);
    assert.ok(created.share!.distribution_mark.startsWith('wm_'));
    const preview = svc.previewShare(created.share!.share_code, 'u2');
    assert.equal(preview.ok, true);
    const imported = await svc.importShare({ share_code: created.share!.share_code }, 'u2');
    assert.equal(imported.ok, true, imported.message);
    assert.equal(imported.plugin.review_status, 'unreviewed');
    assert.equal(imported.plugin.source_kind, 'share');
    assert.equal(imported.plugin.source_hash, created.share!.manifest_hash);
    assert.equal(imported.plugin.enabled, false);
    const tampered = JSON.parse(JSON.stringify(created.share));
    tampered.manifest.name = '被篡改的名字';
    const rejected = await svc.importShare({ share: tampered }, 'u2');
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /哈希校验失败/);
  });

  await check('作者查重：他人占用同 id 导入被拒', () => {
    const r = svc.validateCustomManifest(connector, 'u2');
    // u2 持分享副本，但以自制名义占用同 id 仍被查重拦截；分享通道更新才放行
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /已被其他作者使用/);
    const r3 = svc.validateCustomManifest(connector, 'u3');
    assert.equal(r3.ok, false);
    assert.match(r3.errors.join(' '), /已被其他作者使用/);
  });

  await check('技能与插件分开：统一列表不含技能、技能数据不动', async () => {
    const list = await svc.list('u1', 'user', { workspace_id: 'ws1' });
    assert.equal(list.filter((x: any) => x.type === 'skill').length, 0);
    assert.equal(await svc.detail('skill:builtin-script-polish', 'u1', 'user', 'ws1'), null);
    const n = storage.get('SELECT COUNT(*) AS n FROM skills');
    assert.equal(Number(n.n), 2);
  });

  await check('会员门槛：未达标不启用、引导三条路、付费开关关', async () => {
    const skillTpl = JSON.parse(JSON.stringify(svc.templates().find((t) => t.key === 'tool')!.manifest));
    skillTpl.id = 'zhangsan.vip-tool';
    skillTpl.name = '会员工具';
    skillTpl.pricing = { mode: 'buyout', points_price: 600, member_tier: 'member', member_access: 'included', trial_days: 7 };
    const imported = await svc.importCustomManifest(skillTpl, 'u1');
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    assert.deepEqual(imported.plugin.price_types, ['member', 'points']);
    assert.equal(imported.plugin.member_gate.allowed, false);
    assert.equal(imported.plugin.member_gate.paid_enabled, false);
    assert.equal(imported.plugin.member_gate.guidance.options.length, 3);
    const toggled: any = await svc.toggle(skillTpl.id, true, 'u1');
    assert.equal(toggled.enabled, false);
    assert.match(toggled.status_message, /会员/);
    storage.run("UPDATE balances SET member_sku='creator', member_expires_at='2099-01-01T00:00:00Z' WHERE user_id='u1'");
    const after: any = await svc.toggle(skillTpl.id, true, 'u1');
    assert.equal(after.enabled, true);
    assert.equal(after.member_gate.grant_source, 'member');
  });

  await check('制作抽屉统一更新：免代码改名、转脚本、转回清脚本、他人拒绝', async () => {
    const renamed = JSON.parse(JSON.stringify(connector));
    renamed.name = '张三连接器改名';
    const r1 = await svc.updateCustomManifest(connector.id, { manifest: renamed }, 'u1');
    assert.equal(r1.ok, true, JSON.stringify(r1.errors));
    assert.equal(r1.plugin.name, '张三连接器改名');
    const scriptTpl = JSON.parse(JSON.stringify(svc.templates().find((t) => t.key === 'script')!.manifest));
    scriptTpl.id = connector.id;
    scriptTpl.name = '张三脚本版';
    const r2 = await svc.updateCustomManifest(connector.id,
      { manifest: scriptTpl, script_source: 'async function run(ctx) { return { ok: true }; }' }, 'u1');
    assert.equal(r2.ok, true, JSON.stringify(r2.errors));
    assert.equal(storage.get('SELECT COUNT(*) AS n FROM plugin_scripts WHERE plugin_id=?', connector.id).n, 1);
    const r3 = await svc.updateCustomManifest(connector.id, { manifest: renamed }, 'u1');
    assert.equal(r3.ok, true, JSON.stringify(r3.errors));
    assert.equal(storage.get('SELECT COUNT(*) AS n FROM plugin_scripts WHERE plugin_id=?', connector.id).n, 0);
    const r4 = await svc.updateCustomManifest(connector.id, { manifest: renamed }, 'u2');
    assert.equal(r4.ok, false);
  });

  await check('收费方式草稿定价：买断/按次/会员双通道可存，超限被拦', async () => {
    const priced = JSON.parse(JSON.stringify(connector));
    priced.pricing = { mode: 'buyout', points_price: 600, member_tier: 'member', member_access: 'included', trial_days: 7 };
    const r1 = await svc.updateCustomManifest(connector.id, { manifest: priced }, 'u1');
    assert.equal(r1.ok, true, JSON.stringify(r1.errors));
    assert.deepEqual(r1.plugin.price_types, ['member', 'points']);
    const over = JSON.parse(JSON.stringify(priced));
    over.pricing = { mode: 'per_use', per_use_points: 1001, member_tier: 'none', member_access: 'none', trial_days: 0 };
    const r2 = await svc.updateCustomManifest(connector.id, { manifest: over }, 'u1');
    assert.equal(r2.ok, false);
    assert.match(r2.errors.join(' '), /上限 1000/);
  });

  await check('审计作者视图与水印查询', () => {
    const authorLogs = svc.auditLogs('u1', 'user', 'author', connector.id);
    assert.ok(authorLogs.some((l: any) => l.action === 'import' || l.action === 'share'));
    const marks = svc.distributionMarks('u1', 'user');
    assert.ok(marks.length >= 1);
    assert.ok(marks.every((m: any) => m.mark.startsWith('wm_')));
  });

  console.log(`\nplugin-p1 spec: ${passed} passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
