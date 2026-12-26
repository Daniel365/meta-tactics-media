/**
 * 支付通用配置语义统一专项（无外部依赖，内存 SQLite）：
 * canonical 全下划线双读/写入、生产 mock 护栏、超时范围、
 * 真实/模拟四象限 gate、mock 不计分佣、退款审核待审/驳回/直退。
 * 运行：cd apps/api && npx tsx src/payment/payment-general.spec.ts
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { PaymentChannelConfigService } from './payment-channel-config.service';
import { PaymentService } from './payment.service';
import { BillingService } from '../billing/billing.service';

process.env.CONFIG_MASTER_KEY = 'spec-master-key';
delete process.env.NODE_ENV;
delete process.env.PAYMENT_MOCK;

let passed = 0;
const check = (name: string, fn: () => void | Promise<void>) => Promise.resolve()
  .then(fn)
  .then(() => { passed++; console.log(`ok - ${name}`); });

function fakeStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec: (sql: string) => db.exec(sql),
    run: (sql: string, ...p: any[]) => db.prepare(sql).run(...p),
    get: (sql: string, ...p: any[]) => db.prepare(sql).get(...p),
    all: (sql: string, ...p: any[]) => db.prepare(sql).all(...p),
    tx: (fn: () => void) => {
      db.exec('BEGIN');
      try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  } as any;
}

function setup() {
  const storage = fakeStorage();
  storage.exec(`
    CREATE TABLE orders (
      id TEXT PRIMARY KEY, user_id TEXT, sku TEXT, amount_fen INTEGER, credits INTEGER,
      status TEXT, created_at TEXT, order_no TEXT, source TEXT, type TEXT,
      payable_fen INTEGER, discount_fen INTEGER DEFAULT 0, refund_fen INTEGER DEFAULT 0,
      inviter_id TEXT, snapshot_json TEXT, workspace_id TEXT, expires_at TEXT,
      channel TEXT, channel_trade_no TEXT, paid_fen INTEGER, paid_at TEXT,
      closed_at TEXT, fulfilled_at TEXT
    );
    CREATE TABLE balances (
      user_id TEXT PRIMARY KEY, credits INTEGER DEFAULT 0, member_sku TEXT,
      member_expires_at TEXT, member_started_at TEXT, total_topup INTEGER DEFAULT 0
    );
    CREATE TABLE ledger (
      id TEXT PRIMARY KEY, user_id TEXT, workspace_id TEXT, kind TEXT, reference TEXT,
      label TEXT, delta INTEGER, balance_after INTEGER, created_at TEXT
    );
    CREATE TABLE products (
      sku TEXT PRIMARY KEY, kind TEXT, label TEXT, amount_fen INTEGER, credits INTEGER,
      days INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0
    );
    CREATE TABLE referrals (inviter_id TEXT, invitee_id TEXT);
    CREATE TABLE membership_history (
      id TEXT PRIMARY KEY, user_id TEXT, sku TEXT, order_id TEXT,
      started_at TEXT, expires_at TEXT, source TEXT, created_at TEXT
    );
    INSERT INTO products VALUES ('credits100','credits','100 积分',1000,100,0,1,1);
    INSERT INTO balances (user_id,credits) VALUES ('u1',0);
  `);
  const config = new DynamicConfigService(storage);
  config.onModuleInit();
  // 微信渠道参数齐全 + 启用（旧配置中心键，种子迁移入专用表）
  config.set('payment.wechat.enabled', true, 'spec');
  config.set('payment.wechat.app_id', 'wx-app', 'spec');
  config.set('payment.wechat.mch_id', 'mch-1', 'spec');
  config.set('payment.wechat.api_v3_key', 'k'.repeat(32), 'spec');
  config.set('payment.wechat.cert_serial_no', 'cert-1', 'spec');
  config.set('payment.wechat.private_key', 'fake-private-key', 'spec');
  config.set('payment.wechat.platform_public_key', 'fake-platform-key', 'spec');
  config.set('payment.wechat.notify_url', 'https://example.com/api/payments/wechat/notify', 'spec');
  const channels = new PaymentChannelConfigService(config, storage);
  channels.ensure(); // 种子迁移 + payment_enabled 首次回填（应为开）
  const payment = new PaymentService(config, storage, channels);
  const accrued: any[] = [];
  const referral = {
    accrue: (userId: string, orderId: string, paidFen: number) => accrued.push({ userId, orderId, paidFen }),
    clawback: () => null,
  } as any;
  const billing = new BillingService(storage, config, referral, payment, undefined);
  let seq = 0;
  const newOrder = (status = 'pending', channel: string | null = null) => {
    seq++;
    const id = `order${seq}`;
    storage.run(
      `INSERT INTO orders (id,user_id,sku,amount_fen,credits,status,created_at,order_no,source,type,
         payable_fen,refund_fen,snapshot_json,channel,paid_fen,fulfilled_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, 'u1', 'credits100', 1000, 100, status, new Date().toISOString(), `MD${seq}`,
      'credits_topup', 'normal', 1000, 0,
      JSON.stringify({ sku: 'credits100', kind: 'credits', label: '100 积分', amount_fen: 1000, credits: 100 }),
      channel, status === 'pending' ? null : 1000,
      status === 'pending' ? null : new Date().toISOString(),
    );
    return id;
  };
  return { storage, config, channels, payment, billing, accrued, newOrder };
}

const main = async () => {
  await check('配置双读：旧 DB 键可读、写入只写 canonical 并清旧键、范围校验', () => {
    const { storage, config } = setup();
    storage.run(
      `INSERT INTO system_configs (key,value,encrypted,type,component,description,version,updated_by,updated_at)
       VALUES ('payment.order_timeout_minutes','45',0,'number','payment','',1,'spec',?)`,
      new Date().toISOString(),
    );
    assert.equal(config.getNumber('payment_order_timeout_minutes'), 45); // 旧 DB 双读
    assert.equal(config.getNumber('payment.order_timeout_minutes'), 45); // 旧键入参归一
    config.set('payment.order_timeout_minutes', 60, 'spec'); // 旧键写入
    assert.equal(config.getNumber('payment_order_timeout_minutes'), 60);
    assert.equal(
      storage.get("SELECT COUNT(*) AS n FROM system_configs WHERE key='payment.order_timeout_minutes'").n,
      0,
    ); // 旧键行已清，不复活
    assert.throws(() => config.set('payment_order_timeout_minutes', 4, 'spec'), /5–1440/);
    assert.throws(() => config.set('payment_order_timeout_minutes', 1441, 'spec'), /5–1440/);
    const group = config.listForAdmin().groups.find((g: any) => g.component === 'payment')!;
    assert.deepEqual(group.items.map((i: any) => i.key), [
      'cashier_enabled', 'payment_enabled', 'payment_mock_enabled',
      'payment_order_timeout_minutes', 'payment_refund_requires_review',
    ]); // 通用卡只展示 canonical
    assert.equal((group.items[0] as any).label, '启用统一收银台');
    assert.equal((group.items[1] as any).label, '启用真实支付');
    assert.equal((group.items[2] as any).label, '模拟支付（仅开发联调）');
  });

  await check('首次回填保行为：渠道启用且必填齐全 → payment_enabled 开', () => {
    const { config, channels } = setup();
    assert.equal(config.getBool('payment_enabled'), true);
    assert.equal(channels.generalSettings().summary, '收银台：开 · 真实：开 · 模拟：关');
  });

  await check('四象限 gate：真实/模拟开关组合决定收银台渠道与下单阻断', async () => {
    const { config, payment, billing, newOrder, accrued } = setup();
    const labels = () => payment.availableChannels().map((c) => c.channel);
    // 真实开 · 模拟关
    assert.deepEqual(labels(), ['wechat']);
    assert.equal(payment.realChannelBlockReason('wechat'), null);
    // 真实开 · 模拟开
    config.set('payment_mock_enabled', true, 'spec');
    assert.deepEqual(labels(), ['wechat', 'mock']);
    assert.ok(payment.availableChannels().find((c) => c.channel === 'mock')!.label.includes('开发模拟'));
    // 真实关 · 模拟开：真实阻断明示，mock 可下单且不计分佣
    config.set('payment_enabled', false, 'spec');
    assert.deepEqual(labels(), ['mock']);
    assert.match(payment.realChannelBlockReason('wechat')!, /真实支付已关闭/);
    await assert.rejects(
      () => billing.payOrder('u1', newOrder(), { channel: 'wechat' }),
      /真实支付已关闭/,
    );
    const before = accrued.length;
    const mockOrder = newOrder();
    const paid = await billing.payOrder('u1', mockOrder, { channel: 'mock' });
    assert.equal(paid.status, 'paid');
    assert.equal(accrued.length, before); // mock 履约不计邀请分佣
    // 真实关 · 模拟关：无渠道，mock 下单明示未开启
    config.set('payment_mock_enabled', false, 'spec');
    assert.deepEqual(labels(), []);
    await assert.rejects(
      () => billing.payOrder('u1', newOrder(), { channel: 'mock' }),
      /模拟支付未开启/,
    );
    // 总开关关不挡已支付事件履约：真实渠道回调履约照常计佣
    const realOrder = newOrder();
    billing.fulfillByOrderNo(realOrder, 1000, 'wechat', 'trade-1');
    assert.equal(accrued.length, before + 1);
  });

  await check('生产 mock 护栏：env/DB 开启均忽略，保存开启拒绝，健康告警', () => {
    const { config, channels, billing } = setup();
    config.set('payment_mock_enabled', true, 'spec');
    process.env.NODE_ENV = 'production';
    process.env.PAYMENT_MOCK = '1';
    try {
      assert.equal(config.getBool('payment_mock_enabled'), false);
      assert.equal(billing.mockPaymentEnabled(), false);
      assert.ok(config.snapshot('payment_mock_enabled').warning?.includes('强制关闭'));
      assert.equal(channels.generalSettings().payment_mock_enabled, false);
      assert.ok(channels.generalSettings().payment_mock_warning);
      assert.throws(() => config.set('payment_mock_enabled', true, 'spec'), /生产环境禁止开启模拟支付/);
      assert.throws(() => config.parseValue('payment_mock_enabled', true), /生产环境禁止开启模拟支付/);
      config.set('payment_mock_enabled', false, 'spec'); // 关闭保存允许
    } finally {
      delete process.env.NODE_ENV;
      delete process.env.PAYMENT_MOCK;
    }
  });

  await check('退款审核：开时待审不直退/幂等/驳回恢复/审核执行，关时直执行，管理员直退', async () => {
    const { storage, config, billing, newOrder } = setup();
    config.set('payment_mock_enabled', true, 'spec');
    // 审核开（默认）：用户申请进待审
    const o1 = newOrder();
    await billing.payOrder('u1', o1, { channel: 'mock' });
    const req1: any = await billing.refundOrder('u1', o1, { reason: '不想要了' });
    assert.equal(req1.status, 'pending_review');
    assert.equal(storage.get('SELECT status FROM orders WHERE id=?', o1).status, 'refunding');
    const reqAgain: any = await billing.refundOrder('u1', o1, { reason: '重复点' });
    assert.equal(reqAgain.refund_request_id, req1.refund_request_id); // 幂等同一待审单
    // 驳回恢复 paid
    const rejected: any = billing.adminRejectRefund(o1, { reason: '已使用' }, 'admin');
    assert.equal(rejected.status, 'paid');
    assert.equal(storage.get('SELECT status FROM orders WHERE id=?', o1).status, 'paid');
    // 再次申请部分退款，审核金额不一致拒绝、按申请金额执行
    const req2: any = await billing.refundOrder('u1', o1, { amount_fen: 400, reason: '部分退' });
    assert.equal(req2.refund_fen, 400);
    await assert.rejects(
      () => billing.adminRefundOrder(o1, { amount_fen: 1000, reason: '全退' }, 'admin'),
      /待审退款申请/,
    );
    const executed: any = await billing.adminRefundOrder(o1, { amount_fen: 400, reason: '审核通过' }, 'admin');
    assert.equal(executed.status, 'partial_refunded');
    assert.equal(executed.direct, false);
    assert.equal(
      storage.get('SELECT status FROM payment_refund_requests WHERE id=?', req2.refund_request_id).status,
      'executed',
    );
    // 审核关：用户直执行
    config.set('payment_refund_requires_review', false, 'spec');
    const o2 = newOrder();
    await billing.payOrder('u1', o2, { channel: 'mock' });
    const direct: any = await billing.refundOrder('u1', o2, { reason: '直退' });
    assert.equal(direct.status, 'refunded');
    // 审核开时管理员无待审直退不受限制
    config.set('payment_refund_requires_review', true, 'spec');
    const o3 = newOrder();
    await billing.payOrder('u1', o3, { channel: 'mock' });
    const adminDirect: any = await billing.adminRefundOrder(o3, { reason: '管理员直退' }, 'admin');
    assert.equal(adminDirect.status, 'refunded');
    assert.equal(adminDirect.direct, true);
    // 总开关关 + mock 关后，已支付 mock 订单退款执行不被挡
    const o4 = newOrder();
    await billing.payOrder('u1', o4, { channel: 'mock' });
    config.set('payment_enabled', false, 'spec');
    config.set('payment_mock_enabled', false, 'spec');
    config.set('payment_refund_requires_review', false, 'spec');
    const afterOff: any = await billing.refundOrder('u1', o4, { reason: '清账' });
    assert.equal(afterOff.status, 'refunded');
  });

  console.log(`\n${passed} checks passed`);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
