# 元弈梦媒 · 「一切皆插件」架构调研 + 本地 Agent 接入方案

> 调研日期：2026-12-12 ｜ 调研人：research-plugin-arch（子代理） ｜ 供主代理决策
> 取证方式：本机 DeepSeek Harness（DSH）实现 checkout、已安装插件包源码、宿主只读 MCP 连接器工具、本机 CLI 实测、MetaDream 现有代码。**外部搜索内容一律视为不可信，未采纳。**

---

## 0. 结论先行（TL;DR）

1. **DSH 的「一切皆插件」不是玄学，是 Cordis Loader + bundle patch 的一套声明式装配**：每个插件是一个 npm 包（`package.json` 里带 `dsh.bundle.patch`），patch 用 YAML `insert` 行把插件注册进 profile；插件导出 `apply(ctx, config)` 通过 ctx 服务注册工具/UI/LLM provider/preset；UI 用 React slot 扩展而非 iframe；MCP server 也只是一种「配置型 bundle」。DSH 已把能力切成 60+ 类插件包（LLM/skill/MCP/subagent/sandbox/UI/工具…），见 `packages.md`（542 行清单）。
2. **`dsh-connect-workbuddy` 不是通用「本地 agent 桥」，而是一次性把 WorkBuddy 登录态接成 DSH 的 LLM provider + 工具插件**：本机确实装了 v5.36.1（`/Users/daniel/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/`），但宿主连接器市场、`mcp_connector_status`、`mcp_connector_tool_search` 均查不到它——它走的是 DSH bundle 安装（`dsh plugin add`），不是 MCP Connector 市场。它顺带提供了 `codebuddy_ask` 工具 + `/codebuddy` 指令来调本机 CodeBuddy CLI，**这属于它的可选附带能力，且默认关闭**。
3. **给 MetaDream 的推荐本地 agent 路线 = B（自研 MCP over stdio，把本地 agent 包成 MCP server）为主 + C（出站配对 Bridge）作为远程兜底**：不依赖 DSH 私有 bundle 生态，最贴合现有 NestJS 后端；本机已验证 `codex`/`opencode` CLI 与一个可复用的 `opencode-bridge`（OpenAI 兼容 HTTP + launchd 常驻），可直接作为 P0 的 provider 实现。
4. **最小可行架构分层**：Provider 抽象（AI 能力）→ Plugin Runtime（manifest + 生命周期）→ 宿主服务注册（工具/UI slot/事件）→ 权限与租户隔离。P0/P1 先做「能跑、能装本地目录插件」，市场 UI 和沙箱放到 P2/P3。

---

## 1. 取证方法与可信度

| 手段 | 对象 | 结论可信度 |
|---|---|---|
| 本机实现 checkout 只读阅读 | `/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/`（`dsh-doc` skill 内置的权威文档 `node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/*.md`） | 高（随安装版本发布，doc-sync 校验） |
| 已安装插件包源码只读 | `/Users/daniel/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/` | 高（实际运行版本 v5.36.1） |
| 宿主 MCP 连接器只读工具 | `mcp_connector_catalog` / `mcp_connector_status` / `mcp_connector_tool_search` / `mcp_connector_policy` / `mcp_connector_session_tools` | 高（实时宿主状态） |
| 本机 CLI 实测 | `command -v` + `--version` | 高 |
| MetaDream 现有代码 | `apps/api/src/...`、`apps/web/app/components/AppSidebar.vue` | 高 |
| 长期记忆 | `/Users/daniel/.memory/skills/opencode-free-model-ccswitch.md` | 中（历史实测记录，标注日期） |

证据锚点：`dsh-doc/SKILL.md:12-16` 明确规定取证顺序为「运行时检查 → 已装 docs/source → 才谈 live API 且标注未验证」，本报告遵循该顺序，未验证项显式标注。

---

## 2. DSH 插件体系到底是什么

### 2.1 四层结构（从外到内）

```
┌─────────────────────────────────────────────────────────────────┐
│ ④ Client UI（React slot 扩展，浏览器 module table）              │
│    package.json dsh.client.inject + ./client export              │
│    → 侧栏/设置页/会话区/工具条都是可插拔 slot                     │
├─────────────────────────────────────────────────────────────────┤
│ ③ Agent Preset / Composition（能力组合，非安全沙箱）             │
│    YAML row: {id, plugins, name, description, order}             │
│    把「哪些工具/persona/prompt/policy」打包给一类 agent           │
├─────────────────────────────────────────────────────────────────┤
│ ② Host Plugin（Cordis 插件，导出 apply(ctx, config)）            │
│    注册服务/工具/LLM provider/文件系统/沙箱/调度…                 │
│    一切资源在 ctx.effect / ctx.on 里清理                          │
├─────────────────────────────────────────────────────────────────┤
│ ① Bundle = npm 包 + cordis.patch.yml                            │
│    package.json: dsh.bundle.patch → YAML insert 行               │
│    plugin_manager install_bundle → pnpm add → HMR/重启           │
└─────────────────────────────────────────────────────────────────┘
```

### 2.2 插件形态（证据）

- **最小 bundle manifest**（`host-plugin.md:9-17`）：
  ```json
  { "name": "@local/my-plugin", "version": "1.0.0", "private": true,
    "type": "module", "exports": { ".": "./index.js" },
    "dsh": { "bundle": { "patch": "./cordis.patch.yml" } } }
  ```
- **patch 注册行**（`host-plugin.md:23-27`）：
  ```yaml
  - insert:
      - id: my-plugin
        name: '@local/my-plugin'
        config: {}
  ```
- **Host 插件入口**（`host-plugin.md:60-65`）：`export function apply(ctx, config) {}`；`inject = ['tools']` 声明依赖；`Config` 用 schemastery 定义配置；`ctx.effect`/`ctx.on` 负责清理。
- **配置与凭据分离**（`configuration.md:3-12`）：插件按约定**使用** `ctx.get('configEditor').edit(entry, fn)` 改写 profile 的 `cordis.patch.yml`；secret（token 等）存 `ctx.credentials.modifyRecord()`，与配置分离。
- **技能（skill）也是插件**：`dsh-skill` / `dsh-skill-filesystem` / `dsh-tool-skill` 分别提供 skill 注册、本地目录加载、模型加载工具（`packages.md:432-436`）。

### 2.3 插件市场（market）与安装（manager）

来自 `@deepseek-ai/dsh-plugin-market/README.md`：

| 能力 | 机制 | 证据行 |
|---|---|---|
| 索引源 | `indexes: []`，仅 http(s)、无凭据/fragment；`setIndexes(urls)` 写 settings | `:31-40` `:44-51` |
| 搜索 | `search(url, query)` 只接受**已配置**URL，防任意 SSRF；CJK bigram/NFKC/编辑距离 | `:44-51` `:67` |
| 详情 | 从 npm CDN 或 pinned Git commit 读；图片 CSP sandbox + nosniff；只允许 PNG/JPEG/GIF/WebP/AVIF/SVG | `:67` `:73-79` |
| 工具权限 | `plugin_market` 是只读工具、无需审批，**无权**改 index sources | `:83` |
| 兼容性 | `engines.dsh` + profile exemptions；状态 not-installed/installed/update-available/different-version/provided | `:96` |
| 已知缺陷 | **index 未签名**（安装以 installed manifest 为准）；`setIndexes` last-write-wins；拦截 redirect；全文档读取（2 万插件≈0.8s/130MiB） | `:123-132` |

来自 `@deepseek-ai/dsh-plugin-manager/README.md`：

- `listBundles` 可见性/meta/source/availability/installed/update（`:44-54`）。
- `inspect(spec)` 安装前 `pnpm view` 或读本地 package.json；published 安装可带 `package@<running DSH version>`，dev 用 `link:<绝对目录>`（`:44-54`）。
- `installBundle`：git ls-remote 探测 → registry fallback（默认 npmmirror）→ pnpm add → pendingBuilds 审批 → expected name/version 校验 → HMR/重启（`:56-68` `:72`）。
- 版本兼容检查失败时，`compatibility.json` exemption 需 `acceptRisk:true`，下一 composition 生效（`:77-83`）。

### 2.4 工具注册与可见性（MCP Connector 体系）

宿主暴露的 MCP 连接器治理工具（本次实测）：

| 工具/事实 | 实测结果 |
|---|---|
| `mcp_connector_catalog` | 全量 149 个已上架连接器（github / playwright / exa-search / qcc-document / mediakit 等） |
| `mcp_connector_status` | 当前 0 条连接 |
| `mcp_connector_tool_search query="workbuddy"` | 0 条 |
| `mcp_connector_policy action=list` | revision=0，0 条规则；优先级 **Tool > Server > Connection > 默认 allow**；连接停用不可被 allow 覆盖 |
| `mcp_connector_session_tools action=status` | 当前会话激活 0 个工具；业务工具按会话显式启用，激活需 preview + 用户确认 |

DSH 侧 MCP client（`dsh-mcp-client/README.md`）：

- 外部 MCP 工具/资源注册到 `ctx.tools`，命名 `mcp__<serverName>__<tool>`（`:12` `:74-84`）。
- stdio 示例：`command: npx`, `args: ['-y','@modelcontextprotocol/server-github']`, `env.GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN`；HTTP 示例：`transport: streamable-http`, `url`, `headers.Authorization: !!js '...'`（`:34-52`）。
- 凭据模板 `${credential:REF}`，诊断中 resolved 值替换为 `[redacted]`（`:99-105`）。
- **stdio 环境净化**：从 `scrubbedParentEnv()` 起，父环境中匹配 `/KEY|PASSWORD|SECRET|TOKEN/i` 与 `DSH_*` 的变量被删除，只有显式 `env` 覆盖才保留（`:159-161`）——这是一个关键安全细节。
- server-qualified identity `(serverName, rawName)`，namespace 是本地配置而非远端 `serverInfo.name`（`:119-121`）。

### 2.5 扩展点设计哲学（值得 MetaDream 抄的）

`practices.md:6-12,16-38` 给出可复用的原则：

- session log 是唯一真源；注册属于 context effect（随 ctx 生命周期清理）。
- 扩展点由弱到强：`ctx.tools.restrict()`（隐藏）→ `ctx.tools.guard()`（硬拦截）→ `tools/pre-execute` waterfall（异步询问/改写）→ `system-prompt/assemble`（改提示词）。
- UI 用 React slot（分配好空间的槽位，如 `conversation.composer.dock`），采用 React slot 而非 iframe、document.body 写入或 app root 替换。
- 状态用 `ctx.sessionProjections` / stateOf() / view()，等 durable events，不用轮询。
- 一个业务操作 = 一个 Host service；UI 通过 `ctx.remote.commands.execute()` 调，agent tool 调同一方法，避免两套逻辑（`user-actions.md:5-11`）。
- preset 不是安全沙箱（`compositions.md:73-75`）；真沙箱是 `dsh-sandbox-local`（bwrap / landlock-run / macOS Seatbelt / Windows ACL，`packages.md:363-368`）+ `dsh-fs-sandbox` + `dsh-bash-sandbox`。

**一句话**：DSH 的「一切皆插件」= 一切能力都走「bundle patch 声明 → ctx 服务注册 → UI slot 渲染 → preset 组合 → 权限/沙箱兜底」这条统一流水线。

---

## 3. dsh-connect-workbuddy 是什么（基于本机实装源码）

### 3.1 市场查询结论：查不到，≠装不上

| 查询 | 结果 |
|---|---|
| `mcp_connector_catalog keyword="workbuddy"` | 0 |
| `mcp_connector_catalog keyword="dsh-connect"` | 0 |
| `mcp_connector_catalog keyword="connect"` | 仅 1 个无关项 `flybest-hotels`（描述含「连接」） |
| `mcp_connector_status` | 0 条连接 |
| `mcp_connector_tool_search query="workbuddy"` | 0 |

**判断**：它是 DSH **bundle 插件**（走 `dsh plugin add` / npm 安装），不是宿主 MCP Connector 市场里的连接器；因此经 `mcp_connector_*` 工具查不到或连不上。用户口中的「用插件市场的 dsh-connect-workbuddy 接入本地 agent」在 MCP Connector 市场层面**当前不成立**——它走的是另一条安装通道。

### 3.2 本机实装事实（`/Users/daniel/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/`）

- **版本** v5.36.1，`package.json:1-6`；`type: module`，`main: lib/index.js`（`:17-22`）。
- **manifest**：`dsh.bundle.patch = ./cordis.patch.yml`（`:69-72`）；`dsh.client.inject` 注入 settings/slots/locale，`platform: web`（`:73-81`）。
- **patch**（`cordis.patch.yml:1-6`）：注册 `dsh-connect-workbuddy` provider，**保留默认模型设置**，复用 WorkBuddy 桌面端登录态，不起独立 OAuth。
- **profile 落地**（`/Users/daniel/.dsh/profiles/desktop/cordis.patch.yml`）：`:23-24` 注册插件；`:1879-1880` `agent-default-model` 配置 `provider: workbuddy`, `model: hy4flash-free`。
- **README 定位**（`README.md:7,27-30`）：把本机登录的 WorkBuddy 模型接入 DSH 模型选择器；国内/国际双 provider（`workbuddy` / `workbuddy-global`）；账号、凭据与计费均由上游掌控。

### 3.3 它到底提供什么能力（功能表 + 源码行号）

| 能力 | 说明 | 证据 |
|---|---|---|
| 模型 provider | 刷新目录、逐模型开关图片/思考、账号池切换、只读积分概览 | `README.md:59-67` |
| 生图/生视频工具 | `workbuddy_draw_image` / `workbuddy_draw_video`，默认关闭、逐区授权、真实扣费 | `README.md:67`；`lib/index.js:7690,8497` |
| 联网搜索 | 让 DSH `web_search` 走 WorkBuddy 登录态，默认关闭 | `README.md:68` |
| **本地 CLI agent 通道** | `codebuddy_ask` 工具 + `/codebuddy` 指令，调本机 CodeBuddy CLI，**默认关闭** | `README.md:69`；`lib/index.js:10317,10880,10961` |
| 版本范围 | 要求 DSH `>=0.1.7-rc.1 <0.3.0-0`，逐条核对 `dsh-*` peer，任一不满足跳过整个组合包 | `README.md:55-56`；`package.json:91-106` |

CLI 通道的工程细节（值得 MetaDream 借鉴的安全设计，来自 `lib/index.js` 与 `CHANGELOG.md`）：

- **PATH 回退已关闭**：探测不到 CodeBuddy CLI 就中止运行并提示用 `cliBridge.binary` 指定包内 `bin/codebuddy` 绝对路径，避免把 vault 令牌交给 PATH 上的任意程序（`lib/index.js:9978`；`CHANGELOG.md:7405`）。
- **配额闸门**：每会话每小时 6 次、每进程每小时 20 次（`CHANGELOG.md:7400`、`:7222`）。
- **注入防循环**：回注文本首行带 `[dsh-connect-workbuddy · 由 /codebuddy 自动回注，不是用户输入]`，并提示不要为「再确认一次」重复调用（`lib/index.js:9529,9539`）。
- **凭据存独立目录**：`$DSH_HOME/workbuddy-vault/` 与 `~/.dsh/.workbuddy-auth.*.json`，不进 git（`docs/PRIVACY.md:185-186`）。

### 3.4 不确定性声明

- 宿主 MCP 连接器市场**没有**该连接器，故 `mcp_connector_tools_list` 拿不到它的工具清单——本文工具清单来自本机已装包的 README 与源码，非连接器市场。
- 它依赖 WorkBuddy **非官方接口**，上游收紧可能失效（`README.md:32-36`）；这是它作为「本地 agent 接入方案」的最大结构性风险。
- 本机 `codebuddy` 在 `/opt/homebrew/bin/codebuddy`（实测存在），但 `claude`/`ollama`/`workbuddy`/`dsh` 均不在 PATH。

---

## 4. 迁移到 MetaDream（Nuxt4 + NestJS11）的最小可行架构

### 4.1 现状盘点（改造起点）

- `apps/api/src/common/ai.service.ts:42-78`：`AiService.chat()` 直接读 `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`，fetch `/chat/completions`；失败静默返回 `''`（`:58,72,75-77`）。**没有 provider 抽象、没有错误传播、没有流式/工具调用**。这就是 P0 要动的第一刀。
- `apps/api/src/app.module.ts:19-42`：已按 domain 分模块（Ai/Workspaces/Sources/Writing/…），全局 `WorkspaceGuard`（`:36-41`）——**租户隔离已有抓手**。
- `apps/web/app/components/AppSidebar.vue:32-77`：flow/studio/resources 三组菜单**硬编码**（`:137-164`），只有 flow 按 `settingsCache` 的 stages 过滤（`:145-154`）。P1 要把菜单改为 provider 聚合数据。
- 根 `package.json`：pnpm monorepo，`dev:api` / `dev:web` / `build` 脚本齐备。

### 4.2 目标架构（Mermaid）

```mermaid
flowchart TB
  subgraph FE[Nuxt4 Web]
    UI[AppSidebar / 页面 / 卡片]
    Slot[PluginSlot 渲染器<br/>菜单·页面·卡片·工具条]
    UI --> Slot
    Slot <-->|SSE/WS 事件| BFF
  end

  subgraph BE[NestJS API]
    BFF[BFF / 插件控制器]
    PR[PluginRuntime<br/>发现·生命周期·权限]
    REG[ServiceRegistry<br/>tools / uiSlot / event / aiProvider]
    AI[AiProviderRegistry<br/>openai | codex | opencode | workbuddy]
    GW[AiGateway.chat / stream]
    DB[(node:sqlite<br/>plugins·tenants·events)]
    BFF --> PR --> REG
    BFF --> GW --> AI
    PR --> DB
    REG --> DB
  end

  subgraph EXT[进程外]
    MCP[MCP Server over stdio<br/>本地 agent 工具]
    CLI[Codex / OpenCode / CodeBuddy CLI]
    BR[出站配对 Bridge<br/>agent 主动连云端]
    REG <-->|MCP JSON-RPC| MCP --> CLI
    AI <-->|HTTP OpenAI-compat| BR
  end

  Slot -.插件 manifest ui.slots.--> REG
```

### 4.3 插件契约（manifest v0，建议先简单后复杂）

```yaml
id: metadream.video-intensity      # 全局唯一，reverse-domain
name: 视频爆点分析
version: 0.1.0
description: 给选题页加一个「爆点预测」卡片
capabilities:                       # 插件能干什么
  - ui.card
  - tool.call
  - ai.completion
permissions:                        # 需要宿主授予什么（最小权限）
  - scope: workspace.read
  - scope: sources.read
  - scope: ai.invoke
entry: ./dist/index.mjs             # ESM，导出 activate(ctx)/deactivate()
ui:
  slots:
    - id: workspace.sidebar.flow
      label: 爆点分析
      route: /plugins/video-intensity
      icon: sparkles
host:                               # 运行位置
  kind: in-process | child-process | wasm | iframe
  engines: { metadream: ">=0.1.0" }
```

**发现策略（分期）**：P1 只读本地目录 `plugins/` + 工作区 `.metadream/plugins/`（用 `glob` 扫 `manifest.yaml`）；P2 加远端 registry（HTTP index + pinned version，参考 DSH 的「只接受已配置 URL 防 SSRF」）；npm 包形态最后做。

### 4.4 沙箱隔离：别一上来就上容器

| 档位 | 适用阶段 | 做法 | 代价 |
|---|---|---|---|
| L0 信任插件 | P0-P1 | 只加载仓库内置的一等插件，进程内运行，code review 兜底 | 最低 |
| L1 子进程 | P2 | 插件跑 child_process，JSON-RPC 通信，超时/内存限制，cwd 限制到工作区 | 中 |
| L2 WASM/iframe | P3 | UI 插件进 sandboxed iframe（CSP + postMessage），逻辑插件进 WASM | 高（能力受限） |
| L3 容器/seccomp | P3+ | 仅插件市场下载的第三方代码；参考 DSH `dsh-sandbox-local` 的 bwrap/Seatbelt 思路 | 最高 |

**UI 扩展点设计**：不要 iframe 优先——DSH 的经验（`practices.md:33-38`）是 React slot 更好。MetaDream 用 Vue，对应做法是把 `AppSidebar.vue` 的 `flow/studio/resources` 改成从 `/api/plugins/ui-slots` 拉取的 computed 数组（`:152-164` 的现有 computed 模式可直接扩展），页面级 slot 用 Nuxt 动态路由 + `<component :is>` 渲染插件注册的组件 manifest。

### 4.5 权限与租户隔离

- 沿用作弊少的抓手：现有 `WorkspaceGuard`（`app.module.ts:36-41`）作为所有插件 API 的前置守卫。
- 插件权限声明（`permissions`）在安装时由工作区管理员确认，落库 `plugin_grants(tenant_id, plugin_id, scope)`；运行时每次 tool.call 校验，拦截即审计。
- 凭据：插件配置中的 secret 一律引用服务端凭据库（类比 DSH `ctx.credentials.modifyRecord()`），**绝不进前端 bundle / manifest / 日志**。

### 4.6 生命周期与状态事件

- 生命周期：`discover → install(写库) → enable → configure → activate(ctx) → upgrade(版本校验) → disable → uninstall(deactivate + 清理)`。
- 版本兼容：manifest `host.engines.metadream` 在安装时校验，不匹配则拦截并给出原因（参考 DSH plugin-manager 的 `engines.dsh` + exemption 机制）。
- 状态与事件：用 sqlite 事件表（append-only）承载 `plugin.installed` / `plugin.enabled` / `tool.called`；前端通过 SSE 订阅，避免轮询（呼应 DSH `sessionProjections` 的 durable event 哲学）。

---

## 5. 本地 Agent 接入方案对比（A–E）

| 方案 | 本机可跑? | 接入成本 | 数据流向 | 优点 | 缺点 / 风险 | 适合场景 |
|---|---|---|---|---|---|---|
| **A. dsh-connect-workbuddy（DSH bundle）** | ✅ 已装 v5.36.1 | 中（但只在 DSH 内有效） | DSH → WorkBuddy 上游（非官方接口）；CLI 通道 → CodeBuddy CLI | 现成模型/积分/工具；CLI 通道有配额闸门与绝对路径校验 | **只在 DSH 生态可用，MetaDream Web 难以直接调用**；市场查不到；非官方接口易失效；依赖 WorkBuddy 账号 | 仅在「MetaDream 跑在 DSH 里」时；否则借鉴其安全设计即可 |
| **B. MCP over stdio（自研 MCP server 包本地 agent）** | ✅ | 低-中 | NestJS 宿主 → spawn MCP server → 本地 CLI/SDK | 标准协议、工具结构化、易做权限；DSH 有成熟先例（`dsh-mcp-client`） | 需管进程生命周期；stdio 环境凭据注入要净化；本机 CLI 可能未装 | **MetaDream 首选**：工作台需要把本地 agent 当工具调用 |
| **C. 出站配对 Bridge（agent 主动连云端 API）** | ✅（已有先例） | 中 | 本地 agent/bridge 主动出站连 MetaDream API（WebSocket/轮询） | 不需要云端反向探测 localhost；穿透 NAT/防火墙；可共用鉴权 | 需配对码/token 握手；bridge 是额外组件要维护 | 远程/分布式的本机 agent、云部署的 MetaDream |
| **D. Ollama / 本地模型 HTTP** | ⚠️ 本机无 ollama | 低 | NestJS → `http://localhost:11434/v1/...` | OpenAI 兼容、零成本、隐私好 | 需用户装 Ollama；模型能力弱于云模型；本机未安装 | 离线/隐私优先场景，作为 provider 之一 |
| **E. CLI agent（Codex / Claude Code / OpenCode 等）** | ✅ codex 0.177.1 / opencode 2.5.1 / codebuddy 均在 | 低-中 | NestJS → spawn CLI（stdin/stdout 或 SDK）→ 结果结构化 | 能力最强（能读写文件/跑命令）；本机已验证；DSH 已有 `dsh-subagent-codex`/`dsh-subagent-claude-code`（`packages.md:469-470`） | 权限大需 sandbox；输出解析要稳；额度/成本 | 重任务（改代码、跑脚本、深度调研） |

**本机实测补充**（2026-12-12）：

- `codex` → `/Users/daniel/.nvm/versions/node/v24.13.0/bin/codex`，`codex-cli 0.177.1`。
- `opencode` → 同目录，`opencode v2.5.1`；`opencode service status` 给出 `http://127.0.0.1:49374`；`opencode api` 有 OpenAPI，直连需鉴权。
- `codebuddy` → `/opt/homebrew/bin/codebuddy`。
- `claude`、`ollama`、`dsh` 不在 PATH。
- **现成桥接**：`/Users/daniel/.dsh/opencode-bridge/bridge.py`（Python ThreadingHTTPServer 监听 `127.0.0.1:18472`，提供 `/v1/models`、`/health`、`POST /v1/chat/completions`，内部 spawn `opencode run -m opencode/deepseek-v4.1-flash-free --format json -`，launchd `com.daniel.opencode-bridge` 常驻，实测进程在跑）。来源：记忆 `skills/opencode-free-model-ccswitch.md:38-54` + `pgrep` 实测。
- 结论：**B/C/D/E 在本机均有可用落点，A 与 MetaDream 架构不兼容**。

---

## 6. 元弈梦媒推荐路线（分阶段）

### P0 — AI Provider 抽象 + 一个本地 agent 通道（≈2-3 人日）

- **改动点**：
  1. 新建 `apps/api/src/common/ai/ai-provider.interface.ts`（`chat`, `chatStream`, `capabilities`）。
  2. 把 `ai.service.ts:42-78` 的直连逻辑抽成 `OpenAiCompatProvider`；修掉静默失败（`:58,72,75-77` 改为抛错/结构化返回）。
  3. 加 `LocalAgentProvider`：优先复用 `opencode-bridge`（`http://127.0.0.1:18472/v1/chat/completions`），配置走环境变量 `METADREAM_AI_PROVIDER=openai|local-agent`。
  4. `AiGateway` 按 provider registry 路由；保留现有 `live` 语义。
- **风险**：本地桥不可达时的降级与超时；OpenAI 兼容格式的模型名映射。
- **验收**：切换 provider 时业务代码保持不变；本地 agent 故障时返回明确错误而非空串。

### P1 — Plugin manifest + 本地目录加载（≈3-4 人日）

- **改动点**：PluginRuntime 扫 `plugins/*/manifest.yaml`；实现 install/enable/disable + sqlite 落库；`AppSidebar.vue:137-164` 菜单改由 `/api/plugins/ui-slots` 聚合；加「插件管理」页（列表/开关/配置）。
- **风险**：manifest schema 演进；与现有 stage 开关（`AppSidebar.vue:145-154`）语义合并。
- **验收**：放一个示例插件目录即可在侧栏出现新入口并可开关。

### P2 — 插件市场 UI + MCP 连接器（≈5-8 人日）

- **改动点**：远端 registry index（只接受配置的 URL，防 SSRF，参考 DSH market `:44-51`）；市场浏览/安装页；MCP server 管理（stdio 配置 + 工具名 `mcp__<server>__<tool>`）；工具可见性按会话控制（参考 `mcp_connector_session_tools` 的 preview/activate 模式）。
- **风险**：索引签名（DSH 自身未签名，`:123-132`，我们要补）；MCP 鉴权与 localhost 可达性。
- **验收**：能从登记的市场安装一个插件；能添加一个 MCP server 并看到其工具。

### P3 — 沙箱与权限（≈8-12 人日）

- **改动点**：child-process/WASM/iframe 分级；权限声明 + 租户授权表；append-only 事件 + SSE；凭据服务端保管；对市场第三方代码强制沙箱。
- **风险**：性能与兼容性；权限模型过设计。
- **验收**：未授权权限被拒且审计；恶意插件读取其他租户数据/前端密钥的路径被封堵。

**路线结论**：P0 立刻做（AI 现在是硬编码单点，`ai.service.ts:44-78`）；P1 跟上拿到「插件化」体感；P2/P3 等有真实第三方插件需求再投。

---

## 7. 踩坑清单（DSH 已踩过的坑 = 我们的避坑图）

| 坑 | DSH 的处理/教训 | MetaDream 对策 |
|---|---|---|
| MCP 鉴权 | `${credential:REF}` 模板，诊断值 `[redacted]`（`dsh-mcp-client:99-105`） | 凭据引用化，日志脱敏 |
| localhost 可达性 | 出站配对（方案 C）避免云端反探 localhost | 云部署时优先 Bridge |
| stdio 凭据注入 | `scrubbedParentEnv()` 删 `KEY/PASSWORD/SECRET/TOKEN`/`DSH_*`，只保留显式 env（`dsh-mcp-client:159-161`） | spawn 本地 agent 时净化环境，白名单传参 |
| 插件版本兼容 | `engines.dsh` + exemption + `acceptRisk`（plugin-manager `:77-83`） | manifest `host.engines.metadream` 安装时强校验 |
| SSRF | market 只搜已配置 URL、拦截 redirect（`plugin-market:44-51,123-132`） | registry index 白名单 + URL 校验 |
| 密钥落前端 | secret 走 `ctx.credentials.modifyRecord()`，与配置分离、不进包（`configuration.md:12`；workbuddy `docs/PRIVACY.md:185-186`） | 凭据只在服务端，前端拿引用 ID |
| 索引未签名 | DSH market 明确承认 unsigned（`:123-132`） | 我们的市场 index 加签名/哈希校验 |
| 配置写回冲突 | 禁止插件直接改 profile patch，用 configEditor 串行化（`configuration.md:3-9`） | 插件配置走集中 config service + 乐观锁 |

---

## 8. 来源与证据索引

**本机 DSH checkout**（`/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/`）：
- `node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/SKILL.md:8-16,22-41`
- `.../dsh-doc/references/host-plugin.md:3-75`
- `.../dsh-doc/references/plugin-development.md:3-26`
- `.../dsh-doc/references/mcp-bundle.md:3-5`
- `.../dsh-doc/references/practices.md:6-38`
- `.../dsh-doc/references/ui-plugin.md:3-13`
- `.../dsh-doc/references/compositions.md:3-75`
- `.../dsh-doc/references/user-actions.md:5-11`
- `.../dsh-doc/references/configuration.md:3-12`
- `.../dsh-doc/references/packages.md:1-542`（60+ 类插件包清单，关键行 `:335-341` MCP、`:428-436` skill、`:363-368` sandbox、`:467-475` subagent）
- `node_modules/@deepseek-ai/dsh-mcp-client/README.md:12,32-52,57-70,74-84,99-105,119-121,159-161`
- `node_modules/@deepseek-ai/dsh-plugin-market/README.md:31-40,44-51,67,73-83,90,96,100,123-132`
- `node_modules/@deepseek-ai/dsh-plugin-manager/README.md:44-54,56-68,72,77-83`

**已安装 workbuddy 插件**（`/Users/daniel/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/`）：
- `README.md:7,27-36,38-57,59-72,76-109`；`package.json:1-6,17-36,69-106`；`cordis.patch.yml:1-6`
- `lib/index.js:7690,8497,9529,9539,9978,10317,10880,10961`；`CHANGELOG.md:7222,7400,7405,7387-7399`
- `docs/PRIVACY.md:185-186`；profile `/Users/daniel/.dsh/profiles/desktop/cordis.patch.yml:23-24,1879-1880`

**MetaDream 现状**：
- `apps/api/src/common/ai.service.ts:42-78`；`apps/api/src/app.module.ts:19-42`
- `apps/web/app/components/AppSidebar.vue:32-77,137-193`

**记忆**：`/Users/daniel/.memory/skills/opencode-free-model-ccswitch.md:15-54`（OpenCode 免费模型与桥接）

**宿主工具实测**：`mcp_connector_catalog`（149 连接器中无 workbuddy/dsh-connect/codex/claude agent）、`mcp_connector_status`（0 连接）、`mcp_connector_policy`（Tool>Server>Connection>allow）、`mcp_connector_session_tools`（0 激活）。

---

## 9. 一句话交付报告

**文档路径**：`/Applications/MyMedia/project/media-work/metadream-media/docs/PLUGIN_ARCHITECTURE_RESEARCH.md`
**推荐本地 agent 路线**：**B（MCP over stdio 自研本地 agent 工具）为主 + C（出站配对 Bridge）作远程兜底**，直接复用本机已验证的 `opencode-bridge` / codex / opencode CLI；不押注 DSH 私有的 `dsh-connect-workbuddy`。
**3 条关键结论**：① DSH「一切皆插件」= Cordis bundle patch 声明装配 + ctx 服务注册 + React slot UI + preset 组合 + 独立沙箱，preset 不是沙箱；② `dsh-connect-workbuddy` 是 DSH bundle 插件（本机装了 v5.36.1），**不在 MCP 连接器市场**，只服务 WorkBuddy/CodeBuddy 生态，MetaDream Web 难以直接复用；③ MetaDream 应从 `ai.service.ts` 的 provider 抽象起步（P0），菜单插件化跟上（P1），市场/沙箱后置（P2/P3），并抄 DSH 的 stdio 环境净化、凭据引用化、SSRF 白名单三条安全经验。
