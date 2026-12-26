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
  canonicalConfigKey,
  checkoutCatalogForAdmin,
  checkoutKindDef,
  normalizeCheckoutKind,
  normalizeConfigObject,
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
  // 模拟配置中心双读：canonical DB > 旧 DB > 默认；写入只写 canonical 并清旧键
  const schemaOf = (key: string) => CONFIG_SCHEMA_MAP.get(key)
    ?? [...CONFIG_SCHEMA_MAP.values()].find((x) => x.legacyKey === key);
  const get = (key: string) => {
    const schema = schemaOf(key);
    if (!schema) return store[key];
    if (schema.key in store) return store[schema.key];
    if (schema.legacyKey && schema.legacyKey in store) return store[schema.legacyKey];
    return schema.defaultValue;
  };
  return {
    store,
    get,
    getString: (key: string) => String(get(key) ?? ''),
    getBool: (key: string) => get(key) === true,
    getNumber: (key: string) => Number(get(key) ?? 0),
    hasStoredValue: (key: string) => {
      const schema = schemaOf(key);
      return !!schema && schema.key in store && store[schema.key] !== '';
    },
    parseValue: (key: string, value: unknown) => {
      const schema = schemaOf(key)!;
      if (schema.key === 'payment_mock_enabled' && process.env.NODE_ENV === 'production'
        && (value === true || value === 'true' || value === 1)) {
        throw new Error('生产环境禁止开启模拟支付');
      }
      if (schema.type === 'boolean') return value === true || value === 'true' || value === 1;
      if (schema.type === 'number') {
        const n = Number(value);
        if ((schema.min !== undefined || schema.max !== undefined)
          && (!Number.isInteger(n) || n < (schema.min ?? n) || n > (schema.max ?? n))) {
          throw new Error(`${schema.label}须为 ${schema.min}–${schema.max} 的整数`);
        }
        return n;
      }
      return String(value ?? '');
    },
    snapshot: (key: string) => {
      const schema = schemaOf(key);
      const raw = get(key);
      const prodMock = schema?.key === 'payment_mock_enabled' && process.env.NODE_ENV === 'production';
      return {
        configured: !!String(raw ?? ''),
        value: prodMock ? false : raw,
        source: schema && (schema.key in store || (schema.legacyKey && schema.legacyKey in store)) ? 'db' : 'default',
        warning: prodMock && raw === true ? '生产环境模拟支付已强制关闭' : null,
      };
    },
    set: (key: string, value: unknown) => {
      const schema = schemaOf(key);
      const canonical = schema?.key ?? key;
      if (canonical === 'payment_mock_enabled' && process.env.NODE_ENV === 'production' && value === true) {
        throw new Error('生产环境禁止开启模拟支付');
      }
      store[canonical] = value;
      if (schema?.legacyKey) delete store[schema.legacyKey];
      return { key: canonical, value };
    },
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
  assert.equal(data.general.payment_order_timeout_minutes, 30);
  assert.ok(!('order_timeout_minutes' in data.general)); // 导出只出 canonical
  assert.ok('payment_enabled' in data.general && 'payment_mock_enabled' in data.general
    && 'payment_refund_requires_review' in data.general);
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
  assert.equal(config.store['payment_order_timeout_minutes'], 45); // 旧短键导入写 canonical
  assert.ok(!('payment.order_timeout_minutes' in config.store));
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
  // 神泉表单顺序，契约键一律 snake_case；微信 API Base 已删（运行时固定官方域名）
  assert.deepEqual(
    wxNative.template_fields.map((f: any) => f.field),
    ['app_id', 'mch_id', 'cert_serial_no', 'api_v3_key', 'private_key',
     'platform_public_key', 'platform_cert_serial_no', 'notify_url',
     'refund_notify_url', 'webhook_tolerance_seconds', 'sandbox'],
  );
  const byField = Object.fromEntries(wxNative.template_fields.map((f: any) => [f.field, f]));
  assert.equal(byField.app_id.label, 'App ID');
  assert.equal(byField.api_v3_key.label, 'API v3 Key');
  assert.equal(byField.api_v3_key.input_type, 'input');
  assert.equal(byField.private_key.input_type, 'textarea');
  assert.ok(!('api_base' in byField));
  assert.ok(wxNative.template_fields.every((f: any) => !/[A-Z]/.test(f.field) && !('inputType' in f)));
  assert.equal(byField.webhook_tolerance_seconds.default_value, 300);
  assert.equal(byField.private_key.default_value, ''); // 密钥空
  const aliPage = catalog.alipay.kinds.find((k: any) => k.value === 'page');
  const aliPre = catalog.alipay.kinds.find((k: any) => k.value === 'precreate');
  assert.ok(aliPage.template_fields.some((f: any) => f.field === 'gateway_url'));
  assert.ok(aliPage.template_fields.some((f: any) => f.field === 'return_url'));
  assert.ok(!aliPre.template_fields.some((f: any) => f.field === 'return_url'));
});

check('神泉 camelCase 键映射兼容 + 支付宝接入方式映射结算', () => {
  const { svc } = setup();
  svc.ensure();
  svc.updateChannel('wechat', {
    config: {
      appId: 'wx-camel', mchId: 'm-9', serialNo: 'cert-9', apiV3Key: 'k'.repeat(32),
      notifyUrl: 'https://example.com/n', apiBase: 'https://example.invalid', api_base: 'https://example.invalid',
    },
  }, 'admin');
  assert.equal(svc.getString('payment.wechat.cert_serial_no'), 'cert-9');
  assert.ok(!('api_base' in svc.getChannel('wechat')!.config)); // API Base 旧键剥离不回写
  assert.equal(svc.getString('payment.wechat.api_base'), 'https://api.mch.weixin.qq.com');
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


check('存量 camelCase config 读时归一化：导出/列表只出 snake_case，掩码保留不丢密钥', () => {
  const { storage, svc } = setup();
  svc.ensure();
  storage.run(
    'UPDATE payment_channel_configs SET config_encrypted=? WHERE channel_type=?',
    encryptValue(JSON.stringify({
      appId: 'wx-legacy', mchId: 'm-legacy', apiV3Key: SECRET,
      privateKey: 'legacy-private', notifyUrl: 'https://example.com/legacy',
      apiBaseUrl: 'https://example.invalid', sandbox: true,
    })), 'wechat',
  );
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-legacy');
  assert.equal(svc.getString('payment.wechat.api_v3_key'), SECRET);
  const wx = svc.listForAdmin().find((c) => c.channel_type === 'wechat')!;
  assert.ok(!('appId' in wx.config) && !('api_base' in wx.config) && !('apiBaseUrl' in wx.config));
  assert.equal(wx.config.app_id, 'wx-legacy');
  const data: any = svc.exportJson();
  assert.equal(data.channels.wechat.app_id, 'wx-legacy');
  assert.equal(data.channels.wechat.config.api_v3_key, '********');
  assert.ok(!JSON.stringify(data).includes('appId'));
  assert.ok(!JSON.stringify(data).includes('apiBase'));
  assert.ok(!JSON.stringify(data).includes('api_base'));
  // 掩码保存保留旧 camel 存量密钥，落库只写 snake_case
  svc.updateChannel('wechat', { values: { api_v3_key: '********', app_id: 'wx-legacy-2' } }, 'admin');
  assert.equal(svc.getString('payment.wechat.api_v3_key'), SECRET);
  assert.deepEqual(
    Object.keys(svc.getChannel('wechat')!.config).filter((k) => /[A-Z]/.test(k)),
    [],
  );
  assert.ok(!('api_base' in svc.getChannel('wechat')!.config));
});

check('JSON 导入兼容旧 camelCase 元信息/config/general，apiBase 剥离', () => {
  const { config, svc } = setup();
  svc.ensure();
  const entries = svc.parseImport({
    version: 1, appCode: 'metadream',
    channels: {
      wechat: {
        checkoutKind: 'native', sortOrder: 15,
        config: { appId: 'wx-import-camel', apiBase: 'https://example.invalid', notifyUrl: 'https://example.com/i' },
      },
      alipay: { config: { appId: 'ali-import-camel', gatewayUrl: 'https://openapi.alipay.com/gateway.do' } },
    },
    general: { orderTimeoutMinutes: 50 },
  });
  assert.ok(entries.every((e) => !e.key.includes('apiBase') && !e.key.includes('api_base')));
  assert.ok(entries.some((e) => e.key === 'channels.wechat.checkout_kind'));
  assert.ok(entries.some((e) => e.key === 'channels.wechat.sort_order'));
  svc.applyImport(entries, 'admin', 'spec');
  assert.equal(svc.getString('payment.wechat.app_id'), 'wx-import-camel');
  assert.equal(svc.getString('payment.alipay.gateway_url'), 'https://openapi.alipay.com/gateway.do');
  assert.equal(config.store['payment_order_timeout_minutes'], 50);
  assert.ok(!('api_base' in svc.getChannel('wechat')!.config));
});

check('跨端旧导出简写键入站别名（渠道作用域）：canonical 优先，通用渠道同名键不误伤', () => {
  // 仅对应渠道语义内别名
  assert.equal(canonicalConfigKey('cert_serial', 'wechat'), 'cert_serial_no');
  assert.equal(canonicalConfigKey('platform_serial', 'wechat'), 'platform_cert_serial_no');
  assert.equal(canonicalConfigKey('public_key', 'alipay'), 'alipay_public_key');
  // 跨渠道 / 通用渠道 / 无渠道上下文：同名自定义键原样保留
  assert.equal(canonicalConfigKey('public_key', 'wechat'), 'public_key');
  assert.equal(canonicalConfigKey('cert_serial', 'alipay'), 'cert_serial');
  assert.equal(canonicalConfigKey('platform_serial', 'alipay'), 'platform_serial');
  assert.equal(canonicalConfigKey('public_key', 'unionpay'), 'public_key');
  assert.equal(canonicalConfigKey('cert_serial', 'unionpay'), 'cert_serial');
  assert.equal(canonicalConfigKey('platform_serial', 'unionpay'), 'platform_serial');
  assert.equal(canonicalConfigKey('public_key'), 'public_key');
  // canonical 与别名并存：非空 canonical 优先（与顺序无关）；canonical 空/掩码时别名真实值补位
  assert.equal(
    normalizeConfigObject('wechat', { cert_serial: 'alias', cert_serial_no: 'canonical' }).cert_serial_no,
    'canonical',
  );
  assert.equal(
    normalizeConfigObject('wechat', { cert_serial_no: 'canonical', cert_serial: 'alias' }).cert_serial_no,
    'canonical',
  );
  assert.equal(
    normalizeConfigObject('alipay', { alipay_public_key: '********', public_key: 'alias-pub' }).alipay_public_key,
    'alias-pub',
  );
  assert.deepEqual(
    normalizeConfigObject('unionpay', { public_key: 'u-pub', cert_serial: 'u-cert', platform_serial: 'u-plat' }),
    { public_key: 'u-pub', cert_serial: 'u-cert', platform_serial: 'u-plat' },
  );

  const { svc } = setup();
  svc.ensure();
  // 旧导出导入（平铺 + config 两种形态）：入站别名到 canonical，落库/导出只出 canonical
  const entries = svc.parseImport({
    version: 1, app_code: 'metadream',
    channels: {
      wechat: { cert_serial: 'wx-cert-alias', config: { platform_serial: 'wx-plat-alias' } },
      alipay: { config: { public_key: 'ali-pub-alias' } },
      unionpay: { config: { public_key: 'u-pub', cert_serial: 'u-cert', platform_serial: 'u-plat' } },
    },
  });
  const entryKeys = entries.map((e) => e.key);
  assert.ok(entryKeys.includes('payment.wechat.cert_serial_no'));
  assert.ok(entryKeys.includes('payment.wechat.platform_cert_serial_no'));
  assert.ok(entryKeys.includes('payment.alipay.alipay_public_key'));
  assert.ok(!entryKeys.includes('payment.wechat.cert_serial'));
  assert.ok(!entryKeys.includes('payment.wechat.platform_serial'));
  assert.ok(!entryKeys.includes('payment.alipay.public_key'));
  svc.applyImport(entries, 'admin', 'spec');
  assert.equal(svc.getString('payment.wechat.cert_serial_no'), 'wx-cert-alias');
  assert.equal(svc.getString('payment.wechat.platform_cert_serial_no'), 'wx-plat-alias');
  assert.equal(svc.getString('payment.alipay.alipay_public_key'), 'ali-pub-alias');
  // 保存入参同样别名；通用渠道同名键原样落库
  svc.updateChannel('wechat', { values: { cert_serial: 'wx-cert-save' } }, 'admin');
  assert.equal(svc.getString('payment.wechat.cert_serial_no'), 'wx-cert-save');
  assert.equal(svc.getString('payment.unionpay.public_key'), 'u-pub');
  assert.equal(svc.getString('payment.unionpay.cert_serial'), 'u-cert');
  assert.equal(svc.getString('payment.unionpay.platform_serial'), 'u-plat');
  const data: any = svc.exportJson();
  assert.equal(data.channels.wechat.config.cert_serial_no, 'wx-cert-save');
  assert.equal(data.channels.wechat.config.platform_cert_serial_no, 'wx-plat-alias');
  assert.ok(!('cert_serial' in data.channels.wechat.config));
  assert.ok(!('platform_serial' in data.channels.wechat.config));
  assert.ok('alipay_public_key' in data.channels.alipay.config);
  assert.ok(!('public_key' in data.channels.alipay.config));
  assert.equal(data.channels.unionpay.config.cert_serial, 'u-cert');
  assert.equal(data.channels.unionpay.config.platform_serial, 'u-plat');
  assert.ok('public_key' in data.channels.unionpay.config); // 通用渠道同名键保留（密钥掩码）
});

check('通用 canonical：旧点分键双读、general 旧键导入、canonical 优先、范围校验', () => {
  const { config, svc } = setup();
  svc.ensure();
  // 存量旧键 payment.order_timeout_minutes=30 双读，导出 canonical
  assert.equal(svc.generalSettings().payment_order_timeout_minutes, 30);
  assert.equal(svc.generalSettings().summary, '收银台：开 · 真实：关 · 模拟：关');
  // canonical 与旧键并存导入：canonical 优先
  const entries = svc.parseImport({
    version: 1, app_code: 'metadream',
    general: {
      order_timeout_minutes: 60, payment_order_timeout_minutes: 90,
      'payment.refund_requires_review': false, mock_enabled: true,
    },
  });
  svc.applyImport(entries, 'admin', 'spec');
  assert.equal(config.store['payment_order_timeout_minutes'], 90);
  assert.equal(config.store['payment_refund_requires_review'], false);
  assert.equal(config.store['payment_mock_enabled'], true);
  assert.ok(!('payment.order_timeout_minutes' in config.store));
  assert.equal(svc.generalSettings().summary, '收银台：开 · 真实：关 · 模拟：开');
  const data: any = svc.exportJson();
  assert.deepEqual(Object.keys(data.general).sort(), [
    'cashier_enabled', 'payment_enabled', 'payment_mock_enabled',
    'payment_order_timeout_minutes', 'payment_refund_requires_review',
  ]);
  // 超时范围 5–1440 整数，越界导入预览即拒绝
  assert.throws(() => svc.parseImport({
    version: 1, app_code: 'metadream', general: { payment_order_timeout_minutes: 4 },
  }), /5–1440/);
  assert.throws(() => svc.parseImport({
    version: 1, app_code: 'metadream', general: { order_timeout_minutes: 1441 },
  }), /5–1440/);
});

check('payment_enabled 首次回填：渠道启用且必填齐全则开，否则关；回填后不自动改', () => {
  // setup 中 wechat 启用但缺必填 → 回填关
  const a = setup();
  a.svc.ensure();
  assert.equal(a.config.store['payment_enabled'], false);
  // 补齐必填 + 启用后新实例（无 canonical 行）→ 回填开
  const storage = fakeStorage();
  const config = fakeConfig({
    'payment.alipay.enabled': true,
    'payment.alipay.app_id': 'ali-1',
    'payment.alipay.private_key': 'fake-private',
    'payment.alipay.alipay_public_key': 'fake-public',
    'payment.alipay.notify_url': 'https://example.com/api/payments/alipay/notify',
  });
  const svc = new PaymentChannelConfigService(config, storage);
  svc.ensure();
  assert.equal(config.store['payment_enabled'], true);
  assert.equal(svc.listForAdmin().find((c: any) => c.channel_type === 'alipay')!.configured, true);
  // 管理员关总开关后 ensure 不再回填改回，渠道 configured 随之关
  config.set('payment_enabled', false);
  svc.ensure();
  assert.equal(config.store['payment_enabled'], false);
  assert.equal(svc.listForAdmin().find((c: any) => c.channel_type === 'alipay')!.configured, false);
});

check('生产 mock 护栏：有效值恒关 + 告警，导入开启拒绝', () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const { config, svc } = setup();
    config.store['payment_mock_enabled'] = true;
    svc.ensure();
    const general = svc.generalSettings();
    assert.equal(general.payment_mock_enabled, false);
    assert.ok(general.payment_mock_warning?.includes('强制关闭'));
    assert.equal(general.summary, '收银台：开 · 真实：关 · 模拟：关');
    assert.throws(() => svc.parseImport({
      version: 1, app_code: 'metadream', general: { payment_mock_enabled: true },
    }), /生产环境禁止开启模拟支付/);
    assert.throws(() => svc.parseImport({
      version: 1, app_code: 'metadream', general: { mock_enabled: true },
    }), /生产环境禁止开启模拟支付/);
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
});

console.log(`\n${passed} checks passed`);
