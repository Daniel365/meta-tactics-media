# 全局 AI 助手：一句话成片 + 意图路由 + 三处缺陷修复

> 日期：2026-12-14　范围：`apps/api/src/agentic/`、`apps/api/src/sources/`、`apps/api/src/tasks/`、`apps/web/app/composables/`
> 关联调研：[research/02-oss-tts-avatar-tech.md](research/02-oss-tts-avatar-tech.md)、[research/04-architecture-data-model.md](research/04-architecture-data-model.md)、[COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md](COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md)

---

## 0. 用户的三个报障与真实根因

| 报障 | 用户看到的现象 | 真实根因 | 层级 |
|---|---|---|---|
| ① 助手能力不行 | 发什么都回同一句「我可以带你去选题页，并自动设置平台=抖音、关键词=codex、近 7 天、低粉爆款筛选。」 | 模型通道根本没调用成功 → 每次走 `fallbackAnswer()` 的固定话术分支 | 后端 |
| ② 复制功能有问题 | 点 assistant 气泡的复制按钮，无反应、无提示 | `copyMessage()` 的 id 前缀解析与真实 message id 体系不匹配，静默 return | 前端 |
| ③ 提取原文用不了 | 点选题 item 的「提取原文」，页面无反应 / 服务挂掉 | `JobsService` 失败补偿里嵌套事务 → SQLite 抛错 → 异常逃出 `setImmediate` 杀掉 API 进程 | 后端 |

三条都不是「功能没做」，而是**链路中某一段静默失败，且失败不可见**。这本身就是设计缺陷：用户没办法知道发生了什么、也不知道该等还是该重试。

---

## 1. bug ①：为什么一直回那句固定话术

### 1.1 两层根因

```
用户输入
  → AgenticService.run()
     → harness.decide()          # P1：委托 Python agent（未启用则跳过）
     → askModel()                # P0：本地 AiService 规划
        → AiService.chat()
           → AI_LOCAL_AGENT=codex → codexComplete()   ← 第一层：CLI 配额耗尽
           → 否则 OpenAI-compatible 通道               ← 第二层：.env 里压根没配
        → 返回空字符串
     → fallbackAnswer()          ← 固定话术在这里
```

**第一层（表面原因）**：`apps/api/.env` 里 `AI_LOCAL_AGENT=codex`。`apps/api/src/common/ai.service.ts` 的 `chat()` 优先走本地 `codex exec` CLI。实测：

```
ERROR: You've hit your usage limit. To continue using Codex, start a free trial of Plus
today (https://chatgpt.com/explore/plus), or try again at Dec 25th, 2026 10:00 PM.
```

每次返回空 → 落到兜底。

**第二层（结构性原因）**：`OPENAI_BASE_URL` / `OPENAI_API_KEY` 原本没配，所以就算关掉 codex 也没有可用通道。

### 1.2 修复

`apps/api/.env`：

```env
AI_LOCAL_AGENT=                                    # 原 codex；置空后不再走 CLI
OPENAI_BASE_URL=http://127.0.0.1:18472/v1          # 本机 opencode-bridge
OPENAI_API_KEY=local-bridge-no-key
OPENAI_MODEL=deepseek-v4.1-flash-free
AGENT_MODEL_TIMEOUT_MS=20000                       # 新增，见下
```

`apps/api/src/agentic/agentic.service.ts`：

- **超时从 6s 抬到 20s（可配）**。原 `setTimeout(..., 6_000)` 会把一次 2.5–3.7s 的正常调用在抖动时直接判死。改成 `Number(process.env.AGENT_MODEL_TIMEOUT_MS || 20_000)`。
- **`fallbackAnswer()` 重写**，不再输出「我可以带你去…」。那句话是整件事里最误导用户的一处：它让用户以为助手真的执行了，实际什么都没发生。

```
成片类请求 → 「AI 推理通道当前不可用，这一条**没有**开始成片（没有生成稿件，也没有创建
              渲染任务）。你的这句话我已保留。可先恢复模型通道…或直接去「写作」页手动写
              口播稿，再到「成片」页渲染。」
其它请求   → 「AI 推理通道当前不可用，所以这次没有执行任何操作。原因是模型调用没有返回
              有效结果（超时或通道未配置）；你的输入已保留。」
```

原则：**说清发生了什么、为什么、现在能做什么。** 不假装成功。

### 1.3 但通道通了之后，模型仍然不肯出 tool_calls

配好通道后，`POST /api/copilot/agent/run` 输入「deepseek flash 4.1 1214 它来了…做成视频」，返回的仍是：

```json
{ "intent": "general", "tool_calls": [], "assistantText": "这里是「元弈梦媒」——一个把「找选题 → 写稿 → 成片」串成一条链的内容工作台…" }
```

也就是说：模型把「一句话内容主张」误判成「你在问我能做什么」，回了一段产品介绍。

我在 `SYSTEM_PROTOCOL` 里加了「最高优先场景 · 一句话成片」段落（明确要求直接两条 tool_call、禁 navigate/searchTopics、禁自行编稿、script 必须写占位符），**模型依然不执行**。

> 踩坑：`SYSTEM_PROTOCOL` 是模板字符串，我在里面写了反引号包住占位符 → 直接截断模板，编译报 `TS1180` / `TS1005` / `TS1128`。占位符必须裸写。

### 1.4 正确解法：确定性前置路由

这类请求**结构极稳定、参数可完全推导**，不该交给概率模型决定。在 `run()` 里、`appendUserMessage` 之后、`harness.decide` 之前插入一条规则分支：

```ts
const oneShot = this.detectOneShotVideo(message, history);
if (oneShot) {
  // 直接构造两条 tool_calls，不经过模型
}
```

`detectOneShotVideo(message, history)` 的判定条件（全部满足才命中，避免误吞普通问题）：

| 条件 | 规则 | 为什么 |
|---|---|---|
| 成片动词 | `/成片\|出片\|做.{0,6}视频\|生成.{0,4}视频\|剪.{0,4}条\|来.{0,4}条片\|弄.{0,4}条片\|做成.{0,4}短视频/` | 明确在下单 |
| 或成片参数 | `/竖屏\|9:16\|16:9\|六十秒\|60\s*秒\|三十秒\|30\s*秒\|配音\|音色/` | 直接给参数等价于下单 |
| 无提问语气 | 有 verb 时允许；无 verb 时若含 `怎么/如何/为什么/能不能/可不可以/是什么/吗/？` 则拒绝 | 「怎么做成视频」是咨询不是下单 |
| 内容够长 | 剥掉成片动词尾巴后，去标点 ≥ 12 字 | 只剩「帮我做个视频」时不知道该讲什么，应交回模型 clarify |
| 不重复起计划 | 上一轮 assistant 含 `正在成片\|已生成口播稿` 则跳过 | 多轮补充信息不该重新起一条计划 |

标题取用户原句剥掉动词尾巴，例如：

```
「deepseek flash 4.1 1214 它来了，听说媲美 gemini 4 neon，最强黑马，帮我做成视频」
→「deepseek flash 4.1 1214 它来了，听说媲美 gemini 4 neon，最强黑马」
```

命中的规划：

```
generateDraft { mode:'original', title, topic:title,
                goals:['更适合口播','开头 3 秒抓人','60 秒内讲完'],
                apiOnly:true, returnBody:true }        ← 必须 apiOnly，否则只导航不产正文
produceVideo  { script:'{{generateDraft.body}}', title, ratio:'9:16', voice:'Tingting' }
```

两条同批下发，`sourceLabel:'rule-one-shot'`、`intent:'composite_video'`、`status:'awaiting_confirm'`。

> `PlanSourceLabel` 是联合类型，新增标签必须同步改 `apps/api/src/agentic/schema.ts:19`，否则 `TS2322`。

### 1.5 占位符回填

`saga.coordinator.ts` 已有机制：`applyResult` → `resolveResultPlaceholders(state, result)`，把工具结果写回**所有后续步骤**的参数占位符。

`{{generateDraft.body}}` 能解析的前提是：前端回传的 `tool_result.content` 里真的带了 `data.body`。所以 `copilotActions.ts` 的 `generateDraft.run()` 里 `needBody = bool(params.apiOnly) || bool(params.returnBody)` 是有意义的——它会直连 `POST /workspaces/{ws}/writing`、轮询 job 到 `success`、取 `result.content.body` 回填。

实测（带真实 data 回传）：

```
next params keys: ['script', 'title', 'ratio', 'voice']
script 回填: '先说结论，免得你划走。DeepSeek Flash 4.1 1214 这一版，更像一次大改。'
```

不带 data 时 `script` 是 `'None'`——这正是「点了确认但成片失败」的隐性路径：`produceVideo` 拿到空 script，`copilotActions.ts` 里 `script.replace(/\{\{[^}]+\}\}/g,'').trim()` 为空 → 返回 `{ok:false, error:'缺少口播稿正文，请先生成稿件再成片'}`。**这条错误必须弹出来给用户看**，不能静默。

---

## 2. bug ③：提取原文 → API 进程崩溃

### 2.1 崩溃链

```
用户点「提取原文」
  → POST /workspaces/{ws}/sources/{id}/extract
  → JobsService.execute()
     → 转写失败 / 无直链
     → catch { this.db.tx(() => this.billing.refund(...)) }
        → BillingService.refund()
           → this.db.tx(...)              ← 嵌套 BEGIN IMMEDIATE
           → Error: cannot start a transaction within a transaction
     → 异常逃出 setImmediate → Node 进程退出
```

真实日志：

```
Error: cannot start a transaction within a transaction
    at StorageService.tx (.../dist/storage/storage.service.js:483:17)
    at BillingService.refund (.../billing/billing.service.js:156:17)
    at .../dist/tasks/jobs.service.js:56:30
  code: 'ERR_SQLITE_ERROR'
```

用户视角就是「点一下，整个服务挂了」。

### 2.2 三处修复

**A. 事务可重入** — `apps/api/src/storage/storage.service.ts:445`

`tx<T>(fn)` 原实现无脑 `BEGIN IMMEDIATE` / `COMMIT`。改为按深度分派：

```ts
private txDepth = 0;

tx<T>(fn: () => T): T {
  const depth = this.txDepth;
  const savepoint = `sp_${depth}`;
  if (depth === 0) this.db.exec('BEGIN IMMEDIATE');
  else this.db.exec(`SAVEPOINT ${savepoint}`);
  this.txDepth++;
  try {
    const out = fn();
    if (depth === 0) this.db.exec('COMMIT');
    else this.db.exec(`RELEASE ${savepoint}`);
    return out;
  } catch (err) {
    try {
      if (depth === 0) this.db.exec('ROLLBACK');
      else this.db.exec(`ROLLBACK TO ${savepoint}`);
    } catch { /* 回滚失败不能掩盖原始错误 */ }
    throw err;
  } finally {
    this.txDepth = depth;
  }
}
```

**B. 失败处理绝不能再抛** — `apps/api/src/tasks/jobs.service.ts` 的 `execute()` catch

```ts
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  this.logger.error(`job ${job.id} 执行失败：${message}`);
  try {
    this.db.tx(() => this.billing.refund(...));
  } catch (refundErr) {
    // 内层事务再崩就会杀掉整个 API 进程，用户看到的是「点一下服务直接挂」。
    this.logger.error(`退款失败（已降级直写状态）：${String(refundErr)}`);
    try {
      this.db.run(`UPDATE jobs SET status='failed', error=?, refunded=0 WHERE id=?`, [message, job.id]);
    } catch { /* 兜底也失败，至少进程活着 */ }
  }
}
```

**C. 只接受真正的视频直链** — `apps/api/src/sources/sources.service.ts` 的 `playableUrl(src)`

原本抓到的可能是抖音**页面 URL**（`/video/7645…`），喂给 ffmpeg 只会得到一堆 JS。加校验：

```ts
// 页面型 URL 一律拒绝
if (/\/(video|note|explore|watch|status|p|discovery)\//i.test(url)
    || /(douyin|bilibili|youtube|xiaohongshu|video)\./i.test(host)) return null;
// 只接受直链
if (!/\.(mp4|m4v|mov|webm|m3u8|flv|mkv|mp3|m4a|wav)(\?|#|$)/i.test(url)
    && !/(aweme|video\/tos|upos|mime_type=video)/.test(url)) return null;
```

拒绝时记 `logger.warn('不是可播放直链，已拒绝交给转写器: ...')`，返回 `null`。

### 2.3 修完之后的真实行为

```
POST .../extract  →  {"job_id":"a7be78a13365461f8a0eeef4ee68a9b8","credits":30,...}
GET  .../auth/status → 200          ← 进程活着，不再崩
job 最终 → {"status":"failed","refunded":true,
            "error":"该素材没有可播放的视频直链，无法本地转写"}
```

**失败可见 + 自动退分**，这才是正确形态。

### 2.4 遗留：直链拿不到的上游原因

Apify 月度配额耗尽：

```json
403 {"error":{"type":"platform-feature-disabled","message":"Monthly usage hard limit exceeded"}}
```

actor：`selleraim.com~douyin-pro-scraper`

尝试过的替代路径（均失败，勿重试）：

| 路径 | 结果 |
|---|---|
| `https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=<aweme>` | 返回空 |
| `https://www.douyin.com/video/<aweme>` | 72914 字节 JS 签名壳（`_$jsvmprt`），无 `.mp4` / 无 `video/tos` |
| `yt-dlp`（`/Users/daniel/.local/bin/yt-dlp`） | `ERROR: [Douyin] 7645…: Fresh cookies (not necessarily logged in) are needed`；加 `--cookies-from-browser chrome` 同样失败 |

→ 正确方向不是继续硬抓，而是**在拿不到直链时降级用文本**（标题/描述/字幕），让「提取原文」这个功能名副其实。

---

## 3. bug ②：复制功能静默失效

### 3.1 id 体系错位

`useAgenticCopilot.ts` 里有两套 id：

| 位置 | 值 |
|---|---|
| `state.messages[].id` | `msg-N`（`nextMessageId = () => 'msg-' + ++seq`） |
| `turn.id` | `uid('turn')` |
| `turn.messageId` | `msg-N`（用户消息的 id） |
| assistant 气泡传进来的 id | `'assistant-' + turn.id`（`CopilotTurnBlock.vue:149`） |

原 `copyMessage(rawId)` 只做了一件事：去掉 `assistant-` 前缀后去 `state.messages` 里找。于是：

- 用户消息（`msg-N`）→ 能复制
- assistant 消息（`assistant-<turnId>`）→ 去掉前缀后是 `turn_xxx`，`state.messages` 里没有、`state.turns.find(t => t.messageId === rawId)` 也匹配不上 → `if (!text) return false` **静默返回，无 toast**

### 3.2 修复：三分支解析

```ts
copyMessage(rawId) {
  const raw = String(rawId ?? '');
  // ① 直接在 messages 里按 raw / rawId 找
  let text = state.messages.find(m => m.id === raw || m.id === rawId)?.content ?? '';
  // ② 按 turn 找（assistant 气泡的 id 是 'assistant-' + turn.id）
  if (!text) {
    const turnId = raw.startsWith('assistant-') ? raw.slice('assistant-'.length) : raw;
    const turn = state.turns.find(t => t.id === turnId || t.messageId === raw || t.id === raw);
    text = turn?.assistantText || turn?.outcome?.summary || '';
  }
  // ③ 仍空 → 明确告知，不静默
  if (!text) {
    ui.notify('这条内容还没生成完，暂时没有可复制的文字');
    return false;
  }
  ...
}
```

关键点：**流式输出中方还没有 `assistantText` 时，也必须给用户一句话**，而不是让按钮看起来像坏了。

---

## 4. 端到端验证证据

### 4.1 意图路由

```
POST /api/copilot/agent/run
{"message":"deepseek flash 4.1 1214 它来了，听说媲美 gemini 4 neon，最强黑马，帮我做成视频",
 "route":"/today","workspaceId":"f4a0b135053e435cbc28156140a8c8a2"}

→ intent: composite_video | planSource: rule-one-shot | source: fallback
→ status: awaiting_confirm
→ calls: ['generateDraft', 'produceVideo']
→ assistantText: 好，按这句话出片：先生成口播稿，再渲染 9:16 竖屏视频（Tingting 音色）。…
```

### 4.2 占位符回填

```
step1 确认（带真实 data：body 1200 字）
→ next params: script len = 1200  ✅
```

### 4.3 真出片

```
POST /workspaces/.../production/jobs
→ {"id":"ed21b6b4a83a4b278594e97582e8de72","status":"queued","ratio":"9:16","voice":"Tingting"}

轮询 8 次（约 40s）：
running 20 → 24 → 34 → 43 → 53 → 62 → 76 → success 100

产物：
apps/api/data/production/f4a0b135053e435cbc28156140a8c8a2/ed21b6b4a83a4b278594e97582e8de72.mp4   5,332,434 字节
apps/api/data/production/f4a0b135053e435cbc28156140a8c8a2/ed21b6b4a83a4b278594e97582e8de72.srt   3,825 字节
```

`file` 校验：`ISO Media, MP4 Base Media v1 [ISO 14496-12:2003]`；`mvhd` 解析时长 251.2 秒。**这是真视频，不是占位文件。**

SRT 首条：

```
1
00:00:00,000 --> 00:00:12,380
12 月 14 号，DeepSeek Flash 4.1 它来了。我先把话放这儿：这条线从来不是最吓人的那条，
但它是最容易被你天天用的那条。
```

### 4.4 写作接口可直接产稿

```
POST /workspaces/{ws}/writing { mode:'original', title:'DeepSeek Flash 4.1 1214 它来了', goal:'更适合口播' }
→ {"job_id":"a663b00b…","credits":2,"content_id":"0a773dfa…"}

轮询 → success，body 1032 字，开头：
「先说结论，免得你划走。DeepSeek Flash 4.1 1214 这一版，更像一次大改，不是小修小补，它明显是奔着"最强黑马"这四个字来的。…」
```

---

## 5. 确认链上的两个致命 bug（真机跑通后才暴露）

这两个 bug 的共同特征是：**单测和接口单步调用都绿，只有从「用户点确认」开始跑完整链才会现形**。

### 5.1 bug A：确认回填漏传 `confirmed`

`saga.coordinator.ts` 用 `result.confirmed` 判定二次确认：

```ts
if (step.action.confirmRequired && result.confirmed === undefined) {
  // 继续挂起，返回 tool_calls: []
}
```

前端 `confirmAction(confirmed)` 只回填了 `{ok, data}`，没带 `confirmed`。后端读到 `undefined` → 认为用户还没确认 → 继续挂起、返回空 `calls` → 前端 `runLoop` 认为整轮结束 → **第二步 `produceVideo` 永不执行**。

用户视角：「点了确认，稿子出来了，视频没开始，副驾说完成了」。这是最坏的一类失败——静默、看起来成功。

修法：`results[].content` 里带 `confirmed: true`，同时补 `confirm:{tool_call_id, approved:true}`（后端两条通道都支持，都写最稳）。取消分支同样回填 `confirmed:false`，否则 plan 永远挂在 `awaiting_confirm`，用户下一条指令会被卡住。

### 5.2 bug B：`normalizeResults` 用确认记录覆盖了结果

同一个 `tool_call_id` 同时出现在 `results` 和 `confirm` 里时，原实现 push 了**两条** `StepResult`：

```ts
// 旧代码
for (const r of input.results) out.push({...});
if (input.confirm) out.push({ tool_call_id, confirmed, stepStatus });  // ← 第二条没有 data
```

`applyResults` 后写覆盖前写，`step.result` 变成了那条没有 `data` 的空记录 → `{{generateDraft.body}}` 再也解析不出来 → `produceVideo.script` 保持字面模板 → 执行时脚本为空 → 失败 → **Saga 逆序补偿把已生成的稿件一起回滚**。

副驾上看到的是「已按 Saga 逆序补偿 · 已按补偿动作回滚：generateDraft（saveDraft）」，用户完全不知道发生了什么。

修法：同一 id 命中时只合并确认语义，不新增记录：

```ts
const existed = out.find((r) => r.tool_call_id === confirmId);
if (existed) {
  existed.confirmed = input.confirm.approved;
  if (!input.confirm.approved) { existed.ok = false; existed.stepStatus = 'skipped'; }
} else {
  out.push({ tool_call_id: confirmId, ok: approved, confirmed: approved, stepStatus: ... });
}
```

### 5.3 顺带修掉的三处

| 位置 | 问题 | 修法 |
|---|---|---|
| `saga.coordinator.ts` `dispatch()` | 模型二次规划会把 `{{generateDraft.body}}` 原样带回来，字面模板直接进执行 | `parseToolArguments` 之后立刻 `resolvePlaceholders`，**放在重复检测之前** |
| 同上 | plan 已 completed 时追加步骤不同步状态，带着 completed 返回 | `syncStatus` 改无条件调用 |
| `agentic.service.ts` result 分支 | `interaction` 存在时 `calls` 恒为空，前端等不到第二张确认卡 | 补 `else if (interaction?.type === 'confirm') calls = remainingToolCalls(plan)` |

### 5.4 还有一个「用户永远看到 32%」的问题

渲染循环跑在 API 进程内。进程重启（改代码触发 tsc --watch、崩溃、部署）后，这些任务永远停在中间进度，前端只显示一个不动的进度条，用户不知道要等还是要重试。

`ProductionService.onModuleInit()` 补了启动恢复：残留的 `running`/`queued` 任务，产物已落盘且大于 100KB 的补成 `success`，其余标成 `failed` 并写明「渲染进程在任务进行中被重启，这条任务已中断。请重新发起成片（脚本与素材仍在）」。

---

## 6. 测试体系：为什么要拆成两套

真机回归踩了一个坑，值得单独记：**ego 的 nodejs 运行时对 `127.0.0.1` 的 `fetch` / `http` 请求会被挂住**——不返回、不报错、也不触发超时，脚本就那么卡着。因此任何直连 API 的断言放进 ego 都会整片红，而同一份断言在宿主机 `node` 里跑全绿。

于是拆成两套，`e2e/run-all.mjs` 按 runner 分派：

| 文件 | runner | 覆盖 |
|---|---|---|
| `e2e/api-contract.mjs` | `node`（宿主机） | 路由命中、占位符回填、步骤不重复、降级交付与退分、重试不被缓存挡住 |
| `e2e/bugfix-three-spec.mjs` | `ego-browser nodejs` | 副驾 DOM、剪贴板真实写入、点确认走完两阶段、真实 MP4 落盘验证 |

### 6.1 后端契约（5/5 PASS）

```
[B3-1] 一句话成片命中确定性路由，不再回固定话术
       intent=composite_video planSource=rule-one-shot calls=generateDraft,produceVideo
       script="{{generateDraft.body}}"
[B3-2] 咨询语气不误吞成成片指令          intent=general planSource=model
[B3-3] 两步确认：占位符回填成真实口播稿，且不重复追加步骤
       script="这是真实口播稿正文，足够长足够长足够长。" steps=2
[B2-1] 提取原文不再打崩 API，降级交付文案并说明原因、且自动退分
       partial=true chars=115 refunded=true balance=1110→1110
[B2-2] 降级结果不会挡住第二次重试        status=success
```

B3-3 的断言刻意只锁确定的东西（占位符已回填、`produceVideo` 未重复追加、后续参数无未回填占位符），**不断言 `plan.status === 'completed'`**——模型拿到 jobId 后仍可能二次规划追加「发布/复盘」等下一步，那是合法行为，写成硬断言会让用例偶发红。这条经验值得推广：**测试断言要锁契约，不要锁模型的心情**。

### 6.2 浏览器真机（3/3 PASS）

```
[B3-4] 真机一句话成片：两张确认卡 → 真实 MP4 落盘
       ws=w_6e12ff851d80c479ab86af69  2,253,113 bytes / 108.71s / 10 段
       .../production/w_6e12ff851d80c479ab86af69/adb2892ffa704894825d24981a3d6477.mp4
[B1-1] 点助手回复的复制按钮，剪贴板里真的出现助手正文
       copied=["好，按这句话出片：先生成口播稿，再渲染 9:16 竖屏视频（Tingting 音色）。稿件与渲染都需要你点一次确认。"]
       toast=true
[B1-2] 等待确认期间助手正文块真实存在于 DOM（修复前整块被挡住）
       {"status":"awaiting_confirm","hasConfirm":true,"hasL2Text":true,"hasAssistantActions":true}
```

### 6.3 修 bug 时踩到的「假绿」：断言过滤结果恒为空

这套用例第一版是绿的，但其中两条断言其实一直在空转。根因是**我按猜的字段名写断言**：

```js
// 错误写法（两个字段都不存在）
steps.filter((s) => (s.actionType ?? s.action?.type) === 'produceVideo').length
steps.filter((s) => (s.status ?? s.state) === 'awaiting_confirm')
```

而 `plan.steps` 的真实形状是：

```jsonc
{ "id": "call_xxx", "type": "produceVideo", "params": {…}, "confirmRequired": true, "compensation": {…} }
```

`actionType` / `action` / `status` / `state` **一个都不存在** → `filter` 恒返回空数组 → `length > 1` 永远为假 → 断言通过。步骤状态也不在 `steps` 上，而在 `plan.history[]` 里按 `stepId` 记录：

```jsonc
{ "planId": "…", "stepId": "call_xxx", "action": "produceVideo", "status": "succeeded", "message": "…", "at": "…" }
```

修法不是改字段名就完事，而是**先证明断言取到了东西**：

```js
if (!steps2.length) throw new Error('二次确认后 plan.steps 为空，断言无从校验');
if (pvSteps.length !== 1) throw new Error(`produceVideo 步骤数=${pvSteps.length}，应为 1`);
const pvHistory = history2.filter((h) => h.stepId === pvId);
if (!pvHistory.length) throw new Error(`produceVideo(${pvId}) 在 history 里没有状态记录，断言无从校验`);
```

修完后输出从 `produceVideo 步骤=0` 变成 `produceVideo=succeeded scriptLen=20`——数字变了，说明这条断言此前从未真正检查过任何东西。

**沉淀为原则**：任何 `filter(...).length > N` 形式的断言，前面必须先断言「被过滤的集合非空」。否则字段名一错、数据源一空，用例就从「检查」退化成「装饰」。绿灯只有在**能证明它检查过**的时候才算绿灯。

### 6.4 另一个真实产品缺陷：等待确认时看不到助手说的话

`CopilotTurnBlock.vue` 里 L2 结论卡和助手侧复制按钮都挂在 `v-if="turn.outcome"` 上，而 `outcome` 要整轮结束才生成。于是 `awaiting_confirm` 期间用户看到「等待你确认 / 确认执行成稿？」和一张步骤卡，**完全不知道助手打算干什么**，也没有复制入口。

修法：加 `v-else-if="turn.assistantText"` 的 `[data-layer="L2-text"]` 块，并把操作条条件改成 `v-if="turn.outcome || turn.assistantText"`。

---

## 7. 设计原则沉淀（后续同类问题直接套）

1. **确定性优先**：结构稳定、参数可推导的意图（一句话成片、导航、筛选），走规则路由；只有开放式意图才交给模型。模型是兜底，不是主路径。
2. **失败必须可见**：任何 catch 都不得静默 `return`。要么 toast，要么写进 job 的 `error` 字段，要么两者都做。
3. **失败处理不能再抛**：补偿/退款/回滚这类代码路径必须自己兜住异常，否则一次失败会升级成进程崩溃。
4. **绝不伪造成功**：「我可以带你去…」比报错更糟。宁可说「没做成，原因是 X」。
5. **占位符要有依赖声明**：`{{generateDraft.body}}` 依赖上游返回 `data.body`；上游没给时，下游必须明确报「缺少口播稿正文」，而不是拿空串去渲染。
6. **id 体系单一化**：同一份数据不要同时存在 `msg-N` / `turn_xxx` / `assistant-turn_xxx` 三套引用方式，拷贝这类通用操作必须能解析全部形态。
7. **多通道回填要合并，不要叠加**：同一实体同时从两条通道更新时，后写必须是 merge，不能是 push 覆盖，否则会丢字段且极难查。
8. **测试断言锁契约，不锁模型心情**：模型的二次规划合法地可变，用例只断言「确定必须成立的约束」，否则偶发红会训练团队忽略红灯。
9. **长驻任务要有启动恢复**：进程内跑的后台任务，重启后必须能在 `onModuleInit` 里判定「已完成 / 已中断」，否则用户看到的是永久卡住的进度条。
10. **环境差异要写进注释**：ego 沙箱没有 `node`、且对 `127.0.0.1` 的请求会挂住——这类坑不写下来，下一个人还会踩一遍。

---

## 8. 仍未闭环 / 下一步

| 项 | 状态 | 说明 |
|---|---|---|
| 模型主动输出 tool_calls | 未解决 | 前置路由已绕过；开放式意图仍需模型，需继续调 prompt 或换模型 |
| Apify 配额 | 外部阻塞 | 月度配额耗尽（`Monthly usage hard limit exceeded`），需等下月或换 actor |
| 抖音直链 | 未解决 | 三条路径均失败，已改为「拿不到直链就降级用文案」 |
| 渲染中断恢复 | 已兜底 | 只能标失败让用户重试，还不能自动续跑 |
| 渲染耗时 | 优化项 | 108 秒视频约 90 秒渲染；长稿需切分与更细粒度进度 |
| 多工作区登录态 | 待确认 | 浏览器登录的是 demo 用户（`w_6e12ff851d80c479ab86af69`），与匿名 API 态（`f4a0b135053e435cbc28156140a8c8a2`）不同，写测试时要注意 |
