# Agentic Copilot 调研与落地方案（元弈梦媒）

> 调研日期：2026-12-13
> 面向读者：下一个负责实现「全局 AI 副驾」的工程师 / Agent
> 性质：调研 + 架构设计文档。**本轮不改代码**。
> 用户原话（需求定性）：*"我要的是有个全局输入框，全局语音，可以通过本地桥接的agent打通ai，来操控网页上所有的功能……你做的顶多就是个快速跳转，没有任何的ai能力"*；*"这是个很大的规划，派个子代理先调研各大平台，然后再写文档，最后执行"*。

---

## 0. 结论先行

**推荐架构一句话**：把现有「问答副驾」重构为 **全局入口（输入框 + 语音）→ OpenAI-compatible Tool Calling 意图层 → 本地桥接 Agent 规划器（plan & execute / Saga 补偿）→ Action Registry（映射 useCommands + 页面筛选/成稿 API）→ 执行器 + 进度反馈 + clarify 澄清引导** 的闭环；AI 输出结构化 `tool_calls` 数组，前端执行后把结果回填，多轮直到任务完成。

**为什么现有 Q&A 副驾不够**（源码实证，见 `apps/web/app/composables/useCopilot.ts`、`apps/web/app/components/copilot/CopilotPanel.vue`、`apps/api/src/common/ai.controller.ts`、`apps/api/src/common/ai.service.ts:92-129`、`apps/web/app/composables/useCommands.ts`）：

- 现有协议是「AI 在**自然语言文本里写** `建议操作：[命令ID]` / `建议导航：/path`，前端用正则 `parseMessage()` 解析成按钮」（`CopilotPanel.vue:347-373`）——这是**提示词约定的伪结构**，不是模型原生结构化输出，模型一改写法就解析失败，且一次只能吐「建议」，**AI 自己不执行任何动作**。
- 没有 `tools` 参数、没有 `tool_calls`、没有结果回填、没有多轮；`AiService.chat()` 只 `messages:[system,user]` 单次请求取 `choices[0].message.content`（`ai.service.ts:111-125`）。
- 24 条命令（`useCommands.ts`）只是给 AI 的「菜单文案」，AI 不能代理调用；用户还得自己点按钮——这正是用户说的「顶多是快速跳转」。
- 没有模糊话术解析（平台/关键词/时间/筛选的结构化槽位）、没有语音、没有用户习惯注入、没有执行进度、没有澄清选项、没有失败恢复。

**用户两个场景的验收标准**：

1. 输入「帮我找抖音，关于 codex 的，要最近的，低粉爆款」→ AI 必须**自动**跳到选题页并把筛选条件设好（platform=抖音、keyword=codex、days=最近、angle=低粉爆款），而不是回一段说明文字或一个跳转按钮。
2. 语音快捷键 → 说「找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿」→ AI **多步执行**：搜索话题 → 按用户习惯选一个 → 成稿；不懂习惯时用**选项卡片一步步澄清**，用户点选后继续执行。

> 补充要求（用户插话）：① **tool calling** 必须是 OpenAI-compatible `tools`/function calling 的结构化 `tool_calls` 数组 → 前端 Action Registry 执行 → 结果回填多轮，这是核心；② **sag2** 按 Saga 长事务编排/补偿模式处理多步失败恢复（步骤状态机 + 补偿 + 断点续跑），同时核查其是否另有特指（见 §7）。

---

## 1. 平台能力对比表

> 全部链接为真实来源；因本环境出网受限，以下能力描述来自搜索引擎返回的官方文档摘要 / 多源共识，行文中标注「摘要」的表示依据摘要而非逐字读取正文。

| 平台 | 入口 | 意图结构化 | 多步执行 | 语音 | 澄清引导 | 可借鉴点 |
|---|---|---|---|---|---|---|
| **OpenAI Chat Completions / Responses API** | `tools` 参数传入函数定义 | 原生 `tool_calls`（name + JSON arguments + call_id）；[Function calling 指南](https://developers.openai.com/api/docs/guides/function-calling)（摘要）、[Responses API](https://platform.openai.com/docs/guides/migrations) | 模型提出 tool_call → 应用执行 → 以 `tool` role 回填 → 模型继续；Responses API 支持 `previous_response_id` 续接 | [Realtime / Whisper STT](https://platform.openai.com/docs/guides/speech-to-text)（摘要） | 靠约定一个 `ask_user` 工具 | **本项目协议基线**：`call_id` 回填机制、并行 tool calls |
| **Anthropic Claude Tool Use** | Messages API `tools` | `tool_use` block（name/input）+ `input_schema`；[Tool use 文档](https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/overview)（摘要，[镜像](https://anthropic-claude-docs.mintlify.app/en/docs/agents-and-tools/tool-use/overview)） | tool_result 回填循环；「模型只提出、应用才执行」的契约最清晰 | 无原生，外接 | 无原生 | 强调「**模型不自己执行**」，执行权在应用侧——安全模型可照搬 |
| **Google Gemini Function Calling** | `functionDeclarations` | 结构化 `functionCall` part；[Gemini 官方指南](https://ai.google.dev/gemini-api/docs/function-calling)（摘要，[AI Studio 版](https://aistudio.google.com/docs/function-calling)） | 支持 automatic function calling 多轮 | 无原生 | 无原生 | OpenAPI 兼容 JSON Schema 定义工具，schema 可复用 |
| **Vercel AI SDK（generateText/streamText）** | `tools` + Zod schema | TS 工具定义 + 自动解析 | `stopWhen`（旧称 `maxSteps`）自动多轮直到无 tool call；[AI SDK 文档](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)（摘要） | 可接 Web Speech | 可定义 clarify 工具 + `useChat` 渲染 | **前端工具循环范式**：`useChat` 自动渲染工具调用、流式、状态；可参考其 `stopWhen` 终止条件设计 |
| **ReAct / LangGraph** | 图状态机 | Thought→Action→Observation 交错 | 官方 prebuilt ReAct agent + checkpointer 提供状态持久化与断点；[LangGraph](https://www.langchain.com/langgraph)、[中断续跑讨论](https://forum.langchain.com/t/designing-a-react-agent-in-langgraph-with-tools-and-interruptible-journeys/2272)（摘要）、[human-in-the-loop](https://langchain-ai.github.io/langgraph/how-tos/human_in_the_loop/)（摘要） | — | `interrupt()` 暂停等待人确认 | **Saga 状态机 + 断点续跑的思想来源** |
| **OpenAI Assistants / Responses API** | 托管 thread / previous_response_id | 托管 tool calls | 服务端托管多轮与状态 | Realtime | 需自定义 | 托管状态减少前端负担，但本地桥接场景未必可用 |
| **GitHub Copilot Agent / Plan Mode** | IDE / Copilot app prompt | tool permission 分层 | Interactive 模式可交互；工具权限控制何时询问；[Plan mode](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/use-copilot-agents/use-plan-mode)、[Agent sessions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions)（摘要） | — | 计划先审后改、工具权限提示 | **二次确认/权限分级 UI** 范本 |
| **v0 Agent** | prompt | 结构化请求 | 可暂停等待用户决策并继续；[Handling Agent Interactions](https://v0.app/docs/api/v2/guides/handling-agent-interactions)（摘要） | — | 官方 guide 明确「pause → 收集用户回应 → resolve → 继续」 | **clarify 中断-恢复协议** 直接参考 |
| **Web Speech API（SpeechRecognition）** | 浏览器 `new SpeechRecognition()` | 语音转文字 | continuous/interimResults 配置 | ✅ 原生（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)、[使用指南](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API)，摘要：非 Baseline，部分浏览器不支持） | — | **全局语音首选**：零后端、低延迟；注意兼容回退 |
| **Whisper / OpenAI STT API** | 上传音频 | 文本 | — | ✅ 高准确率（[官方](https://platform.openai.com/docs/guides/speech-to-text)，摘要） | — | Web Speech 不可用时的回退；走后端，注意本地桥接一致性 |
| **mem0 / Cursor rules / Notion AI** | 记忆层 / 规则文件 / 知识库 | 偏好结构化注入 | — | — | — | **用户习惯注入**：mem0 跨会话记忆（[mem0](https://mem0.ai/)、[GitHub](https://github.com/mem0ai/mem0)）；Cursor rules；Notion「共享大脑」（[Notion](https://www.notion.com/zh-cn)） |
| **Manus / 豆包·扣子 / 通义 / Kimi / 剪映·即梦** | 对话/工作流/创作入口 | 中文意图解析 + 工具编排 | Manus 主打「执行引擎」（[manus.im](https://manus.im/)）；扣子/通义为智能体平台（[扣子](https://www.coze.cn/)、[阿里云百炼 Agent Studio](https://www.aliyun.com/product/agent-studio)、[千问智能体](https://www.qianwen.com/chat/agents)）；Kimi K3.1 主打 agent 任务（[kimi.com](https://www.kimi.com/)） | 部分支持语音 | 自然语言追问为主 | **中文「说一句话帮你干活」体验范本**：先把模糊话术翻成结构化任务，再执行；剪映/即梦的「一句话成片」验证了创作场景可行性（[剪映](https://www.capcut.cn/)） |
| **OpenAI Operator / Claude Computer Use / browser-use** | 屏幕/浏览器操控 | 视觉+DOM 定位 | 多步点击 | — | — | **不采用真实点击屏幕**：Web 应用内应走应用内 Action Registry（见 §3 论证）；browser-use（[文档](https://docs.browser-use.com/open-source/introduction)、[GitHub](https://github.com/browser-use/browser-use)）、[Claude Computer Use](https://www.anthropic.com/news/3-5-models-and-computer-use)（摘要）仅作能力边界参考 |

---

## 2. 现状与目标差距（源码级）

| 维度 | 现状 | 目标 |
|---|---|---|
| AI 协议 | 文本里写 `建议操作：[cmd]` → 正则解析（`CopilotPanel.vue:347`） | 模型原生 `tool_calls` 数组 → Action Registry 执行 |
| 执行 | 用户手点按钮 / 导航 | AI 代理执行，前端只做确认与进度展示 |
| 多步 | 无 | plan & execute，循环回填直到完成 |
| 意图槽位 | 无 | 平台/关键词/时间/筛选/习惯 结构化参数 |
| 语音 | 无 | 快捷键唤起 → STT → 同一管线 |
| 澄清 | 无 | `clarify` 工具 → 选项卡片 → 用户选 → 续跑 |
| 失败恢复 | `try/catch` 一句兜底文案（`useCopilot.ts:146-152`） | Saga 状态机 + 补偿 + 断点续跑 |
| 桥接 | `AI_LOCAL_AGENT=codex` 走 `spawn codex exec`（`ai.service.ts:62-90`） | 保留该通道；新增结构化 tool protocol 经本地桥接 |

现有可复用资产（**不要重写**）：

- `useCommands.ts`：`AppCommand`（id/title/group/run/confirm/danger）+ `CommandBridge`（navigate/refresh/newDraft/startCollect/openImport/...）+ `registerCommand`。`run` 由 Provider 在 setup 内注入，脚本外不碰框架上下文——这正是 Action Registry 的执行底座。
- `useSourcesFilter.ts`：`SourcesFilterState`（platforms/keyword/angle/source/kind/days/sort/keywords/limit）+ `SOURCE_PLATFORMS`、`ANGLE_OPTIONS`（含「低粉爆款」）、`DAYS_OPTIONS`（含「近 24 小时/近 7 天/近 30 天」）——场景 1 的筛选参数有现成枚举。
- `sources.controller.ts`：`GET /workspaces/:id/sources`、`POST /collect`、`POST /topics`、`POST /:sid/save`、`POST /:sid/extract` 等。
- `writing.controller.ts`：`POST /workspaces/:id/writing`、`POST /writing/quote`、`POST /contents/:cid/revisions`——场景 2 的成稿落点。
- `plugins/local-agent-bridge/manifest.json`：声明把 codex/opencode 作为写作引擎，对应 `AI_LOCAL_AGENT=codex`。

---

## 3. 目标架构（文字版）

```
┌─────────────────────────────────────────────────────────────────────┐
│ 全局入口层                                                          │
│  • 全局输入框（Cmd/Ctrl+K 或新快捷键，替代/升级现有 CopilotPanel）   │
│  • 全局语音按钮/快捷键 → SpeechRecognition(continuous/interim) → 文本 │
│  • 统一 emit: UserIntent{rawText, route, audio?}                    │
└───────────────────────────┬─────────────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│ 意图 / 工具调用层（结构化，核心）                                   │
│  • 语言模型以 OpenAI-compatible tools 返回 tool_calls[]             │
│    （不再从文本正则解析；彻底删除「建议操作：[cmd]」协议）          │
│  • 槽位抽取归入工具参数：platform/keyword/days/angle/topicId/...    │
│  • 本地桥接 AI：请求 → ai.service.ts → codex/opencode 兼容端点       │
└───────────────────────────┬─────────────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Agent 规划器（plan & execute；Saga 编排器）                         │
│  • 生成 Plan{steps[]}，逐步 dispatch tool_call                       │
│  • 步骤状态机 pending→running→succeeded/failed→compensated           │
│  • 失败：补偿动作 + 断点续跑（见 §7 Saga）                          │
│  • 缺参数/不懂习惯：产出 clarify 工具调用 → 暂停等待用户选项          │
└───────────────────────────┬─────────────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Action Registry（唯一动作真源，服务端白名单）                       │
│  • 每个 Action = {schema, executor, confirmRequired, compensation}  │
│  • 映射：导航→useCommands(nav.*)、页面操作→CommandBridge、           │
│    筛选→useSourcesFilter + sources API、成稿→writing API、           │
│    语音→SpeechRecognition 控制、clarify→UI 选项卡片                  │
│  • 服务端按 id 校验；前端仅执行注册过的动作，杜绝任意指令注入        │
└───────────────────────────┬─────────────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│ 执行器 + 进度反馈 + 澄清引导                                        │
│  • 每步 instrument 事件 → UI 时间线（「正在筛选抖音/codex…」）       │
│  • confirmRequired → 二次确认弹窗（危险/写操作）                     │
│  • clarify → 渲染 2-4 个选项卡片，用户点选 → 作为 tool_result 回填    │
│  • 结果回填 → 规划器继续下一步 → 全部完成 → 汇总结束                 │
└─────────────────────────────────────────────────────────────────────┘
```

**为什么"操控网页上所有功能"用应用内 Action Registry，而不是真实点击屏幕（Operator/Computer Use 那套）**：元弈梦媒是自有 Web 应用，页面状态（筛选条件、草稿、任务）都在组件和 API 里；DOM 点击方案对布局变化极脆弱、无法读取内部状态、速度和可审计性差、还会绕过业务校验导致数据不一致。Action Registry 直接调用现有 `CommandBridge.run` / sources API / writing API，稳定、可测、可加确认和补偿，并能用服务端白名单防提示注入。**结论**：Web 应用内部一律走 action registry；只有确需操作第三方/外部页面时才考虑 browser-use 类方案（本项目 P0-P2 不需要）。

---

## 4. Action / Tool Schema 定义（TypeScript，可直接落地）

### 4.1 核心类型

```ts
// shared/agentic/types.ts —— 前后端共享（建议放 apps/api/src/agentic/schema.ts 并前端镜像）

export type AgentActionType =
  | 'navigate'       // 页面跳转（复用 nav.* 命令）
  | 'setFilter'      // 设置选题筛选（场景1核心）
  | 'collect'        // 按规则采集
  | 'searchTopics'   // 搜索/列出话题候选
  | 'selectTopic'    // 选中一个话题
  | 'generateDraft'  // 成稿（场景2核心）
  | 'saveDraft'      // 保存稿件/修订
  | 'importMaterials'// 打开/执行素材导入
  | 'voiceStart' | 'voiceStop'   // 语音开关
  | 'clarify'        // 缺参数/不懂习惯 → 选项卡片
  | 'notify';        // 纯进度/结论播报（不改变状态）

export interface ClarifyOption {
  id: string;
  label: string;       // 选项标题，如「偏干货教程」
  description?: string; // 每项后果/说明，参考 v0/agentic-ux「ask in options」
}

export interface AgentAction {
  id: string;                    // 本次调用唯一 id（对应 OpenAI tool_call.id / call_id）
  type: AgentActionType;
  params: Record<string, unknown>;
  confirmRequired?: boolean;     // 写操作/危险动作必须二次确认
  /** Saga 补偿：失败时回滚该动作所需的反向动作 id + 参数 */
  compensation?: { type: AgentActionType; params: Record<string, unknown> };
}

// 模型侧 tool_call（OpenAI-compatible）
export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: AgentActionType; arguments: string }; // arguments 为 JSON 字符串
}

// 回填给模型的工具结果
export interface ToolResultMessage {
  role: 'tool';
  tool_call_id: string;
  content: string; // JSON 序列化 {ok, data?, error?, stepStatus?}
}

// 执行进度事件（SSE 推给前端时间线）
export interface StepEvent {
  planId: string;
  stepId: string;
  action: AgentActionType;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'compensated' | 'skipped';
  message: string;         // 中文进度，如「正在按低粉爆款筛选抖音/codex…」
  at: number;
}

// 计划（Saga 实例）
export interface AgentPlan {
  planId: string;
  userId: string;
  steps: AgentAction[];
  cursor: number;          // 断点续跑位置
  status: 'planning' | 'running' | 'awaiting_clarify' | 'awaiting_confirm'
        | 'compensating' | 'completed' | 'failed';
  history: StepEvent[];
}
```

### 4.2 首批暴露的原子动作（16 个；结合现有命令 + sources + library + writing + 语音 + clarify）

| # | tool name | 关键 params | 映射到现有能力 | confirm |
|---|---|---|---|---|
| 1 | `navigate` | `{path: '/sources'|'/writing'|...}` | `useCommands` 的 `nav.*` → `CommandBridge.navigate` | 否 |
| 2 | `setFilter` | `{platforms: string[], keyword?: string, days?: '近 24 小时'|'近 7 天'|'近 30 天'|'全部', angle?: '低粉爆款'|'上升热点'|'今日热搜'|'全部', sort?: 'heat'|'ratio'|'new'}` | `useSourcesFilter.ts` 的 `SourcesFilterState` | 否 |
| 3 | `searchTopics` | `{keyword, days?, platforms?, limit?}` | `POST /workspaces/:id/sources/topics` + `GET /sources` | 否 |
| 4 | `selectTopic` | `{sourceId: string, reason?: string}` | `GET /sources/:sid` + 选中态 | 否 |
| 5 | `collect` | `{keywords?: string, limit?: number}` | `page.collect` / `POST /sources/collect` | **是**（消耗积分） |
| 6 | `saveSource` | `{sourceId: string}` | `POST /sources/:sid/save` | 否 |
| 7 | `generateDraft` | `{topicId?, title?, mode:'rewrite'|'original'|'continuation', goals?, styleProfileId?}` | `POST /workspaces/:id/writing` + `AiService.write` | **是**（写操作/额度） |
| 8 | `saveDraft` | `{contentId, body}` | `POST /contents/:cid/revisions` | 否 |
| 9 | `newDraft` | `{}` | `page.newDraft` | 否 |
| 10 | `importMaterials` | `{urls?: string[]}` | `page.import` / `POST /sources/import` | 否 |
| 11 | `refresh` | `{}` | `page.refresh` | 否 |
| 12 | `toggleTheme` | `{}` | `tool.theme` | 否 |
| 13 | `copyUrl` | `{}` | `tool.copyUrl` | 否 |
| 14 | `voiceStart` | `{lang?: string, continuous?: boolean}` | `SpeechRecognition.start()` | 否 |
| 15 | `voiceStop` | `{}` | `SpeechRecognition.stop()` | 否 |
| 16 | `clarify` | `{question: string, options: ClarifyOption[], context?: string}` | UI 选项卡片 + 回填用户选择 | 否 |

> 参数命名约定：平台 key 用 `SOURCE_PLATFORMS` 的 `douyin/xiaohongshu/wechat/x/youtube/other/saved`；其中文别名（抖音等）由工具 schema 的 description 告知模型，前端执行前归一化。时间「最近」归一化为 `days='近 7 天'`（可在 P1 由 clarify 确认具体范围）。

---

## 5. 两个用户场景完整时序

### 场景 1：一句模糊话术 → 自动筛选

用户输入：`帮我找抖音，关于 codex 的，要最近的，低粉爆款`

```
1. [入口] CopilotPanel 收到文本 → POST /copilot/agent/run {message, route:'/sources', history}
2. [规划器] 把当前可用工具 schemas + 用户习惯注入 system → 调本地桥接 AI（tool_choice=auto）
3. [AI] 返回 tool_calls（结构化，不是文本）：
   tool_call#1 {name:'navigate',      arguments:{"path":"/sources"}}
   tool_call#2 {name:'setFilter',     arguments:{"platforms":["douyin"],"keyword":"codex","days":"近 7 天","angle":"低粉爆款","sort":"heat"}}
4. [前端执行器] 顺序执行：
   - navigate → CommandBridge.navigate('/sources')；emit StepEvent(running→succeeded)
   - setFilter → 写入 useSourcesFilter.filters（或经页面暴露的 bridge.setSourcesFilter）；emit 进度「已筛选：抖音 · codex · 近7天 · 低粉爆款」
5. [回填] 每个 tool_call 结果作为 {role:'tool', tool_call_id, content:JSON.stringify({ok:true, visibleCount:N})} 回填
6. [AI 第二轮] 收到工具结果 → 输出最终 notify / 文本：「已为你筛出 N 条抖音 codex 低粉爆款」→ 结束（无新 tool_call → 终止循环）
7. [UI] 时间线展示 2 步进度 + 结果卡片；筛选状态真实生效（用户能看到列表已过滤）
```

关键点：AI **代替用户执行**了跳转和筛选两个动作，用户不需要再点任何「前往」按钮。

### 场景 2：语音长指令 → 多步 + 不懂习惯 → 澄清 → 继续成稿

用户语音（`voiceStart`→STT→文本）：`你帮我找今天关于 gpt 6.3 的模型话题，帮我选一个然后成稿，你来通过我的习惯来做这个成稿的动作`

```
1. [语音] Cmd+Shift+空格 → voiceStart → SpeechRecognition(continuous, interimResults=true, lang='zh-CN')
   → onresult 累计最终文本 → voiceStop → 作为 message 进入同一 agent 管线
2. [规划器] 生成 3 步计划：searchTopics → selectTopic → generateDraft
3. [AI tool_call#1] searchTopics {keyword:'gpt 6.3', days:'近 24 小时', limit:5}
   → 前端执行 → 回填 5 个候选话题（标题/来源/热度）
4. [AI tool_call#2] selectTopic {sourceId:'<top1>', reason:'热度最高且符合今日'} → 回填选中结果
5. [AI tool_call#3] generateDraft {topicId:'<id>', mode:'original', goals:[...]} ——但：
   用户习惯未知（无 styleProfile / 首次使用）
6. [规划器拦截] 不直接执行写操作；AI 产出：
   clarify {question:'还没摸清你的成稿习惯，先选一个：',
            options:[{id:'dry',label:'干货教程风',description:'步骤清晰，偏理性'},
                     {id:'story',label:'个人经历风',description:'第一人称，带故事'},
                     {id:'sharp',label:'观点犀利风',description:'先抛结论，强钩子'}]}
   → plan.status='awaiting_clarify'
7. [UI] 渲染 3 个选项卡片；用户点「干货教程风」
8. [回填] {role:'tool', tool_call_id:<clarify id>, content:JSON.stringify({ok:true, choice:'dry'})}
   → 同时把该选择记入用户习惯（见 §8），plan.status='running'
9. [AI 第二轮 tool_call] generateDraft {topicId, mode:'original', goals:['干货教程风'], styleProfileId:'<新保存>'}
   → confirmRequired=true → UI 二次确认 → 用户确认 → 执行 writing API
10. [回填] {ok:true, contentId:'<cid>', title:'...'} → AI 输出汇总结论
11. [UI] 时间线：搜索话题✓ → 选话题✓ → 澄清(用户选干货教程风)✓ → 成稿✓；展示稿件卡片，可跳转 /writing
```

关键点：**澄清是工具调用而非文本提问**，UI 渲染选项卡片，用户点选后作为 `tool_result` 回填，规划器从 `awaiting_clarify` 恢复继续——对应 v0 的 pause→resolve→continue 协议。

---

## 6. 本地桥接打通方案（两轮/多轮协议）

现状：`AiService.chat()` 在 `AI_LOCAL_AGENT=codex` 时 `spawn(codex exec ...)` 拿纯文本（`ai.service.ts:62-90`），否则走 `${OPENAI_BASE_URL}/chat/completions` 单次 `messages:[system,user]`（`ai.service.ts:111-125`）。要支持 tool calling，需新增结构化通道：

```
前端                     NestJS /copilot/agent/*          local-agent-bridge (codex/opencode)
 │ POST /copilot/agent/run                  │
 │ {message, route, history, planId?}       │
 ├─────────────────────────────────────────►│ 1. 组装 system（工具 schemas 摘要 + 用户习惯 + route）
 │                                          │ 2. 若本地桥接提供 OpenAI-compatible /v1/chat/completions：
 │                                          │    fetch(base + '/chat/completions', {messages, tools, tool_choice:'auto'})
 │                                          │    取 choices[0].message.tool_calls（结构化）
 │                                          │ 3. 若仍是 codex CLI 纯文本通道：
 │                                          │    在 prompt 中明确要求「仅输出严格 JSON tool_calls 数组」
 │                                          │    并以 JSON schema 校验/重试（P1 过渡，P2 优先兼容端点）
 │ ◄────────────────────────────────────────┤ 返回 {planId, tool_calls[], assistantText}
 │ 执行 Action Registry（带确认/进度）        │
 │ POST /copilot/agent/result                │
 │ {planId, results:[{tool_call_id,content}]}├─────────────────────────────────────────► 4. 把 tool results 作为 {role:'tool'} 追加到 messages，
 │                                          │    再调模型 → 得到下一轮 tool_calls 或最终文本
 │ ◄────────────────────────────────────────┤ 返回下一轮 tool_calls / done
 │ ...循环（服务端 SSE 推 StepEvent）...      │
```

要点：

- **tools 定义服务端持有并校验**：前端不传可执行代码，只传 `planId` + 结果；后端按 tool name 白名单校验参数（Zod/JSON Schema），防提示注入诱导执行未注册动作。
- **call_id 一致性**：每个 tool_call 必须带 `id`，回填必须用同一个 `tool_call_id`（OpenAI 约定）；Saga 步骤也以它为幂等键。
- **本地桥接两种形态**：① 若 codex/opencode 暴露 OpenAI-compatible HTTP 端点（用户提示的「本地桥接 agent」目标形态），直接传 `tools`；② 若只有 CLI 文本，P1 用「JSON-only tool_calls + schema 校验 + 失败重试 1 次」过渡，P2 推动桥接暴露兼容端点。
- **闭环终止条件**：模型输出无 tool_call（纯文本）则 `done`；或达到 `maxSteps`（建议 8，参考 AI SDK `stopWhen`）强制收尾并提示用户。
- **进度通道**：每步执行 emit StepEvent，走 SSE（P2）或轮询 `GET /copilot/agent/plan/:id`（P0/P1）。

---

## 7. 多步执行与失败恢复：Saga 编排（含 "sag2" 辨析）

### 7.1 主解读：Saga 长事务编排 / 补偿模式（用户语境）

用户要的「找话题→选一个→成稿」是跨多步、跨多个原子动作的链路，任一步失败不能整体崩掉。业界标准解法是 **Saga 模式**（[microservices.io](https://microservices.io/patterns/data/saga.html)、[Azure Architecture Center](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga)、[AWS Prescriptive Guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/saga-orchestration.html)）：把长事务拆成一系列**本地事务 + 补偿事务**，编排器（orchestrator）coordina；某步失败时按逆序执行补偿动作回滚已完成步骤。

落地设计：

```ts
// 每个动作的补偿映射（在 Action Registry 注册时声明）
const registry = {
  navigate:     { run: bridge.navigate,           compensate: (p) => bridge.navigate(p.prevPath) },
  setFilter:    { run: applyFilter,               compensate: (p) => applyFilter(p.prevFilter) }, // 恢复旧筛选
  selectTopic:  { run: select,                    compensate: () => clearSelection() },
  generateDraft:{ run: writingApi.create,         compensate: (p) => writingApi.discard(p.contentId) }, // 删草稿
  clarify:      { run: showOptions,               compensate: () => closeOptions() },
  // ...
};
```

- **正向**：`cursor` 指向当前步；成功记录 `StepEvent(succeeded)` 与 `beforeSnapshot`（用于补偿），cursor++。
- **失败**：`plan.status='compensating'`，对 `cursor` 之前已成功的步骤**逆序**执行 `compensation`；全部补偿完成标记 `compensated`，给用户「已回滚到执行前状态」的提示。
- **断点续跑**：每步结果 + 快照持久化（服务端 state store / 前端 localStorage）。进程重启后用同一 `planId` 恢复，从 cursor 继续或从补偿点继续，不重复已完成的工作（参考 [checkpoint/resume/sagas](https://reliable.sammuthu.com/checkpoints/)、[go-saga 的 Resume 语义](https://github.com/Urthella/go-saga)，摘要）。
- **与工具循环结合**：Saga 编排器即 Agent 规划器；`clarify`/`confirm` 是「挂起态」而非失败，不触发补偿，用户回应后从挂起点继续。

### 7.2 "sag2" 是否另有特指（核查结论）

联网发现 **SAG2** 确实是一个真实技术名，但与 Saga 事务模式**不是一回事**：

- **Zleap-AI 的 SAG2**：一种「零向量、纯文件」的知识库检索方案，直接用原文建关键词索引、检索时不调用 LLM，主打极速与低成本。来源：[SAG2 官网](https://www.zleap.com/technology/sag2)、[SAG2 Benchmark](https://github.com/Zleap-AI/SAG-Benchmark)、[知乎发布文](https://zhuanlan.zhihu.com/p/2099152091512161707)（摘要）。
- **判断依据**：用户是在「多步 agent 执行、找话题→选一个→成稿、中途失败不能崩」的语境里提「sag2」，紧接着谈的是执行可靠性；而 SAG2 检索技术与「多步失败恢复」无直接关系。因此**主解读取 Saga 编排/补偿模式**；但 SAG2 可作为 P3 的可选增强——把用户习惯/历史成稿做成纯文件关键词索引，供 recall 阶段低延迟检索（如果后续要引入本地知识库）。

> 落地建议记法：文档与代码中统一用 `SagaCoordinator` 命名编排器，避免和 `SAG2` 检索技术混淆。

---

## 8. 用户习惯 / 记忆注入

目标：场景 2 的「按我的习惯成稿」要有可注入的偏好源。

- **来源**：① 用户在 clarify 选项里的历史选择（如「干货教程风」）；② IP 风格页（`/styles`）已有的风格分析；③ 历史稿件的高频 goals/avoid 词；④ 常用平台与筛选偏好。
- **存储**：P1 先用后端用户偏好表 / `localStorage` 的简单 profile（`{preferredStyle, commonPlatforms, writingGoals, avoidWords}`）；P2 可接 [mem0](https://mem0.ai/) 类记忆层做跨会话个性化（摘要：跨会话记住用户并返回相关上下文）。
- **注入方式**：在调用模型前拼入 system：`[用户习惯]\n- 成稿风格偏好：干货教程风\n- 常用平台：抖音\n- 规避词：...`；同时作为 `generateDraft` 的默认 params（`styleProfileId`）。
- **隐私**：习惯数据属于用户私有，注明可在设置里清除；不把 A 用户的习惯注入 B 用户。

---

## 9. 分阶段落地

### P0 — 最小闭环（输入框 + 工具调用 + 场景 1）

- 新增 `POST /copilot/agent/run` + `/result`：服务端持有 tools schema，走 `AiService` 的结构化通道（若本地桥接暂无兼容端点，用 JSON-only tool_calls 过渡）。
- 前端：把 `CopilotPanel` 的 chat 入口改为「发送即触发 plan」，删除 `parseMessage` 文本正则依赖；实现 Action Registry 的前 4 个动作（navigate、setFilter、searchTopics、notify）。
- 打通 `setFilter` → `useSourcesFilter`（通过 Provider 注入 bridge.setSourcesFilter），确保筛选**真实生效**。
- 验收：输入场景 1 的话术，页面自动跳到 /sources 并筛出抖音/codex/近7天/低粉爆款列表，UI 显示 2 步进度。

### P1 — 语音 + 多步 + 澄清 + 场景 2 + Saga

- 全局快捷键 + `SpeechRecognition`（continuous/interimResults，兼容回退到输入框粘贴）。
- 规划器支持多步 plan、clarify 工具 + 选项卡片、confirmRequired 二次确认。
- Saga 状态机：`pending→running→succeeded/failed→compensated`、beforeSnapshot 补偿、本地持久化断点续跑。
- 扩充动作到全部 16 个；打通 writing API 成稿；用户习惯 profile 注入。
- 验收：场景 2 全流程跑通，含首次「不懂习惯 → 选项 → 用户选 → 继续成稿」，且某步失败可见补偿与续跑。

### P2 — 记忆 + 流式 + SSE

- 流式 tool_calls（SSE 推 token + StepEvent），进度实时化。
- mem0 / IP 风格联动做用户习惯自动沉淀；模型侧优先走本地桥接 OpenAI-compatible 端点（去掉 JSON 过渡）。
- 计划模板化：常见任务（找爆款、成稿、一稿多吃）预置 plan 模板，减少模型规划负担。

---

## 10. 风险与技术选型建议

| 风险/选型 | 建议 |
|---|---|
| 流式 vs 非流式 | P0/P1 用非流式（一次返回 tool_calls，简单可靠）；P2 上 SSE 流式（AI SDK `streamText` 范式），把 StepEvent 与 token 同通道推送。非流式首版更容易调试 schema 与补偿。 |
| 工具的「模型输出可执行指令」安全 | 服务端白名单 + 参数 schema 校验；`confirmRequired` 覆盖所有写/危险动作（collect、generateDraft）；前端只执行注册过的 action id；不让模型传代码或任意 URL 执行。 |
| 提示注入 | 页面内容/搜索结果一律视为不可信数据，不进 system 指令；工具结果作为 data 回填，不作为命令。 |
| 本地桥接能力参差 | 优先 OpenAI-compatible 端点；CLI 文本通道用 JSON schema 强校验 + 1 次重试；失败 fallback 到云端 provider 或模板（沿用 `AiService` 现有 fallback）。 |
| 无限循环 / 跑偏 | `maxSteps=8` 上限；每步超时；重复相同 tool_call 检测；用户可随时「停止计划」。 |
| Saga 补偿不完美 | 不是所有动作都可逆（如已消耗的积分、已发出的通知）；这类动作标记 `compensation: none` 并在 UI 明示「不可撤销，需确认」。 |
| 语音兼容性 | Web Speech API 非 Baseline（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) 标注部分浏览器不支持）；检测失败时回退到 Whisper STT 或手动输入；中文识别用 `lang='zh-CN'`。 |
| 会话状态一致性 | planId + tool_call_id 贯穿前后端；以服务端 plan 状态为准，前端只做展示与确认。 |

---

## 11. 给实现 Agent 的交接清单

1. 先读本文 §2 现状与 §4 类型，在 `apps/api/src/agentic/` 新建 schema + coordinator + tools registry；前端在 `apps/web/app/composables/` 新建 `useAgenticCopilot.ts` 与 `copilotActions.ts`。
2. **保留**现有 `useCommands.ts`/`useSourcesFilter.ts`/writing API，通过 bridge 注入，不重写业务逻辑。
3. P0 严格按 §5 场景 1 的 7 步时序验收；P1 按场景 2 的 11 步（含 clarify）验收。
4. 删除/弃用 `CopilotPanel.vue` 的 `parseMessage` 文本协议——新架构里动作只来自 `tool_calls`。
5. Saga 编排器命名 `SagaCoordinator`，与 `SAG2` 检索技术区分；补偿动作在注册工具时一并声明。
6. 所有来源链接已在文中给出；若出网可用，优先逐字核对官方文档（本环境出网被 DNS 拦截，证据以搜索摘要为准）。

---

*文档结束。本轮未修改任何代码，未执行 git commit。*
