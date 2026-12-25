/**
 * 支付渠道专用表专项（无外部依赖，内存 SQLite + 假配置中心）：
 * 种子迁移两行/整段加密不含明文、读表优先与字段缺失双读回落、保存掩码保留、
 * status/sort_order、JSON 导出结构不变与导入白名单/app_code 防串/写表。
 * 运行：cd apps/api && npx tsx src/payment/payment-channel-config.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import {
  PaymentChannelConfigService,
  checkoutCatalogForAdmin,
  checkoutKindDef,
  normalizeCheckoutKind,
  validateCheckoutKind,
} from './payment-channel-config.service';
import { encryptValue } from '../config-center/dynamic-config.service';
import { CONFIG_SCHEMA_MAP } from '../config-center/config-schemas';

process.env.CONFIG_MASTER_KEY = 'spec-master-key';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec: (sql: string) => db.exec(sql),
    run: (sql: string, ...p: any[]) => db.prepare(sql).run(...p),
    get: (sql: string, ...p: any[]) => db.prepare(sql).get(...p),
    all: (sql: string, ...p: any[]) => db.prepare(sql).all(...p),
    tx: (fn: () => void) => { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } },
  } as any;
}

function fakeConfig(values: Record<string, unknown>) {
  const store = { ...values };
  const get = (key: string) => (key in store ? store[key] : CONFIG_SCHEMA_MAP.get(key)?.defaultValue);
  return {
    store,
    get,
    getString: (key: string) => String(get(key) ?? ''),
    getBool: (key: string) => get(key) === true,
    parseValue: (key: string, value: unknown) => {
      const schema = CONFIG_SCHEMA_MAP.get(key)!;
      if (schema.type === 'boolean') return value === true || value === 'true' || value === 1;
      if (schema.type === 'number') return Number(value);
      return String(value ?? '');
    },
    snapshot: (key: string) => ({ configured: !!String(get(key) ?? ''), value: get(key) }),
    set: (key: string, value: unknown) => { store[key] = value; return { key, value }; },
  } as any;
}

const SECRET = 'spec-secret-value-123456';
function setup() {
  const storage = fakeStorage();
  const config = fakeConfig({
    'payment.wechat.enabled': true,
    'payment.wechat.app_id': 'wx-app-1',
    'payment.wechat.api_v3_key': SECRET,
    'payment.wechat.notify_url': 'https://example.com/api/payments/wechat/notify',
    'payment.alipay.enabled': false,
    'payment.alipay.app_id': 'ali-app-1',
    'payment.order_timeout_minutes': 30,
  });
  const svc = new PaymentChannelConfigService(config, storage);
  return { storage, config, svc };
}

check('种子迁移：两行入表，status 取旧 enabled，整段加密不含密钥明文', () => {
  const { storage, svc } = setup();
  assert.equal(svc.ensure(), true);
  const rows = storage.all('SELECT * FROM payment_channel_configs ORDER BY sort_order');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r: any) => [r.app_code, r.channel_type, r.status, r.sort_order, r.checkout_kind]), [
    ['metadream', 'wechat', 1, 10, 'native'],
    ['metadream', 'alipay', 0, 20, 'page'],
  ]);
  assert.ok(String(rows[0].config_encrypted).startsWith('enc:v1:'));
  assert.ok(!String(rows[0].config_encrypted).includes(SECRET));
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-app-1');
  assert.equal(svc.getBool('payment.wechat.enabled'), true);
  assert.equal(svc.getBool('payment.alipay.enabled'), false);
  // 幂等：重复 ensure 不重复迁入
  svc.ensure();
  assert.equal(storage.all('SELECT * FROM payment_channel_configs').length, 2);
});

check('读表优先 + 字段缺失双读回落旧键', () => {
  const { storage, config, svc } = setup();
  svc.ensure();
  config.store['payment.wechat.app_id'] = 'old-key-changed';
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-app-1'); // 表优先
  storage.run(
    'UPDATE payment_channel_configs SET config_encrypted=? WHERE channel_type=?',
    encryptValue(JSON.stringify({ sandbox: true })), 'wechat',
  );
  assert.equal(svc.getString('payment.wechat.app_id'), 'old-key-changed'); // 字段缺失回落
  assert.equal(svc.getBool('payment.wechat.sandbox'), true); // 表内字段
  assert.equal(svc.getBool('payment.wechat.enabled'), true); // status 列
});

check('保存写表：掩码保留密钥，status/sort_order 生效，changed 不含值', () => {
  const { svc } = setup();
  svc.ensure();
  const res = svc.updateChannel('wechat', {
    values: { app_id: 'wx-app-2', api_v3_key: '********' },
    status: 0, sort_order: 5,
  }, 'admin');
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-app-2');
  assert.equal(svc.getString('payment.wechat.api_v3_key'), SECRET); // 保留
  assert.equal(svc.getBool('payment.wechat.enabled'), false);
  assert.equal(svc.listChannels()[0].row.channel_type, 'wechat');
  assert.equal(svc.listChannels()[0].row.sort_order, 5);
  assert.ok(res.changed.includes('app_id') && res.changed.includes('status'));
  assert.ok(!JSON.stringify(res).includes(SECRET));
  // 通用 config 不锁字段：任意键可存
  svc.updateChannel('wechat', { values: { custom_flag: 'x' } }, 'admin');
  assert.equal(svc.getString('payment.wechat.custom_flag'), 'x');
});

check('后台列表：密钥掩码、缺项提示、configured 口径', () => {
  const { svc } = setup();
  const list = svc.listForAdmin();
  const wechat = list.find((c) => c.channel_type === 'wechat')!;
  const secretField = wechat.fields.find((f) => f.field === 'api_v3_key')!;
  assert.ok(!String(secretField.value).includes(SECRET));
  assert.equal(secretField.configured, true);
  assert.ok(wechat.missing.includes('商户号'));
  assert.equal(wechat.configured, false); // 缺必填不算可下单
  assert.equal(wechat.adapter_supported, true);
  assert.ok(!JSON.stringify(wechat.config).includes(SECRET));
});

check('JSON 导出结构不变 + 密钥掩码；导入预览/防串/白名单/写表', () => {
  const { config, svc } = setup();
  svc.ensure();
  const data: any = svc.exportJson();
  assert.deepEqual(Object.keys(data), ['version', 'app_code', 'channels', 'general']);
  assert.equal(data.version, 1);
  assert.equal(data.app_code, 'metadream');
  assert.equal(data.channels.wechat.enabled, true);
  assert.equal(data.channels.wechat.api_v3_key, '********');
  assert.equal(data.general.order_timeout_minutes, 30);
  assert.ok(!JSON.stringify(data).includes(SECRET));

  assert.throws(() => svc.parseImport({ ...data, app_code: 'other' }), /app_code/);
  assert.throws(
    () => svc.parseImport({ version: 1, app_code: 'metadream', bogus: {}, channels: {} }),
    /未知键/,
  );
  assert.throws(
    () => svc.parseImport({ version: 1, app_code: 'metadream', general: { nope: 1 } }),
    /未知键/,
  );

  const entries = svc.parseImport({
    version: 1, app_code: 'metadream',
    channels: { wechat: { app_id: 'wx-app-3', api_v3_key: '********', enabled: false } },
    general: { order_timeout_minutes: 45 },
  });
  const byKey = Object.fromEntries(entries.map((e) => [e.key, e.action]));
  assert.equal(byKey['payment.wechat.app_id'], 'update');
  assert.equal(byKey['payment.wechat.api_v3_key'], 'keep');
  assert.equal(byKey['channels.wechat.status'], 'update');
  const applied = svc.applyImport(entries, 'admin', 'spec');
  assert.ok(applied.includes('payment.wechat.app_id'));
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-app-3');
  assert.equal(svc.getString('payment.wechat.api_v3_key'), SECRET);
  assert.equal(svc.getBool('payment.wechat.enabled'), false);
  assert.equal(config.store['payment.order_timeout_minutes'], 45); // general 写配置中心
});

check('旧键保存入口改写专用表', () => {
  const { config, svc } = setup();
  svc.ensure();
  const res = svc.setByConfigKey('payment.alipay.app_id', 'ali-app-2', 'admin');
  assert.equal(res.value, 'ali-app-2');
  assert.equal(svc.getString('payment.alipay.app_id'), 'ali-app-2');
  assert.equal(config.store['payment.alipay.app_id'], 'ali-app-1'); // 旧键未写
});


check('通用渠道增删改：任意 channel_type/checkout_kind，无适配器明示', () => {
  const { svc } = setup();
  svc.ensure();
  const created = svc.createChannel({
    channel_type: 'unionpay', name: '银联', description: '云闪付', checkout_kind: 'form',
    status: 1, sort_order: 30,
    config: { mer_id: 'm-1', sign_key: 'fake-union-secret', notify_url: 'https://example.com/notify' },
    extra: { region: 'cn' },
  }, 'admin');
  assert.equal(created.channel_type, 'unionpay');
  assert.throws(() => svc.createChannel({ channel_type: 'unionpay' }, 'admin'), /已存在/);
  assert.throws(() => svc.createChannel({ channel_type: 'bad type!' }, 'admin'), /渠道标识/);
  const list = svc.listForAdmin();
  const union = list.find((c) => c.channel_type === 'unionpay')!;
  assert.equal(union.adapter_supported, false);
  assert.equal(union.configured, false); // 无适配器不可下单
  assert.ok(!JSON.stringify(union.config).includes('fake-union-secret')); // 密钥键掩码
  assert.equal(svc.getString('payment.unionpay.mer_id'), 'm-1');
  // config 全量替换：删键生效，掩码保留密钥
  svc.updateChannel('unionpay', { config: { mer_id: 'm-2', sign_key: '********' } }, 'admin');
  assert.equal(svc.getString('payment.unionpay.mer_id'), 'm-2');
  assert.equal(svc.getString('payment.unionpay.sign_key'), 'fake-union-secret');
  assert.equal(svc.getString('payment.unionpay.notify_url'), ''); // 已删除
  svc.deleteChannel('unionpay');
  assert.equal(svc.getChannel('unionpay'), null);
  assert.throws(() => svc.deleteChannel('unionpay'), /不存在/);
  // 删除单个已知渠道不被种子复活（表非空）
  svc.deleteChannel('alipay');
  svc.ensure();
  assert.equal(svc.getChannel('alipay'), null);
});

check('JSON 通用 map：任意渠道导入新增 + 旧平铺结构兼容', () => {
  const { svc } = setup();
  svc.ensure();
  const entries = svc.parseImport({
    version: 1, app_code: 'metadream',
    channels: {
      stripe: {
        name: 'Stripe', checkout_kind: 'redirect', status: 1, sort_order: 40,
        config: { publishable_key: 'pk_1', secret_key: 'fake-stripe-secret' },
        extra: { mode: 'test' },
      },
      wechat: { app_id: 'wx-old-flat', enabled: false }, // 旧平铺结构
    },
  });
  svc.applyImport(entries, 'admin', 'spec');
  const stripe = svc.getChannel('stripe')!;
  assert.equal(stripe.row.name, 'Stripe');
  assert.equal(stripe.row.status, 1);
  assert.equal(svc.getString('payment.stripe.secret_key'), 'fake-stripe-secret');
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-old-flat');
  assert.equal(svc.getBool('payment.wechat.enabled'), false);
  const data: any = svc.exportJson();
  assert.equal(data.channels.stripe.config.secret_key, '********');
  assert.equal(data.channels.stripe.secret_key, '********'); // 平铺兼容
  assert.ok(!JSON.stringify(data).includes('fake-stripe-secret'));
});

check('结算方式目录：旧值归一、错配拒绝、未接通明示、必填随方式变', () => {
  assert.equal(normalizeCheckoutKind('wechat', 'qr'), 'native');
  assert.equal(normalizeCheckoutKind('alipay', 'redirect'), 'page');
  assert.equal(normalizeCheckoutKind('alipay', 'qr'), 'precreate');
  assert.equal(normalizeCheckoutKind('wechat', ''), 'native');
  assert.equal(validateCheckoutKind('wechat', 'jsapi'), 'jsapi'); // 合法但未接通可保存
  assert.throws(() => validateCheckoutKind('alipay', 'native'), /结算方式与渠道不匹配/);
  assert.throws(() => validateCheckoutKind('wechat', 'page'), /结算方式与渠道不匹配/);
  assert.equal(checkoutKindDef('wechat', 'native')?.mode, 'qr');
  assert.equal(checkoutKindDef('alipay', 'page')?.mode, 'redirect');
  assert.equal(checkoutKindDef('alipay', 'precreate')?.mode, 'qr');
  assert.equal(checkoutKindDef('wechat', 'jsapi')?.supported, false);

  const { svc } = setup();
  svc.ensure();
  // 保存错配组合直接拒绝，不落库
  assert.throws(
    () => svc.updateChannel('alipay', { checkout_kind: 'native' }, 'admin'),
    /结算方式与渠道不匹配/,
  );
  // 切到未接通方式：列表明示人话名 + 不可下单（configured=false）
  svc.updateChannel('wechat', { checkout_kind: 'jsapi' }, 'admin');
  const wx = svc.listForAdmin().find((c) => c.channel_type === 'wechat')!;
  assert.equal(wx.checkout_label, '官方支付·公众号（JSAPI）');
  assert.equal(wx.checkout_supported, false);
  assert.equal(wx.configured, false);
  // 必填随方式变：支付宝手机网站同步跳转地址必填，当面付扫码不要求
  svc.updateChannel('alipay', { checkout_kind: 'wap' }, 'admin');
  let ali = svc.listForAdmin().find((c) => c.channel_type === 'alipay')!;
  assert.ok(ali.missing.includes('同步返回'));
  svc.updateChannel('alipay', { checkout_kind: 'precreate' }, 'admin');
  ali = svc.listForAdmin().find((c) => c.channel_type === 'alipay')!;
  assert.ok(!ali.missing.includes('同步返回'));
  assert.equal(ali.checkout_label, '当面付');
  // 导出归一后的结算方式；导入错配组合预览即拒绝
  const data: any = svc.exportJson();
  assert.equal(data.channels.wechat.checkout_kind, 'jsapi');
  assert.throws(
    () => svc.parseImport({
      version: 1, app_code: 'metadream',
      channels: { alipay: { checkout_kind: 'native' } },
    }),
    /结算方式与渠道不匹配/,
  );
});

check('模板目录：键以适配器实际读取为准，带人话标签', () => {
  const catalog: any = checkoutCatalogForAdmin();
  const wxNative = catalog.wechat.kinds.find((k: any) => k.value === 'native');
  assert.deepEqual(
    wxNative.template_fields.map((f: any) => f.field),
    ['api_base', 'api_v3_key', 'app_id', 'cert_serial_no', 'mch_id', 'notify_url',
     'platform_cert_serial_no', 'platform_public_key', 'private_key',
     'refund_notify_url', 'sandbox', 'webhook_tolerance_seconds'],
  );
  const byField = Object.fromEntries(wxNative.template_fields.map((f: any) => [f.field, f]));
  assert.equal(byField.app_id.label, 'App ID');
  assert.equal(byField.api_v3_key.label, 'API v3 Key');
  assert.equal(byField.api_base.default_value, 'https://api.mch.weixin.qq.com');
  assert.equal(byField.webhook_tolerance_seconds.default_value, 300);
  assert.equal(byField.private_key.default_value, ''); // 密钥空
  const aliPage = catalog.alipay.kinds.find((k: any) => k.value === 'page');
  const aliPre = catalog.alipay.kinds.find((k: any) => k.value === 'precreate');
  assert.ok(aliPage.template_fields.some((f: any) => f.field === 'return_url'));
  assert.ok(!aliPre.template_fields.some((f: any) => f.field === 'return_url'));
});

check('神泉 camelCase 键映射兼容 + 支付宝接入方式映射结算', () => {
  const { svc } = setup();
  svc.ensure();
  svc.updateChannel('wechat', {
    config: { appId: 'wx-camel', mchId: 'm-9', apiV3Key: 'k'.repeat(32), notifyUrl: 'https://example.com/n' },
  }, 'admin');
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-camel');
  assert.equal(svc.getString('payment.wechat.mch_id'), 'm-9');
  assert.equal(svc.getString('payment.wechat.notify_url'), 'https://example.com/n');
  svc.updateChannel('alipay', {
    values: { mode: '当面付', appId: 'ali-camel', publicKey: 'pub', gatewayUrl: 'https://openapi.alipay.com/gateway.do' },
  }, 'admin');
  const ali = svc.listForAdmin().find((c) => c.channel_type === 'alipay')!;
  assert.equal(ali.checkout_kind, 'precreate');
  assert.equal(svc.getString('payment.alipay.app_id'), 'ali-camel');
  assert.equal(svc.getString('payment.alipay.alipay_public_key'), 'pub');
});

console.log(`\n${passed} checks passed`);
