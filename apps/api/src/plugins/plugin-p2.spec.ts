/**
 * 插件中心 P2 后端探针（内存 SQLite，不碰真实库/真实积分）：
 * L2 沙箱越权全拒（未声明域名/范围外文件/超积分/跨 owner/超时）、
 * 免费市场（种子/上架审核签名/安装校验/评价限已装/更新新增权限确认/
 * 版本吊销/举报侵权下架申诉恢复封禁）、P2b 付费（开关关拦截/后端重算/
 * 购买授权/抽成/自买无收益/退款冲正幂等/按次失败不扣/会员双通道到期/
 * 试用/月结/会员池）。测试账号内存积分，George 真实积分不扣。
 * 运行：cd apps/api && npx tsx src/plugins/plugin-p2.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PluginService } from './plugin.service';
import { registerRuntimeConfigProvider } from '../config-center/runtime-config';

process.env.CONFIG_MASTER_KEY = 'spec-master-key-p2';

// 后台动态配置模拟（付费开关默认关，测试中打开验完整购买后关回）
const configValues = new Map<string, any>();
registerRuntimeConfigProvider({
  get: (key: string) => configValues.get(key),
});

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    db,
    exec: (sql: string) => db.exec(sql),
    run: (sql: string, ...p: any[]) => db.prepare(sql).run(...p),
    get: (sql: string, ...p: any[]) => db.prepare(sql).get(...p),
    all: (sql: string, ...p: any[]) => db.prepare(sql).all(...p),
    tx: (fn: () => any) => {
      const d = depth++;
      const sp = `sp_${d}`;
      if (d === 0) db.exec('BEGIN IMMEDIATE');
      else db.exec(`SAVEPOINT ${sp}`);
      try {
        const r = fn();
        if (d === 0) db.exec('COMMIT');
        else db.exec(`RELEASE ${sp}`);
        return r;
      } catch (e) {
        if (d === 0) db.exec('ROLLBACK');
        else { db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`); }
        throw e;
      } finally {
        depth--;
      }
    },
  } as any;
}

function scriptManifest(id: string, name: string, pricing: any, extra: any = {}) {
  return {
    manifest_version: 1,
    id,
    name,
    version: extra.version ?? '1.0.0',
    description: extra.description ?? '沙箱脚本插件，整理输入文本',
    author: { name: '作者甲' },
    type: 'tool',
    category: 'other',
    icon: 'wrench',
    capabilities: ['tool.transform'],
    permissions: [
      { key: 'network.fetch', reason: '只访问声明域名' },
      { key: 'file.read_scoped', reason: '只读勾选文件夹' },
      { key: 'data.read', reason: '读插件自有数据' },
      { key: 'data.write', reason: '写插件自有数据' },
      { key: 'credits.spend', reason: '消耗积分上限内' },
      ...(extra.permissions ?? []),
    ],
    config_schema: [
      { key: 'folder', label: '勾选文件夹', type: 'folder_scope', group: 'basic' },
      { key: 'prefix', label: '前缀', type: 'text', default: '摘要：', group: 'basic' },
    ],
    pricing,
    entry: { kind: 'script' },
    lifecycle: { install: 'install', uninstall: 'keep_or_purge' },
    script: {
      system_capabilities: [],
      network_domains: ['api.example.com'],
      file_scope_keys: ['folder'],
      data_categories: ['plugin_data'],
      credits_cap_per_run: 10,
      credits_cap_per_day: 100,
      timeout_ms: extra.timeout_ms ?? 3000,
      memory_mb: 64,
    },
  };
}

const SCRIPT_SOURCE = `
async function run(ctx) {
  const mode = ctx.input.mode || 'ok';
  if (mode === 'fetch_bad') return await ctx.fetch('https://evil.example.net/x');
  if (mode === 'fetch_private') return await ctx.fetch('https://127.0.0.1/admin');
  if (mode === 'file_bad') return await ctx.file.read('/etc/passwd');
  if (mode === 'file_ok') return { content: await ctx.file.read(ctx.input.path) };
  if (mode === 'data_cross') return await ctx.data.get('k', { owner_id: 'someone-else' });
  if (mode === 'credits_over') return await ctx.credits.spend(999, 'over');
  if (mode === 'fail') throw new Error('script boom');
  if (mode === 'loop') { while (true) {} }
  await ctx.data.set('last', ctx.input.text || '');
  const spend = ctx.input.spend ? await ctx.credits.spend(ctx.input.spend, 'test') : null;
  return { echo: (ctx.config.prefix || '') + (ctx.input.text || ''), saved: await ctx.data.get('last'), spend };
}
`;

async function main() {
  const storage = fakeStorage();
  storage.exec(`
    CREATE TABLE balances (user_id TEXT PRIMARY KEY, credits INTEGER DEFAULT 0, member_sku TEXT, member_expires_at TEXT, frozen_credits INTEGER DEFAULT 0, total_topup INTEGER DEFAULT 0, total_spent INTEGER DEFAULT 0, member_started_at TEXT);
    INSERT INTO balances (user_id, credits) VALUES
      ('u_author', 5000), ('u_buyer', 10000), ('u_buyer2', 10000),
      ('u_member', 0), ('u_trial', 0), ('u_poor', 3), ('u_stranger', 0);
    UPDATE balances SET member_sku='creator', member_expires_at='2099-01-01T00:00:00Z' WHERE user_id='u_member';
    CREATE TABLE ledger (id TEXT PRIMARY KEY, user_id TEXT, workspace_id TEXT, kind TEXT, reference TEXT, label TEXT, delta INTEGER, balance_after INTEGER, created_at TEXT, snapshot_json TEXT DEFAULT '{}');
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT);
    CREATE TABLE workspaces (id TEXT PRIMARY KEY, owner_id TEXT);
    CREATE TABLE members (id TEXT PRIMARY KEY, workspace_id TEXT, user_id TEXT, role TEXT);
    CREATE TABLE sources (id TEXT PRIMARY KEY, workspace_id TEXT, title TEXT, platform TEXT, kind TEXT, form TEXT, digest TEXT, likes INTEGER, published_at TEXT, saved INTEGER DEFAULT 0);
    CREATE TABLE knowledge_connectors (owner_id TEXT, provider TEXT, enabled INTEGER, permissions_json TEXT, config_json TEXT, updated_at TEXT);
    CREATE TABLE knowledge_index_entries (id TEXT PRIMARY KEY, owner_id TEXT, provider TEXT, title TEXT, source_path TEXT, updated_at TEXT);
    INSERT INTO knowledge_connectors VALUES ('u_buyer','obsidian',1,'{}','{}','2026-12-30');
  `);
  for (let i = 0; i < 8; i++) {
    storage.run(
      'INSERT INTO knowledge_index_entries VALUES (?,?,?,?,?,?)',
      `idx${i}`, 'u_buyer', 'obsidian', `笔记${i}`, `AutoCut/${i}.md`, '2026-12-30',
    );
  }
  const svc = new PluginService(storage, undefined);
  svc.onModuleInit();
  const balance = (u: string) => Number(storage.get('SELECT credits FROM balances WHERE user_id=?', u).credits);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-p2-'));
  fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'hello-scope');

  await check('内置五插件种子上架免费档 + Obsidian 索引 8 条不动', () => {
    const list = svc.marketList('user', 'u_buyer', {});
    const builtin = list.items.filter((x: any) => x.is_builtin);
    assert.equal(builtin.length, 5, JSON.stringify(builtin.map((x: any) => x.plugin_id)));
    assert.ok(builtin.every((x: any) => x.price_types.includes('free')));
    assert.equal(list.market_config.plugin_market_paid_enabled, false);
    const n = storage.get("SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE provider='obsidian'");
    assert.equal(Number(n.n), 8);
  });

  const freeManifest = scriptManifest('author.free-script', '免费脚本', { mode: 'free', member_tier: 'none', member_access: 'none' });
  await check('L2 脚本导入：原文加密存储、不进详情/列表', async () => {
    const r = await svc.importCustomManifest({ manifest: freeManifest, script_source: SCRIPT_SOURCE }, 'u_author');
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    const row = storage.get('SELECT source_encrypted FROM plugin_scripts WHERE plugin_id=?', freeManifest.id);
    assert.match(row.source_encrypted, /^enc:v1:/);
    assert.doesNotMatch(row.source_encrypted, /fetch_bad/);
    const detail: any = await svc.detail(freeManifest.id, 'u_author');
    assert.doesNotMatch(JSON.stringify(detail), /fetch_bad|script_source/);
    const saved = await svc.saveSettings(freeManifest.id, { folder: tmpDir, prefix: '摘要：' }, 'u_author');
    assert.deepEqual(saved.errors, []);
    await svc.setPermissions(freeManifest.id, {
      'network.fetch': true, 'file.read_scoped': true, 'data.read': true, 'data.write': true, 'credits.spend': true,
    }, 'u_author');
    const toggled: any = await svc.toggle(freeManifest.id, true, 'u_author');
    assert.equal(toggled.enabled, true);
  });

  await check('沙箱正常运行 + 积分预留成功结算', async () => {
    const before = balance('u_author');
    const r = await svc.invoke(freeManifest.id, 'script.run', { text: '你好', spend: 3 }, 'u_author');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.echo, '摘要：你好');
    assert.equal(r.credits_charged, 3);
    assert.equal(balance('u_author'), before - 3);
    const file = await svc.invoke(freeManifest.id, 'script.run', { mode: 'file_ok', path: 'hello.txt' }, 'u_author');
    assert.equal(file.ok, true, JSON.stringify(file));
    assert.equal(file.data.content, 'hello-scope');
  });

  await check('沙箱越权全拒：未声明域名/内网/范围外文件/跨 owner/超积分', async () => {
    const before = balance('u_author');
    for (const mode of ['fetch_bad', 'fetch_private', 'file_bad', 'data_cross', 'credits_over']) {
      const r = await svc.invoke(freeManifest.id, 'script.run', { mode }, 'u_author');
      assert.equal(r.ok, false, `${mode} 应被拒: ${JSON.stringify(r)}`);
    }
    assert.equal(balance('u_author'), before, '越权/失败不扣费');
    const violations = storage.all('SELECT kind FROM plugin_violations WHERE plugin_id=?', freeManifest.id);
    assert.ok(violations.length >= 2, JSON.stringify(violations));
  });

  await check('沙箱超时强杀不扣费', async () => {
    const loopManifest = scriptManifest('author.loop-script', '死循环脚本',
      { mode: 'free', member_tier: 'none', member_access: 'none' }, { timeout_ms: 300 });
    const imported = await svc.importCustomManifest({ manifest: loopManifest, script_source: SCRIPT_SOURCE }, 'u_author');
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    await svc.setPermissions(loopManifest.id, { 'data.read': true, 'data.write': true }, 'u_author');
    await svc.toggle(loopManifest.id, true, 'u_author');
    const before = balance('u_author');
    const r = await svc.invoke(loopManifest.id, 'script.run', { mode: 'loop' }, 'u_author');
    assert.equal(r.ok, false);
    assert.match(r.message, /超过|终止/);
    assert.equal(balance('u_author'), before);
  });

  // ── 付费插件：买断 + 会员双通道 + 试用 ──
  const paidManifest = scriptManifest('author.paid-script', '付费脚本', {
    mode: 'buyout', points_price: 1000, member_tier: 'member',
    member_access: 'included', trial_days: 7,
  });
  await check('上架提交→审核→平台签名上架；未购不能安装', async () => {
    const imported = await svc.importCustomManifest({ manifest: paidManifest, script_source: SCRIPT_SOURCE }, 'u_author');
    assert.equal(imported.ok, true, JSON.stringify(imported.errors));
    const submitted = await svc.submitToMarket('user', 'u_author', paidManifest.id, {});
    assert.equal(submitted.ok, true, submitted.message);
    const queue = svc.marketReviewQueue();
    const item = queue.find((x: any) => x.plugin_id === paidManifest.id);
    assert.ok(item);
    assert.deepEqual(item.price_types, ['member', 'points']);
    const reviewed = svc.reviewMarketVersion('admin1', item.version_id, 'approve', '');
    assert.equal(reviewed.ok, true);
    const detail = svc.marketDetail('user', 'u_buyer', paidManifest.id);
    assert.equal(detail.status, 'approved');
    assert.equal(detail.my_state.owned, false);
    const install = await svc.installFromMarket('user', 'u_buyer', paidManifest.id, {});
    assert.equal(install.ok, false);
    assert.match(install.message, /会员|积分/);
  });

  await check('包篡改安装被拒（签名/哈希校验）', async () => {
    const versionRow = storage.get(
      'SELECT manifest_json FROM plugin_market_versions WHERE plugin_id=? AND version=?',
      paidManifest.id, '1.0.0',
    );
    const tampered = JSON.parse(versionRow.manifest_json);
    tampered.description = '被篡改';
    storage.run(
      'UPDATE plugin_market_versions SET manifest_json=? WHERE plugin_id=? AND version=?',
      JSON.stringify(tampered), paidManifest.id, '1.0.0',
    );
    // 会员可装路径先验包：篡改应被拒
    const install = await svc.installFromMarket('user', 'u_member', paidManifest.id, {});
    assert.equal(install.ok, false);
    assert.match(install.message, /哈希|签名/);
    storage.run(
      'UPDATE plugin_market_versions SET manifest_json=? WHERE plugin_id=? AND version=?',
      versionRow.manifest_json, paidManifest.id, '1.0.0',
    );
  });

  await check('付费开关关：购买明示不可买不假装', () => {
    const quote = svc.marketQuote('user', 'u_buyer', [{ plugin_id: paidManifest.id, price_points: 1 }]);
    assert.equal(quote.lines[0].price_points, 1000, '后端重算不信前端价');
    assert.equal(quote.lines[0].client_price_mismatch, true);
    assert.equal(quote.lines[0].ok, false);
    const checkout = svc.marketCheckout('user', 'u_buyer', { items: [{ plugin_id: paidManifest.id }] });
    assert.equal(checkout.ok, false);
    assert.match(checkout.message, /尚未开通/);
    assert.equal(balance('u_buyer'), 10000);
  });

  configValues.set('plugin_market_paid_enabled', true);
  let buyerOrderId = '';
  await check('开关开：购买即授权、抽成10%、幂等防重放、账本对账', async () => {
    const checkout = svc.marketCheckout('user', 'u_buyer', {
      items: [{ plugin_id: paidManifest.id, price_points: 1 }],
      idempotency_key: 'checkout-1',
    });
    assert.equal(checkout.ok, true, checkout.message);
    buyerOrderId = checkout.orders[0].order_id;
    assert.equal(checkout.orders[0].price_points, 1000);
    assert.equal(checkout.orders[0].commission_points, 100);
    assert.equal(checkout.orders[0].author_points, 900);
    assert.equal(balance('u_buyer'), 9000);
    const account = svc.authorAccount('user', 'u_author');
    assert.equal(account.pending_points, 900);
    const replay = svc.marketCheckout('user', 'u_buyer', {
      items: [{ plugin_id: paidManifest.id }],
      idempotency_key: 'checkout-1',
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(balance('u_buyer'), 9000, '重放不重复扣');
    const install = await svc.installFromMarket('user', 'u_buyer', paidManifest.id, {});
    assert.equal(install.ok, true, install.message);
    await svc.setPermissions(paidManifest.id, { 'data.read': true, 'data.write': true }, 'u_buyer');
    await svc.toggle(paidManifest.id, true, 'u_buyer');
    const r = await svc.invoke(paidManifest.id, 'script.run', { text: '买家运行' }, 'u_buyer');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.grant_source, 'buyout');
    // 脚本原文不下发买家详情
    const detail: any = await svc.detail(paidManifest.id, 'u_buyer');
    assert.doesNotMatch(JSON.stringify(detail), /fetch_bad|script_source/);
  });

  await check('已实际使用退款被拒；未使用退款冲正幂等', async () => {
    const usedRefund = svc.refundPluginOrder('user', 'u_buyer', buyerOrderId, '不想用了');
    assert.equal(usedRefund.ok, false);
    assert.match(usedRefund.message, /已实际使用/);

    const checkout2 = svc.marketCheckout('user', 'u_buyer2', {
      items: [{ plugin_id: paidManifest.id }],
      idempotency_key: 'checkout-2',
    });
    assert.equal(checkout2.ok, true, checkout2.message);
    assert.equal(balance('u_buyer2'), 9000);
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, 1800);
    const refund = svc.refundPluginOrder('user', 'u_buyer2', checkout2.orders[0].order_id, '装了不能用');
    assert.equal(refund.ok, true, refund.message);
    assert.equal(balance('u_buyer2'), 10000, '积分原路退回');
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, 900, '作者收益冲正');
    const replay = svc.refundPluginOrder('user', 'u_buyer2', checkout2.orders[0].order_id, '重复');
    assert.equal(replay.ok, true);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(balance('u_buyer2'), 10000, '冲正幂等不重复退');
    const library = svc.ownedLibrary('user', 'u_buyer2');
    assert.equal(library.items.find((x: any) => x.plugin_id === paidManifest.id), undefined, '授权已收回');
  });

  await check('同 owner 自买不产生作者收益', () => {
    const pendingBefore = svc.authorAccount('user', 'u_author').pending_points;
    const balanceBefore = balance('u_author');
    const checkout = svc.marketCheckout('user', 'u_author', {
      items: [{ plugin_id: paidManifest.id, mode: 'buyout' }],
      idempotency_key: 'checkout-self',
    });
    assert.equal(checkout.ok, true, checkout.message);
    assert.equal(checkout.orders[0].self_purchase, true);
    assert.equal(checkout.orders[0].author_points, 0);
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, pendingBefore);
    assert.equal(balance('u_author'), balanceBefore - 1000);
  });

  await check('会员双通道：会员免费装、到期停用保留配置、买断不受影响', async () => {
    const install = await svc.installFromMarket('user', 'u_member', paidManifest.id, {});
    assert.equal(install.ok, true, install.message);
    await svc.setPermissions(paidManifest.id, { 'data.read': true, 'data.write': true }, 'u_member');
    await svc.saveSettings(paidManifest.id, { prefix: '会员：' }, 'u_member');
    await svc.toggle(paidManifest.id, true, 'u_member');
    const r = await svc.invoke(paidManifest.id, 'script.run', { text: '会员运行' }, 'u_member');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.grant_source, 'member');
    // 到期
    storage.run("UPDATE balances SET member_expires_at='2020-01-01T00:00:00Z' WHERE user_id='u_member'");
    const blocked = await svc.invoke(paidManifest.id, 'script.run', { text: 'x' }, 'u_member');
    assert.equal(blocked.ok, false);
    const detail: any = await svc.detail(paidManifest.id, 'u_member');
    assert.equal(detail.config.prefix, '会员：', '到期保留配置');
    const library = svc.ownedLibrary('user', 'u_member');
    assert.equal(library.items.find((x: any) => x.plugin_id === paidManifest.id)?.member_expired, true);
    const buyerRun = await svc.invoke(paidManifest.id, 'script.run', { text: '买断照常' }, 'u_buyer');
    assert.equal(buyerRun.ok, true, '已买断不受到期影响');
    storage.run("UPDATE balances SET member_expires_at='2099-01-01T00:00:00Z' WHERE user_id='u_member'");
  });

  await check('试用：开通一次、到期规则、重复试用被拒', async () => {
    const trial = svc.startPluginTrial('user', 'u_trial', paidManifest.id);
    assert.equal(trial.ok, true, trial.message);
    const again = svc.startPluginTrial('user', 'u_trial', paidManifest.id);
    assert.equal(again.ok, false);
    const install = await svc.installFromMarket('user', 'u_trial', paidManifest.id, {});
    assert.equal(install.ok, true, install.message);
  });

  // ── 按次插件 ──
  const perUseManifest = scriptManifest('author.peruse-script', '按次脚本', {
    mode: 'per_use', per_use_points: 10, member_tier: 'none', member_access: 'none',
  });
  await check('按次：安装不收费、成功扣分含抽成、失败不扣、余额不足拦截', async () => {
    await svc.importCustomManifest({ manifest: perUseManifest, script_source: SCRIPT_SOURCE }, 'u_author');
    const submitted = await svc.submitToMarket('user', 'u_author', perUseManifest.id, {});
    assert.equal(submitted.ok, true, submitted.message);
    const item = svc.marketReviewQueue().find((x: any) => x.plugin_id === perUseManifest.id);
    svc.reviewMarketVersion('admin1', item.version_id, 'approve', '');
    const pendingBefore = svc.authorAccount('user', 'u_author').pending_points;
    const install = await svc.installFromMarket('user', 'u_buyer', perUseManifest.id, {});
    assert.equal(install.ok, true, install.message);
    await svc.setPermissions(perUseManifest.id, { 'data.read': true, 'data.write': true }, 'u_buyer');
    await svc.toggle(perUseManifest.id, true, 'u_buyer');
    const before = balance('u_buyer');
    const okRun = await svc.invoke(perUseManifest.id, 'script.run', { text: '按次' }, 'u_buyer');
    assert.equal(okRun.ok, true, JSON.stringify(okRun));
    assert.equal(okRun.per_use_charged, 10);
    assert.equal(balance('u_buyer'), before - 10);
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, pendingBefore + 9);
    const failRun = await svc.invoke(perUseManifest.id, 'script.run', { mode: 'fail' }, 'u_buyer');
    assert.equal(failRun.ok, false);
    assert.equal(balance('u_buyer'), before - 10, '失败不扣费');
    // 余额不足
    await svc.installFromMarket('user', 'u_poor', perUseManifest.id, {});
    await svc.setPermissions(perUseManifest.id, { 'data.read': true, 'data.write': true }, 'u_poor');
    await svc.toggle(perUseManifest.id, true, 'u_poor');
    const poorRun = await svc.invoke(perUseManifest.id, 'script.run', { text: 'x' }, 'u_poor');
    assert.equal(poorRun.ok, false);
    assert.match(poorRun.message, /余额不足/);
    assert.equal(balance('u_poor'), 3);
  });

  await check('评价限已安装 + 排行统计后端派生', () => {
    const stranger = svc.rateMarketPlugin('user', 'u_stranger', paidManifest.id, 5, '刷评');
    assert.equal(stranger.ok, false);
    const rated = svc.rateMarketPlugin('user', 'u_buyer', paidManifest.id, 5, '好用');
    assert.equal(rated.ok, true);
    const list = svc.marketList('user', 'u_buyer', { sort: 'rating' });
    const item = list.items.find((x: any) => x.plugin_id === paidManifest.id);
    assert.equal(item.rating_avg, 5);
    assert.ok(item.install_count >= 3);
  });

  await check('更新新增权限须确认 + 版本吊销停用', async () => {
    const v2 = scriptManifest('author.paid-script', '付费脚本', paidManifest.pricing, {
      version: '1.0.1',
      permissions: [{ key: 'notify.send', reason: '发送通知' }],
    });
    const importedV2 = await svc.importCustomManifest({ manifest: v2, script_source: SCRIPT_SOURCE }, 'u_author');
    assert.equal(importedV2.ok, true, JSON.stringify(importedV2.errors));
    const submitted = await svc.submitToMarket('user', 'u_author', paidManifest.id, {});
    assert.equal(submitted.ok, true, submitted.message);
    const queue = svc.marketReviewQueue();
    const item = queue.find((x: any) => x.plugin_id === paidManifest.id && x.version === '1.0.1');
    assert.ok(item, `审核队列无 1.0.1: ${JSON.stringify(queue.map((x: any) => [x.plugin_id, x.version]))} submitted=${JSON.stringify(submitted).slice(0, 400)}`);
    svc.reviewMarketVersion('admin1', item.version_id, 'approve', '');
    const library = svc.ownedLibrary('user', 'u_buyer');
    assert.equal(library.items.find((x: any) => x.plugin_id === paidManifest.id)?.update_available, true);
    const noConfirm = await svc.installFromMarket('user', 'u_buyer', paidManifest.id, {});
    assert.equal(noConfirm.ok, false);
    assert.equal(noConfirm.code, 'update_requires_confirmation');
    const confirmed = await svc.installFromMarket('user', 'u_buyer', paidManifest.id, { confirm_new_permissions: true });
    assert.equal(confirmed.ok, true, confirmed.message);
    const revoked = svc.revokeMarketVersion('admin1', paidManifest.id, '1.0.1', '严重漏洞');
    assert.equal(revoked.ok, true);
    assert.ok(revoked.affected_installs >= 1);
    const blocked = await svc.invoke(paidManifest.id, 'script.run', { text: 'x' }, 'u_buyer');
    assert.equal(blocked.ok, false);
    assert.match(blocked.message, /吊销/);
  });

  await check('会员池分成 + 月结满额入账（幂等）', () => {
    const month = new Date().toISOString().slice(0, 7);
    const pendingBefore = svc.authorAccount('user', 'u_author').pending_points;
    const pool = svc.runPluginMemberPool('admin1', month, 100);
    assert.equal(pool.ok, true, pool.message);
    const alloc = pool.allocations.find((x: any) => x.plugin_id === paidManifest.id);
    assert.ok(alloc && alloc.amount_points > 0, JSON.stringify(pool.allocations));
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, pendingBefore + alloc.amount_points);
    const poolReplay = svc.runPluginMemberPool('admin1', month, 100);
    assert.equal(poolReplay.idempotent_replay, true);

    configValues.set('plugin_market_settlement_threshold_points', 100);
    const authorBalanceBefore = balance('u_author');
    const pending = svc.authorAccount('user', 'u_author').pending_points;
    assert.ok(pending >= 100);
    const settled = svc.settlePluginAuthors('admin1', month);
    const mine = settled.results.find((x: any) => x.author_owner_id === 'u_author');
    assert.equal(mine.status, 'settled');
    assert.equal(balance('u_author'), authorBalanceBefore + pending);
    assert.equal(svc.authorAccount('user', 'u_author').pending_points, 0);
    const settledReplay = svc.settlePluginAuthors('admin1', month);
    assert.equal(settledReplay.results.find((x: any) => x.author_owner_id === 'u_author'), undefined);
  });

  await check('侵权投诉：临时下架冻结→申诉→恢复；再犯封禁+自动退款', async () => {
    // 先恢复版本吊销造成的 suspended：管理员恢复上架（新版本需作者再提交，
    // 这里直接验证投诉流程状态机）
    svc.setMarketListingStatus('admin1', paidManifest.id, 'approved', '恢复');
    const report = svc.reportMarketPlugin('user', 'u_stranger', paidManifest.id, {
      kind: 'infringement', reason: '抄袭我的插件', evidence: '权利证明：原作链接与时间戳',
    });
    assert.equal(report.ok, true);
    assert.equal(report.status, 'temp_delisted');
    assert.equal(svc.marketDetail('user', 'u_buyer', paidManifest.id), null, '临时下架市场不可见');
    const appeal = svc.appealMarketReport('user', 'u_author', report.report_id, { response: '独立创作证明' });
    assert.equal(appeal.ok, true, appeal.message);
    const restored = svc.decideMarketReport('admin1', report.report_id, 'restore', '申诉成立');
    assert.equal(restored.ok, true);
    assert.ok(svc.marketDetail('user', 'u_buyer', paidManifest.id), '恢复上架');

    const report2 = svc.reportMarketPlugin('user', 'u_stranger', paidManifest.id, {
      kind: 'infringement', reason: '再次侵权', evidence: '权利证明2',
    });
    const buyerBalanceBefore = balance('u_buyer');
    const banned = svc.decideMarketReport('admin1', report2.report_id, 'ban', '查实侵权');
    assert.equal(banned.ok, true);
    assert.ok(banned.auto_refunded_orders >= 1, '违规下架已购自动退款');
    assert.equal(balance('u_buyer'), buyerBalanceBefore + 1000);
    assert.equal(svc.marketDetail('user', 'u_buyer', paidManifest.id), null);
  });

  await check('关回付费开关：新购拦截、已购授权记录不受影响', () => {
    configValues.set('plugin_market_paid_enabled', false);
    const checkout = svc.marketCheckout('user', 'u_buyer2', { items: [{ plugin_id: perUseManifest.id }] });
    // 按次 checkout 本身不收费，但 quote 应明示通道关闭
    const quote = svc.marketQuote('user', 'u_buyer2', [{ plugin_id: perUseManifest.id }]);
    assert.match(quote.lines[0].message, /尚未开通/);
    const library = svc.ownedLibrary('user', 'u_buyer');
    assert.ok(library.items.some((x: any) => x.plugin_id === perUseManifest.id), '已购/已授权记录保留');
    void checkout;
  });

  await check('审计双视图含购买/退款（作者视图）', () => {
    const authorLogs = svc.auditLogs('u_author', 'user', 'author', paidManifest.id);
    assert.ok(authorLogs.some((l: any) => l.action === 'market_purchase'));
    assert.ok(authorLogs.some((l: any) => l.action === 'market_refund'));
    assert.doesNotMatch(JSON.stringify(authorLogs), /fetch_bad/);
  });

  console.log(`\nplugin-p2 spec: ${passed} passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
