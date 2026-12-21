# 借势开源视频 Agent：元造梦媒成片能力升级方案

> 日期：2026-12-20　范围：`docs/`、`apps/api/src/production/`、`apps/api/scripts/production_render.py`
> 调研对象：`openfilm/openfilm`（已核验）、`adu director`（已核验，见 §5）、`Imagera Smart Director`（多镜头一致性备选，见 §5.4）
> **选型已定：方案 A（OpenFilm 主接）**。用户 2026-12-21 明确「选择方案 a」，目标是把成片升级为「更好更完美、用户可在时间线上二次剪辑的作品」。
> 关联文档：[COPILOT_ONE_SHOT_VIDEO_DELIVERY.md](COPILOT_ONE_SHOT_VIDEO_DELIVERY.md)、[ONE_CLICK_PUBLISH_PLAN.md](ONE_CLICK_PUBLISH_PLAN.md)、[TECH.md](TECH.md)

---

## 0. 一句话结论

元造梦媒现在的「成片」不是文生视频，而是**渐变背景 + 烧录字幕 + ffmpeg zoompan 推近**的本地合成。要升级到「真正的可编辑视频」，最省力的路不是自研导演 agent，而是**把 OpenFilm 的「可执行分镜协议 + 本地剪辑/校验层」接进来**：它把影片定义成文件夹（`film.html` + 每镜头 `shot-NN.html`），天然可编辑、可确定性校验、可导出剪映草稿，正好补上我们「只会拼字幕、时间线不可改、画面无一致性约束」的短板。ADu Director 的价值不在「生成」而在**剪辑层工程化范式**——把成片抽象成文本时间线、可 diff / 撤销 / AI 增量改，补上「Copilot 改工程不可审计」的短板，但它的核心闭源、只宜借鉴不宜依赖。角色一致性交给参考图/提示词层或 Imagera/MCP 解决。三者的定位是：**OpenFilm 主接、ADu 借鉴范式、Imagera 备查一致性**。

---

## 1. 现状与痛点（先对齐事实，避免基于错误前提做方案）

### 1.1 成片链路实际长什么样

入口是 `apps/api/src/production/production.service.ts`：

- `CreateProductionDto`（21–39 行）= `{script, title, ratio, resolution, model, voice, avatar_id, source_id, source_type, content_id, topic_id}`。
- `create()`（124 行）：判定 avatar 场景 → 校验 ratio / resolution / model → 解析音色 → 落 `production_jobs` 表 → `setImmediate` 起 `runJob()`。
- `runJob()`（329 行）：`avatarSpec()` → `segmentByModel()` → 写 `job.json` → `spawn(python3, production_render.py, specFile)` → 解析 stdout 的 `PROGRESS:(\d+)` 写进度 → 读 `result.json` 定成功/失败。
- `segmentByModel()`（451 行起）：**只有当所选模型是文本模型（kind 含 text）时才用它断句**；内置视频模型（Seedance 系列）跳过，走本地断句。

真正的画面合成在 `apps/api/scripts/production_render.py`：

- 无 avatar 分支：`draw_gradient()`（TOP `(16,24,40)` → BOTTOM `(52,30,62)`）画渐变 → `make_frame()` 叠标题 + 烧字幕 → ffmpeg `zoompan=z='min(zoom+0.0007,1.08)'` 缓慢推近 → 分段拼接 + 音画总装。
- 分段来源：`job.json` 里的 `segments`（文本模型断句），没有则 `split_script()`（按空行/换行切，超 ~80 字折行，最多 30 段）。
- TTS：macOS `say` / `afconvert`；ffmpeg：`imageio-ffmpeg` 自带。
- 有 `avatar.image` 才调 `digital_human_drivers.py` 驱动形象图，驱动失败逐段降级回文稿画面。

**关键事实：全文没有任何生图 / 生视频 API 调用。** 所谓「视频模型」目前只用于字幕断句和任务卡展示，不产生画面。`model` 字段里写的 `seedance-2-5` 只是默认 key，不是真的调用了 Seedance 生视频。

### 1.2 上游已经有好的一面

`docs/COPILOT_ONE_SHOT_VIDEO_DELIVERY.md`（544 行）记录了已经跑通的一句话成片链路：

- 确定性前置路由 `detectOneShotVideo()` → 两条 tool_calls：`generateDraft` + `produceVideo`，`{{generateDraft.body}}` 占位符回填成真实口播稿。
- 真机出片证据：MP4 5.3MB / SRT / 251.2 秒，**是真视频不是占位文件**。
- 10 条设计原则里已确立「确定性优先、失败可见、绝不伪造成功」——这套原则继续适用于本次升级。

也就是说：**稿件生成和任务编排已经打通，缺的是「画面」这一层**。这正是借势的切入点——不动上游，只替换/增强 `production_render.py` 这一层。

### 1.3 文档现状有一个必须点出的过时点

`docs/TECH.md` §6.5「与线上的已知差异」第 5 条写着：

> `03 成片`：与线上一致，保留入口但标注「待开发」不可进入。

这条**已经过时**。成片入口早已可用（见 §1.2 的真机证据）。本次文档落地时应同步修正 TECH.md §6.5，避免后来人按旧文档判断「成片还没做」。

### 1.4 痛点归纳

| 痛点 | 表现 | 根因 |
|---|---|---|
| 画面「假」 | 只有渐变 + 字幕，用户以为在选视频模型，实际模型不产画面 | 渲染层没有真实素材来源 |
| 时间线不可编辑 | 出片后只能重跑整条任务，不能改某一镜头 | 产物是「烧死的 MP4」，没有可编辑中间态 |
| 无分镜结构 | 口播稿被切成 N 段同质画面，没有「镜头」概念 | `split_script` 只按字数切，无语义拆镜 |
| 角色/风格不一致 | 即便接了生图，跨镜头同一角色也会漂移 | 没有共享参考图/设计令牌约束 |
| 无确定性校验 | 同一任务重跑结果可能不同，难以回归 | 没有「同帧一致性」校验机制 |
| AI 改工程不可审计 | Copilot 重跑就覆盖整条成片，用户看不到「改了哪几行」、无法撤销 | 产物是烧死的 MP4，没有可 diff 的文本工程中间态 |

---

## 2. 借势总览：三条路线对比

| 维度 | 方案 A：OpenFilm | 方案 B：ADu Director | 方案 C：Imagera Smart Director |
|---|---|---|---|
| 定位 | 开源 AI 视频 **agent + 可编辑时间线协议** | 代码式 AI **剪辑桌面应用**，工程格式范式 | 一句话→分镜→逐镜渲染的商业 API/MCP |
| 仓库 / 活跃度 | 11.0k stars / 396 commits / 最近提交 2026-12-20，活跃 | 158 star / 25 fork / 最后 push 2026-11-16，近一月无更新 | 商业服务，见 imagera.ai/developers、imagera.ai/mcp |
| 核心产出 | 影片文件夹（`film.html` + `shot-NN.html` + assets）→ MP4 / 剪映草稿 | 文本工程（`composition.html` + `.motion` ZIP + `.vtt`）→ mp4 | 分镜表 + 逐镜渲染 + 合成，支持 sequential/parallel 保角色连续 |
| 开源 / 授权 | MIT，CLI/Skill/Desktop 全开 | MIT（代码/文档，模板字体 OFL-1.1）；**剪辑器/AI 助手/渲染引擎闭源** | 闭源商业 API |
| 可集成性 | ✅ CLI + Skill + Desktop，本地优先 | ❌ 开源部分只有协议+少量 Python 辅助脚本，无公开 API/CLI/Python 包，CLI 在第二阶段未开放 | ✅ **自带 API + MCP，最可集成** |
| 时间线可编辑 | ✅ 时间线是网页，任何元素可改 | ✅ 文本工程逐行 diff / 撤销 / 断点续导 | 依赖服务端，编辑能力不透明 |
| 确定性校验 | ✅ `film look` 同帧乱序绘制校验 | ✅ 逐帧由时间 t 决定，可断点续导 | 未见公开校验机制 |
| 镜头语言来源 | agent 拆镜 + 共享参考图/提示词约束 | **套 Motion 模板**（frame(t) 接口+参数面板），非 AI 自动分镜 | AI 自动分镜表（sequential 保角色） |
| 角色一致性 | 需外部参考图/提示词层 | 未见多镜头角色一致性/运镜规划 | ✅ 原生支持，最接近「真角色一致」 |
| 本地自托管 | ✅ 制作/编辑/渲染免费无账号 | 核心闭源 Beta，AI 剪辑走自有 Token 计费，不可自托管 | ❌ 云端服务 |
| 推荐定位 | **主路线（P0 主接）**：分镜协议 + 本地剪辑/校验层 | **只借鉴不依赖**：`.motion` 文本工程范式用于可审计剪辑层 | **P1 备选**：真多镜头角色一致性时评估 API/MCP |

**选型结论**：以 OpenFilm 为 P0 主接路线——「影片=文件夹 + 可改时间线 + 确定性校验」正好命中 §1.4 的全部痛点，MIT 协议、本地优先、CLI/Skill 完整、维护活跃，接入成本可控。ADu Director 仅吸收其 `.motion` 工程格式范式（frame(t) 确定性、参数覆盖只记差异、可 diff/撤销），**绝不把闭源 App 放进依赖链**。真多镜头角色一致性留给 P1 评估 Imagera/MCP 或可灵+anchor frame。

---

## 3. 方案 A：OpenFilm

### 3.1 它是什么（已核验）

- 仓库：https://github.com/openfilm/openfilm — HTTP 200，**11.0k stars / 1.1k forks / MIT / main / 396 commits**，最近提交 `78db775`（2026-12-20），维护活跃。
- 官网：openfilm.dev/zh/。定位：**开源 AI 视频 agent，把任意编码 agent 变成 video agent，编辑器可改它做的任何东西**。
- 核心工作流：自然语言指令 + 脚本 → 编码 agent（Claude Code / Codex / Cursor）+ Skill / Agent Manual → 影片文件夹；输出 = 可编辑时间线 + MP4。
- **没有硬编码的 "Director" 对象**：导演由 agent + Skill 承担（拆镜 / 找素材 / 写每个 shot / 剪辑）。Canvas 编辑器就是分镜规划板，notes / images / clips / voices 排好送进时间线；另有 Screening / Edit / Color 三个编辑器。
- 不训视频模型：自带 key 接 ElevenLabs / OpenAI / Google / fal 生成配音、音乐、图片、视频（`openfilm media get`）。渲染用本地 ffmpeg + 无头 Chromium，最高 4K。
- 形态：CLI / Skill / Desktop，**无 Python 包**。`npx skills add openfilm/openfilm`、`npx openfilm`、`npm i -g openfilm`。

### 3.2 影片 = 文件夹（数据结构，来自 SPEC）

规范原文：`github.com/openfilm/openfilm/blob/main/plugins/film/SPEC.md`。

```
film/
├── film.html              # 时间线：每个 <section> = 一条轨道
├── shot-01.html           # 每镜头独立页：暴露 window.film.frame(t)
├── shot-02.html
├── assets/
│   ├── vo/                # 配音
│   ├── img/               # 图片素材
│   └── video/             # 视频素材
└── timelines/             # 可选：多时间线 timelines/<name>/film.html
```

- `film.html` 中 `<section>` = 轨道，`<iframe>/<video>/<img>/<audio>` = 片段。
- 片段属性：`src="#t=in,out"`（镜头页内时间区间）、`at`（时间线位置）、`style(left/top/width/height/rotate)`、`speed`、`volume`、`id`、`data-link`、`disabled`、`overrides`。
- 镜头页契约：`window.film = { frame(t), duration, ready, width, height }`。**同一个 t 必须画出同一画面**——这是整个协议可确定性渲染的地基。
- 镜头页可以用 CSS / SVG / Canvas / WebGL / three.js / GSAP 任意方式绘制。

### 3.3 一致性机制（这正是我们缺的）

- 共享字体 / 色彩 / logo 文件 → 跨镜头设计令牌一致。
- 每镜头独立页 → 便于单独替换、重排，不牵一发动全身。
- `overrides` 保存人工改动，agent 重跑时不会被覆盖（**人机协作的关键**）。
- `film look [t|a-b]`：两次**乱序**绘制同一帧做像素比对——校验的是「确定性网页 + 设计令牌一致性」，不是角色 ID embedding。
- 角色跨镜头一致靠**共享参考图 / 提示词约束**，在外部模型侧解决；OpenFilm 不负责角色身份。

### 3.4 常用命令

```bash
npx skills add openfilm/openfilm     # 装 Skill，让编码 agent 获得导演能力
npx openfilm                         # 免安装跑 CLI
npm i -g openfilm                    # 全局安装

openfilm open                        # 打开编辑器
openfilm film look [t|a-b]           # 同帧一致性校验（指定时间点或区间）
openfilm film render [--4k --fps --alpha]   # 渲染 MP4
openfilm media get <kind>            # 调 ElevenLabs/OpenAI/Google/fal 生成素材
```

导出格式：MP4 / GIF / 音频 / 字幕 / 透明视频，以及 FCP / Premiere / Resolve / **剪映草稿**。

### 3.5 口播稿 → 成片链路（OpenFilm 侧）

```
script.txt
  → LLM 拆镜 JSON（scene / shot 结构）
  → 生成 film.html + shot-NN.html + assets/vo/*
  → media get / 外部 API 补图、补视频
  → film look 校验（同帧确定性 + 令牌一致）
  → film render 输出 MP4 / 剪映草稿
```

### 3.6 接入点：和现有管线怎么共存

**核心原则：不动上游，只替换「画面层」。** 现有 `detectOneShotVideo → generateDraft → produceVideo` 链路、`production_jobs` 表、进度回传机制全部保留。改动集中在 `runJob()` 调用渲染器这一步，增加一条「OpenFilm 路线」分支。

| 现有组件 | 是否改动 | 说明 |
|---|---|---|
| `detectOneShotVideo()` / 两条 tool_calls | 不改 | 上游编排已经稳定 |
| `{{generateDraft.body}}` 占位符回填 | 不改 | 口播稿来源 |
| `production_jobs` 表 / 进度轮询 | 不改 | 任务状态与前端 UI 契约 |
| `segmentByModel()` | 保留，作为拆镜输入之一 | 文本模型断句可作为 shot 边界的候选 |
| `production_render.py` | **保留为兜底** | 渐变+字幕路线继续可用，OpenFilm 失败时降级 |
| 新增 `openfilm_renderer.ts` / `openfilm/` 子目录 | **新增** | 本次核心工作量 |

**路线判定**：给 `CreateProductionDto` 增加一个可选字段 `render_mode?: 'legacy' | 'openfilm'`，缺省 `legacy`（保证存量行为不变）；一句话成片的新链路默认下发 `openfilm`。avatar 场景继续走数字人分支，不接 OpenFilm（避免两条画面逻辑打架）。

### 3.7 目录结构（建议）

```
apps/api/
├── src/production/
│   ├── production.service.ts          # 增加 render_mode 分支（小改）
│   ├── openfilm/
│   │   ├── openfilm.renderer.ts       # 编排：拆镜→建文件夹→render
│   │   ├── storyboard.mapper.ts       # 口播稿/segments → scene/shot JSON
│   │   ├── film.writer.ts             # 生成 film.html + shot-NN.html
│   │   ├── asset.resolver.ts          # 调现有 image/video/TTS 服务填 assets/
│   │   └── spec.types.ts              # film/片段/shot 契约的 TS 类型
│   └── scripts/
│       └── production_render.py       # 原样保留（legacy 兜底）
└── data/production/<ws>/<jobId>/
    ├── film/                          # OpenFilm 影片文件夹（可编辑中间态）
    │   ├── film.html
    │   ├── shot-01.html ...
    │   └── assets/
    ├── result.json                    # 兼容现有结果读取
    └── <jobId>.mp4                    # 最终产物（路径不变）
```

### 3.8 伪代码（接入主干）

```ts
// production.service.ts · runJob() 中的分支
const renderMode = row.render_mode ?? 'legacy';
if (renderMode === 'openfilm' && !avatar) {
  await this.openfilm.render({
    workspaceId, jobId,
    script: row.script, title: row.title,
    ratio: row.ratio,
    segments,                    // segmentByModel() 的结果，可作 shot 边界候选
    workDir, output: path.join(outDir, `${jobId}.mp4`),
    onProgress: (p) => this.patch(workspaceId, jobId, { progress: p }),
  });
  // 失败降级：openfilm.render 内部 catch 后回退 legacy，并记 warning
  return;
}
// 原有的 spawn python production_render.py 逻辑保持不变
```

```ts
// openfilm.renderer.ts
async render(req) {
  const storyboard = storyboardMapper(req.script, req.segments);  // 拆镜 JSON
  const filmDir = path.join(req.workDir, 'film');

  filmWriter.writeTimeline(filmDir, storyboard);        // film.html
  filmWriter.writeShots(filmDir, storyboard, req.ratio);// shot-NN.html
  await assetResolver.fillVo(filmDir, storyboard, req.voice);   // 复用现有 TTS
  await assetResolver.fillImages(filmDir, storyboard);  // 复用现有 image 服务

  report(req.onProgress, 40);
  await runCli(`openfilm film look --all`, { cwd: filmDir });  // 确定性校验
  report(req.onProgress, 60);
  await runCli(`openfilm film render --fps 25`, { cwd: filmDir });
  report(req.onProgress, 95);
  // 写 result.json（status/output/warnings），保持与现有 result 消费方兼容
}
```

**降级策略**：`openfilm` CLI 未安装 / 校验失败 / 渲染超时 → 写 warning 并回退 `production_render.py`，用户仍拿到渐变+字幕成片，不空手而归（沿用 §1.2「失败可见、绝不伪造成功」原则）。

### 3.9 同类替代（为什么选 OpenFilm）

| 项目 | stars | 协议 / 栈 | 强项 | 弱项 |
|---|---|---|---|---|
| **OpenFilm** | 11.0k | MIT / Node.js + 网页时间线 | 可编辑时间线 + 确定性校验 + 分镜 agent + 剪映导出 | 无角色一致性（需外部解决） |
| MoneyPrinterTurbo | 150k | MIT / Python | 主题关键词一键出片，部署简单 | 弱在分钟级精细时间线，无可编辑中间态 |
| ShortGPT | 8.3k | Python | 批量流水线 | 最后 push 2025-02，活跃度低 |
| Remotion | 80.5k | TypeScript + React / License=Other | 程序化视频批量渲染最稳 | 商用授权需核对，缺 agent / 分镜层 |

结论：OpenFilm 是唯一同时具备「agent 分镜 + 可编辑时间线 + 确定性校验 + 宽松协议」的选项；批量化场景后续可再叠 MoneyPrinterTurbo（见 §6 P2）。

---

## 4. 方案 A 的价值量化（对 §1.4 痛点的逐条消解）

| 痛点 | OpenFilm 的解法 |
|---|---|
| 画面「假」 | 每镜头可注入真实图片/视频素材（`assets/`），不再只有渐变 |
| 时间线不可编辑 | `film.html` 是可编辑网页产物，可交付剪映草稿二次创作 |
| 无分镜结构 | `shot-NN.html` 就是镜头；LLM 拆镜 JSON 提供语义边界 |
| 角色/风格不一致 | 共享字体/色彩/logo 文件 + 提示词/参考图层（我们负责） |
| 无确定性校验 | `film look` 乱序同帧绘制比对 |

---

## 5. 借势方案 B/C：ADu Director 与一致性备选

### 5.1 ADu Director 是什么（已核验）

- 阿杜导演 ADu Director，归属 `adunext`（个人项目，署「阿杜的AI实验室」）。官网 adudir.com / beta 页；开源仓库 `github.com/adunext/adudir-open`，模板社区 motiongit.com。
- **不是 Sora/Runway 类生成模型，是代码式 AI 剪辑桌面应用**。README 自述：「把剪辑写成代码：你说要什么，阿杜直接改工程，每一处改动看得见、撤得回。口播/讲解/Vlog/宣传片/视频翻译，上千款 Motion 模板换内容即出片。软件免费、免登录，AI 剪辑由 Token 驱动。」
- License MIT（代码/文档；模板字体 OFL-1.1；`brand/` 品牌素材不含）；**158 star / 25 fork，Python，创建 2026-11-15，最后 push 2026-11-16（近一月无代码更新）**。
- 分三阶段开源，**目前仅第一阶段**：`.motion` 格式协议 + 文档 + 1 个口播模板示例 + 辅助算法；**剪辑器主体、AI 助手、渲染引擎均闭源**。

### 5.2 核心能力与边界

- 输入口播视频 / 文稿字幕 / 图片 / 录屏 → 输出 mp4；**工程纯文本**：`composition.html` + `.motion` ZIP + `.vtt` 字幕。
- 逐帧由时间 t 决定、可断点续导、逐行 diff / 撤销——这是它最值得借鉴的部分。
- 镜头语言靠**套 Motion 模板**（动效网页 `frame(t)` 接口 + 参数面板），**不是 AI 自动分镜**；未见多镜头角色一致性 / 运镜规划。
- 配音 / 字幕 / BGM 支持：`bgm_format.py` / `finishing_loudness.py` / `sfx_recommender.py` / `quality_detector.py` + CC0 音效库。
- **可集成性差**：开源部分只是协议 + 少量 Python 辅助脚本，**无公开 API / CLI / Python 包**，CLI 在第二阶段计划未开放；桌面 App 闭源 Beta，AI 剪辑走自有 Token 计费，无法本地自托管核心。结论：**现阶段不适合做后端服务依赖**，只适合借鉴 `.motion` 工程格式做自有剪辑层互操作设计。

### 5.3 可借鉴的「文本工程 + 时间 t 出帧」范式

把 `.motion` 的设计思路复用到我们自己的剪辑层，得到**可 diff / 可回滚 / AI 可增量修改**的管线：

- `frame(t)` 确定性：每帧只由时间 t 决定，与渲染顺序无关 → 同帧校验 + 断点续导。
- 参数覆盖只记差异：AI 只写「改了哪几行」，不重写整个工程 → Copilot 的改动可审计、可撤销。
- `guide.json` 式 AI 操作说明：给 Copilot 一份「这个工程能怎么改」的机器可读说明。
- 文本工程：`.motion` 是 ZIP 包，内部 `composition.html` + 参数 + 字幕全是可读文本 → 天然进 git / diff。

**一句话成片链路（ADu 只作后半段参考，不依赖其闭源 App）**：

```
script
  → LLM 拆镜 JSON（shot_id / 文案 / 时长 / 景别 / 运镜 / 角色描述）
  → 每镜生成 anchor frame 锁角色一致性
  → 可灵 / 即梦 / Wan 图生视频 → clips/shot_XX.mp4
  → TTS 旁白 + .vtt 字幕 + BGM
  → 编排层仿 composition.html 生成 timeline.json（片段 in/out/at/转场/音量）
  → ffmpeg concat + 混音 → final.mp4
```

目录结构参考：

```
project/
├── script.json        # 拆镜 JSON
├── shots/             # 每镜 anchor frame / 提示词
├── clips/             # shot_XX.mp4（图生视频产物）
├── audio/             # TTS / BGM
├── subs.vtt           # 字幕
└── timeline.json      # 文本时间线（in/out/at/转场/音量）
```

和我们 §3.7 的 OpenFilm 目录可以共存：OpenFilm 负责「网页时间线 + 可编辑镜头页」，这套 `timeline.json` 范式负责「可审计的纯文本编排层」——二者都遵循「文本工程 + 时间 t 出帧」，不冲突。

### 5.4 更贴合多镜头生成的近似替代（一致性备选）

| 项目 | 形态 | 一致性能力 | 集成性 |
|---|---|---|---|
| **Imagera Smart Director / Longform**（imagera.ai/ai-smart-director） | 一句话→分镜表→逐镜渲染→合成 | 支持 `sequential` 保角色连续 / `parallel` | ✅ **自带 API + MCP**（imagera.ai/developers、imagera.ai/mcp），**最接近最可集成** |
| DirectorAI | 闭源 | 选角 + 剧本 + 分集 | 无公开 API |
| TurboAgents Ad Film Studio | 闭源 | brief→脚本→镜头表→渲染，带 continuity ledger | 无公开 API |

**对元造梦媒的建议**：ADu 的价值在**剪辑层工程化范式**，让 Copilot「只改某几行」并可撤销 / 对比；真正多镜头角色一致性交给 **Imagera/MCP** 或 **可灵 + anchor frame**。ADu 的模板生态（motiongit.com）作为口播 / 宣传片模板库的外部参考，**不要等其闭源 CLI 开放**。

---

## 6. 选型建议与落地路线

### 选型路线总览

| 阶段 | 主接 / 借鉴 | 动作 |
|---|---|---|
| P0 | OpenFilm 主接 + ADu 范式借鉴 | 落 OpenFilm 协议层；同时把成片抽象成文本时间线（`timeline.json`），让 Copilot 改动可审计 |
| P1 | Imagera/MCP 或 anchor frame 评估 | 解决真多镜头角色一致性；不把 ADu 闭源 App 放进依赖链 |
| P2 | 批量化 + 模板库 | MoneyPrinterTurbo 批量、Remotion 备选、motiongit 模板库参考 |

### P0（✅ 已落地 2026-12-21）

> **本机环境实测（2026-12-21）**：`npx -y openfilm@latest doctor` 全绿——OpenFilm 0.5.8 / Node v24.13.0 / ffmpeg+ffprobe 9.1 / Chromium 156（WebGL ANGLE Metal、硬件解码 H.264/HEVC/VP9）/ npm 可达；无需全局安装，`npx -y openfilm@latest` 即可跑 CLI。命令签名核实：`film look [target] [--count --full --loudness --apply --json]`、`film render [target] [--out --fps --4k --scale --blur --samples --shutter --workers --subtitles --loudness --json]`（详见 §3.4）。"缺 CLI 降级" 的兜底在本机不触发，但部署到其他机器时仍须保留。

**落地清单（全部完成）**：

1. ✅ OpenFilm CLI / Skill 跑通 §3.5 全链路（拆镜 → film 文件夹 → render MP4），`film look` 同帧乱序确定性校验通过。
2. ✅ `CreateProductionDto` 加 `render_mode?: 'legacy' | 'openfilm'`，缺省 `legacy`；新增 `apps/api/src/production/openfilm/` 子模块（spec.types / storyboard.mapper / film.writer / asset.resolver / timeline.writer / renderer）。
3. ✅ 打通映射：口播稿 → 逐句拆镜 → `film.html` + `shot-NN.html` → TTS 配音 → render，产出真实 MP4，路径与 `result.json` 契约不变；前端 `production.vue` 加「成片方式」切换（标准成片 / 可编辑工程）。
4. ✅ **借鉴 ADu `.motion` 范式**：film 文件夹旁产出 `timeline.json`（片段 in/out/at/音量 + `overrides` 稀疏差异表），Copilot/人工改动可 diff / 撤销 / 跨重跑保留，不依赖 ADu 任何闭源组件。
5. ✅ 修正 `docs/TECH.md` §6.5 第 5 条的过时描述。

**实测证据（2026-12-21，端到端 tsx 直调 renderer）**：

- 4 句口播稿 → 4 个独立镜头（`shot-01..04.html`），总时长 10.99s；
- 产物 `out.mp4`：H.264 **1920×1080 @ 25fps / 291 帧 + AAC 音轨 / 11.64s / 1.46MB**；
- `film look` 12 帧乱序双画校验通过（确定性），`film render` 触发 `surface delivery failed → ordinary browser capture` CLI 自愈降级，exit 0、出片正常；
- **diff 验收**：人工改 `overrides.clip.shot-02.text` 后 `timeline.json` 只出现一行 diff；重跑后该改动仍生效（`overrides` 持久化 + overlay 回 storyboard），孤儿键（指向已删镜头）自动丢弃防累积；
- 降级路径：`probeOpenFilm()` 失败或 renderer 抛错 → 自动回落 legacy python 链路，任务不失败；数字人场景强制 legacy。
- 编译：`tsc -p apps/api/tsconfig.json --noEmit` 与 `pnpm --filter @metadream/web build` 均通过。

**验收结论**：一句话成片下发 `openfilm` 模式，出可编辑 film 文件夹 + MP4 + `timeline.json`；去掉 CLI 自动降级回 legacy；改一处参数 `timeline.json` 只一行 diff 且跨重跑保留。**P0 全部通过。**

### P1（3–5 天，补齐一致性）

1. 参考图 / 提示词层：跨镜头共享角色参考图与设计令牌，消解角色漂移。
2. **角色一致性二选一评估**：接 Imagera Smart Director 的 API/MCP（一句话→分镜→逐镜渲染，sequential 保角色），或用可灵/即梦 + 每镜 anchor frame 锁角色；二者都不依赖 ADu 闭源 App。
3. 接 `overrides` 人工改动保留机制，让用户在编辑器里改过的镜头不被 agent 重跑覆盖（同 §5.3「参数覆盖只记差异」）。
4. ~~输出剪映草稿 / FCP / Premiere 工程，和 §ONE_CLICK_PUBLISH_PLAN 的发布链路打通（成片 → 可编辑工程 → 发布）。~~ **剪映草稿已落地（2026-12-21）**：`jianying_draft_export.py` 生成可二次剪辑草稿 zip，legacy 与 openfilm 两条成片路径都产出，前端成片卡出现「剪映草稿（可剪辑）」下载按钮（见 §6.1 实测证据）。FCP / Premiere 待做。
5. 进度细化：`film look` / `film render` 各阶段回传细粒度进度，替换现在「一个进度条走到底」。
6. 模板库：把 motiongit.com 的口播 / 宣传片 Motion 模板作为外部参考，整理成我们自己的模板清单（不引入 ADu 闭源运行时）。

**验收**：同一角色跨 5 个镜头不漂移；人工改镜头后重跑不被覆盖；能导出剪映草稿并被发布链路识别；Imagera 或 anchor frame 至少有一条跑通。

### P2（后续，批量化）

1. 叠 MoneyPrinterTurbo 做主题关键词批量出片，OpenFilm 做精细镜头，二者分工。
2. 评估 Remotion 在商用授权（License=Other）下的可行性，作为程序化批量渲染备选。
3. 4K / 透明视频输出（`film render --4k --alpha`），扩展封面/素材场景。
4. 若 P1 选定 Imagera，评估其 MCP 接入 Copilot tool_calls 的可行性（与 §COPILOT 的 Saga 编排对齐）。

---

## 7. 风险与边界

| 风险 | 说明 | 处置 |
|---|---|---|
| Node CLI 依赖 | OpenFilm 无 Python 包，需本机 Node；服务端渲染要预装 ffmpeg + 无头 Chromium | 部署清单显式声明；缺依赖时降级 legacy |
| 生图/生视频成本 | `media get` 用外部模型 API，按量计费 | 素材层设预算上限；失败降级本地素材 |
| 角色一致性 | OpenFilm 明确不解决角色 ID | 由我们的参考图/提示词层承担，不在 OpenFilm 内硬做 |
| 授权边界 | OpenFilm 内核 MIT，但 `media get` 接的第三方模型各有条款 | 商用前核对第三方模型授权，内核 MIT 无碍 |
| 广告/时长 | 分钟级视频拆镜数多，渲染耗时上升 | 沿用 §COPILOT 的「长稿切分 + 细粒度进度」思路 |
| 文档漂移 | TECH.md 已有过时描述 | P0 同步修正，后续在 TECH.md 里指向本文档 |
| ADu 闭源依赖风险 | ADu 核心剪辑器/AI助手/渲染引擎闭源，无公开 API/CLI，项目近期不活跃 | 只借鉴 `.motion` 文本工程范式，绝不把闭源 App 放进依赖链；CLI 开放前不评估集成为服务 |

---

## 8. 待办

- [x] 收到 adu director 调研结果，补写 §5（含 ADu 核验事实、范式借鉴、Imagera 一致性备选）。
- [x] 根据 §5 复核 §2 对比表与 §6 选型建议（去掉「暂定」，三路线对比定稿）。
- [x] P0 跑通 OpenFilm 全链路，回填实测证据：4 句→4 镜、MP4 1920×1080@25fps/11.64s/1.46MB、look 乱序校验通过、timeline.json 改一行 diff 且跨重跑保留（详见 §6 P0 实测证据）。
- [x] 修正 `docs/TECH.md` §6.5 第 5 条过时描述。
- [x] 前端 `production.vue` 加「成片方式」切换（标准成片 / 可编辑工程），结果卡展示镜头数与可编辑工程提示。

### P1 已顺手完成的部分

`overrides` 人工改动保留机制（原列在 P1 第 3 条）已在 P0 一并落地：`applyOverrides()` 对每条差异「overlay + 原样持久化」，跨重跑持续生效，孤儿键（指向已删镜头）自动丢弃防累积。剪映草稿导出（原列在 P1 第 4 条）也已落地，见 §6.1。剩余 P1 项（角色一致性、细粒度进度、模板库、FCP/Premiere 工程）仍待做。

### 6.1 剪映草稿导出实测证据（2026-12-21）

- 导出器 `apps/api/scripts/jianying_draft_export.py`：成片 MP4 铺视频主轨、SRT 逐句导入文本轨，素材复制进草稿目录并把 path 改相对路径（zip 解压到任意机器可打开），补 `draft_meta_info.json` 草稿名/时长与「导入说明.txt」，打包 `<jobId>-jianying.zip`。
- 依赖 `pyJianYingDraft==0.3.1`（`apps/api/scripts/requirements-jianying.txt`）；未安装或导出异常只记 `result.warnings`，不阻断成片。用 `PYTHON_BIN` 指定装了依赖的 python。
- 时长坑：上游 `result.duration` 是四舍五入值（如 7.26s）可能略长于素材实际时长（7.24s），pyJianYingDraft 校验截取范围不得超素材时长而报错；修复为以探测真实时长为准并留 0.03s 余量。
- 端到端验证：legacy 路径字幕 1 句、openfilm 路径 3 镜/字幕 3 句，两条路径都产出 `<jobId>-jianying.zip`，`jianying_url` 下载 HTTP 200 / `application/zip`，zip 内含 draft_content.json + draft_meta_info.json + media/*.mp4 + 导入说明.txt。
- 前端 `production.vue` 成片卡按钮：`下载 MP4 / 下载字幕 / 剪映草稿（可剪辑）/ 一键发布`。
