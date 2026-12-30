# plugin-core（规范层，P0 仓内包形态）

插件中心规范层组件与统一模型，依据《元弈梦媒-插件中心规范规划》§2–§5、§10、§13.6。

## 边界（P1 抽 `meta-plugin-core` Vue 包）

- **本目录 = 规范层**：`model.ts`（状态机/价格类型/type/runtime 派生、能力人话翻译）、
  状态徽标、价格标识、授权开关组、config_schema 表单、信任四问、卸载二选一、详情五层骨架。
  只依赖 `~/types/plugin` 契约类型与宿主 UI 基础组件（Button/Dialog/Switch/Panel，
  抽包时改为包内自带或 peer 注入），**不 import 宿主 composable / API / 路由**。
- **宿主适配层留在各项目**：`composables/usePluginHost.ts`（数据拉取、运行时探测信号、
  保存/授权/卸载动作）、`composables/usePluginCenter.ts`（接口层）、知识连接器积木
  （`KnowledgeConnectCenter.vue`）、本地桥积木（`PluginBridgeConfig.vue`）。
  包管「长什么样、按什么规矩」，宿主管「能干什么、数据在哪」。
- P1 抽包时：本目录 + `types/plugin.ts` 中契约类型整体迁入 `meta-plugin-core`，
  语义化版本、各项目锁版本逐个升级（复用 meta-payment-core 打法）；
  梦媒先行，网关 3300 瘦身版与管理员中心跟进，官网有真实需求再接。

## 硬规则

- 配置只在插件详情；列表只有状态徽标 + 价格标识 + 主操作。
- 状态只有四态：未安装 / 未启用 / 未就绪 / 就绪，未就绪必须带下一步。
- 价格标识三处统一：免费绿 / 积分强调 / 会员金，双通道双标识。
- 保存语义两种：授权开关拨动即时生效；表单未保存标记 + 保存按钮。
- 能力内部词不对用户展示，`model.ts` 翻译人话。
