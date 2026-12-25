# 元弈梦媒 前端需求 Spec（2026-12-13）

依据用户请求 m00285：5 项功能优化 + 平台调研 + ego lite e2e + 一句话成链目标。

## 调研结论（平台对标，4 份）

| 主题 | 调研结论 | 本版决策 |
|---|---|---|
| 选题雷达每排数量 | B站热门实测 1920px 下 2 列大横卡、YouTube 3–5 列、小红书桌面 5 列瀑布流；平台几乎不放用户可调列数；Google Trends 唯一 Rows per page 15/25/50 | 沿用工作台既有 `grid_columns` 配置（2–8，默认 6）写入 localStorage；雷达看板复用 `gridColsClass()`，不再硬编码 3 列 |
| 素材库卡片/切换组件 | Notion 竖版 9:16 封面 Fit；Eagle/Adobe Bridge hover 200–300ms 静音预览；Linear/Setproduct 平级模块用顶部 Tab | 素材库卡片点击打开统一预览层（复用 VideoPreview），与选题雷达/对标账号同为 tab 平级切换 |
| 语音交互 | ChatGPT/Claude/Gemini 均 tap-to-record + 文字回填可编辑再发送；微信/Telegram 才是纯 PTT 松手即发；Siri 官方无“上滑取消”文档；Web Speech API 非 Baseline、中文质量不可控，生产建议 MediaRecorder+ASR | 修正 PTT 状态机：waking 期松手必须等待 listening 后 stop；保留松手自动发送但保证幂等；补 tap 模式文字回填不自动发送；加超时兜底 |
| 一句话成链 | 待 research-one-shot 回收 | 目标是“一句话完成选题→成稿→成片”，已识别副驾 ruleBasedToolCalls 仅 navigate+setFilter、模型超时抢跑、无成片动作 |

## 需求实现 Spec

### 1. 选题雷达每排数量可配置（默认 6）
- **复用现成基建**：`useSession.ts` 的 `gridColsClass()` 读 `workspace.settings.display.grid_columns`（2–8，默认 6，localStorage 持久化）；`WorkspaceRulesPanel.vue` 已有数字输入配置面板。
- **改动**：`sources.vue` 看板网格（当前 `grid-cols-1 sm:grid-cols-2 xl:grid-cols-3`）改为 `:class="cn('grid grid-cols-2 gap-3', gridColsClass())"`；骨架屏同步。
- **验收**：默认 6 列（xl），设置面板改成 4 后雷达变 4 列，刷新后保留。

### 2. 选题模块去掉导入素材卡，素材库改同级切换组件
- **改动**：`sources.vue` 的 `sourceCards` 删除 `import` 卡；`library` 卡不再 `navigateTo('/library')`，改为 `tab.value = 'library'`，与 radar/accounts 同为平级 tab。
- **切换组件**：在 sources 页内实现素材库视图（`LibraryAssetGrid`），复用 `library.vue` 的筛选/卡片组件与外部预览；避免整页跳走。
- **顶部胶囊 Tab**：`v-if="tab==='radar'"` 的视角切换保留雷达专属；非 radar tab 的“返回选题雷达”入口补充 library 文案。
- **导入素材路径**：主标题区“导入素材”按钮保留（LibraryImportDrawer），只是从来源卡里移除这个入口。
- **验收**：来源区只剩 3 张卡（选题雷达/对标账号/素材库）；点素材库在页内切组件，不跳 `/library`；导入按钮仍可用。

### 3. 素材库 item 复用封面预览组件
- **改动**：`library.vue` 的 `openItem` 改为打开 `VideoPreview`：设 `previewItems = items`、`previewIndex` 对应项、`previewOpen = true`。
- **复用点**：VideoPreview 已有封面降级 UI（无视频源显示 poster 大图），`posterSrc` 取 `preview_url||cover||cover_url`；素材库 item 带 cover 字段即可展示。
- **验收**：点素材库封面卡打开预览层，显示大封面；有视频源时可播放；左右切换、Esc 关闭正常。

### 4. AI 助手打开时顶部 header 层级
- **根因**：`AppTopbar.vue` header `z-[115]` > `CopilotPanel.vue` 模态遮罩 `z-[110]`，打开副驾时 header 浮在遮罩上。
- **改动**：CopilotPanel 遮罩提到 `z-[120]`（>115）；VoiceOverlay `z-[9999]` 不受影响。
- **验收**：打开 AI 助手后 header 被遮罩盖住，无双层 header 穿透。

### 5. 语音功能修复（PTT / tap 状态机）
- **根因**：`releaseToTalk()` 在 `waking` 阶段调用 `stop()` 直接返回空文本、不触发识别 stop；phase 未进入 `transcribing`，导致快速按下-松开丢字/不发送。
- **改动**（`useVoiceAssistant.ts`）：
  - `releaseToTalk()`：若 phase==='waking'，等待引擎 onstart/listening（带 2.5s 超时）后再 stop；幂等 seq 保护。
  - tap 模式：`toggle()` 点一下 start、再点一下 stop 并回填文字到输入框，不自动发送（对齐 ChatGPT/Claude）。
  - PTT 松手：确认发送仍走 `confirm()`，只发一次。
  - 加键盘快捷键与按钮两条通道的回归 e2e。
- **验收**：按住 Control+Shift+K 说话松手 → 一句话进 Copilot 并发送；快速按放不丢字；点麦克风说话再点停止 → 文字回填可编辑；错误/无权限走键盘降级。

### 6. 一句话成链（选题→成稿→成片）

**目标**：一句话（含语音）从「找选题」走到「出 mp4」，中间只需要一次澄清选择 + 两次额度确认。

**链路（服务端已规划，前端本次补齐执行）**

```
navigate('/sources')
  → setFilter{platforms,days,angle,sort}
  → searchTopics{keyword,days,platforms,limit}
  → clarify(真实候选, 来自 searchTopics 结果回填)
  → selectTopic{sourceId: {{clarify.choice}}}
  → generateDraft{topicId: {{selectTopic.selected.id}}, mode:'original'}
  → produceVideo{topicId, contentId: {{generateDraft.contentId}},
                 script: {{generateDraft.body}}, title: {{generateDraft.title}}, ratio}
```

**断点与修复**

| 环节 | 原状 | 修复 |
|---|---|---|
| 规划 | `apps/api/src/agentic/agentic.service.ts` 规则兜底已产出 7 步链，`ratio` 由 `/16[:：]9/` 判定 | 不动 |
| 前端动作表 | `AgentActionType` 无 `produceVideo`/`cancelProduction`，`COPILOT_ACTIONS` 里也没有 → 最后一步直接判「未知动作」 | 两个动作入 union + 注册实现 |
| 成片入参 | `script` 是 `{{generateDraft.body}}` 模板，若 `generateDraft` 只导航不产正文，模板解析为空 → 成片必然失败 | `generateDraft` 增加 `returnBody`/`apiOnly` 通道：直连 `POST /workspaces/:id/writing`，拿 `job_id` 后 500ms×60 轮询 `/workspaces/:id/jobs/:jobId`，取 `res.content.body ?? res.body` 与 contentId 回填 `data.body`/`data.contentId` |
| 模板兜底 | 占位符未解析时字符串里会留 `{{...}}` | `produceVideo` 先 `replace(/\{\{[^}]+\}\}/g,'')` 再判空，空则返回明确错误「缺少口播稿正文，请先生成稿件再成片」，绝不提交空稿 |
| 成片后落地 | 无 | 建 job 成功后写 `window.__METADREAM_COPILOT_LAST_JOB__`，并 `navigate('/production')` 让用户看到进度 |
| 补偿 | 服务端已声明 `cancelProduction` 补偿 `{{produceVideo.jobId}}` | 前端实现 `DELETE /workspaces/:id/production/jobs/:jobId` |

**契约事实**：`CreateProductionDto { script, title?, ratio?: '9:16'|'16:9', voice?, source_id? }`；`writing` 返回 `{ job_id, credits, breakdown, content_id }`，job `result` 为 `{ content_id, title, body, changelog, source_text }`。

**验收**：一句话 → 出现澄清卡片（真实候选）→ 选一个 → 确认成稿 → 确认成片 → 落到 `/production` 且 job 列表里出现新任务；任一环节失败时后续步骤不被执行（服务端 Saga 逆序补偿）。

## e2e 验收（ego lite）

- 用 ego-browser skill 通过 `ego-browser` CLI 起 ego lite 真实浏览器会话，登录态用 `e2e/ego-harness.mjs`（`ensureLogin`）的 demo 账号 metadream_sid 注入。
- 覆盖：雷达列数配置、来源卡 3 张 + 页内切换、素材库预览层封面、AI 助手层级、语音 PTT/tap、一句话成链。
- 截图落 `shots/`，每步 `page.snapshot()` 断言关键文案/testid，失败项记录到报告。
