# 统一流水线（Pipeline）改造方案

> 对标：Park Studio 的 `#pipeline` 视图（本地 `http://127.0.0.1:8792/#pipeline`）
> 目标：解决「我现在做到哪一步了 / 这一步到底算不算完成了 / 下一步点哪里」三个问题。
> 范围：只写方案，不动代码。落地时按 §8 分期。
> **2026-12-19 更新（按用户定方向）**：内容域从 6 张表收口为 **2 张表**（主表 `content_threads` + 进度表 `content_progress`）。§3.1 / §3.2 / §3.3 / §4 / §6 / §7 / §8 / §9 / §10 按此重写；§2 保留为改造前现状记录。
> **2026-12-19 可行性复核修正（基于真实代码 + app.db，子代理三路取证）**：① sources 判据改为多信号（真实库 `source_id` 指向 sources 为 0，原判据会全线卡选题）；② 进度段集跟随 `stage_enabled`（缺键按开启，关闭段记 skipped 不展示，消除 7/6 错位）；③ 发布表建表位置更正为 `publish.service.ts` 的 `onModuleInit`（不在 storage SCHEMA），删表须覆盖两处；④ §9 两个文件路径补正子目录。以下正文为修正后版本。
> **2026-12-19 用户定决策（m00277）**：**不做数据搬迁，直接删除旧表**。§6 已从「搬迁方案」改写为「建新表 + 删旧表」；原 §6.2 搬迁脚本改为删表脚本，取消影子读对照与双写观察期。
> 相关文档：`docs/PROGRESS_CENTER_PLAN.md`（异步任务进度中心，解决「任务在跑没跑完」）、`docs/PRODUCTION_MODULE.md`（成片 jobs）。

---

## 1. 先看对标：Park Studio 的流水线是怎么做到「一眼看清」的

Park Studio 的流水线（`src/park_studio/app.py` 的 `_build_lifecycle()` + `_build_pipeline()`，前端 `static/js/pages-home.js` 的 `PIPE_STAGES` / `renderStageTrack()`）有四个关键做法：

| 做法 | 具体实现 | 为什么好 |
|---|---|---|
| **一物一条线** | 每条选题/成片/发布单都是一条 `item`，挂在同一条 6 段流水线上：写稿→待开拍→剪辑→打包→发布→复盘 | 用户不需要记「这件事散在哪个页面」，页面只是这条线的入口 |
| **状态是推导出来的，不是存出来的** | `_build_lifecycle()` 读 `topics / cut_projects / publish_episodes` 的**真实产物**（`final_at`、`preflight.video.exists`、`publishJson.platforms`、每平台 `tasks[platform].state`），算出 `stages: {script: bool, ...}` → `currentStage` | 状态不会「存了忘改」；完成与否由证据决定 |
| **每条 item 自带「下一步」** | 每条返回 `currentStage / currentLabel / nextAction（一句话）/ nextLabel（按钮字）/ nextHash（跳转地址）` | 用户不用自己判断该去哪，直接点按钮 |
| **单一主推（聚焦一条）** | 页面顶部一个 focus 卡片 + 一句话「下一步要做什么」，建议同时只留 1 条在制 | 防止在制堆 16 条不知道先做哪条 |

它的不足：`stages` 只有布尔值（完成/未完成），表达不了「正在跑」「跑失败了」；也没有每条内容的「这一步完成了多少 / 差哪一项」。**genesis-metadream 要在这两点上补强。**

---

## 2. genesis-metadream 现状为什么「不清晰」

### 2.1 同一条内容被切成 6 张表、7 个页面，彼此不串

```
contents(50 条: draft 49 / final 1)      → /writing
production_jobs(28 条: success 26 / failed 2) → /production   （source_id 只有 2/28 有值）
cover_projects(3 条，无状态，payload 里没有 content_id)       → /cover
repurpose_outputs(29 条，有 content_id)                        → /repurpose
publish_jobs(0 条) / publish_job_items                         → /distribute
review_posts(4 条手动导入，无关联字段)                         → /publish（复盘）
```

后果：

- 写稿页定稿后，不知道这条稿子有没有做成片、有没有封面、有没有发出去。
- 成片渲染失败只显示在任务列表里；封面是「另起炉灶」按标题重新选母稿，没和稿件绑定。
- 复盘数据是手填的，对不上是哪一稿、哪个成片、哪个发布单。
- `contents.status` 只有 `draft / final` 两个值。「是草稿还是定稿」≠「这一步完成了没有」：一条 `draft` 也可能早就够格进成片，只是没人点定稿；一条 `final` 也可能成片失败了。

### 2.2 成因归纳

1. **没有「线索（thread）」概念**：没有一个从选题→稿→片→封面→衍生→发布→复盘的单一实体。每张表的主键都是自己的 `id`，没有稳定的 `thread_id` / `content_id` 贯穿。
2. **完成判据没写死**：每个页面自己心算「到什么程度算好」。
3. **状态只有结果没有过程**：job 有 `queued/running/success/failed`，但只活在 `jobs` 表/任务与成果里，不会反馈到「内容走到哪」的那一行。
4. **入口分散**：7 个一级导航各自为政（`nav-config.ts` 的 `NAV_TREE`），用户得自己脑内拼装流水线。

### 2.3 首页现状

`pages/today.vue` 已有 7 步 `allSteps`（选题/成稿/成片/封面/一稿多吃/发布/复盘）按 `stageEnabled` 过滤 + 最近稿件/素材计数，是「零散统计 + 导航」，不是「每条内容的流水线」。**改造时直接在这页上升级为流水线视图，不新增导航项。**

---

## 3. 目标模型

### 3.1 数据模型：内容域收口为两张表（主表 + 进度表）

> 方向（用户 2026-12-19）：内容域不做 6 张表，只做 **2 张表**——一张「全部字段」主表 + 一张进度表。这是大改，直接删旧表重建，不迁历史数据，见 §6。

**表 1 · `content_threads`（主表，一行 = 一条内容线从选题到复盘的全部字段）**

```sql
CREATE TABLE IF NOT EXISTS content_threads (
  id            TEXT PRIMARY KEY,        -- 线 id；老数据沿用原 contents.id
  workspace_id  TEXT NOT NULL,
  source_id     TEXT DEFAULT '',         -- 选题素材 sources.id；改写稿存母稿 content id（可空）
  source_origin TEXT DEFAULT 'manual',   -- 'source'(素材立项) | 'manual'(原创/改写，视同选题已完成)；sources 段判据以此字段为准，读侧不 join sources
  parent_id     TEXT DEFAULT '',         -- 派生自哪条线（续写/改写来源，可空）
  title         TEXT DEFAULT '',
  body          TEXT DEFAULT '',         -- 当前稿正文（高频标量，单独成列）
  mode          TEXT DEFAULT 'original',
  revision      TEXT DEFAULT '',
  status        TEXT DEFAULT 'draft',    -- draft | final（只表示「写作这一步」的状态）
  script        TEXT DEFAULT '',         -- 成片口播稿（可空）
  writing_variants TEXT DEFAULT '[]',    -- JSON：三版口播/改写/续写 [{id,label,title,body,mode,status,created_at}]
  video         TEXT DEFAULT '{}',       -- JSON：成片产物（见 §6.2）
  cover         TEXT DEFAULT '{}',       -- JSON：封面 {images:[{index,ratio,url,file,title,caption,placeholder}],ratio,meta,created_at}
  repurpose     TEXT DEFAULT '[]',       -- JSON 数组：一稿多吃成品
  publish       TEXT DEFAULT '{}',       -- JSON：发布 {jobs:[{id,status,platforms:[...],created_at}]}
  review        TEXT DEFAULT '[]',       -- JSON 数组：复盘记录
  archived_at   TEXT DEFAULT '',
  deleted_at    TEXT DEFAULT '',
  created_at    TEXT,
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_ct_ws ON content_threads(workspace_id, updated_at);
```

主表 JSON 列的形态（够用即可，不超设计）：

```jsonc
// video
{ "status": "success|running|failed|queued", "output_name": "xxx.mp4", "error": "", "progress": 62,
  "job_id": "job_xxx", "updated_at": "...",
  "last_failed": { "output_name": "...", "error": "ffmpeg 超时" } }   // 仅重跑失败时用来兜底「已有成片」
// cover
{ "images": [{ "index": 0, "ratio": "3:4", "url": "...", "file": "...", "title": "", "caption": "", "placeholder": false }],
  "ratio": "3:4", "meta": {}, "created_at": "..." }
// publish
{ "jobs": [{ "id": "...", "status": "success|running|failed", "created_at": "...",
             "platforms": [{ "platform": "wechat", "item_id": "...", "status": "success", "result": {} }] }] }
// repurpose / review：数组，每项保留旧表原字段和原 id
```

**表 2 · `content_progress`（进度表，一行 = 一条线 × 一个阶段，最多 7 行/线；实际段集 = 当前工作台 `stage_enabled` 开启的段）**

```sql
CREATE TABLE IF NOT EXISTS content_progress (
  content_id   TEXT NOT NULL,            -- content_threads.id
  workspace_id TEXT NOT NULL,            -- 冗余，按工作台过滤不用 join
  stage        TEXT NOT NULL,            -- sources|writing|production|cover|repurpose|distribute|review（仅开启段记待办；关闭段记 state='skipped' 供对账，不入展示）
  state        TEXT NOT NULL DEFAULT 'todo',  -- todo|running|failed|done|skipped
  evidence     TEXT DEFAULT '',          -- 人话证据：「定稿 v3」「成片 video_xxx.mp4」
  blocker      TEXT DEFAULT '',          -- 差什么：「还差成片渲染」「ffmpeg 超时，可重试」
  checks       TEXT DEFAULT '[]',        -- JSON [{label,ok}]，展开面板用
  job_id       TEXT DEFAULT '',          -- 该段在跑/最近任务的 id（进度中心挂载用）
  skipped      INTEGER DEFAULT 0,        -- 显式跳过（可选段）
  stale        INTEGER DEFAULT 0,        -- 上游变更后下游产物未同步（提示建议重跑，不降级）
  updated_at   TEXT,
  PRIMARY KEY (content_id, stage)
);
CREATE INDEX IF NOT EXISTS idx_cp_scan ON content_progress(workspace_id, state, stage);
```

**为什么主表要带 JSON 列，而不是把每样东西平铺成列**：封面多张图、一稿多吃 24 份、生成稿多版本、发布多平台多尝试、复盘多次采集都是 1:N。平铺成列会重复/丢历史；再建明细表又回到「6 张表」。做法：**标量高频字段单独成列（title/body/script/status），阶段产物用 JSON 列存「当前生效 + 数组明细」**，每条 item 保留旧 id（production job id / cover project id / repurpose id / publish item id / review post id），旧接口返回可以直接还原原形状，前端不改也能跑。JSON 数组只追加不重排，读时按 `created_at` 排序、`status='success'` 选生效项。

**为什么进度表不按「一行一线、7 段塞 JSON」**：① 查「哪些线卡在成片失败」= `WHERE stage='production' AND state='failed'` 一条索引查询，JSON 做不到；② 任务终态只需 upsert 一个 `(content_id, stage)` 行，不用整行读改写（减少并发覆盖）；③ 进度中心当前阶段=按固定段序取第一个非 done/skipped 行。

**真相与投影（回应「存了会不会双写不一致」）**：
- **真相 = `content_threads` 的产物字段 + 磁盘文件**（不是 jobs.status）；进度表是它的**物化投影**，不是第二真相。
- 所有写入口统一走 `ContentRepository`：写主表的事务里同连接同步 `recomputeProgress(contentId)`；任务终态回调、文件缺失检测同理。读路径（`/pipeline`、`/pipeline/summary`、进度中心）只读两张表，不现场重算、不 join 旧表。
- 启动时 + `POST /pipeline/reconcile`：按主表重算一遍对比进度表，不一致修进度表并计数（`content_progress_drift` 暴露到健康检查）。这样既快又保留「判据唯一」。
- 判据只认产物证据（`checks` 全过 + 文件存在），**不看 `jobs.status`**：任务成功但文件没落盘 → 不算 done。

**边界（别为「两张表」硬塞）**：
- 这两张只覆盖**内容域**。以下仍保留各自表，不算在这 2 张里：执行队列 `jobs`（异步任务、重试、进度；成片执行也走它，`type='production'`，补一列 `progress INTEGER DEFAULT 0`）、`sources / source_analyses`（素材）、`publish_accounts / review_accounts`（账号）、`compliance_checks`（合规审计）、账务/工作台等。**队列日志、账号、素材不是内容字段，塞进内容行只会把表撑爆。**
- 旧表 `contents / production_jobs / cover_projects / repurpose_outputs / publish_jobs / publish_job_items / review_posts` 按 §6 直接 `DROP` 删除，不搬迁、不保留回滚副本（历史数据不保留）。

### 3.2 流水线段集（沿用 `today.vue` 与 `nav-config.ts` 的 7 个 stage，不另起名；实际展示段由工作台 `stage_enabled` 决定）

> **段集口径**：全局固定 7 个候选段（下表），但工作台关闭的阶段不出现在 `/today` 轨道与进度展示里，也不为它建「待办」行。`content_progress` 仍保留该段一行并写 `state='skipped'/skipped=1`（供对账与历史证据），`deriveThread()` 按当前开启段集过滤后再返回。**缺键（如历史库没有 `distribute`）按 `stageEnabled()` 现有语义视为开启，不是关闭。**

| # | key | 名称 | 页面 | 产物（证据） | 完成判据（**全部满足**才 `done`） |
|---|---|---|---|---|---|
| 1 | `sources` | 选题 | `/sources` | `content_threads.source_origin` / `title` | **任一命中即 `done`**：① `source_origin IN ('source','manual')`；② `source_id` 指向存在的 `sources` 行；③ `source_id LIKE 'topic:%'` 且后缀命中 `sources.id`；④ 兜底 `TRIM(title)<>''`（有标题即已立项）。真实库 50 条全走 ①④；`evidence` 标注立项来源（素材/原创/改写/标题）。禁止仅以 `source_id` 指向 `sources` 作为唯一判据。 |
| 2 | `writing` | 成稿 | `/writing` | `content_threads.body` + `status` | `status='final'`（或 `revision` 为定稿版本）且 `length(body) ≥ 20`；草稿 → todo，blocker「还是草稿（draft）」 |
| 3 | `production` | 成片 | `/production` | `content_threads.video` + 磁盘文件 | `video.output_name` 文件存在且 size>0，且 `video.status='success'`（有旧 success 产物时重跑失败不降级） |
| 4 | `cover` | 封面 | `/cover` | `content_threads.cover.images` | ≥1 张图 `placeholder=false` 且 `file` 存在（三条历史封面全是 placeholder，不能算 done） |
| 5 | `repurpose` | 一稿多吃 | `/repurpose` | `content_threads.repurpose[]` | 数组有 ≥1 条成品；**可选段**，显式跳过 → `skipped` |
| 6 | `distribute` | 发布 | `/distribute` | `content_threads.publish.jobs[]` | ≥1 个 job `status='success'` 且有平台回执（item.status 成功） |
| 7 | `review` | 复盘 | `/publish` | `content_threads.review[]` | 有 ≥1 条关联本线（`review_post` 的 id 或发布 job id 链上） |

> **可选段**：`repurpose` 非必选，完成判据为「完成或明确跳过」。跳过写 `content_progress(stage='repurpose', state='skipped', skipped=1)`，不阻塞主线。
> **工作台开关**：`stage_enabled` 中显式 `false` 的阶段关闭；未出现的键（含历史库缺 `distribute`）按开启处理，与前端 `stageEnabled()`（`useSession.ts:158–165`）保持一致，禁止出现「进度 7 段、页面 6 段」的口径分叉。关闭段在 `content_progress` 仍记一行 `skipped`，但不返回给前端展示，也不计入 `stepProgress` 分母。
> **降级规则**：某段已完成但上游「重新打开」了（例如定稿后又改成 draft），不自动把下游清零——progress 标记 `stale=1` 或 evidence 附「上游已变更，建议重跑」，由用户决定是否重跑。不要在用户没点的情况下把成片、封面、已发布都抹成未完成。

### 3.3 段状态从布尔升级为五态（关键改进）

Park Studio 只有 `bool`。genesis 每段返回：

```ts
type StageState = 'done' | 'running' | 'failed' | 'todo' | 'skipped';

interface StageCell {
  key: 'sources' | 'writing' | 'production' | 'cover' | 'repurpose' | 'distribute' | 'review';
  state: StageState;
  /** 完成证据摘要（人话）：「定稿 v3」「成片 video_xxx.mp4」 */
  evidence?: string;
  /** 差什么（todo/failed 时才给）：「还差：成片渲染」「失败：ffmpeg 超时，可重试」 */
  blocker?: string;
  /** 这一步够不够格往下走的检查清单，给展开面板用 */
  checks?: { label: string; ok: boolean }[];
  jobId?: string;     // 关联的任务 id，用于查进度/重试
  href?: string;      // 直达该步并携带上下文
  warning?: boolean;  // done 但带提示（如重跑失败、上游已变更）
  skipped?: boolean;  // 可选段显式跳过
  stale?: boolean;    // 上游已变更，产物未同步（不降级，只提示重跑）
}
```

判定规则（`recomputeProgress(contentId)` 里按 thread 依次算，写进 `content_progress`；`deriveThread()` 只读表拼装）：

1. 某段有 job 在 `queued/running` → `state='running'`，`evidence='渲染中 62%'`；**不算 done**。
2. 最新 job `failed` → `state='failed'`，`blocker=error 摘要`；**之前 success 过的旧产物依然保留，但以最新一次为准**（重跑失败不该把已有成片抹掉：若旧 success 产物仍在磁盘，则 `done` 优先，`failed` 作为 `warning` 附在 evidence 上，例如「已有成片；最近一次重跑失败」）。**这条规则要写进实现，避免「重跑一次就变成没完成」的焦虑。**
3. 有产物且过判据 → `done`。**`sources` 段是「立项确认」而非素材校验：手写/改写线一律 `done`（evidence 写明来源），不要把没走素材库的内容误判为卡在选题。**
4. 否则 `todo`，`blocker` 说差什么；`checks` 列出判据逐条打勾（sources 段列 §3.2 四项 OR 打勾）。
5. 用户显式跳过 → `skipped`。

### 3.4 当前阶段 `currentStage` 的唯一算法

```
按顺序找第一个 state ∉ {done, skipped} 的段 → 它就是 currentStage
```

它直接回答「进行到哪一步」。衍生三个字段：

```ts
currentStage: 'production' | null     // null 表示已到 review 且完成
currentLabel: '成片'                   // 中文名
isCurrentDone: false                  // 就是用户问题的字面答案
stepProgress: '3/7'                   // 已完成段数（含跳过的可选段）
nextAction: '稿子已定稿，下一步做成片。'  // 一句话
nextLabel: '去做成片'                   // 按钮字
nextHref: '/production?content=<cid>&from=pipeline'  // 直达 + 带上下文
```

「到了那一步我是完成了还是没完成」的**最终答案在 UI 上就是这个**：

- 段轨道里当前段的图标 —— `●` 实心 = 当前这一步；`✓` = 完成；`⚠` = 失败；`◐` = 运行中；`○` = 未开始；`–` = 跳过。
- 当前段下面**固定显示一行**：「`这一步还没完成：还差成片渲染`」或「`这一步已完成 ✓ 下一步：封面`」。
- 展开清单看判据逐条打勾（`checks`），如成片段：`勾 已有稿件（定稿 v2）` / `叉 有成片文件` / `叉 渲染任务成功`。

---

## 4. 后端接口

新增一个聚合读接口（**只读两张表**：`content_threads` 拿产物字段、`content_progress` 拿每段状态；不现场重算、不 join 旧表）：

```
GET /api/workspaces/:wid/pipeline?include=review,archived&limit=50
```

返回：

```jsonc
{
  "workspaceId": "...",
  "generatedAt": "2026-12-19T18:00:00Z",
  "stagesMeta": [ { "key": "sources", "label": "选题", "href": "/sources" }, ... ],  // 只含当前工作台开启的段，与 /today 的 steps 同源（stage_enabled，缺键视为开启）
  "enabledStages": ["sources","writing",...],   // 显式回传段集，前端轨道按此渲染，杜绝 7/6 错位
  "active": [ ThreadItem, ... ],      // 未到 review 完成的线
  "trash":  [ ThreadItem, ... ],      // 已归档/已删除（对标 park-studio 的回收站）
  "focusThreadId": "cid_xxx"          // 主推线：用户钉住的，或 active 中最靠后推进的一条
}
```

`ThreadItem` 即 §3.3 的结构 + `title / updatedAt / contentId / status(健康度：ok|warning|error)`；`stages` 只含 `enabledStages` 内的段（关闭段不返回），`stepProgress` 分母按开启段数算。

补充接口：

- `POST /api/workspaces/:wid/pipeline/focus { threadId }` —— 钉住主推线（对标 `start_item` 的 `workflow_active_item`，持久化在 `workspaces.settings` JSON 或 kv 表）。
- `POST /api/workspaces/:wid/pipeline/:threadId/skip { stage }` —— 可选段标记跳过。
- `POST /api/workspaces/:wid/pipeline/:threadId/archive` / `restore` —— 进回收站 / 还原（对标 `archivePipelineItem`）。

实现位置：新建 Nest 模块 `apps/api/src/pipeline/`（`pipeline.service.ts` 的 `getThreads()/getSummary()`、`pipeline.controller.ts`）；写侧新增 `content.repository.ts`，`writing / production / cover / repurpose / publish / review` 六个服务的写入口统一走它（写主表 + 事务内 `recomputeProgress(contentId)`）。**判据集中在 `recomputeProgress(contentId)` 一个函数里**，它只读主表产物字段 + 磁盘文件 + 任务状态（仅 running/failed 用于展示，**不算完成**）；读侧 `deriveThread()` 只拼装进度表行。前端与其它地方不得再自行判断「算不算完成」。

### 4.1 推导伪代码

```ts
// 写侧：产物变化后调用；事务内 upsert content_progress，重算该 content 的候选段（最多 7 行；关闭段写 skipped）
function recomputeProgress(cid: string, enabled: Set<StageKey>): void {
  // enabled 来自 workspace_settings.stages；缺键按开启处理（与 stageEnabled() 一致）
  const t = threadsRepo.get(cid);                 // 主表一行（含 JSON 列）
  const stages: Record<StageKey, StageCell> = {
    sources:    calcSources(t),   // 只读主表 source_origin/title，不 join sources，保持 §4「只读两表」约束
    writing:    calcWriting(t),
    production: calcProduction(t.video, fileExists),   // 认产物文件 + status=success
    cover:      calcCover(t.cover),
    repurpose:  calcRepurpose(t.repurpose),           // 可选段，可 skipped
    distribute: calcPublish(t.publish),
    review:     calcReview(t.review),
  };
  for (const [k, cell] of Object.entries(stages)) {
    if (!enabled.has(k as StageKey)) cell.state = 'skipped';  // 关闭段建行记 skipped，展示层过滤
  }
  progressRepo.upsertMany(cid, stages);          // PK(content_id, stage)，逐行 upsert
}

// 读侧：只拼装，不再算
function deriveThread(cid: string, t: ThreadRow, p: ProgressRow[], enabled: Set<StageKey>): ThreadItem {
  const all = byStage(p);                        // 最多 7 行
  const order: StageKey[] = ALL_STAGES.filter(k => enabled.has(k));  // 与 /today、stageEnabled 同一段集
  const stages: Partial<Record<StageKey, StageCell>> =
    Object.fromEntries(order.map(k => [k, all[k]]));  // 只返回开启段
  const firstOpen = order.find(k => !['done','skipped'].includes(stages[k].state)) ?? null;
  const current = firstOpen;   // null = 全部完成
  return {
    threadId: cid, contentId: cid, title: t.title ?? '(无标题)',
    stages, currentStage: current,
    currentLabel: current ? LABEL[current] : '已复盘',
    isCurrentDone: current ? stages[current].state === 'done' : true,
    stepProgress: `${order.filter(k => stages[k].state === 'done').length}/${order.filter(k => stages[k].state !== 'skipped').length}`,
    nextAction: buildNextAction(current, stages[current]),
    nextLabel: buildNextLabel(current),
    nextHref: buildNextHref(current, cid),
    updatedAt: maxUpdatedAt(t, p),
    state: stages[current]?.state === 'failed' ? 'error' : 'ok',
  };
}
```

判据例子（成片段）：

```ts
function calcProduction(video: VideoJson, fileExists: (name: string) => boolean): StageCell {
  // video = { status, output_name, error, progress, job_id, updated_at, last_failed?: {...} }
  if (!video || !video.status)
    return { key:'production', state:'todo', blocker:'还没有成片渲染任务', href:'/production?content=' + cid };
  if (video.status === 'success' && video.output_name && fileExists(video.output_name))
    return { key:'production', state:'done', evidence:`成片 ${video.output_name}`, jobId: video.job_id, href:'/production?content='+cid };
  if (video.status === 'running')
    return { key:'production', state:'running', evidence:`渲染中 ${video.progress ?? 0}%`, jobId: video.job_id, href:'/production?content='+cid+'&job='+video.job_id };
  // 失败但之前有成功产物 → 仍算 done，附提示
  if (video.last_failed?.output_name && fileExists(video.last_failed.output_name))
    return { key:'production', state:'done', evidence:`已有成片 ${video.last_failed.output_name}；最近一次重跑失败`, warning: true, href:'/production?content='+cid };
  return { key:'production', state:'failed', blocker: video.error ?? '渲染产物未落盘', jobId: video.job_id, href:'/production?content='+cid+'&job='+video.job_id };
}
```

---

## 5. 前端设计

### 5.1 不新增一级导航，改造 `/today` 为流水线主视图

`pages/today.vue` 现在的 7 步 `allSteps` 条保留为「总览」，下方整体替换为 Pipeline 视图（对标 `PS.pages.pipeline`）：

```
┌──────────────────────────────────────────────────────────────┐
│ 流水线 · 进行中 3 条                             [刷新] [回收站] │
│ ┌ 主推 ─────────────────────────────────────────────────────┐ │
│ │ 《×××》                         3/7  当前：成片 ⚠ 未完成     │ │
│ │  ✓选题  ✓成稿  ⚠成片  ○封面  –一稿多吃  ○发布  ○复盘        │ │
│ │  这一步还没完成：ffmpeg 超时，可重试                        │ │
│ │  [重试成片]  [去成片页]                                     │ │
│ │  ▸ 展开：这一步差什么（检查清单）                           │ │
│ └──────────────────────────────────────────────────────────┘ │
│ 其他在制（2）                                                 │
│  《×××》 5/7 当前：发布 ● 未完成  → 去发布                     │
│ ...                                                          │
│ 回收站（已归档 / 已删）                                        │
└──────────────────────────────────────────────────────────────┘
```

三条铁律（直接对应用户痛点）：

1. **每条线永远只对应一个 `currentStage`、一个按钮**（`nextLabel`），点了带 `?content=<cid>&from=pipeline` 直达，目标页处理完回跳 `/today`。
2. **当前段的完成状态写成人话**，不让人猜图标：`这一步还没完成：……` / `这一步已完成 ✓`。图标只是辅助。
3. **判据透明**：展开能看到 `checks` 每条打勾；「为什么算完成」不是黑盒。

### 5.2 阶段轨道组件（对标 `renderStageTrack`，但要两种颜色态）

建议 `components/PipelineTrack.vue`：

```vue
<script setup lang="ts">
import type { StageCell } from '~/types/pipeline';
defineProps<{ stages: Record<string, StageCell>; current: string | null }>();
// 图标映射：done ✓ / running ◐(转圈) / failed ⚠ / todo ○ / skipped –
// 当前段加 ring 高亮，并显示段名
</script>
```

### 5.3 数据拉取与轮询

新增 `apps/web/app/types/pipeline.ts`（§3.3 的类型）与 `apps/web/app/composables/usePipeline.ts`（`useState('pipeline-data')` 单例 + `refresh()` + 去抖）：

- 页面进入 / 从工序页回来（`?from=pipeline`）→ `refresh()`。
- 窗口 `visibilitychange` 回前台 → 若有 running 的任务才 `refresh()`，避免空转。
- **不自己另起定时器**：任务进度由 `ProgressCenter` 每 3s 轮询；`ProgressCenter` 在检测到任务终态（running → success/failed）时，先 `await refreshPipeline()` 再决定提示什么（见 §5.5）。这样全站只有一套轮询节奏，不会两套定时器互相打架。
- 工序页里提交任务成功（拿到 jobId）→ 调一次 `refresh()`（让对应段立刻变 `◐ running`）。

### 5.4 页面回填（列表页/详情页也要有「我在流水线上的位置」）

- `/writing`：每条稿件行显示「下一步：成片 / 已完成至发布」小徽标 + 「查看流水线」链接。
- 各创作页（`production / cover / distribute`）顶部一条细条：`当前内容《×××》· 定稿 ✓ · 成片 ●`，标出你此刻在干什么。
- `/publish` 复盘页：无关联的 `review_posts` 单独分区「未关联复盘」，提示手动绑定到线程（只补关系，不阻断）。

### 5.5 与全局进度中心（ProgressCenter）的配合 —— 两个主管道合流成一个「导航仪」

现状：`components/ProgressCenter.vue`（302 行）是顶栏右上角一个抽屉（按钮 `aria-label="任务进度中心"`，文字「进度」，角标 = 进行中数量），每 3s 轮询三个接口（`/library/tasks`、`/workspaces/:id/jobs`、`/workspaces/:id/production/jobs`），归一成 `UnifiedTask{ key, source, id, type, name, status, progress, createdAt, updatedAt, cancellable }` 后按「进行中优先 + 最近 20 条」平铺列出，只能取消 library/job 任务，不能跳转、不显示任何内容上下文。`composables/useProgressCenter.ts` 已备好 `requestOpenProgressCenter()`（`useState('progress-center-pending-open')` + `window` 事件 `metadream:progress-center-open`）和 `openProgressCenter()`（DOM 兜底点击按钮、找不到就跳 `/tasks`），但 `ProgressCenter.vue` 还没消费这个信号。

**结论：两者不是二选一，职责边界如下，全局进度中心是入口，流水线是它的「当前一步卡片」。**

| | ProgressCenter（此刻） | Pipeline（这条内容） |
|---|---|---|
| 回答的问题 | 有任务在跑吗？跑到哪了？失败没？ | 我走到哪一步了？这一步算完成了吗？下一步去哪？ |
| 数据 | 三个接口的 `*_jobs` / `tasks`，秒级变化 | `GET /pipeline` 读两张表（进度表物化，写入时更新），天/小时级变化 |
| 生命周期 | `running` 结束即消失 | 一直在，直到复盘 / 归档 |
| 入口角色 | 顶栏全局常驻（不管在哪个页面都能点） | `/today` 主视图 + 进度中心面板里的「当前位置」卡 |

#### 5.5.1 进度中心面板的新结构（从上到下四层）

```
┌ 进度 ─────────────────────────────────────────── [刷新] [×] ┐
│ ① 你现在在这 ───────────────────────────────────────────── │
│   《×××》                                            3/7     │
│   ✓选题  ✓成稿  ◐成片  ○封面  –一稿多吃  ○发布  ○复盘        │
│   这一步还没完成：成片渲染中 62%（ffmpeg 第 2/3 段）           │
│   [去成片页看看]   ▸ 这一步差什么（☑ 稿已定稿 ☐ 成片文件）     │
│ ② 正在跑的任务（2）—— 都由 ① 那条线派生                      │
│   🎬 成片渲染 ·《×××》                          62%   [取消]  │
│   🎙 口播转写 ·（不属于任何内容线·辅助任务）          进行中    │
│ ③ 刚刚结束（可回溯，3 条）                                     │
│   ✅《×××》成片已完成 → 下一步：封面          [去做封面 →]   │
│   ⚠《△△△》成片失败：ffmpeg 超时 → 还差成片    [打开成片页]   │
│ ④ 其他在制（2）—— 切一条线为 ①                              │
│   《□□□》5/7 当前：发布 ● 未完成                    [切换]  │
└──────────────────────────────────────────────────────────┘
```

几点关键交互：

1. **进面板先看「当前位置」**，而不是任务列表。任务列表降为第二层，且每条任务前挂阶段徽标 + 所属标题（有 threadId 时）。
2. **「下一步」按钮永远存在**：① 里有 `[nextLabel]`（`nextHref` 带 `?content=<cid>&from=progress`），③ 里刚完成的任务也有一个 `[去做封面 →]`。点完关掉抽屉、跳过去。
3. **「这一步差什么」直接复用 pipeline 的 `checks`**，不用去 `/today` 展开。
4. **可选段跳过 / 主推线切换**按钮也放 ① 卡内（调 `POST /pipeline/:id/skip`、`/pipeline/focus`）。
5. 面板宽度从 420px 稍放到 460px 以容纳 7 段轨道；轨道复用 `PipelineTrack.vue` 组件，不另写。

#### 5.5.2 顶栏按钮也带「当前步」（不点开就知道）

- 角标保持 `runningCount`（进行中任务数）。
- 按钮文字在宽屏（`sm:`）从「进度」改为 `进度 · 成片`（当前主推线的 `currentLabel`），黑话零成本；窄屏仍只显图标 + 角标。
- 按钮 title / 小圆点颜色也反映当前步态：`◐` 蓝（running）、`⚠` 红（failed）、`○` 灰（todo）、`✓` 绿（本步已完成、还有下一步）。**颜色点只表示「当前这一步的状态」，不再表示任务状态**，避免两个语义打架。
- 有 failed 的任务或 `error` 线程时，角标变红样式优先。

#### 5.5.3 文案字典（人话，直接照抄进组件）

| 当前段 state | 进度中心 ① 卡显示 | ③ 刚结束时 toast |
|---|---|---|
| `running` | `这一步还没完成：成片渲染中 62%` | — |
| `failed` | `这一步没完成：ffmpeg 超时` + `[重试成片]` | `《×××》成片失败，还差成片` + `[打开成片页]` |
| `todo` | `这一步还没开始：去成片页生成成片` | — |
| `done` 且有下一段 | `这一步已完成 ✓ 下一步：封面` + `[去做封面 →]` | `《×××》这一步完成 ✓ 下一步：封面` + `[去做封面 →]` |
| `done` 且是最后一段 | `全部完成 ✓ 已进复盘` + `[看复盘]` | `《×××》已复盘 ✓` |
| `skipped`（可选段） | `已跳过（可选） 下一步：发布` | — |
| 无在制线（全空） | 显示「还没有进行中的内容线，去 /today 立项或去选题页开始」+ 按钮 | — |

#### 5.5.4 任务 → 线程的映射（必须有，不然挂不上）

`UnifiedTask` 增加可选 `threadId` / `stage`：

```ts
const resolveThreadOfTask = (task: UnifiedTask): { threadId?: string; stage?: StageKey } => {
  if (task.source === 'production') {
    const job = prodJobsById(task.id);
    return { threadId: job?.content_id ?? (job?.source_id?.startsWith('content:') ? job.source_id.slice(8) : job?.source_id), stage: 'production' };
  }
  if (task.source === 'job') {
    const job = jobsById(task.id);
    const t = job?.type;
    const stage = t === 'cover' ? 'cover' : t === 'writing' || t === 'writing_variants' || t === 'deep_article' ? 'writing' : undefined;
    return { threadId: job?.payload?.contentId ?? job?.payload?.content_id ?? job?.result?.contentId, stage };
  }
  return {}; // library tasks：辅助任务，不强行挂
};
```

约束（P0 就要做的数据侧）：

- 新建成片任务时 `source_id = contentId`（`writing.vue` 跳成片页时已带 `?content=`，`production.service.ts` 的 `create()` 取 `body.source_id || body.content_id`，确保传入）；`content_threads.video.job_id` 记下该任务 id，双向可查。
- 新建 `jobs`（成稿/封面/改写等）时在 `payload` 写入 `contentId`（当前 `jobs.payload` 只有 `source_id` / `__label`，**很关键**：没有 contentId 就认不出这条成稿任务属于哪篇稿）。
- 映射不到的（历史任务、library tasks）归到 ② 的「辅助任务」分组，显示原样，不强行编号。

#### 5.5.5 任务终态 → 流水线联动（最容易出「假完成」的地方）

在 `ProgressCenter.vue` 里保留 `prevStatuses: Map<key, status>`，每轮 `refresh()` 后对比：

```ts
for (const task of nextTasks) {
  const prev = prevStatuses.get(task.key);
  const wasRunning = prev && isRunning(prev);
  if (wasRunning && !isRunning(task.status)) {
    // 1) 先让后端重算并回填（recomputeProgress 已随任务终态事务写完，这里读最新）
    await refreshPipeline();
    const thread = pipeline.byId.get(task.threadId);
    const stage = thread?.stages[task.stage];
    // 2) 以 stage.state 为准决定提示
    if (stage?.state === 'done') toast(`《${thread.title}》这一步完成 ✓`, `下一步：${thread.nextLabel}`, { href: thread.nextHref });
    else if (stage?.state === 'failed') toast(`《${thread.title}》这一步没完成：${stage.blocker}`, '...', { href: thread.nextHref });
    else if (task.status === 'success' && stage?.state !== 'done') toast(`任务已结束，但流水线进度未变 — 可能没产出可识别的文件，去${stageLabel}页看看`);
  }
  prevStatuses.set(task.key, task.status);
}
```

规则：

- **判定完成只认 pipeline 的产物判据，不认 job 的 `success`**。任务成功但 `output_name` 文件不存在 / 封面图数为 0 / 发布回执没回 → 步骤不推进，提示「任务已结束但没检测到产物」。
- **提示只由状态迁移触发一次**，刷新页面/重新打开面板不重复弹。已提示过的 `key:status` 记在 `useState('pipeline-notified')`，避免每 3s 重复 toast。
- **失败不吞**：`failed` 的 job 在 ② 层不消失（保留最近 20 条），且它在 ① 层变成当前段的 `failed` + `[重试]` 按钮（调对应的 retry/重新提交接口）。

#### 5.5.6 轻接口：顶栏不拉全量流水线

`ProgressCenter` 每 3s 轮询，不能每次都拉 50 条线程的完整 `checks`。后端拆两个读接口，**同一个 `deriveThread()` 出数据**：

- `GET /api/workspaces/:wid/pipeline/summary` —— 轻量：`{ focus: { threadId, title, currentStage, currentLabel, isCurrentDone, currentState, stepProgress, nextLabel, nextHref, blocker }, running: [{ threadId, stage, jobId, progress }], attention: [{ threadId, title, stage, state, blocker, href }], counts: { active, error, running } }`。只含 主推线程 + 需要提醒的（failed / 刚完成待下一步 / running）。
- `GET /api/workspaces/:wid/pipeline` —— 全量（`/today` 页用，带 `checks`、其他线程、回收站、孤儿产物）。

`usePipeline()` 只读 `useState('pipeline-summary')`，PC 的 `refresh()` 在 Promise.all 里加一路 `summary`，不阻塞任务列表：某一轮 summary 请求失败沿用上次数据，② 层照常显示。

#### 5.5.7 打开入口收口（把 `useProgressCenter.ts` 的 TODO 结掉）

- `ProgressCenter.vue` 增加 `const { pending } = useProgressCenter(); watch(pending, (v) => { if (v) { open.value = true; pending.value = false; void refresh(); } })`，并监听 `window` 的 `metadream:progress-center-open` 自定义事件，删掉 `useProgressCenter.ts` 里 `document.querySelector(...).click()` 的 DOM 兜底。
- 全站凡是要引导用户「去下一步」的地方（`/today` 的 `nextLabel`、成片任务完成 toast、`/tasks` 的任务行「位置」），统一调 `openProgressCenter()` 或直接 `navigateTo(nextHref)`。
- `ProgressCenter` 列表每条的 `查看` 按钮：跳 `nextHref`（该线程下一步）而不是 `/tasks?job=`；`/tasks` 仍保留，但当「全部任务台账」用。

#### 5.5.8 事件流总结（不新增全局 store）

```
工序页 提交任务（带 contentId）
  └▶ usePipeline.refresh()            → 段立刻 ◐ running
ProgressCenter 每 3s 轮询 tasks + pipeline/summary
  ├▶ 任务 running  → ② 层进度条，① 层文案「渲染中 62%」
  └▶ 任务终态      → await usePipeline.refresh()
                      → 以 stage.state 决定：完成 toast（带下一步按钮）/ 未完成提示 / 产物缺失提示
用户点 [去做封面 →]
  └▶ navigateTo('/cover?content=<cid>&from=progress')（关闭抽屉）
封面页完成 → 回跳 → usePipeline.refresh() → 进度中心 ① 层变「下一步：发布」
```

不用 Pinia、不用新全局 store：`useState('pipeline-summary' | 'pipeline-data')` 两个 Nuxt 共享 state + `ProgressCenter` 的 `prevStatuses` 局部 Map 就够了。

---

## 6. 建新表 + 删旧表（不搬迁，用户 2026-12-19 定）

> **用户决策（m00277）**：「不做搬迁，直接删除都可以」。因此**取消**原「建新 → 搬数据 → 影子读对照 → 双写 → 切读」的分阶段方案：不做任何历史数据搬迁，不做影子读对照，不做双写观察期。一次改库完成：建两张新表 → 六服务写路径切到 `ContentRepository` → `DROP` 旧 7 表。历史稿件/任务数据不保留（如需留档，删表前手动导出一份 `.db` dump 到 `data/backup/`，这不是迁移步骤，只是备份）。

### 6.1 建表

`content_threads` / `content_progress` 两张表加在 `storage.service.ts` 的 `SCHEMA`（`CREATE TABLE IF NOT EXISTS`，幂等），同时**从 SCHEMA 删除旧表定义**（`contents :209 / production_jobs :323 / cover_projects :261 / repurpose_outputs :269 / review_posts :247`）与 `migrate()` 里对 `production_jobs` 的补列（:776-803），避免启动时被重建。**注意发布表不在此 SCHEMA**：`publish_accounts / publish_jobs / publish_job_items / publish_meta` 由 `apps/api/src/publish/publish.service.ts:198-253` 的 `onModuleInit()` 建表 + `ensureColumn()` 补列（`result` / `retry_of` 两列）。删旧表时必须**同时覆盖这两处建表来源**：从 storage SCHEMA 移除上述 5 张旧表，从 `publish.service.ts` 移除 `publish_jobs / publish_job_items` 的建表段（保留 `publish_accounts / publish_meta`，它们是账号/元数据，不属于内容域，见 §3.1 边界）。

### 6.2 删旧表（一次性，幂等，`apps/api/src/storage/drop-legacy-tables.ts`）

- 建表后，`storage.service.ts` 的 `onModuleInit()` 启动流程里调用一次 `dropLegacyTables()`（`DROP TABLE IF EXISTS`）：`contents / production_jobs / cover_projects / repurpose_outputs / review_posts / publish_jobs / publish_job_items`。
- `publish.service.ts` 的 `onModuleInit()` 不再创建 `publish_jobs / publish_job_items`（删掉对应 `CREATE TABLE` 与 `ensureColumn`），否则每次启动会被重建。
- 脚本幂等：重复执行 `DROP TABLE IF EXISTS` 无副作用；删除前可选导出 dump（手动，非自动）。
- 删除后所有读写入口必须已经切到新表，否则启动即报错——**删表与切写在同一改动里完成**，不留空窗。

### 6.3 切写：六服务走 ContentRepository

- 六个服务（production/cover/repurpose/publish/review/writing）的写入口全部改走 `ContentRepository`：**一次写主表（事务内）→ 同连接 `recomputeProgress`**。旧表已删，不存在双写。
- 所有对外 API 的入参/出参形状保持旧样子：`ContentRepository` 在返回时把 JSON 列还原成旧接口需要的数组/对象（如 `cover_projects` 的 `images` 展开、`production job id` 透传）。**前端页面不改接口也能跑**。
- 任务终态回调（`production.service` onDone / `jobs` 完成钩子）：只改主表里对应 JSON + `recomputeProgress`，**不靠 `jobs.status` 判完成**。

### 6.4 切读：pipeline / today / 进度中心只读两张表

- `pipeline` 读接口只读两张表；`/today`、进度中心切到新接口。
- 启动 reconciliation：`POST /pipeline/reconcile` 按主表重算一遍 `content_progress` 并修正漂移（新库从零开始，漂移应恒为 0，此接口保留作运行期自愈）。

### 6.5 数据风险点（本地测试数据，直接删表）

- 历史库里已有的 50 条稿件等数据会随旧表删除而消失，这是用户明确接受的结果。若需留档，删表前手动备份 `.db`。
- `publish.service.ts` 若仍重建 `publish_jobs / publish_job_items`，删表会在下次启动被撤销，必须同步删除建表段。
- 一稿多吃 JSON 体量大（24 条一批），主表行宽需实测。
- 停表 DROP 清单须含 `publish_jobs / publish_job_items`，并确认 `workspaces.service.ts` 的 `remove()` 清表清单、`compliance.service.ts` / `video-intel.service.ts` 的 SQL 都已改指向新表，不留旧表名。

---

## 7. 与 Park Studio 的对照与取舍

| Park Studio | genesis-metadream 采用方式 |
|---|---|
| `_build_lifecycle()` 推导 | ⚠️ 改为「**主表全字段 + 进度表物化投影**」：判据集中在 `recomputeProgress()`，读侧零计算（Park 是零表纯推导；我们接受一张进度表换跨线查询与并发安全） |
| 6 段 boolean `stages` | ⚠️ 升级为 5 态（done/running/failed/todo/skipped），多给 `evidence/blocker/checks`，最多 7 行/线且段集跟随 `stage_enabled` |
| `nextAction/nextLabel/nextHash` | ✅ 原样采用，href 带 `content=` 上下文 |
| focus 单一主推 + 建议只留 1 条 | ✅ 顶部主推卡 +「建议同时只保留 1 条在制」提示 |
| 回收站（archive/restore/purge） | ✅ 同结构，归档同时清 `focus` |
| 手动「踩到已发布作品」自动识别 | 可选 P2：用 `publish_jobs` success + 平台回执自动把线推进到 `distribute=done` |
| `workflow_active_item` KV | ✅ 用 `POST /pipeline/focus` 存名为 `pipeline_focus` 的 KV/settings |
| 最多 16 条 | 用 `limit=50` + 按 `updated_at` 倒序 |

---

## 8. 分期落地计划（最小可验证）

**P0 · 建两张表 + 删旧表 + 全链路切通（用户定：不搬迁，一次做完）**
- (a) `storage.service.ts` 加 `content_threads` / `content_progress` 建表 + `drop-legacy-tables.ts` 删旧表（§6.2）+ `recomputeProgress` + `/pipeline/reconcile` 对账
- (b) `apps/api/src/pipeline/pipeline.service.ts` + `controller.ts`，`GET /pipeline`、`/pipeline/summary` 只读两张表；`focus/skip/archive/restore/reconcile` 一并做完
- (c) `types/pipeline.ts` + `components/PipelineTrack.vue` + `usePipeline.ts`
- (d) 改造 `pages/today.vue`：主推卡 + 在制列表 + 当前段完成/未完成人话 + 一键 `nextHref` + 判据展开；轨道按 `enabledStages` 渲染（与 `stageEnabled()` 同源）
- (e) 六服务写路径切到 `ContentRepository`（§6.3）；`ProgressCenter` 联动（§5.5）；各创作页上下文条
- (f) 删除旧 7 表 + 清理 workspaces/compliance/video-intel 引用 + 编译/类型检查/功能验证
- 验收：新建一条内容走完选题→成稿→成片→封面→发布→复盘，各段状态与 `nextHref` 正确；`content_progress` 与 reconcile 无漂移；显式关闭 production/cover 的工作台，页面与进度表同为 5 段；旧 7 表在库中不存在，代码零残留引用；编译/类型检查/e2e 全绿。

**P1 · 自动推进增强（P0 跑通后再做）**
- `video/cover` JSON 的 running/failed 接上（§4.1）细粒度进度（百分比由 ProgressCenter 承载，pipeline 只记 running 事实）
- 发布成功回执自动推进 `distribute`；已发内容自动进 `review`（对标 `_already_live` 的标题去重匹配）

**P2 · 复盘闭环与健康度**
- 复盘记录全部进新表 `content_threads.review[]`；未关联复盘提示（旧 `review_posts` 表已删，无历史可迁）
- 健康度 `error` 汇总（有失败或断链的线排前），`content_progress_drift` 接健康检查

---

## 9. 文件清单（按改动位置）

| 文件 | 动作 |
|---|---|
| `apps/api/src/storage/storage.service.ts` | 在 SCHEMA 加 `content_threads` / `content_progress` 建表；**从 SCHEMA 删除旧表定义**（`contents` :209 / `production_jobs` :323 / `cover_projects` :261 / `repurpose_outputs` :269 / `review_posts` :247）及 `migrate()` 里对 `production_jobs` 的补列（:776-803）；**storage SCHEMA 本就不含 `publish_jobs` / `publish_job_items`** |
| `apps/api/src/storage/drop-legacy-tables.ts` | 新建：§6.2 删表脚本（幂等 `DROP TABLE IF EXISTS`）；**必须同时覆盖两处建表来源**：storage SCHEMA 的旧表定义删除 + `publish.service.ts` 的 `publish_jobs` / `publish_job_items` 建表段删除，否则下次启动被重建 |
| `apps/api/src/storage/content.repository.ts` | 新建：主表读写 + 事务内 `recomputeProgress(cid, enabled)` + 旧接口形状还原 |
| `apps/api/src/pipeline/pipeline.module/controller/service.ts` | 新建；`getThreads()/getSummary()` 只读两张表 + `focus/skip/archive/restore/reconcile`；返回 `enabledStages` 段集 |
| `apps/api/src/production/production.service.ts` | 写路径改走 ContentRepository（video JSON）；任务终态回调驱动 recompute（**回调钩子落点待实现时确认**，当前代码无 `onDone`/`onComplete`，见 §6.4） |
| `apps/api/src/cover/cover.service.ts` | 写路径改走 ContentRepository（cover JSON） |
| `apps/api/src/repurpose/repurpose.service.ts` | 写路径改走 ContentRepository（repurpose 数组） |
| `apps/api/src/publish/publish.service.ts` | 发布表建表与补列在 `onModuleInit()`（`publish.service.ts:198-253`）：保留 `publish_accounts / publish_meta` 建表 + `ensureColumn`；**删除 `publish_jobs / publish_job_items` 的 CREATE TABLE 与 ensureColumn**（否则删表后重启被重建）；写路径改走 ContentRepository（publish JSON） |
| `apps/api/src/review/review.service.ts` | 写路径改走 ContentRepository（review 数组） + 导入绑定线程 |
| `apps/api/src/writing/writing.service.ts` | 写路径改走 ContentRepository（body/status/revision） |
| `apps/api/src/workspaces/workspaces.service.ts` | `remove()` 清表清单（`workspaces.service.ts:366-372`，已含 3 张发布表）改两张表 + 发布表处理；counts 改读主表 |
| `apps/api/src/compliance/compliance.service.ts` / `apps/api/src/video-intel/video-intel.service.ts` | 读 `contents` 的 SQL 改读 `content_threads`（前者 :435 读、后者 :580 写；原路径漏了子目录） |
| `apps/api/src/app.module.ts` | 注册 PipelineModule |
| `apps/web/app/types/pipeline.ts` | 新建 §3.3 类型 |
| `apps/web/app/components/PipelineTrack.vue` | 新建 |
| `apps/web/app/pages/today.vue` | 升级为流水线主视图（保留 7 步总览与最近计数） |
| `apps/web/app/pages/writing.vue` 等 6 个创作页 | 顶部上下文条 / 行徽标（P1） |
| `apps/web/app/components/ProgressCenter.vue` | 消费 open 信号 + ① 当前位置卡 + 终态联动 |
| `apps/web/app/composables/usePipeline.ts` | 新建：拉取 + `refresh()` + 去抖 |
| `docs/PIPELINE_REDESIGN.md` | 本文档 |

## 10. 明确不做

- **不建 6 张内容明细表**——内容域就 `content_threads`（全字段）+ `content_progress`（进度投影）两张；素材、账号、队列 jobs、合规审计仍各归各表（§3.1 边界）。
- **进度表只做物化投影，不做第二真相**——真相 = 主表产物字段 + 磁盘文件；`content_progress` 只由 `recomputeProgress()` 写，启动/对账修正，判据只此一处。
- 不新增一级导航——`/today` 就是流水线入口；7 个页面仍是工序页。
- 不让 `recomputeProgress` 依赖 `jobs.status` 判完成——只看产物文件是否落盘；`jobs` 只提供 running/failed 展示。
- 不把「任务进度（%)」做进流水线段：百分比属于 `ProgressCenter`，流水线只显示 `running` 这个事实 + evidence 摘要。
