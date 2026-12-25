# 插件生态与接入规范（最小版）

> 定版（2026-12-23）：插件中心属于用户端生态，管理端不管插件。系统只提供插件生态和接入规范，
> 插件功能由插件自己实现和赋予，用户自己下载安装到本机/浏览器后回连，系统检测连接状态。
> 本地 Agent 桥、浏览器一键发布是 George 创造、由 George / 元弈提供的插件，任何人可安装使用
> （开放安装，不限会员/内部）。所谓「内置」只是提供安装入口/引导，不会给用户安装好。
> 管理端不配置、不上下架、不管控插件。

本文只写当前已实现的口径；未实现的能力（如权限沙箱、插件签名审核、逐用户隔离的接入状态）
明确标注为未实现，不虚构生态能力。

## 1. 角色与边界

| 角色 | 职责 |
| --- | --- |
| 系统（元弈梦媒用户端） | 生态目录、安装入口/引导、接入规范、连接状态检测、功能入口门控 |
| 插件 | 实现并赋予功能（本地引擎调用、浏览器发布执行等），在本机/浏览器运行 |
| 用户 | 自行下载安装/升级/卸载插件本体，授权回连，在插件中心开关自己的接入与配置 |
| 管理端（3102） | 不管插件：无菜单、无配置/上下架/管控页与接口 |

系统不代装、不代升级、不代卸载。旧的服务端代装接口
（`POST /api/plugins/install-github`、`/:id/upgrade`、`/:id/uninstall`、`/rescan`、
`/:id/engines/:engineId/install`）已停用并返回 410 + 自行安装指引；
旧管理端接口 `/api/admin/plugin-center/*` 已移除，菜单与 `plugins:read/write` 权限点已清理
（插件数据表与 config 原样保留兼容，不删用户数据）。

## 2. 生态目录（registry）

- 目录文件：`plugins/registry.json`；可由配置 `system.plugin_registry_url`
  （env `PLUGIN_REGISTRY_URL` 回落）指向远端同名清单，仅允许 github.com /
  raw.githubusercontent.com，拉取失败回退本地目录并明示。
- 条目字段：`id`（必须与 manifest.id 一致）、`name`、`description`、`version`、
  `author`（原署名）、`provider`（提供方，如 `George / 元弈`）、`icon`、`keywords`、
  `capabilities`、`builtin`（提供方插件，仍需用户自行安装）、可选 `repo/ref/path/sha256`。
- 目录接口：`GET /api/plugins/market/search?q=&tag=`，开放读取。
  返回的 `installed` 指 manifest 已接入生态，**不代表**插件本体已装到用户设备；
  本体连接状态必须另行真实检测（见 §5）。

## 3. manifest

插件以 `plugins/<id>/manifest.json` 接入，当前字段：

```jsonc
{
  "id": "local-agent-bridge",        // 唯一 id，与 registry 条目一致
  "name": "本地 Agent 桥",
  "version": "1.0.0",
  "description": "…",
  "author": "元弈梦媒内置",            // 原署名
  "provider": "George / 元弈",        // 提供方
  "icon": "bot",
  "capabilities": ["ai.completion", "local.agent", "offline"],
  "uiSlots": [{ "section": "resources", "label": "本地 Agent 桥", "path": "/plugins/local-agent-bridge", "order": 15, "badge": "插件" }],
  "page": { "title": "…", "description": "…" },
  "settings": [ /* 配置 schema，见 §4 */ ]
}
```

- `capabilities` 是能力声明，用于分组与连接检测判定
  （含 `local.agent` / `offline` / `local.*` / `*bridge*` 视为需要本地回连）。
  **当前只是声明，尚无权限沙箱**；插件不能据此获得宿主权限。
- `uiSlots` 声明功能入口（section: `flow | studio | resources`），宿主在插件中心聚合展示；
  对应插件未连接时，功能入口禁用或在功能页内明示未安装/未连接并引导安装。
- 插件本体不在仓库内：两个提供方插件目录下只有 manifest，
  本地 Agent 桥的本体是用户本机的 codex / opencode 等引擎（及可选桥接进程），
  浏览器一键发布的本体是用户浏览器里的扩展。系统不分发、不代装本体。

## 4. 配置 schema（settings）

- `settings[]` 字段：`key / label / type / default / options / optionsFrom / help /
  placeholder / required / group / min / max / rows / sensitive`。
- `type` 取值：`string | text | number | boolean | select | password | path | url`；
  未知类型降级只读展示。
- `optionsFrom: "installed-engines"` 为动态选项：后端按本机已安装且已启用的引擎解析。
- 保存走 `POST /api/plugins/:id/settings`，后端按 schema 校验，errors 非空不落库。
- 接入开关走 `POST /api/plugins/:id/toggle`，只管本系统接入，不安装/卸载本体。
- 以上接口要求用户登录（metadream_sid），不要求管理员；当前接入状态是单机全局一份，
  逐用户隔离尚未实现。

## 5. 回连与连接状态检测（真实检测，不假装已装）

### 5.1 本地 Agent 桥

- 探测接口：`POST /api/plugins/local-agent-bridge/probe`（兼容 GET），要求用户登录。
- 判定：桥接 HTTP 端点（manifest settings 的 host/port，默认 `127.0.0.1:18472`，
  探 `GET /v1/models`，1.5s 超时）在线，或本机检测到已安装且已启用的引擎可执行文件，
  任一成立即已连接；都无则 `ok:false` 并明示未发现引擎/端点不可达。
- 引擎清单：`GET /api/plugins/:id/engines`（`?refresh=1` 跳过 15s 缓存），
  返回每个候选引擎的已安装/版本/路径/启用状态与自行安装入口（官网下载或安装命令）。
  系统只给入口与命令，用户自行执行安装；引擎启停是用户自己的接入偏好。

### 5.2 浏览器一键发布（扩展）

- 协议：页面 `window.postMessage`，请求 `{ type: 'request', traceId, action, data }`，
  响应 `{ type: 'response', traceId, action, code, message, data }`。
- 检测 action：`MULTIPOST_EXTENSION_CHECK_SERVICE_STATUS`（1.5s 超时）。
  无响应 = 未安装（或刚装未刷新页面）；`code 403` = 已安装但未授权本站点；
  `code 0` = 已连接（带扩展版本）。
- 授权 action：`MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN`，由用户在扩展弹窗点信任。
- 发布 action：`MULTIPOST_EXTENSION_PUBLISH`，扩展在已登录平台发布页自动填写；
  逐平台回执依赖扩展侧 `MULTIPOST_EXTENSION_GET_PUBLISH_RESULTS`，读不到时状态只到「已交给扩展」。
- 安装入口：Chrome/Edge 商店与离线包引导在插件中心/发布页的安装指引弹窗，
  用户自行安装到浏览器，系统不代装。

## 6. 管理端插件（surface=admin，2026-12-23 定版一期）

与用户端插件是两条线：管理插件是管理员自己装、自己开关、只对自己后台生效的
管理辅助（巡检/研判/积分异常），**不是**管控用户插件；3102 不恢复用户插件管控菜单。
三端都做（3102 media-admin / 3302 gateway-admin / 3200 official-admin），令牌与状态不跨端。

- 目录与 manifest：`plugins/admin-registry.json` + `plugins/<id>/manifest.json`，
  与用户端 `registry.json` 分离，用户市场看不到管理插件。
- manifest 增补字段：`surface: "admin"`、`hosts: ["media-admin"]`、
  `permissions: ["ledger:read"]`（能力声明，安装时逐项确认）、
  `slots` 五种扩展点（`menu-page` 菜单页 / `dashboard-card` 看板卡 /
  `row-action:<页>` 行操作 / `batch-action` 批量动作 / `schedule` 定时任务）、
  `writeMode: "propose"`（永不 direct 写业务数据）、
  `actions[]` 每项标注 `risk: low|high` 与 `mode: direct|propose|readonly`。
- 来源：只认自家提供（provider 为 George / 元弈）+ 通过 GitHub 安装
  （owner 白名单，默认 Daniel365，可用 `ADMIN_PLUGIN_GITHUB_OWNERS` 扩充；
  只拉 manifest，sha256 校验，管理员逐项确认权限后才启用，manifest 变更须重新确认）。
  不开放第三方自助上架。宿主不执行任意插件代码：只按已知 id 执行内置动作，
  GitHub 装入的未知插件只有 manifest，动作明示不可运行。
- 风险分级：只读默认；低风险动作可直写（只写运行记录/提议/审计，标注并审计）；
  高风险一律「插件提议 → 管理员确认 → 人工/宿主执行 → 审计」，插件不直接退款/封禁/改配置。
- 密钥不经插件：配置 schema 拒绝 password/sensitive，接口不回密钥明文；
  异常研判发给本地桥的只有聚合计数。
- 首批三插件：运维巡检助手（探活端口/通道/同步状态只读汇总）、
  异常研判助手（接本地桥只读建议，未连接明示并回落规则汇总）、
  积分异常检测（扫账本重复扣/误扣/刷分，退分提议清单，只提议不执行）。
- 接口（3102）：`GET/POST /api/admin/admin-plugins/*`，权限点
  `admin-plugins:read/write`（写默认仅超管）；状态/提议/运行记录存
  `admin_plugin_state/proposals/runs`，全部动作进 `admin_audit_logs`。

## 7. 未实现 / 遗留（如实标注）

- 无插件权限沙箱、签名校验与上架审核流程；capabilities 仅为声明。
- 接入开关/配置/引擎启停为单机全局状态，未做逐用户隔离；多用户部署前需先做隔离。
- 插件本体分发不在系统内：本地引擎与浏览器扩展均由用户从其官方渠道自行安装。
- 第三方插件接入目前靠把 manifest 放进 `plugins/` 目录并登记 registry，
  没有自助提交/审核通道。
