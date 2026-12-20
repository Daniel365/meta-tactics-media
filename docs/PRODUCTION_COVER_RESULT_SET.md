# 成片 / 封面「结果集」与统一流水线的关系处理方案

> 状态：P0/P1 主路径已落地（2026-12-20），P2 待按需。
> 触发问题（用户 2026-12-20）：「成片，封面 你看下，都有个结果集，这个你看下怎么处理的好，现在这个结果集其实跟我当前的流水线是没有关系的，你思考看看，写个文档」
> 落地验证：`node e2e/pipeline-contract.mjs` 全部断言通过（含第 16 组结果集契约用例）。
> 相关文档：`docs/PIPELINE_REDESIGN.md`（两张表 + 进度投影的总体设计）。

---

## 1. 结论先行

「成片任务」和「封面结果」两个列表，现在拉的是**整个工作台的全部历史产物**，不是当前内容线（`?content=` / 主推线）的产物。这是改造遗留的两套读法：

- 流水线已经收口成 `content_threads`（一条内容线）+ `content_progress`（进度投影），顶栏 `PipelineContextBar` 已经能锁定「当前内容」。
- 但成片页、封面页右侧的结果区仍走 `listProductionJobs()` / `listCovers()`，读的是全工作台扫描，**不筛线、不返回所属线**。

**推荐做法（一句话）**：结果集从「工作台任务流水」改成「**当前线的产物区**」——有当前线就只显示这条线的产物（含多次尝试）；没有当前线就进「未挂线」分组态，每条标明来源线并允许一键设为当前线。同时把 `video` / `cover` 两个单槽 JSON 升级为「当前生效 + `runs[]` 尝试历史」，让结果集和流水线判据同源（都读 `content_threads` + 磁盘文件），重跑不再覆盖掉旧结果。

---

## 2. 现状拆解（代码事实）

### 2.1 前端：结果集不看当前线

| 页面 | 结果区 | 读的接口 | 是否用 `?content=` 过滤 |
|---|---|---|---|
| `apps/web/app/pages/production.vue:97` `Panel title="成片任务"` | `jobs`（最多 100 条） | `GET /workspaces/:id/production/jobs`（`production.vue:376`） | 否。`?content=` 只用于左侧预填（`prefillFromRoute()`）和提交时回传 `content_id` |
| `apps/web/app/pages/cover.vue:116` `section aria-label="封面结果"` | `covers`（扁平图片，最多约 30 个项目） | `GET /workspaces/:id/video-covers`（`cover.vue:325`） | 否。`fromContentId` 只用于「带入正文」和提交时 `content_id`（`cover.vue:418`） |

具体后果：

1. 带 `?content=A` 从流水线进成片页，右侧仍平铺显示 B、C、D 线的成片，用户会误以为 A 线已经有成片 / 已经完成。
2. 「删除」按钮删的是别的线的成片；「一键发布」把别的线的成片挂上 A 线的上下文（`openPublish(job)` 用 job.id，虽然后端按 id 解析，但语义错位）。
3. 从封面页进，右侧显示全工作台封面；早期占位图混在其中，占位提示文案和当前线无关。
4. 无当前线时没有任何「这些产物属于哪条线」的信息，无法回到对应线。

### 2.2 后端：列表扫描全表，且不返回所属线

- `apps/api/src/content/content.repository.ts:281` `listProductionJobs(workspaceId, limit=100)`：遍历 `listThreads()` 的 **所有线**，取每线 `video` JSON，按 `created_at` 倒序，取 `limit`。
- `apps/api/src/content/content.repository.ts:390` `listCovers(workspaceId, limit=30)`：同样扫描所有线，取 `cover.images` 扁平展开成图片列表，输出字段有 `project_id`，**没有 `content_id` / `thread_id`**。
- `apps/api/src/production/production.service.ts:218` `list()` 直接 `serialize()`，返回字段里只有 `source_id`，没有 `content_id`（`production.service.ts:242`）。
- `apps/api/src/cover/cover.service.ts:66` `list()` 只返回图片行，没有挂线字段。

### 2.3 根因：挂线规则与单槽 JSON 的副作用

挂线入口 `content.repository.ts:321` `insertProductionJob()` / `:399` `insertCover()` 都走：

```ts
const threadId = this.ensureThread(row.workspace_id, { sourceId, threadId: row.id, title: ... });
```

`ensureThread()`（`content.repository.ts:173`）的查找顺序：

1. `threadId`（= job id）已存在 → 复用它；
2. `sourceId` 命中某条线的 `id` 或 `source_id` → 挂到那条线；
3. 都没有 → **以 job id 新建一条线**。

这带来三个数据事实：

- **挂了线的**：`video` JSON 写进线 A 的 `video` 列（`patchThread` → `writeJson`），每次覆盖整格。同一条线第二次生成成片，上一次的 job 记录就消失了（文件还在磁盘，列表读不到）。
- **没挂线的**：每个独立生成的成片/封面都会自建一条线（id = job id）。`/today` 在制列表里因此多出「只有成片没有稿」的孤儿线，污染主推 focus（`pipeline.service.ts:234` `pickFocus`）。
- **封面 / 成片现在各只有一个槽**：`content_threads.video`、`content_threads.cover` 是单对象 JSON；封面一次生成多比例是 `images[]`，但再生成一次整个 cover 对象被替换。`calcProduction()` 里虽然写了 `v.last_failed?.output_name` 的回退分支（`content.repository.ts:839`），**写侧从来没有写入 `last_failed`**（全仓库 grep 仅此一处），所以「重跑失败不降级」目前是死分支。

### 2.4 本地库抽样（`apps/api/data/app.db`，19 条线）

- 有 `video` 或 `cover` 产物的线只有 3 条：
  - 1 条 `video.id === thread.id`（独立成片建出来的线）；
  - 2 条 `video.id !== thread.id`（挂在稿子上）；
  - 1 条 `cover.id !== thread.id`（挂在稿子上）。
- 其余 16 条线产物为空 → 说明结果集里大多数条目其实是别处的线，或者结果集列出的就是这 3 条而当前线不是它们。
- `content_progress` 中 production done 11 条、cover done 9 条，但主表只有 3 条线带产物 → 存在历史漂移，文档不动手，只记一笔：上线前跑一次 `POST /pipeline/reconcile`。

---

## 3. 目标定义

### 3.1 三条原则

1. **结果集必须属于当前线**：页面带了 `?content=`（或站内已有主推线且用户明确在看它）时，结果区只显示这条线的产物；别的线的产物一条都不出现。
2. **结果集是流水线的下钻，不是第二套列表**：结果区与 `/today`、`PipelineContextBar` 用同一个归属真相（`content_threads` 的 `video`/`cover` + 磁盘文件），不再自己扫全表排序。
3. **独立创作是合法入口，但不该伪装成别人的结果**：从成片/封面页直接生成、没带内容线时，产物属于它自己新建的线，并明确标注「独立成片线」；用户可以在结果区把它设为当前线，继续走后续环节。

### 3.2 术语

- **线（thread）**：`content_threads` 一行，一条内容从选题到复盘的全流程。
- **当前线**：`route.query.content`，缺省回落到 `pipeline.focusThreadId`（与 `PipelineContextBar.vue:36-44` 的选择逻辑一致）。
- **产物（artifact）**：线里某阶段的生成结果。成片 = 一次生成任务；封面 = 一次生成的若干比例图。
- **运行（run）**：同一段的一次尝试，含状态、参数、产物、错误。一条线可以有多 run。

---

## 4. 推荐方案：当前线产物区 + runs 历史

### 4.1 数据模型小改（不改两张表结构）

沿用 `content_threads` 的两个 JSON 列，在对象里加 `runs[]`，**只追加不重排**；顶层字段保持「当前生效」语义，兼容现有判据与旧接口：

```jsonc
// content_threads.video
{
  "id": "当前生效/最新任务 id",
  "status": "success|running|queued|failed",
  "output_name": "xxx.mp4",
  "srt_name": "xxx.srt",
  "progress": 100,
  "error": "",
  "source_id": "content thread id 或空",
  "content_id": "content thread id 或空",
  "created_at": "…",
  "updated_at": "…",
  "runs": [
    { "id": "…", "status": "success", "output_name": "a.mp4", "srt_name": "a.srt",
      "ratio": "9:16", "resolution": "720p", "model": "…", "voice": "…",
      "title": "…", "error": "", "created_at": "…", "updated_at": "…", "duration": 0 }
  ]
}

// content_threads.cover
{
  "id": "当前生效封面项目 id",
  "status": "success|running|queued|failed",
  "images": [ /* 当前生效的一次生成的图片 */ ],
  "created_at": "…",
  "runs": [
    { "id": "…", "status": "success|failed|running", "title": "…", "ratio": "3:4",
      "images": [ { "index": 0, "ratio": "3:4", "file": "cover_xxx.png", "title": "…", "caption": "…", "placeholder": false } ],
      "error": "", "created_at": "…" }
  ]
}
```

- **当前生效规则**：顶层 = 最近一次 `success` 的 run（无 success 时取最新一次）。`calcProduction()` / `calcCover()` 改读 `runs` 找最近 `success` 且文件存在的那一条；对已有单槽数据，读时惰性把顶层对象补成 `runs: [顶层]`，无需回填脚本。
- **重跑失败不降级**：判据扫 `runs`，有任一 `success` 且文件存在即 `done`；最新一次 failed 仅作为 `stale`/warning 附注（替代现在没人写的 `last_failed`）。
- **覆盖上限**：每线每段 `runs` 最多保留 20 条（超出丢最旧），防止 JSON 列膨胀；成片文件名带 job id，不会撞名。

> 为什么不再建「产物表」：`PIPELINE_REDESIGN.md` §3.1 已定内容域就两张表，产物是线的一部分；`runs` 数组是「当前生效 + 明细」的既有约定（`repurpose` / `review` 已是数组）。如果后续需要跨线查「最近 50 条成片」，再加只读视图/冗余表也不迟。

### 4.2 后端接口

**原则**：筛选与归属由后端返回，前端不靠猜。

1. 列表接口加可选 `content_id`（或 `thread_id`）过滤，旧调用不带参数时行为不变（兼容进度中心、账号弹窗、copilot）：
   - `GET /workspaces/:id/production/jobs?content_id=<tid>` → 只返回该线的 `video.runs`（含进行中/失败），每条带 `content_id`。
   - `GET /workspaces/:id/video-covers?content_id=<tid>` → 只返回该线的 `cover.runs` 展开图，每条带 `content_id`、`run_id`、`index`。
2. 输出补归属字段：
   - `production.service.ts` `serialize()` 增 `content_id`（该 video 所在 thread 的 id）；
   - `cover.service.ts` `list()` 每条增 `content_id`、`run_id`、`project_id`，`threadTitle` 可选。
3. 新增对流水线友好的统一读口（P1）：
   ```
   GET /workspaces/:id/contents/:cid/artifacts?stage=production|cover
   → { threadId, stage, current: Run | null, runs: Run[] }
   ```
   与 `GET /pipeline` 的派生逻辑共用同一个函数，前端结果区只认这一个口，不再自己合并。
4. 写入侧：
   - `insertProductionJob()`：`ensureThread` 后，把 `video` 顶层设为本次任务，同时 `runs` push 一条（同 id 覆盖）；`content_id` 字段写实际 threadId。
   - `insertCover()` / `updateCover()`：同理维护 `cover.runs`（queued → running → success/failed 就地更新当前 run，不新增）。
   - 删除某个 run：只从 `runs` 删该条并删磁盘文件；若删的是顶层生效 run，重算顶层为最近 success；整段无 run → 清空对象（`video='{}'` / `cover='{}'`），进度回落 `todo`。
5. `calcProduction` / `calcCover` 改扫 `runs`（兼容旧顶层），并删掉死分支 `last_failed`。
6. 独立生成的归属可见：新线 `title` = 成片/封面标题；`source_origin` 保持 `manual`，`/pipeline` 派生时对「无 body 且 video 有值」的线可给 `evidence: '成片起步'`。不禁止独立建线，但不让它在 `/today` 冒充有稿件的线（P2 可在 `ThreadItem` 加 `origin: 'video'|'cover'|'writing'`）。

### 4.3 前端交互

#### 成片页 `production.vue`

```
右侧 Panel
  ├─ 有 ?content=（或用户点了设为当前线）→ 标题「这条线的成片」
  │    数据：/production/jobs?content_id=<tid>
  │    空态：「这条线还没有成片。左侧填稿或从成稿页带入后生成。」
  │    有数据：最新一条展开（视频、下载、一键发布），其余折叠为历史列表（状态、时间、下载、删除）
  ├─ 无内容线 → 标题「未挂线的成片」
  │    数据：全部 runs，每条带来源线徽标（线标题 / 「独立成片」）
  │    操作：「设为当前线」（写 focus + 跳 /production?content=<tid>&from=result）
  └─ 表单提交后：若表单是带 content 的，新任务立即出现在「这条线的成片」顶部（乐观插入已是现有行为，保留）
```

- 任务卡上「删除」只删当前 run；删到当前线最后一条时，空态出现，`PipelineContextBar` 的成片段立刻回 `○ todo`（`usePipeline.refresh()` 在删除成功后调用一次，现有 `reload()` 外补一次 `refresh()`）。
- 「一键发布」保留在成功产物卡上，产物属于哪条线由 `content_id` 带着走，不再靠 `job.id` 猜。
- 左侧表单不改；`?content=` 的预填逻辑保留。若从 `/today` 点「成片」段进入，左侧应自动带入该线的 `script`/`body`（现在只按 `content` 取正文，成片口播稿 `script` 优先——顺手修正：`detail.script || detail.body`）。

#### 封面页 `cover.vue`

```
右侧 section 标题「封面结果」→「这条线的封面」（有 content 时）
  ├─ 有 content：只显示该线 cover.runs，按 run 分组（一次生成的多比例图放一起）；
  │    每组头：生成时间、比例、模型、状态；成功组可下载/预览；失败组显示错误可重试
  ├─ 无 content：显示全部 run，按来源线分组并标注线标题；每组一个「设为当前线」
  └─ 早期占位记录（placeholder）不再混进当前线结果，只出现在「未挂线」分组末尾或折叠区
```

- 现有 `covers` 是扁平图片列表，一次生成的 2 张 3:4 图会被拆成两条 article；改成按 `run_id` 分组后，结果区从「图列表」变成「生成批次列表」。
- 提交成功后的刷新带上 `content_id` 过滤，不再 `GET /video-covers` 全量。

#### 无当前线时的公共规则

- `PipelineContextBar` 在无 `?content=` 时会回落到主推线并显示标题；为避免「顶栏显示 A 线、结果区却显示全部」，结果区在无 `?content=` 时标题明确写「未挂线产物」，并给一条提示：「正在查看全部未挂线产物 · 去流水线选一条 ←」。不强制把主推线当当前线。
- 所有入口（`/today` 段、`ProgressCenter` 下一步、从成稿页带 `?content=`）都已有 `?content=`，覆盖率最高；仅用户从侧栏直接点「成片 / 封面」时落到未挂线态。

### 4.4 删除 / 重跑 / 发布的边界

| 动作 | 行为 |
|---|---|
| 同线重跑成片 | 新 run 入列，旧 success 保留；进度仍 done（取最近 success）；若最新失败，UI 在历史列表标红，不降级 |
| 同线重跑封面 | 新 run 入列；`cover.images` 指向新 run 的图；旧图仍在 `runs`，可切换为当前（P1 再加「设为当前封面」） |
| 删除某条 run | 删文件 + 从 runs 移除；若删的是当前生效，回落到最近 success；无 run 则清空该阶段 |
| 删除独立成片线的唯一 run | 该线剩空壳：P0 直接软删该线（`removeThread`），避免 `/today` 留孤儿；已发布过的线不删线只清产物 |
| 一键发布 | 以 run id 为源；只允许 `status=success` 且有文件的 run；发布单挂到同一 `content_id` |
| 关闭 stage | `cover` / `production` 关闭时结果区照常可按线看，但 `/today` 不展示该段；不改变结果区数据所有权 |

---

## 5. 分期

### P0 · 止血（只改读路径，半天级）

1. 后端 `listProductionJobs` / `listCovers` 支持 `content_id` 过滤；`production.serialize()` 补 `content_id`，`cover.list()` 补 `content_id`（封面必须连带 project→thread 映射）。
2. 前端成片页：有 `?content=` 时用过滤接口，标题改「这条线的成片」，空态文案改；无 `?content=` 时保留全量但加「未挂线产物」提示。
3. 前端封面页：同上，空态改「这条线还没有封面」。
4. `PipelineContextBar`：核对 `thread` 选择优先级与结果区一致（`?content=` → 主推线）。
5. 验收：带 `?content=` 进两页，只看到该线产物；无 `?content=` 看到全部且文案不误导。

### P1 · runs 历史 + 判据同源（一天级）

1. `video.runs` / `cover.runs` 写入（`insertProductionJob`、`patchProductionJob`、`insertCover`、`updateCover`）。
2. `calcProduction` / `calcCover` 改扫 runs；删 `last_failed` 死分支；`last_failed` 语义由 runs 里最新 failed + 已有 success 取代。
3. 新接口 `GET /contents/:cid/artifacts`；前端结果区只读它。
4. 删除按 run 粒度；重跑不覆盖旧结果。
5. 验收：同线连续生成 2 次成片，结果区可见 2 条且最新生效；第 2 次失败时第 1 次仍为 done 并附 warning；删第 2 条后回落正确。

### P2 · 归线与清理（按需）

1. 独立产物的「设为当前线」「并入已有线」；`/today` 对成片起步线加来源标识。
2. 一次性脚本：把「独立成片线」按标题/来源与已有稿线人工合并（或标记归档），跑 `reconcile` 清零漂移。
3. 结果区多版本对比（封面选为当前、成片重新渲染参数对比）。

---

## 6. 验收清单（落地后）

- [x] `/production?content=<tid>` 只出现 `<tid>` 的成片任务：`GET /production/jobs?content_id=<tid>`，`serialize()` 带 `content_id`；空态文案按线切换。
- [x] `/cover?content=<tid>` 只出现 `<tid>` 的封面批次：`GET /video-covers?content_id=<tid>`，`cover.service.list()` 每条带 `run_id` / `content_id` / `status` / `error`；`coverRuns` 按 `run_id` 分组。
- [x] 无 `?content=` 时两页标题改为「未挂线成片 / 未挂线封面」并显示提示条（`data-result-scope`）；全量列表每条带 `content_id` 供前端标来源线。
- [x] 同线生成两次：`video.runs` / `cover.runs` 最多 20 条，新→旧；`expandVideoRuns` / `expandCoverRuns` 读时展开，旧数据（无 runs）按单条处理。
- [x] 重跑失败：`calcProduction` / `calcCover` 扫 runs，历史有 success 且文件在 → `done+stale`，不降级；`blocker` 附最近错误。
- [x] 删除最新 run：`removeProductionJob` 删当前生效顶层时回落到最近 success（无则最近一条），无记录清空；删历史 run 不动顶层。
- [x] 旧数据单槽 JSON 兼容；`e2e/pipeline-contract.mjs` 第 16 组覆盖：按线隔离、runs 历史展开、失败不降级、删历史 run；`node e2e/pipeline-contract.mjs` 通过。
- [ ] 独立生成产物「设为当前线」/「并入已有线」、`/today` 来源标识、一次性归线脚本（P2，未做）。
- [ ] 失败 run 的「UI 显式重试按钮」与「设为当前封面」切换（P1 可选增强，未做）。

### 6.1 落地对照（文件级）

- `apps/api/src/content/content.repository.ts`：`listProductionJobs(ws, limit, contentId?)`、`expandVideoRuns`/`runAsJob`/`withVideoRun`、`getProductionJob`/`pickVideoJob` 支持 runs 命中、`removeProductionJob` 回落；`listCovers(ws, limit, contentId?)`、`expandCoverRuns`、`insertCover`/`updateCover` 维护 `runs`；`calcProduction`/`calcCover` 扫 runs + `done+stale`；`coverHasRealImage`/`fileExistsIn`。
- `apps/api/src/production/production.controller.ts`：`GET jobs` 接 `content_id` / `thread_id`；`production.service.ts`：`list(ws, contentId?)`，`serialize` 增 `content_id`。
- `apps/api/src/cover/cover.controller.ts`：`GET video-covers` 接 `content_id` / `thread_id`；`cover.service.ts`：`list(ws, origin?, contentId?)`。
- `apps/web/app/pages/production.vue`：`reload()` 带 `?content_id=`；标题/空态按 `sourceQuery.content` 切换；`prefillFromRoute` 取 `detail.script || detail.body`；移除页内重复 `PipelineContextBar`。
- `apps/web/app/pages/cover.vue`：`loadCovers()` 带 `?content_id=`；`watch(activeContentId)` 重拉；`coverRuns` 按 `run_id` 分组；移除页内重复 `PipelineContextBar`。
- `e2e/pipeline-contract.mjs`：第 16 组结果集用例（成片/封面按线隔离、runs 历史展开、失败不降级 `done+stale`、删除历史 run 不动其他）。

### 6.2 已知边界 / 后续

- 全工作台列表（不带 `content_id`）继续保留给进度中心、账号弹窗、发布候选等全局场景；创作页默认已带线。
- 无 `?content=` 时结果区显示「未挂线」全量，暂未做「设为当前线」按钮（P2）。
- `cover.images` 顶层仍表示当前生效批次；历史批次只在 `cover.runs` 中查看，切换为当前封面尚未提供入口（P1 可选）。
- 每线每段 `runs` 上限 20 条，超出截断最旧；旧产物文件不会自动清理，删除 run 才删对应文件。

---

## 7. 明确不做

- 不新建第三张「产物表」或「任务表」——`runs` 放在两张表既有 JSON 列里；`jobs` 队列表仍只管异步队列。
- 不把全工作台列表删掉——保留给进度中心 `/tasks` 等全局场景，只是不再当作创作页的结果集默认视图。
- 不改「一条线只有一个 video 槽、一个 cover 槽」的顶层语义——只追加 `runs` 明细，兼容现有旧接口和判据。
- 不在 P0 做跨线合并、自动归线、版本对比——先把「当前线优先」读路径收紧。
