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
  validateConfigValues,
  validateDeclarative,
  isPrivateHostname,
  evaluateMemberGate,
  canonicalizeManifest,
  isReservedPluginName,
  PLUGIN_TEMPLATES,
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
  const ns = validateManifest({ ...base, id: 'zhangsan.my-tool', name: '张三工具', builtin: false, type: 'tool' });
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


// ───────────────────────── P1 ─────────────────────────

test('P1 basic 组超过 5 个字段被拦（§4.2）', () => {
  const schema = Array.from({ length: 6 }, (_, i) => ({
    key: `field_${i}`, label: `字段${i}`, type: 'text', group: 'basic',
  }));
  const r = validateManifest({ ...base, id: 'zhangsan.many', name: '多字段', builtin: false, type: 'tool', config_schema: schema });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /basic 组 6 个字段超过上限 5/);
});

test('P1 config_schema 定义自洽：visible_when 引用不存在/default 不合法被拦', () => {
  const r = validateManifest({
    ...base, id: 'zhangsan.bad', name: '坏 schema', builtin: false, type: 'tool',
    config_schema: [
      { key: 'mode', label: '模式', type: 'select', options: [{ label: '甲', value: 'a' }], default: 'zzz' },
      { key: 'extra', label: '额外', type: 'text', visible_when: { key: 'nope', equals: 'a' } },
    ],
  });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /default 不合法/);
  assert.match(r.errors.join(' '), /visible_when 引用了不存在/);
});

test('P1 保存校验：必填/类型/范围/选项/默认值/未知键剔除', () => {
  const schema = [
    { key: 'api_key', label: 'API Key', type: 'secret', required: true, sensitive: true },
    { key: 'count', label: '条数', type: 'number', default: 20, min: 1, max: 100, integer: true },
    { key: 'style', label: '风格', type: 'select', options: [{ label: '简', value: 'brief' }] },
    { key: 'tags', label: '标签', type: 'multi_select', options: [{ label: '甲', value: 'a' }, { label: '乙', value: 'b' }] },
    { key: 'folders', label: '范围', type: 'folder_scope' },
    { key: 'endpoint', label: '地址', type: 'url' },
    { key: 'enabled_flag', label: '开关', type: 'boolean', default: true },
  ];
  const bad = validateConfigValues(schema, { count: 0, style: 'nope', tags: ['a', 'x'], endpoint: 'http://127.0.0.1:3101/x', hacker: 'y' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.unknown_keys, ['hacker']);
  assert.match(bad.errors.map((e) => e.message).join(' '), /必填/);
  assert.match(bad.errors.map((e) => e.message).join(' '), /不能小于/);
  assert.match(bad.errors.map((e) => e.message).join(' '), /内网/);
  const good = validateConfigValues(schema, {
    api_key: 'sk-test', count: '30', style: 'brief', tags: 'a,b', folders: ['AutoCut'], endpoint: 'https://api.example.com/v1',
  });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(good.values.count, 30);
  assert.deepEqual(good.values.tags, ['a', 'b']);
  assert.equal(good.values.enabled_flag, true);
});

test('P1 visible_when：隐藏必填不卡保存、隐藏字段新值不接受', () => {
  const schema = [
    { key: 'channel', label: '通道', type: 'select', default: 'builtin', options: [{ label: '内置', value: 'builtin' }, { label: '独立', value: 'custom' }] },
    { key: 'custom_url', label: '独立地址', type: 'url', required: true, visible_when: { key: 'channel', equals: 'custom' } },
  ];
  const hidden = validateConfigValues(schema, { channel: 'builtin', custom_url: 'https://evil.example.com' });
  assert.equal(hidden.ok, true, JSON.stringify(hidden.errors));
  assert.equal(hidden.values.custom_url, undefined);
  assert.deepEqual(hidden.visible_keys, ['channel']);
  const shown = validateConfigValues(schema, { channel: 'custom' });
  assert.equal(shown.ok, false);
  assert.match(shown.errors[0].message, /必填/);
});

test('P1 内网判定：回环/私网/元数据/整数 IP/短名全拒，公网放行', () => {
  for (const h of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', 'localhost', 'foo.local', '2130706433', '0x7f000001', '[::1]', 'intranet']) {
    assert.equal(isPrivateHostname(h), true, h);
  }
  for (const h of ['api.example.com', '8.8.8.8', 'raw.githubusercontent.com']) {
    assert.equal(isPrivateHostname(h), false, h);
  }
});

const catalog = [
  { key: 'knowledge.read', label: '读知识', description: '', permission_key: 'data.read', executable: true },
  { key: 'skill.prompt', label: '技能提示词', description: '', permission_key: null, executable: true },
];

test('P1 声明式校验：未开放能力/缺权限声明/内网域名/白名单外地址被拦，模板通过', () => {
  for (const t of PLUGIN_TEMPLATES) {
    const errs = validateDeclarative(t.manifest, [
      ...catalog,
      { key: 'material.read', label: '', description: '', permission_key: 'data.read', executable: false },
      { key: 'text.generate', label: '', description: '', permission_key: 'credits.spend', executable: false },
    ]);
    assert.deepEqual(errs, [], `${t.key}: ${errs.join('; ')}`);
    assert.equal(validateManifest(t.manifest).ok, true, t.key);
  }
  const evil = {
    ...PLUGIN_TEMPLATES[0].manifest,
    declarative: {
      system_capabilities: ['knowledge.read', 'system.shell'],
      network_domains: ['127.0.0.1'],
      connector: { base_url: 'https://169.254.169.254/latest/meta-data', auth_type: 'none' },
    },
  };
  const errs = validateDeclarative(evil, catalog).join(' ');
  assert.match(errs, /不在开放清单/);
  assert.match(errs, /内网/);
});

test('P1 会员门槛：未达标引导三条路、达标放行、买断优先、付费开关关不假开单', () => {
  const pricing = { mode: 'buyout', points_price: 600, member_tier: 'member', member_access: 'included', trial_days: 7 };
  const guest = evaluateMemberGate({ pricing, current_tier: 'none', paid_enabled: false });
  assert.equal(guest.allowed, false);
  assert.deepEqual(guest.price_types, ['member', 'points']);
  assert.equal(guest.guidance.action, 'open_member');
  assert.equal(guest.guidance.options.find((o) => o.kind === 'points').available, false);
  assert.equal(guest.guidance.options.length, 3);
  const member = evaluateMemberGate({ pricing, current_tier: 'member' });
  assert.equal(member.allowed, true);
  assert.equal(member.grant_source, 'member');
  const bought = evaluateMemberGate({ pricing, current_tier: 'none', has_buyout_grant: true });
  assert.equal(bought.allowed, true);
  assert.equal(bought.grant_source, 'buyout');
  const free = evaluateMemberGate({ pricing: { mode: 'free' }, current_tier: 'none' });
  assert.equal(free.allowed, true);
  assert.deepEqual(free.price_types, ['free']);
});

test('P1 分享规范化：键序不影响哈希输入、内置名冒名判定', () => {
  assert.equal(
    canonicalizeManifest({ b: 1, a: { d: 4, c: 3 } }),
    canonicalizeManifest({ a: { c: 3, d: 4 }, b: 1 }),
  );
  assert.equal(isReservedPluginName('Obsidian '), true);
  assert.equal(isReservedPluginName('我的笔记助手'), false);
});
