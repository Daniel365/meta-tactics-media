# 元弈梦媒 · 后台管理（apps/admin）

独立的 Nuxt 4 前端应用（`@metadream/admin`），与前台 `apps/web` 分开部署；
仓库根 `pnpm-workspace.yaml` 的 `apps/*` 已自动包含本应用。

- 端口：**3102**（前台 3100、后端 API 3101）
- 接口：全部走同源 `/api/admin/*`，由 Nuxt 代理（nitro devProxy + routeRules）转发到 `http://localhost:3101`，管理员 cookie `metadream_admin_sid` 同源下发
- UI：Tailwind CSS v4 + 自研 shadcn/ui 风格组件（`app/components/ui/`：Button / Card / Table / Input / Badge / Dialog 等，基于 class-variance-authority + clsx + tailwind-merge，图标 lucide-vue-next）

## 启动

在仓库根目录执行（首次需要安装依赖）：

```bash
pnpm install
pnpm --filter @metadream/admin dev
```

然后访问 <http://127.0.0.1:3102>。

生产构建：

```bash
pnpm --filter @metadream/admin build
pnpm --filter @metadream/admin start
```

> 前置条件：后端 API 已在 3101 启动，否则登录与各页面会报「无法连接后端服务」。

## 登录账号（重要）

- 后台是**管理员账号**，与前台邮箱注册账号是**两套独立账号**，不能用前台邮箱登录后台。
- 首次部署的种子管理员：用户名 `admin`，初始密码 `admin123456`，**首次登录强制改密**，改完才能进入后台。
  （若后端设置了环境变量 `ADMIN_INITIAL_PASSWORD`，则以该密码为准且不强制改密。）
- 角色：`super_admin` 超级管理员 / `operator` 运营 / `finance` 财务，侧边栏按 `auth/me` 返回的 menus 渲染（无权限不显示）；后端未种页面菜单时按 permissions 兜底生成。

## 页面与接口

| 页面 | 路由 | 主要接口（均在 `/api/admin` 下） |
| --- | --- | --- |
| 登录 | `/login` | `POST auth/login` |
| 改密 | `/change-password` | `POST auth/password` |
| 概览看板 | `/` | `GET dashboard` |
| 用户管理 | `/users` | `GET users`、`GET users/:id`、`POST users/:id/status`、`POST users/:id/credits`、`POST users/:id/membership` |
| 商品套餐 | `/products` | `GET/POST products`、`PUT products/:sku`、`POST products/:sku/toggle`、`PUT products/:sku/benefits` |
| 权益模板 | `/benefits` | `GET/POST benefits`、`PUT benefits/:id`、`POST benefits/:id/publish`、`GET benefits/:id/versions`、`POST benefits/:id/rollback` |
| 功能定价 | `/feature-prices` | `GET feature-prices`、`PUT feature-prices/:key` |
| 订单管理 | `/orders` | `GET orders`、`GET orders/:id`、`POST orders/:id/refund`、`POST orders/:id/close` |
| 积分账本 | `/ledger` | `GET ledger` |
| 邀请分佣 | `/referral` | `GET referral/overview`、`GET referral/commissions`、`GET/POST referral/settlements`、`POST referral/settlements/:id/approve`、`POST referral/settlements/:id/payout`、内嵌 `referral.*` 配置 |
| 支付配置 | `/payment` | `GET configs`（`payment.*`）、`PUT configs/:key`、`POST payment/self-check` |
| 配置中心 | `/configs` | `GET configs`、`PUT configs/:key`、`GET configs/:key/versions`、`POST configs/:key/rollback` |
| 兑换码 | `/coupons` | `GET/POST coupons/batches`、`POST coupons/batches/:id/disable`、`GET coupons` |
| 公告管理 | `/announcements` | `GET/POST announcements`、`PUT/DELETE announcements/:id` |
| 审计日志 | `/audit` | `GET audit-logs` |
| 网关资产 | `/gateway-assets` | `GET gateway-assets`、`POST gateway-assets/sync`、`GET gateway-assets/mappings`、`PUT gateway-assets/mappings/:scene` |
| 用户资产审核 | `/user-assets` | `GET user-assets`、`POST user-assets/:id/review` |

约定：

- 分页统一 `{items, total, page, page_size}`；金额字段 `*_fen` 以分存储、界面以元显示。
- 401 自动跳登录页，403 显示「无权限」；写操作二次确认，调账 / 退款 / 打款 / 改配置必填原因并记审计。
- 敏感配置（商户私钥、APIv3 密钥等）后端脱敏返回，界面只写不回显，留空表示不修改。
- 网关资产指 **meta-tactics-gateway**，网关地址走动态配置 `gateway.base_url`，前端不写死任何地址。
