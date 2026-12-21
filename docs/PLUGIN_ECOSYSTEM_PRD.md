# PLUGIN_ECOSYSTEM_PRD · 插件生态演进产品需求文档

| 项 | 内容 |
|---|---|
| 版本 | v1.0（待评审） |
| 日期 | 2026-12-21 |
| 状态 | 草案 |
| 范围 | 元造梦媒 MetaDream 插件中心 → 插件生态 |
| 关联文档 | [PLUGIN_CENTER_V2.md](./PLUGIN_CENTER_V2.md)、[PLUGIN_ARCHITECTURE_RESEARCH.md](./PLUGIN_ARCHITECTURE_RESEARCH.md)、[SKILL_MARKET_RESEARCH.md](./SKILL_MARKET_RESEARCH.md) |

---

## 0. 结论先行

插件中心目前是**本地目录 manifest 扫描 + 元数据驱动的壳**，不是真生态：插件不带可执行代码，不存在“从哪安装”，配置也不是插件自带。

演进不需要从零造轮子。项目里已有两块现成积木：

1. **分发**：`apps/api/src/skills/skill.service.ts` 的 GitHub 安装链路（host 白名单 + SSRF 防护 + sha256 校验 + 搜索接口）。
2. **能力**：agent 侧的 `tools/registry.py` + `BffMcpClient`，注释明说对齐 NestJS 的 `agentic/tools.registry.ts`。

三步走：

- **P0 真市场**：复用技能安装链路，让插件能从上游仓库安装/升级/卸载。
- **P1 插件带能力**：manifest 声明 tools，启用时注册进 agent 工具注册表，让插件从“挂个路由”升级成“给 AI 副驾加工具”。
- **P2 权限沙箱**：capabilities 升级为权限清单 + 进程隔离，最后做。

顺序不可颠倒：市场没有真插件，能力注册是空转；没有真实第三方插件，沙箱没有防护对象。

---

## 1. 背景与现状

### 1.1 生态现状定性

| 维度 | 现状 |
|---|---|
| 插件来源 | 本地 `plugins/<id>/manifest.json` 目录扫描，仅 2 个内置插件 |
| 插件内容 | 纯元数据 + 配置 schema；**无可执行代码**，功能写死在 web 页面与后端 service |
| 市场 | `usePluginCenter.ts` 中 `market === plugins`，安装=启用、卸载=停用，是假市场 |
| 能力声明 | `capabilities` 只是字符串数组，无执行、无校验、无沙箱 |
| 配置真源 | manifest 唯一真源；sqlite 只存 `enabled` / `config` / 时间戳 |
| 侧栏 | 恒定一个「插件中心」入口，所有插件入口收在 Drawer `entries` tab 内 |

### 1.2 配置到底是谁的？（回答原始问题）

配置的归属分四层，务必分清：

| 层 | 内容 | 来源 | 位置 |
|---|---|---|---|
| schema | 字段定义、类型、默认值、选项、校验规则 | **插件 manifest** | `plugins/<id>/manifest.json` 的 `settings` |
| 值 | 用户实际填的值 | **web 后端 sqlite** | `plugins.config`（JSON），按插件 id 存 |
| 动态选项 | `optionsFrom: 'installed-engines'` | 插件声明 + 后端运行时探测合成 | `resolveOptions()` |
| 例外 | `host` / `port` | **web 硬编码**，不在 manifest.settings | 前端 `PluginBridgeConfig.vue` + 后端 `plugin.service.ts` 各写一份，默认均为 `127.0.0.1:18472` |

一句话：**schema 是插件带过来的，值是 web 存的，桥接端点是 web 写死的**。这是当前最需要修正的认知不一致——它让“插件自带配置”这件事看起来不成立。

### 1.3 现成积木（可直接复用，不要重写）

| 能力 | 文件 | 关键位置 |
|---|---|---|
| URL 白名单 / SSRF 防护 | `apps/api/src/skills/skill.service.ts` | `ALLOWED_HOSTS`（github.com / raw.githubusercontent.com）、`assertAllowedUrl()` |
| GitHub 搜索 | 同上 | `GET /skills/github/search` |
| GitHub 安装 + sha256 | 同上 | `POST /skills/install-github`，sha256 落库 |
| 工具注册表 | `apps/agent/app/tools/registry.py` | `openai_tools()`，对齐 `apps/api/src/agentic/tools.registry.ts` |
| MCP 调用 | `apps/agent/app/mcp/client.py` | `BffMcpClient._rpc("tools/call", ...)` |
| 工具调用编排 | `apps/agent/app/services/agentic.py` | `AgentService` 的 tool_calls 循环、`request_approval`、`call_tool` |

---

## 2. 问题与目标

### 2.1 核心痛点

1. **没有真插件供给侧**：用户只能启用/停用两个内置插件，无法安装第三方插件，生态无法增长。
2. **插件能力天花板低**：插件只能往 Drawer 挂入口，不能给 AI 副驾贡献工具，“插件化”名不副实。
3. **配置认知分裂**：桥接端点硬编码在两端，schema 说来自 manifest，值却散落在 sqlite——第三方插件作者不知道该把什么写进 manifest。
4. **无权限模型**：`capabilities` 是纯声明，没有校验、没有沙箱，未来接入第三方代码无防控。

### 2.2 产品目标

- **G1**：插件可从 GitHub 仓库安装、升级、卸载，市场列表来自真实 registry，不再等于本地已安装列表。
- **G2**：插件可声明 tools，启用后 AI 副驾能调用；禁用后立即注销。
- **G3**：配置归属统一——schema 来自 manifest、值存 sqlite、运行时端点也由 manifest 声明（带默认值兜底），消除 web 硬编码。
- **G4**：建立可演进的权限模型与沙箱边界，第三方插件接入前有防线。

### 2.3 非目标

- 不实现插件沙箱的完整隔离（P2 预留设计，不在本期落地）。
- 不引入付费、评分、评论等市场运营能力（registry 只做发现与分发）。
- 不改变现有插件用户的 config 值（升级必须保留用户改写）。

---

## 3. 用户与核心场景

| 角色 | 场景 | 期望 |
|---|---|---|
| 普通用户 | 在插件中心市场看到可用插件并一键安装 | 搜索 → 安装 → 在 Drawer 看到入口 → 填配置 → 使用 |
| 插件作者 | 按规范写一个 manifest 发布到 GitHub |  Manifest 自带 schema、入口、tools 声明；用户安装后即生效 |
| AI 副驾用户 | 装了“本机写作工具”插件后让副驾调用 | 副驾在对话中主动调用插件工具，无需手工切换页面 |
| 管理员 | 升级插件 | 用户改过的配置不被覆盖，新字段用默认值兜底 |

---

## 4. 需求总览（路线图）

| 阶段 | 主题 | 交付内容 | 预估 |
|---|---|---|---|
| **P0** | 真插件市场 | manifest 元数据扩展、registry 清单、install-github / market/search / upgrade 接口、前端市场 tab 改造 | 1–2 人日 |
| **P1** | 插件带能力 | manifest.tools 声明、启用时注册进 agentic tools registry、禁用注销、权限确认钩子 | 2–3 人日 |
| **P2** | 权限沙箱 | capabilities 升级为权限清单、进程隔离（bwrap / landlock / Seatbelt）、审计日志 | 独立立项 |

---

## 5. P0 详细需求 · 真插件市场

### 5.1 manifest schema 扩展

在现有 `PluginItem` 字段基础上新增：

```jsonc
{
  "id": "local-agent-bridge",
  "name": "本地 Agent 桥接",
  "version": "0.2.0",
  // 新增：分发元数据
  "source": {
    "type": "github",
    "repo": "OWNER/REPO",          // 白名单校验
    "ref": "main",                 // 分支 / tag / commit
    "path": "plugins/local-agent-bridge",  // 仓库内插件目录
    "sha256": "<manifest 文件哈希>"  // 安装时校验
  },
  "homepage": "https://...",
  "license": "MIT",
  "keywords": ["agent", "local"],
  "minHostVersion": "1.0.0",
  // 已有字段保持不变
  "capabilities": [], "uiSlots": [], "page": {}, "settings": []
}
```

约束：

- `source` 缺省时视为“内置插件”，不出现在市场，仍可本地扫描。
- `id` 必须与目录名一致，安装时强校验，防止路径穿越。
- `sha256` 校验对象是 `manifest.json` 原文，不是整个目录。

### 5.2 registry 清单格式

上游仓库提供一个可被 `GET` 的 JSON 清单（如 `plugins.json`），供市场搜索接口聚合：

```jsonc
{
  "version": 1,
  "plugins": [
    { "id": "...", "name": "...", "description": "...", "version": "...",
      "author": "...", "repo": "OWNER/REPO", "path": "plugins/...",
      "icon": "...", "keywords": [] }
  ]
}
```

registry 地址走配置（环境变量 `PLUGIN_REGISTRY_URL`），默认指向项目官方仓库；host 同样受白名单约束。

### 5.3 后端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/plugins/market/search?q=&tag=` | 拉取 registry 清单并过滤，返回可安装插件元数据（不含本地已安装状态由前端比对） |
| POST | `/plugins/install-github` | body: `{ repo, ref, path, sha256 }`；白名单校验 → 下载 manifest → 校验 sha256 → 落 `plugins/<id>/` → 触发 `scan()` |
| POST | `/plugins/:id/upgrade` | 比对远端 version，重新拉取并覆盖目录，**保留 sqlite 中的 config** |
| POST | `/plugins/:id/uninstall` | 删除本地插件目录 + sqlite 记录 + 注销已注册 tools |

复用要求：下载、白名单、sha256 逻辑直接调用或抽取自 `skill.service.ts`，**不得复制粘贴出第二套**。

### 5.4 安装 / 升级 / 卸载流程

**安装**：校验 URL 白名单 → GET manifest → sha256 比对 → 校验 id 与路径 → 写目录 → `scan()` → 触发 `uiSlots` 刷新。

**升级**：GET 远端 manifest → version 比对 → 仅当远端更新时下载覆盖 → **保留 sqlite config** → 新字段用 `settingDefaultValue()` 兜底 → `scan()`。

**卸载**：删除目录 → 删 sqlite 行 → 若 P1 已注册 tools 则注销 → `scan()`。

> 关键不变量：**配置真源是 manifest，用户值是 sqlite**。升级只动 manifest 文件与目录，绝不覆盖 `plugins.config`。

### 5.5 前端改造

- `usePluginCenter.ts`：`market` 不再等于 `plugins`，改为 `GET /plugins/market/search` 的返回结果；安装/卸载按钮语义改为真实 install/uninstall。
- `PluginCenterDrawer.vue` market tab：展示 registry 插件，标注“已安装 / 可升级 / 可安装”。
- 详情页增加“来源/版本/升级”信息块。

### 5.6 验收标准

- [ ] 市场列表来自 registry，与本地已安装列表解耦。
- [ ] 从 GitHub 安装一个测试插件成功，Drawer 出现其入口。
- [ ] 升级后用户改过的 config 值保持不变；新增配置项显示默认值。
- [ ] 非白名单 host 的安装请求被拒绝；sha256 不符被拒绝。
- [ ] 卸载后目录、sqlite 记录、tools 注册全部清除。

---

## 6. P1 详细需求 · 插件带能力

### 6.1 manifest.tools 声明

```jsonc
{
  "tools": [
    {
      "name": "local_write_note",
      "description": "在本机笔记库写入一条笔记",
      "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
      "transport": { "type": "mcp", "server": "local-agent-bridge" }
    }
  ]
}
```

`transport.type` 支持 `mcp`（走 `BffMcpClient`）与 `builtin`（走内部 command 注册表）。

### 6.2 注册与注销

- 插件启用时，`PluginService` 把 `manifest.tools` 注册进 `apps/api/src/agentic/tools.registry.ts`。
- 插件禁用 / 卸载时，立即注销其 tools。
- agent 侧 `AgentService` 的 tool_calls 循环无需改动，`BffMcpClient` 已能发起 `tools/call`。

### 6.3 权限确认

工具调用沿用 `AgentService.request_approval` 钩子：敏感工具（写文件、发布、联网）在调用前弹确认，用户可拒绝。

### 6.4 验收标准

- [ ] 安装带 tools 的插件并启用后，副驾能在对话中调用该工具。
- [ ] 禁用插件后，副驾不再暴露该工具。
- [ ] 敏感工具调用触发确认，拒绝后不执行。

---

## 7. P2 详细需求 · 权限沙箱（预留设计，独立立项）

- `capabilities` 从字符串数组升级为结构化权限清单（`{ scope, actions, resources }`）。
- 进程隔离：参考 DSH `dsh-sandbox-local` 方案（bwrap / landlock / Seatbelt）。
- 在 P2 落地前，**硬性约束**：manifest 只接受白名单 host、可执行文件必须走工具注册表、不放任意代码。
- 审计日志：记录每次工具调用的主体、参数、时间、结果。

---

## 8. 关键约束与不变量（必须守住）

1. **配置真源是 manifest**：schema、默认值、选项全部来自 manifest；web 只渲染和存储。
2. **升级不覆盖用户 config**：sqlite 按 id 存 config；schema 变化用 `settingDefaultValue()` 兜底。
3. **白名单 + sha256**：所有远端下载必须过 host 白名单与哈希校验，复用技能市场实现。
4. **单一配置来源**：`host` / `port` 的 web 硬编码必须收敛到 manifest.settings（带默认值），消除前后端两份默认值。
5. **单一表单实现**：所有配置渲染继续走 `PluginSettingsForm.vue`，不得为市场/工具新写表单。
6. **不复制分发逻辑**：安装/升级/校验必须复用 `skill.service.ts` 的既有能力。

---

## 9. 数据结构与接口契约汇总

### 9.1 新增接口一览

| 阶段 | 方法 | 路径 |
|---|---|---|
| P0 | GET | `/plugins/market/search` |
| P0 | POST | `/plugins/install-github` |
| P0 | POST | `/plugins/:id/upgrade` |
| P0 | POST | `/plugins/:id/uninstall` |
| P1 | （内部） | tools registry 注册/注销 |

### 9.2 sqlite `plugins` 表

保持现有结构：`id, enabled, config, installed_at, updated_at`。P0/P1 不新增列；来源与版本信息放 manifest。

---

## 10. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 上游仓库不可达 / 被篡改 | host 白名单 + sha256 + 固定 ref |
| 升级破坏用户配置 | 只动目录，config 留 sqlite，新字段默认值兜底 |
| 插件 id 冲突 / 路径穿越 | id 与目录名强校验，安装前检查目标路径不存在 |
| 工具注册泄漏 | 禁用/卸载即注销；调用前权限确认 |
| 市场与本地状态不同步 | 前端按 id 比对，安装后强制 `scan()` + 刷新 uiSlots |

---

## 11. 里程碑

- **M1（P0）**：真市场可用，能从 GitHub 安装/升级/卸载测试插件。
- **M2（P1）**：插件 tools 注册可用，副驾能调用第三方工具。
- **M3（P2）**：权限模型 + 沙箱落地（独立立项，本期不排期）。

---

## 附录 A · 关键文件索引

| 文件 | 职责 |
|---|---|
| `apps/api/src/plugins/plugin.service.ts` | 扫描 / 校验 / 配置读写 / 引擎探测 |
| `apps/api/src/plugins/plugin.controller.ts` | 插件接口 |
| `apps/api/src/skills/skill.service.ts` | 复用的 GitHub 分发实现 |
| `apps/agent/app/tools/registry.py` | 工具注册表 |
| `apps/agent/app/mcp/client.py` | MCP 调用 |
| `apps/agent/app/services/agentic.py` | 工具调用编排 |
| `apps/web/app/composables/usePluginCenter.ts` | 前端插件中心数据入口 |
| `apps/web/app/types/plugin.ts` | 统一类型层 |
| `apps/web/app/components/plugin/PluginSettingsForm.vue` | 唯一配置表单 |
| `apps/web/app/components/PluginBridgeConfig.vue` | 端点硬编码待收敛 |
| `plugins/*/manifest.json` | 插件 manifest 实例 |
