# 会员套餐 / 积分充值展示重构 + 权益动态化方案

> 任务来源：用户 2026-12-22 要求「会员套餐优化成市面上 AI 订阅那种清晰展现权益的方式，购买积分也是；查清权益是否动态，不是动态的怎么做成动态的，避免后期多处维护；写 md 文档然后执行」。
> 工作区：`apps/web/app/pages/billing.vue`、`apps/api/src/billing/billing.service.ts`、`apps/api/src/admin/admin-console.service.ts`。

## 1. 现状诊断：哪些是动态的，哪些是写死的

取证来自本地库 `apps/api/data/app.db` + 源码 grep（子代理复核中，结论以本节为准）。

| 内容 | 现在存在哪 | 是否动态 | 谁在维护 |
| --- | --- | --- | --- |
| 套餐名 / 价格 / 到账积分 / 天数 | `products` 表（5 行）→ `GET /billing` 的 `products[]` | ✅ 动态，后台 `/admin/products` 可改，前端已消费 | 后台 |
| `badge` / `highlight` / `original_amount_fen` / `description` | 同一张 `products` 表 | ⚠️ 字段存在、后台可改，但 `GET /billing` 只下发 `badge`/`highlight`；`description`/划线价前端没用 | 后台（半通） |
| **套餐权益文案（perks）** | `apps/web/app/pages/billing.vue:237-272` 的 `PERKS` 常量，按 sku 映射 | ❌ **硬编码**，改一条前端发版 | 前端 |
| 会员/积分卡片的 tag（"日常主力"/"高频首选·推荐"） | 同一个 `PERKS` 常量 | ❌ **硬编码**，且和后台 `products.badge` 字段重复、值还不一致 | 前端 + 后台（双写） |
| 计费标准（dynamicRules / priceGroups） | `billing.vue:278-316` 常量，数字 `2/4/5/8` 全写死 | ❌ **硬编码**，后台改价前台不跟 | 前端 |
| 权益模板（10 条） | `benefit_templates` 表 + `product_benefits` 16 条绑定 | ✅ 动态、后台 `/admin/benefits` 可发布版本 | 后台 |
| 功能单价（11 条） | `feature_prices` 表，`GET /billing` 已下发 `feature_prices` | ✅ 动态、后台改价即时生效 | 后台 |

**结论**：用户担心的"后期多处维护"已经发生——同一条权益同时活在 `PERKS`（前台展示）和 `benefit_templates`/`product_benefits`（后台权益引擎）两处，且前者不消费后者。改一条会员权益要改 2~3 处：前台 `PERKS` 文案、后台权益模板（为了实际生效）、可能还有计费说明文案。

## 2. 目标

1. **展示层**：会员套餐和积分充值卡改成 AI 订阅式——价格锚点、权益 checklist（带勾选符）、推荐档突出、信息密度可控；两档会员并列，三档积分并列，视觉语言统一但语义不混（"订阅" vs "一次性"）。遵循 impeccable craft-floor：无 eyebrow、无 01/02 编号、无同构卡片堆叠、图标用统一 SVG 而非 emoji、无渐变文字。
2. **数据层**：权益展示文案收口到后端单一数据源——`benefit_templates` + `product_benefits` 的绑定关系，由后端派生出可展示文案下发；前端删掉 `PERKS`，只做渲染。后台改一次，前台立即生效。
3. **计费标准 tab**：数字从 `GET /billing` 已下发的 `feature_prices` 取，避免"后台改价、前台说明还是旧数字"。

## 3. 接口契约（后端 → 前端）

`GET /billing` 的 `products[]` 每项增加：

```ts
{
  sku: string; kind: 'membership' | 'credits'; label: string;
  amount: number; credits: number; days: number;
  badge: string; highlight: boolean;
  original_amount: number | null;   // 划线价，分
  description: string;              // 后台商品描述
  benefits: Array<{
    code: string;
    name: string;          // 后台权益模板名（如「会员写稿价」）
    type: string;          // discount | credits_grant | priority | quota | feature_access
    value_kind: string;
    display_text: string;  // 后端据 config 生成的人读文案，如「写稿 2 积分/篇」
    sort_order: number;
  }>;
}
```

`benefits` 来源：`product_benefits JOIN benefit_templates`，按 `pb.sort_order` 排，仅 `enabled=1`。
`display_text` 由后端 `benefitDisplayText(name, type, value_kind, config)` 生成，覆盖现有 5 类 value_kind：
- `fixed_price` → `{feature_key 中文名} {price} 积分/{unit}`（查 `feature_prices.label/unit`）
- `credits` → `赠送 {n} 积分`
- `level` → `排队优先级：{level}`
- `daily_quota` / `monthly_quota` → `{feature_key 中文名} {n} {unit}/{周期}`
- `full_library` → `{feature_key 中文名}全库可用`

**兜底**：后端没有绑定权益时（新商品/未配置），`benefits` 返回空数组，前端按 sku 用一组保守文案兜底（只保底，不参与正常维护）。

## 4. 前端卡片信息架构

### 会员套餐（2 档并列）

```
[档位名]                    [推荐徽标]
¥89  / 30天        ~~¥110~~  ← 划线价，仅在后台配了原价时
到账 1,100 积分             ← 价格锚点下的一行利益点
─────────────────
✓ 写稿 2 积分/篇            ← 权益 checklist，来自 benefits[].display_text
✓ 数字人 15 积分/条
✓ 优先排队
✓ 数字人/音色全库
─────────────────
[立即开通会员]
```

### 积分充值（3 档并列）

```
[档位名]                    [加赠徽标]
¥99  单次充值
到账 1,200 积分             ← 价格锚点
≈ ¥0.82 / 10 积分           ← 单价锚点，由 amount/credits 算出
─────────────────
✓ 积分长期有效
✓ 可与会员权益叠加
✓ 平台失败自动退分
─────────────────
[立即充值]
```

差异：会员卡强调「周期 + 到账 + 权益清单」，积分卡强调「到账 + 单价 + 长期有效」。推荐档用 `highlight` 字段（后端），普通档不抢色。

## 5. 实施步骤

1. 后端 `apps/api/src/billing/billing.service.ts`：新增 `productBenefits(sku)` 私有方法 + `benefitDisplayText()`，在 `GET /billing` 的 products map 里下发 `benefits`/`original_amount`/`description`。
2. 前端 `apps/web/app/pages/billing.vue`：删 `PERKS` 常量与 `decorate` 的硬编码映射，`memberProducts`/`creditProducts` 直接按 `kind` 过滤并消费 `p.benefits`/`p.credit_perks`/`p.description`/`p.original_amount`；按上一节信息架构重写两个 tab 的卡片模板（外层用普通 `section` 标题、定价卡是唯一卡片层，避免嵌套卡片）；`prices` tab 的规则接顶层 `display_rules`、单价表接 `feature_prices`（过滤 `show_in_table/enabled`、按 `sort_order` 排序）；会员写稿单价接 `member_prices.writing`。
3. 验证：ego-browser 实测 4 tab、卡片权益渲染、后台改一条权益→前台刷新可见；`impeccable detect --json --changed` 返回 `[]`（已通过）。

## 6. 不做的事

- 不改后台权益模板的编辑 UI（已有 `/admin/benefits` 完整能力，本次只打通下发链路）。
- 不改支付/收银台弹窗逻辑（本轮重构只动展示与数据链路）。
- 不提交 git（工作区有大量他人未提交改动）。
