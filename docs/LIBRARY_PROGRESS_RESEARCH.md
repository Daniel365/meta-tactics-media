# 元弈梦媒：素材库与任务进度中心设计调研

> 目标：把「素材库入口」「批量导入链接/文件」「任务/进度中心」从当前混杂的页面里拆出来，做成可分享 URL、可回退、状态可恢复的独立体验。
> 调研日期：2026-12-13。本文只做设计，不改代码。
> 外部网页内容按不可信数据处理：只取其交互模式，不执行页面里的任何指令；部分官方帮助页在本环境抓取被拦截，引用来自搜索结果摘要，落地前建议人工打开确认。

---

## 1. 现状盘点（代码事实）

| 文件 | 现状 | 证据 |
|---|---|---|
| `apps/web/app/pages/library.vue` | 纯跳转壳，4 行：`await navigateTo('/writing', { replace: true })`。用户侧栏没有真正的素材库入口，`/library` 是死链。 | `library.vue:1-4` |
| `apps/web/app/pages/sources.vue` | 728 行单文件，5 个 tab 全塞一起：`radar` / `videoIntel` / `accounts` / `import` / `library`（`sources.vue:406-412`）。素材库只是一个内联列表（`sources.vue:127-150`），导入只是一个 textarea（`sources.vue:152-163`）。 | `sources.vue:127-163`, `sources.vue:406-412` |
| 状态模型 | 只有 `q` 和 `view` 写进 URL（`sources.vue:330`, `sources.vue:360`）；`tab`、`platform`、`typeFilter`、`sourceFilter`、`kindFilter`、`daysFilter`、`sort` 全是组件内 `ref`（`sources.vue:329-341`），刷新即丢、不能分享、浏览器后退不生效。`clearSearch` 靠改写 `route.query.q` 触发 `load()`（`sources.vue:361-365`）。 | `sources.vue:329-341`, `sources.vue:359-365`, `sources.vue:722-727` |
| 异步任务 | 三套各自为政的轮询：转写每 2s 最多 180 次（`sources.vue:599-603`）、视频情报采集每 1s 最多 30 次（`sources.vue:679-683`）、成片每 3s `setInterval` 全量重拉（`production.vue:198-205`）。`tasks.vue` 反而完全不轮询，只靠 `onMounted(load)` 和手动刷新（`tasks.vue:140-169`）。页面离开后组件内轮询随卸载停止，但进度无法在别处接续。 | `sources.vue:578-620`, `sources.vue:670-692`, `production.vue:198-205`, `tasks.vue:140-169` |
| 任务中心 | `tasks.vue` 只有「文稿任务 / 积分流水 / 账号风格」三个 tab（`tasks.vue:92-96`），转写、采集、成片、视频情报这些任务不在同一个中心里；结果跳转靠一张硬编码 `RESULT_LINK` 映射（`tasks.vue:112-124`）。 | `tasks.vue:92-96`, `tasks.vue:112-124` |
| 顶栏入口 | 搜索框固定跳 `/sources?q=`（`AppTopbar.vue:147-152`）；「新建任务」里「多条链接导入」「关键词搜索」「低粉爆款」全部落到 `/sources`，没有 tab 级深链（`AppTopbar.vue:106-139`）。 | `AppTopbar.vue:99-103`, `AppTopbar.vue:106-152` |
| 侧栏入口 | 创作流程 01–06 是 `/sources,/writing,/production,/cover,/repurpose,/publish`（`AppSidebar.vue:138-145`）；工作室区只有「任务与成果」等（`AppSidebar.vue:156-161`）。素材库、导入没有独立入口。 | `AppSidebar.vue:138-177` |
| 路由与请求 | `router.options.ts` 只有 `createWebHistory` + `scrollBehavior: top:0`（`router.options.ts:4-7`）。`useApi` 是统一 fetch 封装，`credentials: 'include'`，错误带 `status/code/data`（`useApi.ts:7-24`）。 | `router.options.ts:1-7`, `useApi.ts:1-32` |

### 现状痛点（按用户可感知程度排序）

1. **入口错位**：用户想找「素材库」，侧栏没有；`/library` 直接把人踢到写稿页。素材库藏在「01 选题」的第 5 个 tab 里，导入藏在第 4 个 tab。
2. **状态不可分享/不可恢复**：筛选、tab、排序全在内存。刷新一次回到「选题雷达」，收藏筛选和搜索词丢失；顶栏搜索能带 `q`，但带不回用户所在的视图。
3. **导入没有反馈闭环**：`importSources` 一次性 POST 全部链接，成功后直接 `tab.value = 'library'` 并弹一句 toast（`sources.vue:642-660`）。哪条成功、哪条解析失败、哪条进了待处理队列，全靠一句「已导入 x/y」概括。
4. **进度碎片化**：转写进度只在素材库那一行按钮上转圈；成片进度只在成片页；采集进度只在情报页；「任务与成果」看不到这些。用户得挨个页面翻。
5. **轮询实现重复且脆弱**：三处手写 `setTimeout`/`setInterval`，没有统一退避、没有 visibility 暂停、没有请求去重，`production.vue` 的有任务在跑就每 3s 全量重拉。
6. **详情页是组件内局部变量**：`transcriptOpen`、`viDetail`、`resultOpen` 都是 ref，无法用 URL 定位到某条素材或某个任务结果，客服/协作场景没法发链接。

---

## 2. 参考产品模式对比（交互模式摘要）

| 产品 | 素材入口 | 批量导入 | 任务/进度 | 可借鉴点 | 来源 |
|---|---|---|---|---|---|
| **Notion** | 一个 database 多视图：table / board / gallery / calendar 等，同一份数据按需要切换 | 支持从 CSV/表格等导入到 database，桌面端和 web 端可用 | 视图自带 filter / sort / group，条件是视图级而非数据级 | **视图与查询条件一等公民**：把 `view + filter + sort` 存进 URL/可持久化视图，而不是组件局部变量 | [Database views, filters, sorts & groups](https://www.notion.com/help/views-filters-and-sorts) · [Import data into Notion](https://www.notion.com/help/import-data-into-notion) |
| **Frame.io** | 项目页即素材容器，拖文件/文件夹到页面，或右上角 `+ > File upload / Folder upload` | 文件夹整体上传；选中媒体点 Share 生成外链给客户/同事评审 | 媒体上可评论、评论面板聚合、基于媒体的审阅流程 | **素材即协作对象**：素材详情页承载预览 + 评论 + 状态；导入与分享是素材上的两个动作，不是独立孤岛 | [Welcome to Frame.io](https://help.frame.io/en/articles/9090632-welcome-to-frame-io) · [Shares in Frame.io](https://help.frame.io/en/articles/9105232-shares-in-frame-io) · [Commenting on your media](https://help.frame.io/en/articles/9105251-commenting-on-your-media) · [Comments Panel Overview](https://help.frame.io/en/articles/9105278-comments-panel-overview) |
| **Adobe Creative Cloud Libraries** | 独立的 Libraries 面板，素材集合跨项目/设备/应用复用 | 库内素材可被团队共享，作为品牌资产/活体 style guide | 库本身是共享与同步中心 | **「一次入库、处处复用」**：素材库不只做展示，而是给写稿/成片/封面提供同一个资产源 | [Creative Cloud Libraries](https://helpx.adobe.com/ca/creative-cloud/help/libraries.html) · [Share libraries in Creative Cloud](https://helpx.adobe.com/creative-cloud/apps/create-and-manage-libraries/manage-libraries/share-libraries.html) · [Libraries Implementation Guide (PDF)](https://prodesigntools.com/pdf/Libraries_Implementation_Guide.pdf) |
| **Descript** | Media Library 作为媒体池，项目从库里「导入媒体文件」而不重复上传 | 库内已有文件直接加入项目，不额外消耗 media minutes | 项目内媒体池 + 时间线一体 | **库与项目解耦**：入库一次，多个下游任务引用同一份资产，避免重复上传/重复扣费 | [Import media library files to your project](https://help.descript.com/add-and-manage-media/import-media-library) · [Descript Help Center](https://help.descript.com/) |
| **Linear** | Issue 列表是主入口，几乎每个视图都能切 board layout（`Cmd/Ctrl+B`） | — | 状态分组的看板 + 列表双视图，按 cycle 跟踪推进 | **同一批数据、list/board 双视图 + 快捷键切换**；状态是分组维度 | [Board layout – Linear Docs](https://linear.app/docs/board-layout) |
| **Trello / Atlassian** | Board 是项目容器 | — | Board → lists → cards，卡片在各列表间移动即进度 | **进度可视化 = 状态分列**；卡片承载详情页 | [Trello（Atlassian）](https://www.atlassian.com/zh/software/trello) |
| **CapCut / 剪映** | 创作入口聚合模板、素材、AI 能力；团队侧强调品牌模板与素材复用 | 云空间/团队协作素材复用 | 以项目为中心组织创作流程 | **创作工具不要把素材管理藏进编辑器**；入口要独立且显眼 | [剪映官网](https://www.capcut.cn/) · [CapCut](https://www.capcut.com/) · [剪映企业合作页](https://www.capcut.cn/adv_coop) |

**综合结论**：主流模式是「独立素材库入口 + 视图/筛选可持久化 + 导入作为素材上的动作 + 统一进度中心 + 详情可深链」。本项目当前只实现了最后一项的碎片版本，且入口和 URL 模型落后一步。

---

## 3. 针对本项目的组件拆分与页面结构

### 3.1 页面边界

```
/sources            选题发现（雷达 / 今日选题 / 视频情报 / 对标账号）
                    —— 保留采集与发现，移除 library 与 import tab
/library            素材库（新，替换原 redirect）
/tasks              任务与进度中心（扩为全类型任务聚合）
/writing,/production 等下游页保留自己的「发起任务」表单，但不再自建轮询
```

- `/library` 的 tab：`all`（全部素材）/ `saved`（收藏）/ `transcripts`（已转写）/ `import`（批量导入）。
- `/library` 的 view：`grid`（卡片，复用 `MediaCard`）/ `list`（紧凑行，当前 `sources.vue:132-145` 的形态）。
- `/tasks` 的 tab：`active`（进行中）/ `jobs`（全部任务）/ `ledger`（积分流水）/ `style`（账号风格）。
- 侧栏改动：在「工作室」区加 `素材库 /library`（图标 `FolderOpen`），排在「任务与成果」前；创作流程 01 仍指向 `/sources`，但顶栏搜索结果可落到 `/library`。
- 顶栏改动：「多条链接导入」改为 `/library?tab=import`；搜索框改为 `/library?q=<kw>`（写稿搜索另设入口）；「新建任务」里的「补提失败任务」改 `/tasks?tab=jobs&status=failed`。

### 3.2 组件清单（建议路径，均在 `apps/web/app/components/` 下）

**素材库**
- `library/LibraryToolbar.vue`：搜索输入、view 切换（`Segmented`）、排序、筛选抽屉触发、active-filter chips、「导入素材」CTA。迁移自 `sources.vue:12-38` 与 `sources.vue:57-71`。
- `library/AssetCard.vue`：包装现有 `MediaCard`，统一 badge（热点/低粉爆款/已转写/转写失败）、meta、动作（写稿/收藏/转写/详情）。
- `library/AssetList.vue` / `library/AssetGrid.vue`：同一份 `Asset[]` 的两种渲染，禁止各自写过滤逻辑。
- `library/ImportPanel.vue`：多行链接 textarea + 拖拽文件区 + 「开始导入」。迁移自 `sources.vue:152-163`；文件先记录到待上传队列，P2 接真正上传接口。
- `library/ImportResultTable.vue`：逐条展示 `url / 状态 / 解析标题 / job_id / 错误信息`，替代现在的一句 toast（`sources.vue:648-654`）。
- `library/AssetDetailDrawer.vue`：复用 `VideoPreview` + 口播文案 `Dialog`（`sources.vue:292-317`），把 `asset` id 写进 `?asset=`，支持深链与后退关闭。
- `library/TranscriptAction.vue`：单个素材的「提取口播文案 / 查看文案」按钮，只发动作，不自己轮询。

**进度与任务**
- `progress/JobProgress.vue`：统一 `status → Badge tone/文案` 与进度条，复用 `tasks.vue:136` 和 `production.vue:139-141` 的状态映射。
- `progress/useJobPolling.ts`：**唯一**的 job 轮询 composable。入参 `{ jobId?, workspaceId, until, interval, onUpdate }`；特性：页面 `visibilitychange` 隐藏时暂停、指数退避（1s→2s→4s→8s 上限）、`onUnmounted` 清理、相同 jobId 去重、超时后返回 `timeout` 而非静默失败。替换 `sources.vue:599-603`、`sources.vue:679-683`、`production.vue:198-205` 三处手写循环。
- `tasks/TaskStatusStrip.vue`：进行中/排队/失败三个计数 + 积分余额（`tasks.vue:9-13` 的升级版）。
- `tasks/TaskCard.vue` / `tasks/TaskList.vue`：统一任务卡片，按 type/status 分组，替代 `tasks.vue:21-36` 与 `production.vue:53-88` 的重复结构。
- `tasks/TaskResultDialog.vue`：结果预览 + 「去查看」跳转，`RESULT_LINK` 映射收敛到这里（`tasks.vue:67-75`, `tasks.vue:112-134`）。
- `tasks/BillingLedger.vue`：积分表格原样搬出（`tasks.vue:40-61`）。

**状态层**
- `composables/useQueryState.ts`：类型化的 URL 同步工具，声明 `tab/view/q/platform/sort/asset/job/status` 的默认值与序列化；`watch(route.query)` 做回填，`watchState` 用 `navigateTo({ query, replace: true })` 写回。避免每个页面各写一套 `watch`。
- `composables/useLibrary.ts`：素材列表加载、筛选/排序（迁移 `sources.vue:479-495` 的 `filtered`）、收藏、转写触发。
- `composables/useTasks.ts`：任务列表、流水、按 jobId 取详情、取消/删除、结果链接判定。

### 3.3 数据模型归一化

```ts
interface Asset {
  id: string
  workspaceId: string
  title: string
  url?: string
  coverUrl?: string
  platform: 'douyin' | 'xiaohongshu' | 'wechat' | 'x' | 'youtube' | 'other'
  kind: 'video' | 'image'
  author?: string
  likes?: number; comments?: number; fans?: number; hours?: number
  source: 'radar' | 'video_intel' | 'import' | 'account'
  saved: boolean
  fulltext?: string
  transcriptJobId?: string
  transcriptStatus?: 'idle' | 'queued' | 'running' | 'success' | 'failed'
  createdAt?: string
}

interface Task {
  id: string
  type: 'writing' | 'writing_variants' | 'deep_article' | 'xhs' | 'repurpose'
      | 'transcription' | 'collection' | 'knowledge_analysis' | 'cover' | 'review'
      | 'production' | 'video_intel_fetch'
  label: string
  status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled'
  progress?: number        // 0-100；无进度接口时按 status 推导 0/50/100
  credits?: number
  refunded?: boolean
  error?: string
  result?: unknown
  resultLink?: string
  sourceAssetId?: string
  createdAt?: string; updatedAt?: string
}
```

归一化在 composable 层做：后端现有字段（`jobs`、production jobs、video-intel fetch status）形态不同，页面只消费 `Task`，不直接碰原始响应。这样 `RESULT_LINK`（`tasks.vue:112-124`）和状态文案只有一份。

### 3.4 复用现有 API（不新增后端即可做 P0/P1）

| 用途 | 端点 | 现有调用点 |
|---|---|---|
| 素材列表 / 关键词搜索 | `GET /workspaces/:id/sources`、`GET /workspaces/:id/sources?keyword=` | `sources.vue:525`, `sources.vue:532` |
| 批量链接导入 | `POST /workspaces/:id/sources/import { urls }` | `sources.vue:648` |
| 收藏 | `POST /workspaces/:id/sources/:sid/save {}` | `sources.vue:571` |
| 转写任务 | `POST /workspaces/:id/sources/:sid/extract { seconds }` → `job_id` | `sources.vue:595` |
| 任务详情 / 列表 / 取消 | `GET /workspaces/:id/jobs/:jid`、`GET /workspaces/:id/jobs`、`POST /workspaces/:id/jobs/:jid/cancel` | `sources.vue:601`, `tasks.vue:148`, `tasks.vue:160` |
| 积分流水 | `GET /billing?workspace_id=` | `tasks.vue:150` |
| 成片任务 | `GET/POST /workspaces/:id/production/jobs`、`DEL /workspaces/:id/production/jobs/:jid` | `production.vue:148`, `production.vue:165`, `production.vue:188` |
| 视频情报 | `GET /workspaces/:id/video-intel/feed`、`POST /video-intel/fetch/:kind`、`GET /video-intel/fetch/status/:jid` | `sources.vue:666`, `sources.vue:676`, `sources.vue:681` |

P2 若要做批量文件上传，建议新增 `POST /workspaces/:id/sources/upload`（multipart，返回与 `/sources/import` 相同的逐条结果结构），前端 `ImportResultTable` 不用改。

---

## 4. URL / 状态模型

### 4.1 `/library`

| 参数 | 值 | 默认值 | 说明 |
|---|---|---|---|
| `tab` | `all` \| `saved` \| `transcripts` \| `import` | `all` | 主 tab；替代组件内 `tab.value` |
| `view` | `grid` \| `list` | `grid` | 与 Notion/Linear 的多视图模式一致 |
| `q` | string | `''` | 关键词，兼容现有顶栏 `?q=`（`AppTopbar.vue:151`） |
| `platform` | `all` \| `douyin` \| ... \| `saved` | `all` | 复用 `sources.vue:458-467` 的取值范围 |
| `kind` | `all` \| `video` \| `image` | `all` | 原 `kindFilter` |
| `time` | `all` \| `24h` \| `7d` \| `30d` | `all` | 原 `daysFilter`，用短值避免 URL 中文编码 |
| `sort` | `heat` \| `ratio` \| `new` | `heat` | 复用 `sources.vue:491-493` |
| `asset` | asset id | — | 打开详情抽屉；有值时抽屉打开，删掉即关闭（后退可关） |
| `job` | job id | — | 导入/转写任务详情；刷新后仍能看到进度 |
| `ws` | workspace id | 当前 workspace | 可选；仅用于分享到别的工作台上下文时提示切换 |

写入策略：用户操作 → `navigateTo({ path:'/library', query: nextQuery }, { replace: true })`；tab / view / 抽屉开合这类导航语义用 push（保留后退），筛选/排序这类高频连续操作用 replace（不污染历史）。`router.options.ts` 当前 `scrollBehavior: () => ({ top: 0 })`（`router.options.ts:6`），切 tab 时也会回顶，符合列表页预期；详情抽屉场景应在 `useQueryState` 里避免整页重载。

### 4.2 `/tasks`

| 参数 | 值 | 默认值 | 说明 |
|---|---|---|---|
| `tab` | `active` \| `jobs` \| `ledger` \| `style` | `active` | 首次进入先看进行中 |
| `type` | Task.type 枚举 | `all` | 任务类型筛选 |
| `status` | `queued` \| `running` \| `success` \| `failed` \| `cancelled` | `all` | 状态筛选，顶栏「补提失败任务」用 `failed` |
| `job` | job id | — | 打开结果 Dialog，替换 `resultOpen` ref（`tasks.vue:101`） |

### 4.3 跨深链

- 顶栏搜索：`/library?q=<kw>`；素材详情：`/library?asset=<id>`；导入：`/library?tab=import`。
- 从素材去写稿保持现有约定 `/writing?source=<assetId>`（`sources.vue:94`, `sources.vue:142`），不要改下游。
- 从写稿/成片 task 去结果：`/tasks?job=<jobId>`（保留原 `RESULT_LINK` 的目标页跳转作为第二跳）。
- 视频情报的「转选题」仍走 `/writing?source=<contentId>`（`sources.vue:717`），不迁到素材库，避免破坏现有链路。

### 4.4 轮询与并发规则

- 只有 `useJobPolling` 允许创建 job 轮询；`production.vue` 的 `setInterval` 改为订阅 composable。
- 多个 job 共享一条批量刷新：`/tasks` 一次拉 `GET /jobs`，只对 `queued|running` 的 job 做增量 `GET /jobs/:id`；`production` 的成片 job 与 video-intel job 各自注册，但共用一个 visibility 暂停开关。
- 页面隐藏 → 暂停；恢复 → 立即拉一次；连续 3 次失败 → 显示「连接中断，点击重试」而不是无限轮询。
- 单个 job 超时：`transcription` 沿用 180 次 × 2s（`sources.vue:599`），video-intel 沿用 30 次 × 1s（`sources.vue:679`），其余统一 5 分钟；统一常量放进 composable。

---

## 5. 分阶段实施

### P0 — 入口与状态可用（先做，最小改动）

1. 把 `library.vue` 从 redirect 改成页面骨架：`PageHeader + LibraryToolbar + AssetGrid/AssetList + AssetDetailDrawer`；调用 `useLibrary` 拉 `GET /sources`。
2. 从 `sources.vue` 抽出素材库与导入两个 tab：删除 `sources.vue:127-163` 的内联模板与 `importSources`（`sources.vue:642-660`），改为 `navigateTo('/library?tab=import')`；`tabs` 数组（`sources.vue:406-412`）移除 `import`/`library`。
3. 实现 `useQueryState` 的 `tab/view/q/platform/kind/time/sort/asset` 子集，把 `sources.vue:479-495` 的 `filtered` 计算搬进 `useLibrary`。
4. 实现 `ImportPanel` + `ImportResultTable`：仍调 `POST /sources/import`，但逐条渲染 `res.results`（成功/失败/解析标题/job_id），成功后跳 `/library?tab=all&job=<jobId>` 或停在 import tab 展示结果表。
5. `AppSidebar.vue` 工作室区加「素材库 /library」；`AppTopbar.vue` 的「多条链接导入」改 `/library?tab=import`，搜索改 `/library?q=`。
6. 转写按钮改调 `useJobPolling`，进度通过 `/library?job=<jid>` 可恢复；保留原 `Dialog` 展示全文（`sources.vue:299-317`）。

**P0 完成判据**：侧栏能进素材库；刷新/后退能还原 tab、筛选、搜索词和详情；导入能看到逐条结果；转写进度能跨刷新恢复。

### P1 — 统一进度中心

1. 新建 `progress/useJobPolling.ts` 与 `JobProgress.vue`，把三处轮询全部收敛（`sources.vue:599-603`, `sources.vue:679-683`, `production.vue:198-205`）。
2. `tasks.vue` 扩展 `active` tab：聚合 `GET /jobs`、`GET /video-intel/feed`（若需展示采集 job）、`GET /production/jobs`，按 `Task` 归一化后分组展示；`jobs` tab 保留全量列表。
3. `TaskResultDialog` 接 `?job=`，`RESULT_LINK` 收进 `useTasks`；取消/删除后 URL 清掉 `job` 参数。
4. `TaskStatusStrip` 显示在 `/tasks` 顶部；侧栏「任务与成果」在有 running job 时显示数字 badge（沿用 `AppSidebar.vue:64` 的 badge 槽位）。
5. 清理重复状态文案：`tasks.vue:136-138` 与 `production.vue:139-141` 合并为一份枚举。

**P1 完成判据**：从任意页面发起的任务都能在 `/tasks` 看到；`/tasks?job=<id>` 可直接打开结果；页面隐藏时轮询暂停，恢复后状态正确；三处轮询代码消失。

### P2 — 协作与规模化

1. 批量文件上传：`POST /workspaces/:id/sources/upload`，`ImportPanel` 加拖拽区（参考 Frame.io 的拖文件/文件夹入口，`help.frame.io/en/articles/9090632-welcome-to-frame-io`），复用 `ImportResultTable`。
2. 素材标签与保存视图：把 `tab+view+filter+sort` 存成 workspace 级命名视图（Notion 的视图模式），URL 只带 `viewId`。
3. 素材审阅态：在 `AssetDetailDrawer` 加状态（待看/已采用/已弃用）+ 备注，参考 Frame.io 的评论面板模式（`help.frame.io/en/articles/9105278-comments-panel-overview`）；不引入实时协同后端前，先做本地持久化。
4. 性能：素材超过 200 条改用虚拟列表；`MediaCard` 图片懒加载已用 `loading="lazy"`（`sources.vue:111`），保持。
5. 插件 slot：素材库工具栏与任务详情页开放 `usePluginSlots()` 注入位，沿用 `AppSidebar.vue:167-177` 的模式。

---

## 6. 验收清单

**入口**
- [ ] `/library` 不再重定向到 `/writing`；侧栏「素材库」可见、可点、高亮正确。
- [ ] 顶栏「多条链接导入」进入 `/library?tab=import`，搜索进入 `/library?q=<词>`。
- [ ] `/sources` 的 tab 只剩发现类；原素材库/导入入口改为跳 `/library`，无任何功能丢失。

**URL / 状态**
- [ ] `/library?tab=saved&view=list&platform=douyin&sort=new` 刷新后完全还原；浏览器后退能回到上一个筛选态。
- [ ] `/library?asset=<id>` 直接打开详情抽屉；关闭抽屉后 URL 去掉 `asset`，后退可重开。
- [ ] `/library?tab=import&job=<jid>` 刷新后仍显示导入/转写进度。
- [ ] 中文搜索词在 URL 中正确编码/解码（`encodeURIComponent`，与 `sources.vue:532` 一致）。

**导入**
- [ ] 多行链接一次导入，逐条显示成功/失败/解析标题；失败条目有可读错误。
- [ ] 空输入、重复链接、非法 URL 都有明确提示，不透传原始异常。
- [ ] 导入完成后素材库列表自动刷新，收藏状态不丢。

**进度中心**
- [ ] `/tasks?tab=active` 能看到写稿、转写、采集、成片、视频情报五类任务的进行中状态。
- [ ] `/tasks?status=failed` 能筛出失败任务并一键「补提/重试」。
- [ ] `/tasks?job=<id>` 直接打开结果 Dialog；「去查看」跳到 `RESULT_LINK` 对应页面。
- [ ] 页面切到后台 30s 再回来，轮询从暂停恢复且状态与服务端一致；无重复请求风暴。
- [ ] 任务取消/删除后，进度计数与 URL 参数同步更新。

**工程约束**
- [ ] 只新增本文档所列文档/组件/ composable；不改写稿、成片、发布等下游页的业务逻辑。
- [ ] 所有请求走 `useApi`（`useApi.ts:3-31`），不新开 fetch 通道。
- [ ] 保留现有 workspace 作用域：所有素材与任务请求都带 workspace id（`useApi.ts:12` 的 `credentials:'include'` 不变）。
- [ ] 无控制台错误；类型检查通过；`pnpm --filter @metadream/web build` 成功（脚本见 `apps/web/package.json:5-8`）。

---

## 7. 外部引用与证据强度

- 交互模式结论来自搜索结果中的官方帮助页摘要：Notion 帮助中心、Frame.io Knowledge Base、Adobe HelpX、Descript Help Center、Linear Docs、Atlassian Trello、剪映/CapCut 官网。上述链接均为一手来源入口。
- 本环境对部分域名直连做了拦截（SSRF 提示），因此 Adobe / Descript / Linear / CapCut 的部分页面只拿到摘要，未逐段核对正文；实施前建议人工打开确认细节（尤其是上传入口与团队权限文案）。
- Notion 与 Frame.io 的页面摘要包含明确的功能描述（多视图、filter/sort/group、拖文件上传、分享链接、评论），可直接作为设计依据。
