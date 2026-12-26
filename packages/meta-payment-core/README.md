# meta-payment-core

元弈共享支付内核（方案 C：共享内核 + 统一契约，暂不拆独立服务）。
设计文档：`meta-payment-center-design.md`（PAY0 契约 / PAY1 抽核）。

## 定位

- 内核管「钱的通道」：渠道适配器（微信 Native / 支付宝电脑网站）、签名验签解密、
  查单/关单/退款、统一契约类型、事件 payload 与 HMAC 签名、pay_ 表 DDL。
- 宿主项目管「卖什么、给谁」：业务订单、服务端核价、商品快照、履约
  （梦媒会员/积分、官网 entitlement、网关 API 余额）、退款审核。
- 框架无关：不依赖 Nest，配置经注入的 `PaymentConfigGetter` 读取
  （键名 `payment.wechat.*` / `payment.alipay.*`，宿主后台配置中心维护，
  密钥加密脱敏、不进聊天/env），日志可注入。
- 各项目独立商户主体/独立商户号与 AppID，渠道实例按 `app_code` 隔离。
- 未配置渠道明示不可用原因、不假下单；mock 无真实适配器，gate 口径在内核
  （`cashier-kernel`：非生产 + `payment_mock_enabled`，生产强制关、不计收入/不分佣）。
- 履约只认验签回调/查单的 `payment.paid` 事件，不认支付成功页跳转；
  事件金额必须与订单快照核对后才履约（`assertEventAmountMatches`）。

## 契约要点（src/contract.ts）

- `app_code` 注册表：`metadream`（订单号前缀 MD）/ `gateway`（GW）/ `official`（OF），不许自由文本。
- 统一接口 `PaymentCore`：`createPayment / queryPayment / closePayment / refund / handleChannelNotify`，
  将来抽 `meta-tactics-pay` 独立服务时一一对应 internal API，业务语义不变。
- 金额一律整数分 `amountFen`；幂等键 `biz_order_no:channel:attempt`；
  `payment_no` 由内核生成，与业务订单一对多。
- 事件 `payment.paid / payment.refunded / payment.closed`，投递头
  `X-Meta-Pay-Signature: sha256=<HMAC-SHA256(secret, timestamp + '.' + body) hex>`
  （契约 1.2；验签兼容一版裸 hex），另带 `X-Meta-Pay-Timestamp`，5 分钟时间窗防重放。
- pay_ 表：`pay_channels / pay_payments / pay_refunds / pay_events / pay_reconciliations /
  pay_ledger_entries / checkout_entry_contexts`
  （`PAY_SCHEMA_SQL`，SQLite 方言，IF NOT EXISTS 幂等；过渡期落首个开通项目库，抽服务整表迁移）。

## 统一收银台契约 1.2（src/cashier-kernel.ts）

最小可测纯函数层，三项目同口径：模拟支付 gate、真实渠道可用性判定、
旧结算方式 → `checkout_kind`/`presentation` 归一、entry_token 生成/哈希/派生
`entry_source`（校验失败记 `unknown` 不阻断支付）、`pay_ledger_entries` 流水口径
（只追加、mock 不计收入、reversal 须指向原流水）、`payment.*` 事件 v1.2
全下划线 payload 与历史驼峰归一化、渠道透传核对（attach/passback_params
只放 `payment_no`）。前端类型/状态机/错误码在 `@meta/payment-client`，
宿主适配器实现 quote/confirm/get_order/close_order 四接口。

## 接入（宿主项目）

```ts
import { AlipayAdapter, MetaPaymentCore, WechatAdapter } from 'meta-payment-core';

const getter = {
  getString: (key) => configCenter.getString(key),
  getBool: (key) => configCenter.getBool(key),
};
const core = new MetaPaymentCore({
  adapters: { wechat: new WechatAdapter(getter), alipay: new AlipayAdapter(getter) },
  resolvePayment: (paymentNo) => db.getPaymentByNo(paymentNo), // 查 pay_payments
  onPaymentCreated: (rec) => db.insertPayPayment(rec),          // 落 pay_payments
});
```

宿主仍需自理：建单核价与快照、收银台 UI（只展示已配置渠道）、回调入口路由
（把 rawBody 原始字节透传给 `handleChannelNotify`，微信验签覆盖原始字节）、
事件消费履约（验签→查单→核金额→幂等履约）、退款审核、pay_ 表落库与对账。

## 开发

```bash
pnpm --filter meta-payment-core build   # tsc -> dist/（含 .d.ts）
pnpm --filter meta-payment-core test    # 构建 + node --test 契约单测
```

分发：当前在梦媒仓 pnpm workspace 内（`packages/meta-payment-core`）；
网关/官网接入时按 git 依赖 + tag 引用同一版本，支付逻辑变更三仓同版本升级，
不许悄悄分叉。`dist/` 不进版本库，`prepare` 脚本在安装时自动构建。
