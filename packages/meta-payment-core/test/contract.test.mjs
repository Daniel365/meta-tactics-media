// meta-payment-core 契约单测（PAY0）：签名验签 / 金额校验 / 订单号前缀 / 事件 payload / 幂等键 / pay_ DDL
// 运行：pnpm --filter meta-payment-core test（先 tsc 构建 dist，再 node --test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  APP_REGISTRY,
  MetaPaymentCore,
  PAY_SCHEMA_SQL,
  PAY_TABLE_NAMES,
  WechatAdapter,
  AlipayAdapter,
  assertAmountFen,
  assertBizOrderNo,
  assertEventAmountMatches,
  bizOrderNoAppCode,
  buildIdempotencyKey,
  buildPaymentEvent,
  fenToYuan,
  generatePaymentNo,
  normalizePemKey,
  orderPrefixFor,
  sanitizePayload,
  signPaymentEvent,
  signPaymentEventPayload,
  staticConfigGetter,
  validateCreatePaymentRequest,
  verifyPaymentEventHeaders,
  verifyPaymentEventSignature,
  yuanToFen,
} from '../dist/index.js';

test('app_code 注册表：三项目前缀 MD/GW/OF，未注册拒绝', () => {
  assert.equal(orderPrefixFor('metadream'), 'MD');
  assert.equal(orderPrefixFor('gateway'), 'GW');
  assert.equal(orderPrefixFor('official'), 'OF');
  assert.deepEqual(Object.keys(APP_REGISTRY).sort(), ['gateway', 'metadream', 'official']);
  assert.throws(() => orderPrefixFor('unknown-app'), /未注册的 app_code/);
});

test('订单号前缀校验与反推 app_code', () => {
  assert.doesNotThrow(() => assertBizOrderNo('metadream', 'MD20261225113000ABCD'));
  assert.throws(() => assertBizOrderNo('metadream', 'GW20261225113000ABCD'), /前缀 MD/);
  assert.throws(() => assertBizOrderNo('official', 'OF'), /前缀 OF/);
  assert.equal(bizOrderNoAppCode('GW123'), 'gateway');
  assert.equal(bizOrderNoAppCode('OF123'), 'official');
  assert.equal(bizOrderNoAppCode('XX123'), null);
});

test('金额校验：只许正整数分', () => {
  assert.doesNotThrow(() => assertAmountFen(1));
  assert.doesNotThrow(() => assertAmountFen(19900));
  for (const bad of [0, -1, 1.5, NaN, '100', undefined]) {
    assert.throws(() => assertAmountFen(bad), /正整数/);
  }
  // 支付宝元/分换算走字符串解析防浮点
  assert.equal(yuanToFen('0.01'), 1);
  assert.equal(yuanToFen('10.5'), 1050);
  assert.equal(fenToYuan(1050), '10.50');
  assert.throws(() => yuanToFen('1.005'), /金额格式非法/);
});

test('幂等键规则：biz_order_no + channel + attempt', () => {
  assert.equal(buildIdempotencyKey('MD123', 'wechat'), 'MD123:wechat:1');
  assert.equal(buildIdempotencyKey('MD123', 'alipay', 3), 'MD123:alipay:3');
  assert.throws(() => buildIdempotencyKey('MD123', 'wechat', 0), /正整数/);
  assert.throws(() => buildIdempotencyKey('MD123', 'mock'), /未知支付渠道/);
});

test('payment_no 生成带项目前缀且可注入熵', () => {
  const no = generatePaymentNo('gateway', 'ab12cd', new Date(2026, 11, 25, 11, 30, 0));
  assert.equal(no, 'PAYGW20261225113000AB12CD');
});

test('事件 payload：paid/refunded 构造与校验', () => {
  const paid = buildPaymentEvent({
    type: 'payment.paid', appCode: 'metadream', bizOrderNo: 'MD123',
    paymentNo: 'PAYMD1', channel: 'wechat', channelTradeNo: 'wx-1',
    amountFen: 19900, paidAt: '2026-12-25T11:30:00+08:00',
  });
  assert.equal(paid.type, 'payment.paid');
  assert.ok(paid.eventId.length >= 16);
  assert.equal(paid.amountFen, 19900);

  const refunded = buildPaymentEvent({
    type: 'payment.refunded', appCode: 'official', bizOrderNo: 'OF9',
    channel: 'alipay', amountFen: 9900, refundNo: 'RF1', refundAmountFen: 9900,
  });
  assert.equal(refunded.refundNo, 'RF1');
  assert.throws(
    () => buildPaymentEvent({
      type: 'payment.refunded', appCode: 'official', bizOrderNo: 'OF9',
      channel: 'alipay', amountFen: 9900,
    }),
    /缺 refundNo/,
  );
  assert.throws(
    () => buildPaymentEvent({
      type: 'payment.paid', appCode: 'metadream', bizOrderNo: 'MD1',
      channel: 'wechat', amountFen: 0,
    }),
    /正整数/,
  );
});

test('事件金额与订单快照核对：不一致拒绝履约', () => {
  const ev = buildPaymentEvent({
    type: 'payment.paid', appCode: 'metadream', bizOrderNo: 'MD123',
    channel: 'wechat', amountFen: 19900,
  });
  assert.doesNotThrow(() => assertEventAmountMatches(ev, 19900));
  assert.throws(() => assertEventAmountMatches(ev, 9900), /拒绝履约/);
});

test('事件签名：HMAC-SHA256(timestamp.body) 签验、篡改与过期拒绝', () => {
  const secret = 'test-secret-not-a-merchant-key';
  const payload = buildPaymentEvent({
    type: 'payment.paid', appCode: 'gateway', bizOrderNo: 'GW777',
    paymentNo: 'PAYGW1', channel: 'alipay', amountFen: 5000,
  });
  const ts = 1797020000;
  const { body, signature, headers } = signPaymentEventPayload(secret, payload, ts);
  // 与手工 HMAC 比对，锁定签名串格式 timestamp + '.' + body
  const manual = createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex');
  assert.equal(signature, `sha256=${manual}`);
  assert.equal(headers['X-Meta-Pay-Signature'], signature);

  assert.equal(verifyPaymentEventSignature(secret, ts, body, signature, { nowSec: ts + 60 }), true);
  assert.equal(verifyPaymentEventHeaders(secret, headers, body, { nowSec: ts }), true);
  // 篡改 body / 错 secret / 过期 / 坏格式一律拒绝
  assert.equal(verifyPaymentEventSignature(secret, ts, body.replace('5000', '1'), signature, { nowSec: ts }), false);
  assert.equal(verifyPaymentEventSignature('wrong', ts, body, signature, { nowSec: ts }), false);
  assert.equal(verifyPaymentEventSignature(secret, ts, body, signature, { nowSec: ts + 301 }), false);
  assert.equal(verifyPaymentEventSignature(secret, ts, body, 'zz', { nowSec: ts }), false);
  assert.equal(signPaymentEvent(secret, ts, body), signature);
  // 历史裸 hex 签名兼容一版
  assert.equal(verifyPaymentEventSignature(secret, ts, body, manual, { nowSec: ts }), true);
});

test('createPayment 请求校验：前缀/金额/幂等键', () => {
  const ok = {
    appCode: 'metadream', bizOrderNo: 'MD123', channel: 'wechat',
    amountFen: 100, subject: '会员月卡', idempotencyKey: 'MD123:wechat:1',
  };
  assert.doesNotThrow(() => validateCreatePaymentRequest(ok));
  assert.throws(() => validateCreatePaymentRequest({ ...ok, bizOrderNo: 'GW123', idempotencyKey: 'GW123:wechat:1' }), /前缀 MD/);
  assert.throws(() => validateCreatePaymentRequest({ ...ok, amountFen: 10.5 }), /正整数/);
  assert.throws(() => validateCreatePaymentRequest({ ...ok, idempotencyKey: 'MD123:alipay:1' }), /idempotency_key/);
  assert.throws(() => validateCreatePaymentRequest({ ...ok, appCode: 'nope' }), /app_code/);
});

test('pay_ 表 DDL：契约表齐全、幂等、渠道按 app_code 隔离、流水/entry 上下文', () => {
  for (const name of PAY_TABLE_NAMES) {
    assert.match(PAY_SCHEMA_SQL, new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(`));
  }
  assert.match(PAY_SCHEMA_SQL, /UNIQUE \(app_code, channel, merchant_ref\)/);
  assert.match(PAY_SCHEMA_SQL, /idempotency_key\s+TEXT NOT NULL UNIQUE/);
  assert.match(PAY_SCHEMA_SQL, /uq_pay_payments_channel_trade/);
  assert.match(PAY_SCHEMA_SQL, /pay_ledger_entries/);
  assert.match(PAY_SCHEMA_SQL, /uq_pay_ledger_paid_once/);
  assert.match(PAY_SCHEMA_SQL, /checkout_entry_contexts/);
});

test('未配置渠道：isConfigured=false，内核不假下单', async () => {
  const empty = staticConfigGetter({});
  const wechat = new WechatAdapter(empty);
  const alipay = new AlipayAdapter(empty);
  assert.equal(wechat.isConfigured(), false);
  assert.equal(alipay.isConfigured(), false);
  const core = new MetaPaymentCore({ adapters: { wechat, alipay } });
  assert.deepEqual(core.configuredChannels(), []);
  await assert.rejects(
    core.createPayment({
      appCode: 'metadream', bizOrderNo: 'MD123', channel: 'wechat',
      amountFen: 100, subject: '会员月卡', idempotencyKey: 'MD123:wechat:1',
    }),
    /未配置商户参数，不下单/,
  );
  await assert.rejects(core.queryPayment({ paymentNo: 'PAYMD404' }), /无法解析 payment_no/);
});

test('sanitizePayload 脱敏与 normalizePemKey 规整', () => {
  const out = sanitizePayload({ sign: 'abc', nested: { api_key: 'xyz', ok: 1 } });
  assert.match(out, /"\*\*\*"/);
  assert.doesNotMatch(out, /abc|xyz/);
  assert.match(normalizePemKey('QUJD', 'PRIVATE KEY'), /-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----/);
});
