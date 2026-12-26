# @meta/payment-client

元弈三项目统一收银台共享客户端契约（`contract_version = "1.2"`，P0 冻结版）。

- 契约类型：`CashierIntent`（product_sku / balance_topup / paid_collection / paid_post / resume_order）、
  `QuoteResponse / ConfirmResponse / OrderResponse / CloseResponse`，字段全下划线、金额整数分。
- 状态机：`transition(machine, event)` 覆盖 quoting/ready/creating/awaiting_payment/checking/paid/expired/unknown/error/closed；
  `paid` 只由后端查单确认，关弹窗不关单，ready 关闭零残留。
- 错误码注册表 `CASHIER_ERRORS` + `CashierError` / `parseCashierError`，前端按 code 分支不解析 message。
- 幂等键 `createIdempotencyKey`、查单节奏 `pollIntervalMs`（前 2 分钟 3 秒、之后 10 秒）、
  恢复存储 `serializeRecovery/parseRecovery`（只存定位信息）、渠道选择 `pickDefaultChannel`、
  redirect 白名单 `isAllowedRedirectUrl`、entry_source 注册表与中文标签。
- 纯 TS、无框架依赖；宿主 UI（payment-ui 或各项目 CashierDialog/PayButton/CashierHost 薄组件）
  只按后端 `presentation` 分发呈现，适配器实现 `CashierAdapter` 四接口 + ensure_login。
- 按钮只传 intent_type + entry_token + 商品标识，不展示金额/积分；entry_source 后端派生，前端不自报。

```bash
pnpm --filter @meta/payment-client build
pnpm --filter @meta/payment-client test
```

分发沿用 git 依赖 + tag，三仓同版本；契约字段变更同批升级并更新 contract_version。
