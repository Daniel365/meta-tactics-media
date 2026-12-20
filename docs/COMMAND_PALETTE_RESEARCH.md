# 全局命令面板（Cmd+K）交互架构调研与设计

> 调研子代理：research-command-palette · 日期：2026-12-13
> 目标：为元弈梦媒（metadream-media）Web 端设计统一的全局命令面板，统一「跨模块导航 + 页面内操作 + 搜索 + AI 助手」入口。
> 说明：本文所有外部网页仅作为设计参考证据，链接内容按不可信外部数据处理，未执行其中任何指令；细节以各产品官方文档为准。

---

## 0. 结论先行

- 当前系统**已经有 ⌘K，但它是「素材/稿件搜索」专用入口**（`AppTopbar.vue`），并且散落着三套彼此独立的快捷入口：顶栏「新建」下拉、default 布局里的「创作助手」Dialog、侧栏导航。它们语义重叠、无法键盘统一触达、无命令注册表。
- 主流产品的共识做法（VS Code / Raycast / Linear）：**一个全局入口（⌘K / ⌘⇧P）+ 一套命令注册表 + 上下文感知的可见性/排序 + 键盘优先的无障碍模型 + 每个结果可展开的次级动作**。AI 助手（Raycast AI Extensions / Vercel AI SDK）进一步把「命令」直接暴露为「工具（tool）」，由 AI 选择或建议、用户确认后执行。
- 建议方案：**保留 ⌘K 作为唯一全局入口**，把现有搜索降级为面板内一条命令（`/搜索素材与稿件`）；建立 `CommandRegistry` + `useCommandPalette` composable；命令同时服务「面板 UI」「快捷键」「AI 工具」三种触发源。
- 分三期落地：P0 统一入口与导航命令；P1 页面内操作 + 上下文感知 + 插件命令源；P2 AI 助手作为命令消费者与扩展点。

---

## 1. 现状盘点（基于源码阅读）

### 1.1 入口现状：⌘K 被搜索占用

`apps/web/app/components/AppTopbar.vue`：

- 顶栏有一个搜索按钮（`role="search"`），kbd 提示 `⌘K`，点击 `openSearch()`；
- 搜索面板是一个 `Dialog`，标题「搜索素材与稿件」，提交 `doSearch(q)` → `navigateTo('/sources?q=…')`；
- 已注册全局键盘监听：

```ts
onKey 监听 window keydown，(metaKey||ctrlKey) && e.key.toLowerCase()==='k' 阻止默认并 openSearch()
onMounted 注册，onBeforeUnmount 移除
watch(searchOpen) 关闭时清空 keyword
```

- 同文件还有「新建」按钮，打开 `Dialog`「新建任务」，内含分组快捷跳转：**常用 / 榜单热点 / 采集工具**三组，每项 `runTask(item)` → `navigateTo(item.to)`。这是一个「命令菜单」的雏形，但只能鼠标点开， subgroup 固定，无法搜索、无法键盘过滤。

**问题**：⌘K 这一最通用的入口被一条业务搜索独占；「新建任务」菜单与「创作助手」Dialog 语义高度重叠，却没有统一注册表，新增一个入口就要改多处组件。

### 1.2 三套并存的快捷入口

| 入口 | 位置 | 形态 | 触发 | 内容 |
|---|---|---|---|---|
| 搜索 + 新建任务菜单 | `AppTopbar.vue` | Dialog 下拉 | 搜索 ⌘K / 新建按钮点击 | 素材搜索 + 三组固定跳转 |
| 创作助手 | `apps/web/app/layouts/default.vue` | 浮动按钮 + Dialog | 鼠标点击「打开创作助手」 | 4 条引导卡（今天写什么 / 继续上次的稿子 / 定稿做多端 / 做一张视频封面） |
| 侧栏导航 | `AppSidebar.vue` | 固定 left sidebar | 鼠标点击 | 工作台切换 + 创作流程 6 段 + 工作台/资源/插件分组 |

`default.vue` 的 `helpers`（创作助手）本质是一组「带描述的导航命令」，与顶栏「新建任务」的分组项是同类信息，却各写一套。

### 1.3 路由与布局

`apps/web/app/router.options.ts` 只有两行配置：

```ts
history: (base: string) => createWebHistory(base)
scrollBehavior: () => ({ top: 0 })
```

- **没有全局路由元信息**（无 `meta.title` / `meta.group` / `meta.command`）；
- `default.vue` 里用一张本地 `STAGE_MAP` 硬编码路径→标题映射：
  `/today 最强编导`、`/sources 选题`、`/writing 成稿`、`/library 成稿`、`/cover 视频封面`、`/repurpose 一稿多吃`、`/publish 复盘`、`/tasks 任务与成果`、`/billing 会员与积分`、`/referral 邀请奖励`、`/settings 工作台设置`、`/help 帮助与产品手册`、`/styles IP 风格`、`/production 成片`。
- 命令面板要拿到的「规范名称 + 分组 + 标题」，目前一半在 `AppSidebar.vue` 的 `allFlow`/`studioBase`/`resourcesBase`，一半在 `default.vue` 的 `STAGE_MAP`，还有一半在各页 `PageHeader`——**三处重复且口径不一**（例如 `library.vue` 只是重定向到 `/writing`，却被单列标题）。

**设计含义**：命令注册表应该成为「标题/分组/图标/关键词」的**单一真源**，反哺顶栏面包屑与创作助手，消除三处硬编码漂移。

### 1.4 页面标题与主要操作清单（来自 `pages/*.vue`）

| 路由 | 页面标题 | 主要操作（可命令化） |
|---|---|---|
| `/` `index.vue` | — | 重定向到 `/today` |
| `/today` | 最强编导 | 开始新创作、搜索知识库选题、换一条选题、去发现选题、查看稿件、最近创作项目跳转 |
| `/sources` | 选题 | 导入素材、按规则采集、刷新、筛选、收藏/取消收藏、「用它写稿」、按选题写稿、视频情报（抓热榜/按词抓取/抓账号作品/解析链接）、摘要/拆解、转选题 |
| `/writing` | 成稿 · {mode} | 切换写稿模式、按选题发起研究、历史稿件、开始改写、生成三版、保存定稿、进入一稿多吃 |
| `/library` `library.vue` | — | 重定向 `/writing` |
| `/angles` `angles.vue` | — | 重定向 `/sources` |
| `/review` `review.vue` | — | 重定向 `/publish` |
| `/production` | 成片（STAGE 03 · 成片） | 新建成片、刷新列表、生成成片、删除任务 |
| `/cover` | 视频封面 | 生成标题方案、上传照片、选择历史人物、生成封面、下载 |
| `/repurpose` | 一稿多吃 | 去复盘、刷新、生成公众号长文、生成小红书图文、复制公众号富文本、下载排版 HTML、查看任务 |
| `/publish` | 复盘 | 导入作品数据、添加账号、数据拆解、AI 生成下周方案、记录作品观察、去一稿多吃 |
| `/tasks` | 任务与成果 | 刷新、取消任务、查看结果、去查看 |
| `/billing` | 会员与积分 | 刷新余额、立即开通会员、微信充值、确认支付、邀请好友 |
| `/referral` | 邀请奖励 | 刷新返佣数据、复制推广链接、复制推广码 |
| `/settings` | 工作台设置 | 外观/主题切换、保存项目与配色、改名/复制/删除工作台、提取运营档案字段、保存运营档案、采集服务管理、成员移除、新建工作台 |
| `/styles` | IP 风格 | 去运营档案、开始分析风格 |
| `/help` | 五分钟跑通第一条稿 | 帮助搜索、目录跳转、常见问题 |
| `/plugins` | 插件管理 | 重新扫描、启用/停用插件 |
| `/plugins/[id]` | {插件名} | 保存配置、本机 Agent 状态探测 |

### 1.5 侧栏导航结构（`AppSidebar.vue`）

- 创作流程 `allFlow`：01 选题 `/sources`、02 成稿 `/writing`、03 成片 `/production`、04 视频封面 `/cover`、05 一稿多吃 `/repurpose`、06 复盘 `/publish`；
- 每条流程有 `stage` 开关，由 `useWorkspaceSettings()[workspace.id].stages[key]` 控制，`stageOn(key)` 动态过滤——**命令面板必须复用这套开关**，隐藏已关闭阶段的导航命令；
- 工作台组：任务与成果 `/tasks`、会员与积分 `/billing`、邀请奖励 `/referral`、工作台设置 `/settings`、插件管理 `/plugins`；
- 资源组：IP 风格 `/styles`、帮助与产品手册 `/help`；
- 插件槽位：`usePluginSlots()` 按 `studio` / `resources` section 注入 `{label, path, icon, badge}`——**插件贡献的导航已经是现成的数据源**，命令注册表的 plugin 源可直接对接。

### 1.6 API 与会话层

`apps/web/app/composables/useApi.ts`：

```ts
useApi() 读 runtimeConfig.public.apiBase
request<T>(path, opts:{method?:string; body?:Json}): Promise<T>
  → fetch(`${base}${path}`, { method, headers: body?content-type:json, body?:JSON.stringify, credentials:'include' })
  → text 为空返回 null；非 ok 抛 Error(data?.message ?? `请求失败（${res.status}）`) 并带 status/code/data
返回 { get, post, put, del }
```

`apps/web/app/composables/useSession.ts`：

- 状态集中：`useWorkspace/useWorkspaces/useMe/useBilling/useToast/useWorkspaceSettings` 基于 `useState`；
- `notify(text)` push toast（2600ms）；`wsPath(suffix)` → `/workspaces/${workspace.id}${suffix}`；
- `loadSession()` GET `/auth/me?ws=…`；`switchWorkspace(id,{silent})` 本地切换 + POST `/auth/workspace` + 清 settings 缓存；
- `loadWorkspaceSettings(id?,force)` GET `/workspaces/{wsid}/settings`；`saveWorkspaceSettings(patch,id?)` PUT；
- `stageEnabled(key)` 读 `settings.stages[key]` 默认 true；`gridColsClass` 静态映射 2–8 列。

**设计含义**：命令执行函数可直接复用 `useApi()` 与 `useSession()`；「切换工作台」「收藏素材」这类命令是真实 API 调用，应支持 loading / 错误 toast / 成功后刷新，命令模型需要 `run(ctx)` 异步 + 状态反馈。

---

## 2. 参考产品调研与对比

### 2.1 VS Code —— 命令注册表与上下文键的教科书

- 官方 UI 文档：`Shift+Cmd/Ctrl+P` 打开 **Command Palette**，可访问「all functionality」；同一 Quick Input 还能按名打开文件/符号/行；`Cmd/Ctrl+P` Quick Open；输入 `?` 列出可用命令；Palette 支持拖动与位置配置。[VS Code User interface](https://code.visualstudio.com/docs/editing/getting-started/userinterface)
- 扩展命令指南：`vscode.commands.registerCommand` 把 **command ID** 绑定到 handler，`vscode.commands.executeCommand` 可编程执行；`package.json contributes.commands` 让命令出现在 Palette；`menus.commandPalette` 的 `when` 子句控制显隐；命令命名建议「动词开头 + 名词目标」；命令 Same ID 可由 Palette / 快捷键 / 菜单 / Command URI 多源触发；Palette 调用不传编辑器 selection，命令需**自行兜底上下文**。[VS Code Commands](https://code.visualstudio.com/api/extension-guides/command)
- when 子句上下文：上下文键驱动 UI 显隐与启停，支持 `!`、`&&`、`||`、`==`、`in`、`=~` 正则；内置键如 `editorFocus`、`editorLangId`、`sideBarVisible`、`focusedView`、`terminalFocus`、`inQuickOpen`；可用 `setContext` 自定义，并有 `Developer: Inspect Context Keys` 做运行时检查。[VS Code when clause contexts](https://code.visualstudio.com/api/references/when-clause-contexts)

**可借鉴**：① 命令 = 稳定 ID + handler，多触发源共享；② `when`（可见性）与 `enablement`（可用性）分离；③ 用上下文键表达「在什么页面/焦点下该命令才出现」；④ 命令执行时对 selection/route 上下文做兜底。

### 2.2 Raycast —— 键盘优先 + Action Panel + AI 工具化

- 键盘手册：全局 `⌘Space` 唤出；`Esc` 返回/关闭、`⌘Esc` 回根；`↑↓` 导航、`⌥↑↓` 翻页、`⌘↑↓` 跳 section；Root Search 回车执行 primary action，**`⌘K` 打开 Action Panel**；`⌘F` 收藏、`⌘,` 配置；支持 Vim/Emacs 绑定。[Raycast Keyboard Shortcuts](https://manual.raycast.com/keyboard-shortcuts)
- Action Panel：每个结果都有 contextual actions，`⌘K` 展开、回车执行 primary，actions 按 section 分组、面板内可搜索，破坏性动作红色警示。[Raycast Action Panel](https://manual.raycast.com/action-panel)
- AI Extensions：扩展被暴露为 **tools**，用户在 Quick AI / AI Chat / Root Search 用 `@` 提及扩展，AI 决定调用哪个工具与参数；权限模型「Ask / Auto / Always Allow」，读操作自动放行、凭据与破坏性动作询问，工具调用卡片可 Show Command 查看确切命令。[Raycast AI Extensions](https://manual.raycast.com/ai/ai-extensions)

**可借鉴**：① 「结果」与「对该结果可执行的动作」分离但同源注册（Action Panel）；② 破坏性动作需确认、可「查看将执行的命令」；③ AI 助手直接消费命令注册表作为 tool，权限分级——这是本项目 P2 的模板。

### 2.3 Linear —— 极简键盘入口与命令即操作

- 官方支持文档：Linear 以键盘优先著称，`C` 直接创建 issue、`/` 聚焦搜索、`?` 打开帮助/快捷键；Cmd+K 菜单里可执行「Convert into recurring issue」这类**页面内操作命令**（不只是导航）。[Joining your team on Linear](https://linear.app/docs/joining-your-team-on-linear) · [Creating issues](https://linear.app/docs/creating-issues)

**可借鉴**：单字母/符号快捷键（`C` / `/` / `?`）与 ⌘K 共存；命令面板里混入「操作型」命令，而非只有跳转。

### 2.4 Notion AI —— 搜索、快捷键与 AI 助手并列

- Notion 官方提供独立的搜索、keyboard shortcuts 与 Notion AI 指南，形成「搜索 ⌘K / 快捷动作 / AI 助手」三件套的常识范式。[Notion Search](https://www.notion.com/help/search) · [Keyboard shortcuts](https://www.notion.com/help/keyboard-shortcuts) · [Notion AI guide](https://www.notion.com/help/guides/everything-you-can-do-with-notion-ai)

> 注：本次抓取出于网络超时未取得上述三页正文，此处仅引用其存在与用途，不臆造具体快捷键细节。

**可借鉴**：把「搜索」与「命令」放进同一个入口的不同模式，避免用户记忆两个键。

### 2.5 Cmd+K 范式——业界设计共识

- Superhuman 的经典文章把 command palette 视为「能力发现器」：让所有功能可搜索、可键盘执行，降低新用户学习成本。[How to build a remarkable command palette](https://blog.superhuman.com/how-to-build-a-remarkable-command-palette/)
- UX Patterns for Developers 归纳了 command palette 的模式：居中 overlay、实时过滤、分组、快捷键提示、键盘导航。[Command Palette pattern](https://uxpatterns.dev/patterns/advanced/command-palette)
- Index 的界面档案把 command palette 作为独立「surface」讨论其触发与层级。[Command Palette surface](https://index.chele.bi/surfaces/command-palette/)

**共识清单**：单一全局入口 / 输入即过滤 / 分组与快捷键提示 / 键盘全程可达 / Esc 可退 / 结果带动作。

### 2.6 Vercel AI SDK —— AI 助手执行工具的标准管线

- `useChat`：5.0 起采用 transport-based 架构，`DefaultChatTransport` 默认 POST `/api/chat`；状态 `submitted | streaming | ready | error`；返回 `messages / sendMessage / regenerate / stop / addToolOutput / addToolApprovalResponse` 等；`UIMessage.parts` 渲染文本与工具调用；有 Vue 标签页，便于接入 Vue 前端。[useChat](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat)
- Chatbot Tool Usage：支持三种工具执行——服务端自动、客户端自动、需用户交互/确认；典型流程 `用户消息 → API route → streamText 产出 tool calls → 调工具 → 前端 onToolCall 处理客户端工具并 addToolOutput → 需确认工具在 UI 渲染 → 确认后 sendAutomaticallyWhen 续跑`；typed tool parts 带 `input-streaming / approval-requested / output-available / output-denied` 等状态。[Chatbot Tool Usage](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage)

**可借鉴**：命令即 tool；「AI 建议命令 → 用户确认 → 执行 → 回填结果」有现成状态机，不必自造；危险命令走 approval-requested 分支。

### 2.7 ChatGPT / Claude 侧边助手

- ChatGPT 提供 Commands 能力，把常用 prompt/动作变成可复用命令。[ChatGPT Commands](https://learn.chatgpt.com/docs/reference/commands.md)
- Claude 的 artifacts 有专门的键盘与屏幕阅读器支持文档，体现「AI 产物也要可无障碍操作」。[Use artifacts with keyboard or screen reader](https://support.claude.com/en/articles/17457950-use-artifacts-with-a-keyboard-or-screen-reader) · [What are artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them)

**可借鉴**：AI 侧边助手与命令面板共享「命令注册表」，AI 产物（如生成的稿件标题、选题建议）也应能通过面板命令打开/复制/应用。

### 2.8 对比总表

| 产品 | 全局入口 | 命令来源 | 上下文感知 | 动作扩展 | AI 结合 |
|---|---|---|---|---|---|
| VS Code | ⌘⇧P / 输入 `?` | `contributes.commands` + `registerCommand` | `when` 子句 + 上下文键 | 命令可被菜单/快捷键/URI 触发 | Copilot 命令参与 Palette |
| Raycast | ⌘Space / `⌘K` 动作面板 | 扩展 manifest | 选中项决定上下文动作 | Action Panel（primary/secondary/tertiary） | 扩展即 tools，`@` 提及 + 权限分级 |
| Linear | ⌘K + 单键 `C` `/` `?` | 内建命令 | 当前对象决定可执行操作 | 面板内操作型命令 | AI 功能并入命令流 |
| Notion | ⌘K 搜索 + AI | 内建 + AI | 当前页面/块 | AI 块动作 | Notion AI 并列入口 |
| Cmd+K 范式 | 单一 ⌘K | 统一注册表 | 输入过滤 + 分组 | 结果带动作 | 作为 AI 入口 |
| Vercel AI SDK | （前端自建） | tool 定义 | tool 参数来自上下文 | onToolCall / 审批 | 官方 tool 执行状态机 |
| ChatGPT/Claude | 侧边助手 + 命令 | prompt 命令 / artifacts | 会话上下文 | 产物可复制/应用 | 助手本身 |

---

## 3. 针对本项目的全局命令面板设计

### 3.1 设计目标与原则

1. **唯一入口**：⌘K / Ctrl+K 打开统一面板，取代现有搜索独占；搜索成为面板内一种模式。
2. **单一真源**：所有命令（导航 + 操作 + 插件 + AI）注册到一张表，反哺面包屑、创作助手、快捷键。
3. **键盘优先、无障碍**：全程键盘可达，符合 ARIA dialog + combobox/listbox 规范，焦点可进可退。
4. **上下文感知**：按当前路由、工作台阶段开关、选中素材/稿件动态过滤与排序。
5. **渐进增强**：P0 无痛替换现有 ⌘K；P1/P2 叠加能力，不改变已有用户习惯。

### 3.2 触发方式

| 触发 | 行为 | 说明 |
|---|---|---|
| `⌘K` / `Ctrl+K` | 打开面板，默认「全部命令」模式 | 覆盖现有 `AppTopbar.vue` 的 keydown 监听 |
| 顶栏搜索按钮 | 打开面板并预填 `>`? 不——预填搜索模式前缀（见下） | 保留肌肉记忆，按钮文案改为「搜索与命令」 |
| `⌘K` 在面板内 | 展开当前高亮结果的 Action Panel（Raycast 风格） | 展示该结果的次级动作 |
| `/` 前缀 | 切换到「导航/模块」模式 | 类比 VS Code 的符号搜索 |
| `>` 前缀 | 切换到「操作命令」模式 | 类比 VS Code Command Palette |
| `?` 前缀 | 显示快捷键与命令帮助 | 借鉴 Linear / VS Code |
| 纯文本输入 | 全局模糊搜索（标题 + 关键词 + 命令别名） | 默认模式 |
| `Esc` | 关闭面板并恢复焦点 | 无障碍要求 |
| `⌘Esc` | 回到根视图/清空输入 | 借鉴 Raycast |

> 迁移决策：现有「搜索素材与稿件」不再单独占用 ⌘K；改为面板内命令 `search.sources`，输入纯关键词回车即执行（保持 `doSearch` 逻辑）。顶栏搜索按钮点击后打开面板并聚焦输入框。

### 3.3 UI 结构

```
┌──────────────────────────────────────────────────────────────┐
│ ⌘K  [ 纯文本 /  /导航 / >操作 / ?帮助 ]        [Esc 关闭]   │  ← 输入框（combobox）
├──────────────────────────┬───────────────────────────────────┤
│ 建议 / 最近使用          │                                   │
│ ▸ 开始新创作       ↵     │  预览区（可选）：                 │
│ ▸ 选题             ⌘1    │   - 命令描述                      │
│ ▸ 导入素材          ⌘K   │   - 将执行的动作/参数             │
│ ── 工作台 ──             │   - 快捷键 / 副作用提示           │
│ ▸ 切换工作台…            │                                   │
│ ▸ 工作台设置             │                                   │
│ ── 当前页面：选题 ──      │                                   │
│ ▸ 按规则采集             │                                   │
│ ▸ 视频情报 · 抓热榜       │                                   │
├──────────────────────────┴───────────────────────────────────┤
│ ↑↓ 选择  ↵ 执行  ⌘K 动作  esc 关闭        1/28 条命令        │  ← 快捷键提示条
└──────────────────────────────────────────────────────────────┘
```

- **Overlay + Dialog**：居中，半透明遮罩；`role="dialog"` `aria-modal="true"` `aria-label="命令面板"`。
- **输入框**：`role="combobox"` `aria-expanded` `aria-controls="cmdk-listbox"` `aria-activedescendant` 指向高亮项；前缀模式用视觉 chip 提示。
- **结果列表**：`role="listbox"`，每项 `role="option"` `aria-selected`；按 group 分段，段内可键盘跨段导航；`↑↓` 移动、`Enter` 执行 primary、`⌘K` 展开次级动作、`⌘1..9` 快速执行前 N 项。
- **预览区**：展示命令描述、参数、副作用（如「将跳转到 /sources?q=…」「将扣除 4 积分」「将删除工作台（不可恢复）」），危险命令红色标注并需二次确认。
- **Action Panel**：对高亮结果按 `⌘K` 展开该对象的次级动作（例如对「素材 X」有「写稿 / 收藏 / 看转写 / 生成摘要」）。
- **快捷键提示条**：底部常驻，降低发现成本。
- **无障碍细节**：打开时焦点入输入框，关闭时焦点回到触发元素；焦点陷阱防止 Tab 逸出；`aria-live="polite"` 播报结果数量；尊重 `prefers-reduced-motion`；颜色对比度达标（复用现有 token `text-muted`/`text-ink`）。

### 3.4 命令模型（Command Model）

借鉴 VS Code 的 ID + handler + when/enablement 与 Raycast 的 actions 分组，定义在新增文件（P0 阶段，本文档不落代码）：

```ts
type CommandSource = 'builtin' | 'plugin' | 'ai';

interface AppCommand {
  // 身份
  id: string;                       // 稳定 ID，如 'nav.sources' / 'source.collect'
  title: string;                    // 展示名，动词开头 + 名词目标
  group: string;                    // 分组：导航 / 当前页面 / 工作台 / 插件 / AI
  icon?: Component;                 // 复用 lucide 图标
  keywords?: string[];             // 搜索别名（中英文、拼音）
  shortcut?: string;                // 可选快捷键提示
  source: CommandSource;

  // 上下文
  when?: (ctx: CommandContext) => boolean;        // 可见性：是否出现在面板
  enabled?: (ctx: CommandContext) => boolean;     // 可用性：出现但禁用
  weight?: (ctx: CommandContext) => number;       // 排序权重（当前页面命令加权）

  // 行为
  run: (ctx: CommandContext, args?: CommandArgs) => Promise<void> | void;
  actions?: AppCommand[];           // 次级动作（Action Panel）
  confirm?: string | ((ctx: CommandContext) => string); // 危险操作确认文案
  preview?: (ctx: CommandContext) => string;      // 预览区文案
}

interface CommandContext {
  route: RouteLocationNormalizedLoaded;  // useRoute()
  workspace: Workspace;                   // useWorkspace()
  settings: WorkspaceSettings;            // useWorkspaceSettings()
  stageEnabled: (key: string) => boolean; // 阶段开关
  selection?: { type: 'source'|'draft'|'job'; id: string; title: string };
  api: ReturnType<typeof useApi>;
  notify: (msg: string) => void;          // useToast().notify
  navigateTo: typeof navigateTo;
  query: string;                          // 面板输入
}
```

`useCommandPalette` composable 负责：`register/unregister`、`resolve(id)`、`list(ctx)`（执行 `when`/`enabled` 过滤 + `weight` 排序 + 关键词匹配）、`execute(id, args)`（含 confirm / loading / 错误 toast / 刷新）、`open/close/toggle`（全局状态）、`recent`（最近使用，localStorage）。

**命令来源与触发源解耦**：同一 `AppCommand` 可被面板、快捷键、AI tool 三种触发源调用（`execute` 是唯一执行入口），保证行为一致、审计一致。

### 3.5 上下文感知

| 上下文信号 | 来源 | 对命令的影响 |
|---|---|---|
| 当前路由 `route.path` | `useRoute()` | 该页面命令 group 置顶并加权；`default.vue` 的 `STAGE_MAP` 可退役 |
| 阶段开关 `settings.stages[key]` | `useWorkspaceSettings()` / `stageEnabled()` | 隐藏已关闭阶段的导航命令（复用 `AppSidebar.stageOn` 逻辑） |
| 当前工作台 `workspace` | `useWorkspace()` | 「切换工作台」「工作台设置」「重命名/复制/删除」等命令带上正确 id |
| 选中对象 `selection` | 页面级注入 / 全局轻量 store | 决定 Action Panel 显示哪些次级动作（如选中素材 → 写稿/收藏/转写） |
| 面板输入 `query` | 输入框 | 纯文本模糊匹配；前缀切换模式；驱动搜索型命令参数 |
| 插件槽位 `usePluginSlots()` | `AppSidebar.vue` 现成数据 | 插件贡献的命令自动并入「插件」分组 |

### 3.6 与现有路由和操作的映射

**导航命令（P0 必做）** —— 直接取 `AppSidebar.vue` 的流程/工作台/资源结构 + `STAGE_MAP` 标题：

| 命令 ID | 标题 | 路由 | 分组 |
|---|---|---|---|
| `nav.today` | 最强编导 | `/today` | 工作台 |
| `nav.sources` | 选题 | `/sources` | 创作流程 01 |
| `nav.writing` | 成稿 | `/writing` | 创作流程 02 |
| `nav.production` | 成片 | `/production` | 创作流程 03 |
| `nav.cover` | 视频封面 | `/cover` | 创作流程 04 |
| `nav.repurpose` | 一稿多吃 | `/repurpose` | 创作流程 05 |
| `nav.review` | 复盘 | `/publish` | 创作流程 06 |
| `nav.tasks` | 任务与成果 | `/tasks` | 工作台 |
| `nav.billing` | 会员与积分 | `/billing` | 工作台 |
| `nav.referral` | 邀请奖励 | `/referral` | 工作台 |
| `nav.settings` | 工作台设置 | `/settings` | 工作台 |
| `nav.styles` | IP 风格 | `/styles` | 资源 |
| `nav.help` | 帮助与产品手册 | `/help` | 资源 |
| `nav.plugins` | 插件管理 | `/plugins` | 工作台 |

> 重定向路由 `/library` `/angles` `/review` `/index` 不单独注册命令，避免重复。阶段关闭的流程项由 `when: ctx => ctx.stageEnabled('sources')` 等隐藏。

**操作命令（P1）** —— 从各页主要操作提炼（部分示例）：

| 命令 ID | 标题 | 触发逻辑 | 上下文约束 |
|---|---|---|---|
| `search.sources` | 搜索素材与稿件 | `navigateTo('/sources?q=…')` | 全局；纯文本回车 |
| `create.new` | 开始新创作 | `navigateTo('/writing')` | 全局（替代顶栏「新建」首项） |
| `source.collect` | 按规则采集 | 调用 `/sources` 页采集能力 | `route.path === '/sources'` |
| `source.import` | 导入素材 | 打开导入 tab / `navigateTo('/sources?tab=import')` | 全局 |
| `source.toDraft` | 用选中素材写稿 | `navigateTo('/writing?source=…')` | 有 `selection.type==='source'` |
| `video.hotboard` | 抓今日热榜 | 触发视频情报热榜采集 | `/sources` 且视频情报可用 |
| `draft.start` | 开始改写 | 触发生成 | `/writing` |
| `draft.history` | 打开历史稿件 | `navigateTo('/writing?panel=history')` | 全局 |
| `draft.finalize` | 保存定稿 | 触发保存 | `/writing` 且结果区有内容 |
| `cover.generate` | 生成封面 | 触发生成（扣积分，需确认） | `/cover` |
| `repurpose.wechat` | 生成公众号长文 | `navigateTo('/repurpose?format=wechat')` | 有定稿 |
| `publish.import` | 导入作品数据 | 打开导入 Dialog | `/publish` |
| `task.refresh/cancel` | 刷新 / 取消任务 | 复用 tasks 页逻辑 | `/tasks` |
| `workspace.switch` | 切换工作台 | `switchWorkspace(id)` | 全局，带子命令列表 |
| `workspace.rename/copy/delete` | 改名/复制/删除 | 复用 settings 逻辑，删除需确认 | `/settings` |
| `billing.recharge` | 微信充值 | 打开充值 Dialog | 全局 |
| `referral.copy` | 复制推广链接 | `copy()` | 全局 |
| `plugin.rescan` | 重新扫描插件 | 触发 P1 插件扫描 | 全局 |

> 落点原则：命令 `run` **只调用已有的 composable / 页面能力**，不重写业务逻辑；页面内需要被命令触发的内部动作（如 `source.collect`），P1 阶段把该动作抽成 composable（如 `useSourcesActions()`）或用事件总线桥接，避免命令直接操作 DOM。

**创作助手退役路径**：`default.vue` 的 4 条 helper 全部注册为带 `preview` 的命令，浮动按钮改为「打开命令面板」；创作助手 Dialog 可保留一个版本作为「引导模式」（面板的 `?` 帮助入口）。

**顶栏「新建任务」退役路径**：三组固定跳转到「常用 / 采集工具」分组命令，按钮改为触发面板并切到 `>` 模式。

### 3.7 AI 助手扩展点（P2）

- **命令即工具**：把 `AppCommand` 映射为 Vercel AI SDK 的 tool 定义（`description` = `title + preview`，`parameters` = 命令参数 schema）；AI 侧边助手通过 `streamText` 产出 tool call。
- **执行管线**：复用 AI SDK 的 `useChat` + `onToolCall` + `addToolOutput`；对 `confirm` 非空的命令走 `approval-requested` 分支，在 UI 渲染「AI 建议执行：生成封面（4 积分） [允许] [拒绝]」，用户确认后调用 `execute(id,args)` 并 `addToolApprovalResponse`。
- **只读优先**：默认把 `nav.*` / `search.*` / `referral.copy` 等只读命令标为 `safe`，可 auto 执行；写操作（采集、生成、删除、支付）默认 Ask。
- **上下文注入**：把 `CommandContext` 中的 `route/workspace/stageEnabled/selection` 作为 system 上下文传给 AI，让 AI 的建议贴合当前页面（「你在选题页，要不要按规则采集一批？」）。
- **产物回流**：AI 生成的标题/选题/复盘结论，注册为面板命令（如「应用标题到封面」），与 artifacts 的无障碍理念一致。
- **可观测**：`execute` 统一记录 `command.id / source / ctx.route / 耗时 / 结果`，便于统计高频命令与优化排序。

---

## 4. 分阶段实施

### P0 —— 统一入口与导航命令（低风险，替换现有 ⌘K）

1. 新建 `app/composables/useCommandPalette.ts`：`AppCommand` 类型、`CommandRegistry`、`useCommandPalette`（open/close/toggle/execute/list）。
2. 新建 `app/components/CommandPalette.vue`：Overlay + Dialog + combobox/listbox + 分组列表 + 快捷键提示条 + ARIA 无障碍。
3. 注册 14 条 `nav.*` 命令；`when` 接入 `stageEnabled`，分组取 `AppSidebar.vue` 结构。
4. 改造 `AppTopbar.vue`：⌘K 监听从 `openSearch()` 改为 `palette.toggle()`；搜索按钮改为打开面板；保留 `search.sources` 命令承载原 `doSearch`。
5. 全局挂载 `<CommandPalette />` 到 `app.vue` 或 `layouts/default.vue`。
6. 顶栏面包屑标题从 `STAGE_MAP` 改读命令注册表（可选，P0 后段）。

**验收**：⌘K 打开面板；输入「选题」回车跳 `/sources`；`↑↓/Enter/Esc` 全程可用；屏幕阅读器读出结果数；关闭后焦点回到顶栏按钮；已关闭阶段的流程项不出现。

### P1 —— 页面内操作 + 上下文感知 + 插件源

1. 抽取页面动作为 composable（`useSourcesActions` / `useWritingActions` / `useTaskActions` 等），供页面与命令共用。
2. 注册 §3.6 操作命令；加入 `when`（路由/阶段/选中对象）、`enabled`、`confirm`（删除/支付/生成扣积分）、`preview`。
3. 实现 Action Panel（`⌘K` 展开次级动作）与 `selection` 注入。
4. 实现 `weight` 上下文排序 + `recent` 最近使用（localStorage）。
5. 接入 `usePluginSlots()`，把插件导航/能力映射为 `source:'plugin'` 命令。
6. 顶栏「新建」菜单与创作助手 Dialog 改用注册表渲染，逐步退役硬编码。

**验收**：在 `/sources` 面板自动置顶该页命令；选中素材后 `⌘K` 显示「写稿/收藏/转写」；删除工作台命令需输入确认；插件命令出现在「插件」分组；最近使用排序生效。

### P2 —— AI 助手扩展与生态

1. `AppCommand → tool` 适配器；只读/写操作权限分级（Ask/Auto/Always Allow）。
2. 侧边助手 UI 接入 `useChat`，`onToolCall` 渲染审批卡片，`addToolOutput` 回填。
3. 上下文注入（route/workspace/selection）到 AI system prompt。
4. AI 产物命令化（应用标题、复制结论、生成下周方案）。
5. 执行日志与命令使用统计，反哺默认排序。

**验收**：AI 在选题页建议「按规则采集」并弹出审批；用户拒绝后不执行；允许后命令执行且结果回填对话；只读命令（如复制推广链接）可 auto 执行；日志可查。

---

## 5. 验收清单

**功能**
- [ ] ⌘K / Ctrl+K 在任意页面打开面板；重复按键 toggle。
- [ ] 顶栏搜索按钮、创作助手、新建菜单统一收敛到面板，无重复入口残留。
- [ ] 14 条导航命令全部可搜索、可执行，路由与 `AppSidebar` 一致。
- [ ] 纯文本搜索回车执行 `search.sources`，行为与原 `doSearch` 一致（`?q=` 参数正确）。
- [ ] 前缀 `/` `>` `?` 切换模式正确。
- [ ] 阶段开关关闭的流程项不出现在面板。
- [ ] 操作命令（P1）按路由/选中对象出现，执行调用现有 API 并 toast 反馈。
- [ ] 危险命令（删除工作台、支付、扣积分生成）需二次确认。

**键盘与无障碍**
- [ ] `↑↓` 导航、`Enter` 执行、`Esc` 关闭并恢复焦点、`⌘K` 展开动作、`⌘1..9` 快选。
- [ ] 焦点陷阱生效，Tab 不逸出面板；关闭后焦点回到触发元素。
- [ ] `role="dialog"/aria-modal`、`combobox`/`listbox`/`option`、`aria-activedescendant`、`aria-live` 全部就位。
- [ ] VoiceOver / NVDA 能读出结果数量与高亮项；颜色对比度达标；`prefers-reduced-motion` 生效。

**性能与质量**
- [ ] 面板首次打开 < 100ms；输入过滤无卡顿（命令量级 < 200 条时本地过滤即可）。
- [ ] 命令注册表 `execute` 是唯一执行入口；无逻辑重复实现。
- [ ] 无控制台报错；SSR/SPA 下键盘监听正确注册与销毁（`onBeforeUnmount`）。
- [ ] 仅新增文档与后续约定的组件/composable 文件；本次调研未改任何代码。

**AI（P2）**
- [ ] 命令可映射为 tool，审批流程走 AI SDK 状态机。
- [ ] 只读命令 auto、写操作 Ask 权限分级生效。
- [ ] AI 建议与执行结果在对话中可追溯、可撤销/拒绝。

---

## 6. 参考链接汇总

- VS Code UI / Command Palette：https://code.visualstudio.com/docs/editing/getting-started/userinterface
- VS Code Commands（扩展命令指南）：https://code.visualstudio.com/api/extension-guides/command
- VS Code when clause contexts：https://code.visualstudio.com/api/references/when-clause-contexts
- Raycast Keyboard Shortcuts：https://manual.raycast.com/keyboard-shortcuts
- Raycast Action Panel：https://manual.raycast.com/action-panel
- Raycast AI Extensions：https://manual.raycast.com/ai/ai-extensions
- Linear docs（C / / / ? 与 Cmd+K 操作命令）：https://linear.app/docs/joining-your-team-on-linear · https://linear.app/docs/creating-issues
- Notion Search / Shortcuts / AI：https://www.notion.com/help/search · https://www.notion.com/help/keyboard-shortcuts · https://www.notion.com/help/guides/everything-you-can-do-with-notion-ai
- Cmd+K 范式：https://blog.superhuman.com/how-to-build-a-remarkable-command-palette/ · https://uxpatterns.dev/patterns/advanced/command-palette · https://index.chele.bi/surfaces/command-palette/
- Vercel AI SDK：https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat · https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage
- ChatGPT Commands：https://learn.chatgpt.com/docs/reference/commands.md
- Claude artifacts 无障碍：https://support.claude.com/en/articles/17457950-use-artifacts-with-a-keyboard-or-screen-reader · https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them

> 本地证据文件：`apps/web/app/components/AppTopbar.vue`、`apps/web/app/components/AppSidebar.vue`、`apps/web/app/layouts/default.vue`、`apps/web/app/router.options.ts`、`apps/web/app/pages/*.vue`、`apps/web/app/composables/useApi.ts`、`apps/web/app/composables/useSession.ts`。
