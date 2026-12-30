# plugin-core（管理端宿主适配，插件中心规范 P0）

管理员独立插件中心（3102 `/plugin-center`）的规范层组件与模型派生，
依据《元弈梦媒-插件中心规范规划》§2–§5、§10、§13.6，
与用户端 `apps/web/app/components/plugin-core/` 同规范、同形态。

## 边界

- **规范逻辑只用共享包**：状态机四徽标、价格类型标识（免费/积分/会员）
  的派生来自 `meta-plugin-core`（`derivePriceTypes` / `normalizePricing`，
  与后端 decorate 同一份），管理端不另抄状态机/定价判断。
- **本目录 = 管理端宿主适配**：`model.ts` 把后端 decorate 字段拼成 view
  并叠加管理员本人 probe 信号；徽标/授权组/配置表单/详情五层骨架
  用管理端 Card/Input/Select/Switch 等宿主组件渲染（用户端用 Panel，
  是唯一宿主差异）。抽 `meta-plugin-core` Vue 包时本目录与用户端
  plugin-core 合并为一份，字段渲染不再两处维护。
- **宿主数据与动作留在页面**：`pages/plugin-center.vue` 负责
  `/admin/plugin-center*` 接口、引擎清单积木、记录拉取；
  owner 由后端按管理员登录态推导（`owner_type='admin'`），
  前端不传 owner、不绑定用户账号，管理端不管用户插件。

## 硬规则

- 配置只在插件详情（本页展开的五层详情）一处改；列表只有状态徽标 +
  价格标识 + 主操作，其他页面只展示结果或跳转。
- 状态只有四态：未安装 / 未启用 / 未就绪（带下一步）/ 就绪。
- 价格标识三处统一：免费绿 / 积分强调 / 会员金，双通道双标识，
  由 pricing 派生。
- 保存语义两种：授权/启停开关拨动即时生效；配置表单未保存标记 +
  保存按钮，服务端按 config_schema 再校验。
- 知识连接器只进用户插件中心，管理员中心不展示（后端既有过滤口径）；
  运维插件（surface=admin）在 `/plugins`，不混进我的插件。
