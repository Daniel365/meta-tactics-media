# 对话式全局助手（Conversational Copilot）调研与落地方案

> 目标：做一个「像 DSH 全局输入框，但是对话级别」的系统副驾。它不是命令搜索面板，而是一个知道本系统有哪些环节、当前在哪个页面、能解释怎么用并可执行操作的 AI copilot。

## 0. 结论先行

**推荐方案：做一个常驻入口 + ⌘/Ctrl+K 唤起的「全局 Copilot 对话面板」，优先 P0 交付非流式多轮对话；面板内用 Tab 保留现有 24 条命令搜索。**

- 入口：顶栏「问助手」按钮 + 全局 `⌘/Ctrl+K`，浮动创作助手按钮也改为打开 Copilot。桌面是居中对话面板，移动是底部抽屉。
- 对话：消息列表 + 输入框 + 空态建议问题 + 当前页面上下文 chip。
- 系统知识：后端接口注入一份由「环节/路由/命令注册表/当前页面」拼成的 system prompt；回答里用 `建议操作：[commandId]` / `建议导航：/path` 产生可执行按钮。
- 执行：点击按钮调用现有 command registry 的 `runCommand(command)` 或 `navigateTo(path)`；危险命令沿用现有确认机制。
- 与命令面板关系：**对话是主模式，命令是面板里的“命令”Tab**。现有 24 条命令全部保留，不丢能力。
- 流式先列为 P1：P0 用非流式，把闭环跑通优先；P1 再做 SSE/流式打字机。

---

## 1. 为什么不是现有 Cmd+K 命令面板

当前项目已有命令面板：

- `apps/web/app/components/CommandPalette.vue`
- `apps/web/app/components/CommandPaletteProvider.vue`
- `apps/web/app/composables/useCommands.ts`
- `apps/web/app/composables/useCommandPalette.ts`
- `apps/web/app/plugins/command-palette.client.ts`
- 共 24 条命令：14 条导航、6 条页面操作、3 条工具设置、1 条 AI 助手入口。

但用户看到它觉得「没改」，原因是它做对了“入口”却做错了“形态”：

| 维度 | 现有命令面板 | 用户要的 Copilot |
|---|---|---|
| 交互 | 输入关键词过滤列表 | 自然语言提问、多轮追问 |
| 能力 | 只能搜命令并执行 | 能解释系统、定位当前页面、给路径、再触发动作 |
| 知识 | 只有命令 title/subtitle | 知道每个环节干嘛、每个页面能力、当前 route |
| 结果 | 一条命令 | 一段回答 + 1..N 个可执行建议 |
| 情绪价值 | 像快捷搜索 | 像“最懂这个系统的人”在手把手带路 |

所以 P0 的核心不是重做搜索，而是把入口升级为对话面板，并把命令注册表降级为 copilot 可调用的能力之一。

---

## 2. 调研：主流产品怎么做

调研时间：2026-12-13。搜索结果仅作产品形态与交互证据；实现以本项目技术栈为准。

### 2.1 平台对比表

| 平台 | 入口形态 | 上下文感知 | 回答 + 执行 | 系统知识注入 | 建议提示词 / 空态 | 可借鉴点 |
|---|---|---|---|---|---|---|
| **DSH 全局输入框**（用户描述的产品参照） | 全局输入，任意页面唤起 | 当前会话/工作区 | 对话 + 调工具 | 会话上下文、工具能力 | 全局入口本身 | 入口要全局、低摩擦、像操作系统级能力 |
| **Linear Agent**（[Linear 官方文档](https://linear.app/docs/linear-agent)） | `@Linear` 或 `⌘/Ctrl+J` 唤起专用 chat，有历史/标签/进度 | 读 issue、project、docs、activity | 回答问题、起草、推进具体下一步；按权限行动 | workspace 数据 + skills + guidance + MCP | 从问题到草稿再到 next steps | “系统内副驾 + 行动 + 权限边界”是最贴近本需求的范式 |
| **v0**（[Text Prompting](https://v0.app/docs/text-prompting)） | 导航里 Search…⌘K 与 Ask AI 并存；搜索和对话分离 | 能先问澄清问题、要求上下文 | 先规划再实现，迭代 prompt | 项目上下文通过用户补充与追问获得 | Start simple / Plan your project / Provide context / Specify and clarify；示例 prompt 可点 | 搜索与对话分层；建议提示词和“先规划”措辞 |
| **Raycast AI**（[AI Chat](https://manual.raycast.com/ai/ai-chat)、[Quick AI](https://manual.raycast.com/ai/quick-ai)） | Root Search → Quick AI 一次性问答，Tab 转完整 AI Chat；也有独立 AI Chat | 用户输入为主，工具/MCP 扩上下文 | 工具调用、MCP tools | Memory + attachments + tools | Quick AI 从搜索无缝升级为对话 | “快速问一句”和“完整对话”双入口 |
| **Notion Agent**（[官方帮助](https://www.notion.com/help/notion-agent)） | 底部 chat，侧边栏/浮窗，chat history | 默认当前页；选中 block 聚焦；@ 提页面/人/来源/上传文件 | 创建/编辑页与库、回答问题、表格化、执行多步任务 | 当前页面/选中内容/来源 + skills + MCP | 当前页 actions、chat history、个性化指令 | “当前页上下文 + 可执行动作 + 侧边抽屉”可直接抄 |
| **GitHub Copilot Chat / Agent Mode**（[Ask questions](https://docs.github.com/copilot/using-github-copilot/asking-github-copilot-questions-in-your-ide)、[Agent mode](https://docs.github.com/copilot/how-tos/copilot-in-your-ide/use-copilot-agents/use-agent-mode)） | IDE 侧边 chat；Ask/Agent 模式 | open files、active repo、chat history、web | Ask 模式回答；Agent 模式修改代码并运行命令 | codebase + 打开文件 + 会话历史 | 用户 review/approve 改动 | 回答/执行双模式 + 危险操作确认 |
| **Cursor**（[Context overview](https://docs.cursor.com/context/overview)、[Mentions](https://docs.cursor.com/docs/context/mentions)） | Cmd+K 内联编辑，Chat/Composer 是独立对话/多文件代理 | codebase 索引、打开文件、@ mentions | Chat 解释，Composer 多文件编辑 | codebase + mentions | @ 指定上下文 | Cmd+K ≠ Chat：内联快捷 vs 对话代理要分开 |
| **OpenAI Operator / ChatGPT Agent**（[Operator](https://openai.com/index/introducing-operator/)、[Agent](https://openai.com/index/introducing-chatgpt-agent/)） | 浏览器中的 agent，直接操作页面 | 看屏幕、读网页 | 点击、输入、滚动，端到端执行任务 | 页面内容 + 用户指令 | 任务型 prompt | 执行型助手强调“完成一件事”而非只给步骤 |
| **Claude / Artifacts / Projects**（[Overview](https://claude.com/product/overview)、[Projects](https://support.claude.com/en/articles/9517075-what-are-projects)、[Artifacts](https://claude.com/resources/tutorials/intro-to-artifacts)） | 对话 + 旁边 artifact 面板 | Projects 提供长期上下文 | 产出 artifact 并迭代；用户保留最终决定权 | project docs/instructions | 从项目上下文开始 | 回答旁开成果面板，适合后续 P2 |
| **国内同类创作工具**（剪映/即梦/稿定/飞书/钉钉 AI 助理等） | 顶栏助手、侧边悬浮球、工作区右侧抽屉 | 当前文档/素材/项目 | 写作建议、生成图片视频、跳转编辑 | 项目/文档上下文 + 模板 | 模板化提示词、场景卡片 | 中文产品更偏“悬浮球 + 场景卡 + 生成按钮”，P0 的移动抽屉/空态卡片与之一致 |

> 证据说明：Linear、v0、Notion 三个页面已抓取官方全文；Raycast、GitHub、Cursor、OpenAI、Claude 为多引擎搜索摘要/官方页面标题与片段。DSH 入口来自用户口头参照。

### 2.2 跨平台共性

1. **入口必须全局**：顶栏/快捷键/悬浮球至少两个。只用设置页里的链接等于没有入口。
2. **搜索和对话分离但要互通**：v0 把 Search 和 Ask AI 分开；Raycast 让 Quick AI 升级为 AI Chat；本项目应让 Cmd+K 直接进入对话，对话里保留命令 Tab。
3. **上下文是差异化核心**：Notion 默认当前页，Linear 读 workspace，GitHub 读打开文件。本项目的最小上下文是 route + 当前环节标题 + 命令注册表 + 系统环节说明。
4. **回答要能落地成动作**：Linear/Copilot/Notion 都把回答接到下一步；本项目的动作就是 `AppCommand.run()` 和 `navigateTo()`。
5. **执行应有边界**：危险/写操作必须确认；本项目已有 `confirm`/`danger` 机制，直接复用。
6. **空态要教学**：v0 的可点示例、Notion 的 current page actions、国内工具的场景卡，都说明空态不是空白，而是 3–5 个高频问题。
7. **流式是体验优化，不是闭环前提**：P0 非流式能跑通即可，P1 再上 SSE。

---

## 3. 推荐方案（本项目的 P0）

### 3.1 入口

| 入口 | 位置 | 行为 |
|---|---|---|
| 全局快捷键 | `⌘K` / `Ctrl+K` | 打开 Copilot，默认 chat 模式 |
| 顶栏按钮 | AppTopbar 右侧，Sparkles 图标 + `⌘K` | 打开 Copilot |
| 浮动按钮 | default layout 右下角 | 打开 Copilot |
| 命令面板 | Copilot 面板内 “命令” Tab | 保留原 24 条命令、搜索、↑↓/Enter、危险确认 |

### 3.2 对话模型

P0 采用「一问一答 + 多轮历史拼接」：

```
用户问题 + 最近 N 轮历史 + 当前页面 route/title + 系统自述(system)  →  AiService.chat()  →  answer  →  解析建议操作按钮
```

- 前端保存 `messages: { role, content }[]`。
- 后端 `POST /api/copilot/chat` 拼 history 文本后调用 `AiService.chat(prompt, system, 'copilot')`。
- 模型返回空/不可用时，后端给确定性 fallback，保证本地/无 key 环境也能演示闭环。
- 非流式优先；P1 加 SSE。

### 3.3 系统知识注入设计

system prompt 由前端构造并随请求发送，包含：

1. **身份**：你是「元弈梦媒」系统副驾，中文回答，简洁、可执行。
2. **环节地图**：
   - 最强编导 `/today`
   - 选题 `/sources`
   - 成稿 `/writing`（含素材库 `/library`）
   - 成片 `/production`
   - 视频封面 `/cover`
   - 一稿多吃 `/repurpose`
   - 复盘 `/publish`
   - 任务与成果 `/tasks`、会员与积分 `/billing`、邀请奖励 `/referral`、工作台设置 `/settings`、技能管理 `/skills`、IP 风格 `/styles`、插件中心 `/plugins`、帮助 `/help`
3. **命令注册表**：从 `useCommands.ts` 的 `allCommands` 生成 `id / title / subtitle / group / shortcut / keywords`，共 24 条。
4. **当前页面**：`route` + 从 `STAGE_MAP` 推出来的环节标题。
5. **输出协议**：
   - 回答用中文，先给结论/步骤，再给建议。
   - 若建议执行系统命令，单独一行写 `建议操作：[commandId]`。
   - 若建议跳转页面，单独一行写 `建议导航：/path`。
   - 不确定就说不知道，并给最接近的入口；不要编造命令 ID。
   - 危险操作要提醒“需二次确认”。

后端再把当前 route/title 包一层，防止前端伪造上下文造成歧义（P0 只做拼接，不做权限扩展）。

### 3.4 与现有 command registry 的结合

- `useCommands.ts` 不改命令结构，新增一个桥接字段 `openAssistant` 从“跳 /help”改为“打开 Copilot”。
- Copilot 回答中解析 `建议操作：[id]`，用 `allCommands.value.find(c => c.id === id)` 找到命令。
- 点击按钮调用 `palette.runCommand(cmd)`：普通命令立即执行，危险命令进入现有二次确认。
- `建议导航：/path` 直接 `navigateTo(path)`。
- 命令 Tab 仍用 `groupedCommands` / `palette.state.query` / `palette.runCommand`，24 条命令零丢失。
- `⌘K` 从“打开旧命令面板”改为“打开 Copilot 的 chat 模式”，旧 `CommandPalette.vue` 壳体由 CopilotPanel 替代/承载。

### 3.5 空态建议问题

1. 素材库怎么用？
2. 如何采集热点？
3. 带我去成稿环节
4. 现在能执行哪些命令？
5. 一稿多吃怎么操作？

---

## 4. 分阶段路线

| 阶段 | 范围 | 验收 |
|---|---|---|
| **P0（本次落地）** | 全局入口；非流式多轮对话；系统自述注入；可执行建议按钮；命令 Tab 保留；3–5 空态建议；fallback 回答；移动端抽屉 | build/tsc 通过；无 key 也能问答和跳转；⌘K 与按钮可开；24 条命令仍可搜索执行 |
| **P1** | SSE 流式输出；打字机与停止生成；@ 提及页面/命令；按 workspace 拉真实数据摘要；回答中多动作批量执行确认；真机 e2e | 流式可见；上下文更精准；批量动作可审计 |
| **P2** | 侧向 artifact/成果面板；多模态截图/文件上下文；长期记忆与个性化；MCP/外部工具；Copilot 主动提醒与任务编排 | 能跨会话记得偏好；能处理文件；能主动推进任务 |

---

## 5. 风险与回滚

| 风险 | 表现 | 缓解 |
|---|---|---|
| 模型不可用 / 无 API key | 回答为空，用户以为坏了 | 后端 fallback 关键词答案；显示来源标识；P1 加健康状态 |
| 回答编造命令 ID | 按钮点击无反应 | 前端只在 `allCommands` 命中时渲染按钮；system prompt 明确禁止编造 |
| 危险命令误触 | 页面操作不可逆 | 复用 `danger`/`confirm` 二次确认，按钮文案显示“需确认” |
| 上下文泄露 | 把不该给模型的内容注入 system | P0 只注入路由/环节/命令元数据，不注入 token/用户隐私/库内容 |
| 与并行代理冲突 | 改到 AppSidebar/library/sources 等被占用文件 | 严格按允许写作用域，只改 Copilot 相关文件 |
| ⌘K 行为变化引起老用户不适 | 习惯命令搜索的用户找不到列表 | 面板内“命令”Tab 一键进入，入口和快捷键不变，只换默认模式 |
| 流式延迟体验 | 非流式等待数秒 | P0 加 loading 态；P1 SSE |
| 移动端遮挡 | 面板高度/键盘冲突 | bottom sheet + max-h + 内部滚动；输入框吸底 |

回滚策略：所有 P0 改动集中在列出的允许文件；回滚时把 `useCommandPalette.ts` 的 ⌘K handler 改回 `palette.toggle()`，Provider/Topbar/layout 去掉 Copilot 入口并恢复 `CommandPalette.vue` 挂载，删除新增 copilot 组件与接口即可。命令注册表和 24 条命令本身保持兼容，不受回滚影响。
