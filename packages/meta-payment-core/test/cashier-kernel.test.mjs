// meta-payment-core 收银台内核单测（契约 1.2）：mock gate / 渠道可用性 /
// entry_token 派生 / 流水口径 / 事件 v1.2 与历史归一化 / 渠道透传核对
// 运行：pnpm --filter meta-payment-core test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertChannelPassthrough,
  buildLedgerEntry,
  buildPaymentEventV12,
  deriveEntrySource,
  evaluateMockGate,
  evaluateRealChannelGate,
  generateEntryToken,
  hashEntryToken,
  isProductionEnv,
  normalizeCashierCheckout,
  normalizePaymentEvent,
  summarizeLedger,
  verifyTokenHash,
} from '../dist/index.js';

test('模拟支付 gate：非生产+双开关才可用，生产强制关、不依赖真实总开关', () => {
  assert.equal(
    evaluateMockGate({ cashier_enabled: true, payment_mock_enabled: true, is_production: false }).available,
    true,
  );
  assert.equal(
    evaluateMockGate({ cashier_enabled: true, payment_mock_enabled: true, is_production: true }).available,
    false,
  );
  assert.match(
    evaluateMockGate({ cashier_enabled: true, payment_mock_enabled: false, is_production: false }).unavailable_reason,
    /模拟支付未开启/,
  );
  assert.equal(
    evaluateMockGate({ cashier_enabled: false, payment_mock_enabled: true, is_production: false }).available,
    false,
  );
  assert.equal(isProductionEnv('production'), true);
  assert.equal(isProductionEnv('development'), false);
  assert.equal(isProductionEnv(undefined), false);
  assert.equal(isProductionEnv('weird-env'), true);
});

test('真实渠道可用性：任一条件不满足明示原因不假下单；旧结算值归一化', () => {
  const ok = {
    cashier_enabled: true,
    payment_enabled: true,
    channel_enabled: true,
    merchant_configured: true,
    checkout_supported: true,
  };
  assert.equal(evaluateRealChannelGate(ok).available, true);
  assert.match(evaluateRealChannelGate({ ...ok, payment_enabled: false }).unavailable_reason, /真实支付/);
  assert.match(evaluateRealChannelGate({ ...ok, merchant_configured: false }).unavailable_reason, /商户参数/);
  assert.match(
    evaluateRealChannelGate({ ...ok, block_reason: '微信支付尚未开通' }).unavailable_reason,
    /尚未开通/,
  );
  assert.deepEqual(normalizeCashierCheckout('wechat', 'native'), {
    checkout_kind: 'wechat_native',
    presentation: 'qr_code',
  });
  assert.deepEqual(normalizeCashierCheckout('alipay', 'precreate'), {
    checkout_kind: 'alipay_face_to_face',
    presentation: 'qr_code',
  });
  assert.deepEqual(normalizeCashierCheckout('alipay', 'page'), {
    checkout_kind: 'alipay_page',
    presentation: 'redirect',
  });
  assert.deepEqual(normalizeCashierCheckout('mock', ''), {
    checkout_kind: 'mock',
    presentation: 'mock',
  });
});

test('entry_token：只存哈希，派生失败记 unknown 不阻断、伪造类带审计原因', () => {
  const token = generateEntryToken('a'.repeat(48));
  assert.match(token, /^et_/);
  const record = {
    token_hash: hashEntryToken(token),
    app_code: 'metadream',
    entry_source: 'billing_points',
    intent_type: 'product_sku',
    subject_type: 'sku',
    subject_id: 'credits100',
    user_id: 'u1',
    guest_id: null,
    expires_at: '2026-12-26T09:00:00.000Z',
  };
  const input = {
    app_code: 'metadream',
    intent_type: 'product_sku',
    subject_type: 'sku',
    subject_id: 'credits100',
    user_id: 'u1',
    now: new Date('2026-12-26T08:00:00.000Z'),
  };
  assert.deepEqual(deriveEntrySource(record, input), {
    entry_source: 'billing_points',
    audit_reason: null,
  });
  assert.deepEqual(deriveEntrySource(null, input), {
    entry_source: 'unknown',
    audit_reason: null,
  });
  assert.equal(
    deriveEntrySource(record, { ...input, subject_id: 'other' }).audit_reason,
    'entry_token_subject_mismatch',
  );
  assert.equal(
    deriveEntrySource(record, { ...input, app_code: 'gateway' }).entry_source,
    'unknown',
  );
  assert.equal(
    deriveEntrySource(record, { ...input, user_id: 'u2' }).audit_reason,
    'entry_token_user_mismatch',
  );
  assert.deepEqual(
    deriveEntrySource(record, { ...input, now: new Date('2026-12-26T10:00:00.000Z') }),
    { entry_source: 'unknown', audit_reason: null },
  );
  assert.equal(verifyTokenHash(token, record.token_hash), true);
  assert.equal(verifyTokenHash('et_forged', record.token_hash), false);
});

test('流水账本：方向映射、非资金金额归零、mock 不计收入、汇总从流水派生', () => {
  const base = {
    app_code: 'metadream',
    biz_order_no: 'MD1',
    payment_no: 'PAYMD1',
    checkout_kind: 'wechat_native',
    presentation: 'qr_code',
    status_before: 'pending',
    status_after: 'paid',
    source: 'callback',
  };
  const paid = buildLedgerEntry({
    ...base,
    ledger_entry_id: 'LE1',
    entry_type: 'payment_paid',
    amount_fen: 2900,
    channel: 'wechat',
    channel_trade_no: 'wx-1',
  });
  assert.equal(paid.direction, 'income');
  assert.equal(paid.income_countable, true);
  const mockPaid = buildLedgerEntry({
    ...base,
    ledger_entry_id: 'LE2',
    entry_type: 'payment_paid',
    amount_fen: 2900,
    channel: 'mock',
    checkout_kind: 'mock',
    presentation: 'mock',
    source: 'mock',
  });
  assert.equal(mockPaid.income_countable, false);
  const created = buildLedgerEntry({
    ...base,
    ledger_entry_id: 'LE3',
    entry_type: 'payment_created',
    amount_fen: 2900,
    channel: 'wechat',
    status_after: 'pending',
  });
  assert.equal(created.amount_fen, 0);
  assert.throws(
    () => buildLedgerEntry({ ...base, ledger_entry_id: 'LE4', entry_type: 'reversal', amount_fen: 1, channel: 'wechat' }),
    /reversal/,
  );
  const summary = summarizeLedger([paid, mockPaid, created]);
  assert.deepEqual(summary, {
    income_fen: 2900,
    refund_fen: 0,
    fee_fen: 0,
    paid_count: 1,
    refund_count: 0,
  });
});

test('事件 v1.2 全下划线、历史驼峰归一化、透传只认 payment_no', () => {
  const event = buildPaymentEventV12({
    event_id: 'evt_1',
    event_type: 'payment.paid',
    app_code: 'official',
    biz_order_no: 'OF1',
    payment_no: 'PAYOF1',
    intent_type: 'paid_collection',
    entry_source: 'paid_wall_collection',
    channel: 'wechat',
    checkout_kind: 'wechat_native',
    presentation: 'qr_code',
    channel_trade_no: 'wx-9',
    amount_fen: 19900,
    paid_amount_fen: 19900,
    paid_at: '2026-12-26T08:01:00.000Z',
    occurred_at: '2026-12-26T08:01:01.000Z',
  });
  assert.equal(event.contract_version, '1.2');
  assert.equal(event.currency, 'CNY');
  for (const key of Object.keys(event)) assert.match(key, /^[a-z][a-z0-9_]*$/);

  const legacy = normalizePaymentEvent({
    eventId: 'evt_old',
    type: 'payment.paid',
    appCode: 'metadream',
    bizOrderNo: 'MD1',
    paymentNo: 'PAYMD1',
    channel: 'alipay',
    amountFen: 1000,
    occurredAt: '2026-12-26T08:01:01.000Z',
  });
  assert.equal(legacy.biz_order_no, 'MD1');
  assert.equal(legacy.amount_fen, 1000);
  assert.equal(legacy.entry_source, 'unknown');

  assert.doesNotThrow(() => assertChannelPassthrough('PAYMD1', 'PAYMD1'));
  assert.doesNotThrow(() => assertChannelPassthrough('', 'PAYMD1'));
  assert.throws(() => assertChannelPassthrough('billing_points', 'PAYMD1'), /不一致/);
});
