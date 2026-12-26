// @meta/payment-client 单测：状态机 / 错误码 / 幂等 / 查单节奏 / 三项目契约夹具
// 运行：pnpm --filter @meta/payment-client test（先 tsc 构建 dist，再 node --test）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  APP_INTENTS,
  CASHIER_ERRORS,
  CashierError,
  createIdempotencyKey,
  entrySourceLabel,
  formatFen,
  initialCashierMachine,
  isAllowedRedirectUrl,
  isEntrySourceAllowed,
  normalizeOrderStatus,
  parseCashierError,
  parseRecovery,
  pickDefaultChannel,
  pollIntervalMs,
  serializeRecovery,
  transition,
} from '../dist/index.js';

const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'),
);

function assertSnakeKeys(value, path = '$') {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertSnakeKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      assert.match(key, /^[a-z][a-z0-9_]*$/, `${path}.${key} 必须是全下划线`);
      assertSnakeKeys(v, `${path}.${key}`);
    }
  }
}

test('契约夹具：三项目 quote/confirm/get_order/close 字段全下划线、金额整数分、lines 合计', () => {
  assert.equal(fixtures.contract_version, '1.2');
  for (const [app, fx] of Object.entries(fixtures.apps)) {
    assert.ok(APP_INTENTS[app].includes(fx.intent.intent_type), app);
    assertSnakeKeys(fx.quote);
    assertSnakeKeys(fx.confirm);
    assert.equal(fx.quote.app_code, app);
    assert.equal(fx.quote.currency, 'CNY');
    assert.ok(Number.isInteger(fx.quote.amount_fen));
    assert.equal(
      fx.quote.lines.reduce((sum, line) => sum + line.amount_fen, 0),
      fx.quote.amount_fen,
    );
    for (const ch of fx.quote.channels) {
      assert.ok(['wechat', 'alipay', 'mock'].includes(ch.channel));
      assert.ok(['qr_code', 'redirect', 'mock'].includes(ch.presentation));
      if (!ch.available) assert.ok(ch.unavailable_reason, '不可用渠道必须明示原因');
    }
    assert.equal(fx.confirm.status, 'pending');
    assert.ok(fx.confirm.pay_params, 'confirm 必须带 presentation 对应 pay_params');
  }
  assertSnakeKeys(fixtures.close);
  assert.equal(fixtures.close.status, 'closed');
  const paid = fixtures.apps.metadream.order_paid;
  assertSnakeKeys(paid);
  assert.equal(paid.fulfillment_status, 'fulfilled');
  assert.equal(paid.pay_params, null);
});

test('错误码注册表与 parseCashierError：按 code 分支、retryable 口径', () => {
  for (const body of fixtures.errors) {
    const err = parseCashierError({ data: body });
    assert.equal(err.code, body.error.code);
    assert.equal(err.retryable, body.error.retryable);
    assert.equal(err.http, CASHIER_ERRORS[err.code].http);
  }
  assert.equal(parseCashierError({ status: 401 }).code, 'AUTH_REQUIRED');
  assert.equal(parseCashierError(new Error('boom')).code, 'INTERNAL_ERROR');
  const body = new CashierError('CHANNEL_UNAVAILABLE', '微信支付尚未开通', {
    channel: 'wechat',
  }).toBody();
  assert.equal(body.contract_version, '1.2');
  assert.equal(body.error.details.channel, 'wechat');
});

test('状态机：quoting→ready→creating→awaiting→checking→paid', () => {
  const fx = fixtures.apps.metadream;
  let m = transition(initialCashierMachine, { type: 'open' });
  assert.equal(m.state, 'quoting');
  // 重复 open 不叠弹窗
  assert.equal(transition(m, { type: 'open' }).state, 'quoting');
  m = transition(m, { type: 'quote_ok', quote: fx.quote });
  assert.equal(m.state, 'ready');
  m = transition(m, { type: 'confirm_start' });
  assert.equal(m.state, 'creating');
  m = transition(m, { type: 'confirm_ok', confirm: fx.confirm });
  assert.equal(m.state, 'awaiting_payment');
  m = transition(m, { type: 'check_start' });
  assert.equal(m.state, 'checking');
  // paid 但履约中：继续查单，不 resolve 成功
  m = transition(m, {
    type: 'order',
    order: { ...fx.order_paid, fulfillment_status: 'processing' },
  });
  assert.equal(m.state, 'checking');
  assert.equal(m.result, null);
  m = transition(m, { type: 'order', order: fx.order_paid });
  assert.equal(m.state, 'paid');
  assert.equal(m.result.status, 'paid');
  assert.equal(m.result.biz_order_no, fx.order_paid.biz_order_no);
  assert.equal(m.result.channel, 'mock');
});

test('状态机：ready 关闭零残留、awaiting 关闭保留订单、expired/unknown/error', () => {
  const fx = fixtures.apps.official;
  let m = transition(initialCashierMachine, { type: 'open' });
  m = transition(m, { type: 'quote_ok', quote: fx.quote });
  const closedReady = transition(m, { type: 'close_dialog' });
  assert.equal(closedReady.state, 'closed');
  assert.deepEqual(closedReady.result, { status: 'cancelled' });

  m = transition(m, { type: 'confirm_start' });
  m = transition(m, { type: 'confirm_ok', confirm: fx.confirm });
  const closedAwaiting = transition(m, { type: 'close_dialog' });
  assert.equal(closedAwaiting.result.status, 'cancelled');
  assert.equal(closedAwaiting.result.biz_order_no, fx.confirm.biz_order_no);

  const expired = transition(m, {
    type: 'order',
    order: {
      ...fixtures.apps.metadream.order_paid,
      status: 'expired',
      fulfillment_status: 'not_started',
      paid_amount_fen: null,
    },
  });
  assert.equal(expired.state, 'expired');
  assert.equal(expired.result.status, 'expired');

  const unknown = transition(m, { type: 'check_error', message: '查单超时' });
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.result.status, 'unknown');

  const quoteError = transition(
    transition(initialCashierMachine, { type: 'open' }),
    { type: 'quote_error', message: '报价失败' },
  );
  assert.equal(quoteError.state, 'error');
  // 未建单 confirm 失败回 ready 可重选渠道
  const confirmError = transition(
    transition(
      transition(initialCashierMachine, { type: 'open' }),
      { type: 'quote_ok', quote: fx.quote },
    ),
    { type: 'confirm_error', message: '渠道未开通' },
  );
  assert.equal(confirmError.state, 'ready');
});

test('幂等键/查单节奏/恢复存储/渠道选择/redirect 白名单/entry_source', () => {
  assert.match(createIdempotencyKey('confirm', 'abc123'), /^confirm_abc123$/);
  assert.notEqual(createIdempotencyKey('quote'), createIdempotencyKey('quote'));
  assert.equal(pollIntervalMs(0), 3000);
  assert.equal(pollIntervalMs(119999), 3000);
  assert.equal(pollIntervalMs(120000), 10000);

  const raw = serializeRecovery({
    biz_order_no: 'MD1',
    app_code: 'metadream',
    intent_type: 'product_sku',
    saved_at: '2026-12-26T08:00:00.000Z',
  });
  assert.equal(parseRecovery(raw).biz_order_no, 'MD1');
  assert.equal(parseRecovery('not-json'), null);
  assert.doesNotMatch(raw, /entry_token|amount/);

  const channels = fixtures.apps.metadream.quote.channels;
  assert.equal(pickDefaultChannel(channels, 'wechat'), 'mock');
  assert.equal(pickDefaultChannel(channels, 'mock'), 'mock');
  assert.equal(pickDefaultChannel([], null), null);

  assert.equal(isAllowedRedirectUrl('https://openapi.alipay.com/gateway.do?x=1'), true);
  assert.equal(isAllowedRedirectUrl('https://evil.example.com/gateway.do'), false);
  assert.equal(isAllowedRedirectUrl('http://openapi.alipay.com/gateway.do'), false);

  assert.equal(entrySourceLabel('metadream', 'billing_points'), '梦媒·账单页·购买积分');
  assert.equal(entrySourceLabel('metadream', 'unknown'), '未知入口');
  assert.equal(isEntrySourceAllowed('metadream', 'billing_points', 'product_sku'), true);
  assert.equal(isEntrySourceAllowed('metadream', 'billing_points', 'balance_topup'), false);
  assert.equal(isEntrySourceAllowed('gateway', 'unknown', 'balance_topup'), true);

  assert.equal(normalizeOrderStatus('partial_refunded'), 'partially_refunded');
  assert.equal(normalizeOrderStatus('weird'), 'unknown');
  assert.equal(formatFen(19900), '¥199.00');
});
