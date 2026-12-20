# Copilot 输入框 / 排队 / 思考链 / 悬浮入口 —— 调研与落地方案（元弈梦媒）

> 调研日期：2026-12-13
> 面向读者：下一个实现「副驾输入框重做 + 排队 + 思考链 + 链路可视化」的工程师 / Agent
> 性质：**调研 + 文件级落地方案。本轮只写本文档，不改任何代码、不做任何 git 操作。**
> 用户原话（需求定性）：
> - 「我试了下 AI 助手，**不清晰也不知道做了什么，没有思考链，也没有输出最终结果**」
> - 输入框要像 DeepSeek Harness 那样：多行自适应、飞行中能继续输入并排队、右下角发送/停止同位切换
> - 未聚焦时**隐藏对话面板，只留一个小巧的运行指示**（细胶囊 + 旋转/脉冲 + 一行当前步骤），聚焦或点击展开完整面板

**与既有文档的分工**（避免重复）：

| 文档 | 已覆盖 | 本文不重复 |
|---|---|---|
| [`docs/AGENTIC_COPILOT_RESEARCH.md`](./AGENTIC_COPILOT_RESEARCH.md)（405 行） | 平台 tool-calling 能力对比表（OpenAI / Anthropic / Gemini / AI SDK / ReAct / LangGraph）、Saga 架构选型、Action Registry 设计 | 不再列一遍 tool-calling 对比 |
| [`docs/COMMAND_PALETTE_RESEARCH.md`](./COMMAND_PALETTE_RESEARCH.md)（445 行） | ⌘K 命令面板交互与命令模型 | 只谈与副驾的**共存策略** |
| **本文** | **输入框工程规格、排队机制、思考链数据与 UI、悬浮入口、步骤卡与链路可视化** | — |

---

## 0. 结论先行

一句话：**把「一个大的模态面板 + 被禁用的小 textarea」换成「常驻底部悬浮 composer + 按 turn 分组的步骤卡 + 折叠式思考链 + 可排队」，后端补一条 SSE（或轮询降级）把 `plan.history` 变成实时流。**

四个具体判断：

1. **发送/停止必须同位。** 现在停止按钮在 header 右上角（`CopilotPanel.vue:33-38`），发送按钮在输入框右下（`:177-184`），而且 `textarea` 在飞行中被 `:disabled`（`:169`）。DSH 的做法是**同一个 34px 圆形按钮**按状态换图标：`running && !sending` → 方块停止；`sending` → 旋转环；空闲 → 上箭头（`InputBar.tsx:376,387-397,574-586`）。
2. **排队是「飞行中不禁用输入框」的唯一正确解。** 现在 `send()` 在 `state.loading` 时直接 `return` 丢弃用户输入（`useAgenticCopilot.ts:447`、`:585`）。DSH 用 `QueueDock` + `resolveSubmitMode`（`submission-policy.ts:35-43`）把「Enter 在忙时的语义」做成可配置的 `queue | steer`；Vercel AI SDK 也把 `experimental_queue` 做成显式开关。
3. **思考链现在根本没有数据源。** 后端 `AgentRunOutput.steps = plan.history`（`agentic.service.ts:25`）已经返回了 `StepEvent[]`，但前端 `AgentRunResponse` 类型里**没有 `steps` 字段**，`requestResult` 也没读它；`saga.coordinator.ts` 的 `emit()`（`:340-341`）只往 `plan.history` 数组里 push，**没有任何订阅/推送出口**。`schema.ts` 里 `StepEvent` 的注释原文写着「执行进度事件（**SSE 推给前端时间线**）」——设计意图早就有了，实现没做。
4. **「不清晰」的根因是信息架构，不是样式。** 现在步骤是**一条与消息平铺混排的时间线**（`CopilotPanel.vue:144-155`，`ml-9 grid gap-1.5 border-l`），不按 turn 分组、没有参数摘要、没有耗时、没有「最终结论卡」。用户看到的是「一堆绿点 + 一句『任务已执行完毕。』」（`useAgenticCopilot.ts:405`）。

---

## 1. 现状取证（本仓库真实代码，逐条带行号）

### 1.1 前端面板 `apps/web/app/components/copilot/CopilotPanel.vue`（412 行）

| 位置 | 现状 | 问题 |
|---|---|---|
| `:11` | 外层 `fixed inset-0 z-[110] flex items-end justify-center bg-black/60 backdrop-blur-[2px] sm:items-start sm:px-4 sm:pt-[8vh]`，`@click.self="copilot.close()"` | **全屏遮罩式模态**。用户一提「悬浮输入框」这条就要改：遮罩挡住了页面，看不见副驾改了什么 |
| `:33-38` | 停止按钮 `v-if="copilot.loading.value \|\| copilot.awaitingConfirm.value \|\| copilot.clarifyOptions.value.length"`，`<Square class="h-3 w-3" />停止计划` | 停止在 header 右上，离输入框很远；视觉上不像「同一个按钮换了图标」 |
| `:68` | `ref="scrollRef" class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"` | 单一滚动容器，消息与步骤混排 |
| `:144-155` | 步骤时间线 `v-if="copilot.steps.value.length"` → `ml-9 grid gap-1.5 border-l border-border pl-3`；每步圆点 `absolute -left-[17px] top-1.5 h-2 w-2 rounded-full` + `statusDot(step.status)` + `formatTime` + `step.message` | **不分组、无参数摘要、无耗时、无展开看详情** |
| `:157-162` | `v-if="copilot.loading.value"` → `<Loader2 class="animate-spin" />` + `正在执行 ${currentAction}…` / `Agent 正在规划…` | 只有一行「正在执行 xxx」，没有计时、没有进度感 |
| `:167-175` | `<textarea ref="inputRef" v-model="copilot.state.input" rows="1" class="max-h-28 min-h-[24px] flex-1 resize-none bg-transparent text-[13px] leading-normal outline-none" :disabled="copilot.loading.value" @keydown="onChatKeydown">` | **飞行中直接 disabled**；`rows="1"` + 固定 `max-h-28`（112px），没有 `scrollHeight` 自适应逻辑，靠浏览器默认行为，多行时高度不跟随 |
| `:177-184` | 发送按钮 `grid h-7 w-7 rounded-lg`，`:disabled="!copilot.state.input.trim() \|\| copilot.loading.value"`，`<Send class="h-3.5 w-3.5" />` | 28px 小方块，不是圆形；无停止态；无 spinner 态 |
| `:186` | 提示行 `Enter 发送 · Shift+Enter 换行 · ⌘/Ctrl+K 唤起` | 没有「⌘/Ctrl+Enter 插话」等排队相关提示 |
| `:254-...` | confirm 卡 `absolute inset-x-3 bottom-3 z-10 rounded-xl border border-amber-500/50` | 浮在输入区上方，会遮住输入框 |
| `:358-...` | `onChatKeydown`：`Escape`→close；`Enter && !shiftKey && !e.isComposing` → send | **有 IME 判断，但缺 `keyCode === 229` 兜底、缺 `e.repeat` 防护**（长按 Enter 会连发） |
| `:404-406` | `watch(() => [messages.length, steps.length])` → `scrollTo({ top: scrollHeight, behavior: 'smooth' })` | **无条件滚动**，用户上翻查看历史会被硬拽回底部 |
| `:300` | `statusDot(status)`：running `bg-primary animate-pulse`、succeeded `bg-success`、failed `bg-destructive`、compensated `bg-amber-500`、skipped/pending `bg-muted-foreground` | 只有颜色区分，无图标/文案 |

### 1.2 前端 store `apps/web/app/composables/useAgenticCopilot.ts`（626 行）

```ts
// :37-42
export type StepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'compensated' | 'skipped';
export interface CopilotStepEvent {
  id: string; planId: string; stepId: string;
  action: AgentActionType; status: StepStatus; message: string; at: number;
}

// :85-...
interface AgenticState {
  open: boolean; mode: AgenticCopilotMode; planId: string | null;
  messages: AgenticCopilotMessage[]; steps: CopilotStepEvent[];
  currentAction: string | null; clarifyOptions: ClarifyOption[];
  awaitingConfirm: PendingConfirm | null; loading: boolean;
  stopped: boolean; error: string | null; input: string;
}
```

**`AgenticState` 里没有的字段（这就是要补的）**：`queue`、`activeTurnId`、`phase`（`idle|streaming|stopped`）、`reasoning`、`turnStartedAt`、`lastResult`。

关键函数与行为：

| 位置 | 行为 | 缺口 |
|---|---|---|
| `:183-194` `pushStep(stepId, action, status, message)` | 追加 `CopilotStepEvent`，`state.steps` 上限 200 条 | 无 `turnId`，无法按 turn 分组 |
| `:197` `setStepStatus(stepId, status, message?)` | 反向 `find` 最后一个同 `stepId` 的记录并改状态 | 同一 stepId 多次出现时靠「最后一个」定位，脆弱 |
| `:276` `requestRun(api, body)` | `POST /copilot/agent/run` | — |
| `:287` `requestResult(api, planId, body)` | `POST /copilot/agent/:planId/result` | **返回值里的 `steps` 没被消费** |
| `:308` `executeCall(call)` | `pushStep(id,name,'running',`正在执行 ${name}…`)` → `def.run(params, ctx)` → `setStepStatus(ok?'succeeded':'failed', ...)` | 无耗时记录 |
| `:337-...` `runLoop(api, first)` | `while (!state.stopped && round++ < 8)`；confirm → 设 `awaitingConfirm` 并 `return`；clarify → 设 `clarifyOptions` + `pushAssistant(question,{options,pending:true})` 并 `return`；正常 → push tool 消息 → `requestResult`；结束 `pushAssistant('任务已执行完毕。')`（`:405`） | 结束语是一句空话，没有结论卡 |
| `:447` / `:585` | `send()` / `sendAgenticCopilot()` 里 `if (!message \|\| state.loading) return` | **飞行中丢输入** |
| `:531` `stopPlan()` | `state.stopped = true` + 清 confirm/clarify + `pushAssistant('计划已停止。已完成的操作不会被自动回滚。')` | **不发 abort 请求**，后端 plan 永远停在 `running`；`state.loading` 没被复位（依赖下次 send 重置） |
| `:537` `registerPageBridge(...)` | 定义存在 | **全仓 `.vue` 里没有任何调用点**（`grep -rn "registerPageBridge" apps/web/app` 只命中定义行）→ 页面侧桥接实际靠 `useSourcesFilter.ts` 的 `registerSourcesFilterBridge`（`apps/web/app/pages/sources.vue:682`），两套机制并存 |

`AgentRunResponse` 类型（`:...`）：

```ts
interface AgentRunResponse {
  planId?: string; plan_id?: string;
  tool_calls?: any[]; toolCalls?: any[];
  assistantText?: string; assistant_text?: string;
  status?: string; done?: boolean;
}
```

**注意：后端 `AgentRunOutput` 有 `steps` 字段（`agentic.service.ts:25` `steps: AgentPlan['history']`），前端类型没声明，等于白返回。**

### 1.3 后端 `apps/api/src/agentic/`

| 文件 | 关键事实 |
|---|---|
| `agentic.controller.ts`（19 行） | `@Controller('copilot/agent')`，**只有 2 个路由**：`@Post('run')`、`@Post(':planId/result')`。**无 SSE、无 GET 轮询端点** |
| `agentic.service.ts`（417 行） | `SYSTEM_PROTOCOL`（`:47`）强制「只输出一个严格 JSON 对象」；`askModel` 用 `Promise.race([... , 6_000])`（`:272-274`）6s 超时回退 `ruleBasedToolCalls`；`result()` 在 `plan.status==='completed'` 时再调模型拿最终答复，`running` 时用 `remainingToolCalls(plan)`（`:196` `plan.steps.slice(plan.cursor)`）重建剩余 tool_calls |
| `saga.coordinator.ts`（371 行） | `MAX_STEPS_DEFAULT = 8`（`:40`）；`dispatch` 做白名单 + `parseToolArguments` 校验 + 去重签名 + maxSteps；`applyResult` 处理 confirm/clarify/failed；`compensate()` 逆序补偿；`syncStatus` 依 cursor 推 `completed / awaiting_clarify / awaiting_confirm / running`。**`private emit(state, stepId, action, status, message)`（`:340-341`）只 `state.plan.history.push(...)`，没有任何订阅出口** |
| `tools.registry.ts`（324 行） | `TOOL_REGISTRY`（`:70`）17 项；`confirmRequired: true` 在 `:141`（collect）与 `:162`（generateDraft）；`compensation` 示例：navigate→`{type:'navigate',params:{path:'/'}}`、setFilter→清空筛选、generateDraft→`saveDraft` 清空；`validateParams`（`:271`）手写校验返回中文错误；`parseToolArguments`（`:309`）抛 `ToolValidationError` |
| `schema.ts`（64 行） | `StepEvent` 注释原文：「执行进度事件（**SSE 推给前端时间线**）」；`AgentPlan.status` 7 态 `planning\|running\|awaiting_clarify\|awaiting_confirm\|compensating\|completed\|failed`；**plan 存内存 `Map`，无持久化** |

`emit()` 的全部文案（写 UI 时可直接复用为步骤卡标题）：

| 行 | 文案 |
|---|---|
| `:97` | `tool_call.type 必须为 function` / `未注册的工具：${name}` |
| `:107` | `参数校验失败：${msg}` |
| `:114` | `重复 tool_call 已跳过：${name}` |
| `:120` | `已到达 maxSteps=${state.maxSteps} 上限，跳过该步骤` |
| `:134` | `已规划：${name}` |
| `:194` | `等待用户二次确认` |
| `:199` | `用户取消确认，已跳过` |
| `:210` | `用户已澄清：${result.choice ?? '已选择'}` |
| `:218` | `执行失败：${result.error ?? '未知错误'}` |
| `:223` | `已完成：${step.action.type}` |
| `:241` | `正在执行：${step.action.type}` |
| `:290` | `已按补偿动作回滚：${step.action.type}` |
| `:292` | `无补偿动作（${step.action.type} 不可逆）` |

### 1.4 缺口清单

| # | 缺口 | 证据 | 影响 |
|---|---|---|---|
| G1 | 飞行中输入框 `disabled`，无排队 | `CopilotPanel.vue:169`、`useAgenticCopilot.ts:447` | 用户想补充说明只能等，或被迫中止重来 |
| G2 | 发送/停止不同位、无状态机 | `:177-184` vs `:33-38` | 不知道「现在能不能打断」 |
| G3 | 多行不自适应 | `:167` `rows="1"` + `max-h-28` 无 JS | 长 prompt 体验差 |
| G4 | IME 兜底不全、长按连发 | `:358` 只有 `!e.isComposing` | 中文输入法选词回车可能误发（Safari） |
| G5 | 步骤不分组、无参数/耗时/详情 | `:144-155` | 「不知道做了什么」 |
| G6 | 无思考链数据与 UI | `AgentRunResponse` 缺 `steps`；`emit` 无出口 | 「没有思考链」 |
| G7 | 无最终结论卡 | `useAgenticCopilot.ts:405` 只 push 一句「任务已执行完毕。」 | 「没有输出最终结果」 |
| G8 | 停止不发 abort、后端 plan 悬挂 | `:531` | 停止后后端仍 `running`，下次 run 可能串台 |
| G9 | 无实时流（只能整轮阻塞） | controller 只有 POST | 6s 模型超时期间界面无任何反馈 |
| G10 | 模态遮罩挡住页面 | `:11` `bg-black/60` | 看不见副驾改了页面什么，无法验证 |
| G11 | 自动滚动无条件 | `:404-406` | 上翻被拽回 |
| G12 | `registerPageBridge` 无调用点 | grep 只命中定义 | 页面桥接机制分裂（两套） |

---

## 2. DeepSeek Harness 本机源码取证（重点，逐条可核对）

根目录：`/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/`

### 2.1 输入框尺寸 / 位置

| 结论 | 证据 |
|---|---|
| composer 是**贴底常驻卡片**，不是模态 | `dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.module.css:604` `width: min(calc(var(--dsh-composer-card-max-width) + 2 * var(--dsh-composer-side-clearance)), 100%)` |
| 卡片最大宽 = 聊天内容宽 + 32px | 同文件 `:472` `--dsh-composer-card-max-width: calc(var(--dsh-chat-content-width) + 32px)`；`:468` `--dsh-chat-content-width: var(--dsh-chat-user-width, clamp(680px, calc(var(--dsh-conversation-column-width,0px) * 0.64), 920px))` |
| 左右安全边距 16px，dock 内缩 8px | 同文件 `:473` `--dsh-composer-side-clearance: 16px`；`:474` `--dsh-composer-dock-inset: 8px` |
| 窄屏降级 | 同文件 `:479-482`：`--dsh-chat-content-width: min(calc(100% - 32px), 920px)`、`card-max-width: min(calc(100% - 16px), 952px)`、`clearance: 8px` |
| 卡片内边距/圆角/描边 | `InputBar.module.css:54` `.card { gap:12px; padding-top:8px; border:0; --dsw-elevation-stroke-color: var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-panel); background: var(--dsw-specific-input-major); box-shadow: var(--dsw-elevation-soft) }` |
| composer 上下叠放节奏 6px | `ConversationRoot.module.css:422` `--dsh-composer-stack-gap: 6px`；`:426` `gap: var(--dsh-composer-stack-gap)` |
| 外层底部留白 4px | `InputBar.module.css:1-12` `.root { padding: 0 var(--dsh-composer-side-clearance) 4px }` |
| 空态（hero）是**居中大输入框 + 标题**，不是悬浮胶囊 | `HeroShell.module.css` `.root{display:flex;align-items:center;justify-content:center;height:100%;padding:0 24px}`、`.stack{gap:12px;max-width:var(--dsh-composer-card-max-width)}`、`.headline{font-size:26px;line-height:32px;font-weight:500}`；`InputBar.module.css:258` `.hero .input { min-height: 52px }`（2 行底高） |

### 2.2 发送 / 停止：同一按钮按状态切图标

`InputBar.tsx`：

```ts
:376  const primaryStops = running && subagent === null && !sending && (empty || blocked !== undefined)
:383  const interruptible = running && (continuable || (sending && subagent === null))
:387  const primaryLabel = primaryStops
        ? t('input.stop')                       // 停止生成
        : sending ? t('input.sending')           // 正在发送消息
        : primaryRetries ? t('input.continue')   // 继续生成
        : running && steeringAvailable && !disabled && !uploadsPending && plainMessageDraft
          ? t(primarySubmitMode === 'steer' ? 'input.send.steer' : 'input.send.queue')
          : t('input.send')                      // 发送消息
:398  const onPrimary = (): void => { if (primaryStops) { stopAction?.(); return } ... }
```

图标（`InputBar.tsx:574-586`）：

```tsx
{primaryStops ? (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
    <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
  </svg>
) : sending ? (
  <svg className={css.sendingSpinner} viewBox="0 0 16 16" width="16" height="16" aria-hidden>
    <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
    <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
) : primaryRetries ? (
  <IconTriangleRightFillRegular size={16} className={css.continueIcon} />
) : (
  <svg viewBox="0 0 16 16" ...><path d="M8.3125 0.980183..."/></svg>   // 上箭头
)}
```

按钮属性（`InputBar.tsx:564-573`）：

```tsx
<button type="button" className={css.primary}
  aria-label={primaryLabel}
  aria-busy={sending}
  data-sending={sending ? '' : undefined}
  disabled={primaryDisabled}
  onMouseDown={keepFocus}     // 关键：按下不抢焦点，输入框不失焦
  onClick={onPrimary}>
```

样式（`InputBar.module.css`）：

```css
:398 .primary { display:grid; place-items:center; flex:none; width:34px; height:34px;
                border:0; border-radius:999px; corner-shape:round;
                background:var(--dsw-alias-button-info-fill); color:var(--dsw-alias-label-on-color);
                transition: background-color 100ms ease; transform: translateY(-2px); }
:430 .primary:disabled { opacity: .4; }
:437 .primary[data-sending]:disabled { opacity: 1; cursor: progress; }   /* 发送中保持不透明 */
:442 .sendingSpinner { animation: input-sending 800ms linear infinite; }
:446 @media (prefers-reduced-motion: reduce) { .sendingSpinner { animation-duration: 2400ms } }
```

**还有一个独立的中止按钮**（`InputBar.tsx:546-...`）：`interruptible && !cancelDenied` 时在 primary 左侧再渲染一个 `t('input.stop')` 的按钮——即「可继续的子代理」场景下 Send 保持主位、Stop 独立存在。我们不需要这层复杂度。

**停止后保留已生成内容**：DSH 没有删除逻辑；`RunningStatus` 在 `holding` 时只是 `aria-hidden` + `data-holding`（`ChatView.module.css` `.running[data-holding]{visibility:hidden;opacity:0}`），已落盘的 turn 内容不动。`TurnProcessNodeView.tsx:21` 用 `reason === 'aborted' || reason === 'interrupted'` 判断 `stopped`，此时**不显示耗时**（`:24` `duration = elapsedMs === undefined || stopped || reason === 'error' ? undefined : ...`），label 换成 `t('message.stopped')`（中文「已停止」，`dsh-client-ui-chat/src/client/locale.ts`）。

### 2.3 多行自适应高度

| 结论 | 证据 |
|---|---|
| 最大 14 行 × 24px = 336px | `ConversationRoot.module.css:435` 注释原文「InputBar draft (**figma Input 75:8208 max 14 lines × 24px line**)」；`:441` `--dsh-composer-text-max-height: 336px`（声明在 `.composerSeat` 上，因为它是 fallback 与 overlay 的唯一共同祖先） |
| 滚动容器吃这个上限 | `InputBar.module.css:145-151` `.scroll { max-height: var(--dsh-composer-text-max-height); overflow-y: auto; margin-right: 4px }` |
| 滚动条拇指行程避开圆角 | `:157` `.scroll::-webkit-scrollbar-track { margin-top: 8px }` |
| 最小高度 36px（hero 52px） | `:186-194` `.input { min-height: 36px; padding: 4px 8px 0 14px; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; outline: none; caret-color: var(--dsw-alias-state-business-primary) }`；`:258` `.hero .input { min-height: 52px }` |
| 高度增长的锚点 | `:163` `.grow { position: relative }` |
| 行高随字号偏好浮动 | `.card { line-height: calc(24px + var(--dsh-content-font-delta, 0px)) }` |
| 输入框内容不会让卡片左右跳动 | `ConversationRoot.module.css` `.scrollBody { margin-right: 2px; overflow-y: auto; scrollbar-gutter: stable }`（注释：无条件预留 gutter，避免输入卡宽度抖动） |
| dock 行预留固定高度，读数到达不改高度 | `InputBar.module.css:27` `.root:not(.hero) > .dock { min-height: calc(22px + ...) }`；`:31` `.hero .dock:empty { display: none }` |

> 注：DSH 用的是 Lexical contenteditable（`input/editor/ComposerContentEditable.tsx:46` `data-composer-input`），不是 textarea。**我们照搬的是「尺寸与上限规则」，实现用 textarea + `scrollHeight`**（见 §5.3）。

### 2.4 键盘与 IME

`dsh-client-ui-conversation/src/client/input/editor/keymap.ts`：

```ts
:52  function isComposingEvent(event: KeyboardEvent, recentlyComposing: () => boolean): boolean {
:53    return event.isComposing || event.keyCode === 229 || recentlyComposing()
:54  }
:264 if (event?.shiftKey === true) return false      // Shift+Enter 保留原生换行（含组字中）
:265 if (event !== null && isComposingEvent(event, recentlyComposing)) {
       // The IME consumes this Enter (candidate pick); neither submit nor ...
:268 }
:277 if (event?.repeat === true) return true          // held-down Enter must not machine-gun sends
:262 // 拒绝 shift+ctrl / shift+meta 组合（避免与快捷键冲突）
```

对应中文 locale（`dsh-client-ui-conversation/src/client/locales.ts`）：

```
:29  'input.send': '发送消息'
:32  'input.send.queue': '排队发送'
:77  'settings.enter.queue': '排队发送'
:210 'detail.status.queued': '已入队'
:322 'row.running': '运行中'
:376 'queue.count': '{n} 条排队消息'
:377 'queue.sending': '发送中…'
:380 'queue.edit': '编辑排队消息'
:384 'queue.remove': '删除排队消息'
:385 'queue.steer': '插话发送'
:386 'queue.steer.unavailable': '仅运行中可插话发送'
:388 'queue.editFailed': '编辑失败：这条消息可能已经开始发送。'
:390 'queue.steerFailed': '插话发送失败，请重试。'
:424 'placeholder.steerQueue': 'Cmd/Ctrl+Enter steers all queued messages'
```

### 2.5 排队：`QueueDock` + `resolveSubmitMode`

**提交语义解析**（`input/submission-policy.ts:35-43`，逐字）：

```ts
export function resolveSubmitMode(
  preferred: BusyEnterBehavior, running: boolean,
  gesture: ComposerSubmitGesture, steeringAvailable: boolean,
): InputSubmitMode {
  if (!running || !steeringAvailable) return 'queue'
  if (gesture === 'enter') return preferred
  return preferred === 'queue' ? 'steer' : 'queue'
}
```

注释原文：「Plain Enter and the primary Send button share the `enter` gesture, so **the button delivers exactly what Enter would**. Direct `steer` is intentionally best-effort: AgentLoop turns a closed-window submission into the next waking Queue item.」

**队列 UI**（`queue/QueueDock.tsx`，415 行）：

```ts
:123 const rowCount = queue.length + pendingQueue.length
:128 const [collapsed, setCollapsed] = useState(true)          // 默认折叠
:132 if (rowCount === 0 && !collapsed) setCollapsed(true)      // 归零自动折叠
:136 if (rowCount === 0) return null                           // 空则完全不渲染
:139 const expanded = !collapsed || interactionActive
:140 const listVisible = rowCount === 1 || expanded            // 只有 1 条时直接展示，多条要展开
:171 {rowCount > 1 && (                                       // 多条才渲染 header
:176    <button aria-expanded={...}>
:181    <span className={css.count}>{t('queue.count', { n: rowCount })}</span>   // "{n} 条排队消息"
:182    {!listVisible && pendingQueue.length > 0 && (
:183      <span role="status">{t('queue.sending')}</span>       // "发送中…"
```

**dock 与输入卡是「同一个形状的上下两半」**（`QueueDock.module.css`）：

```css
:4  .dock { width: calc(100% - 2*var(--dsh-composer-side-clearance) - 2*var(--dsh-composer-dock-inset));
            max-width: calc(var(--dsh-composer-card-max-width) - 2*var(--dsh-composer-dock-inset)) }
:28 .panel { padding: 2px 0; border-radius: var(--dsw-radius-lg) var(--dsw-radius-lg) 0 0; overflow: hidden }
:39 .panel::before { background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter) }
:50 .panel::after { border: 0.5px solid var(--dsw-alias-border-l1); border-bottom: none }
    /* 注释：The input card's own top border closes the shape below. */
```

**渲染位置**：`InputBar.tsx:596-598`

```tsx
<div className={css.dock} data-composer-dock>
  {variant === 'composer' && input !== undefined && sessionId !== undefined
    ? renderSlot('conversation.composer.dock', {}) : null}
```

即 **dock 在输入卡片之外、之下**（同一个 slot 系统挂 `QueueDock`）。

**队列数据类型**（跨包）：

```ts
// dsh-api-session-controller/src/types.ts:144-152
export type QueueAction =
  | { readonly kind: 'edit'; readonly content: readonly TextBlock[] }
  | { readonly kind: 'remove' }
  | { readonly kind: 'steer' }

// dsh-api-session-controller/src/types.ts:355-360
export interface SessionUpdateQueueRequest {
  readonly sessionId: SessionId; readonly itemId: MessageId; readonly action: QueueAction
}

// dsh-agent/src/types.ts:40-49
export type InboxTarget = 'next-turn' | 'next-step'
export interface InboxState {
  readonly 'next-turn': readonly UserMessage[]
  readonly 'next-step': readonly UserMessage[]
}
```

**`next-turn` vs `next-step` 是关键区分**：`next-turn` 是「等这一轮彻底结束再发」，`next-step` 是「等当前这一步结束就插进去」。`dsh-agent/src/runtime-types.ts:238-247` 注释：「Route identified input to an inbox boundary and optionally wake the driver. **Waking input submitted after active cancellation is queued for the next turn and runs when the aborted activity converges to idle**」。

### 2.6 思考链 `ReasoningRow`

`dsh-client-ui-chat/src/client/chat/ReasoningRow.tsx`（112 行）：

```tsx
:64  const summaryText = running ? latestCompletedParagraphFirstLine(text) : firstLine(text)
:65  const summary = summaryText.replaceAll('**', '')
:66  const preview = usePresentation(policy => !expanded && summary !== ''
        && (running || policy.settledReasoningPreview))
:68  const collapsedContent = (
       <>
         <span className={css.separator} data-shimmer-decoration aria-hidden />
         <span className={css.summary} data-streaming={running || undefined}>
           <span className={css.summaryText}><TextShimmer>{summary}</TextShimmer></span>
         </span>
       </>
     )
:79  <div className={css.thinkBody} data-text-interaction-source={...}>{renderSlot('conversation.chat.reasoning.body', { rawText, text, running })}</div>
:89  data-variant="think"
:90  data-state={running ? 'running' : 'ok'}
:91  data-expanded={expanded || undefined}
:92  data-preview={preview || undefined}
:94  {running && <span className={a11yCss.visuallyHidden}>{t('row.running')}</span>}   // "运行中"
:95  <DisclosureRow title={t('message.think')} icon={THINK_ICON} running open={expanded}
        expandable expandOnRowClick onToggle={toggle} collapsedContent={collapsedContent} />
```

`ReasoningRow.module.css`（77 行）：

```css
:6-9  .root:not([data-expanded]) { contain: size layout; height: calc(24px + var(--dsh-content-font-delta, 0px)) }
      /* 折叠态恒定 24px —— 一行，不会因为流式文字变长而抖 */
:17-22 .root[data-expanded] [data-open] [data-disclosure-header] {
         position: sticky; top: 0; z-index: 1; background: var(--dsw-alias-bg-base) }
      /* 展开后标题吸顶 */
:59   .summary[data-streaming] { mask-image: linear-gradient(to right, black calc(100% - 48px), transparent) }
      /* 流式时右缘 48px 渐隐，暗示还在写 */
:63   .summary[data-streaming] .summaryText { ... }
```

**结论**：DSH 的思考链 = **一行 24px 摘要 + 前缀图标 + 折叠箭头**；运行中摘要是「最后一段已完成段落的首行」（`latestCompletedParagraphFirstLine`，避免半句抖动）+ shimmer + 右缘渐隐；点开后在下方展开完整正文（`thinkBody` 左缩进 `calc(22px + font-delta)`），标题吸顶。

**不自动滚动、结束后不自动收起**：`ReasoningRow` 自身没有 `useEffect` 滚动；收起只由用户 `onToggle` 或 `expanded` prop 驱动。DSH 的滚动跟随在 `use-chat-viewport.ts`（`:348` `elements.column.dataset.inputFold = ''` 那段是「Turn 折叠时兄弟节点 margin 过渡临时关闭」的补丁），是**整列**级别的跟随策略，不是思考链自己滚。

### 2.7 工具调用步骤条 `ToolRow` / `TurnProcess`

`dsh-client-ui-tool/src/client/tool/components/ToolRow.module.css` 头注释（逐字）：

> `/* Tool summary row (figma 122:9479): 24px single line at the default size — [16 leading] gap6 [title 13/24] gap8 [2x2 dot] gap8 [summary FILL truncate]. ... */`

即：**24px 单行**，左边 16px 图标 → 6px 间隙 → 标题（13px/24）→ 8px 间隙 → 2×2 圆点分隔符 → 8px → 摘要（占满剩余宽度、`text-overflow: ellipsis`）。

```css
.sep { flex: none; width: 2px; height: 2px; border-radius: 1px; margin: 0 8px;
       background: var(--dsw-alias-label-caption); }
.summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
           font-size: var(--dsh-content-font-size-secondary, 13px);
           line-height: calc(24px + var(--dsh-content-font-delta, 0px)); }
```

状态枚举（`.../models/tool-call-model.ts:17-20`）：

```ts
export type ToolRowVariant = 'search' | 'read' | 'bash' | 'write' | 'edit' | 'code' | 'others'
export type ToolRowState = 'preparing' | 'running' | 'ok' | 'error' | 'stopped'
```

`ToolRow.tsx` props 里对我们最有参考价值的三条（注释原文）：
- `summarySuffix`：「rendered **outside** the ellipsized summary text, so a narrow row clips the summary before this」——即 `+3` 这种计数永远可见。
- `bodyRaw`：「Original argument JSON formatted **only while the row is expanded**」——**参数 JSON 只在展开时格式化**（省性能）。
- `output`：「Flattened result text for the expanded Output section; **null/absent = no output section**」——**没有输出就不渲染 Output 区**，不留空标题。

**Turn 级汇总条** `TurnProcessNodeView.tsx`：

```tsx
:18  if (turn?.status !== 'closed') return null       // 运行中不显示（避免闪烁）
:19  const canCollapse = turnProcess.foldable && turnProcess.hasContent && !turnProcessAlwaysOpen(node)
:21  const stopped = reason === 'aborted' || reason === 'interrupted'
:22  const elapsedMs = turn.start === undefined || turn.end === undefined ? undefined : ...
:24  const duration = elapsedMs === undefined || stopped || reason === 'error' ? undefined
        : formatRunDuration(elapsedMs, t)
:36  <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
:41  <button data-turn-process data-turn-process-messages={node.data.messageCount}
        data-turn-process-tool-calls={node.data.toolCallCount}
        data-turn-process-subagents={node.data.subagentCount}
        disabled={!canCollapse} aria-expanded onClick={...}>
:55  <span key={index} className={part.numeric ? css.durationNumber : undefined}>{part.text}</span>
```

`TurnProcessNodeView.module.css`：`.root { height: calc(33px + ...); padding: 0 0 8px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-tertiary); cursor: pointer }`；`.chevron { width:14px; height:14px; margin-left:4px }`，`.root[data-open] .chevron { transform: rotate(180deg) }`；`.durationNumber { font-family: var(--ds-font-family-code); font-variant-numeric: tabular-nums }`。

耗时格式化（`chat/message-chrome.ts:54-64`）：

```ts
export function formatRunDuration(ms: number, t: RunDurationTranslate): RunDurationPart[] {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, seconds = total % 60
  const parts: RunDurationPart[] = []
  if (hours > 0) parts.push({ text: String(hours), numeric: true }, { text: t('duration.hourUnit'), numeric: false })
  if (total >= 60) parts.push({ text: String(minutes), numeric: true }, { text: t('duration.minuteUnit'), numeric: false })
  parts.push({ text: String(seconds), numeric: true }, { text: t('duration.secondUnit'), numeric: false })
  return parts
}
```

中文文案（`dsh-client-ui-chat/src/client/locale.ts`）：`:71` `'message.turnProcess.worked': '已完成'`、`:72` `'message.turnProcess.took': '已完成，用时 '`、`:203-204` `'duration.secondUnit': '秒'` / `'duration.minuteUnit': '分'`、`:161` `'message.think': '思考'`、`:166` `'message.stopped': '已停止'`、`'message.turnProcess.toolCalls.one/other': '{count} 次工具调用'`。

### 2.8 运行指示 `RunningStatus`（悬浮胶囊的最佳原型）

`dsh-client-ui-chat/src/client/chat/RunningStatus.tsx`：

```tsx
:13  // message-chrome.ts
     export const LIVE_RUN_CLOCK_INTERVAL_MS = 1000
:30  const timer = setInterval(() => { setNow(Date.now()) }, LIVE_RUN_CLOCK_INTERVAL_MS)
:33  const label = startTime === undefined
        ? t('chat.deepDiving')                                     // "深度求索中"
        : t('chat.deepDivingFor', { duration: formatRunDuration(Math.max(1000, now - startTime), t) })
                                                                   // "深度求索中，用时 {duration} ···"
:37  <div className={css.running} data-chat-running data-holding={holding ? '' : undefined} aria-hidden={holding || undefined}>
:39    <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{t('chat.deepDiving')}</span>
:44    <TextShimmer active={!holding} className={css.runningText}>{label}</TextShimmer>
```

`ChatView.module.css:218-236`：

```css
.running { position: relative; display: flex; flex-direction: column; align-items: flex-start;
           --dsh-chat-flow-gap: 12px;
           --dsw-alias-label-shimmer: var(--dsw-alias-label-deep-diving-shimmer);
           color: var(--dsw-alias-label-deep-diving);
           font-size: calc(var(--dsh-content-font-size, 14px) - 2px);
           line-height: calc(22px + var(--dsh-content-font-delta, 0px)); }
.running[data-holding] { visibility: hidden; opacity: 0; }   /* 停止后先占位不显示，避免尾部高度抖动 */
.runningContent { display: inline-flex; align-items: center; min-width: 0; gap: 6px;
                  margin-top: 4px; height: calc(28px + ...); }
.runningText { font-variant-numeric: tabular-nums; }
```

`RunningWhaleTail.tsx`：14px 见方、`contain: strict`、`overflow: hidden`，APNG 动图与静态 SVG 双实现（按 `prefers-reduced-motion` 与浏览器能力选）。

**这三个模式直接支撑「悬浮运行指示」**：
1. **1s 独立时钟**（`setInterval` 与 transcript 渲染解耦）——不会因为步骤多而变慢。
2. **`data-holding` 占位不显示**——停止瞬间不抖动。
3. **`aria-live="polite"` 的隐藏文本**——屏幕阅读器只念「深度求索中」，不念每秒变化的秒数。

### 2.9 可复用的 CSS 变量清单

| 变量 | 值/来源 | 用途 |
|---|---|---|
| `--dsh-composer-text-max-height` | `336px`（`ConversationRoot.module.css:441`） | 输入框最大高（14 行） |
| `--dsh-composer-card-max-width` | `calc(content-width + 32px)`（`:472`） | composer 卡片最大宽 |
| `--dsh-composer-side-clearance` | `16px` / 窄屏 `8px`（`:473`, `:481`） | 左右安全边距 |
| `--dsh-composer-dock-inset` | `8px`（`:474`） | 队列 dock 内缩 |
| `--dsh-composer-stack-gap` | `6px`（`:422`） | composer 与 dock 之间 |
| `--dsh-chat-content-width` | `clamp(680px, 64%, 920px)`（`:468`） | 内容列宽 |
| `--dsh-content-font-delta` | 由字号偏好发布的轴 | 行高补偿 |
| `--dsh-content-font-size-secondary` | 比正文小一档 | 步骤/思考摘要字号 |
| `--dsw-alias-border-l1` / `l2` | 描边层级 | 卡片边框 / 分隔线 |
| `--dsw-alias-label-caption` | 极淡文字 | 2×2 圆点分隔符 |
| `--dsw-alias-button-info-fill` / `--dsw-alias-label-on-color` | 主按钮填充/前景 | 发送按钮 |
| `--dsw-specific-input-major` | 输入卡背景 | composer 卡片 |
| `--dsw-elevation-soft` | 柔和阴影 | composer 卡片 |
| `--dsw-radius-panel` / `--dsw-radius-lg` | 圆角 | 卡片 / 队列 dock |
| `--dsw-alias-label-deep-diving` / `-shimmer` | 运行指示色 / shimmer 色 | RunningStatus |
| `--ds-font-family-code` | 等宽 | 耗时数字、参数 JSON |

> 本仓库对应 token（`apps/web/app/assets/css/main.css`）：`--primary: oklch(0.44 0.19 300)`（`:74`）、`--success: oklch(0.52 0.13 155)`（`:66`）、`--muted-foreground: oklch(0.52 0 0)`（`:63`）、`--card`/`--popover`（`:58`/`:60`）、dark 块 `:99-104`。Tailwind v4 通过 `@theme inline`（`:6-...`）把 `--primary` 映射成 `bg-primary` / `text-primary` 等工具类。

---

## 3. 外部平台调研

> 所有 URL 均为实抓 200（`curl -L -o /dev/null -w "%{http_code}"` 验证）。拿不到的明确标「未取证」。

### 3.1 汇总表

| 平台 | 入口形态 | 发送/中止 | 排队 | 思考链 | 可借鉴点 |
|---|---|---|---|---|---|
| **DeepSeek Harness（本机源码）** | 底部常驻 composer 卡片 + 空态居中大框 | 同按钮四态（stop/sending/continue/send） | ✅ QueueDock（折叠 + `{n} 条排队消息` + steer） | ✅ 24px 摘要行 + 展开正文 + shimmer + 右缘渐隐 | **全部照搬**，见 §2 |
| **ChatGPT** | composer 内嵌模型/推理档位选择器 | 流式中同位置变停止方块（**未取证**，仅界面约定） | 飞行中排队（**未取证**，无官方文档） | `GPT-5.1 Thinking` / thinking level 在消息框内选；完成后一行 `Worked for 2m 30s` | 「**先一行耗时摘要，再给结论**」的排布 |
| **Claude** | composer + `send` 按钮右侧的 model menu | 同上（**未取证**） | 未取证 | ✅ extended thinking = **expandable section**，点 `Thinking` 看摘要 | 「思考是一个可展开的 section，不是流式正文」 |
| **Cursor（现重定向到 Grok Build）** | 侧栏 sidepane，`Cmd+I` / `Ctrl+I` | 未取证 | 未取证 | 工具调用列表（无 reasoning 概念） | Agent 面板用 `Cmd+I` 唤起侧栏 |
| **GitHub Copilot Agent Mode** | IDE 聊天面板 | 未取证 | ✅ 「While Copilot is working, you can **submit a follow-up prompt to redirect the agent**」 | 步骤 = 流式编辑 + 终端命令逐条确认 | **每步可确认/拒绝 + 可中途改向** |
| **Linear Agent** | `⌘/Ctrl+J` 打开 agent chat；`@Linear` 在评论里 | 未取证 | 未取证 | 「**show its progress as it works**」 | `⌘J` 作为 agent 专用快捷键 |
| **Notion Agent** | **「friendly face at the bottom of Notion」**（底部入口） | 未取证 | 未取证 | 无 reasoning；「Show results as an interactive table in chat」 | **底部常驻入口**是主流做法 |
| **v0** | 对话 + 内嵌编辑器/预览 | 未取证 | 未取证 | 未取证 | 结果直接落在「可预览的产物」上 |
| **Raycast AI Chat** | 独立窗口；composer | ✅ 「**empty input still cancels a run**」 | ✅ **Queue / Steer 双模**，按钮文案随模式变 | 无 reasoning 折叠；有 `Summarizing chat…` 步骤条 | **排队/插话双模 + 按钮文案跟随模式** |
| **Vercel AI SDK `useChat`** | 无 UI，纯 hooks | `status` 四态 `submitted\|streaming\|ready\|error`；`stop()` abort fetch | ✅ `experimental_queue`（官方标注 experimental） | ✅ `message.parts` 里 `type: 'reasoning'` | **status 四态是最小状态机范本** |
| **shadcn `prompt-input`** | 现成 composer 组件规格 | ✅ 「send button that **turns into a stop button while the reply streams**」 | 未覆盖 | 未覆盖 | **IME / stop 按钮 / 自适应高度的工程坑**（见 §3.11） |

### 3.2 ChatGPT

- 入口形态：composer 内嵌模型与推理档位选择器。「**In the message box, select your current thinking level**」（[Choosing a model in ChatGPT](https://help.openai.com/en/articles/20001354-choosing-a-model-in-chatgpt)）；「use the **model and reasoning control beneath the composer**」（[Models](https://learn.chatgpt.com/docs/models)）。thinking level = `Instant | Medium | High | Extra High`。
- 完成态排布（**关键借鉴**）：[ChatGPT on the web](https://learn.chatgpt.com/docs/web) 的示例气泡里，独立一行 **`Worked for 2m 30s`**，紧跟其后才是结论句「Done — I reviewed the Solara Health data room and relevant Slack conversations, then dropped the new executive-ready slide into the deck as slide 8.」→ **耗时摘要行在上，结论在下，细节再折叠**。
- 进度可见性：[ChatGPT Work and Codex](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex)「ChatGPT shows its progress and pauses when it needs information or approval. Review consequential actions before approving them」；「A reply can start while ChatGPT is still thinking and show more detail as it finishes」（Intelligent UI）。
- 审批：「On web and mobile, if an action needs your approval, review and approve or decline it using the **on-screen controls**. Spoken approval is not supported.」
- **发送态切换成停止方块、对话中排队消息：未取证**（官方文档未描述，仅来自产品界面共识）。不写进结论，只作为设计参照。

### 3.3 Claude

- URL：[Change the model, effort, and thinking settings](https://support.claude.com/en/articles/8664678-change-the-model-effort-and-thinking-settings)（原 `10574485-using-extended-thinking` 302 到本篇）。
- 入口形态：「**The model menu next to the send button** controls three settings」。
- 思考链：「thinking toggle controls whether Claude works through its reasoning in **an expandable section** before responding」；「**Click the "Thinking" section** to view Claude's thought process summary」。
- 异常态：「**Incomplete thought processes**」→ 「rest of Claude's thought process is not available」。
- effort 档位：`Default | Light | Medium | High | Extra high | Max`。
- 可借鉴点：**思考是「可展开 section」而非默认流式正文**；被打断时明确告知「思考不完整」，而不是假装完整。这一条正好治我们「停止后不知道发生了什么」的病。

### 3.4 Cursor / Grok Build

- 注意：`https://cursor.com/docs/agent/overview` 与 `https://www.cursor.com/docs/agent/overview` 现在都 **302 到 `https://docs.grok.com/build/agents-window/agent/overview`**（Cursor 文档已并入 Grok Build）。写文档引用时必须写「原 Cursor Agent 文档，现重定向」。
- 入口形态：「Access in sidepane with **Cmd+I / Ctrl+I**」。
- 工具清单：「Search files and folders / Web / Fetch Rules / Read files / Edit files / Run shell commands / Browser」。
- 可借鉴点：**「There is no limit on the number of tool calls Agent can make during a task」**——不设硬上限，但 UI 上必须能折叠（否则滚动条爆炸）。我们后端有 `MAX_STEPS_DEFAULT = 8`，UI 层按 turn 分组折叠即可。
- 步骤流样式：**未取证**（文档只讲能力不讲 UI）。

### 3.5 GitHub Copilot Agent Mode

- URL：[Using agent mode in your IDE](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/use-copilot-agents/use-agent-mode)。
- 入口形态：IDE 聊天面板的 mode selector 里选 `Agent`。
- 关键交互（逐字）：
  - 「you **review the changes**, and **by default you approve commands before they run**」
  - 「Copilot **streams the edits** in the editor, updates the working set, and **runs terminal commands** if necessary」
  - 「**Agent mode is interactive. While Copilot is working, you can submit a follow-up prompt to redirect the agent**, and confirm or reject each terminal command it proposes」
  - 「**Review streamed edits as they appear and undo any you do not want**」
- 可借鉴点：① **每步可确认/拒绝**（对应我们 `confirmRequired` 的 collect / generateDraft）；② **飞行中可改向**（对应我们的 queue + steer）；③ **流式产出 + 可撤销**（对应我们的 Saga 补偿，但要让用户看见「撤销」入口）。

### 3.6 Linear Agent

- URL：[Linear Agent – Linear Docs](https://linear.app/docs/linear-agent)。
- 入口形态：「Open an agent chat with **⌘/Ctrl + J**, or mention `@Linear` in a comment within your workspace」；「The dedicated [Linear chat](https://linear.app/agent) is the main place to converse with Linear. It can keep context over time, **show its progress as it works**, and help you iterate from questions to drafts to concrete next steps.」
- 可借鉴点：**`⌘J` 作为 agent 专用入口**（我们 `⌘K` 已被副驾占用、`⌘⇧K` 已被语音占用 → `⌘J` 空着，正好给「聚焦/展开悬浮输入框」，见 §5.8）；**进度要「as it works」而不是结束后一次性展示**。

### 3.7 Notion Agent

- URL：[Notion Agent](https://www.notion.com/help/notion-agent)。
- 入口形态：「**Find the friendly face at the bottom of Notion** to chat with your agent」——**底部常驻入口**。
- 关键交互：`Switch chat mode` 三态 `Sidebar / Floating`；`@` 引用页面与人；`All sources` 选 MCP 源；`📎` 上传；`Auto` 选模型；「**Write actions will ask you to confirm**」；「Show results as an **interactive table in chat**」。
- 可借鉴点：① **`Floating` 是一等公民**（我们要做的悬浮输入框，Notion 已经把它做成用户可选的模式）；② **写操作必须确认**；③ **结果用「交互式表格」而不是一段话**——对应我们的「结论卡」。

### 3.8 v0

- URL：[What is v0? | v0 Docs](https://v0.app/docs)、[FAQs](https://v0.app/docs/faqs)。
- 入口形态：对话 + 内嵌 VS Code 式编辑器 + 实时预览，「Editor, AI agent, previews, and configuration all live in one place」。
- 可借鉴点：**结果直接落在可预览的产物上**（我们对应「结论卡 + 跳转到已改变的页面状态」）。
- 排队/思考链：**未取证**。

### 3.9 Raycast AI Chat

- URL：[AI Chat – Raycast Manual](https://manual.raycast.com/ai/ai-chat)。
- 入口形态：独立窗口；composer。
- **排队/插话（最强外部对照，逐字）**：
  > 「While a response is streaming, you can **Queue** a follow-up to run when it finishes, or **Steer** to inject your message into the current run without restarting. **The send button shows Steer Message or Queue Message for the active mode. Default is Queue.**」
  > 「**Do the opposite once**: ⌘↵ / Ctrl↵ applies the other behavior for one message」
  > 「**Promote a queued message**: Click **Steer** on a queued message to inject it into the current run. With no active run, it sends.」
  > 「**Canceling is unchanged (empty input still cancels a run)**. Pending tool confirmations still pause the run; steered messages apply once it resumes.」
- 键盘：`↵` 发送、`⇧↵` 换行、`⌘R` 重生成、`⌘N` 新会话、`⌘F` 查找、空输入框按 `↑` 编辑上一条消息（再按 `↑/↓` 翻历史）。
- 折叠：**超 10 行折叠**成「first part + Show more」。
- 进度：长对话时 transcript 里出现 `Summarizing chat…` 步骤，完成后 settle 成 `Summarized chat`——**这是「步骤条会变成结果行」的最佳例证**。
- 后台完成通知：「It tells you why the chat finished (**done, needs confirmation, failed**, and so on)」。
- 澄清：「it can pause and show you a short **multiple-choice question right in the conversation**」。
- 可借鉴点：**「按钮文案随模式变」**（发送 / 排队发送 / 插话发送）比图标变化更明确，中文用户不会误判。

### 3.10 Vercel AI SDK `useChat`

- URL：[AI SDK UI: Chatbot](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot)。
- `useChat` 返回：`{ messages, sendMessage, status, stop, regenerate, error, setMessages }`。
- **`status` 四态**：`submitted`（已发出、等流开始）/ `streaming` / `ready` / `error`。官方示例把 Stop 按钮放在 `(status === 'submitted' || status === 'streaming')` 条件里，`submitted` 时另出 `<Spinner/>`。
- **`experimental_queue`**（官方标注 experimental）：默认飞行中输入框 `disabled`；开启后飞行中可继续输入，进 `experimental_queuedMessages`，逐条等上一条结束再发；配套 `experimental_removeQueuedMessage(id)`、`experimental_sendQueuedMessageNow(id)`。语义（原文要点）：
  - 队列按发送顺序，**新消息永不插队**；
  - assistant 等用户时（需审批的 tool call / 客户端 tool result）**队列也停**，结果补齐后继续；
  - **停止 / 出错 / 被打断都会暂停队列**，直到下一条消息或 `experimental_sendQueuedMessageNow`；
  - **编辑消息或 regenerate 会中止当前响应并清空队列**；
  - **队列只在内存，刷新即丢**；
  - `sendMessage` 在入队后即 resolve。
- **reasoning**：服务端 `toUIMessageStream({ stream, sendReasoning: true })`；客户端 `message.parts` 出现 `part.type === 'reasoning'`，`part.text` 为推理正文；另有 `reasoning-file` part（`mediaType`/`url`）。`throttle: 50` 可节流响应式更新。
- 可借鉴点：**`submitted` 与 `streaming` 必须分开**（我们的 `run` 请求 6s 模型超时期间就是 `submitted`，界面上要显示 spinner 而不是空白）。

### 3.11 shadcn `prompt-input`（输入框工程坑的最佳对照）

- URL：[Prompt Input – shadcn.io](https://www.shadcn.io/ui/prompt-input)。
- 组成：`textarea + 加号附件 + 模型/effort 菜单 + 发送按钮`。
- 「a send button that **turns into a stop button while the reply streams**」；「Enter sends and Shift+Enter starts a new line」。
- **IME（逐字，最关键的坑）**：
  > 「It returns early while `event.nativeEvent.isComposing` is true or `event.keyCode` is 229… **Safari ends the composition before that Enter's keydown, so `isComposing` is already false there, while 229 still marks a key the input method handled**」
- **stop 按钮的坑（逐字）**：
  > 「Leave its type at `submit`. A click that stops the reply re-renders the button before the browser's default action runs, so a type switched to `button` is `submit` again by then and **the click sends the draft typed meanwhile**」
  > 「Because it stays the same element, a button that had focus as Send **keeps it as Stop**」
- 自适应高度：「grows on its own with CSS **`field-sizing`** (`field-sizing-content` + `min-h-16` floor, `max-h-48` cap)；**In a browser without `field-sizing`, reset height to auto on each input then set it to scrollHeight**」。
- a11y：「textarea has `aria-label` set to Message, since **a placeholder isn't a label**」；「each icon button says what it does: Attach files, **Send or Stop**, Remove + file name」；用 `requestSubmit()` 不用 `submit()`。

### 3.12 「悬浮输入框 + 失焦只留小指示」：谁这么做？

| 平台 | 形态 | 证据 |
|---|---|---|
| Notion Agent | **底部常驻入口**，且 `Floating` 是一等模式 | [Notion Agent](https://www.notion.com/help/notion-agent) |
| Linear Agent | `⌘J` 唤起的独立 chat，工作区里常驻入口 | [Linear Agent](https://linear.app/docs/linear-agent) |
| Raycast AI Chat | 独立窗口 + `Always on Top` + 后台完成通知 | [AI Chat](https://manual.raycast.com/ai/ai-chat) |
| DSH | 空态居中大框；会话中底部常驻卡片；运行指示是一行 shimmer（不是独立胶囊） | §2.1 / §2.8 |
| ChatGPT | 桌面端有 `Always on top` 类悬浮；composer 常驻底部 | [ChatGPT on the web](https://learn.chatgpt.com/docs/web) |

**结论**：「底部常驻 composer + 运行时缩成一行指示」是主流（DSH / Raycast / Notion 都近似）；但**「未聚焦时整块隐藏、只留细胶囊」这一具体形态在公开文档里没有找到直接对应实现 → 标「未取证」，按本仓库需求自研**（设计见 §5.6）。坑清单也放在 §5.6。

---

## 4. 六个明确问题的答案

### Q1 发送 vs 中止：同一位置靠状态切图标，中止后保留已生成内容

- **DSH 做法**：同按钮 `primaryStops` 判定 → 方块停止图标（`InputBar.tsx:376,574-578`）；`sending` 态是旋转环 + `opacity: 1` 且 `cursor: progress`（`InputBar.module.css:437,442`）；空闲是上箭头。按钮带 `aria-label={primaryLabel}` 与 `aria-busy={sending}`，`onMouseDown={keepFocus}` 保证点击不抢焦点。
- **中止后状态**：`state.stopped = true`，已生成的 turn 内容**保留不动**；`RunningStatus` 用 `data-holding` 隐藏而非卸载（`ChatView.module.css` `.running[data-holding]{visibility:hidden;opacity:0}`）；`TurnProcessNodeView.tsx:21,24` 把 `aborted|interrupted` 的 turn 标记为 `stopped` 并**不显示耗时**，label 换成「已停止」。
- **我们该怎么做**：`phase` 三态 `idle | streaming | stopped`。`stopped` 下按钮回到「上箭头（发送）」，但输入框上方保留一条 `已停止 · 用时 12 秒 · 3 步已完成` 的灰条，并提供「重试」「继续」两个文字按钮。**已生成内容全部保留**，只把 `pending/running` 的步骤标成 `skipped`（复用现有 `StepStatus`）。

### Q2 排队：飞行中继续输入、chips 展示、后端串行化

- **DSH**：`queue` 与 `pendingQueue` 两个数组，`rowCount = queue.length + pendingQueue.length`（`QueueDock.tsx:123`）；多条时 header 显示 `{n} 条排队消息`（`:181`），单条时直接展示列表（`:140` `listVisible = rowCount === 1 || expanded`）；默认折叠（`:128`），归零自动折叠（`:132`）、为 0 时 `return null`（`:136`）。`pendingQueue`（正在发送那条）显示 `发送中…`（`:182-183`）。每条可 `编辑 / 删除 / 插话发送`（`QueueAction` 三态：`edit|remove|steer`）。
- **提交语义**：`resolveSubmitMode`（`submission-policy.ts:35-43`）——不在跑 → `queue`（其实是直接发）；在跑且支持插话 → 按偏好返回 `queue` 或 `steer`；`⌘/Ctrl+Enter` 取反。**按钮文案与 Enter 完全一致**（注释原文）。
- **AI SDK**：`experimental_queue` + `experimental_removeQueuedMessage` + `experimental_sendQueuedMessageNow`；**停止/出错/打断都暂停队列**；编辑或 regenerate 清空队列；**队列只在内存**。
- **后端串行化**：DSH 用 `InboxTarget = 'next-turn' | 'next-step'` 两个边界（`dsh-agent/src/types.ts:40`）：`next-turn` 等整轮结束，`next-step` 等当前步结束插进去；`runtime-types.ts:238-247` 明确「中止后的输入会排队到下一轮，等被中止的活动收敛到 idle 再跑」。
- **我们该怎么做**：前端 `queue: QueuedTurn[]` + 一次只跑一个 turn；`drainQueue()` 在 `runLoop` 结束后 `await nextTick()` 再派下一条。后端**天然串行**（`saga` 用 `planId` + `cursor` 单线程推进），只要前端不并发 `requestRun` 就不会乱；但**停止时必须发 `POST /:planId/cancel`**（新增，见 §5.5）把 plan 置 `failed`，否则下一条 turn 复用一个 `running` 的 plan 会串台（现状 G8）。

### Q3 思考链：默认折叠、流式自动跟随、结束不自动收起、显示耗时

| 平台 | 默认 | 流式 | 结束后 | 耗时 |
|---|---|---|---|---|
| **DSH** | **折叠**（`.root:not([data-expanded])` 恒定 24px） | 摘要取「最后一段已完成段落首行」+ shimmer + 右缘 48px 渐隐 | **不自动收起**（只由 `onToggle` 驱动）；标题在展开态吸顶 | turn 级 `已完成，用时 {duration}`；`aborted/error` 时不显示耗时 |
| **Claude** | 折叠（`expandable section`） | 未取证 | 未取证 | 未取证；但有「思考不完整」提示 |
| **ChatGPT** | 折叠（`Thinking` 行） | 未取证 | 未取证 | 消息上方独立一行 `Worked for 2m 30s` |

- **流式时自动滚动吗**：DSH **不是**思考链自己滚，而是整列视口跟随（`use-chat-viewport.ts` 那套 reading-reference 机制）；折叠态恒定 24px 就是为了**让跟随计算稳定**。
- **我们该怎么做**：默认折叠；折叠态高度锁死 28px（一行）；摘要 = 当前步骤的 `message`（来自 `emit` 的 13 种文案）+ 已完成步数；流式用 `animate-pulse` 圆点 + 文本右缘渐隐（`mask-image: linear-gradient(to right, black calc(100% - 48px), transparent)`，照抄 DSH）；**结束不自动收起**；耗时用 `formatRunDuration` 同款逻辑（`已完成，用时 12 秒`）。

### Q4 悬浮输入框：可行性、坑、与 CommandPalette 的共存

- **有没有平台这么做**：底部常驻 composer 是主流（Notion「friendly face at the bottom」、DSH 底部卡片、Raycast 独立窗口）；**「未聚焦整块隐藏、只留细胶囊」这个精确形态未取证**，属于本仓库自研。
- **坑清单（逐条给对策）**：
  1. **焦点丢失**：点击「展开」时若重挂载 textarea，焦点会掉。对策：**同一 DOM 节点，只切 class**（`data-expanded`），不 `v-if`；展开后 `nextTick()` 再 `focus()`。
  2. **移动端键盘**：iOS Safari 软键盘弹出时 `position: fixed; bottom: 0` 会被顶起又被 `visualViewport` 二次推动。对策：用 `window.visualViewport.height` 设 `--vvh`，容器 `bottom: calc(env(safe-area-inset-bottom) + 8px)`，并监听 `visualViewport.resize` 重算；**移动端不启用「失焦收起」**（键盘收起=失焦，会打断输入）。
  3. **z-index 与遮罩**：现有层级 `Dialog z-[90]` < `toast z-[95]` < `CommandPalette z-[100]` < `CopilotPanel z-[110]`（`apps/web/app/components/ui/Dialog.vue:4`、`layouts/default.vue:...` toast、`CommandPalette.vue:...` `z-[100]`、`CopilotPanel.vue:11` `z-[110]`）。悬浮条建议 **`z-[92]`**，位于 toast 之下（toast 是 `bottom-4 left-1/2`，正好和悬浮条同一水平带 → 有悬浮条时把 toast 底部偏移改到 `bottom-24`，或用 `body[data-copilot-bar]` 加类切换）。
  4. **无障碍**：胶囊必须 `role="status" aria-live="polite"`（只念「正在执行 X」不念秒数，照 DSH 的 `visuallyHidden` 做法）；展开后容器 `role="dialog" aria-modal="false"`（**非模态**，不能挡住页面操作）；textarea 必须有 `aria-label`（「给副驾下指令」），placeholder 不算 label；`Esc` 收起但**不清空草稿**。
  5. **拖拽/吸附**：**不做拖拽**。理由：拖拽后「底部居中」的定位语义失效，且要处理边界吸附、多屏、`prefers-reduced-motion`；收益远小于成本。改为**三档位置**：`bottom-center`（默认）/ `bottom-right`（避让表格）/ `docked-right`（大屏时贴右栏，复用 `Sheet` 的 `right-0 inset-y-0` 布局）。
  6. **「失焦收起」的边界**：只在 `phase === 'idle' && !draft && !queue.length` 时才收起成胶囊；**运行中永远保持展开或显示运行胶囊**（否则用户看不到进度）。
  7. **与遮罩的关系**：现有 `CopilotPanel` 的 `bg-black/60` 遮罩（`:11`）必须去掉或改成 `bg-transparent pointer-events-none`，否则「悬浮」名不副实。
- **快捷键冲突现状（已核）**：`⌘K` → 副驾（`useCommandPalette.ts:95-101`，捕获阶段 `preventDefault + stopPropagation`）；`⌘⇧K` → 语音（`AppTopbar.vue:273-278`）；`⌘F` → 搜索（`AppTopbar.vue:277`）。**`⌘J` 空着** → 给「聚焦/展开悬浮输入框」（对齐 Linear 的 `⌘J`）。
- **命令面板 vs 副驾谁优先**：**保留现状（`⌘K` = 副驾）**，理由：`⌘K` 已经被写成副驾的全局入口，且 `CommandPaletteProvider.vue` 已注入 `openAssistant: () => openCopilot('chat')`——命令面板里也能进副驾。命令面板改用 **`⌘/`**（新增别名，在 `useCommandPalette.ts:95` 那支里加一个 `key === '/'` 分支，且仅当副驾未打开时生效）。**两者互斥**：任一方打开时，另一方的全局键直接 `return`（现状已有 `copilotIsOpen ? closeCopilot() : openCopilot('chat')` 的 toggle 语义，改为「打开即互斥关闭」）。

### Q5 步骤清晰化：信息层级与 IA

用户原话拆成三个诉求 → 三块 UI：

| 诉求 | UI | 数据 |
|---|---|---|
| 「不知道做了什么」 | **步骤卡列表**（按 turn 分组、每条含参数摘要 + 状态 + 耗时） | `StepEvent[]` + `CopilotActionResult.data` |
| 「没有思考链」 | **思考链折叠块**（一行摘要 + 展开正文） | 现状只有 `StepEvent.message`（**粗粒度**）；细粒度需 SSE（§5.5） |
| 「没有输出最终结果」 | **结论卡**（一句话结论 + 改变了什么 + 跳转链接） | 新增 `PlanOutcome`（§5.7） |

**信息架构（先结论后细节，四层）**：

```
┌─ Turn 头（一行，可折叠）───────────────────────────────┐
│ ✓ 已完成，用时 12 秒 · 3 次工具调用 · 2 次消息   [展开] │  ← L1 结论层
├─ 结论卡（默认展开，最重要）─────────────────────────────┤
│ 已把「抖音 · codex · 近 7 天 · 低粉爆款」应用到选题页    │  ← L2 结论
│ [打开选题页]  [撤销筛选]                                │
├─ 步骤卡列表（默认展开，一行一条）───────────────────────┤
│ ▸ ① navigate    → /sources              0.3s  ✓        │  ← L3 过程
│ ▸ ② setFilter   {platforms:[抖音],days:近7天} 1.2s ✓   │
│ ▸ ③ searchTopics{keyword:codex,limit:5}     0.8s ✓     │
├─ 思考链（默认折叠，一行摘要）───────────────────────────┤
│ 🧠 正在筛选选题 · 已找到 5 个候选              [展开]  │  ← L4 推理
└────────────────────────────────────────────────────────┘
```

要点：
- **L1 在 L2 之上**：用户先看到「成没成、多久」，再看到「成了什么」。
- **L3 每条一行**（24-28px），左侧图标表状态，右侧等宽数字表耗时（`font-variant-numeric: tabular-nums`，照 DSH）。
- **L3 展开**才显示参数 JSON（照 DSH `bodyRaw`：只在展开时格式化）与返回摘要（`output` 为 null 则不渲染 Output 区）。
- **L4 在最下**：思考链是「补充证据」，不该抢结论的位置。

---

## 5. 落地方案（文件级）

### 5.1 目标组件树

```
apps/web/app/layouts/default.vue                       [改] 挂 <CopilotDock />，调整 toast 偏移
└─ apps/web/app/components/copilot/CopilotDock.vue     [新] 悬浮容器：胶囊 ⇄ 面板（同一 DOM 切 data-state）
   ├─ CopilotPill.vue                                  [新] 未展开态：细胶囊 + 脉冲点 + 一行当前步骤
   └─ CopilotSurface.vue                               [新] 展开态：header + 滚动区 + composer
      ├─ CopilotTurnBlock.vue                          [新] 按 turn 分组（L1 头 + 结论卡 + 步骤 + 思考链）
      │  ├─ CopilotOutcomeCard.vue                     [新] L2 结论卡（结论 + 变更 + 跳转/撤销）
      │  ├─ CopilotStepList.vue                        [新] L3 步骤卡列表（含折叠）
      │  │  └─ CopilotStepRow.vue                      [新] 单步：图标/名称/参数摘要/耗时/状态
      │  └─ CopilotReasoning.vue                       [新] L4 思考链折叠块
      ├─ CopilotQueueDock.vue                          [新] 队列 chips（{n} 条排队消息 / 发送中…）
      ├─ CopilotConfirmCard.vue                        [新] 从 CopilotPanel.vue:254 抽出
      ├─ CopilotClarifyCard.vue                        [新] 从 CopilotPanel.vue 现有选项卡抽出
      └─ CopilotComposer.vue                           [新] textarea + 附件/语音 + 发送-停止同位按钮
apps/web/app/components/copilot/CopilotPanel.vue       [改] 保留为「大屏独立窗口」形态，内部复用 CopilotSurface
```

> 组件自动全局注册（`apps/web/nuxt.config.ts` `components: [{ path: '~/components', pathPrefix: false }]`），**无需 import**；但同目录同名会冲突，所以统一 `Copilot` 前缀。

### 5.2 P0 / P1 / P2 拆分

#### P0（1-2 天）：把「输入框 + 发送/停止 + 排队 + 步骤卡」做对，不加后端

| 动作 | 文件 | 内容 |
|---|---|---|
| 新增 | `apps/web/app/components/copilot/CopilotComposer.vue` | textarea 自适应（§5.3）、`idle\|streaming\|stopped` 三态按钮、IME/repeat 防护、`⌘Enter` 排队发送 |
| 新增 | `apps/web/app/components/copilot/CopilotQueueDock.vue` | chips 列表 + `{n} 条排队消息` + 删除/编辑/立即发送 |
| 新增 | `apps/web/app/components/copilot/CopilotStepRow.vue` | 单步一行：状态图标 / 动作名 / 参数摘要 / 耗时 / 展开详情 |
| 新增 | `apps/web/app/components/copilot/CopilotStepList.vue` | 按 `turnId` 分组的步骤列表 + 折叠 |
| 新增 | `apps/web/app/components/copilot/CopilotReasoning.vue` | 折叠态一行摘要 + 展开正文（数据来自 `steps` 聚合） |
| 改 | `apps/web/app/composables/useAgenticCopilot.ts` | 加 `phase` / `queue` / `activeTurnId` / `turnStartedAt` / `outcome`；`pushStep` 带 `turnId` 与 `startedAt/endedAt`；`send()` 在 `loading` 时入队而非 `return`；`stopPlan()` 复位 `loading` 并把 `pending/running` 步标 `skipped` |
| 改 | `apps/web/app/components/copilot/CopilotPanel.vue` | 输入区换成 `<CopilotComposer>`；步骤时间线（`:144-155`）换成 `<CopilotStepList>`；`watch` 滚动加「贴底才跟随」判定 |

#### P1（2-3 天）：悬浮入口 + 结论卡 + 后端取消/轮询

| 动作 | 文件 | 内容 |
|---|---|---|
| 新增 | `apps/web/app/components/copilot/CopilotDock.vue` | 胶囊 ⇄ 面板（§5.6）、`⌘J`、失焦收起规则、`z-[92]` |
| 新增 | `apps/web/app/components/copilot/CopilotPill.vue` | 细胶囊 + 脉冲 + 一行当前步骤 + 计时 |
| 新增 | `apps/web/app/components/copilot/CopilotOutcomeCard.vue` | 结论 + 变更摘要 + 「打开页面/撤销」 |
| 改 | `apps/web/app/layouts/default.vue` | 挂 `<CopilotDock />`；右下角 FAB（`Sparkles` 那颗）改成「展开副驾」而非打开模态；toast 容器加 `data-copilot-bar` 偏移 |
| 改 | `apps/web/app/composables/useCommandPalette.ts` | 加 `⌘/` 别名；副驾与面板互斥 |
| 新增 | `apps/api/src/agentic/agentic.controller.ts`（改） | 加 `@Post(':planId/cancel')`、`@Get(':planId/state')`（轮询用） |
| 改 | `apps/api/src/agentic/saga.coordinator.ts` | 加 `cancel(planId)`：置 `failed`，把 `pending/running` 步 emit 成 `skipped`（`emit` 已支持该状态） |
| 改 | `apps/web/app/composables/useAgenticCopilot.ts` | 轮询 `GET /:planId/state`（800ms，仅 `phase==='streaming'`）驱动 `steps` 增量 |
| 改 | `apps/web/app/composables/useApi.ts` | 加 `signal?: AbortSignal`（§5.4） |

#### P2（3-5 天）：SSE 实时流 + 真思考链 + 持久化

| 动作 | 文件 | 内容 |
|---|---|---|
| 新增 | `apps/api/src/agentic/plan-event-bus.ts` | `Map<planId, Set<Subscriber>>`，`saga.emit` 时广播 |
| 改 | `apps/api/src/agentic/saga.coordinator.ts` | `emit()`（`:340`）末尾 `this.bus.publish(state.plan.planId, event)` |
| 改 | `apps/api/src/agentic/agentic.controller.ts` | 加 `@Get(':planId/stream')`（`@Res()` 手写 `text/event-stream`，无新依赖） |
| 新增 | `apps/web/app/composables/useCopilotStream.ts` | `EventSource` 封装 + 断线重连 + 事件分发 |
| 改 | `apps/api/src/agentic/agentic.service.ts` | 若上游支持，把模型 token 级 reasoning 透传成 `reasoning` 事件；否则先把 `assistantText` 分片推 |
| 改 | `apps/web/app/composables/useAgenticCopilot.ts` | 用 stream 替代轮询；保留轮询降级开关 |

### 5.3 输入框规格（照搬 DSH）

```vue
<!-- apps/web/app/components/copilot/CopilotComposer.vue -->
<template>
  <div
    class="rounded-[14px] border border-border bg-card shadow-sm transition-colors focus-within:border-ring/60"
    data-composer-card
  >
    <!-- 队列 dock：卡片之上、同一形状（照 QueueDock.module.css:28-59） -->
    <CopilotQueueDock v-if="queue.length" :items="queue" @remove="onRemove" @edit="onEdit" @send-now="onSendNow" />

    <!-- 滚动容器：max-height 锁 14 行（DSH --dsh-composer-text-max-height: 336px） -->
    <div class="overflow-y-auto" :style="{ maxHeight: 'var(--md-composer-text-max-height)' }">
      <textarea
        ref="ta"
        v-model="draft"
        rows="1"
        aria-label="给副驾下指令"
        class="w-full resize-none bg-transparent px-3.5 pt-2.5 text-[13.5px] leading-6 outline-none placeholder:text-muted-foreground/70"
        :style="{ minHeight: '36px' }"
        @input="autoGrow"
        @keydown="onKeydown"
        @compositionstart="composing = true"
        @compositionend="onCompositionEnd"
      />
    </div>

    <!-- 工具行：左 附件/语音，右 发送-停止同位 -->
    <div class="flex flex-wrap items-center gap-3 px-2 pb-1.5 pt-0.5">
      <button type="button" class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-secondary"
              aria-label="添加附件" @mousedown.prevent="keepFocus">…</button>
      <button type="button" class="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-secondary"
              aria-label="语音输入（⌘⇧K）" @mousedown.prevent="keepFocus" @click="emit('voice')">…</button>
      <span class="ml-auto font-mono text-[10.5px] text-muted-foreground">{{ hint }}</span>
      <button
        type="submit"
        class="grid h-[34px] w-[34px] flex-none place-items-center rounded-full transition-colors disabled:opacity-40"
        :class="phase === 'streaming' ? 'bg-destructive/90 text-white' : 'bg-primary text-primary-foreground'"
        :aria-label="primaryLabel"
        :aria-busy="phase === 'streaming'"
        :disabled="primaryDisabled"
        @mousedown.prevent="keepFocus"
        @click="onPrimary"
      >
        <!-- 停止：方块（DSH InputBar.tsx:574-578） -->
        <svg v-if="phase === 'streaming'" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
          <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
        </svg>
        <!-- 发送中（已提交等首包）：旋转环 -->
        <svg v-else-if="phase === 'submitted'" class="animate-spin" viewBox="0 0 16 16" width="16" height="16" aria-hidden>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-width="2" />
          <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
        <!-- 空闲：上箭头 -->
        <svg v-else viewBox="0 0 16 16" width="16" height="16" aria-hidden>
          <path d="M8.31.98a2.1 2.1 0 0 1 .95.45c.23.18.47.43.72.68l4.73 4.73-1.42 1.41L9 3.96v11.08H7V3.96L2.7 8.25 1.29 6.84l4.73-4.73c.25-.25.49-.49.72-.68a2.1 2.1 0 0 1 .57-.45Z" fill="currentColor" />
        </svg>
      </button>
    </div>
  </div>
</template>
```

**尺寸规格表**（对照 DSH）：

| 项 | 值 | DSH 出处 |
|---|---|---|
| 卡片圆角 | `14px`（项目用 `rounded-[14px]`；DSH 用 `--dsw-radius-panel`） | `InputBar.module.css:54` |
| 输入区最小高 | `36px`（空态 `52px`） | `:190` `min-height: 36px`；`:258` `52px` |
| 输入区最大高 | **14 行 × 24px = 336px** | `ConversationRoot.module.css:435,441` |
| 输入区 padding | `4px 8px 0 14px` | `:186-194` |
| 字号/行高 | `13.5px / 24px` | `.card { font-size: var(--dsh-content-font-size,14px); line-height: calc(24px + delta) }` |
| 工具行 padding | `2px 8px 6px`，gap `12px`（窄容器 `8px`） | `:273-340` |
| 发送按钮 | **34×34 圆形**，`border-radius: 999px` | `:398-410` |
| 按钮位移 | `transform: translateY(-2px)`（对齐输入框基线） | `:398` |
| 卡片最大宽 | `min(calc(100% - 16px), 952px)` 窄屏 / `content + 32px` 宽屏 | `ConversationRoot.module.css:472,480` |
| 左右安全边距 | `16px` / 窄屏 `8px` | `:473,481` |
| 队列 dock 内缩 | `8px` | `:474` |

**自适应高度（`field-sizing` 优先 + `scrollHeight` 降级）**：

```ts
const MAX_LINES = 14;
const LINE_HEIGHT = 24;

function autoGrow() {
  const el = ta.value; if (!el) return;
  el.style.height = 'auto';                                   // 必须先归零，否则只增不减
  const max = MAX_LINES * LINE_HEIGHT;                        // 336
  const next = Math.min(el.scrollHeight, max);
  el.style.height = `${Math.max(next, 36)}px`;
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
}

// 粘长文本 / 拖入 / 程序写入（如语音识别结果）后也要重算
watch(() => props.modelValue, () => nextTick(autoGrow));
onMounted(() => { nextTick(autoGrow); ta.value?.focus(); });
```

> CSS 先行（现代浏览器）：`field-sizing: content; min-height: 36px; max-height: 336px;`——Tailwind v4 可用 `[field-sizing:content]` 任意值写法。`scrollHeight` 版本作为 Safari < 17 的降级（照 [shadcn prompt-input](https://www.shadcn.io/ui/prompt-input) 的说明）。

**键盘（照 DSH `keymap.ts` + shadcn 的坑）**：

```ts
const composing = ref(false);
let composingTimer: ReturnType<typeof setTimeout> | null = null;

function onCompositionEnd() {
  // Safari 在 Enter keydown 之前就结束组字，靠一个短窗口兜住
  composingTimer = setTimeout(() => { composing.value = false; }, 80);
}

function isComposing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229 || composing.value;
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); emit('collapse'); return; }   // 不清草稿
  if (e.key !== 'Enter') return;
  if (e.shiftKey) return;                              // Shift+Enter 原生换行（含组字中）
  if (isComposing(e)) return;                          // IME 选词，不提交、不 preventDefault
  if (e.repeat) { e.preventDefault(); return; }        // 长按 Enter 不连发
  e.preventDefault();
  if (e.metaKey || e.ctrlKey) emit('queue-send', draft.value);   // ⌘/Ctrl+Enter = 排队发送（取反语义）
  else emit('send', draft.value);
}
```

**粘贴长文本**：`@paste` 里若 `clipboardData.getData('text').length > 4000`，截断为「前 4000 字 + `…（已截断 N 字）`」并 toast 提示；同时 `nextTick(autoGrow)`。

**附件/语音按钮位**：左侧（对齐 DSH `.tools` 在左、`.trailing` 在右，`InputBar.module.css:291-340`）；语音复用现有 `startCopilotVoice/stopCopilotVoice`（`useAgenticCopilot.ts` 顶层导出）与 `AppTopbar.vue` 的 `registerAgenticVoiceBridge`。

### 5.4 排队机制（TS 类型与函数签名）

```ts
// apps/web/app/composables/useAgenticCopilot.ts —— 追加类型

/** 输入框按钮状态机（照 DSH primaryStops/sending 与 AI SDK status 四态收敛为三态） */
export type ComposerPhase = 'idle' | 'submitted' | 'streaming' | 'stopped';

/** 一条排队中的用户输入 */
export interface QueuedTurn {
  id: string;                 // crypto.randomUUID()
  text: string;
  at: number;                 // Date.now()
  status: 'queued' | 'sending';
  /** 是否插话（在当前 turn 的下一步边界注入，而非等整轮结束） */
  steer?: boolean;
}

/** 一个 turn 的聚合视图（步骤卡/思考链/结论卡的容器） */
export interface CopilotTurn {
  id: string;
  planId: string | null;
  userText: string;
  startedAt: number;
  endedAt?: number;
  status: 'planning' | 'executing' | 'awaiting_confirm' | 'awaiting_clarify'
        | 'completed' | 'failed' | 'stopped';
  steps: CopilotStepEvent[];   // 每个 step 已带 turnId / startedAt / endedAt
  outcome?: PlanOutcome;
  stopReason?: 'user' | 'error' | 'timeout';
}

/** 结论卡数据（新增，治「没有输出最终结果」） */
export interface PlanOutcome {
  summary: string;                              // 一句话结论
  changed: Array<{ label: string; detail?: string }>;   // 改变了什么
  links: Array<{ label: string; to: string }>;  // 跳转到已改变的页面状态
  undoable: boolean;                            // 是否可撤销（Saga 补偿可用）
  undoActions?: AgentActionType[];              // 可撤销的动作名
}

// ---- state 追加字段 ----
// interface AgenticState {
//   ...
//   phase: ComposerPhase;
//   queue: QueuedTurn[];
//   turns: CopilotTurn[];
//   activeTurnId: string | null;
//   outcome: PlanOutcome | null;
// }
```

**函数签名**：

```ts
/** 入队（飞行中）或立即发送（空闲）。返回入队项；被拒绝时返回 null。 */
function submit(text?: string): QueuedTurn | null;

/** 派发队列下一条；由 runLoop 收尾时自动调用。内部保证串行（running 标记 + await）。 */
async function drainQueue(): Promise<void>;

/** 删除一条排队项（已开始发送的不可删，对应 DSH 'queue.removeFailed'） */
function removeQueued(id: string): boolean;

/** 编辑排队项文本（已开始发送的不可编辑，对应 'queue.editFailed'） */
function editQueued(id: string, text: string): boolean;

/** 立即发送：把该项提到队首并打断当前 turn（对应 DSH 'steer' / AI SDK sendQueuedMessageNow） */
async function sendQueuedNow(id: string): Promise<void>;

/** 中止当前 turn：abort fetch + POST /:planId/cancel + 保留已生成内容 */
async function abortTurn(): Promise<void>;
```

**串行化实现要点**（伪代码，落在 `runLoop` 外层）：

```ts
let draining = false;

async function drainQueue() {
  if (draining) return;                     // 单飞
  draining = true;
  try {
    while (state.queue.length && !state.stopped) {
      const next = state.queue[0];
      next.status = 'sending';
      const turn = beginTurn(next.text);    // 建 CopilotTurn，phase='submitted'
      try {
        const first = await requestRun(api, { message: next.text, route: routePath, title: pageTitle });
        await runLoop(api, first);          // 内部会 await 每一步
        turn.status = state.stopped ? 'stopped' : 'completed';
      } catch (err) {
        turn.status = 'failed'; turn.stopReason = 'error';
      } finally {
        turn.endedAt = Date.now();
        state.queue.shift();                // 只有真正跑完才出队
        state.phase = state.stopped ? 'stopped' : 'idle';
        state.activeTurnId = null;
      }
    }
  } finally { draining = false; }
}
```

**后端串行化**：不需要额外锁——`saga` 用 `planId` + `cursor` 推进，同一 `planId` 的 `result` 调用是幂等推进（`applyResult` 按 `cursor` 走）。**唯一要补的是 `cancel`**，否则「停止后下一条复用同一 plan」会串台（G8）：

```ts
// apps/api/src/agentic/saga.coordinator.ts 追加
cancel(planId: string): AgentPlan | null {
  const state = this.plans.get(planId);
  if (!state) return null;
  for (const step of state.plan.steps.slice(state.plan.cursor)) {
    if (step.action) this.emit(state, step.action.id, step.action.type, 'skipped', '用户中止，未执行');
  }
  state.plan.status = 'failed';
  state.plan.answer = '用户中止了计划。';
  return state.plan;
}
```

**UI 表现**（照 DSH `QueueDock`）：

- 0 条：dock 不渲染（`QueueDock.tsx:136` `return null`）。
- 1 条：直接展示那一行，不显示 header（`:140` `listVisible = rowCount === 1 || expanded`）。
- ≥2 条：显示 header `{n} 条排队消息` + 展开/收起箭头（`:171-181`）。
- 正在发送的那条：行内右侧 `发送中…`（`:182-183`），并禁用编辑/删除。
- 停止/出错：**队列暂停**（AI SDK 语义），chip 上显示 `已暂停 · 点击继续`。

### 5.5 思考链数据：现在能拿到什么、缺什么、怎么补

**现状盘点**：

| 想要 | 现在有吗 | 出处 |
|---|---|---|
| 步骤事件（action / status / message / 时间） | ✅ 有 | `StepEvent`（`schema.ts`）、`emit()` 13 处文案（`saga.coordinator.ts:97-292`） |
| 步骤参数 | ⚠️ 部分 | 后端 `plan.steps[].params` 存在，但 `AgentRunOutput` 只返回 `steps: plan.history`（`StepEvent[]`），**不含 params** |
| 步骤耗时 | ❌ 无 | `StepEvent` 没有 `startedAt/endedAt`；前端 `executeCall` 也没记时 |
| 最终答复 | ⚠️ 弱 | `assistantText` 有，但 `runLoop` 结束只 push「任务已执行完毕。」（`:405`） |
| token 级 reasoning | ❌ 无 | 模型调用是 `ai.chat(prompt, SYSTEM_PROTOCOL, 'copilot-agent')` 一次性返回，非流式 |
| 实时推送 | ❌ 无 | controller 只有 2 个 POST |

**最小改造（不做 SSE 也能先跑）**：

1. **给 `StepEvent` 加时间戳**（`apps/api/src/agentic/schema.ts`）：
   ```ts
   export interface StepEvent {
     // ... 现有字段
     startedAt?: number;   // 新增
     endedAt?: number;     // 新增
     paramsSummary?: string;  // 新增：由 tool params 生成的一行摘要，避免前端拿全量 JSON
   }
   ```
   `saga.emit()` 里 `startedAt` 取 `state.runtime` 里该 step 的起始时间，`endedAt` 在终态时写。

2. **前端 `AgentRunResponse` 补 `steps` 字段并消费**：
   ```ts
   interface AgentRunResponse {
     // ... 现有
     steps?: CopilotStepEvent[];   // 后端早已返回，直接接住
   }
   ```
   `requestResult` 拿到后按 `stepId` 合并进 `state.steps`（幂等 upsert，不 push 重复）。

3. **`executeCall` 记时**（前端侧，最小改动）：
   ```ts
   const startedAt = Date.now();
   const result = await def.run(params, ctx);
   const endedAt = Date.now();
   setStepStatus(call.id, ok ? 'succeeded' : 'failed', `已完成：${call.name}`, { startedAt, endedAt });
   ```

**SSE 端点定义（P2，推荐）**：

```
GET /api/copilot/agent/:planId/stream
Accept: text/event-stream
```

事件类型（`apps/api/src/agentic/stream.types.ts` 新增）：

```ts
export type CopilotStreamEvent =
  | { type: 'hello';   planId: string; status: AgentPlan['status']; cursor: number }
  | { type: 'step';    planId: string; event: StepEvent }                       // 步骤状态变化
  | { type: 'reason';  planId: string; delta: string; index: number }           // 思考/正文增量
  | { type: 'result';  planId: string; tool_calls: ModelToolCall[]; assistantText?: string }
  | { type: 'status';  planId: string; status: AgentPlan['status'] }
  | { type: 'done';    planId: string; status: 'completed' | 'failed' | 'cancelled'; answer?: string }
  | { type: 'ping';    ts: number };                                            // 15s 心跳
```

NestJS 实现（**无新依赖**，用 `@Res()` 手写，不用 `@Sse()` 以免引入 rxjs Observable 约定）：

```ts
// apps/api/src/agentic/agentic.controller.ts 追加
@Get(':planId/stream')
stream(@Param('planId') planId: string, @Res() res: Response) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',      // 关键：禁用 nginx 缓冲
  });
  const send = (e: CopilotStreamEvent) =>
    res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);

  send({ type: 'hello', planId, status: plan.status, cursor: plan.cursor });
  const off = this.bus.subscribe(planId, send);          // plan-event-bus.ts
  const ping = setInterval(() => send({ type: 'ping', ts: Date.now() }), 15_000);
  res.on('close', () => { clearInterval(ping); off(); res.end(); });
}
```

前端消费（`apps/web/app/composables/useCopilotStream.ts` 新增）：

```ts
export function useCopilotStream(planId: Ref<string | null>, handlers: {
  onStep: (e: StepEvent) => void;
  onReason: (delta: string, index: number) => void;
  onStatus: (s: AgentPlanStatus) => void;
  onDone: (status: 'completed' | 'failed' | 'cancelled', answer?: string) => void;
}) {
  let es: EventSource | null = null;
  let retry = 0;

  const connect = () => {
    if (!planId.value) return;
    es = new EventSource(`/api/copilot/agent/${planId.value}/stream`);
    es.addEventListener('step',   e => handlers.onStep(JSON.parse(e.data).event));
    es.addEventListener('reason', e => { const d = JSON.parse(e.data); handlers.onReason(d.delta, d.index); });
    es.addEventListener('status', e => handlers.onStatus(JSON.parse(e.data).status));
    es.addEventListener('done',   e => { const d = JSON.parse(e.data); handlers.onDone(d.status, d.answer); es?.close(); });
    es.onerror = () => {                     // 断线重连：1s/2s/4s/8s，上限 15s
      es?.close();
      retry = Math.min(retry + 1, 4);
      setTimeout(connect, Math.min(1000 * 2 ** retry, 15_000));
    };
  };

  onMounted(connect);
  onBeforeUnmount(() => es?.close());
}
```

**降级方案（不做 SSE 时，P1 就能上）**：

```
GET /api/copilot/agent/:planId/state
→ { status, cursor, steps: StepEvent[], pendingInteraction?: {...} }
```

前端 `setInterval(800ms)`，仅 `phase === 'submitted' | 'streaming'` 时轮询，`done` 后 `clearInterval`。**UI 差异**：

| 维度 | SSE | 轮询 800ms |
|---|---|---|
| 步骤出现延迟 | ~即时（<50ms） | 0-800ms 抖动 |
| 思考链 | 可做 token 级增量 | **只能整段替换**（无 `reason` 事件） |
| 计时显示 | 平滑（本地 1s 时钟 + 服务端锚点） | 同（本地时钟，服务端只给锚点） |
| 服务端成本 | 长连接（注意 `X-Accel-Buffering: no`、心跳） | 每 800ms 一次 GET（6s 模型超时期间约 8 次） |
| 断线 | 需重连 + 从 `cursor` 补齐 | 天然自愈 |
| 首屏 | 需等 `hello` | 需等首个轮询 |

**关键取舍**：`reason` 事件（token 级思考）依赖上游模型流式。现在 `agentic.service.ts:272` 是 `Promise.race([ai.chat(...), 6s timeout])` 一次性返回，**没有流**。所以 P2 的「真思考链」需要先改 `AiService.chat` 支持 `stream: true`（`apps/api/src/common/ai.service.ts`），这是**另一个独立改造**，本文档只给接口契约，不展开。

**在没有 token 流之前，「思考链」用现有数据能做什么**（诚实说明）：
- 能：每步的 `emit` 文案（13 种）+ 参数摘要 + 状态 + 耗时 → 拼成「推理摘要行」，例如 `正在筛选选题 · 已找到 5 个候选`（取自 `searchTopics` 的 `data.count`）。
- 不能：模型「为什么选这个动作」。这需要模型在 JSON 里额外吐一个 `thought` 字段——**最小可行方案**：在 `SYSTEM_PROTOCOL`（`agentic.service.ts:47`）里要求 `{"thought": "...", "tool_calls": [...]}`，`parseModelJson` 时取出 `thought`，作为该 turn 的第一条 reasoning 内容。**改动量：protocol 字符串 + 解析 + 一个类型字段**，无需流式。

### 5.6 悬浮输入框（需求 5）

**定位**：页面底部居中，`left-1/2 -translate-x-1/2`，`bottom: calc(env(safe-area-inset-bottom) + 12px)`；最大宽同 composer（`min(calc(100% - 32px), 720px)`，比 DSH 的 952px 窄，因为我们要避让右侧 FAB）。三档位置用 `data-position="center|right|docked"`，不做自由拖拽。

**两态同一 DOM**：

```vue
<!-- apps/web/app/components/copilot/CopilotDock.vue -->
<template>
  <Teleport to="body">
    <div
      class="fixed left-1/2 z-[92] -translate-x-1/2 transition-all duration-200"
      :style="{ bottom: 'calc(env(safe-area-inset-bottom) + 12px)', width: expanded ? 'min(calc(100vw - 32px), 720px)' : 'auto' }"
      :data-state="expanded ? 'open' : 'pill'"
      role="region"
      aria-label="创作副驾"
    >
      <!-- 胶囊：运行中才有内容；空闲且无草稿时显示极简入口 -->
      <button
        v-if="!expanded"
        type="button"
        class="flex h-9 items-center gap-2 rounded-full border border-border bg-popover/95 px-3.5 shadow-lg backdrop-blur"
        :aria-label="pillLabel"
        @click="expand()"
      >
        <span
          class="h-2 w-2 rounded-full"
          :class="running ? 'bg-primary animate-pulse' : 'bg-muted-foreground/50'"
          aria-hidden="true"
        />
        <span class="max-w-[42ch] truncate text-[12.5px] text-muted-foreground">{{ pillText }}</span>
        <ChevronUp class="h-3.5 w-3.5 text-muted-foreground" />
        <!-- 无障碍：只念状态，不念秒数 -->
        <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ a11yText }}</span>
      </button>

      <!-- 展开：完整 surface -->
      <CopilotSurface v-else ref="surfaceRef" @collapse="onCollapse" />
    </div>
  </Teleport>
</template>
```

**收起规则（精确到条件）**：

```ts
const canCollapse = computed(() =>
  state.phase === 'idle' &&
  !state.input.trim() &&
  state.queue.length === 0 &&
  !state.awaitingConfirm &&
  state.clarifyOptions.length === 0
);

function onBlur() {
  // 移动端不收起（软键盘收起会触发 blur）
  if (window.matchMedia('(pointer: coarse)').matches) return;
  if (!canCollapse.value) return;
  setTimeout(() => {                       // 延迟，避开「点按钮 → blur → 再点」竞态
    if (!dockContains(document.activeElement)) expanded.value = false;
  }, 120);
}
```

**运行中的胶囊文案**（照 DSH `RunningStatus` 的 `deepDivingFor` + `formatRunDuration`）：

- 规划中：`正在规划…`
- 执行中：`正在执行 setFilter · 第 2/3 步 · 4 秒`
- 等待确认：`等待你确认：采集 3 个来源`（**红色描边**，且**不自动收起**）
- 已停止：`已停止 · 3 步完成 · 用时 12 秒`

**坑与对策（逐条，落到代码）**：

| 坑 | 对策 |
|---|---|
| 焦点丢失 | 同一 DOM 切 `data-state`，不用 `v-if` 重建 textarea；展开后 `await nextTick(); ta.value?.focus()` |
| 移动端软键盘顶起 | 监听 `visualViewport.resize`，把 `--vvh` 写进容器 `max-height`；`bottom` 用 `env(safe-area-inset-bottom)`；`pointer: coarse` 时禁用失焦收起 |
| z-index 冲突 | 胶囊/面板 `z-[92]`；低于 `toast z-[95]`、`CommandPalette z-[100]`、`CopilotPanel z-[110]`。有悬浮条时 toast 加 `data-copilot-bar` → `bottom-24` |
| 遮挡页面内容 | `main` 加 `pb-28`（现有 `pb-20`），或 `body[data-copilot-bar] main { padding-bottom: 7rem }` |
| 无障碍 | 胶囊 `role="status" aria-live="polite"`；展开容器 `role="dialog" aria-modal="false"`；textarea `aria-label`；`Esc` 收起不清草稿；焦点陷阱**只在模态形态（CopilotPanel）**启用，悬浮形态不 trap |
| 拖拽/吸附 | 不做。三档 `data-position` 即可 |
| 与 FAB 冲突 | `layouts/default.vue` 右下角 `fixed bottom-4 right-4 z-40` 三颗钮（`:...`）与底部居中的悬浮条可能重叠（窄屏）→ 窄屏时把 FAB 移到 `bottom-24`，或悬浮条 `data-position="right"` 时让 FAB 上移 |
| 首屏闪烁 | 胶囊默认 `expanded = false`，但**运行中强制展开**（`watch(phase, p => { if (p !== 'idle') expanded.value = true })`），避免「有任务却只有一个小胶囊」 |

**快捷键**：

| 键 | 行为 | 现状 |
|---|---|---|
| `⌘/Ctrl + K` | 打开/关闭副驾面板（模态） | 已占用（`useCommandPalette.ts:95-101`） |
| `⌘/Ctrl + J` | **聚焦/展开悬浮输入框**（不打开模态） | **空闲**（全仓 grep 无 `'j'` 绑定） |
| `⌘/Ctrl + ⇧ + K` | 语音 | 已占用（`AppTopbar.vue:273-278`） |
| `⌘/Ctrl + /` | 命令面板（新增别名） | 空闲 |
| `Esc` | 悬浮态：收起（留草稿）；模态态：关闭 | 现有 `Escape → close()`（`CopilotPanel.vue:358`）需按形态区分 |

**与 CommandPalette 共存策略**：

1. **不抢 `⌘K`**。`⌘K` 继续 = 副驾（现状），因为 `CommandPaletteProvider.vue` 已把 `openAssistant` 映射到 `openCopilot('chat')`，命令面板本身也能进副驾。
2. **命令面板加 `⌘/` 别名**：在 `useCommandPalette.ts:95` 那支里加
   ```ts
   if ((e.metaKey || e.ctrlKey) && (key === 'k' || key === '/') && !e.altKey) {
     e.preventDefault(); e.stopPropagation();
     copilotIsOpen.value ? closeCopilot() : openCopilot('chat');   // 现状语义保留
     return;
   }
   ```
3. **互斥**：副驾打开时，`useCommandPalette` 里已有的 `if (copilotIsOpen.value) return`（`:105`）继续生效；命令面板打开时，`⌘J` 不响应（在 `CopilotDock` 里判断 `palette.state.open`）。
4. **语义分工写进提示**：命令面板 = 「我知道命令叫什么」（`page.collect`、`tool.theme`…，`useCommands.ts:135-229` 共 10+ 条）；副驾 = 「我说人话」。两者在 UI 上互相导流：命令面板底部已有 kbd 提示条（`CommandPalette.vue`），加一行「说人话？⌘J 叫副驾」。

### 5.7 链路清晰化（需求 6）：一次动作在 UI 上怎么走

**状态机（前端 `CopilotTurn.status`）**：

```
       submit()
idle ──────────► planning ──(run 返回 tool_calls)──► executing
                    │                                    │
                    │(assistantText only)                ├─(confirmRequired)──► awaiting_confirm ──(确认)──► executing
                    ▼                                    ├─(clarify)──────────► awaiting_clarify ──(选择)──► executing
                 completed                               ├─(某步 failed)──────► compensating ──► failed
                                                         └─(无剩余 tool_calls)──► completed
 任何状态 ──(abortTurn)──► stopped（保留已生成内容，pending/running 步 → skipped）
```

**UI 呈现（一个 turn 的四层，见 §4-Q5 图）**：

1. **用户气泡**：右侧，显示原文（超过 10 行折叠成「前 3 行 + 展开」，照 Raycast 的 Collapsed Messages）。
2. **L1 Turn 头**：一行，`✓ 已完成，用时 12 秒 · 3 次工具调用 · 2 次消息`，右侧 `[展开/收起]`。运行中显示 `深度求索中，用时 4 秒 ···`（shimmer）。**运行中不显示耗时汇总**（照 DSH `TurnProcessNodeView.tsx:18` `if (turn?.status !== 'closed') return null`），只在 header 显示实时计时。
3. **L2 结论卡**：`CopilotOutcomeCard`，`summary` + `changed[]` + `links[]` + `[撤销]`。
4. **L3 步骤卡**：`CopilotStepRow` 一行一条：
   ```
   [icon] setFilter  ·  {platforms: [抖音], days: 近7天, angle: 低粉爆款}  ·  1.2s  ✓
   ```
   - 参数摘要**一行截断**（`truncate`），展开才显示格式化 JSON（照 DSH `bodyRaw`）。
   - 状态图标复用现有 `statusDot` 配色（`CopilotPanel.vue:300`），但改成图标：`pending` 空心圆 / `running` 旋转环 / `succeeded` 勾 / `failed` 叉 / `compensated` 回转箭头 / `skipped` 斜杠。
   - 耗时右对齐等宽数字（`tabular-nums`）。
   - `failed` 行下方**直接嵌错误条**（`text-destructive` + `error` 文案），不用展开。
5. **L4 思考链**：`CopilotReasoning`，折叠一行 + 展开正文。

**失败 / 补偿的显示**（对应 `saga.coordinator.ts:290-292`）：

```
✗ 第 2 步 generateDraft 失败：额度不足
  ↳ 已按 Saga 逆序补偿 1 个已完成步骤
     ↩ collect（回滚：删除已采集的 3 条来源）      [查看]
     ⊘ navigate（无补偿动作，不可逆）
```
- 补偿步骤用 `amber` 色（现状 `CopilotPanel.vue:300` `compensated → bg-amber-500` 已有）。
- **不可逆步骤必须显式说明**（`emit` 的 `无补偿动作（xxx 不可逆）` 文案直接展示）。
- 结论卡此时变成「失败卡」：`summary` = 失败原因，`undoable = true` 时给 `[重试]`（重发同一条 user 消息，进队首）。

**最终结果的收口展示**（治「没有输出最终结果」）：

```ts
/** 由 runLoop 收尾时构造，替代现在的 pushAssistant('任务已执行完毕。') */
function buildOutcome(turn: CopilotTurn, results: CopilotActionResult[]): PlanOutcome {
  const ok = results.filter(r => r.ok);
  const changed = ok.map((r, i) => ({
    label: ACTION_LABELS[turn.steps[i]?.action ?? 'navigate'],   // 「筛选条件」「候选话题」「草稿」
    detail: summarizeData(r.data),                              // 「抖音 · 近 7 天 · 低粉爆款」
  }));
  const links: PlanOutcome['links'] = [];
  if (ok.some(r => turn.steps.some(s => s.action === 'setFilter'))) {
    links.push({ label: '打开选题页', to: '/sources' });
  }
  if (ok.some(r => turn.steps.some(s => s.action === 'generateDraft'))) {
    links.push({ label: '打开成稿页', to: '/writing' });
  }
  return {
    summary: ok.length
      ? `已完成 ${ok.length} 个操作${changed.length ? '：' + changed.map(c => c.label).join('、') : ''}`
      : '没有完成任何操作',
    changed, links,
    undoable: turn.steps.some(s => s.status === 'succeeded' && COMPENSABLE.has(s.action)),
    undoActions: turn.steps.filter(s => s.status === 'succeeded').map(s => s.action),
  };
}
```

**「结论卡 + 链接到已改变的页面状态」的关键**：链接不能只是 `/sources`，要带**回放参数**（复用现有 bridge：`apps/web/app/composables/useSourcesFilter.ts:47` `SourcesFilterBridgeParams`、`:65` `applySourcesFilterFromCopilot`）。做法：结论卡链接写成 `/sources?copilotReplay=<turnId>`，`sources.vue` 挂载时读 query 并从 `sessionStorage['metadream:copilot:topics']`（`copilotActions.ts:226` 已写入）恢复筛选态。

### 5.8 状态机字段总表（改哪个文件、加哪些字段）

| 文件 | 加/改 | 字段 / 内容 |
|---|---|---|
| `apps/web/app/composables/useAgenticCopilot.ts` | 加类型 | `ComposerPhase`、`QueuedTurn`、`CopilotTurn`、`PlanOutcome` |
| 同上 | 加 state 字段 | `phase`、`queue`、`turns`、`activeTurnId`、`outcome` |
| 同上 | 改 `CopilotStepEvent` | `+ turnId`、`+ startedAt`、`+ endedAt`、`+ paramsSummary` |
| 同上 | 改 `AgentRunResponse` | `+ steps?: CopilotStepEvent[]` |
| 同上 | 改 `send()` | `loading` 时 `enqueue()` 而非 `return` |
| 同上 | 改 `stopPlan()` | `abortTurn()`：abort + `POST /cancel` + `loading = false` + 步状态 → `skipped` |
| 同上 | 加函数 | `submit / drainQueue / removeQueued / editQueued / sendQueuedNow / abortTurn / buildOutcome` |
| `apps/api/src/agentic/schema.ts` | 改 | `StepEvent + startedAt/endedAt/paramsSummary` |
| `apps/api/src/agentic/saga.coordinator.ts` | 加 | `cancel(planId)`；`emit()` 末尾 `bus.publish(...)` |
| `apps/api/src/agentic/agentic.controller.ts` | 加 | `@Post(':planId/cancel')`、`@Get(':planId/state')`、`@Get(':planId/stream')` |
| `apps/api/src/agentic/plan-event-bus.ts` | 新 | `subscribe(planId, fn): () => void`、`publish(planId, event)` |
| `apps/web/app/composables/useApi.ts` | 改 | `opts.signal?: AbortSignal` → `fetch(..., { signal })` |
| `apps/web/app/composables/useCommandPalette.ts` | 改 | `⌘/` 别名；`⌘J` 交给 `CopilotDock` |
| `apps/web/app/layouts/default.vue` | 改 | 挂 `<CopilotDock />`；`main` 加 `pb-28`；toast 偏移 |

### 5.9 CSS 关键类（Tailwind v4 任意值，不新增依赖）

```css
/* 输入卡片 */
.md-composer      { @apply rounded-[14px] border border-border bg-card shadow-sm transition-colors focus-within:border-ring/60; }
/* 输入区滚动容器：14 行上限 */
.md-composer-scroll { max-height: var(--md-composer-text-max-height, 336px); overflow-y: auto; }
.md-composer-scroll::-webkit-scrollbar-track { margin-top: 8px; }   /* 照 DSH InputBar.module.css:157 */

/* 发送-停止同位按钮 */
.md-composer-primary { @apply grid h-[34px] w-[34px] flex-none place-items-center rounded-full transition-colors disabled:opacity-40; transform: translateY(-2px); }
.md-composer-primary[data-sending] { opacity: 1; cursor: progress; }   /* 照 DSH :437 */

/* 步骤卡一行（24-28px） */
.md-step-row { @apply flex h-7 items-center gap-2 text-[12.5px] leading-7; }
.md-step-row .md-step-name { @apply font-medium; }
.md-step-row .md-step-sep  { width: 2px; height: 2px; border-radius: 1px; margin: 0 8px; background: var(--color-muted-foreground); opacity: .5; }
.md-step-row .md-step-summary { @apply min-w-0 flex-1 truncate; }
.md-step-row .md-step-dur { font-variant-numeric: tabular-nums; @apply font-mono text-[11px] text-muted-foreground; }

/* 思考链：折叠态高度锁死（照 DSH ReasoningRow.module.css:6-9） */
.md-reasoning:not([data-expanded]) { contain: size layout; height: 28px; }
.md-reasoning[data-expanded] [data-open] { position: sticky; top: 0; z-index: 1; background: var(--color-card); }
.md-reasoning .md-reasoning-summary[data-streaming] {
  mask-image: linear-gradient(to right, black calc(100% - 48px), transparent);   /* 照 DSH :59-61 */
}

/* 队列 dock：与输入卡同一形状的上半（照 QueueDock.module.css:28-59） */
.md-queue-dock { @apply overflow-hidden rounded-t-[14px]; border: 0.5px solid var(--color-border); border-bottom: none; }
.md-queue-dock::before { background: var(--color-popover); backdrop-filter: blur(8px); }

/* 悬浮胶囊 */
.md-copilot-pill { @apply flex h-9 items-center gap-2 rounded-full border border-border bg-popover/95 px-3.5 shadow-lg backdrop-blur; }
.md-copilot-pill[data-awaiting] { @apply border-destructive/60; }   /* 等确认时红描边 */

/* 减弱动效 */
@media (prefers-reduced-motion: reduce) {
  .md-composer-primary svg.animate-spin { animation-duration: 2400ms; }   /* 照 DSH :446 */
  .md-copilot-pill .animate-pulse { animation: none; }
}
```

### 5.10 无障碍清单

| 项 | 要求 | 现状/改法 |
|---|---|---|
| textarea label | `aria-label="给副驾下指令"`（placeholder 不算 label） | 现在没有（`CopilotPanel.vue:167` 无 aria-label） |
| 按钮语义 | 每个 icon 按钮都有 `aria-label`，且**随状态变**（`发送消息` / `停止生成` / `正在发送消息`） | 现在停止按钮写死「停止计划」 |
| busy 态 | `aria-busy={phase !== 'idle'}` | 无 |
| 步骤列表 | 容器 `role="list"`，每行 `role="listitem"`，状态变化用 `aria-live="polite"` 播报 | 无 |
| 思考链 | 折叠按钮 `aria-expanded`，运行中额外 `sr-only` 文本「思考中」 | 无 |
| 队列 | 每条 chip 的删除按钮 `aria-label="删除排队消息：{前 20 字}"` | 无 |
| 焦点 | 悬浮形态**不 trap**；模态形态 trap（现有 `role="dialog" aria-modal="true"`，但无 trap 实现） | 需补 |
| 减弱动效 | `prefers-reduced-motion` 下调慢 spinner、关脉冲 | 需补 |
| 键盘可达 | 步骤行可 `Tab` 到并 `Enter` 展开；`Esc` 收起不丢草稿 | 需补 |

---

## 6. 实施清单

| # | 阶段 | 文件名 | 动作 | 验收标准 |
|---|---|---|---|---|
| 1 | P0 | `apps/web/app/components/copilot/CopilotComposer.vue` | 新增 | 输入 1-14 行高度随内容增长、超 14 行内部滚动；`Shift+Enter` 换行；中文输入法选词回车不发送；长按 Enter 只发一次 |
| 2 | P0 | 同上 | 新增 | 右下角 34px 圆形按钮：`idle` 上箭头 / `streaming` 方块 / `submitted` 旋转环；`aria-label` 随状态变；点击不抢输入框焦点 |
| 3 | P0 | `apps/web/app/components/copilot/CopilotQueueDock.vue` | 新增 | 飞行中按 Enter 入队并显示 chips；0 条不渲染、1 条直出、≥2 条显示 `{n} 条排队消息`；发送中那条显示 `发送中…` 且不可编辑/删除 |
| 4 | P0 | `apps/web/app/composables/useAgenticCopilot.ts` | 改 | `send()` 在 `loading` 时入队（不再 `return`）；`drainQueue()` 串行派发；turn 结束后自动跑下一条 |
| 5 | P0 | 同上 | 改 | `stopPlan()` → `abortTurn()`：abort fetch、`loading=false`、`pending/running` 步 → `skipped`、已生成内容保留 |
| 6 | P0 | `apps/web/app/components/copilot/CopilotStepRow.vue` | 新增 | 一行显示「状态图标 · 动作名 · 参数摘要（截断）· 耗时」；展开显示格式化 JSON；`failed` 行内嵌错误条 |
| 7 | P0 | `apps/web/app/components/copilot/CopilotStepList.vue` | 新增 | 步骤按 `turnId` 分组；每组可折叠；运行中组显示实时计时 |
| 8 | P0 | `apps/web/app/components/copilot/CopilotReasoning.vue` | 新增 | 折叠态固定 28px 一行摘要；展开显示正文；流式时右缘渐隐；**结束不自动收起** |
| 9 | P0 | `apps/web/app/components/copilot/CopilotPanel.vue` | 改 | 输入区换成 `<CopilotComposer>`；步骤时间线（`:144-155`）换成 `<CopilotStepList>`；滚动改为「贴底才跟随」 |
| 10 | P1 | `apps/web/app/components/copilot/CopilotDock.vue` | 新增 | 未展开只显示细胶囊（脉冲点 + 一行当前步骤）；点击/`⌘J` 展开完整面板；满足收起条件时失焦自动收起；移动端不失焦收起 |
| 11 | P1 | `apps/web/app/components/copilot/CopilotPill.vue` | 新增 | 四种文案（规划中/执行中 N/M/等待确认/已停止）；`role="status" aria-live="polite"` 只念状态不念秒数；等待确认时红描边且不自动收起 |
| 12 | P1 | `apps/web/app/components/copilot/CopilotOutcomeCard.vue` | 新增 | 显示一句话结论 + 改变了什么 + `[打开选题页]`/`[打开成稿页]` 链接（带 `copilotReplay` query）+ `[撤销]` |
| 13 | P1 | `apps/web/app/layouts/default.vue` | 改 | 挂 `<CopilotDock />`；`main` 加 `pb-28`；toast 在有悬浮条时上移到 `bottom-24`；右下角 FAB 不再打开模态 |
| 14 | P1 | `apps/web/app/composables/useCommandPalette.ts` | 改 | `⌘/` 可打开命令面板；`⌘K` 仍为副驾；两者互斥（一方打开时另一方键失效） |
| 15 | P1 | `apps/api/src/agentic/agentic.controller.ts` | 改 | 新增 `POST /:planId/cancel`（返回 `{ status: 'failed' }`）、`GET /:planId/state`（返回 `{ status, cursor, steps }`） |
| 16 | P1 | `apps/api/src/agentic/saga.coordinator.ts` | 改 | `cancel(planId)` 把未执行步 emit 成 `skipped` 并置 `failed`；重复调用幂等 |
| 17 | P1 | `apps/web/app/composables/useAgenticCopilot.ts` | 改 | `phase==='submitted'\|'streaming'` 时 800ms 轮询 `/:planId/state`，增量合并 `steps`；`done` 后停轮询 |
| 18 | P1 | `apps/web/app/composables/useApi.ts` | 改 | 支持 `opts.signal`，中止后抛 `AbortError` 且不被当成失败 toast |
| 19 | P2 | `apps/api/src/agentic/plan-event-bus.ts` | 新增 | `subscribe(planId, fn)` 返回退订函数；`publish` 对无订阅者静默；退订后无泄漏 |
| 20 | P2 | `apps/api/src/agentic/agentic.controller.ts` | 改 | `GET /:planId/stream` 返回 `text/event-stream`，带 `X-Accel-Buffering: no`，15s 心跳，`close` 时清理 |
| 21 | P2 | `apps/web/app/composables/useCopilotStream.ts` | 新增 | 消费 `hello/step/reason/status/done/ping`；断线指数退避重连（1/2/4/8s，上限 15s）；组件卸载即关 |
| 22 | P2 | `apps/api/src/agentic/agentic.service.ts` | 改 | `SYSTEM_PROTOCOL` 要求 `{"thought": "...", "tool_calls": [...]}`；`parseModelJson` 取出 `thought` 作为首条 reasoning |
| 23 | P2 | `apps/api/src/agentic/schema.ts` | 改 | `StepEvent + startedAt/endedAt/paramsSummary`；`AgentRunOutput.steps` 类型同步 |
| 24 | P2 | `apps/web/app/composables/useAgenticCopilot.ts` | 改 | 用 stream 替代轮询；保留 `usePolling` 开关作为降级 |

---

## 7. 未取证 / 待确认

| 项 | 状态 | 说明 |
|---|---|---|
| ChatGPT「发送变停止方块」的具体 DOM/样式 | **未取证** | 官方文档未描述；仅产品界面共识。本文只作设计参照，不作为证据 |
| ChatGPT「飞行中排队消息」 | **未取证** | 无官方文档 |
| Claude 发送/中止按钮状态切换 | **未取证** | 文档只讲「model menu next to the send button」 |
| Cursor 步骤流 UI 细节 | **未取证** | `cursor.com/docs` 已 302 到 `docs.grok.com/build`，文档只讲能力不讲 UI |
| Linear Agent 的进度展示具体形态 | **未取证** | 只有「show its progress as it works」一句 |
| v0 排队/思考链 | **未取证** | 文档聚焦 Git 集成与编辑器 |
| 「未聚焦整块隐藏、只留细胶囊」的直接对标实现 | **未取证** | 公开文档未找到；按本仓库需求自研（§5.6） |
| `field-sizing` 在 Safari 17 前的支持 | 需实测 | 已给 `scrollHeight` 降级 |
| `EventSource` 经 Nuxt `nitro.devProxy` 是否保持流式 | 需实测 | 若被缓冲，改用 `fetch` + `ReadableStream` 手解析 SSE（无新依赖） |
| 上游模型是否支持 `stream: true` | 需查 `apps/api/src/common/ai.service.ts` | P2 的 token 级思考链依赖它 |

---

## 8. 一页速查（给实现者的最短路径）

1. **先改 `useAgenticCopilot.ts` 的 `AgenticState`**：加 `phase` / `queue` / `turns` / `activeTurnId` / `outcome`，`CopilotStepEvent` 加 `turnId` / `startedAt` / `endedAt`。
2. **`send()` 把 `return` 换成 `enqueue()`**，`stopPlan()` 换成 `abortTurn()`（发 `POST /cancel`）。
3. **`CopilotComposer.vue`**：textarea + `scrollHeight` 自适应 + 34px 圆形三态按钮 + IME/repeat 防护。
4. **`CopilotStepRow.vue`**：一行 24-28px，「图标 · 名称 · 参数摘要 · 耗时」，展开看 JSON。
5. **`CopilotOutcomeCard.vue`**：一句话结论 + 改变了什么 + 带 `copilotReplay` 的跳转链接。
6. **`CopilotDock.vue`**：胶囊 ⇄ 面板同一 DOM，`z-[92]`，`⌘J` 唤起，`pointer: coarse` 禁用失焦收起。
7. 后端补 `POST /cancel` + `GET /state`（P1），再补 `GET /stream`（P2）。
8. 全程不加新依赖：`EventSource` / `AbortController` / `visualViewport` 都是浏览器原生。
