/**
 * 统一收银台契约 1.2 梦媒适配器专项（内存 SQLite）：
 * quote 不建单/entry_token 派生 unknown 不阻断/前端 entry_source 忽略、
 * mock 两阶段真履约不计分佣/流水不计收入、幂等重放与冲突、
 * 待支付订单引导 resume、关单、渠道不可用不建单、生产 mock 护栏、
 * cashier_enabled 关停、跨用户 ORDER_NOT_FOUND。
 * 运行：cd apps/api && npx tsx src/billing/checkout.spec.ts
 * （需先 build @meta/payment-client 与 meta-payment-core）
 */
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { PaymentChannelConfigService } from '../payment/payment-channel-config.service';
import { PaymentService } from '../payment/payment.service';
import { CheckoutEntryService } from '../payment/checkout-entry.service';
import { BillingService } from './billing.service';
import { CheckoutService } from './checkout.service';

process.env.CONFIG_MASTER_KEY = 'spec-master-key';
delete process.env.NODE_ENV;
delete process.env.PAYMENT_MOCK;

let passed = 0;
const check = (name: string, fn: () => void | Promise<void>) =>
  Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`ok - ${name}`);
    });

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
      try {
        fn();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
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
      member_expires_at TEXT, member_started_at TEXT, total_topup INTEGER DEFAULT 0,
      total_spent INTEGER DEFAULT 0, frozen_credits INTEGER DEFAULT 0
    );
    CREATE TABLE ledger (
      id TEXT PRIMARY KEY, user_id TEXT, workspace_id TEXT, kind TEXT, reference TEXT,
      label TEXT, delta INTEGER, balance_after INTEGER, created_at TEXT,
      snapshot_json TEXT
    );
    CREATE TABLE products (
      sku TEXT PRIMARY KEY, kind TEXT, label TEXT, amount_fen INTEGER, credits INTEGER,
      days INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0,
      badge TEXT, highlight INTEGER DEFAULT 0, description TEXT,
      original_amount_fen INTEGER
    );
    CREATE TABLE referrals (inviter_id TEXT, invitee_id TEXT);
    CREATE TABLE membership_history (
      id TEXT PRIMARY KEY, user_id TEXT, sku TEXT, order_id TEXT,
      started_at TEXT, expires_at TEXT, source TEXT, created_at TEXT
    );
    INSERT INTO products (sku,kind,label,amount_fen,credits,days,enabled,sort_order)
      VALUES ('credits100','credits','100 积分包',1000,100,0,1,1),
             ('creator','membership','创作者会员',9900,500,30,1,2);
    INSERT INTO balances (user_id,credits) VALUES ('u1',0),('u2',0);
    INSERT INTO referrals VALUES ('inviter1','u1');
  `);
  const config = new DynamicConfigService(storage);
  config.onModuleInit();
  config.set('payment_mock_enabled', true, 'spec');
  const channels = new PaymentChannelConfigService(config, storage);
  channels.ensure();
  const payment = new PaymentService(config, storage, channels);
  const entry = new CheckoutEntryService(storage);
  const accrued: any[] = [];
  const referral = {
    accrue: (userId: string, orderId: string, paidFen: number) =>
      accrued.push({ userId, orderId, paidFen }),
    clawback: () => null,
  } as any;
  const billing = new BillingService(storage, config, referral, payment, undefined, entry);
  const checkout = new CheckoutService(storage, billing, payment, entry);
  return { storage, config, payment, entry, billing, checkout, accrued };
}

const key = (() => {
  let n = 0;
  return () => `spec-key-${++n}`;
})();

function errorCode(e: any): string {
  return e?.response?.error?.code ?? e?.error?.code ?? '';
}

async function expectCode(fn: () => any, code: string) {
  try {
    await fn();
  } catch (e: any) {
    assert.equal(errorCode(e), code, `期望 ${code}，实际 ${errorCode(e)}：${e.message}`);
    return e;
  }
  assert.fail(`期望抛 ${code}，但成功了`);
}

async function main() {
  const { storage, config, entry, billing, checkout, accrued } = setup();

  await check('quote product_sku：后端定价、entry_token 派生来源、不建单', () => {
    const issued = entry.issue({
      entry_source: 'billing_points',
      intent_type: 'product_sku',
      subject_type: 'sku',
      subject_id: 'credits100',
      user_id: 'u1',
    });
    assert.ok(issued?.entry_token);
    const quote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: {
        intent_type: 'product_sku',
        sku: 'credits100',
        entry_token: issued!.entry_token,
        entry_source: 'billing_membership', // 前端自报必须被忽略
      },
      idempotency_key: key(),
    });
    assert.equal(quote.amount_fen, 1000);
    assert.equal(quote.entry_source, 'billing_points');
    assert.equal(quote.lines.reduce((s, l) => s + l.amount_fen, 0), 1000);
    assert.equal(quote.already_owned, false);
    assert.equal(quote.pending_order, null);
    const mock = quote.channels.find((c) => c.channel === 'mock');
    assert.ok(mock?.available, 'mock 应下发且可用');
    const wechat = quote.channels.find((c) => c.channel === 'wechat');
    assert.ok(wechat && !wechat.available && wechat.unavailable_reason, '微信未开通明示原因');
    assert.equal(storage.get('SELECT COUNT(*) AS n FROM orders').n, 0, 'quote 不建单');
  });

  await check('伪造/缺失 entry_token 记 unknown 且不阻断报价', () => {
    const forged = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'credits100', entry_token: 'et_forged' },
      idempotency_key: key(),
    });
    assert.equal(forged.entry_source, 'unknown');
    const missing = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'credits100' },
      idempotency_key: key(),
    });
    assert.equal(missing.entry_source, 'unknown');
  });

  await check('intent 校验：跨项目意图不支持、数量非法、商品不存在', async () => {
    await expectCode(
      () =>
        checkout.quote('u1', {
          contract_version: '1.2',
          intent: { intent_type: 'balance_topup', points: 100 },
          idempotency_key: key(),
        }),
      'INTENT_NOT_SUPPORTED',
    );
    await expectCode(
      () =>
        checkout.quote('u1', {
          contract_version: '1.2',
          intent: { intent_type: 'product_sku', sku: 'credits100', quantity: 2 },
          idempotency_key: key(),
        }),
      'INTENT_INVALID',
    );
    await expectCode(
      () =>
        checkout.quote('u1', {
          contract_version: '1.2',
          intent: { intent_type: 'product_sku', sku: 'nope' },
          idempotency_key: key(),
        }),
      'PRODUCT_NOT_FOUND',
    );
  });

  let bizOrderNo = '';
  await check('confirm mock 两阶段：建单 pending 不履约，mock-confirm 才真开通', async () => {
    const issued = entry.issue({
      entry_source: 'billing_points',
      intent_type: 'product_sku',
      subject_type: 'sku',
      subject_id: 'credits100',
      user_id: 'u1',
    });
    const quote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'credits100', entry_token: issued!.entry_token },
      idempotency_key: key(),
    });
    const confirmKey = key();
    const confirm = await checkout.confirm('u1', {
      contract_version: '1.2',
      quote_id: quote.quote_id,
      channel: 'mock',
      idempotency_key: confirmKey,
    });
    bizOrderNo = confirm.biz_order_no;
    assert.equal(confirm.status, 'pending');
    assert.equal(confirm.presentation, 'mock');
    assert.ok((confirm.pay_params as any)?.mock_confirm_token);
    assert.equal(billing.balance('u1').credits, 0, 'confirm 后未履约');

    // 幂等重放同键同请求回同一订单；同键不同渠道冲突
    const replay = await checkout.confirm('u1', {
      contract_version: '1.2',
      quote_id: quote.quote_id,
      channel: 'mock',
      idempotency_key: confirmKey,
    });
    assert.equal(replay.biz_order_no, bizOrderNo);
    await expectCode(
      () =>
        checkout.confirm('u1', {
          contract_version: '1.2',
          quote_id: quote.quote_id,
          channel: 'wechat',
          idempotency_key: confirmKey,
        }),
      'IDEMPOTENCY_CONFLICT',
    );

    // 待支付同商品新报价引导 resume，新 confirm 被拦
    const quote2 = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'credits100' },
      idempotency_key: key(),
    });
    assert.equal(quote2.pending_order?.biz_order_no, bizOrderNo);
    await expectCode(
      () =>
        checkout.confirm('u1', {
          contract_version: '1.2',
          quote_id: quote2.quote_id,
          channel: 'mock',
          idempotency_key: key(),
        }),
      'PENDING_ORDER_EXISTS',
    );

    // 错 token 拒绝；对 token 履约
    await expectCode(
      () =>
        checkout.mockConfirm('u1', bizOrderNo, {
          contract_version: '1.2',
          mock_confirm_token: 'mock_wrong',
          idempotency_key: key(),
        }),
      'REQUEST_INVALID',
    );
    const order = await checkout.mockConfirm('u1', bizOrderNo, {
      contract_version: '1.2',
      mock_confirm_token: (replay.pay_params as any).mock_confirm_token,
      idempotency_key: key(),
    });
    assert.equal(order.status, 'paid');
    assert.equal(order.fulfillment_status, 'fulfilled');
    assert.equal(order.entry_source, 'billing_points');
    assert.equal(billing.balance('u1').credits, 100, 'mock 履约真开通积分');
    assert.equal(accrued.length, 0, 'mock 不计邀请分佣');
    const ledger = storage.all(
      "SELECT * FROM pay_ledger_entries WHERE entry_type='payment_paid'",
    );
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].channel, 'mock', 'mock 流水明示，收入统计默认排除');
  });

  await check('get_order 跨用户 ORDER_NOT_FOUND；已支付关单 ORDER_ALREADY_PAID', async () => {
    await expectCode(() => checkout.getOrder('u2', bizOrderNo), 'ORDER_NOT_FOUND');
    await expectCode(
      () =>
        checkout.closeOrder('u1', bizOrderNo, {
          contract_version: '1.2',
          idempotency_key: key(),
        }),
      'ORDER_ALREADY_PAID',
    );
  });

  await check('resume_order：原单继续支付不重定价，关单幂等', async () => {
    const quote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'creator' },
      idempotency_key: key(),
    });
    const confirm = await checkout.confirm('u1', {
      contract_version: '1.2',
      quote_id: quote.quote_id,
      channel: 'mock',
      idempotency_key: key(),
    });
    const resumeQuote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'resume_order', biz_order_no: confirm.biz_order_no },
      idempotency_key: key(),
    });
    assert.equal(resumeQuote.amount_fen, 9900);
    assert.equal(resumeQuote.resume_order?.biz_order_no, confirm.biz_order_no);
    const resumed = await checkout.confirm('u1', {
      contract_version: '1.2',
      biz_order_no: confirm.biz_order_no,
      channel: 'mock',
      idempotency_key: key(),
    });
    assert.equal(resumed.biz_order_no, confirm.biz_order_no);
    assert.equal(resumed.status, 'pending');
    const closed = await checkout.closeOrder('u1', confirm.biz_order_no, {
      contract_version: '1.2',
      idempotency_key: key(),
    });
    assert.equal(closed.status, 'closed');
    const closedAgain = await checkout.closeOrder('u1', confirm.biz_order_no, {
      contract_version: '1.2',
      idempotency_key: key(),
    });
    assert.equal(closedAgain.status, 'closed');
    assert.equal(billing.balance('u1').member_sku, null, '关单未开通会员');
  });

  await check('真实渠道不可用 confirm 拒绝且不建单', async () => {
    const before = storage.get('SELECT COUNT(*) AS n FROM orders').n;
    const quote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: { intent_type: 'product_sku', sku: 'credits100' },
      idempotency_key: key(),
    });
    await expectCode(
      () =>
        checkout.confirm('u1', {
          contract_version: '1.2',
          quote_id: quote.quote_id,
          channel: 'wechat',
          idempotency_key: key(),
        }),
      'CHANNEL_UNAVAILABLE',
    );
    assert.equal(storage.get('SELECT COUNT(*) AS n FROM orders').n, before);
  });

  await check('cashier_enabled 关闭：quote 拒绝，get_order 仍可用', async () => {
    config.set('cashier_enabled', false, 'spec');
    await expectCode(
      () =>
        checkout.quote('u1', {
          contract_version: '1.2',
          intent: { intent_type: 'product_sku', sku: 'credits100' },
          idempotency_key: key(),
        }),
      'CASHIER_DISABLED',
    );
    const order = await checkout.getOrder('u1', bizOrderNo);
    assert.equal(order.status, 'paid');
    config.set('cashier_enabled', true, 'spec');
  });

  await check('生产环境 mock 护栏：quote 不下发 mock、confirm mock 拒绝', async () => {
    process.env.NODE_ENV = 'production';
    try {
      const quote = checkout.quote('u1', {
        contract_version: '1.2',
        intent: { intent_type: 'product_sku', sku: 'credits100' },
        idempotency_key: key(),
      });
      assert.ok(!quote.channels.some((c) => c.channel === 'mock'));
      await expectCode(
        () =>
          checkout.confirm('u1', {
            contract_version: '1.2',
            quote_id: quote.quote_id,
            channel: 'mock',
            idempotency_key: key(),
          }),
        'CHANNEL_UNAVAILABLE',
      );
    } finally {
      delete process.env.NODE_ENV;
    }
  });

  await check('snapshot 商品带 checkout_entry，quote 可派生 billing_membership', () => {
    const snap = billing.snapshot('u1');
    const member = snap.products.find((p: any) => p.sku === 'creator');
    assert.ok(member.checkout_entry?.entry_token);
    assert.equal(snap.cashier_enabled, true);
    const quote = checkout.quote('u1', {
      contract_version: '1.2',
      intent: {
        intent_type: 'product_sku',
        sku: 'creator',
        entry_token: member.checkout_entry.entry_token,
      },
      idempotency_key: key(),
    });
    assert.equal(quote.entry_source, 'billing_membership');
  });

  console.log(`\ncheckout.spec: ${passed} passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
