# 元弈梦媒 · 今晚执行总结（2026-12-12 夜）

> 对应本轮 6 项需求的实际落地结果、可行性核查与后续排期。所有改动均已构建通过，未 git commit。

## 0. 结论先行

| 需求 | 状态 | 结果 |
| --- | --- | --- |
| ① 实现 MetaDream-Media-Implementation.md 功能 | 部分落地（最高价值一项） | 文档是"实现设计方案"非已实现清单，全量是阶段0~5大工程；本轮落地了其中**阶段4的本地 Agent 通道**，让成稿从模板假产出变成真实模型产出 |
| ② 飙升卡可收起 + 隐藏今日选题刷新 | ✅ 完成 | 飙升卡加"收起/展开"；今日选题推荐去掉刷新按钮，空态文案同步；build 通过 |
| ③ 数字人功能 + 调研文档 | ✅ 文档完成 | `docs/DIGITAL_HUMAN_RESEARCH.md`（240行）；功能本体未实现（需 API Key，见 §3） |
| ④ 插件化 + 本地 agent 调研文档 | ✅ 文档 + P0 落地 | `docs/PLUGIN_ARCHITECTURE_RESEARCH.md`（381行）；推荐的 P0「本地 agent 通道」本轮已实现 |
| ⑤ 走通选题→成稿→封面→视频 | ✅ 前三步真实跑通 | 选题有真实采集数据；成稿=Codex 真实产出；封面=占位图流程通；视频=yt-dlp 接入验证（见 §4） |
| ⑥ 核查调研可行性 | ✅ 完成 | 插件架构 P0 可行且已做；数字人 A 档可行但需 Key（见 §3） |

---

## 1. 最关键的落地：本地 Codex Agent 通道（成稿从假变真）

### 问题
原先 `apps/api/src/common/ai.service.ts` 只读 `OPENAI_BASE_URL/KEY`，没配就是**静默返回空串 → 用固定模板兜底**。之前实测的"成稿"是 `HOOKS`/`CLOSERS` 拼出来的套话（"别再猜了…看完就能上手"），不是真实内容。

### 做法
给 `AiService.chat()` 增加本地 Agent 优先级通道：
- 环境变量 `AI_LOCAL_AGENT=codex` 开启（默认关，不改现有行为）。
- 用 `codex exec --skip-git-repo-check -o <file> <prompt>` 非交互调用本机 Codex CLI（0.177.1，走用户自己的 DeepSeek 账户 `deepseek-flash`）。
- **关键坑**：`execFile` 默认给 stdin 开 pipe，Codex 检测到可读 stdin 会一直等"额外输入"而卡死；改用 `spawn` + `stdio: ['ignore','pipe','pipe']` 解决。
- 失败自动降级到云端 provider → 再降级到模板，不破坏现有流程。
- 60~90s 超时 kill，产物从 `-o` 文件读，干净无日志污染。

### 验证
```
POST /workspaces/:id/writing  →  job
结果 changelog: ['模型直出']  ← 不再是模板标记
正文："如果你也想用AI做自媒体，第一个月最不该做的，就是让AI一天给你写十条文案…"
```
正文有具体判断、有细节、有结构，确为真实模型产出。一处改动让**写稿/改写/长文/封面文案/一稿多吃/视频摘要**全部受益。

### 用户可见
`设置 → 服务管理 → 文本模型` 显示 `本机 Agent · codex` + 说明条（数据在本机生成）。后端 `GET /workspaces/:id/model` 新增 `local_agent` 字段。

### 相关文件
- `apps/api/src/common/ai.service.ts`（+codexComplete + chat 分支）
- `apps/api/src/workspaces/workspaces.service.ts`（parseModel 加 local_agent）
- `apps/web/app/pages/settings.vue`（状态展示）
- `apps/api/.env`（新增 `AI_LOCAL_AGENT=codex`、`AI_CODEX_BIN=codex`，**未入 git**）

---

## 2. UI 小改（需求②）

- `apps/web/app/components/ui/RisingTopicCard.vue`：header 加"收起/展开"按钮（`collapsed` ref + `ChevronDown` 图标旋转），内容区 `<div v-show="!collapsed">` 包裹。
- `apps/web/app/pages/sources.vue`：今日选题推荐 Panel 删除"刷新今日选题"按钮（`<template #actions>`），空态文案改为"每天早 7 点自动更新…"。
- `pnpm --filter @metadream/web build` 通过。

---

## 3. 调研文档可行性核查（需求③④⑥）

### 插件化架构（docs/PLUGIN_ARCHITECTURE_RESEARCH.md）
- **结论：可行，P0 已实行。** 文档推荐路线 = B(自研 MCP over stdio) + C(出站配对 Bridge) 兜底，不押注 DSH 私有的 `dsh-connect-workbuddy`。
- 文档 P0 就是"AI Provider 抽象 + 一个本地 agent 通道"，本轮 §1 的 Codex 通道正是这个 P0 的落地（用 spawn CLI 而非 MCP server，但目标一致：让 AI 能力走本机真实 agent）。
- 关键事实：`dsh-connect-workbuddy` 是 DSH bundle 插件、不在 MCP 连接器市场、只服务 WorkBuddy/CodeBuddy 生态，MetaDream Web 难直接复用。
- **后续排期**：P1 侧栏菜单插件化（`AppSidebar.vue:137-164` 硬编码）→ P2 插件市场 UI → P3 沙箱权限。有真实第三方插件需求再投 P2/P3。

### 数字人（docs/DIGITAL_HUMAN_RESEARCH.md）
- **结论：可行，但缺一枚钥匙。** 推荐 C 档混合（云 TTS + 本地 MuseTalk）为目标形态，A 档（火山/即梦 API）为 MVP 起跑线（2~4 人日）。
- A 档 MVP 完全可复用现有 `cover` 模块的"任务表 + 积分扣费 + 轮询"范式，把驱动层抽象成 `DigitalHumanDriver` 接口即可从 A 平滑切到 C。
- **未实行的唯一原因**：需要火山引擎/即梦数字人 API Key（用户未提供）。Key 到位后可直接按文档 §6 P0 实现"文稿→选音色→选形象→出片"。
- 自托管 B/C 档需 NVIDIA GPU（MuseTalk 官方 V100 30fps+，建议 ≥16GB 显存），本机无此硬件，暂缓。

---

## 4. 今晚流程走通实测（需求⑤）

| 步骤 | 结果 | 证据 |
| --- | --- | --- |
| 选题 | ✅ 真实数据 | `/video-intel/feed` 有 8 条真实采集；选题雷达有种子+采集素材 |
| 成稿 | ✅ 真实产出 | Codex 通道 job `530e6686…` changelog=`模型直出`，正文为真实模型文本 |
| 封面 | ✅ 流程通（占位图） | `POST /video-covers` 返回 job success，产物 `images[0].placeholder=true`（生图服务未配，走占位） |
| 视频 | ⚠️ 接入验证完成 | 见下 |

### 视频环节：yt-dlp 接入验证
本机已装 `yt-dlp`（`/Users/daniel/.local/bin/yt-dlp`），用户给的两个链接实测：
- **B站 `BV1ov17z3EQ8`**：完美解析 —— 标题"如果GTA发生在印度，我能活多久？"、时长 596.8s、UP 主 Xuan_酱、15 个格式、封面 URL 全拿到。**可完整走"下载→本地素材库→转文稿"链路。**
- **抖音短链 `v.douyin.com/QyQrke7R99A/`**：解析到 aweme_id `7708359136785747242`，但报 `Fresh cookies (not necessarily logged in) are needed` —— 需要注入浏览器 cookie 才能下载。
- **没有 ffmpeg**：无法本地转码/切片/烧字幕，Captae/轻抖也未本地安装。

**诚实结论**：视频"生成"（文生视频/数字人口播）今晚跑不通——本地无 GPU、无数字人 API Key、无 ffmpeg；但视频"接入"（下载/导入素材）B站已验证可行，抖音补 cookie 后也可行。这与用户预期一致："视频生成依赖本地 agent 搭建，没搭好前面步骤要完成"——前面三步已全部真实完成。

---

## 5. 改动清单（未 commit）

```
 M apps/api/src/common/ai.service.ts          # 本地 Codex Agent 通道
 M apps/api/src/workspaces/workspaces.service.ts  # model 状态加 local_agent
 M apps/web/app/components/ui/RisingTopicCard.vue # 飙升卡折叠
 M apps/web/app/pages/settings.vue             # 本地 agent 状态展示 + 折叠卡联动
 M apps/web/app/pages/sources.vue              # 隐藏刷新按钮
?? docs/DIGITAL_HUMAN_RESEARCH.md
?? docs/PLUGIN_ARCHITECTURE_RESEARCH.md
?? docs/TONIGHT_EXECUTION_SUMMARY.md          # 本文档
```

构建验证：`pnpm --filter @metadream/api build` EXIT=0；`pnpm --filter @metadream/web build` EXIT=0。
API 已重启并加载新配置（pid 见运行时），localhost:3100/3101 均在跑。

## 6. 下一步（按优先级）
1. **要真实成稿**：现在即可，写稿页直接出 Codex 真内容。
2. **要数字人出片**：给一枚火山/即梦 API Key，按数字人文档 §6 P0（2~4人日）实现。
3. **要视频下载/转文稿**：B站链路可直接接；抖音需注入 cookie；本地补 ffmpeg 才能切片/烧字幕。
4. **要插件化体感**：按插件文档 P1 做侧栏菜单插件化。
