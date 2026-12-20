# Copilot 一句话闭环（选题 → 成稿 → 成片）调研与规格

> 调研范围：`metadream-media`（Nuxt4 + NestJS，元弈梦媒 MetaDream）
> 触发问题：用户原话（m02846 第 2 条）——「全局的 ai 助手，没有达到目的，只是跳转了选题……我是说『找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿』，然后对话里的文案需要有复制，删除，编辑，重新发送等功能，你派个子代理先调研各大平台，然后在写文档，最后执行」。补充强调：「多做 spec，e2e，要保证功能的完整性，目的用 ai 助手可以一句话完成选题，成稿，成片」。
> 本文只做调研与规格，不含代码改动。文中所有 `文件:行号` 均为本地源码复核结果。

---

## 0 结论先行

1. **一句话只跳转、不成稿的根因已经定位，是三层叠加，不是单一 bug。**
   - 规则兜底 `ruleBasedToolCalls()` 只产出 `navigate(/sources) + setFilter`，从不产出 `searchTopics/selectTopic/generateDraft`（`apps/api/src/agentic/agentic.service.ts:334-391`）。用户那句话含「找/话题/选题」，命中规则，直接走兜底，链路停在筛选。
   - 模型通道 `AiService.chat` 被 6s 超时抢跑（`agentic.service.ts:271-276`），本地 `codex` 通道默认 90s（`apps/api/src/common/ai.service.ts:50-53, 63-91`），几乎必然超时 → `text=''` → 触发规则兜底。所以真实链路「模型规划」在多数环境里根本没跑。
   - 前端 mock planner 的分支彼此矛盾：成稿分支识别 `/成稿|按我的习惯|选一个/` 会先发 `clarify`（`useAgenticCopilot.ts:550-562`），但筛选分支识别 `找/选题` 会落到 `filter`（`:566-586`）；那句话同时命中两者。实战以后端为准——后端返回 200 的「筛选」plan，前端直接用它，mock 根本不启用（mock 仅在后端 404 时兜底，`useAgenticCopilot.ts:594-604`）。最终用户看到的就是「只跳转选题」。

2. **16 个原子动作里已经有 `searchTopics / selectTopic / generateDraft / clarify`，但缺成片动作，且 `styleProfileId` 是一条死参数。**
   - `AgentActionType` 无 production/成片类动作（`apps/api/src/agentic/schema.ts:3-14`），`TOOL_REGISTRY` 16 个动作同样无成片（`apps/api/src/agentic/tools.registry.ts:69-246`）。
   - `generateDraft.params.styleProfileId` 已声明（`tools.registry.ts:159`），但后端 `WritingDto` 没有该字段（`writing.service.ts:12-24`），`AiService.write/promptFor` 也没有习惯注入（`ai.service.ts:134-160`）；前端 `copilotActions.ts:287-295` 只是把它塞进请求体，服务端不消费。习惯数据实际散落在 `workspace_settings.writing_rules` 与 `ip_materials`，`style-intake` 的 `styles` 查询恒为 `LIMIT 0`、`profile` 恒为空对象（`settings.controller.ts:12-20`）。**当前无法真正「按我的习惯」成稿。**

3. **对话消息的操作（复制/删除/编辑/重发/重新生成/分支）在前端类型是缺失的。**
   - `AgenticCopilotMessage` 只有 `id/role/content/at/options/question/context/choice/pending`，没有 `parentId/version/retryOf/editable/deleted`（`useAgenticCopilot.ts:31-43`）。
   - `CopilotTurnBlock` 的 `defineEmits` 只有 `retry/navigate/clarify`（`CopilotTurnBlock.vue:74-78`），`retry` 仅是 `submit(turn.userText)`（`CopilotSurface.vue:200-202`），不是「编辑后重发」，更没有复制/删除/重新生成/分支。
   - 后端 controller 只有 `POST /copilot/agent/run` 与 `POST /copilot/agent/:planId/result`（`agentic.controller.ts:9-18`），没有消息级 REST 资源。

4. **目标是可实现的，但需要补四块：① 规则 planner 升级为「多步编排 + clarify + 习惯注入」；② 新增成片动作并串起 writing/production 的异步轮询；③ 服务端消息资源与操作 API（含版本/分支）；④ Saga 补偿从「只发事件」升级为「可执行反向动作」。** 本文 §3–§6 给出完整步骤序列、动作扩表、props/events、补偿矩阵与 ≥12 条 e2e 验收。

---

## 1 现状取证与根因（文件:行号）

### 1.1 一句话「找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿」到底走了哪条路

**后端入口与规划链**

- `apps/api/src/agentic/agentic.controller.ts:9-12`：`POST /copilot/agent/run` 接收用户消息；`:14-18`：`POST /copilot/agent/:planId/result` 回填 tool_result。无 confirm 独立端点，确认也是走 `/result` 带 `confirmed`。
- `apps/api/src/agentic/agentic.service.ts:82-120`：`run()` = `buildPrompt()` → `askModel(ruleFallback:true)` → `saga.dispatch()` → 读 `pendingInteraction()`。
- `agentic.service.ts:257-266`：`askModel()` 把 `SYSTEM_PROTOCOL + JSON.stringify(openAITools()) + 对话上下文` 拼成单条 prompt，要求 JSON-only tool_calls。
- `agentic.service.ts:271-276`：`Promise.race([this.ai.chat(...), 6s 超时])`。超时即 `catch { text='' }`（`:277-279`）。
- `agentic.service.ts:281-287`：`text.trim()` 为空且 `ruleFallback` → `ruleBasedToolCalls()`。
- `agentic.service.ts:334-391`：`ruleBasedToolCalls()` 全貌：
  - `:335-340` 取最后一条 user 消息，正则取「用户指令：」之后文本；无 `/找|筛选|搜|...|选题|.../` 就返回空。用户那句话含「找/话题/选题」，命中。
  - `:343-355` 平台别名，未识别默认 `douyin`。
  - `:357-365` `days`：`今天` →「近 24 小时」；`angle` 默认「全部」；`sort` 默认 `heat`。
  - `:368-375` 关键词：tokens 正则 `[A-Za-z][A-Za-z0-9._+#-]*` 会把 `gpt` 与 `6.3` 拆成两个 token，再拼成 `gpt 6.3`（这部分尚算正确）。
  - `:377-390` **只产出两个调用**：`navigate{path:'/sources'}` 与 `setFilter{platforms,days,angle,sort,keyword}`。没有 `searchTopics / selectTopic / generateDraft / clarify` 中任何一个。
- `agentic.service.ts:405-412`：`fallbackAnswer()` 在 `/成稿|写稿|话题|习惯/` 时会回答「我可以先搜索话题、让你选一个，再按你的习惯成稿……」——**只是一句话术，不改变状态、不推进 Saga**。

**SYSTEM_PROTOCOL 的意图与实际行为的落差**

- `agentic.service.ts:61`：协议文本明确要求「用户说『找话题→选一个→成稿』时，依次输出 `searchTopics → selectTopic → generateDraft`；不知道写作习惯时先输出 clarify」。
- `agentic.service.ts:60`：同一协议又规定「找 + 平台 + 关键词 + 最近 + 角度 → `navigate(/sources) + setFilter`」。
- 用户那句话同时命中两条规则，但真正的规划器（模型）超时，兜底只会执行第 60 行那条，于是**协议里写好的多步链在第 61 行，运行时从未生效**。

**前端 mock planner 的同类错误**

- `apps/web/app/composables/useAgenticCopilot.ts:550-562`：成稿分支的识别词是 `/成稿|写稿|写文案|按我的习惯|选一个/`，命中则发 `clarify` 卡片。
- `useAgenticCopilot.ts:566-586`：`text.includes('找') || text.includes('筛选') || text.includes('选题') || routePath === '/sources'` 的场景 1 分支。
- 由于 `:550` 的 `if` 先判断、`:566` 是 `else if`，但 mockPlan 在 **后端 404 才启用**（`useAgenticCopilot.ts:594-604` `requestRun` catch → mockPlan），且真实后端这次返回了 200 的筛选 plan，实战以后端为准；即便前端 mock 生效，那句话也会先命中 `:550` 的成稿分支（因为含「成稿/按我的习惯/选一个」），后端与前端在这一点上行为不一致，本身也是一个待统一的缺陷。
- `apps/web/app/components/copilot/CopilotSurface.vue:153-158`：该句正是第 2 条建议按钮示例，用户一点就复现「只跳转」。

### 1.2 Saga 执行链与 confirmRequired 卡点

- `apps/api/src/agentic/schema.ts:22-29`：`AgentAction` 含 `confirmRequired?` 与 `compensation`。
- `apps/api/src/agentic/schema.ts:56-64`：`AgentPlan` 含 `cursor`、`status`（`planning/running/awaiting_clarify/awaiting_confirm/compensating/completed/failed`）、`history`。
- `apps/api/src/agentic/saga.coordinator.ts:47,51`：`plans` 是进程内 `Map`，注释标注 P2 才做持久化；服务重启即丢计划。
- `saga.coordinator.ts:86-140` `dispatch()`：校验工具白名单与参数、动作去重、`maxSteps=8`（`:40`）；`confirmRequired` 直接取自工具注册（`:128`），补偿动作深拷贝（`:129`）。
- `saga.coordinator.ts:157-165` `pendingInteraction()`：`clarify` 未 applied 或 `confirmRequired && !confirmed` → 挂起。
- `saga.coordinator.ts:181-235` `applyResult()`：
  - `:193-197` `confirmRequired` 且 `confirmed===undefined` → 状态 `awaiting_confirm`，返回「需要二次确认」，不推进。
  - `:198-204` `confirmed===false` → 标记 skipped 并推进 cursor。
  - `:205` `confirmed===true` → `step.confirmed=true` 后继续。
  - `:209-215` clarify 回填后推进。
  - `:217-220` 失败 → `compensate()`。
- `saga.coordinator.ts:278-304` `compensate()`：只 `emit` 补偿事件，**没有真正调用反向 API**；且对有 `compensation` 定义但 `applied` 的步骤，`:317` 附近逻辑会标 `skipped`，即补偿是「记账式」而非「执行式」。
- 结论：`collect` 与 `generateDraft` 是仅有的两个 `confirmRequired:true` 工具（`tools.registry.ts:132-142, 150-164`）。缺少确认时 Saga 会正确挂起，但当前链路根本没走到 `generateDraft`，所以确认卡点不是本次「只跳转」的直接原因，而是「成稿闭环」实现时必须处理的交互节点。

### 1.3 16 动作注册表现状与成片动作缺口

- `apps/api/src/agentic/tools.registry.ts:69` 注释「文档 §4.2 的 16 个原子动作（服务端白名单 + schema）」。
- 已注册：`navigate`（`:72-81`）、`setFilter`（`:83-102`）、`searchTopics`（`:104-117`）、`selectTopic`（`:119-130`，补偿清空 `sourceId`）、`collect`（`:132-142`）、`saveSource`（`:144-148`）、`generateDraft`（`:150-164`）、`saveDraft`（`:166-173`）、`newDraft`、`importMaterials`、`refresh`、`toggleTheme`、`copyUrl`、`voiceStart`、`voiceStop`、`clarify`（`:224`）、`notify`（至 `:245`）。
- `apps/api/src/agentic/schema.ts:3-14` 的 `AgentActionType` 与之一致，**没有任何 production/成片动作**（如 `startProduction / pollJob / deliverVideo`）。
- 后端成片 API 已存在：`apps/api/src/production/production.controller.ts:12-15` `POST /workspaces/:id/production/jobs`、`:17-25` `GET jobs/:jobId`、`:27-30` `DELETE jobs/:jobId`、`:32-35` 流式输出 mp4。入参 `{script,title?,ratio?,voice?,source_id?}`（`production.service.ts:11-17`）。**这些 API 没有被包装进 Agentic 工具。**

### 1.4 习惯数据存在哪、能不能注入 prompt

- 工作区设置：`apps/api/src/workspaces/workspaces.service.ts:115-129` 初始化 `workspace_settings.writing_rules`；`:134-156` `settings()` 从 `writing_rules` 读 writing；`:158-205` `saveSettings()` 写回（`:178,197`）。这是最接近「写作习惯」的结构化配置，但**没有被 writing/Agentic 链读取**。
- IP 资料：`apps/api/src/settings/settings.controller.ts:12-20` `GET style-intake` 从 `ip_materials` 取 `materials`，但 `styles` 查询写死 `LIMIT 0`（恒空）、`profile` 写死 `{voice:'',rhythm:'',taboo:''}`（恒空）；`:22-53` `POST style-intake` 把参考作品入库，并用文本长度/数字/问号启发式推断「语气/节奏/结构/口头禅/结尾/禁区」（`:41-51`）。这是**启发式占位实现，不是真实画像**。
- 成稿入参：`apps/api/src/writing/writing.service.ts:12-24` `WritingDto` 有 `skills?/use_ip?` 但没有 `styleProfileId`；`:95-167` `start()` 计费后 `jobs.enqueue`，`run()` 内 `ai.write({mode,text,topic,goals,length,requirements,avoid,skills})`（`:140-149`），无习惯字段；`:150-163` 写入 `contents` 表，返回 `content_id`。
- 模型 prompt：`apps/api/src/common/ai.service.ts:146-160` `promptFor()` 只拼 `mode/goals/length/topic/requirements/avoid/text`，`GenerateOptions`（`:9-20`）也没有习惯字段；`:134-144` `write()` 走 `chat()`，本地 `codex` 优先（`:106-109`），失败退回云端/模板（`:111-129, 143`）。
- 技能注入：`ai.service.ts:99-104` `chat()` 会注入 global skills 描述（`copilot-agent` 非环节标识只吃 global），但那是**技能清单**，不是用户习惯。
- 结论：`styleProfileId` 目前是从工具 schema → 前端请求体 → 后端请求体的一串「空管道」，需要新增习惯解析/注入层（见 §4.3）。

### 1.5 消息操作缺失

- `apps/web/app/composables/useAgenticCopilot.ts:31-43` `AgenticCopilotMessage` 无 `parentId/version/retryOf/editable/deleted`；`:97-113` `CopilotTurn` 有 `status/steps/outcome/clarify/toolCalls`，无分支版本字段。
- `useAgenticCopilot.ts:882-906` 的编辑/删除/立即发送只作用于**待发送队列项**，不是已产生的聊天消息。
- `useAgenticCopilot.ts:976-989` `clearConversation()` 是全量清空，不是单条删除。
- `useAgenticCopilot.ts:933-1117` 对外暴露的 API 无 `copyMessage/deleteMessage/editMessage/regenerateMessage/branchMessage`。
- `apps/web/app/components/copilot/CopilotTurnBlock.vue:74-78` `defineEmits` 仅 `retry/navigate/clarify`。
- `apps/web/app/components/copilot/CopilotSurface.vue:200-202` `onRetry` 仅 `submit(turn.userText)`。
- `apps/api/src/agentic/agentic.controller.ts:9-18` 无消息级 REST 端点；`saga.coordinator.ts` 的 `messages()` 只是 JSON-only 上下文数组，无消息 id 之外的操作语义。

### 1.6 根因归纳（一句话）

用户输入同时命中「选题筛选」与「成稿」两条意图 → 模型规划被 6s 超时抢跑 → 规则兜底只会 `navigate+setFilter` → 前端把结果渲染成筛选链接 → 用户看到「只跳转了选题」。即使模型可用，链路也会因为「习惯数据无人注入 + 无成片动作 + 消息无操作 + Saga 补偿不落地」而在后续步骤断掉。

---

## 2 平台对比（带链接）

证据强度口径：
- **高** = 官方帮助/开发文档直接写明该交互或机制，且本次检索抓到原文片段；
- **中** = 官方文档描述总体能力，但具体 UI 交互需实测，或来自官方博客/另语种文档；
- **低** = 社区帖、第三方教程、二手资料，仅作趋势佐证。

### 2.1 消息操作（复制 / 编辑 / 重发 / 删除 / 重新生成 / 分支）

| 产品 | 观察到的交互 | 可借鉴点 | 证据强度 | 链接 |
|---|---|---|---|---|
| ChatGPT | 编辑历史消息会重写其后对话（社区讨论「Updating a part of a chat deletes all that was coming after it」）；通用能力见官方 release notes | 编辑 = 新分支起点；要提示「后续消息将重新生成」 | 低（社区）/ 中（官方总览） | [OpenAI Developer Community](https://community.openai.com/t/updating-a-part-of-a-chat-deletes-all-that-was-coming-after-it/466250/2) · [ChatGPT Release Notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) |
| Claude | 官方帮助明确「删除或重命名会话」；第三方教程记录 hover 原 prompt 点 Retry、响应底部重试、编辑消息与分支切换 | 会话级删除 + 消息级 retry/分支分离；retry 保留旧版本可切换 | 高（删除/重命名）/ 中（retry 教程） | [Claude Help: Delete or rename a conversation](https://support.claude.com/en/articles/8230524-delete-or-rename-a-conversation) · [Guideflow: retry in Claude.ai](https://www.guideflow.com/tutorial/how-to-retry-a-response-in-a-chat-in-claudeai) |
| Gemini | 官方帮助明确「Regenerate or modify responses」，可调整长度、简化语言、改变语气 | 重新生成应带「修改意图」（tone/length），而非盲目重发 | 高 | [Gemini Apps Help: Regenerate or modify responses](https://support.google.com/gemini/answer/14262426?co=GENIE.Platform%3DDesktop&hl=en) |
| LibreChat（开源参照实现） | 官方功能文档列出 `Edit and rerun`、`Regenerate`（旧回复保留为 earlier version）、`Continue`（未完成时续写）、`More options` | 一套完整的消息操作范式：编辑后重跑 / 重新生成保留版本 / 续写 | 高（开源官方文档，代表主流交互） | [LibreChat: Message Actions](https://www.librechat.ai/llms.mdx/docs/features/message_actions) |
| ZeroTwo（开源参照实现） | 官方帮助：编辑消息会「creates a new conversation branch, preserving the original path」 | 分支/版本的一等公民建模 | 中 | [ZeroTwo Docs: Edit & Regenerate](https://docs.zerotwo.ai/chat/edit-and-regenerate) |

**本项目提炼**：复制（用户消息与助手消息都要可复制）、删除（单条 + 会话级）、编辑后重发（编辑用户消息 → 生成新版本分支，保留旧分支）、重新生成（助手消息带修改意图重跑，保留旧版本）、分支/版本（`parentId + version + retryOf`）。

### 2.2 Tool call 展示与多步任务继续

| 产品 | 观察到的机制 | 可借鉴点 | 证据强度 | 链接 |
|---|---|---|---|---|
| Cursor | 官方博客定义 agent harness = instructions + tools + 执行循环；第三方记录 tool call 可审计展开 diff/命令输出、checkpoint 回滚、无工具调用数上限、运行中可排队 steer | 把 tool call 做成一等 UI：可展开参数/结果、可审计、可回滚；运行中可插入指令 | 中（官方博客）/ 低-中（第三方） | [Cursor: Best practices for coding with agents](https://cursor.com/blog/agent-best-practices) · [Cursor Agent Overview](https://cursor.com/docs/agent/overview) · [DEV: Cursor Agent Mode 2026](https://dev.to/dublecc/cursor-agent-mode-how-to-use-it-in-2026-3afk) |
| Claude Code | 官方权限文档：分级权限系统，Manual 模式逐工具调用询问；auto 模式由分类器审查 | confirmRequired 的分级策略：读操作放行、写/消耗操作人工确认 | 高 | [Claude Code Docs: Configure permissions](https://code.claude.com/docs/en/permissions) |
| Manus | 官方 API 文档：从 `status_update` 事件读 `agent_status` 决定下一步；停止的运行后台可能继续，需读 `task.detail` 再判定完成；项目提供 instructions/files/skills/connectors 上下文 | 长任务用显式 status 字段驱动前端；「显示停止 ≠ 真完成」；项目级上下文注入 | 高（task lifecycle）/ 中（并行任务文档） | [Manus API: Task Lifecycle](https://open.manus.ai/docs/v2/task-lifecycle) · [Manus Docs: Parallel Tasks](https://manus.im/docs/ko/features/parallel-tasks) |
| Devin | 官方文档：Dynamic Workflows 用确定性脚本编排多个 agent，用早期 agent 的结构化结果构建后续输入 | Saga 每一步的 tool_result 应是结构化数据，供下一步消费（选题结果 → 成稿输入 → 成片脚本） | 中-高 | [Devin Docs: Dynamic Workflows](https://docs.devin.ai/work-with-devin/dynamic-workflows) · [Devin Docs: Session Insights](https://docs.devin.ai/product-guides/session-insights) |

**关键取舍**：
- 采用 Cursor 式「tool call 可审计 + 可展开参数/结果」，与现有 `CopilotStepList/StepRow` 对齐。
- 采用 Claude Code 式「分级确认」：只让 `collect/generateDraft/startProduction`（消耗积分/额度）需要确认，读取类动作放行。
- 采用 Manus 式「status 驱动 + 后台完成再确认」：writing/production 都是异步 job，前端必须轮询到 `succeeded` 才算闭环，不能以「已提交」冒充完成。

---

## 3 目标架构与步骤序列

### 3.1 一句话闭环的目标步骤（用户原话逐段）

输入：`找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿`

| # | 步骤（动作） | 输入 | 输出/产物 | 交互节点 | 失败兜底 |
|---|---|---|---|---|---|
| 1 | `navigate`（可选） | `/sources` | 进入选题页 | 无 | 若已在 `/sources` 跳过 |
| 2 | `setFilter` | `{platforms:['douyin','x'],days:'近 24 小时',sort:'heat',keyword:'gpt 6.3'}` | 筛选态 | 无 | 规则抽取保证不空 |
| 3 | `searchTopics` | `{keyword:'gpt 6.3',days:'近 24 小时',limit:5}` | 候选话题列表（真实数据，来自 `searchTopics` 桥接/`POST /sources/topics`/`GET /sources`） | 展示候选卡片 | 无真实数据则**明确报告「未找到真实话题」**，不编造 |
| 4 | `clarify` | `{question:'选哪个话题？',options:[候选...]}` | 用户选择的 `topicId` | **唯一必须用户选择点**（"选一个"） | 用户可跳过并手动指定 |
| 5 | `selectTopic` | `{topicId, title, reason}` | 持久化到工作区 selected topic | 无 | 缺 id → 报错并回到 clarify |
| 6 | `clarify`（条件） | 习惯未知时 `{question:'按哪种风格成稿？',options:[干货/故事/犀利/…]}` | `styleProfileId` 或风格标签 | 仅当习惯未配置 | 已有习惯则跳过 |
| 7 | `generateDraft` | `{mode:'original',topicId,title,goals:[风格],styleProfileId,apiOnly:true}` | 真实草稿 `content_id` + 正文 | `confirmRequired`（消耗额度） | 本地模型不可用时用规则模板并标注「规则生成」 |
| 8 | 轮询 writing job | `job_id` | `contents` 表草稿正文 | 无 | job 失败 → Saga 补偿 + 错误卡片 |
| 9 | 展示草稿 | 正文 | 可复制/编辑/保存的草稿卡片 | 「复制到剪贴板」「打开成稿页」 | — |
| 10 | `startProduction`（用户追加"成片"或自动续跑） | `{contentId,script:草稿正文,ratio:'9:16',voice:...}` | `production_job_id` | `confirmRequired`（消耗额度） | 无脚本 → 提示先成稿 |
| 11 | 轮询 production job | `jobId` | `output_url`/`srt_url` | 无 | 失败 → 补偿（删 job）+ 错误卡片 |
| 12 | 交付成片 | `output_url` | 可播放 mp4 + 下载/打开 | 「播放/下载」 | — |

### 3.2 目标架构分层

```
用户一句话
  │
  ▼
[前端 CopilotSurface] ──submit──▶ [POST /copilot/agent/run]
                                      │
                         ┌────────────┴────────────┐
                         │ Planner（模型优先，6s 超时）│
                         │ 规则兜底（升级版，见 §4.1） │
                         └────────────┬────────────┘
                                      ▼
                          [Saga Coordinator]
                    dispatch → pendingInteraction → result
                                      │
              ┌───────────────────────┼───────────────────────┐
              ▼                       ▼                       ▼
      [Tool Registry 16+3]     [消息资源服务]          [习惯注入服务]
      前端工具执行器              CRUD + 版本             writing_rules +
      (copilotActions.ts)      (Server 持久化)          ip_materials → prompt
              │                                               │
              ▼                                               ▼
   writing API (异步 job) ──▶ contents            production API (异步 job) ──▶ mp4
```

- **Planner**：模型 6s 超时后，规则兜底必须能产出多步 tool_calls，而不是只 `navigate+setFilter`。
- **Saga**：计划与消息持久化（P1），支持分支、断点续跑、可执行补偿。
- **Tool Registry**：新增 `startProduction / pollWritingJob / pollProductionJob`（命名见 §4.1）。
- **消息服务**：服务端保存消息与版本，前端所有操作走 REST。
- **习惯注入**：`writing_rules + ip_materials` → 结构化 `StyleProfile` → 注入 `AiService.write` 的 prompt（P0 至少注入 goals/requirements）。

### 3.3 关键设计原则

1. **绝不伪造数据**：`searchTopics` 没有真实结果时，卡片显示「未找到真实话题，请手动指定」；草稿必须来自真实 writing API（模型或规则模板），并在 changelog 标注来源；成片必须来自真实 production job 的 `output_url`。
2. **一次选择，全程复用**：clarify 选出的 `topicId` 与 `styleProfileId` 通过 tool_result 回填，写进 Saga context，后续步骤直接引用。
3. **异步 job 显式轮询**：writing/production 都是 enqueue 返回 `job_id`，必须 `GET /jobs/:id` 到 succeeded 才 deliver。
4. **操作幂等**：每个 tool_call 有唯一 id；重复回填同一 id 不重复扣费/建稿。

---

## 4 详细 spec

### 4.1 动作扩展表

在现有 16 动作基础上新增（服务端 `schema.ts` + `tools.registry.ts`，前端 `copilotActions.ts` 同步）：

| 动作名 | 用途 | 关键参数 | confirmRequired | 补偿动作 | 复用 API |
|---|---|---|---|---|---|
| `startProduction`（新） | 依据草稿创建成片 job | `contentId?`、`script`、`title?`、`ratio?`、`voice?`、`source_id?` | **true**（消耗额度） | `cancelProduction{jobId}` | `POST /workspaces/:id/production/jobs` |
| `pollWritingJob`（新） | 轮询成稿 job 到 succeeded | `jobId`、`maxWaitMs`、`intervalMs` | false | 无（只读） | `GET /tasks/jobs/:id`（或现有 job 详情端点） |
| `pollProductionJob`（新） | 轮询成片 job 到 succeeded | `jobId`、`maxWaitMs`、`intervalMs` | false | 无（只读） | `GET /workspaces/:id/production/jobs/:jobId` |
| `cancelProduction`（新，补偿用） | 删除失败的成片 job | `jobId` | false | — | `DELETE /workspaces/:id/production/jobs/:jobId` |
| `saveDraft`（改） | 补 `contentId` 回填与「可复制正文」返回 | `contentId`、`body` | false | — | `POST /contents/:cid/revisions` |

同时给 `generateDraft` 增加 `responseFormat: 'full'`（返回正文而非仅 `content_id`），并把 `styleProfileId` 贯通到 writing 层（见 §4.3）。

规则兜底 `ruleBasedToolCalls()` 升级要点（`agentic.service.ts:334-391`）：
- 意图分档：若命中 `/成稿|写稿|按我的习惯|选一个/` **优先**进入多步编排（research → clarify → draft），不要被「找/选题」抢先判成纯筛选。
- 产出序列：`navigate? → setFilter → searchTopics → clarify(select topic)`；若习惯未知再追加 `clarify(style)`；最后 `generateDraft`。
- 若 `searchTopics` 在服务端无真实数据，返回 `ok:false`，Saga 不得继续 `generateDraft`（防止编造）。

### 4.2 消息操作 props / events

**服务端消息资源（新增）**

```
GET    /copilot/threads/:threadId/messages       # 列表（含 version/parentId/retryOf/deleted）
POST   /copilot/threads/:threadId/messages       # 新增（用户/助手）
PATCH  /copilot/messages/:messageId              # 编辑内容（标记 editedAt）
DELETE /copilot/messages/:messageId              # 软删除（deleted=true），级联后代策略见下
POST   /copilot/messages/:messageId/regenerate   # 重新生成（带 modification?:{tone,length}）
POST   /copilot/messages/:messageId/branch       # 从该消息分叉新版本
POST   /copilot/messages/:messageId/copy         # 可选：审计用；纯复制走前端 clipboard
```

`Message` 模型（前端 `AgenticCopilotMessage` 扩展，`useAgenticCopilot.ts:31-43`）：

```ts
interface AgenticCopilotMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  at: number;
  parentId?: string;        // 分支父节点
  version: number;          // 同分支内版本
  retryOf?: string;         // 重新生成来源 messageId
  editedAt?: number;
  deleted?: boolean;        // 软删除
  // 原有字段保留
  options?: ClarifyOption[]; question?: string; context?: string;
  choice?: string; pending?: boolean;
}
```

**前端组件 props / events**

`CopilotTurnBlock.vue`（现 `defineEmits` 仅 `retry/navigate/clarify`，`:74-78`）扩展为：

```ts
const props = defineProps<{
  turn: CopilotTurn;
  message: AgenticCopilotMessage;
  canRegenerate?: boolean;   // 默认 true，assistant 消息且非 pending
  versionIndex?: number;     // 当前版本序号
  versionTotal?: number;     // 版本总数
}>();

const emit = defineEmits<{
  (e: 'copy', message: AgenticCopilotMessage): void;        // 写入剪贴板 + toast
  (e: 'delete', message: AgenticCopilotMessage): void;      // 软删除 + 确认
  (e: 'edit', payload: { message: AgenticCopilotMessage; content: string }): void; // 进入编辑态
  (e: 'resend', payload: { message: AgenticCopilotMessage; content: string }): void; // 编辑后重发（新版本）
  (e: 'regenerate', payload: { message: AgenticCopilotMessage; modification?: { tone?: string; length?: string } }): void;
  (e: 'switchVersion', payload: { messageId: string; version: number }): void;
  (e: 'navigate'): void;
  (e: 'clarify', choiceId: string): void;
  (e: 'retry', turn: CopilotTurn): void;                    // 保留旧行为，语义并入 regenerate
}>();
```

行为约定：
- **复制**：用户消息与助手消息都提供复制按钮；使用 `navigator.clipboard.writeText`，失败回退 `document.execCommand('copy')`；toast 提示「已复制」。
- **删除**：单条软删除；若删除的是分支根消息，后代消息一并标记 `deleted`，但保留数据以便恢复（P2）。
- **编辑后重发**：编辑用户消息 → 调 `PATCH /copilot/messages/:id` → `POST branch` 创建新版本 → 从新版本重跑 planner；旧分支保留，UI 显示「v1 / v2」切换。
- **重新生成**：针对助手消息，带 `modification`（tone/length，参考 Gemini 的 modify），生成新版本，`retryOf` 指向原消息。
- **分支/版本**：同一用户问题可有多个 assistant 回复版本，用 `switchVersion` 切换，不覆盖历史。
- **澄清卡**：clarify 的选项点击走既有 `clarify` 事件；选择后回填 tool_result 并推进 Saga（现有 `useAgenticCopilot.ts:999-1048` `answerClarify`）。

`CopilotSurface.vue` 需把这些事件接到新 composable API：`useAgenticCopilot` 暴露 `copyMessage / deleteMessage / editMessage / resendMessage / regenerateMessage / switchVersion`（现 API 见 `useAgenticCopilot.ts:933-1117`，均无这些方法）。

### 4.3 习惯注入策略

目标：让 `styleProfileId` 从「空管道」变成真实影响 prompt 的输入。

1. **结构化 StyleProfile 来源（优先级）**
   - `workspace_settings.writing_rules`（`workspaces.service.ts:134-156`）：取 `writing.goals / requirements / avoid / length / skills / use_ip` 等作为硬约束。
   - `ip_materials`（`settings.controller.ts:12-20`）：取参考作品正文，提取风格特征；现有 `style-intake` 的启发式字段（`:41-51`）可作为冷启动标签，但需标注「推断标签，非用户确认」。
   - 用户 clarify 显式选择：`干货教程风 / 故事种草风 / 犀利观点风`（`useAgenticCopilot.ts:557-561`），落库为 `styleProfileId`。

2. **注入点**
   - `writing.service.ts:140-149` 调 `this.ai.write({...})` 时，把 StyleProfile 展开为 `goals/requirements/avoid/length/skills`。
   - `ai.service.ts:146-160` `promptFor()` 增加段落：
     ```
     写作习惯（必须遵守）：
     - 语气：{voice}
     - 节奏：{rhythm}
     - 结构：{structure}
     - 口头禅/禁用词：{phrases}/{avoid}
     参考片段：{excerpt}   // 最多 N 字，避免超长
     ```
   - 本地 `codex` 通道（`ai.service.ts:106-109`）同样吃这段 prompt，保证本地/云端一致。

3. **不造假**
   - 若 StyleProfile 为空（既无 writing_rules 也无确认的 clarify 结果），**必须先 clarify**，不得用默认风格冒充「按我的习惯」。
   - 草稿 changelog（`writing.service.ts:163`）标注「模型直出 / 规则模板 / 已注入习惯」。

4. **P0 最小实现**：只把 clarify 选出的风格标签写进 `goals` 并透传给 `ai.write`；P1 再做完整 StyleProfile 表与 prompt 段落。

### 4.4 clarify UX

- 触发条件（任一）：
  - 需要用户在多个真实候选中选择（"选一个"）→ `clarify(select topic)`，选项来自 `searchTopics` 的真实结果。
  - 习惯未知且用户要求「按我的习惯」→ `clarify(style)`。
  - 关键参数缺失（如 `generateDraft` 无 title/topic）。
- 呈现：复用 `CopilotClarifyCard`，每 2–4 个选项，带 `label + description + 后果说明`（`schema.ts:16-20` ClarifyOption 已支持 description）。
- 回填：用户点选 → `answerClarify`（`useAgenticCopilot.ts:999-1048`）→ tool_result 带 `choice` → `saga.applyResult()` 的 clarify 分支（`:209-215`）推进 cursor → 模型/规则继续规划下一步。
- 取消/跳过：提供「手动指定」入口，写入空 choice 并允许用户在输入框补充，不得静默编造。
- 多轮 clarify：Saga 支持连续多个 clarify 步骤；每个都是独立挂起点。

### 4.5 Saga 补偿矩阵

现状：`saga.coordinator.ts:278-304` `compensate()` 只 emit 事件，不执行反向 API；`generateDraft` 的 compensation 是占位 `{type:'saveDraft', params:{contentId:'',body:''}}`（`tools.registry.ts:163`），无实际回滚意义。

目标补偿表：

| 失败步骤 | 补偿动作 | 补偿语义 | 幂等键 |
|---|---|---|---|
| `collect` 失败（已扣费） | `refundCredits`（新增） | 退积分或标记「失败不扣费」 | chargeId |
| `generateDraft` 失败（job 已建） | `cancelWritingJob` + `deleteContent`（新增） | 取消 job、删除半写入的 content | jobId/contentId |
| `startProduction` 失败 | `cancelProduction`（新增） | `DELETE /production/jobs/:jobId` | jobId |
| `saveDraft` 失败 | 无（只读覆盖前的 body 从 beforeSnapshot 恢复） | 用 beforeSnapshot 回滚 | contentId+revision |
| `searchTopics` 无结果 | 无（不触发后续） | 中止编排并提示 | — |

实现要求：
- `compensate()` 逆序执行已 applied 步骤的补偿动作，逐条 emit `compensated` 事件，并把执行结果写进 `history`。
- 进度事件 `StepEvent.status` 已有 `compensated`（`schema.ts:50`），UI 需在 `CopilotStepList/StepRow` 显示该状态。
- P1 把 `plans` Map 持久化到 DB（`saga.coordinator.ts:51` 现为内存），支持服务重启后续跑。

---

## 5 e2e 验收清单（≥12 条）

> 全部以「真实数据 or 明确报错」为准，任何编造的话题/草稿/成片都判为失败。

| # | 场景 | 步骤与预期结果 |
|---|---|---|
| 1 | **用户原话（仅选题成稿，不成片）** | 输入「找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿」→ ①进入/保持在 `/sources`，筛选包含 keyword=`gpt 6.3`、days=近 24 小时；②出现真实候选话题卡片（无真实数据则显示「未找到真实话题」，不得编造）；③出现「选哪个」clarify，点选一个；④若习惯未知再出现风格 clarify；⑤出现 `generateDraft` 确认卡，确认后得到真实草稿正文；⑥草稿可复制。**预期：绝不止步于跳转。** |
| 2 | **一句话全链路（选题→成稿→成片）** | 输入「找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿并做成 9:16 视频」→ 完成 #1 全部步骤后，自动继续 `startProduction` 确认 → 轮询 `GET production/jobs/:id` 到 succeeded → 出现可播放 mp4（`output_url`）与 srt。**预期：一句话到底，全程无手动跳页。** |
| 3 | 消息复制（用户消息） | hover 用户消息点「复制」→ 剪贴板内容 === 原消息文本 → toast「已复制」。 |
| 4 | 消息复制（助手草稿） | 助手草稿卡片点「复制」→ 剪贴板含完整草稿正文（非空），非链接占位。 |
| 5 | 消息删除 | 点某条消息「删除」→ 该条从时间线移除（软删除，DB `deleted=true`）→ 刷新后仍不显示；后代分支消息按策略一并隐藏。 |
| 6 | 编辑后重发 | 编辑用户消息文本 → 点「重新发送」→ 生成新版本 v2，旧 v1 保留 → 新版本得到新的助手回复，`retryOf`/`parentId` 正确。 |
| 7 | 重新生成（助手消息） | 对助手回复点「重新生成」，选 tone=更口语、length=更短 → 生成 v2，changelog 标注修改意图 → v1 仍可切换查看。 |
| 8 | 版本切换 | 存在 v1/v2 时点「v1」→ 时间线显示旧版本正文；切回 v2 正常。 |
| 9 | clarify 取消 | 在话题 clarify 点「手动指定」→ 不编造话题；允许用户输入 topicId 后继续，Saga 不卡死。 |
| 10 | confirmRequired 拒绝 | `generateDraft` 确认卡点「取消」→ 步骤标记 skipped，Saga 正常结束，无 content 产生、无扣费。 |
| 11 | 本地模型不可用兜底 | 设置 `AI_LOCAL_AGENT=codex` 且不提供 codex 可执行 → 6s 后规则兜底产出多步 plan（含 searchTopics/clarify），不是只 `navigate+setFilter`；草稿标注「规则生成」。 |
| 12 | 习惯注入生效 | 先配置 writing_rules 语气=短句直给 → 同一话题成稿，草稿 changelog 标注「已注入习惯」，正文呈现短句风格；清空习惯时先弹 clarify 而非套默认。 |
| 13 | 成片失败补偿 | 让 production job 失败 → 时间线显示 failed → 自动执行 `cancelProduction`，`GET /production/jobs/:id` 返回 404/已删，UI 显示「已回滚」而非静默。 |
| 14 | 幂等 | 同一 tool_call_id 重复回填 `/result` 两次 → 只产生一份 content、只扣一次费。 |
| 15 | 断点续跑（P1） | plan 执行到 confirm 挂起后重启服务 → 计划不丢，可从 cursor 继续。 |
| 16 | 无造假校验 | 断网或数据源全失败时，话题卡片/草稿/成片任一处若出现看似真实但无法溯源的数据 → 判失败；必须显示明确错误。 |

---

## 6 P0 / P1 / P2 分期

**P0（打通一句话闭环的最小可用）**
- 升级 `ruleBasedToolCalls()`：命中成稿意图时产出 `searchTopics → clarify → selectTopic → (clarify style) → generateDraft` 多步（§4.1）。
- 前端 `mockPlan` 与后端规则对齐分支顺序；`CopilotSurface` 第 2 条建议即走新链路。
- `generateDraft.apiOnly=true` 走真实 `POST /writing`，轮询 job 到 succeeded，返回正文（§3.1 #7–9）。
- 消息操作 P0 子集：复制、删除、重新生成（assistant）、编辑后重发（user）——前端事件 + 服务端消息 CRUD（§4.2）。
- 习惯注入 P0：clarify 风格标签写入 `goals` 透传 `ai.write`（§4.3）。
- clarify 选真实话题，无数据即报错（§4.4）。

**P1（完整产品化）**
- 新增 `startProduction / pollWritingJob / pollProductionJob / cancelProduction` 动作，打通「一句话成片」（§4.1）。
- 可执行 Saga 补偿（§4.5），`StepEvent.status=compensated` 上屏。
- 完整 StyleProfile（结构化表 + prompt 段落，§4.3）。
- 消息版本/分支（`parentId/version/retryOf/switchVersion`，§4.2）。
- 计划与消息持久化（DB 替代内存 Map，`saga.coordinator.ts:51`）。
- 分级确认策略（对齐 Claude Code 权限模型，§2.2）。

**P2（体验与健壮性）**
- Tool call 可审计展开（参数/输出/diff），对齐 Cursor（§2.2）。
- 后台任务「停止≠完成」的 status 驱动刷新（对齐 Manus）。
- 软删除恢复、分支合并、多端同步。
- e2e #15 断点续跑的完整自动化。

---

## 7 未取证项

1. **精确的平台交互名称随版本变化**：ChatGPT/Claude 的单条消息操作入口本次未抓到官方逐项说明（只抓到社区/第三方教程），文档中以「主流范式 + 证据强度」表述；上线前应做一次实测截图存档。相关链接见 §2.1。
2. **Cursor `/docs/agent/overview` 正文**：官方博客抓到片段，但完整 overview 页面直连受 SSRF 拦截，tool call 审计/checkpoint 细节主要来自官方博客与第三方文章，强度标为中/低。
3. **`GET /tasks/jobs/:id` 的准确路由**：`pollWritingJob` 复用的成稿 job 详情端点未逐字复核 `apps/api/src/tasks/` controller，实施前需确认端点路径与返回字段（本文用占位 `GET /tasks/jobs/:id`）。
4. **`searchTopics` 的真实数据源**：前端 `copilotActions.ts:110-137, 203-230` 显示候选来自页面桥接 / `POST /sources/topics` / `GET /sources`，但服务端是否稳定提供 `POST /sources/topics` 未逐行验证；若缺失需在 P0 补一个真实话题检索端点。
5. **习惯数据的正式表结构**：`ip_materials` 只有原始素材，`style-intake` 的 `styles/profile` 是占位；是否已有独立风格档案表未发现（plan 用 `styleProfileId` 只是字符串）。P1 需设计正式表。
6. **Saga 服务重启行为**：`plans` 为内存 Map，重启丢失；本文 P1 规划持久化，但未验证重启后 confirm/clarify 挂起态的恢复细节。
7. **积分/额度退款 API**：补偿矩阵中的 `refundCredits` 是否存在对应后端端点未取证（计费在 `billing.charge`，退款路径待确认）。
