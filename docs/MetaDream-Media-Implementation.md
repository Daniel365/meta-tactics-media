# 元弈梦媒 MetaDream 自媒体工作台全平台公共数据采集与 AI 接入实现方案

**调研日期：2026-12-12**  
**目标项目：`/Applications/MyMedia/project/media-work/metadream-media`**  
**文档用途：实现设计与分阶段开发依据**

## 方案摘要

你的目标是做一个自托管的“全平台公共数据采集层”，能力形态接近 TikHub 的统一接口，但数据后端由自己维护。建议新建独立的 Python `metadream-collector` 服务，由现有 NestJS API 调用。Collector 负责定时抓取和即时抓取抖音、小红书、视频号、微信公众号、YouTube 的公开内容，包含热点榜、关键词搜索、账号主页与作品、作品详情、公开互动和周期指标。平台官方 API 可用时优先使用官方 API，公开网页没有稳定 API 时使用隔离的 Playwright/HTTP Connector，个人 OAuth 或本机登录只作为增强能力。

采集能力按“平台 + 连接器 + 能力”注册。五个平台共享统一的数据模型、任务、去重和指标快照，但每个平台可以只实现自己真实可用的能力。Collector 通过定时调度器持续刷新公共数据，并保留原始响应、解析版本和采集时间，平台页面变化时只需更新对应 Connector。

AI 单独建立 Provider 路由，覆盖同机 Ollama、本地 Codex Agent 和用户自带 API Key。密钥只在保存时从前端提交到服务端，服务端加密保存，页面之后只读回掩码和连接状态。现有 Vue `Input` 组件足以构造密钥输入表单，后续可把稳定的连接设置流程封装成可复用 npm 包。

- 新起 `metadream-collector` 独立代码库，现项目保留业务工作区、素材库、积分和 UI。
- 不依赖 TikHub 付费聚合 API。可以借鉴 TikHub 的资源命名、分页和统一响应设计，真正的采集由自己的 Connector 和定时任务完成。
- 先实现公共数据采集主链路，再叠加 OAuth、账号后台数据、用户本机 Connector 和文件导入。
- 当前演示数据、推算互动数和假成功状态改为显式标识。失败时返回可见错误，不回退插入种子素材。

## 你要做的“全平台”具体范围

这里的“全平台”定义为公共数据采集，不要求每个平台都登录同一个个人账号。用户在工作台输入关键词、平台、账号或榜单任务后，Collector 可以在没有用户账号授权的情况下抓取公开可见的数据，并把结果统一写入素材库。账号 OAuth、创作者中心和后台报表属于第二层增强能力。

“全平台覆盖”指五个平台都具备可调度、可观测、可扩展的公共数据 Connector，不表示每天遍历全站所有内容。实际运行以热点榜、关键词订阅、跟踪账号、待刷新详情和增量游标作为采集入口，系统按价值和时间窗口决定抓取范围。这样既能覆盖抖音、小红书、视频号、微信公众号和 YouTube，又能控制浏览器并发、带宽和存储增长。

### 统一公共能力

| 能力 | 说明 | 结果字段 |
| --- | --- | --- |
| `trend.hot` | 平台热榜、推荐榜或公开趋势页 | 排名、标题、作品 ID、作者、热度原值、采集时间 |
| `content.search` | 关键词、话题、时间和排序搜索 | 搜索词、结果页游标、作品元数据、来源 URL |
| `content.detail` | 作品或文章详情解析 | 标题、正文/描述、媒体 URL、作者、发布时间、公开指标 |
| `media.resolve` | 解析视频、图片、封面、音频或字幕资源 | 资源类型、清晰度、格式、有效期、原始 URL |
| `media.download` | 将明确选择的资源下载到对象存储 | 对象键、MIME、字节数、校验和、过期时间 |
| `author.profile` | 公开账号主页 | 平台账号 ID、昵称、简介、粉丝展示值、主页 URL |
| `author.works` | 公开账号作品列表 | 作品 ID、发布时间、标题、封面、公开指标、分页游标 |
| `content.comments` | 公开评论或热评 | 评论文本、评论作者、点赞展示值、发布时间、排序来源 |
| `content.metrics` | 作品指标周期刷新 | 播放/阅读、点赞、评论、收藏、分享等原值，缺失为 `null` |
| `content.by_url` | 用户提交单条链接解析 | 规范化 URL、平台 ID、详情、解析告警 |

### 三层采集策略

1. **官方公共 API**。YouTube Data API、平台公开接口和开放榜单优先使用，配额、分页和错误码可观测。
2. **公开网页 Connector**。针对没有公开搜索 API 的平台，用 Python `httpx` 获取公开接口或 HTML，用 Playwright 处理需要 JavaScript、签名参数或滚动分页的页面。只读取公开页面，Cookie/登录态单独存放在本机浏览器 Profile。
3. **用户增强 Connector**。OAuth、创作者后台报表、本机 MCP 和用户导入用于补充公开页面拿不到的字段，不改变公共采集主链路。

网页 Connector 不是一次性脚本。每个平台都要有请求录制 fixture、DOM/JSON 解析器、分页恢复、频率限制、响应版本、失败截图和健康检查。平台变更时只升级一个 Connector，不能把选择器散落在业务 API 中。

### 无头浏览器运行时

无头浏览器作为公共网页采集的正式运行时。使用 Python Playwright Async API 驱动 Chromium，浏览器以 `headless=true` 运行在独立 worker 容器，任务页面由 `BrowserContext` 隔离。匿名公共任务使用 Collector 自有的只读 Profile；登录后任务使用 workspace 专属 Profile，两者不能共用 Cookie。每个平台使用独立 Profile、Cookie 容器、时区和视口，任务结束关闭页面，异常时保存截图、页面 URL、HTML、网络请求摘要和追踪文件。

解析优先读取页面产生的 JSON/API 响应，其次读取 `__INITIAL_STATE__`、`__NEXT_DATA__` 等内嵌状态，最后才使用 DOM 选择器。这样平台换皮肤时通常仍可复用网络响应解析器。播放器封面、图片和视频文件按需下载，采集列表时不下载完整视频，避免把 Playwright 变成高带宽的视频下载器。

浏览器运行时需要具备以下能力：

- `BrowserPool` 按平台维护可复用 context，限制每台机器的 Playwright 并发和内存；浏览器崩溃由 worker supervisor 重启。
- `CrawlSession` 记录导航、滚动、点击“加载更多”、游标和时间窗，支持断点续采与幂等重放。
- `NetworkRecorder` 在授权样本环境中保存脱敏响应 fixture，默认只存接口模式、字段摘要和对象存储引用。
- `ChallengeDetector` 识别验证码、登录墙、风控页、空白渲染和接口频控，任务进入 `needs_user_action` 或按退避策略重试，错误页不能被解析成空列表。
- `LocalLoginBridge` 在用户本机弹出有头浏览器完成扫码或登录，只把加密后的 `storage_state` 留在本机或指定 Profile 存储中，不上传 Cookie 明文到公共云。
- `ReleaseCanary` 每天用固定样本跑五个平台的只读契约测试，解析器连续失败时暂停该能力并告警，不拖垮整个 Collector。

无头浏览器适合搜索页、作品详情和公开评论等 JavaScript 渲染场景。热点榜、账号作品列表等可以复用稳定 HTTP 请求的任务仍走 `httpx`，减少浏览器资源消耗。两种 transport 共用同一个平台 Connector、规范化模型和任务状态。

### 运行边界

Collector 只读取平台允许当前会话访问的页面或 API，不自动绕过验证码、短信验证、扫码确认和账号权限。遇到挑战页时保存证据并让用户完成本机登录，随后由用户主动恢复任务。如果某平台即使读取公开页面也要求登录，管理员可以配置平台允许的专用运行 Profile；该 Profile 与用户账号隔离，不能默认拿一个个人账号承载全部租户和账号数据。每个平台保留独立限速、每日页数、并发和退避配置，页面被删除、设为私密或账号撤回授权后停止刷新并按保留策略处理历史数据。

Cookie、Authorization、OAuth token 和 API Key 统一进入密钥存储，日志、任务 DTO、前端响应和错误追踪只显示引用与掩码。原始页面与截图设置保留期，运营者可从工作台删除素材和对应归档。跨平台聚合使用平台允许保留的公开字段，YouTube 等有特殊保留或衍生指标限制的数据遵守各自政策。

## 公共数据采集服务的推荐实现

选择 Python 是为了复用 Playwright、httpx、BeautifulSoup/lxml、pydantic、APScheduler/ARQ 等采集和异步任务生态。服务拆成四个进程角色，开发时可以先合并为一个 Docker Compose 服务。

- `collector-api` 使用 FastAPI，提供能力目录、即时采集、任务状态、账号/关键词订阅和原始响应查询。
- `collector-scheduler` 使用 APScheduler 或 Celery Beat，按订阅规则生成采集任务，例如热点每 10 分钟、关键词每 30 分钟、账号作品每 2 小时、指标回刷每天 1 次。
- `collector-worker` 使用 Redis Streams/ARQ 或 Celery 执行 HTTP、Playwright 和解析任务，支持租约、重试和并发上限。
- `collector-storage` 使用 PostgreSQL 保存规范化数据，使用 MinIO/S3 或本地对象目录保存原始响应、截图和媒体引用。单机开发可用 SQLite WAL + Redis，正式部署再迁移 PostgreSQL。

### 定时采集与订阅

定时系统围绕“订阅源”生成任务，避免每次刷新都从零开始。用户或管理员可以创建关键词、平台热点、作者账号、文章栏目和 URL 监控订阅，每个订阅保存平台、能力、过滤条件、抓取频率、时间窗、最大页数、优先级、下次运行时间和最近游标。

| 任务 | 默认频率 | 增量依据 | 说明 |
| --- | --- | --- | --- |
| 平台热点榜 | 10 至 30 分钟 | 榜单名次与作品 ID | 高频轻量任务，结果按采集时间形成快照 |
| 关键词搜索 | 30 至 60 分钟 | 搜索条件 + 发布时间 + 游标 | 只拉取最近未见过内容，热门旧内容按详情回刷 |
| 跟踪账号作品 | 1 至 2 小时 | 作者 ID + 发布游标 | 对账号主页和作品列表分别做健康检查 |
| 作品详情与指标 | 6 或 24 小时 | 下一刷新时间 | 按内容热度、用户关注和作品年龄分配优先级 |
| 评论/热评 | 按需或 6 至 24 小时 | 作品 ID + 评论游标 | 默认抓取可见热评，完整评论另列高成本任务 |
| 媒体下载 | 按需 | 内容 ID + 选中资产 | 默认不执行，单独配置存储配额 |
| URL 解析 | 创建后立即 | 规范化 URL | 用户交互任务进入高优先级队列 |
| 历史回填 | 手动 | 时间窗 + 账号/关键词 | 低优先级，限制页数和每日配额 |

任务按 `interactive`、`scheduled`、`backfill` 三级优先级进入队列，同级任务使用公平轮转，避免某一个大账号长时间占满浏览器 worker。调度器使用 `next_run_at + status` 条件更新领取订阅，任务完成后写回游标和成功时间。失败采用带抖动的指数退避，连续失败达到阈值后暂停订阅并把 `connector_health` 设为降级。

每条 `collection_subscription` 保存 `tenant_id`、`workspace_id`、`platform`、`capability`、`query_json`、`schedule_cron`、`time_window`、`max_pages`、`priority`、`cursor_json`、`next_run_at`。每个 `collection_job` 保存订阅引用、能力快照、connector 版本、浏览器 transport、租约、进度、统计数据和失败码。任务可以被取消，已结束任务不能被迟到的 worker 覆写。

Collector 默认同一平台共享限速器，不同平台使用独立队列。单机配置先用 1 个 HTTP worker 和 1 个 Playwright worker，确认目标机器内存后按平台增加并发。每个浏览器并发通常按 500 MB 至 1.5 GB 预留，图片采用懒加载，视频只保存 URL 与必要缩略图。

推荐目录如下：

```text
metadream-collector/
  app/
    api/             # FastAPI 路由
    connectors/      # douyin/xhs/wechat_channels/wechat_official/youtube
    browser/         # Playwright profile、网络录制、反爬错误归类
    scheduler/       # 周期计划、订阅展开、租约
    workers/         # 抓取、解析、规范化、指标回刷
    models/          # Pydantic DTO、SQLAlchemy/SQLModel
    storage/         # PostgreSQL、对象存储、原始快照
    policies/        # 频控、数据保留、删除和平台配置
  fixtures/          # 每个平台的公开响应与页面样本
  migrations/
  docker-compose.yml
```

推荐技术栈如下，优先选择成熟、可替换的实现，避免一开始自研调度器和浏览器管理框架。

| 层 | 建议 | 责任 |
| --- | --- | --- |
| API | FastAPI + Pydantic v2 | 能力、资源、任务、订阅和内部回调 |
| HTTP | httpx + tenacity | 公开接口、重试、超时、限流分类 |
| Browser | Playwright Python + Chromium | 动态页面、公开搜索、滚动分页、网络响应采集 |
| Parse | lxml/BeautifulSoup + JSONPath/Selectors | HTML、内嵌 JSON 和接口响应解析 |
| Queue | Redis + ARQ | 异步任务、延迟重试、租约与并发控制 |
| Database | PostgreSQL + SQLAlchemy + Alembic | 去重、内容、指标、订阅、任务和审计 |
| Archive | MinIO/S3 或本地对象目录 | 原始响应、HTML、截图和 Playwright trace |
| Observe | structlog + Prometheus + Sentry/OpenTelemetry | 结构化日志、指标、错误追踪和任务链路 |

单机示范部署可以用 `api + scheduler + http-worker + browser-worker + postgres + redis + minio` 七个容器。开发时也可把 API 和 worker 临时放在一个进程里。生产环境将浏览器 worker 与数据库、API 隔离，限制 CPU、内存和并发。初始建议使用 4 核以上、8 GB 以上内存，只启动 1 个 Chromium worker，完成基准测试后再逐步扩展。

全平台公共采集的主流程如下。

```mermaid
flowchart LR
    UI[Nuxt 工作台] --> API[MetaDream API]
    API --> CAPI[Python Collector API]
    CAPI --> Q[Redis/ARQ 持久队列]
    S[Scheduler 周期任务] --> Q
    Q --> W[采集 Worker]
    W --> D[抖音公共 Connector]
    W --> X[小红书公共 Connector]
    W --> V[视频号公共 Connector]
    W --> WX[公众号公共 Connector]
    W --> Y[YouTube 官方 Connector]
    W --> R[原始响应与截图]
    W --> N[规范化内容与指标快照]
    N --> CDB[(Collector PostgreSQL)]
    CDB --> API
    API --> DB[(MetaDream 业务库)]
    A[本机 Agent Bridge] --> API
    A --> L[Ollama/Codex/MCP]
```

公共采集与用户授权数据必须在 `data_class` 中分开。公共数据允许跨平台做工作台检索和热点分析，授权数据保存 `authorized_subject` 和授权过期时间。YouTube 等平台的政策要求另行保留、刷新和删除，不能因为统一模型而忽略来源限制。

## 项目现状与需要修正的接缝

调研依据为目标项目当前工作树。项目使用 pnpm workspace，前端为 Nuxt 4 / Vue 3，后端为 NestJS 11，后端数据层使用 `node:sqlite`。API 默认以 `/api` 暴露，前端通过 `useApi.ts` 调用。仓库内已有 `video-intel`、`sources`、`review`、`writing`、`tasks`、`billing`、`settings` 等模块，以及自有 `Input`、`Select`、`Dialog`、`Button` 等 UI 组件。

当前采集代码存在多条路径。`video-intel` 在 Apify、上游代理和种子数据之间回退，热榜适配器由固定关键词拼接，视频数据结构偏向抖音字段。`sources` 在读数据时可能联网、加入种子项，并把点赞数用于推算评论和收藏。部分页面提交的 `platforms` 是平台字符串数组，报价路径却使用数量型参数。前端在取得 `job_id` 或轮询异常后可能显示成功。

改造时先建立来源标记与实际采集结果语义。建议来源类型统一为 `official_api`、`public_web`、`third_party_aggregator`、`user_import`、`user_submitted_url`、`local_connector`、`legacy_unverified`、`demo`。线上默认隐藏 `demo`。历史数据无法证实来源时标注 `legacy_unverified`，不要把旧记录伪装成新实采结果。

### 本项目的首批映射

| 当前模块 | 接入后的职责 | 主要改动 |
| --- | --- | --- |
| `apps/api/src/video-intel` | 兼容业务 API 与采集服务门面 | 保留当前 URL，按能力委托 collector，视频记录不再要求 `aweme_id`，加入 `platform + external_id` |
| `apps/api/src/sources` | 素材导入、统一列表、报价和采集任务入口 | 统一平台 ID、完整 DTO、可用能力报价、区分真实、导入和旧数据 |
| `apps/api/src/tasks` | 持久化任务与事件状态 | 队列可重启恢复，任务取消使用状态条件更新，退款使用唯一账本流水 |
| `apps/api/src/storage` | 数据迁移和新来源模型 | 加增量 migration、历史 ID 映射、素材和观测指标拆分 |
| `apps/api/src/common/ai.service.ts` | 保持现有业务调用门面 | 引入 `AiRouter`，按 workspace、用户、任务选 Provider，错误不得返回空串后静默套模板 |
| `apps/api/src/workspaces`、`settings.vue` | 工作区 AI 连接设置 | 将目前回显式模型设置改为真实的连接状态、模型选择、测试、替换、撤销 |
| `apps/web/app/pages/sources.vue` | 采集和导入 UI | 统一 quote / submit 参数，任务终态轮询，未支持平台显示导入入口 |
| `apps/web/app/composables/useApi.ts` | 当前前端 API 客户端 | 增加安全的请求头与幂等键支持，避免前端传工作区 ID 造成越权 |

现有 PRD 中的积分可继续作为工作台内部计费基准。报价必须按 connector 返回的真实能力生成，未支持的平台不收费。免费额度、积分抵扣和外部 API 配额应分开记录。当前项目还有任务退款事务嵌套、演示工作区和默认身份等实现问题，正式接入前须把身份、工作区成员授权、扣费、任务创建和退款边界一起校正。

## 平台接入矩阵

“公开内容发现”指用户不需要先授权账号即可检索其他创作者的内容。“账号自有数据”仅表示被授权或用户自己拥有的账号。下表是实施目标，尚未用五个平台的真实账号逐项验证端点、字段和稳定性。能力会受应用主体、平台审核、帐号类型和接口权限影响，connector 必须在运行时上报实际状态。

| 平台 | 首批目标能力 | 公开内容发现 | 账号自有数据 / 复盘 | 首批落地方式 |
| --- | --- | --- | --- | --- |
| 抖音 | 公共网页 Connector 覆盖热点、关键词、账号主页、作品列表、详情和公开评论；官方 API 作为稳定补充 | 公共网页抓取为主，热点/搜索/详情/账号作品分开实现 | OAuth/CLI 仅补充登录后字段和自有账号数据 | Python HTTP + Playwright、请求 fixture、定时任务、URL 解析 |
| 小红书 | 公共搜索页、笔记详情、公开用户页和可见互动的网页 Connector；官方开放平台作为账号增强 | 公开搜索和页面解析，分页和登录态按运行时探测 | 本机 MCP/OAuth/导入补充后台字段 | Playwright 隔离 Profile、页面响应解析、URL 解析、定时任务 |
| 视频号 | 公开分享页、搜索入口和可访问详情的 Connector；后台报表作为增强导入 | 公共页面能访问的搜索、详情和作者信息，字段按样本确认 | 视频号助手真实导出、业务 API 或本机浏览器补充 | Playwright/HTTP、公开 URL、导入映射、失败截图 |
| 微信公众号 | 公开文章 URL、搜索结果页、文章详情和作者信息；自有号 API 补充发布记录与统计 | 公开搜索依赖可访问的搜索入口和文章 URL，不把自有号 API 当全网搜索 | 自有号发布记录、文章统计和后台数据作为增强 | HTTP/HTML、URL 解析、搜索入口 Connector、公众号凭证同步 |
| YouTube | 官方 Data API v3 覆盖公开搜索、视频详情、频道作品、评论和有限榜单 | `search.list`、频道 uploads、`mostPopular` 等公开能力 | OAuth 与 Analytics 补充自有频道和授权数据 | API Key/OAuth、配额桶、分页缓存、定时指标刷新 |

### 抖音

抖音是首个按“全平台公共采集”实现的 Connector。任务类型至少包括 `hot`、`keyword`、`account`、`url`、`detail` 和 `comments`。Worker 先用 HTTP 连接器读取公开接口或页面响应，遇到签名、动态渲染或分页异常时切换 Playwright。每次采集保存请求模式、页面响应摘要、解析器版本、游标和失败截图，避免把某一个页面选择器写死在业务层。

抖音官方开放平台和官方 CLI 只作为增强数据源。官方 API 的搜索、热点和账号权限按应用当前获批 scope 运行，不能影响公共网页采集任务。CLI 读取的是用户授权后的个人范围，连接器命名为 `douyin_local_cli`，不把它当成全站搜索接口。发布、评论、点赞等写操作不纳入公共采集服务。

### 小红书

小红书公共 Connector 以搜索页、笔记详情页、用户主页和公开互动为主。使用 Playwright 的隔离 Profile 保存页面登录状态，优先解析网络响应和内嵌 JSON，DOM 选择器只作最后 fallback。搜索、详情和账号作品必须分别实现并分别做健康检查。官方开放平台的 OAuth scope 不能推导出全站笔记搜索，官方数据与网页采集结果在 `source_type` 中分开。

GitHub 上的 `xpzouying/xiaohongshu-mcp` 可作为本机只读 Connector PoC。README 显示它提供搜索、笔记详情和用户信息等工具，仓库标注 Apache-2.0。接入时只允许读工具，登录状态保留在本机，不把 Cookie 上传到公共云。

### 视频号

视频号是五个平台中最需要做运行时探测的 Connector。首期实现公开视频分享页、可访问搜索入口、视频详情和作者信息，保存真实 URL、页面截图和解析字段。后台报表、视频号助手和登录后运营数据通过独立的浏览器导入 Connector 接入，必须先用真实账号拿到样本再固定字段映射。公共采集接口返回 `capability_status`，页面或接口不可访问时是 `unavailable`，不返回演示数据。

导入记录保存原始文件名、导入人、导入时间、报告覆盖区间、字段映射版本和校验结果。重复导入需幂等。指标未知时保留 `null`，不得用点赞数等字段估算播放量、评论数或完播率。

### 微信公众号

公众号公共 Connector 负责文章 URL、公开文章详情、作者名称、发布时间、封面和正文抽取。搜索能力通过可访问的搜索入口或用户提供的文章 URL 建立，不把公众号自有号管理 API 当作全网搜索接口。自有公众号的 `freepublish/batchget`、文章详情和统计作为另一个授权 Connector，内容列表、详情和统计拆开实现。

凭证属于 workspace 或授权账号配置，AppSecret 仅在后端加密。同步时使用分页、限速、断点游标，公共文章与授权文章保留不同 `data_class`。删除或撤销授权后按连接记录清理凭据并停止后续任务。

### YouTube

YouTube 使用官方 Data API v3 实现公共采集。`search.list` 支持关键词、时间、排序、频道和类型过滤，结果再由 `videos.list`、`channels.list`、`playlistItems.list` 和 `commentThreads.list` 补充。`videos.list(chart=mostPopular)` 是有限类别榜单能力，任务名用 `category_rank`，不叫全站热搜。

截至 2026 年 12 月 12 日，Google 文档显示 `search.list` 和 `videos.insert` 具有独立的每日默认 100 次配额，其他 Data API 端点默认合计 10,000 units/日，翻页也会消耗配额。Collector 要把配额桶做成租约和指标，遇到配额耗尽时延迟任务，不把错误转成空结果。页面展示以 Google Cloud Console 实际配额为准，业务报价不能写死默认值。

YouTube API 数据需实现定期刷新、授权复核和删除流程。未授权 API 数据只能临时保存最多 30 个自然日。已授权统计数据可以按政策长期保留，但需每 30 天确认授权仍有效且内容未删除。其他已授权 API 数据最多保存 30 个自然日，到期后刷新或删除。收到用户删除请求后，按政策时限清理相关数据。API 数据不得跨不同 YouTube 内容所有者合并，也不得用 API 数据计算新的衍生指标或综合评分。因此不能把 YouTube API 指标混入跨创作者排行榜、跨平台表现分或推荐分。

## 自建与 TikHub 的取舍

TikHub 的主要价值不只是调用代码，而是持续维护的端点、上游账号/代理、响应规范和故障处理。自建方案可以避免按量付费、掌握数据和订阅关系，但必须承担 Connector 维护、浏览器资源、登录态、频控、页面变更和平台政策复核。因此“做得更好”的落点应是数据所有权、定时订阅、来源追踪、插件扩展和错误可观测性，不能承诺零维护地无限量抓取。

| 维度 | 直接用 TikHub | 自建 Collector |
| --- | --- | --- |
| 首次上线 | 快，购买 Key 后即可调用 | 需要先搭 API、队列、浏览器和五个 Connector |
| 长期成本 | 按调用或套餐持续付费 | 机器、带宽、存储和维护人力 |
| 数据控制 | 依赖供应商字段、限流和保留政策 | 原始响应、规范数据、删除和保留策略自己掌握 |
| 扩展方式 | 受供应商端点覆盖影响 | Connector、调度、字段和工作流可按业务扩展 |
| 主要风险 | 供应商价格、稳定性和停服 | 平台页面变化、登录态、风控与运维复杂度 |
| 推荐用途 | 过渡期验证需求、补齐极难端点 | 长期工作台主链路，尤其是订阅和定时采集 |

第一阶段可以保留一个 `tikhub` Connector 作为对照或应急供应商，但业务模型不依赖它。TikHub 返回与自建 Connector 返回进入相同的规范化模型，并分别标记为 `third_party_aggregator` 与 `public_web`/`official_api`，切换数据源不需要修改工作台业务逻辑。只要自建能力和稳定性达到验收线，就关闭该 Connector，避免双份数据和重复计费。

## 开源项目与成品借鉴

| 项目 | 能解决什么 | 建议怎么用 | 许可与边界 |
| --- | --- | --- | --- |
| [TikHub Python SDK](https://github.com/TikHub/TikHub-API-Python-SDK) | 调用 TikHub 聚合服务的 SDK 与 OpenAPI 封装 | 参考统一 API 客户端和 endpoint 文档生成方式，不作为本项目的免费数据后端 | SDK 开源不代表上游数据服务免费，仍需要服务商 API Key |
| [MediaCrawler](https://github.com/NanmiCoder/MediaCrawler) | 曾提供抖音、小红书等平台采集架构案例 | 只参考其登录态、页面解析和任务分层思路；使用任何代码前锁定提交并复核当前维护状态 | 项目状态和许可证可能随提交变化，不能根据 README 旧描述推断可商用授权 |
| [xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp) | 本机 MCP 工具，当前列出搜索、笔记详情、用户信息及多项写操作 | 作为用户本机只读 Connector 的 PoC，按工具白名单屏蔽发布、评论、点赞、收藏等写操作 | Apache-2.0；使用本机登录状态，README 能力与平台页面变化需按版本验证 |
| [DailyHotApi](https://github.com/imsyy/DailyHotApi) | 多站点热榜聚合、缓存与统一 JSON 的服务结构 | 借鉴热榜缓存与单独数据源路由，逐条核实平台来源、更新时间和稳定性 | MIT 仅授权代码，不授予上游平台数据权利。列表可能受第三方站点变化影响 |
| [Douyin_TikTok_Download_API](https://github.com/Evil0ctal/Douyin_TikTok_Download_API) | 当前提供自托管 REST API、MCP 和 PostgreSQL 采集存储的抖音/TikTok 项目 | 可隔离部署并通过 HTTP Connector 做只读 PoC；不是官方平台 API，也不能覆盖其它目标平台 | Apache-2.0；仓库明确由部署者负责遵守平台条款、适用法律及内容权利边界 |

本项目自行定义标准数据模型、作业模型和连接器契约。优先通过 HTTP 或 MCP 协议调用隔离部署的现有服务，不把第三方登录态写入 MetaDream 主库。复制第三方代码前检查具体版本的许可证、依赖许可证、NOTICE、数据来源和用户授权路径。GitHub Stars 或代码开源本身不能证明平台允许某类采集，也不能证明该数据可以商用。

## 与现有工作台的服务边界

Collector 是独立 Python 服务，负责能力目录、定时调度、持久化任务、Playwright 浏览器池、HTTP 连接、去重、速率限制、数据规范化和回调。现有 NestJS API 继续作为浏览器访问入口，负责用户会话、workspace 成员校验、积分和业务写入。Collector 使用自己的数据库和队列，MetaDream 只通过内部 HTTP 合同接收规范化批次和任务状态。两者的部署与发布周期保持独立，网页采集代码变化不需要重新构建工作台前端。

```mermaid
flowchart LR
    UI[Nuxt 工作台] --> API[MetaDream API]
    API -->|能力查询 / 报价 / 建任务| CAPI[metadream-collector API]
    CAPI --> Q[持久化任务队列]
    Q --> W[采集 Worker]
    W --> P[平台连接器注册表]
    P --> D[抖音公共 HTTP/Playwright + 官方 API]
    P --> X[小红书公共 Playwright + MCP/OAuth]
    P --> V[视频号公共页面 + 浏览器导入]
    P --> WX[公众号公开文章 + 官方 API]
    P --> Y[YouTube Data API / OAuth]
    W --> N[规范化内容与指标快照]
    N --> CDB[(Collector 独立库)]
    W -->|完成事件 / 分批结果| API
    API --> DB[(MetaDream 业务库)]
    AG[用户本机 Agent Bridge] -->|出站配对连接| API
    AG --> LOCAL[Ollama / Codex CLI / 本地 MCP]
```

对于本地工作台，用户可在同机运行 MetaDream API、collector 和本地模型。本机 Agent Bridge 主动向 API 建立已配对的出站连接，云端不能反向探测或访问用户电脑的 `localhost`。对单机桌面版可用 stdio 子进程代替 Bridge。Bridge 只接收允许的任务类型和显式授权范围，命令参数固定为服务器下发的任务结构，不提供任意 shell 执行能力。

### 插件契约

连接器应注册自身支持的平台、鉴权类型、能力、可读字段、数据来源标签、速率限制提示、数据保留要求、健康检查和版本。能力采用稳定的字符串 ID，例如 `trend.hot`、`content.search`、`content.by_url`、`content.detail`、`media.resolve`、`media.download`、`author.profile`、`author.works`、`content.comments`、`content.metrics`、`account.oauth`、`file.import`。不同平台只注册它实际具备的能力。

```python
from collections.abc import AsyncIterator
from typing import Literal, Protocol

from pydantic import BaseModel


class ConnectorManifest(BaseModel):
    id: str
    platform: Literal[
        "douyin", "xiaohongshu", "wechat_channels", "wechat_official", "youtube"
    ]
    version: str
    auth_modes: list[
        Literal["oauth", "api_key", "browser_profile", "local_agent", "file_import", "none"]
    ]
    transports: list[Literal["official_api", "http", "playwright", "mcp", "file"]]
    capabilities: list[str]
    data_classes: list[Literal["public_metadata", "authorized_account", "user_import"]]


class CollectionConnector(Protocol):
    manifest: ConnectorManifest

    async def health(self) -> "ConnectorHealth": ...

    async def estimate(self, request: "CollectionRequest") -> "CostEstimate": ...

    def collect(
        self,
        request: "CollectionRequest",
        context: "CollectionContext",
    ) -> AsyncIterator["NormalizedContent"]: ...
```

服务启动时从受信任的 Python 包注册表加载 connectors，可以结合 `pyproject.toml` 的 entry points 标识版本，再由中央 Registry 做 manifest 校验。生产环境关闭 `pip install` 和任意模块导入，Collector API 也不接收上传插件。新增 connector 通过代码审查、依赖锁定、契约测试和版本升级加入。manifest 声明能力，但实际可用状态由运行时健康探测决定。

### 统一数据模型

素材与周期指标分开保存。`content_items` 存平台、平台 ID、类型、标题、作者引用、原始 URL、发布时间、封面 URL、文案、来源类型和导入工作区。`content_metrics_snapshots` 存 `captured_at`、views、likes、comments、shares、favorites、completion rate 等字段，数值可以为空，并携带 `provider`、授权主体和有效区间。`content_assets` 存图片、视频、音频和字幕的对象键、MIME、尺寸、校验和、来源 URL 与保留期。`authors` 不强制跨平台合并同名账号。每次采集还要保存 `connector_version`、`transport`、`raw_archive_id`、`parser_version`、`fetched_at` 和 `warnings`。

去重唯一键至少包含 `workspace_id + platform + platform_account_id + external_id`，无法取得平台 ID 时用规范化 URL 与工作区范围去重。保留旧 `aweme_id` 并迁移成 `external_id`，不要假设 TikTok ID、抖音 ID、分享 URL ID 全局无冲突。`contents.source_id` 当前被写入素材 ID，却又按内容表主键查询，应在迁移中拆分 `source_item_id` 和 `content_document_id`，保持旧稿件关联可访问。

建议新增 `connector_accounts`、`connector_capabilities`、`collection_subscriptions`、`collection_quotes`、`collection_jobs`、`collection_job_events`、`content_items`、`content_assets`、`content_metrics_snapshots`、`imports`、`secret_refs`。如复用当前 `sources` 和 `video_intel` 表，则保留历史主键并先新增 platform-aware 列，经过版本迁移与回填后再调整索引。

## 现有工作台与 collector 的 HTTP 合同

以下是新服务的拟议内部接口，属于实现设计，不代表当前服务已经提供。由现有 API 承担浏览器鉴权和 workspace 成员校验，不把 collector 的管理 token 发到浏览器。

1. `GET /v1/connectors/capabilities?workspace_id=...` 返回当前部署已启用的连接器、能力、授权状态与可见字段。
2. `POST /v1/quotes` 按平台、任务类型、关键词和账号，生成可执行的报价与不可用原因。Quote 保存 connector 版本、能力快照、积分计算和到期时间。
3. `POST /v1/jobs` 接受 `quote_id`、`idempotency_key`、workspace、关键词、平台和期望字段，返回 collector `job_id`。
4. `GET /v1/jobs/:job_id` 返回 queued、running、partial、succeeded、failed、cancel_requested、cancelled 之一和进度。
5. `POST /v1/jobs/:job_id/cancel` 做条件状态迁移，已结束任务不能被后来的 worker 覆写。
6. Worker 以批次回传规范化结果，MetaDream API 用唯一键幂等写入素材和快照。数据来源、请求 ID 和 connector 版本随结果保存。
7. `POST /v1/subscriptions` 创建热点、关键词、账号或栏目订阅，`PATCH` 调整频率和启停状态，`DELETE` 停止后续调度但保留历史素材。
8. `GET /v1/connectors/health` 返回浏览器版本、登录态状态、最近样本结果、限速、解析器版本和配额剩余，供工作台运营面板使用。
9. `POST /v1/browser-profiles/:id/login-session` 在本机桥接模式下创建一次性登录会话，只返回短期会话 ID，不返回 Cookie 或存储状态。

对标 TikHub 的统一资源入口可以补充如下，底层仍创建采集任务而不是让 HTTP 请求阻塞等待浏览器抓取。资源接口返回 `job_id` 或缓存命中结果，工作台用游标翻页并读取 `freshness`、`provenance` 与 `warnings`。

| 资源 | 拟议接口 | 平台差异由 Connector 处理 |
| --- | --- | --- |
| 热点榜 | `GET /v1/platforms/{platform}/trends` | 榜单类型、类目、名次和热度原值 |
| 关键词搜索 | `POST /v1/platforms/{platform}/search` | 时间窗、排序、内容类型、游标 |
| 单条内容 | `GET /v1/platforms/{platform}/content/{external_id}` | 视频、笔记、文章或短片的详情 |
| URL 解析 | `POST /v1/content/resolve` | 分享链接、短链和重定向规范化 |
| 作者主页 | `GET /v1/platforms/{platform}/authors/{author_id}` | 昵称、简介、粉丝展示值和主页 URL |
| 作者作品 | `GET /v1/platforms/{platform}/authors/{author_id}/works` | 发布游标和作品列表 |
| 评论 | `GET /v1/platforms/{platform}/content/{external_id}/comments` | 热评、是否含回复、下一页游标 |
| 订阅 | `/v1/subscriptions` | 关键词、账号、热点和栏目的定时规则 |

与直接转发第三方聚合接口相比，这套服务额外提供缓存命中、原始响应追踪、解析器版本、任务取消、限速队列、增量订阅、浏览器登录态和平台降级状态。统一接口只统一调用体验，不能把平台缺失的字段硬编码成 `0`。

Quote 示例：2 个关键词，选择五个平台，并假设五个 `content.search` Connector 当前健康，则生成 2 × 5 个平台执行单元。若小红书连接器因登录墙进入 `needs_user_action`，Quote 必须单独返回该阻塞项，并在用户选择执行其它四个平台后只按实际可执行单元报价。若用户的 PRD 积分单价是每关键词、每平台 2 分，则 4 个平台 × 2 个关键词按 16 分计算，之后由现有免费额度规则抵扣。创建 Job 必须引用 quote 快照，不能信任浏览器重算的 `cost`。

```json
{
  "workspace_id": "ws_123",
  "quote_id": "quote_456",
  "idempotency_key": "8b40ac38-2dd3-4ec4-b33d-b8fe7bf65011",
  "request": {
    "keywords": ["家用咖啡", "露营收纳"],
    "platforms": ["douyin", "xiaohongshu", "wechat_channels", "wechat_official", "youtube"],
    "capability": "content.search",
    "limit_per_keyword": 20
  }
}
```

### 任务、扣费和重试

现有任务通过 `Map + setImmediate` 执行，进程重启会丢失任务。新接口应把任务状态持久化。worker claim 使用带租约的原子更新，超时租约可重试。外部网络调用必须发生在数据库事务之外。一次事务内写入业务账本、job 和 outbox；事件发布成功后标记 outbox 已投递。退款依靠唯一账本引用保证重试不重复退分。

重复请求以 workspace + idempotency key 唯一约束返回同一 job。采集批次使用内容唯一键防止重复插入。部分成功状态包含成功数、失败数、字段级告警和 connector 原因。页面只在轮询拿到 `succeeded`、`partial` 或 `failed` 等真实终态后更新提示；超时显示“仍在执行”并可再次进入任务页。

上线初期保留现有 `/api/workspaces/:id/video-intel` 和 `/api/sources/collect/quote`、`/api/sources/collect` 作为兼容门面，由服务端调用新 collector。先完成 DTO、状态语义和报价一致性，再逐步把前端切到统一接口，确保已有摘要、拆解、转灵感、素材收藏流程继续工作。

## AI 接入方案

### 三种运行模式

| Provider | 适用任务 | 运行位置 | 费用与网络 |
| --- | --- | --- | --- |
| Ollama 本地模型 | 文案草稿、摘要、分类、离线提取 | 用户电脑或工作台所在私有服务器 | 通过本机 `http://127.0.0.1:11434/api/chat` 等本地 API 调用。模型下载占本机存储与计算资源 |
| 本地 Codex Agent | 多步骤研究、编排素材与工具、生成结构化建议 | 用户电脑上的 Codex CLI / SDK / app-server | Agent 运行时在本机，但模型可能由用户已有账户或云服务提供。模型费用、订阅和授权取决于账户，不应标记成默认免费 |
| BYOK 云 API | 高质量写作、长文、视觉等模型任务 | MetaDream API 服务端转发 | 用户为 OpenAI 或其它兼容 Provider 输入 Key，费用由 Provider 账户承担。OpenAI 新接入优先用 Responses API，旧 `chat/completions` 通过兼容 Adapter 保留 |

建议建立 `AiProvider` 抽象并保留 `AiService` 业务门面。把摘要、改写、长文生成、素材拆解定义为任务类型。`AiRouter` 按 workspace 的优先级、任务能力、Provider 可用状态选择后端，并记录所用 Provider、模型、耗时、token/用量字段和错误码。不得在 Provider 故障时返回空串并伪装成生成成功；用户可选择明确的降级策略。

Codex 官方提供 `codex exec` 用于一次性非交互执行，Codex SDK 适合由应用程序创建、续跑和流式观察 Codex 任务，app-server 更适合持续会话、审批和事件流。MetaDream 不应把 Codex 当前桌面登录复用成云端“通用 API Key”。推荐一个用户主动配对的本地 Agent Bridge。Bridge 接受 `summarize_saved_sources`、`draft_content` 等有限任务，按用户的 Codex 配置运行，并把生成结果作为建议提交给工作台。联网、文件访问、shell 和写操作由 Agent 的本地权限策略管控，公开发布操作要在 MetaDream 中再次确认。

### API Key 设置与安全

用户可从前端粘贴一次 Key。前端调用 `POST /api/workspaces/:id/ai-connections`，后端校验 Provider 与 endpoint 后加密持久化，只返回 `secret_ref`、掩码后缀和状态。`GET` 永远不返回明文，替换 Key 使用单独的 `PUT` 或 `POST .../rotate`，删除连接时同时撤销引用。服务端加密可用部署密钥封装数据密钥；单机版密钥放 OS Keychain 或受文件权限限制的密钥文件，SaaS 版用 KMS。

前端禁止将 Key 写进 `localStorage`、URL、SSR payload、错误追踪、日志或分析事件。API 日志对 Authorization、API Key、Cookie、OAuth code 与 access token 做结构化脱敏。测试连接接口通过服务端请求目标 API，校验 endpoint 只允许 HTTPS 公网域名或管理员配置的本地 Ollama 地址，拒绝内部网地址跳转与任意 URL，防止 SSRF。每个连接显示 Provider、endpoint 来源、模型、末四位、上次检测和错误信息，提供测试、替换、禁用、撤销。

目前的 `GET/PUT /workspaces/:id/model` 只回显设置，需改成与密钥安全存储关联的真实连接对象。`settings.vue` 的“已连接”状态必须来自健康探测或最近一次成功调用，不可仅凭保存了表单就显示成功。给 `AiService` 添加 timeout、取消、重试分类、请求 ID、用量和错误码。

### 可复用 npm 包

现有 `apps/web/app/components/ui/Input.vue` 已能提供基础密码输入，不必为了一个 password 字段引入全套 UI 框架。PrimeVue 的 `Password` 可以提供显隐切换与基础强度反馈，但现成组件通常只覆盖输入框，不能同时处理 Provider 配置、模型发现、服务端测试、加密保存、掩码显示、替换和撤销。可以封装自己的 npm 包，并把安全状态放在服务端。

建议拆成两个包：

| 包 | 内容 | 依赖 |
| --- | --- | --- |
| `@metadream/ai-connections` | Provider 类型、REST client、Zod/Valibot 校验、连接状态机、mask 工具和错误码 | 无 Vue 依赖 |
| `@metadream/ai-connections-vue` | `<AiConnectionSettings>`、密钥输入、Provider 选择、模型列表、测试与撤销界面 | Vue 作为 peer dependency |

第一版 UI 组件提供 `workspaceId`、`client`、`providers`、`compact`、`slots` 等 props，并发出 `created`、`tested`、`revoked`、`error` 事件。组件只在表单提交函数参数中存在 Key，成功后立即清空内存输入，不写 `localStorage` 或 Pinia。主题使用 CSS variables 和 slots，不绑定 PrimeVue、Tailwind 或 Nuxt。其他 Vue 项目只需传入实现了连接合同的 client 即可复用。

核心接口建议如下：

```ts
export type AiConnectionKind = 'ollama' | 'openai' | 'openai_compatible' | 'codex_local'

export interface AiConnectionSummary {
  id: string
  kind: AiConnectionKind
  label: string
  baseUrl?: string
  model?: string
  secretHint?: string
  status: 'connected' | 'needs_auth' | 'unavailable' | 'disabled'
}

export interface AiConnectionsClient {
  list(workspaceId: string): Promise<AiConnectionSummary[]>
  create(workspaceId: string, input: CreateAiConnectionInput): Promise<AiConnectionSummary>
  test(workspaceId: string, connectionId: string): Promise<ConnectionTestResult>
  revoke(workspaceId: string, connectionId: string): Promise<void>
}
```

包以 TypeScript、ESM 和声明文件发布，Vue 包将 Vue 标记为 `peerDependency`。可用 Vite library mode 构建，设置 `exports`、`files`、`sideEffects` 和独立版本。先在当前仓库用 workspace 链接完成表单，再通过 `pnpm pack` 在独立 Nuxt 与 Vite 示例项目中消费，最后发布 npm。当前 monorepo 的 workspace glob 是 `apps/*`，如果先在此开发需把 `packages/*` 加入 `pnpm-workspace.yaml`。npm 发布前必须先稳定 client 合同，并补齐撤销、轮换、跨 workspace 隔离和错误码测试。

## 开发顺序与验收

### 阶段 0：来源可信和接口对齐

- 清点所有种子回退、演示记录、外部代理和旧 Apify 触发路径，新增环境开关，生产默认关闭演示数据和未审核上游。
- 建立 `platform`、`external_id`、`source_type`、`author_ref`、指标快照迁移方案。检查唯一约束和旧收藏/稿件引用。
- 统一关键词、平台、账号、能力和 limit 的 DTO。服务端按实际能力报价，取消按钮/重试/部分失败的状态合同定稿。
- 修复 API 的工作区授权、默认用户、事务边界和积分退款幂等，给 collector 增加 workspace scoped service token。

### 阶段 1：Python Collector 与抖音公共采集

- 建立 `metadream-collector`、FastAPI、Redis/ARQ、数据库迁移、connector manifest、quote/job/subscription HTTP 合同。
- 建立 Chromium 与 Playwright BrowserPool、`BrowserContext` 隔离、网络响应录制、DOM/内嵌 JSON 解析和失败证据保存。
- 先完成抖音 `trend.hot`、`content.search`、`author.works`、`content.by_url`、`content.detail` 和 `content.comments` 公共任务，验证即时任务与周期任务共用同一 Connector。
- 建立热点、关键词和跟踪账号订阅，完成游标、限流、退避、取消和断点恢复。
- 通过 MetaDream 兼容门面写回素材库和指标快照，让一条抖音关键词任务从 UI 到素材列表完整闭环。

### 阶段 2：小红书、视频号、公众号与 YouTube

- 小红书实现公共搜索、笔记详情、公开用户页、作者作品和 URL 解析；登录墙、验证码和风控页进入可观测状态。
- 视频号实现公开分享页、搜索入口、详情、作者信息和登录后浏览器的运行探测，先按真实页面样本固定契约测试。
- 公众号实现公开文章 URL/详情抽取、可访问搜索入口和栏目订阅，再接入用户自有号的授权同步。
- YouTube 实现 Data API 的 `search.list`、频道 uploads、视频详情、评论、类别榜单和指标回刷，加入配额桶与延迟调度。
- 五个平台都提供 `/health` 样本测试、分页、频控、重试、原始响应引用、解析器版本和 release canary。

### 阶段 3：账号增强与本机浏览器接管

- 接入公众号、抖音和 YouTube 的官方 OAuth 或应用凭证能力，按实际 scope 开启账号数据。
- 对小红书 MCP、视频号助手和抖音 CLI 做本机只读 Connector PoC，结果保留来源与授权主体。
- 建立一次性登录会话和本机 `LocalLoginBridge`，扫码、验证码和二次验证由用户完成，会话状态加密存储。
- 提供连接器健康、登录态续期、用户解除授权、凭据替换和失败重试面板。

### 阶段 4：AI Providers 与本地 Agent

- 将 `AiService` 改为 Provider Router，先支持 Ollama 和一个云端 Provider，再接 Codex Local Bridge。
- 打通 Key 一次提交、加密保存、测试、掩码显示、替换、撤销、权限隔离。
- 用不同 Provider 完成同一素材的摘要与文章生成，记录模型和来源，保证失败和取消状态准确。
- 有第二个项目消费需求后，把稳定的 client 与 Vue 连接表单提取为 npm 包。

### 阶段 5：平台扩展与运行强化

- 在真实样本、账号授权、审核 scope、数据保留和维护能力确认后启用额外 connector 能力。
- 多 worker 部署时迁移 PostgreSQL、任务租约、指标保留策略和告警。
- 建立 connector 版本兼容测试、假响应 contract fixtures、导入文件 fixture、每日只读健康检查与平台政策复核日历。

### 首期验收条件

1. workspace 用户只能看见其有权访问的 connector、API Key、账号、job 与素材。
2. 一个关键词在五个平台提交时，Collector 会对每个平台执行公共能力探测，明确返回执行、降级、需要浏览器 Profile 或暂不可用的原因。
3. 抖音公共 `hot`、`keyword`、`account`、`url` 任务可以由 Python worker 定时和手动执行，结果包含真实来源 URL、平台 ID、采集时间和解析器版本。
4. 小红书、视频号、公众号、YouTube 各至少有一条公共数据任务完整写回素材和指标快照，失败时返回真实错误，不插入演示项。
5. 请求重复提交只创建一个 job，扣分只一次，失败退款只一次，进程重启能恢复任务状态。
6. 一条真实授权 YouTube 作品、一条用户导入素材、一条公众号同步文章可完整显示来源、字段、时间和真实状态。
7. 视频号和小红书未授权能力不会因为读取页面而插入演示项或伪造互动指标。
8. 所有素材区分作品元数据与按天指标快照，缺失指标显示空值而非推算数。
9. 用户选择下载媒体时，`content_assets` 保存对象键、MIME、字节数和校验和；列表任务不会因遗漏下载而失败。
10. 无头浏览器任务失败时保留可定位的 URL、截图、网络摘要和错误码，登录墙、验证码、风控与普通网络错误在 UI 中显示不同状态。
11. Ollama、Codex 本地 Agent、BYOK 三种连接在 UI 中显示不同的数据去向和状态。BYOK Key 无法经 API 读回，服务端日志与错误追踪中无明文。
12. AI 任务出现 Provider 失败时返回准确失败码，不以模板文本冒充模型输出。
13. 关闭某个 connector 后，已有素材仍可查看、搜索、收藏、拆解和转为创作灵感。

## 来源与复核链接

- 抖音官方：[能力与权限](https://open.douyin.com/platform/resource/docs/accession-guide/type-and-permission)、[OAuth 权限说明](https://open.douyin.com/platform/resource/docs/develop/permission/overall-permission)、[抖音 CLI 官方公告](https://developer.open-douyin.com/forum/synthesize/post/6b11b48ad8bbe09fad62690b)、[抖音 CLI 使用规范](https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html)。
- 小红书官方：[开放平台快速接入](https://openaccount.xiaohongshu.com/docs/quick-start)、[小红书开放平台首页](https://open.xiaohongshu.com/)、[小程序服务端 API 概览](https://miniapp.xiaohongshu.com/doc/DC216918)。
- 微信：[公众号已发表消息列表文档](https://developers.weixin.qq.com/doc/offiaccount/Publish/Get_publication_records.html)、[视频号助手](https://channels.weixin.qq.com/)。
- YouTube 官方：[Data API quota calculator](https://developers.google.com/youtube/data/determine_quota_cost)、[quota revision history](https://developers.google.com/youtube/data/revision_history)、[Data API reference](https://developers.google.com/youtube/v3/docs)、[Analytics API](https://developers.google.com/youtube/analytics/)、[Developer Policies](https://developers.google.com/youtube/terms/developer-policies)。文中配额、存储期限和跨内容所有者限制按 2026-12-12 可见的官方文档复核。
- Collector 运行时：[FastAPI](https://fastapi.tiangolo.com/)、[Playwright Python](https://playwright.dev/python/)、[httpx](https://www.python-httpx.org/)、[ARQ](https://arq-docs.helpmanual.io/)。
- AI 官方：[Codex SDK](https://developers.openai.com/codex/sdk/)、[Codex 非交互执行](https://developers.openai.com/codex/noninteractive/)、[OpenAI Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)、[Ollama API](https://docs.ollama.com/api)、[Vite Library Mode](https://vite.dev/guide/build#library-mode)。
- 组件：[PrimeVue Password](https://primevue.org/password/)。

## 决策记录

本方案把 `metadream-collector` 定为独立 Python 服务，把当前 API 定为鉴权和业务门面。采集范围以五个平台公共数据为主，官方 API、公开网页 HTTP/Playwright 和本地浏览器增强 Connector 分层实现。抖音先做全平台公共采集样板，再扩展小红书、视频号、公众号和 YouTube。TikHub 只作为接口设计参照，不作为运行依赖。代码目录、服务名和包名属于拟议命名，正式实现时可按团队命名规范调整。
