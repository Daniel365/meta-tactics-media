# meta-plugin-core

元弈插件中心共享规范包（P0 仓内包形态，仿 `meta-payment-core` 打法；规范见
`~/workspace/your_files/meta-plugin-center-spec/元弈梦媒-插件中心规范规划.md` §2–§5/§10/§12.5/§13.6）。

## 分层（§10.1）

- **规范层（本包）**：manifest v1 契约类型、校验（id 命名空间/内置名保留/
  basic≤5/pricing）、状态机四徽标派生（not_installed/not_enabled/not_ready/ready
  + next_action）、价格类型标识派生（free/points/member）、旧 settings 双读映射。
- **宿主层（各项目自留）**：能力注册、执行环境（连接器 handler/本地桥探测/
  扩展检测）、数据存储（安装/授权/配置落哪张表）、权限上下文（owner 是谁）。
  包管「长什么样、按什么规矩」，宿主管「能干什么、数据在哪」。

纯 TS、零运行时依赖、框架无关。语义化版本：主版本=manifest/契约不兼容变更；
次版本=新增字段类型/能力（向后兼容）；补丁=修复。各项目锁精确版本独立升级。

## 用法

```ts
import { validateManifest, derivePluginState, derivePriceTypes } from 'meta-plugin-core';

const { ok, errors } = validateManifest(manifest); // 冒名内置 id/basic 超 5/free 挂会员都会拦
const { state, status_message, next_action } = derivePluginState({ installed, enabled, ready });
const priceTypes = derivePriceTypes(manifest.pricing); // ['free'] | ['points'] | ['member','points'] …
```

## 构建与测试

```bash
pnpm install                              # 首次：建 workspace 链接与 node_modules
pnpm --filter meta-plugin-core build      # tsc -> dist/（含 .d.ts）
pnpm --filter meta-plugin-core test       # 构建 + node --test 单测
```

梦媒 api 的 build 脚本会先用自身 typescript 编译本包并跑单测再编 api，
保证 dist 与契约同步（桥接构建模板只有 build，没有单独 test/install 入口）。
