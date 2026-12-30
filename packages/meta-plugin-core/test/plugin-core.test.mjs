// meta-plugin-core 单测（插件中心 P0）：manifest 校验 / 状态机 / 价格标识 / 旧 settings 双读
// 运行：pnpm --filter meta-plugin-core test（先 tsc 构建 dist，再 node --test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateManifest,
  validatePricing,
  derivePluginState,
  derivePriceTypes,
  normalizePricing,
  legacySettingsToConfigSchema,
  configSchemaToLegacySettings,
} from '../dist/index.js';

const base = {
  manifest_version: 1,
  id: 'knowledge-obsidian',
  name: 'Obsidian',
  version: '1.0.0',
  description: '连接你自己的 Obsidian',
  type: 'connector',
  category: 'knowledge',
  builtin: true,
  permissions: [{ key: 'read', reason: '只读你勾选的文件夹' }],
  config_schema: [
    { key: 'vault_path', label: '库路径', type: 'file_path', required: true, group: 'basic' },
  ],
  pricing: { mode: 'free', member_tier: 'none', member_access: 'none' },
  entry: { kind: 'builtin', handler: 'knowledge_obsidian' },
  lifecycle: { install: 'enable_only', uninstall: 'keep_or_purge' },
};

test('内置 manifest v1 通过校验', () => {
  const r = validateManifest(base);
  assert.equal(r.ok, true, r.errors.join('; '));
});

test('冒名内置 id 被拦（§12.5）', () => {
  const r = validateManifest({ ...base, builtin: false });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /保留名/);
});

test('自制插件缺命名空间被拦，带命名空间通过', () => {
  const bare = validateManifest({ ...base, id: 'my-tool', builtin: false, type: 'tool' });
  assert.equal(bare.ok, false);
  assert.match(bare.errors.join(' '), /命名空间/);
  const ns = validateManifest({ ...base, id: 'zhangsan.my-tool', builtin: false, type: 'tool' });
  assert.equal(ns.ok, true, ns.errors.join('; '));
});

test('保留命名空间冒充官方被拦', () => {
  const r = validateManifest({ ...base, id: 'meta.evil', builtin: false, type: 'tool' });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /保留命名空间/);
});

test('五类型之外被拦', () => {
  const r = validateManifest({ ...base, type: 'widget' });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /type/);
});

test('basic 组超过 5 个字段被拦', () => {
  const fields = Array.from({ length: 6 }, (_, i) => ({
    key: `field_${i}`, label: `字段${i}`, type: 'text', group: 'basic',
  }));
  const r = validateManifest({ ...base, config_schema: fields });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /basic/);
  const ok = validateManifest({
    ...base,
    config_schema: fields.map((f, i) => (i === 5 ? { ...f, group: 'advanced' } : f)),
  });
  assert.equal(ok.ok, true, ok.errors.join('; '));
});

test('config_schema key 重复/类型自创被拦', () => {
  const dup = validateManifest({
    ...base,
    config_schema: [
      { key: 'a', label: 'A', type: 'text' },
      { key: 'a', label: 'A2', type: 'text' },
    ],
  });
  assert.equal(dup.ok, false);
  const bad = validateManifest({
    ...base,
    config_schema: [{ key: 'a', label: 'A', type: 'rich_editor' }],
  });
  assert.equal(bad.ok, false);
});

test('pricing：free 不挂会员', () => {
  assert.ok(validatePricing({ mode: 'free', member_tier: 'member', member_access: 'included' }).length);
  assert.ok(validatePricing({ mode: 'free', points_price: 100 }).length);
  assert.equal(validatePricing({ mode: 'free' }).length, 0);
});

test('pricing：buyout/per_use 价格必填，会员单通道例外', () => {
  assert.ok(validatePricing({ mode: 'buyout' }).length);
  assert.equal(validatePricing({ mode: 'buyout', points_price: 600 }).length, 0);
  assert.equal(
    validatePricing({ mode: 'buyout', points_price: null, member_tier: 'member', member_access: 'included' }).length,
    0,
  );
  assert.ok(validatePricing({ mode: 'per_use' }).length);
  assert.equal(validatePricing({ mode: 'per_use', per_use_points: 10 }).length, 0);
  assert.ok(validatePricing({ mode: 'subscription' }).length, '不开通订阅');
});

test('pricing：discount 会员价必须低于原价', () => {
  assert.ok(validatePricing({
    mode: 'buyout', points_price: 600, member_tier: 'member',
    member_access: 'discount', member_points_price: 600,
  }).length);
  assert.equal(validatePricing({
    mode: 'buyout', points_price: 600, member_tier: 'member',
    member_access: 'discount', member_points_price: 300,
  }).length, 0);
});

test('状态机四徽标 + 下一步动作', () => {
  assert.deepEqual(derivePluginState({ installed: false, enabled: false }), {
    state: 'not_installed', status_message: '未安装', next_action: 'install',
  });
  assert.equal(derivePluginState({ installed: true, enabled: false }).state, 'not_enabled');
  const nr = derivePluginState({
    installed: true, enabled: true, ready: false, not_ready_reason: '还差勾选读范围',
  });
  assert.equal(nr.state, 'not_ready');
  assert.match(nr.status_message, /还差勾选读范围/);
  assert.equal(nr.next_action, 'configure');
  const ready = derivePluginState({ installed: true, enabled: true, ready: true, ready_message: '已连接' });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.status_message, '已连接');
});

test('价格类型标识派生（§13.6）', () => {
  assert.deepEqual(derivePriceTypes(undefined), ['free']);
  assert.deepEqual(derivePriceTypes({ mode: 'free' }), ['free']);
  assert.deepEqual(derivePriceTypes({ mode: 'buyout', points_price: 600 }), ['points']);
  assert.deepEqual(derivePriceTypes({ mode: 'per_use', per_use_points: 10 }), ['points']);
  // 双通道：会员 + 积分双标识
  assert.deepEqual(
    derivePriceTypes({ mode: 'buyout', points_price: 600, member_tier: 'member', member_access: 'included' }),
    ['member', 'points'],
  );
  // 会员单通道：只标会员
  assert.deepEqual(
    derivePriceTypes({ mode: 'buyout', points_price: null, member_tier: 'pro', member_access: 'included' }),
    ['member'],
  );
  assert.deepEqual(
    derivePriceTypes({
      mode: 'buyout', points_price: 600, member_tier: 'member',
      member_access: 'discount', member_points_price: 300,
    }),
    ['member', 'points'],
  );
});

test('normalizePricing 缺省免费并补齐字段', () => {
  const p = normalizePricing(undefined);
  assert.equal(p.mode, 'free');
  assert.equal(p.member_tier, 'none');
  assert.equal(p.points_price, null);
});

test('旧 settings 双读映射往返', () => {
  const schema = legacySettingsToConfigSchema([
    { key: 'host', label: 'Host', type: 'string', default: '127.0.0.1', group: 'bridge' },
    { key: 'token', label: 'Token', type: 'password', sensitive: true },
    { key: 'agent', label: '引擎', type: 'select', optionsFrom: 'installed-engines' },
  ]);
  assert.equal(schema[0].type, 'text');
  assert.equal(schema[0].group, 'basic');
  assert.equal(schema[1].type, 'secret');
  assert.equal(schema[1].sensitive, true);
  assert.equal(schema[2].options_from, 'installed-engines');
  const back = configSchemaToLegacySettings(schema);
  assert.equal(back[0].type, 'string');
  assert.equal(back[1].type, 'password');
  assert.equal(back[2].optionsFrom, 'installed-engines');
});

test('旧 manifest 双读一版：allowLegacy 只查 id 安全', () => {
  const legacy = { id: 'someone.old-plugin', name: '旧插件', version: '0.1.0' };
  assert.equal(validateManifest(legacy, { allowLegacy: true }).ok, true);
  assert.equal(validateManifest(legacy).ok, false);
  const legacyBare = { id: 'admin-ops-inspector', name: '存量管理员插件', version: '0.1.0' };
  assert.equal(validateManifest(legacyBare, { allowLegacy: true }).ok, true);
  assert.equal(validateManifest(legacyBare).ok, false);
  const impersonate = { id: 'knowledge-ima', name: '假 ima', version: '0.1.0' };
  assert.equal(validateManifest(impersonate, { allowLegacy: true }).ok, false);
});
