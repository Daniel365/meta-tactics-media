# 采集统一走 genesis-gateway：数据源交接与迁移方案

> 2026-12-17 · 状态：草案 · 涉及两个仓库：`genesis-metadream`（本仓）、`genesis-gateway`（`/Applications/MyMedia/project/genesis-gateway`）

## 0. 一句话

**metadream 只管「选题/入库/展示」，所有采集能力（含现在散在 metadream 里的 direct_douyin、apify_douyin、tikhub、ai.shunchi.vip 上游）全部交给 genesis-gateway，成为它的 `CollectChannel`；metadream 侧删除这些通道，只保留 gateway 客户端 + 离线 seed 兜底。**

---

## 1. 目标 / 非目标

### 目标

1. **metadream 采集出口唯一**：热榜 / 关键词搜索 / 对标账号作品 / 单条链接解析 / 评论样本 / 账号资料 / 视频封面与流 / 资源解析下载，全部经 `GATEWAY_URL` + `GATEWAY_KEY` 调 genesis-gateway（`/v1/collect/*` 及新增 `/v1/media/*`）。
2. **数据源交接**：metadream 现有的私有采集实现（apify_douyin、tikhub、shunchi video-intel 上游、direct_douyin 的剩余能力）在 gateway 仓库里成为一等 `CollectChannel`；由 gateway 统一做通道排序、降级、健康冷却、缓存、预算、usage 计费。
3. metadream 只保留 **`seed_fixture` 离线兜底**（不交给 gateway）。

### 非目标

- 不改 UI / 不改 workspace 数据模型 / 不改 metadream 的用户积分计价（`quote/charge` 仍在本仓；调用 gateway 的 API 钱包计费属于平台成本）。
- 本轮不扩 gateway 的平台矩阵（账号作品仍只有小红书等既有场景，抖音评论看通道真实能力）。
- 不迁移 gateway 的 `DirectWebChannel` / `RedFoxChannel`（gateway 已有）。

---

## 2. 现状盘点

### 2.1 metadream 侧通道（`apps/api/src`）

| 通道 name | 实现文件 | 场景 | 凭据 / 成本 | 处置 |
|---|---|---|---|---|
| `direct_douyin` | `collect/direct-douyin.adapter.ts` | url / profile / download（+ `hotWords()` 裸方法，不进场景） | 无，免签名，免费 | **移交给 gateway**（gateway 已有 hot/url/profile 版，补 download 与字段） |
| `redfox` | `collect/redfox.adapter.ts` | 见 `ENDPOINTS` 表 | `REDFOX_API_KEY` / `REDFOX_BASE_URL`，¥0.02–0.6/次 | **删除**（gateway 已有 `RedFoxChannel`） |
| `genesis_gateway` | `collect/gateway-proxy.service.ts` | hot / search / url / profile / works(accounts) / comments / hotContent / hotWorks | `GATEWAY_URL` / `GATEWAY_KEY` | **唯一出口** |
| `apify_douyin` | `video-intel/apify-douyin.adapter.ts` | hot / keywords / accounts / url / comments | `APIFY_API_TOKEN`、`APIFY_ACTOR_ID`（默认 `selleraim.com~douyin-pro-scraper`）、`APIFY_COMMENTS_ACTOR_ID`（默认 `atomus~douyin-scraper`） | **移交给 gateway** |
| `tikhub` | `video-intel/tikhub.adapter.ts` | hot / keywords / accounts / url | `TIKHUB_API_KEY` / `TIKHUB_BASE_URL`（默认 `https://api.tikhub.io/api/v1`） | **移交给 gateway** |
| `upstream_proxy` | `video-intel/upstream-proxy.service.ts` | hot_board / keywords / accounts / url（`/video-intel/fetch/*` 异步 job）+ feed + cover + stream + videoDetail | `VIDEO_INTEL_UPSTREAM_URL`（`https://ai.shunchi.vip/api/v1`）、`VIDEO_INTEL_UPSTREAM_TOKEN` | **移交给 gateway** |
| `upstream_api` | `video-intel/video-intel.adapter.ts` 里的 `UpstreamApiAdapter` | 旧版 shunchi 轮询采集器 | 同上 | 已不被引用，删 |
| `seed_fixture` | `video-intel/video-intel.adapter.ts` 的 `SeedFixtureAdapter` | 全场景假数据 | 无 | **保留在 metadream** |

`CollectHub`（`collect/collect-hub.service.ts`）的 `PRIORITY` 表当前：
`hot`: `genesis_gateway → direct_douyin → redfox → tikhub → apify_douyin → upstream_proxy → seed_fixture`；
`url/profile/download/accounts/search` 等各有一行，见文件 26–41 行。

### 2.2 metadream 调用点（要改的文件）

| 文件 | 现状 | 目标 |
|---|---|---|
| `video-intel/video-intel.service.ts` `channels()` (~373–500) | 注册 tikhub / apify_douyin / genesis_gateway / upstream_proxy / seed 五条 | 只剩 `genesis_gateway` + `seed_fixture` |
| 同上 `startFetch()` (~570–620) | `this.hub.exec(bridged, …)` 选通道 | 保留，但 bridged 只剩以上两条 |
| 同上 `fromUpstream()`、`proxy.collect(...)`、`proxy.toSourceItems()` | 直连 shunchi | 删；热榜/搜索走 gateway |
| 同上 `coverRedirectUrl` (~749)、`streamTargetUrl` (~805–830)、`videoDetail` (~972–990) | 直连 shunchi 的 `/video-intel/cover|stream|videos/:id` | 改走 gateway 新 media 端点 |
| `sources/sources.service.ts` `collect()` (~1059–1090) | `this.upstream.collect('hot-board')` + `upsertRealSources()` | 改 `gateway.hotContent('douyin', …)` → 入库 |
| 同上 `realRows()` (~1130) | `if (this.upstream.configured) await this.upsertRealSources()` | 改 gateway（或去掉隐式采集，只在 collect 任务里取） |
| 同上 `upsertRealSources()` (~1088) | 读 `upstream.toSourceItems()` | 读 gateway ContentItem → 映射成 `VideoItem`（复用 `collect/gateway-item.ts`） |
| 同上 `topics()` / `rising()` 的 `adapter` 文案 (~922 / ~1007) | `apify_douyin / upstream_proxy / seed_fixture` | `genesis_gateway` / `seed_fixture` |
| 同上 `upstreamCoverId` / `upstreamCoverUrl` / `findUpstreamIdByAweme` / `coverRef` (~282–300) | 依赖 `cover_url` 含 `/video-intel/cover/<id>` 的形状 | 去掉 shunchi 形状依赖；封面由 gateway 返回或走 gateway 封面代理 |
| `resources/resources.service.ts` `channels()` / `collect()` (~78–110) | `[this.direct, this.redfox]` 两个通道 | 走 gateway（或 `genesis_gateway` 通道 + `resolvers_fallback`） |
| `system/system.controller.ts` (~30–60) | 注入 direct / redfox / tikhub，显示 `hub.describe(channels)` / `hub.matrix` | 改读 gateway 通道（新端点）或本地只列 gateway + seed |
| `collect/collect.module.ts` | providers: `DirectDouyinAdapter, RedFoxAdapter, GatewayProxyService, CollectHub, CollectLedgerService` | 只留 `GatewayProxyService, CollectHub, CollectLedgerService` |
| `video-intel/video-intel.module.ts` | providers 含 `SeedFixtureAdapter, UpstreamApiAdapter, ApifyDouyinAdapter, TikHubAdapter, UpstreamProxyService` | 只留 `SeedFixtureAdapter`（+必要 service） |
| `system/config.registry.ts` (~58–94) | `VIDEO_INTEL_UPSTREAM_* / GATEWAY_* / TIKHUB_* / REDFOX_* / APIFY_*` 六组配置项 | 保留 `GATEWAY_URL/GATEWAY_KEY`；旧 key 标「已迁往 gateway，不再生效」但先不删（老界面/老配置兼容） |

### 2.3 genesis-gateway 侧现状（`/Applications/MyMedia/project/genesis-gateway`）

- **CollectHub**：`apps/api/src/collect/hub.ts` — 能力面匹配（`supports`）、优先级（按 cost/grade/冷却）、缓存、日预算（`COLLECT_DAILY_BUDGET_FEN`）、`record` 记账。
- **通道**（`apps/api/src/collect/channels.ts`，在 `apps/api/src/main.ts:79` 注册）：
  - `DirectDouyinChannel`：`douyin`：`hot`（返回 HotWord 热词）/ `url` / `profile`
  - `DirectWebChannel`：weibo hot、bilibili hot+search、youtube search/url/comments、xiaohongshu url
  - `RedFoxChannel`：`REDFOX_ENDPOINTS` 平台 × 场景
- **API**（`apps/api/src/routes/devapi.ts`，X-API-KEY 鉴权，前缀 `/v1`）：
  `POST /v1/collect/{hot, hot-content, hot-works-combo, search, url, profile, hot-works, works, comments}`、`GET /v1/usage`
- **契约**（`packages/contracts/src/content.ts`、`platform.ts`）：
  - `ContentItem` 判别联合 `VideoContent | NoteContent | PostContent | ArticleContent | LiveContent`
  - `InteractionCounts { like, comment, share, collect, play, danmaku }`（`null` ≠ `0`）
  - `Media { type, url, cover_url, duration_s, expires_at, … }`、`AuthorRef`、`AccountProfile`、`HotWord`、`Comment`
  - `Scene = 'hot' | 'search' | 'url' | 'profile' | 'comments' | 'works' | 'hot-works'`
  - `Platform`：`douyin | kuaishou | xiaohongshu | bilibili | zhihu | x | youtube | weibo | gongzhonghao | shipinhao`
- **相对 metadream 需要的能力缺口**：
  1. 没有 `apify_douyin` / `tikhub` / shunchi（video-intel upstream）通道。
  2. 没有 media 代理：`/v1/media/cover`、`/v1/media/stream`（metadream 现在的封面/播放全部指向 `ai.shunchi.vip`，token 过期就 401；需要 gateway 代持上游 token）。
  3. 没有「作品详情」端点（duration、评论样本等；metadream 的 `videoDetail`/preview 用）。
  4. `douyin` 的 `comments` 没有通道（`DirectDouyinChannel.supports` 和 `GATEWAY_SUPPORTS` 里都没有）。
  5. `works`（账号作品）只有 xiaohongshu（`DirectWebChannel` / RedFox）。
  6. `hot` 返回的是 `HotWord` 词条，不是作品。metadream 的「热榜 → 作品」要走 `hot-content` 或 `hot-works-combo`（metadream 的 `GatewayProxyService.hotContent` 已对齐）。

### 2.4 数据现状（为什么必须换源）

- 可见工作台 `w_98ca0446c4f995e28af2073a` 的 34 张选题卡：`sources.cover_url` 里 **32/34 是 `https://ai.shunchi.vip/api/v1/video-intel/cover/N`**，`video_intel` 对应行同样来自 shunchi（9-04 ～ 12-04）；只有 1 条 douyinpic + 1 条 other。
- `VIDEO_INTEL_UPSTREAM_TOKEN` 已过期（上游 401「登录已失效」）→ 评论样本取不到、`文案分析` 的「评论需求」为空、stream/cover 也会 403。
- `genesis_gateway` 是最近（12-16）才接上的通道（jobs 表 4 次 `result.channel=genesis_gateway`，写入的行 cover 是 douyinpic 直链、duration 是小数秒）。
- 结论：统一到 gateway 后，旧 shunchi 行要处理（重新采集覆盖 / 保留原样但封面走新路径）。

---

## 3. 数据源交接清单（→ gateway 仓库）

> 约定：每个通道一个文件，放在 `apps/api/src/collect/`，实现 `CollectChannel`（`channel.contract.ts`）；在 `main.ts` 的 `new CollectHub(deps, [ ... ])` 里注册；能力声明只写**真能跑通**的场景（`supports` 不撒谎，否则「本该降级却先打一次必败的请求」）。

### A. `apify_douyin` → gateway `ApifyDouyinChannel`

- 源文件：`genesis-metadream/apps/api/src/video-intel/apify-douyin.adapter.ts`（252 行）。
- 接口：`POST https://api.apify.com/v2/acts/{actor}/run-sync-get-dataset-items?token=…&timeout=120`。
- 场景：`hot`（热榜/热词）、`search`（关键词）、`url`（单条）、`works`（账号作品）、`comments`（`APIFY_COMMENTS_ACTOR_ID` 评论 actor）。
- 输入字段：actor 返回 `awemeId, caption, author, authorSecUid, authorAvatar, cover, videoUrl, playUrl, duration(ms), plays, likes, comments, shares, collects, publishedAt, hashtags, pageUrl, keyword, scrapedAt`。
- 映射到 `ContentItem`：`awemeId→id`、`caption→title`、`author→author.nickname`、`stats.like/comment/share/collect/play`、`duration(ms)→media.duration_s(秒)`、`hashtags→topics[].name`、`cover→media.cover_url`、`playUrl→media.url`。
- 凭据（gateway `.env`，不进 git）：`APIFY_API_TOKEN`、`APIFY_ACTOR_ID`、`APIFY_COMMENTS_ACTOR_ID`。
- 健康：额度耗尽（403 `platform-feature-disabled` / `free_tier_limit`）→ `fatal`；网络抖动 → 冷却重试（参考 `DirectDouyinChannel.COOLDOWN_MS`）。
- 验收：mock fetch 单测（channels.test.ts 风格）；`supports` 与实现一致。

### B. `tikhub` → gateway `TikHubChannel`

- 源文件：`genesis-metadream/apps/api/src/video-intel/tikhub.adapter.ts`（293 行）。
- 凭据：`TIKHUB_API_KEY`、`TIKHUB_BASE_URL`（默认 `https://api.tikhub.io/api/v1`）。
- 场景：按源文件实现（hot/keywords/accounts/url）；platform 按接口支持的平台填。
- 验收：同上。

### C. shunchi video-intel 上游 → gateway `UpstreamProxyChannel`（建议 name `shunchi_upstream`，避免与 gateway 自己的 upstream 概念混淆）

- 源文件：`genesis-metadream/apps/api/src/video-intel/upstream-proxy.service.ts`（143 行）。
- base：`https://ai.shunchi.vip/api/v1`（gateway 用 env `SHUNCHI_UPSTREAM_URL` / `SHUNCHI_UPSTREAM_TOKEN`，**不要**复用 `VIDEO_INTEL_*` 名称，避免和 metadream 语义混淆）。
- 接口：
  - 采集：`POST /video-intel/fetch/{hot-board|keywords|accounts|url}` → `job_id` → 轮询 `GET /video-intel/fetch/status/:job_id`（最多 40×1.5s）→ 结果；
  - `GET /video-intel/feed` → `hot_board / keyword_groups / accounts_videos / url_videos` 数组；
  - `GET /video-intel/cover/:id`（图片）、`GET /video-intel/stream/:id`（支持 Range，206）、`GET /video-intel/videos/:id`（详情，含 comments）。
- 场景：`hot`（hot-board）、`search`（keywords）、`works`（accounts）、`url`；平台 `douyin`。
- 注意：**当前 token 过期（401）**；实现完单测用 mock，真实联调要等 token 更新。
- 验收：单测 + 手动 `curl` 记录（401 也照实写进报告）。

### D. `direct_douyin` 差额（并入 gateway 现有 `DirectDouyinChannel`）

- gateway 已有 `hot`（HotWord）/ `url` / `profile`；metadream 版多出来的是：
  - `download`（去水印原片：`play_addr.uri` → `aweme.snssdk.com/aweme/v1/play/`，或 share `_ROUTER_DATA` 的 play_addr）；
  - 分享页 `_ROUTER_DATA` 全字段解析：`collects`（收藏）、`shares`、`cover`、`duration`、话题、作者粉丝等（见 `direct-douyin.adapter.ts` 的解析函数）。
- 做法：以 metadream 的解析补齐 gateway 现有类（**对照同名文件 diff**，别整段覆写）；`download` 作为 `CollectChannel` 的新场景（若 gateway 的 `Scene` 没有 `download`，加进 `contract.ts` 与 `SCENE_METHOD`）。
- 验收：gateway `channels.test.ts` 现有用例不挂 + 新断言。

### E. `redfox`

- gateway 已有 `RedFoxChannel`，不用迁。metadream 的 `redfox.adapter.ts` 直接删。

### F. `seed_fixture`

- 留在 metadream（`video-intel.adapter.ts`），不在 gateway 里做。

---

## 4. genesis-gateway 需要补的 API

| 端点 | 说明 | 备注 |
|---|---|---|
| `POST /v1/collect/hot / search / url / profile / works / comments / hot-content / hot-works-combo` | 已有 | metadream `GatewayProxyService` 已对齐调用形态 |
| **`GET /v1/media/cover?platform=&id=`**（或 `POST /v1/collect/media/cover`） | 封面代理：按平台+作品 id 找上游封面并回图/302 | 代持上游 token，不透传客户端；Chrome Referer 问题在 gateway 侧处理 |
| **`GET /v1/media/stream?platform=&id=`**（支持 Range） | 视频流代理（对应 shunchi `/video-intel/stream/:id` 的实时重签） | 透传 `Range` → 206；无直链时可回 404 不要假 302 |
| **`POST /v1/collect/detail`**（可选） | 单条作品详情（含 `duration_s`、收藏数、评论样本） | metadream `videoDetail` / preview 用；可先由 `url` + `comments` 拼 |
| **`GET /v1/collect/channels`**（可选） | 通道矩阵 + 健康状态 | metadream 系统配置页展示用；`system.controller.ts` 改读它 |
| 鉴权 / 计费 | 沿用 `X-API-KEY`（`GATEWAY_KEY`）；media 端点计费策略由产品定（可 0 费） | — |

> `packages/contracts` 若需扩字段：优先用 `platform_fields` / `media`，别动核心字段语义。

---

## 5. metadream 侧改造（切 gateway-only）

1. **环境开关**（过渡期）：`COLLECT_ONLY_GATEWAY`（默认 on）。`off` 时保留旧通道（回滚路径），`on` 时 `channels()` 只返回 `[genesis_gateway, seed_fixture]`。稳定后删旧代码。
2. `video-intel/video-intel.service.ts`：
   - `channels()` 收敛；`GATEWAY_SUPPORTS` 更新为 gateway 实际矩阵；
   - 删 `fromUpstream()` 的直连路径；
   - `coverRedirectUrl` / `streamTargetUrl` / `videoDetail` 改调 gateway media 端点；
   - `preview()` 的评论样本改走 `gateway.comments('douyin', …)`。
3. `sources/sources.service.ts`：
   - `collect()` 任务：`gateway.hotContent('douyin', {max: min(10, per_platform)})` → `upsertRealSourcesFromGateway(items)`；
   - `realRows()`：不要每次翻页都触发网关采集（改为只有 `collect` 任务/显式刷新才调 gateway）；保留 `syncFromVideoIntel(workspaceId)` 本地同步；
   - `upsertRealSources` 用 gateway `toVideoItems`（`collect/gateway-item.ts`）产 `VideoItem`；
   - `adapter` 文案：`genesis_gateway` / `seed_fixture`；
   - 去掉 `upstreamCoverId`/`upstreamCoverUrl`/`findUpstreamIdByAweme` 对 `/video-intel/cover/<id>` 的依赖（封面用 gateway `/v1/media/cover` 或 gateway 返回的 `cover_url`）。
4. `resources/resources.service.ts`：`channels()` 改 `[genesis_gateway]`（+ `resolvers_fallback`），去掉 direct/redfox 注入。
5. `collect/collect.module.ts`、`video-intel/video-intel.module.ts`：providers 收缩（见 §2.2）。
6. `system/config.registry.ts`：`GATEWAY_*` 保留；`TIKHUB_* / REDFOX_* / APIFY_* / VIDEO_INTEL_*` 标 deprecated（说明已迁往 gateway），不立刻删。
7. `system/system.controller.ts`：通道列表/矩阵改读 gateway `/v1/collect/channels`（没有就用本地 `[genesis_gateway, seed_fixture]`）。
8. **清理**：`rg -n "ai\.shunchi\.vip|APIFY_|TIKHUB_|REDFOX_|upstream_proxy|upstream_api" apps/api/src` 运行路径里应只剩 `config.registry.ts` 的 deprecated 文案与 `gateway-proxy.service.ts` 的迁移注释。

### 数据迁移

- `video_intel` / `sources` 中 `cover_url` 为 `https://ai.shunchi.vip/.../cover/<N>` 的旧行（workspace `w_98ca…` 32/34）：
  - 方案 A（推荐）：切 gateway 后跑一次 `hot`/`search` 采集重写这些行（`upsertRealSources`/`saveItems` 已有去重「老值不覆盖」逻辑，需保证新 cover 覆盖旧 shunchi cover）；
  - 方案 B：旧行保持只读展示，封面加载失败自然走占位。
- 保留 `video_intel.source` 值域 `hot_board / keyword / account / url` 不变（前端统计沿用）。

---

## 6. 字段映射（gateway → metadream）

已有 `apps/api/src/collect/gateway-item.ts` 的 `toVideoItems`：`ContentItem → VideoItem`。复核并补齐：

| metadream `VideoItem` | gateway `ContentItem` |
|---|---|
| `aweme_id` | `id` |
| `title` | `title` |
| `author.nickname` | `author.nickname` |
| `author.unique_id` / `sec_uid` | `author.id` |
| `author.avatar_url` | `author.avatar_url` |
| `author.follower_count` | `author.follower_count ?? 0`（注意 null→0 的既有约定仅用于此字段） |
| `url` | `url` |
| `cover_url` | `coverUrl(c)` = `primaryMedia(c)?.cover_url` |
| `video_url` | `primaryMedia(c)?.url`（搜索接口可能是空串 = 不可预览） |
| `stats.likes/comments/shares/collects/plays` | `stats.like/comment/share/collect/play`（null 保留，别折成 0） |
| `duration` | `primaryMedia(c)?.duration_s` |
| `hashtags` | `topics[].name` |
| `source` | 调用场景传入（`hot_board` / `keyword` / `account` / `url`） |
| `fetched_at` | `meta.fetched_at` / `c.fetched_at` |

> 注意方向：metadream 的 `VideoItem.stats` 用非空 number（0 表示缺）；gateway 是 `number | null`。映射时缺失应写 `0` 还是 `null`要看 metadream 下游（`sources.service.realMetrics` 把 0 当真实值）——**在 doc 评审后定**：本轮保持现状 `toVideoItem` 的 `?? 0`，但要在 `VideoItem` 上区分（见风险）。

---

## 7. 分期与验收

| 期 | 内容 | 验收 |
|---|---|---|
| P0 gateway 增源 | A/B/C/D 通道 + media 端点 + 单测 + 注册 | `cd genesis-gateway && pnpm --filter @genesis/api build`（或仓库既有 test 命令）通过；新通道单测通过 |
| P1 metadream 收口 | CollectHub 单通道 + 调用点切 gateway + module/config 收缩 | `pnpm --filter @metadream/api build`、`npx tsc -p apps/api/tsconfig.json --noEmit` 通过 |
| P2 数据与真跑 | 重采/回填旧 shunchi 行；浏览器验收选题页卡片、预览、文案分析 | 选题页 34 张卡正常；`/analysis/copy` 的 comments 来源为 gateway；封面/时长/播放可用 |

验收命令（示例）：
```bash
# gateway 通道
curl -s -X POST "$GATEWAY_URL/v1/collect/hot" -H "X-API-KEY: $GATEWAY_KEY" -H 'content-type: application/json' -d '{"platform":"douyin","max":5}'
# metadream
cd /Applications/MyWork/meta-tactics/meta-tactics-media && npx tsc -p apps/api/tsconfig.json --noEmit
```

---

## 8. 风险 / 回滚 / 约定

- **回滚**：`COLLECT_ONLY_GATEWAY=0` 回到旧多通道（旧文件保留一个版本后再删）。
- **单点**：gateway 挂了 → metadream 走 `seed_fixture` 兜底（已有）；heat/搜索等返回空时 UI 文案已有空态。
- **成本**：gateway `GATEWAY_KEY` 的 API 余额会被消耗（`/v1/usage` 看 `balance_fen`）；metadream 的 `CollectLedgerService` 仍需按调用记账。
- **凭据**：`APIFY_API_TOKEN`、`TIKHUB_API_KEY`、`SHUNCHI_UPSTREAM_TOKEN` 写进 gateway 的 `.env`（或它的配置层），**不进 git、不打印到日志**。
- **null 与 0**：gateway `InteractionCounts` 用 `null` 表「没有该概念」；metadream `VideoItem.stats` 目前是 number。映射时保持 `?? 0` 会让「缺数据」变 0（当前 metadream 已经这样，不在本轮修，但记入待办）。
- **未提交工作区**：两个仓库都有大量未提交改动。子代理只碰本文件 §3–§5 列出的文件，**不 rebase、不 commit、不 reset**，不重写别人改过的行。

---

## 9. 子代理任务拆解

> 由主会话（本仓）派发。每个子代理先读本文件 + 对应源文件，再动手。

### G1 · gateway：新增三个通道（apify_douyin / tikhub / shunchi_upstream）

- 仓库：`/Applications/MyMedia/project/genesis-gateway`
- 读：`apps/api/src/collect/contract.ts`、`channels.ts`（DirectDouyinChannel 为模板）、`hub.ts`、`main.ts` 的 `buildContext()`
- 做：新建 `apps/api/src/collect/apify-douyin.channel.ts`、`tikhub.channel.ts`、`shunchi.channel.ts` 实现 `CollectChannel`；在 `main.ts` 的通道数组里注册；按 §3 实现能力和健康；写 mock 单测（参考 `channels.test.ts`）。
- 不做：不动 `routes/devapi.ts`、`packages/contracts`（由 G2 管）。
- 验收：gateway 构建 + 单测通过。

### G2 · gateway：media 端点与契约

- 仓库：`/Applications/MyMedia/project/genesis-gateway`
- 读：`apps/api/src/routes/devapi.ts`、`packages/contracts/src/content.ts`、`platform.ts`、`security/policy.ts`
- 做：新增 `GET /v1/media/cover`、`GET /v1/media/stream`（Range 透传）与 `GET /v1/collect/channels`；在路由表注册；鉴权沿用 `apikey`；更新 `docs/openapi.json`（按仓库脚本生成或手改）。
- 不做：不改通道实现（G1 管）。
- 验收：构建通过；路由可注册；单测（若仓库有 http 层测试就加）。

### M1 · metadream：切 gateway-only

- 仓库：`/Applications/MyWork/meta-tactics/meta-tactics-media`
- 读：本文件 §2.2、§5 + 对应文件
- 做：按 §5 改 `video-intel.service.ts`、`sources.service.ts`、`resources.service.ts`、`system.controller.ts`、两个 module、`config.registry.ts`；加 `COLLECT_ONLY_GATEWAY` 开关；清理 shunchi 形状依赖。
- 不做：不删 `seed_fixture`；不改 UI 页面；不动本文件 §2.2 之外的文件；不 commit。
- 验收：`npx tsc -p apps/api/tsconfig.json --noEmit` 通过；`rg` 检查 §5.8 的清理清单。
