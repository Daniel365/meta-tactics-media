# MultiPost-Extension × 元弈梦媒：一键发布可行性方案

> 调研日期：2026-12-16 ｜ 对象：https://github.com/leaperone/MultiPost-Extension （v1.5.1，Apache-2.0，3999 star，最后推送 2026-12-13）
> 取证方式：浅克隆源码通读 `src/background`、`src/contents`、`src/sync/*`、`src/tabs/publish.tsx`，对照本仓库 `apps/api/src/plugins`、`apps/api/src/production`、`apps/web/app/pages/publish.vue`、`docs/PLUGIN_CENTER_V2.md`。未安装扩展实测，标注「待实测」的为推断。

---

## 0. 结论先行

1. **不能「作为插件注入」到我们现有的插件运行时。** MultiPost 是一个 Chrome MV3 浏览器扩展（Plasmo 0.90.5），发布动作的载体是**用户浏览器里的平台标签页**：`chrome.tabs.create` 打开各平台创作页 → `chrome.scripting.executeScript` 把平台的 DOM 填充函数注入页面 → 点击发布。我们的插件系统（`apps/api/src/plugins/plugin.service.ts`）只扫 `plugins/<id>/manifest.json` 的声明式 settings / uiSlots / probe，没有代码执行通道，也管不到浏览器；MultiPost 也没有可被 NestJS 直接 import 或调用的接口。
2. **但有一条现成的「网页 ↔ 扩展」外部通道，可以借船出海。** 它的 content script 在 `<all_urls>` 上监听 `window.postMessage`（`src/contents/extension.ts`），暴露 `MULTIPOST_EXTENSION_PUBLISH` 等 action。**我们的 Nuxt 页面和用户装扩展的浏览器是同一个浏览器**，页面直接 postMessage 就能驱动它「一键发布」。P0 不改扩展即可跑通，但要补三样东西：首次信任 localhost、签名公开媒体路由、把发布入口插件化。
3. **闭环（逐平台成功/失败、服务端排期）开源版给不了，要 fork。** 外部调用只有 `{status:'received'}` 的接收回执，真正的执行在扩展自己弹的 `publish.html` 里，失败只 `console.error`。Apache-2.0 允许 fork 改造：加结果回传、把它的「扩展每 30s ping 云端拉任务」模式（`src/background/services/api.ts`）换成 ping 我们自己的后端，即可做**服务端排期 → 扩展轮询执行**。
4. **它的官方 RESTful API 不建议用**：那是 multipost.app 托管服务 + apiKey，内容要经过第三方云；本仓库只含扩展源码，不含服务端。与「本地优先」的定位冲突。

**推荐路线：P0 网页桥接先打通（1–2 天）→ P1 fork 自有构建补闭环与服务端排期（1–2 周）→ P2 视需要学它的注入函数做本地自动化兜底（不推荐全量搬）。**

---

## 1. 它到底是什么（源码事实）

| 事实 | 证据 |
|---|---|
| Chrome MV3 扩展，Plasmo 框架，React + HeroUI | `package.json`（`"manifest"` 段、`@plasmohq/storage`、`plasmo: 0.90.5`） |
| 平台实现 110 个：动态 31 / 文章 42 / 视频 30 / 播客 7 | `src/sync/{dynamic,article,video,podcast}/*.ts` 文件数 |
| 每个平台一个 `PlatformInfo`：`type`、`name`（`DYNAMIC_*`/`ARTICLE_*`/`VIDEO_*`/`PODCAST_*`）、`injectUrl`（发布页地址）、`injectFunction`（DOM 填充函数）、`accountKey` | `src/sync/common.ts`，`src/sync/dynamic.ts` 等四个 InfoMap |
| 发布载荷 `SyncData { platforms[], isAutoPublish, data }`，`data` 为 `DynamicData / ArticleData / VideoData / PodcastData`；媒体统一 `FileData { name, url, type?, size? }` | `src/sync/common.ts` |
| `isAutoPublish = true` 时注入函数会自己点「发布」按钮；`false` 只填表不提交 | 例：`src/sync/dynamic/weibo.ts` 末尾、`dynamic/x.ts` |
| 账号探测：各平台在扩展上下文带 cookie fetch 平台接口，结果存 `chrome.storage.local` 的 `multipost_account_info` | `src/sync/account.ts` + `src/sync/account/*.ts`（如 `douyin.ts` fetch `creator.douyin.com/web/api/media/user/info/`） |
| 注入函数只依赖 DOM 和 `fetch`，**不调用 chrome API**（`chrome.scripting.executeScript` 会序列化函数注入页面） | `grep chrome\. src/sync/{dynamic,article,video,podcast}` 仅一条注释 |
| 权限：`host_permissions: ["https://*/*"]`、`activeTab/tabs/scripting/tabGroups/sidePanel/clipboardWrite/clipboardRead` | `package.json` manifest 段 |
| 官方商店构建含未开源的 Agent 模块；本仓库为 Apache-2.0 开源快照，部分文件标了 "Modified for the MultiPost Professional build" | `README.md`、`src/contents/extension.ts`、`src/background/services/trust-domain.ts` 头注释 |

### 两种官方 API

- **扩展 API（本仓库有源码）**：任意网页通过 content script 的 `window.postMessage` 调 `MULTIPOST_EXTENSION_*`。← **我们能用的是这条**。
- **RESTful API（本仓库没有服务端）**：扩展里 `src/background/services/api.ts` 每 30s `POST https://multipost.app/api/extension/ping`，带 `Authorization: Bearer <apiKey>` 上报版本/平台列表，响应 `NEW_TASK` 时打开一个 URL；用户在 multipost.app 配置 apiKey 后服务端下发任务。内容必须离开本机。

---

## 2. 为什么不能直接塞进我们的插件系统

`apps/api/src/plugins/plugin.service.ts` 的运行时职责只有三件：扫 `plugins/<id>/manifest.json` → 落 sqlite 的启停/配置 → 按 `capabilities` 做本机桥接探测（HTTP 18472 / PATH 上的 CLI）。**没有任何执行用户代码的机制，也没有浏览器侧能力**（`probe` 是 NestJS 进程发 HTTP，看不到用户浏览器的扩展）。

两条「插件化」的可行形态：

- **包装型（P0 采用）**：新建 `plugins/multipost-publisher/manifest.json`，只承担「入口 + 配置」（目标平台、默认标签、是否自动提交），发布动作由它 `uiSlots` 指向的 Nuxt 页面经浏览器桥接执行。不碰 plugin.service 代码。
- **执行型（P2 备选）**：仿 `plugins/local-agent-bridge` 加一个本机进程（Node + Playwright / ego-browser CDP）跑平台注入函数；这是另起炉灶，不是 MultiPost。

---

## 3. 网页桥接协议（写代码照着抄）

### 3.1 信封（`src/types/external.ts` + `src/contents/extension.ts`）

```ts
// 页面 → 扩展
window.postMessage({
  type: 'request',
  traceId: crypto.randomUUID(),
  action: 'MULTIPOST_EXTENSION_XXXX',   // 必须以 MULTIPOST 开头（MUTLIPOST 拼写也被兼容）
  data: /* 各 action 的载荷 */,
}, window.location.origin ?? '*');

// 扩展 → 页面（监听 window 'message'，event.source === window，按 traceId 配对）
{ type: 'response', traceId, action, code: 0, message: 'success', data }
// 未授权：code: 403, message: 'Untrusted origin', data: null
// 异常：  code: 500, message: err.message
```

### 3.2 信任域名闸门（必须先过）

- 存储：`chrome.storage.local` 的 `trustedDomains`，默认只有 `[{ domain: 'multipost.app' }]`（`background/index.ts` `initDefaultTrustedDomains`）。
- 校验：`background/services/trust-domain.ts` `isTrustedOrigin`。**按 hostname 匹配**（支持 `*.example.com`），忽略端口与协议 → 信任 `localhost` 即覆盖 `http://localhost:3201`、`3202` 等所有端口。
- 未信任时，除 `MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN` 外的所有 action 都被 content script 拦下回 403。
- 流程：页面发 `{ action: 'MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN' }` → 扩展 `chrome.windows.create` 弹 `tabs/trust-domain.html` 确认窗 → 用户点信任后写 `trustedDomains`、页面收到 `{ trusted: true }`。一次确认持久生效。

**探测扩展状态的办法**（因为 `CHECK_SERVICE_STATUS` 也要过信任闸门，不能直接当 ping 用）：

| 发一个任意 `MULTIPOST_EXTENSION_*`（如 `REQUEST_TRUST_DOMAIN`）后 | 结论 |
|---|---|
| 300–800ms 内无任何 response | 没装扩展（或扩展被禁用/页面不在活跃标签） |
| 收到 `code: 403` | 已装，未信任本域名 → 引导点「信任」 |
| 收到 `code: 0` | 已装且已信任，可用 |

### 3.3 可用 action 一览（`src/background/index.ts`）

| action | data | 回包 | 说明 |
|---|---|---|---|
| `MULTIPOST_EXTENSION_CHECK_SERVICE_STATUS` | — | `{extensionId, extensionVersion, edition:'community'}` | 需已信任 |
| `MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN` | — | `{trusted, status?}` | 唯一免信任；弹确认窗 |
| `MULTIPOST_EXTENSION_PLATFORMS` | — | `{platforms:[...]}` | 平台元数据（`injectFunction` 是函数，跨消息序列化会丢，只留 name/type/platformName/injectUrl/tags/accountKey/accountInfo） |
| `MULTIPOST_EXTENSION_GET_ACCOUNT_INFOS` | — | `{accountInfo: Record<accountKey, AccountInfo>}` | 读 `multipost_account_info` 缓存，可能为空 |
| `MULTIPOST_EXTENSION_REFRESH_ACCOUNT_INFOS` | `{isFocused?:boolean}` | `{status:'ok'}` | 弹出扩展自己的刷新窗口去各平台探测登录态，刷新完再读 `GET_ACCOUNT_INFOS` |
| `MULTIPOST_EXTENSION_PUBLISH` | `SyncData` | `{status:'received', extensionId}` | **立即回执**，然后弹 `tabs/publish.html` 窗口（800×600）执行发布 |
| `MULTIPOST_EXTENSION_OPEN_OPTIONS` | — | `{extensionId}` | 打开扩展选项页 |
| `MULTIPOST_EXTENSION_TABS_MANAGER_*` | — | — | **外部不可达**：handler 按 `request.type` 匹配，而外部消息的 `type` 恒为 `'request'` |

### 3.4 `MULTIPOST_EXTENSION_PUBLISH` 内部流程（`src/tabs/publish.tsx` + `src/sync/common.ts`）

1. 页面发 `PUBLISH(SyncData)` → background 存 `currentSyncData` 并弹 `publish.html`。
2. `publish.html` 载入后向 background 发 `PUBLISH_REQUEST_SYNC_DATA` 取回数据，按 `platforms[].name` 含 `ARTICLE` / `DYNAMIC` / `VIDEO` / `PODCAST` 分别预处理（`processArticle` 下载 HTML 里的图片换 blob；`processDynamic/Video/Podcast` 对每个 `FileData.url` 做 `fetch → blob → URL.createObjectURL`，**失败则静默回退原 URL**）。
3. 1 秒后向 background 发 `PUBLISH_NOW(processedData)`。
4. `createTabsForPlatforms`（`src/sync/common.ts`）：**逐平台** `chrome.tabs.create({url: injectUrl})` → 等 `complete` + 再等 3s → `chrome.scripting.executeScript({func: injectFunction, args:[data]})` → 全部标签归到一个蓝色标签组 `MultiPost-HH:MM`。
5. 各平台注入函数：`waitForElement` 轮询/`MutationObserver` 等编辑器 → 填文本（直接改 value 或 `ClipboardEvent paste`）→ `DataTransfer` 塞文件到 `input[type=file]` 触发 change → `isAutoPublish` 时找发布按钮点击。**错误只 `console.error`，没有任何逐平台结果回传**。
6. 后台挂一个 `currentPublishPopup` 窗口，用户可看到已开标签、重载某平台、3 分钟后自动关窗/关标签。

### 3.5 四类内容的数据形状（照此组装）

```ts
interface SyncData {
  platforms: { name: string; injectUrl?: string; extraConfig?: { customInjectUrls?: string[] } | unknown }[];
  isAutoPublish: boolean;
  data: DynamicData | ArticleData | VideoData | PodcastData;
}
interface FileData { name: string; url: string; type?: string; size?: number }

// 动态（小红书图文/微博/视频号动态…）
{ title, content, images: FileData[], videos: FileData[], tags?: string[] }
// 文章（知乎/公众号/掘金…）
{ title, digest, cover: FileData, htmlContent, markdownContent, images?: FileData[], tags?: string[], category?, original?, allowComment? }
// 视频（抖音/B站/视频号/小红书视频…）
{ title, content, video: FileData, cover?: FileData, verticalCover?, horizontalCover?, tags?: string[], category?, collectionId?, description?, scheduledPublishTime?, original? }
// 播客
{ title, description, audio: FileData, cover?: FileData, tags? }
```

平台名（`name`）必须带类型前缀，`accountKey` 用于对账号（bilibili/douyin/rednote/weibo/zhihu/x/youtube/tiktok/kuaishou/weixin 等，见 `src/sync/account.ts` 的 `refreshAccountInfoMap`）。

---

## 4. 接到我们系统：缺口与补法

| # | 缺口 | 现状（证据） | 补法 |
|---|---|---|---|
| G1 | 扩展默不信任 localhost | 默认 `trustedDomains=['multipost.app']`；403 Untrusted origin | 前端「连接浏览器扩展」按钮走 `REQUEST_TRUST_DOMAIN` 弹确认窗一次；状态条显示「已连接 / 未信任 / 未安装」三态 |
| G2 | **媒体 URL 拿不到**：注入函数在平台页上下文 `fetch(file.url)`，不带 cookie | `apps/api/src/production/production.service.ts:254` 产物 URL 是 `/api/workspaces/:id/production/output/:name`，`WorkspaceGuard` 校验 metadream_sid cookie（`common/workspace.guard.ts`），跨源无 cookie 会 403 | 新增 `apps/api/src/publish/publish-public.controller.ts`：`GET /api/publish/media/:token`，token = HMAC(workspace_id, 相对文件路径, exp) 短期有效；**无 cookie 鉴权**、`Access-Control-Allow-Origin: *`、支持 `Range` 206、`Cache-Control: private, max-age`。URL 用 `window.location.origin` 拼（dev 是 `:3201`，默认 `:3101` 来自 `nuxt.config.ts`/`launch.json`，不要写死）。https 平台页 fetch `http://localhost:3201` 不会被混合内容拦截（localhost 是可信源）；待实测 |
| G3 | 发布结果不可见 | 外部回执只有 `{status:'received'}`；结果只在扩展弹窗里；tabs manager 外部不可达 | P0 在 `publish_jobs` 里如实记 `sent`（不假称 success），前端文案「已交给扩展，请在浏览器里确认」；P1 fork 加结果回传 |
| G4 | 内容 → SyncData 映射 | 成片 job 有 `title/script/output_url/ratio`（`docs/PRODUCTION_MODULE.md`）；一稿多吃有 `format/title/body/images` + `/repurpose/:rid/preview` HTML（`repurpose.service.ts`）；稿件有 `title/body` | 见 §4.1 映射表 |
| G5 | **`/publish` 路由已被占** | `apps/web/app/pages/publish.vue` 是 STAGE 06「复盘」，`STAGE_META` 里 `key:'review', path:'/publish'`（`workspaces/templates.ts:232`） | 一键发布不叫 `/publish`：用 `/distribute`（分发），先做成组件 Drawer 挂在成片成功卡 / 一稿多吃结果 / 稿件详情上；暂时不动 STAGE_META |
| G6 | 插件化包装 | 插件中心有 `uiSlots` + manifest settings + 详情页（`docs/PLUGIN_CENTER_V2.md`） | `plugins/multipost-publisher/manifest.json`：`capabilities: ['publish.browser-extension','publish.video','publish.article','publish.dynamic']`（**不要**带 `local.`/`offline`/`bridge`，否则会被 `needBridge` 拉去探测 18472 端口）；`uiSlots` 放 `section:'flow'` 或 `resources` 指向 `/distribute`；settings 只做默认值（`默认平台` 用逗号分隔 string，因为 settings 表单没有多选）、`默认自动提交` boolean、`默认标签` string。probe 是服务端探测，看不到浏览器扩展——页面内自行探测，不依赖 probe |

### 4.1 内容映射表

| 来源 | SyncData.data | 说明 |
|---|---|---|
| 成片 job（`production`） | `VideoData`：`video:{name: output_name, url: signed(output_url), type:'video/mp4'}`，`title`，`content`=口播稿（脚本），`tags`，`cover` 若 04 封面有产物则补，否则先不发需封面的平台（如抖音视频、B站） | 目标平台取 `VIDEO_*` |
| 一稿多吃 · 公众号长文（wechat） | `ArticleData`：`title`、`markdownContent = body`、`htmlContent = GET /repurpose/:rid/preview` 返回的 HTML、`digest`（正文前 100 字）、`cover`（同 workspace 封面/图卡） | 目标平台取 `ARTICLE_*`（知乎/掘金/CSDN…；`ARTICLE_WEIXIN` 自身流程特殊，见其注入函数） |
| 一稿多吃 · 小红书图文（xiaohongshu） | `DynamicData`：`title`（≤20 字截断）、`content = body`、`images`（图卡：若 `images` 里是 base64/URL 需先落盘成文件再签名；`cover` 同理）、`tags` | 目标平台取 `DYNAMIC_REDNOTE` 等 |
| 稿件定稿（`contents`） | `DynamicData`：`title`、`content`、`tags` | 目标平台取 `DYNAMIC_*` |

> 所有 `FileData.url` 必须是 G2 的签名公开 URL；一稿多吃 `images` 若存的是 base64 data URL，得先给 `publish` 模块加个「落盘 + 签名」入口，或前端 `dataURL→Blob→POST /api/publish/assets` 上传（同签 URL 体系）。

### 4.2 P0 文件清单

```
apps/api/src/publish/publish.module.ts
apps/api/src/publish/publish.controller.ts         # POST /workspaces/:id/publish/jobs  (记录), GET 列表, PATCH :id/status
apps/api/src/publish/publish-public.controller.ts  # GET /api/publish/media/:token  (无 cookie, CORS *, Range)
apps/api/src/publish/publish.service.ts            # publish_jobs 表 + HMAC 签/验 + 公共文件流
apps/api/src/app.module.ts                         # 注册 PublishModule
apps/web/app/composables/useMultiPostBridge.ts     # 信封/traceId/超时/探测/信任/平台/账号/PUBLISH
apps/web/app/components/PublishDrawer.vue          # 选来源→选平台(按类型过滤)→账号状态→编辑标题正文标签→半自动/自动→发送
apps/web/app/pages/distribute.vue                  # 插件入口页 + 发布记录（publish_jobs）
plugins/multipost-publisher/manifest.json          # 插件包装（入口 + 默认配置）
```

`publish_jobs` 字段建议：`id, workspace_id, source_type('production'|'repurpose'|'content'), source_id, platforms JSON, is_auto_publish INTEGER, status('sent'), error TEXT, created_at, updated_at`。P0 状态只有 `sent`；发送前扩展未就绪/未信任直接不建 job。

---

## 5. 三阶段路线

### P0 · 网页桥接（1–2 天，不改扩展）

1. `useMultiPostBridge.ts`：postMessage 信封 + 探测三态 + `REQUEST_TRUST_DOMAIN` 信任引导 + `PLATFORMS` / `GET_ACCOUNT_INFOS` / `REFRESH_ACCOUNT_INFOS` / `PUBLISH` 封装，统一 8s 超时（PUBLISH 只等接收回执）。
2. 后端 `publish` 模块：`publish_jobs` + 签名媒体路由（§4.2）。
3. `PublishDrawer.vue` 挂在成片成功卡（`pages/production.vue`）、一稿多吃结果区（`pages/repurpose.vue`）、稿件详情；`PublishDrawer` 顶部状态条：未安装 / 未信任（点此授权）/ 已连接（显示扩展版本、已登录账号数）。
4. `plugins/multipost-publisher/manifest.json` + `/distribute` 页面（发布记录）。
5. 默认 `isAutoPublish=false`（只填表，用户在平台页点发布），设置里显式打开才自动提交。

**验收**：Chrome 装 MultiPost → 打开 `http://localhost:3201/distribute` → 点连接（扩展弹窗点信任）→ 选一条成片 → 选 `VIDEO_REDNOTE` + `VIDEO_DOUYIN` → 发送 → 浏览器出现蓝色标签组 `MultiPost-HH:MM`，小红书/抖音创作页已填好视频标题/简介/标签（半自动）或已提交（自动）。`curl -i http://localhost:3201/api/publish/media/<token>` 返回 200 + `access-control-allow-origin: *` + `accept-ranges: bytes`；`Range: bytes=0-1023` 返回 206。

### P1 · fork 自有构建（1–2 周，Apache-2.0 允许）

- **位置**：独立仓库 `/Applications/MyMedia/project/multipost-extension`（**不要**放进 metadream monorepo，`pnpm-workspace.yaml` 的 `apps/*` 不会抓但它自带 `pnpm-workspace.yaml` 和 lockfile，放外面最省事）；保留 `LICENSE`，修改文件按现状标注 "Modified for ..."。
- **必改**：
  1. `initDefaultTrustedDomains` 默认加 `localhost`、`127.0.0.1`（或保留确认窗，二选一）。
  2. **结果回传**：在 `injectScriptsToTabs` 里用 `chrome.scripting.executeScript(...).then(result => ...)` 包一层 try/catch（并在每个 `injectFunction` 调用外包 `Promise.race` 超时），把 `{platform, ok, reason}` `chrome.runtime.sendMessage` 给 background；background 存内存 map + 新增 `MULTIPOST_EXTENSION_GET_PUBLISH_RESULTS` 供宿主页轮询。前台 `PublishDrawer` 把 job 状态从 `sent` 更新为逐平台 `success/failed(reason)`。
  3. **自建任务队列（服务端排期）**：把 `src/background/services/api.ts` 的 `host` 改成我们的 API，`ping()` 改为 `POST /api/publish/extension/ping`，body 带 `extensionClientId` + 平台/账号快照；我们后端返回 `{action:'NEW_TASK', task: SyncData}` 时扩展直接执行（不需要 apiKey，用一次配对 token）。这正好复刻它给官方云用的机制，但服务端在我们自己手里 → 支持「排期发布」。
  4. 去掉 `starter(30000)` 里对 multipost.app 的任何上报；删 `apiKey` 相关 UI/逻辑；`link-extension` 可删。
  5. `host_permissions` 视需要加 `http://localhost/*`、`http://127.0.0.1/*`（若实测 blob 转换在注入端 fetch 失败，也可直接在 `processFile` 出错时保留原 URL——现状已是如此回退）。
  6. 可选：裁剪 `*InfoMap` 到我们用的平台白名单（抖音/小红书/视频号/B站/知乎/公众号/微博/头条），构建体积和弹窗都轻。
  7. 重命名/品牌（`package.json` 的 name/displayName、图标），内部加载 unpacked 或企业策略分发。
- **构建**：`pnpm install` → `pnpm build`（`plasmo build && plasmo package`）产 `build/chrome-mv3-prod` 与 zip。

### P2 · 学它做本地自动化兜底（按需，不推荐全量）

- 复用思路：`src/sync/<type>/<platform>.ts` 的注入函数是**纯 DOM + fetch**（`grep chrome.` 仅一条注释），可以不改逻辑地挪进 Playwright `page.evaluate(fn, data)` / ego-browser CDP 的页面里跑；配套 `waitForElement`、`DataTransfer` 上传、`ClipboardEvent` 粘贴是现成范式。
- 形态：`plugins/publish-agent`（单机进程 + 持久化 Chrome profile + 我们自己的任务队列），能力对齐 `local-agent-bridge` 的 `probe`。优点：不依赖用户开扩展、能服务端闭环；缺点：要自己长期追 110 个平台 DOM 改版——这正是 MultiPost 的护城河。**只 cherry-pick 1–2 个核心平台**（抖音视频、小红书图文）作为无扩展兜底即可。

---

## 6. 风险与约束

- **平台改版即挂**：注入函数全是 DOM 选择器，MultiPost 靠社区持续修；fork 后要跟上游同步（定期 merge `main`）。
- **风控/频控/验证码**：自动提交（`isAutoPublish=true`）遇到滑块、二次验证会卡在平台页；P0 默认半自动（只填充）正是为此。
- **一浏览器 profile 每平台一个登录账号**；多账号需多 profile。
- **平台限制差异大**：视频必须带 `cover`、抖音视频要 `video`+`cover`、小红书图文标题 ≤20 字、微信文章走 `ARTICLE_WEIXIN` 的草稿流程等——每个平台上架前按下表实测一遍再进白名单。
- **串行 + 3 秒等待**：多平台一次 5 个平台 ≈ 20–30 秒才全部注入完；弹窗有 3 分钟自动关闭。
- **扩展是浏览器侧能力**：用户必须开着装了扩展的浏览器且停在我们的页面；纯服务端定时发布必须走 P1 的「扩展轮询」或 P2。
- **数据边界**：只走 `window.postMessage` 本地通道，不经过 multipost.app；P0 用商店版扩展时注意它的 `ping()` 会把平台列表/登录状态上报给 multipost.app（`apiKey` 为空时 `ping` 直接 return，不上报——`api.ts` 里 `if (!apiKey) return`）。自建 fork 则完全没有。

---

## 7. 协议速查（浏览器控制台可先手动验）

```js
// 1) 信任本机来源（会弹扩展确认窗，点信任）
window.postMessage({ type:'request', traceId:'t1', action:'MULTIPOST_EXTENSION_REQUEST_TRUST_DOMAIN' }, location.origin);

// 2) 看平台
window.postMessage({ type:'request', traceId:'t2', action:'MULTIPOST_EXTENSION_PLATFORMS' }, location.origin);

// 3) 看已登录账号（空则先发 REFRESH_ACCOUNT_INFOS 弹扩展刷新窗）
window.postMessage({ type:'request', traceId:'t3', action:'MULTIPOST_EXTENSION_GET_ACCOUNT_INFOS' }, location.origin);

// 4) 发一条图文到小红书（半自动：只填不提交）
window.postMessage({ type:'request', traceId:'t4', action:'MULTIPOST_EXTENSION_PUBLISH', data: {
  platforms: [{ name: 'DYNAMIC_REDNOTE' }],
  isAutoPublish: false,
  data: { title:'测试标题', content:'正文', tags:['测试'], images:[{ name:'a.png', url:'http://localhost:3201/api/publish/media/<token>', type:'image/png' }] }
}}, location.origin);

// 收响应
window.addEventListener('message', e => { if (e.data?.type === 'response') console.log(e.data); });
```

```bash
# 签名媒体路由验收（token 由 publish.service 生成）
curl -si 'http://localhost:3201/api/publish/media/<token>' | head -15
# 期望: 200 · access-control-allow-origin: * · accept-ranges: bytes · content-type: video/mp4
curl -si -H 'Range: bytes=0-1023' 'http://localhost:3201/api/publish/media/<token>' | head -8   # 期望 206
```
