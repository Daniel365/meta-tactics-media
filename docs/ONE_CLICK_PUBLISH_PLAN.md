# 创作流程「一键发布」与账号绑定实现方案

> 日期：2026-12-16 ｜ 前置：`docs/MULTIPOST_PUBLISH_PLAN.md`（可行性结论 + 浏览器扩展桥接协议，本文不重复协议细节，只写落地设计）
> 取证：本仓库 `apps/web/app/lib/nav-config.ts`、`pages/today.vue`、`pages/{writing,production,repurpose,publish}.vue`、`components/WorkspaceRulesPanel.vue`、`apps/api/src/workspaces/templates.ts`、`common/catalog/catalog.ts`、`compliance/*`、`review/*`、`storage/storage.service.ts`；MultiPost 克隆于 `/tmp/multipost-probe`（v1.5.1）。

---

## 0. 规划摘要

1. **流程位置**：在 01 选题 → 02 成稿 → 03 成片 → 04 视频封面 → 05 一稿多吃 之后新增 **06 发布** 阶段（stage key `distribute`，页面 `/distribute`，复盘顺延 07）。页面是「发布工作台」：顶部「发布准备」三步面板（安装扩展指引 / 绑定账号侧边栏 / 指纹浏览器指引）+ 可发布内容 + 发布记录；同时在 03 成片成功卡、05 一稿多吃结果面板、02 成稿定稿区放「发布」按钮，统一打开 `PublishDrawer`。
2. **账号绑定的本质不是存 cookie**：发布靠浏览器扩展（MultiPost）在平台页操作，登录态一直在用户浏览器里；我们**不存任何 cookie / 密码 / token**。绑定只是把「本工作台在某平台的发布身份」记下来：平台 + 扩展返回的 `accountId / nickname / avatarUrl / profileUrl`，用于展示「会发到哪个号」、发布前比对「浏览器当前登录的还是不是这个号」、给发布记录归因。
3. **账号可识别性要如实标注**：MultiPost 的 `refreshAccountInfoMap`（`src/sync/account.ts`）只有 16 个 `accountKey` 有账号 getter，8 个可发布的目录平台里只有 **抖音 / 小红书 / B 站** 能自动识别；**视频号 / 公众号 / 快手 / 微博 / 知乎** 没有 getter → 只能手动绑定（手填昵称，发布前无法校验登录身份）。UI 必须区分 `自动识别` 与 `手动绑定（不可校验）` 两种来源。
4. **P0 不改扩展**：发布回来后扩展只给 `{status:'received'}` 回执（详见可行性文档 §3.4），所以发布记录逐平台状态是 `sent`（已交给扩展，无回执），不伪造 success；P1 fork 扩展后再补逐平台结果回传与重试。
5. **合规预检接现有 `ComplianceService`**：发布前按目标平台跑 `compliance/check`，`verdict='blocked'` 阻断、`'review'` 警告；`wechat` 在 catalog 里 `supportCompliance: false`，跳过不拦。
6. 命名避坑：现有 `/publish` 路由已经是 06 复盘页（`pages/publish.vue`、`STAGE_META.review.path='/publish'`），模型路由/技能面里的 `publish` key 语义也是「发布复盘」（`route-keys.ts`、`skill.entity.ts`）。所以新阶段的 key / 路由用 `distribute`，**不复用 `publish`**。

---

## 1. 目标与范围

**In scope（P0）**

- 8 个 `supportPublish: true` 的目录平台：抖音、小红书、视频号、公众号、B站、快手、微博、知乎（`catalog.ts`）。
- 三类可发布来源：成片（`production_jobs`，成功态）、一稿多吃产出（`repurpose_outputs`）、稿件（`contents`）。
- 账号：扩展连接 → 检测浏览器账号 → 绑定/改绑/解绑 → 发布前防串号校验。
- 发布：内容 → 平台映射、素材签名 URL、合规预检、半自动（默认，只填表）与自动提交两种模式、发布记录。
- 插件化包装：`plugins/multipost-publisher/manifest.json`（入口 + 默认配置）。

**Out of scope（P1+）**

- 逐平台成功/失败回执、失败原因、单平台重试（需 fork 扩展，见可行性文档 §5 P1）。
- 服务端定时排期 / 无人值守发布（同上，走「扩展轮询自建任务队列」）。
- 发布后自动写复盘账号、抓作品数据。
- 一浏览器多账号并行（一个浏览器 profile 每平台只有一个登录态；多账号 = 多 profile）。

---

## 2. 创作流程改造：新增 06 发布

### 2.1 阶段与编号（6 处必须同改，防漂移）

序号/文案目前散在 5 个文件里（`STAGE_META`、`nav-config`、`today.vue`、`WorkspaceRulesPanel.vue`、各页 `StageNotice`），新增阶段要一起改：

| 文件 | 改动 |
|---|---|
| `apps/api/src/workspaces/templates.ts` | `StageKey` 加 `'distribute'`；5 个模板 `stages` 各加 `distribute: true`；`STAGE_META` 在 `repurpose` 后插 `{ key: 'distribute', index: '06', label: '发布', path: '/distribute', rule: 'publish_rules' }`，`review` 的 `index` 改 `'07'`（`rule` 字段目前无消费方，占位即可） |
| `apps/web/app/lib/nav-config.ts` | `NAV_TREE.flow` 在 `repurpose` 后插节点：`{ key: 'distribute', label: '发布', path: '/distribute', index: '06', icon: 'send', stage: 'distribute', subtitle: '绑定账号，把成片/长文/图文一键发到平台', keywords: ['发布','分发','publish','distribute','一键发布'] }`；`review.index` 改 `'07'`；文件头注释 `'01'..'06'` 改 `'01'..'07'` |
| `apps/web/app/lib/nav-icons.ts` | 白名单里没有 send/upload/share 类图标：新增 `import { Send } from 'lucide-vue-next'` 并在 `NAV_ICONS` 加 `send: Send`（注释里「创作流程 01-06」同步改 01-07） |
| `apps/web/app/pages/today.vue` | `allSteps` 在 05 后插 `{ index: '06', label: '发布', hint: '绑定平台账号，把成片和图文一键发出去', to: '/distribute', stage: 'distribute' }`；复盘改 `07` |
| `apps/web/app/components/WorkspaceRulesPanel.vue` | `stageList` 插 `{ key: 'distribute', index: '06', label: '发布' }`；`review` 改 `{ index: '07' }` |
| `apps/web/app/pages/publish.vue` | `<StageNotice v-if="!stageOn" index="06" label="复盘" />` → `index="07"` |

老工作台兼容：`stage_enabled` 里没有 `distribute` 键，前端 `stageEnabled()`（`composables/useSession.ts:158`）对 `undefined` 返回 `true` → 默认开启，无需数据迁移。后端 `settings()` 对缺键同样走前端默认。

### 2.2 入口

- **新页面 `/distribute`（发布工作台）**，三块：
  1. 顶部状态条（复用 `useMultiPostBridge`）：未安装扩展 / 已安装未信任（点此授权）/ 已连接（显示扩展版本）。未连接时不展示发布操作，只给引导。
  2. 「发布准备」区：`PublishSetupPanel.vue` 三个按钮——① 安装扩展指引（`PublishExtensionGuideDialog.vue` 弹窗：Chrome / Edge 商店链接、GitHub Releases 离线包、连接与授权步骤，内置扩展状态与重新检测/授权）；② 绑定账号（`PublishAccountBindDrawer.vue` 右侧侧边栏，内嵌 `PublishAccountPanel.vue`，见 §3.4）；③ 指纹浏览器（`PublishFingerprintBrowserDialog.vue` 弹窗：AdsPower / 比特浏览器 / MoreLogin 环境管理 + 为什么需要、常见工具、环境隔离操作顺序与注意事项）。发布抽屉内的「安装指引 / 指纹浏览器 / 管理账号绑定」复用同一组组件，不跳页。
  3. 「可发布内容」列表：成片成功 job、一稿多吃产出、定稿稿件，最近 20 条，每行一个「发布」按钮 → 打开 `PublishDrawer`。
  4. 「发布记录」：`publish_jobs` 最近 30 条，逐平台状态徽标。
- **内联「发布」按钮**（打开同一个 `PublishDrawer`，预填 `source_type/source_id`）：
  - `pages/production.vue` 成功卡的操作行（现在有 下载 MP4 / 下载字幕，加一个 `发布`）。
  - `pages/repurpose.vue` 结果面板 `#actions`（现在有 复制富文本 / 下载排版 HTML，加一个 `发布`）。
  - `pages/writing.vue` 定稿操作区（定稿后出现 `发布`）。

### 2.3 插件化包装

`plugins/multipost-publisher/manifest.json`：

```json
{
  "id": "multipost-publisher",
  "name": "浏览器一键发布",
  "version": "1.0.0",
  "description": "通过浏览器扩展把成片 / 长文 / 图文发布到已绑定的平台账号。登录态留在浏览器，本系统不保存任何平台凭据。",
  "author": "元弈梦媒内置",
  "capabilities": ["publish.browser-extension", "publish.video", "publish.article", "publish.dynamic"],
  "uiSlots": [{ "section": "flow", "label": "一键发布", "path": "/distribute", "order": 60, "badge": "插件" }],
  "page": { "title": "浏览器一键发布", "description": "账号绑定 + 发布工作台，走浏览器扩展通道。" },
  "settings": [
    { "key": "default_mode", "label": "默认发布模式", "type": "select", "default": "fill",
      "options": [{ "value": "fill", "label": "只填写，不自动提交（推荐）" }, { "value": "auto", "label": "自动提交发布" }],
      "help": "半自动=扩展把标题/正文/媒体填进平台发布页，你核对后自己点发布；自动=扩展自己点发布按钮。" },
    { "key": "default_tags", "label": "默认话题标签", "type": "string", "default": "", "help": "逗号分隔，发布面板会预填，可改。" }
  ]
}
```

注意 `capabilities` **不要**出现 `local.` / `offline` / `bridge` 字样：`plugin.service.ts` 的 `needBridge()` 会把插件拉去探测 `127.0.0.1:18472`，而这个插件不需要服务端探测（扩展在线状态由页面内 `useMultiPostBridge` 自己判断）。

---

## 3. 账号绑定（核心）

### 3.1 概念：绑定 = 路由记录，不是凭据

```
浏览器（用户自己的）                          元弈梦媒
┌─────────────────────────────┐      ┌──────────────────────────┐
│ 平台 A 的登录 cookie（不动）   │      │ publish_accounts 表        │
│ MultiPost 扩展探测到的账号信息 │─读取→│ platform + account_id     │
│  accountInfo[accountKey]     │      │ + nickname + avatar       │
└─────────────────────────────┘      │ + detect_source           │
        ▲                               └──────────────────────────┘
        │ postMessage: GET_ACCOUNT_INFOS / REFRESH_ACCOUNT_INFOS
  我们的 /distribute 页面
```

- 发布时真正用的是浏览器里那个登录态；我们库里只记「这个工作台在这个平台绑的是哪个账号」。
- 不存 cookie、密码、token；平台凭证从未离开浏览器。
- 绑定是 **workspace 级**（与 `review_accounts` 一致，成员共享；`bound_by` 记谁绑的）。不同成员用各自浏览器时，靠 §3.5 的实时比对防串号。

### 3.2 数据表

```sql
CREATE TABLE IF NOT EXISTS publish_accounts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL,          -- 目录 key：douyin|xiaohongshu|wechat_channels|wechat|bilibili|kuaishou|weibo|zhihu
  mp_account_key TEXT NOT NULL,    -- MultiPost accountKey：douyin|rednote|weixinchannel|weixin|bilibili|kuaishou|weibo|zhihu
  account_id TEXT DEFAULT '',      -- 扩展 AccountInfo.accountId；手动绑定为 ''
  nickname TEXT NOT NULL,          -- 展示名（自动=username；手动=用户填）
  avatar_url TEXT DEFAULT '',
  profile_url TEXT DEFAULT '',
  detect_source TEXT NOT NULL DEFAULT 'manual',  -- 'extension' | 'manual'
  bound_by TEXT,                   -- auth.userIdForSid(sessionCandidates(req, 'user'))
  created_at TEXT, updated_at TEXT,
  UNIQUE(workspace_id, platform)   -- P0：每工作台每平台一条；改绑 = UPSERT
);
```

建表放 `publish.service.ts` 的 `onModuleInit`（与 `plugin.service.ts` 同款 `CREATE TABLE IF NOT EXISTS`），不动 `storage.service.ts` 大 SCHEMA。工作台删除清理：把 `publish_accounts`、`publish_jobs`、`publish_job_items` 加进 `workspaces.service.ts:366` 的 `tables` 列表。

### 3.3 平台 ↔ MultiPost 映射（唯一来源：`apps/api/src/publish/publish.platforms.ts`）

| 目录平台 key | 名称 | `mp_account_key` | 扩展能自动识别账号？ | 可发布的内容形态 → MultiPost 平台名 |
|---|---|---|---|---|
| `douyin` | 抖音 | `douyin` | ✅（`getDouyinAccountInfo`） | `VIDEO_DOUYIN`、`DYNAMIC_DOUYIN` |
| `xiaohongshu` | 小红书 | `rednote` | ✅（`getRednoteAccountInfo`） | `DYNAMIC_REDNOTE`、`VIDEO_REDNOTE` |
| `wechat_channels` | 视频号 | `weixinchannel` | ❌ 无 getter | `VIDEO_WEIXINCHANNEL`、`DYNAMIC_WEIXINCHANNEL` |
| `wechat` | 公众号 | `weixin` | ❌ 无 getter | `ARTICLE_WEIXIN`、`DYNAMIC_WEIXIN` |
| `bilibili` | B站 | `bilibili` | ✅（`getBilibiliAccountInfo`） | `VIDEO_BILIBILI`、`ARTICLE_BILIBILI`、`DYNAMIC_BILIBILI` |
| `kuaishou` | 快手 | `kuaishou` | ❌ 无 getter | `VIDEO_KUAISHOU`、`DYNAMIC_KUAISHOU` |
| `weibo` | 微博 | `weibo` | ❌ 无 getter | `DYNAMIC_WEIBO`、`ARTICLE_WEIBO`、`VIDEO_WEIBO` |
| `zhihu` | 知乎 | `zhihu` | ❌ 无 getter | `ARTICLE_ZHIHU`、`DYNAMIC_ZHIHU`、`VIDEO_ZHIHU` |

「能自动识别」的判据：钥匙在 MultiPost `src/sync/account.ts` 的 `refreshAccountInfoMap` 里。该 map 共 16 个 key（x、tiktok、douyin、rednote、bilibili、qie、chejiahao、dewu、yiche、sohu、netease、dayu、alipay、yidian、pinduoduo、vivovideo）。其余平台 `refreshAccountInfo(accountKey)` 直接 `removeAccountInfo` 并返回 null → `GET_ACCOUNT_INFOS` 里根本不会有这些 key。

> 映射表前后端共用：后端 `publish.platforms.ts` 导出 `PUBLISH_PLATFORMS`（含 `{ key, label, mpAccountKey, detectable, targets: { video?: string, article?: string, dynamic?: string } }`），并**挂到 `GET /api/workspaces/:id/publish/meta`**（或 preflight 响应）下发前端；前端 `PublishDrawer` / 面板不硬编码平台名单，遵守 catalog 单一来源约定。

### 3.4 绑定流程与 UI 状态

```
[未连接扩展] ──点「连接浏览器扩展」──► REQUEST_TRUST_DOMAIN 弹窗确认 ──► [已连接]
[已连接] ──点「检测浏览器账号」──► REFRESH_ACCOUNT_INFOS {isFocused:true}
        → 扩展弹 refresh-accounts 窗口（对 16 个有 getter 的平台并行 fetch 平台接口）
        → 前端每 1.5s 轮询 GET_ACCOUNT_INFOS（最长 45s，用户也可点「检测完成」提前结束）
        → accountInfo map 归一为 { [catalogPlatform]: { accountId, username, avatarUrl, profileUrl } }
        → 平台卡片显示「浏览器检测到 @昵称」→ 用户点「绑定」
```

**每个平台卡片的状态机**（`PublishAccountPanel.vue`）：

| 状态 | 条件 | 展示 / 操作 |
|---|---|---|
| `unbound-detectable-offline` | 未绑定 + 可识别平台，本次没检测到账号 | 「未检测到该平台登录账号，请在浏览器登录后重新检测」 |
| `unbound-detectable-found` | 未绑定 + 可识别平台，检测到 `@X` | 头像+昵称 + 按钮「绑定 @X」→ `POST /publish/accounts`（`detect_source:'extension'`） |
| `unbound-manual` | 未绑定 + 不可识别平台 | 按钮「手动绑定」→ 弹窗填昵称（选填主页链接）→ `POST`（`detect_source:'manual'`, `account_id:''`） |
| `bound-ok` | 已绑定 + 本次检测结果与 `account_id` 一致（或平台不可识别跳过比对） | 头像+昵称+绑定时间 + 「重新绑定」「解除绑定」 |
| `bound-mismatch` | 已绑定 + 本次检测到 `@live` 且 `live.accountId !== bound.account_id` | 黄色提示「浏览器当前登录 @live，与绑定的 @bound 不一致」+ 「改绑为 @live」+ 「解除绑定」 |
| `bound-offline` | 已绑定 + 可识别平台，本次检测不到账号 | 黄色提示「浏览器当前未登录该平台」+ 「重新检测」 |

- **不自动绑定**：扩展里有什么账号就静默写库会把随手登录的号绑定进工作台；必须用户点「绑定」才落库。
- 手动绑定的 5 个平台卡片常驻灰色小字「该平台扩展不支持识别账号，无法校验当前登录」。
- 卡片排序：`enabledPlatforms` 里的 `supportPublish` 平台在前，其余可发布平台折叠在「更多平台」里（`platform_config.enabledPlatforms` 来自 `workspace_settings`）。

### 3.5 发布前账号校验（防串号）

点「一键发布」后、真正调扩展 `PUBLISH` 之前，前端再调一次 `GET_ACCOUNT_INFOS`（只读缓存，不弹窗、不刷新）：

| 绑定来源 | 判定 | 结果 |
|---|---|---|
| `detect_source='extension'` 且 `account_id` 非空 | `live = accountInfo[mp_account_key]` 不存在 | **阻断**：`账号不匹配`——「浏览器当前未登录{平台}，请先登录并重新检测账号」 |
| 同上 | `live.accountId !== bound.account_id` | **阻断**：`account_mismatch`——「浏览器当前登录的是 @{live.username}，绑定的是 @{bound.nickname}。请切换账号，或先改绑」 |
| 同上 | `live.accountId === bound.account_id` | 通过 |
| `detect_source='manual'`（5 个无 getter 平台） | 无 `accountInfo[mp_account_key]` 可比较 | 通过，但请求里带 `account_verified:false`，UI 与发布记录标「未校验」 |
| 任意 | 该平台未绑定 | 从目标平台里不可选 / preflight 报 blocker `account_unbound` |

校验只用「浏览器缓存里的最近一次检测结果」。若用户想强制刷新 → 引导点「检测浏览器账号」。

### 3.6 与复盘账号的关系（P0 不做强关联）

- `review_accounts`（复盘）是「按 handle 导入作品数据」，`publish_accounts` 是「发布身份」，两者字段与用途不同；P1 可在发布成功后提供「把该账号登记到复盘」的一键入口（用 `nickname`/`profile_url` 预填），P0 不建外键、不自动写入。

---

## 4. 发布流程

### 4.1 来源 → SyncData 映射

| source_type · 来源表 | SyncData.data | 可用平台 | 素材说明 |
|---|---|---|---|
| `production` · `production_jobs`（`status='success'`） | `VideoData`：`title`、`content = script`（口播稿）、`video:{name: output_name, url: 签名URL, type:'video/mp4'}`、`tags`（default_tags + 可改）、`cover`（封面页产物，缺省发布时自动渲染的 PNG） | 有 `targets.video` 的平台（抖音/小红书/视频号/B站/快手/微博/知乎） | mp4 是真实产物（`apps/api/data/production/<ws>/<output_name>`）。04 封面页生成的封面也落在 `data/publish/<ws>/cover_<hash>.png`（`cover_projects.images[].file`）；发布成片时若封面页有同标题或同文稿且同比例的封面就沿用，否则由 `cover.renderer.ts` 按成片 `ratio` 渲染深色「大字压边」封面（短边 1080） |
| `repurpose` · `repurpose_outputs`（`format='wechat'` 等长文） | `ArticleData`：`title`、`markdownContent = body`、`htmlContent = GET /repurpose/:rid/preview` 的 HTML（服务端 `renderHtml`）、`digest = body 前 100 字`、`cover`（发布时自动渲染的 PNG） | 有 `targets.article` 的平台（知乎/B站专栏/微博/公众号） | 浅色「纸张」封面（短边 1080）：选了公众号用 2.35:1 头图，否则 16:9 |
| `repurpose` · `repurpose_outputs`（`format='xiaohongshu'`） | `DynamicData`：`title`、`content = body`、`images = [{name:'card-01.png', url: 签名直链, type:'image/png', size}]` | 有 `targets.dynamic` 的平台 | 文字卡（`repurpose.service.ts` xhsCards 产出的 `{heading,text}` + 产物 theme / 首张卡的 ratio）在 `POST /publish/jobs` 时由 `xhs-cards.renderer.ts` 用 `@resvg/resvg-js` 渲染成 PNG，落盘 `data/publish/<ws>/xhs_<hash>_NN.png` 后签 `dir='publish'` 的媒体直链。文件名按「文案+比例+主题+版式版本」哈希，重复发布/重试复用已渲染文件。preflight 给 warning `cards_rendered`（附张数与比例） |
| `content` · `contents`（定稿） | `DynamicData`：`title`、`content = body`、`tags` | 有 `targets.dynamic` 的平台 | 纯文字动态（微博/知乎想法等），无媒体 |

> 标题/正文/标签可在 `PublishDrawer` 里改，提交时作为 `overrides` 落进 `publish_jobs.payload` 快照。

### 4.2 数据表

```sql
CREATE TABLE IF NOT EXISTS publish_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_type TEXT NOT NULL,     -- production | repurpose | content
  source_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'fill',   -- fill（半自动）| auto（自动提交）
  payload TEXT NOT NULL,         -- 实际提交的 SyncData 快照 JSON（含签名 URL 模板）
  status TEXT NOT NULL,          -- pending | sent | failed（P1 增加 partial | done）
  error TEXT DEFAULT '',
  created_by TEXT,
  created_at TEXT, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS publish_job_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  platform TEXT NOT NULL,        -- 目录 key
  mp_platform TEXT NOT NULL,     -- 如 VIDEO_DOUYIN
  mp_account_key TEXT NOT NULL,
  account_id TEXT DEFAULT '',    -- 绑定的发布账号 id 快照（未绑为空）
  account_verified INTEGER DEFAULT 0,  -- 0=未校验(手动绑定) 1=校验通过
  status TEXT NOT NULL,          -- pending | sent | failed（P1 增加 success | failed(reason)）
  error TEXT DEFAULT '',
  updated_at TEXT
);
```

### 4.3 接口（均挂 `WorkspaceGuard`，`/api/workspaces/:id/publish/...`）

| 方法 | 路径 | 请求 | 返回 / 说明 |
|---|---|---|---|
| GET | `/publish/meta` | — | `{ platforms: PUBLISH_PLATFORMS, contentTypes }`：平台映射 + 可识别标记，前端只消费不硬编码 |
| GET | `/publish/accounts` | — | `{ accounts: [...] }` 绑定列表（含 platform、昵称、头像、detect_source、bound_at） |
| POST | `/publish/accounts` | `{ platform, account_id?, nickname, avatar_url?, profile_url?, detect_source }` | 校验 platform ∈ 8、detect_source ∈ `extension\|manual`、extension 必须带 account_id → UPSERT `(workspace_id, platform)`，`bound_by = userIdForSid` |
| DELETE | `/publish/accounts/:aid` | — | 解绑（校验归属 workspace） |
| POST | `/publish/preflight` | `{ source_type, source_id, platforms[] }` | 逐平台返回 `{ platform, mp_platform, ok, blockers[], warnings[], account, compliance }`；见 §4.4 |
| POST | `/publish/jobs` | `{ source_type, source_id, platforms[], mode, overrides?{title,content,tags} }` | 服务端组装 SyncData + 签媒体 URL + 写 job/items（`pending`）→ `{ job, sync_data }` |
| POST | `/publish/jobs/:jid/items` | `{ items: [{ id, status:'sent'\|'failed', error? }] }` | 客户端拿到扩展回执后回写；重算 job.status（全 sent → `sent`，有 failed 且全失败 → `failed`） |
| GET | `/publish/jobs` | `?limit=30` | 发布记录（含 items） |
| GET | `/publish/jobs/:jid` | — | 单条详情 |

**公开媒体路由**（不在 `workspace.guard.ts` 的 `/api/workspaces/:id` 匹配范围内，天然免鉴权；全局 `enableCors` 只放行 localhost origin，所以**这条路由要自己写 CORS 头**）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/publish/media/:token` | `token = base64url(payload).HMAC-SHA256(payload)`，payload `{ws, file(相对 data 目录的白名单路径), exp}`，有效期默认 30 分钟；响应 `Access-Control-Allow-Origin: *`、`Accept-Ranges: bytes`、`Content-Type` 按扩展名（mp4/png/jpg/webp/srt）、支持 `Range: bytes=` 206；只允许白名单目录（`data/production`、`data/publish`）且禁止 `..`、basename 校验（与 `production.service.output` 同款防穿越）。HMAC 密钥：`process.env.PUBLISH_MEDIA_SECRET`，缺省时启动生成随机值存 sqlite 元数据表，不硬编码 |

- 媒体 URL 用请求 `Origin` 头或 body 传入的 `origin` 拼绝对地址（dev 前端是 `http://localhost:3201`，见 `.claude/launch.json`；不要写死端口）。
- 公开路由带 `Cache-Control: private, max-age=600`，token 过期后重新生成即可。

### 4.4 preflight 规则（点「一键发布」时服务端统一判定）

1. **来源校验**：source 属于该 workspace 且可发布（成片 `status='success'` 且有 `output_name`；repurpose 有记录；content 存在）。
2. **形态匹配**：该平台 `targets[video|article|dynamic]` 是否存在 → 否则 blocker `platform_unsupported_type`。
3. **账号**：`publish_accounts` 有该平台绑定 → 否则 blocker `account_unbound`。
4. **素材**：视频 `output_name` 文件存在；文章 `htmlContent` 非空；图文：repurpose 小红书产物有文字卡即通过（发布时渲染 PNG），稿件等无卡来源只在选了小红书时按标题+正文自动分卡（`synthesizeCards`，最多 8 张，段落超 90 字按句切）；小红书且无任何文案 → blocker `media_unavailable`。
5. **平台字段约束**（warning 级，不阻断）：小红书标题 ≤ 20 字、微博正文 ≤ 2000 字、视频/文章将自动生成封面 `cover_rendered`（附比例；有真实 media 时提示）、图文将渲染图卡 `cards_rendered`（附张数/比例）。
6. **合规**：`ComplianceService.check(ws, text, { platforms: 命中 supportCompliance 的平台 })`（`compliance/compliance.service.ts`）→ `verdict='blocked'` 转成 blocker `compliance_blocked`（附命中词）；`'review'` → warning；`wechat` `supportCompliance:false` 跳过。
7. 汇总 `{ ok: blockers.length === 0, blockers, warnings }`。

### 4.5 一键发布的客户端时序（`PublishDrawer.vue`）

```
① 打开抽屉（带 source_type/source_id）
② useMultiPostBridge.ensureConnected()
   ├ 未安装 → 展示安装引导，禁用发布
   ├ 未信任 → 展示「授权本机站点」按钮（REQUEST_TRUST_DOMAIN）
   └ 已连接 → 继续
③ 平台多选（只列 targets 匹配当前内容的平台；已绑定的排前，未绑定的置灰 + 「去绑定」）
④ 点「一键发布」：
   a. GET_ACCOUNT_INFOS（实时读缓存）→ 与绑定比对（§3.5）→ 不通过则弹提示，列出问题平台，不发
   b. POST /publish/preflight → 有 blocker 则就地展示，不发
   c. POST /publish/jobs → 得 { job, sync_data }
   d. bridge.publish(sync_data)（MULTIPOST_EXTENSION_PUBLISH，等 {status:'received'} 回执，8s 超时）
        ├ code 0 → POST /publish/jobs/:jid/items 全标 sent → 提示「已交给扩展：浏览器会打开平台发布页/弹窗」
        ├ code 403 → 提示先授权（重走 ②），job 标 failed（error=untrusted）
        └ 超时 → 提示扩展未响应，job 标 failed（error=extension_timeout）
   e. 抽屉切到结果态：逐平台「已交给扩展（无回执）」+ 说明半自动/自动模式下一步做什么
⑤ 用户可在 /distribute 的发布记录里看到这条 job 与逐平台状态
```

- `sync_data.isAutoPublish = (mode === 'auto')`；默认 `fill`（半自动，只填表）。
- 扩展收到 `PUBLISH` 后会弹它自己的 `publish.html` 窗口并逐平台开标签页（可行性文档 §3.4）；我们的页面无需保持在前台，但别关掉整个浏览器。
- 多平台时扩展是串行的（每平台等加载完 + 3s），前端提示「已排队，约 N×3~8 秒逐个打开」。

---

## 5. 文件拆解（P0）

**后端（新增 `apps/api/src/publish/`）**

```
publish.module.ts             # 注册进 app.module.ts
publish.platforms.ts          # PUBLISH_PLATFORMS 单一真源（8 平台：catalog key ↔ mpAccountKey ↔ mp 平台名 ↔ detectable）
publish.service.ts            # onModuleInit 建三表；账号 CRUD；preflight；组装 SyncData；签名/验签媒体 token；jobs CRUD
publish.controller.ts         # /api/workspaces/:id/publish/*（WorkspaceGuard 生效）
publish.public.controller.ts  # GET /api/publish/media/:token（自写 CORS * + Range，无 cookie 鉴权）
```

**前端（`apps/web/app/`）**

```
composables/useMultiPostBridge.ts   # postMessage 信封 / 探测三态 / 信任 / PLATFORMS / GET_ACCOUNT_INFOS / REFRESH_ACCOUNT_INFOS / PUBLISH
composables/usePublish.ts           # publish meta / accounts / preflight / jobs 的 API 封装
components/PublishAccountPanel.vue  # 平台账号卡片 + 检测/绑定/改绑/解绑（放进绑定侧边栏，内嵌安装指引入口）
components/PublishSetupPanel.vue    # 发布准备三步面板（扩展 / 账号 / 指纹浏览器）
components/PublishExtensionGuideDialog.vue    # 扩展安装与授权指引弹窗（商店链接 + 离线包 + 连接步骤）
components/PublishAccountBindDrawer.vue       # 绑定账号侧边栏（Sheet + PublishAccountPanel）
components/PublishFingerprintBrowserDialog.vue # 指纹浏览器使用指引弹窗（内嵌环境面板）
components/PublishFingerprintProfiles.vue     # 多品牌环境面板：AdsPower / 比特浏览器 / MoreLogin 切换，环境列表 / 搜索 / 打开 / 关闭 / 复制本站地址
components/PublishDrawer.vue        # 一键发布抽屉（来源摘要 → 平台多选 → 账号校验 → 预检 → 发送 → 结果；内嵌上述弹窗/侧边栏）
pages/distribute.vue                # 06 发布工作台
plugins/multipost-publisher/manifest.json
```

**改动（小）**：`app.module.ts`（注册模块）、`workspaces.service.ts`（remove 表清单）、`workspaces/templates.ts`、`lib/nav-config.ts`、`lib/nav-icons.ts`（加 `send` 图标）、`pages/today.vue`、`components/WorkspaceRulesPanel.vue`、`pages/publish.vue`（index 改 07）、`pages/production.vue`、`pages/repurpose.vue`、`pages/writing.vue`（`保存定稿` 旁的「发布」按钮）。

---

## 6. 分期与验收

### P0（本文范围，约 2–3 天）

顺序：后端表+账号 API → 媒体签名路由 → bridge composable → 账号面板 + `/distribute` → PublishDrawer + 预检 → 内联入口 + 阶段编号改造 → 插件 manifest。

**验收清单**

1. `/distribute` 可进入；侧栏 06 发布 / 07 复盘；首页创作流程卡片同理；`/settings?tab=rules` 阶段开关能看到「06 发布」并能关掉（侧栏随之消失，页面出 `StageNotice`）。
2. 未装扩展：状态条显示「未安装」，发布按钮禁用；装扩展未信任：显示「授权」按钮并弹出扩展确认窗；信任后显示版本号。
3. 账号：点「检测浏览器账号」→ 扩展刷新窗弹出 → 抖音/小红书/B站 显示检测到的昵称（若浏览器已登录）→ 点绑定 → 刷新页面绑定仍在；视频号等 5 个平台走「手动绑定」且标注不可校验。
4. 改绑 / 解绑生效；浏览器换号后检测 → 出现 mismatch 提示，发布被阻断并给出原因。
5. preflight：未绑定平台、形态不匹配、合规 `blocked` 均能阻断并显示原因；`warnings` 正常展示。
6. 媒体路由：`curl -si 'http://localhost:3201/api/publish/media/<token>'` → 200、`access-control-allow-origin: *`、`accept-ranges: bytes`、`content-type: video/mp4`；`-H 'Range: bytes=0-1023'` → 206；过期/篡改 token → 403。
7. 一键发布（半自动）：成片 → 选小红书/抖音 → 浏览器出现 `MultiPost-HH:MM` 蓝色标签组，平台发布页已填好标题/正文/标签/视频，未自动提交；发布记录出现该 job，逐平台 `sent`。
8. 一键发布（自动）：插件设置 `default_mode=auto` → 扩展自己点发布（以平台实际页面为准，待实测）。
9. `pnpm --filter @metadream/api exec tsc -p tsconfig.json` 与 `pnpm --filter @metadream/web build` 通过。

### P1（另开工单，依赖 fork 扩展）

- fork 扩展加逐平台结果回传 → job item 状态补 `success|failed(reason)`，job 汇总 `partial/done`。
- 失败重试（单平台重发）、服务端排期（扩展轮询自建队列，见可行性文档 §5 P1）。
- xiaohongshu 图卡渲染成 PNG 落盘 → 解锁小红书图文发布；封面产物接入 → 视频带封面。
- 发布成功后一键登记复盘账号。

#### P1 落地状态（本仓库侧）

**已完成并验证（不改扩展即可用）：**

| 项 | 实现 |
|---|---|
| 逐平台回执协议 | `publish_job_items` 新增 `result` 列（`{url?, at?}`）；`POST /publish/jobs/:jid/items` 接受 `sent / success / failed(error)`；job 汇总 `pending / sent / partial / done / failed`。前端发完 `sent` 后轮询 `MULTIPOST_EXTENSION_GET_PUBLISH_RESULTS`（窗口 45s），收到回执后回写 `success / failed(reason)`；原版扩展没有该 action → 保持 `sent` |
| 单 / 多平台重试 | `POST /publish/jobs/:jid/retry`（`platforms?` 默认=未成功的平台，`mode?`，`overrides?` 默认=旧任务 payload 的 title/content/tags）新建一条任务并记 `retry_of`；结果页逐平台「重试」/「重试未成功平台」；发布记录里「重试」以重试模式打开抽屉（预填旧文案、只勾未成功平台） |
| 登记到复盘 | `POST /publish/accounts/:aid/register-review` 调 `ReviewService.addAccount`（handle 依次回落 profile_url / account_id / nickname，同平台同 handle 幂等）；`meta().platforms[].review` 标出可登记的 7 个平台（公众号无复盘数据，不显示按钮）；已登记显示「已在复盘」 |
| 扩展版本 / 平台比对 | 发布前取 `MULTIPOST_EXTENSION_PLATFORMS` 的 name 集合，选中平台的 `mp_platform` 缺失则拦下并提示更新扩展 |
| 小红书图卡 → PNG | `apps/api/src/publish/xhs-cards.renderer.ts`：文字卡 → SVG → `@resvg/resvg-js` → PNG（短边 1080，按 3:4 / 9:21 / 1:1 / 16:9 等比例推另一边；5 套主题色板沿用 repurpose theme；封面卡 accent 底色，正文卡白卡 + 强调条 + 进度点；中文避头尾断行、超长自动缩字号并截断省略号）。`createJob` 时落盘 `data/publish/<ws>/` 并放进 `sync_data.data.images`；媒体路由 `resolveMedia` 支持 `dir='publish'`。稿件直接发小红书时用 `synthesizeCards` 自动分卡。字体：默认用系统中文（PingFang / Hiragino Sans GB / 微软雅黑 / Noto Sans CJK…），可用 `PUBLISH_CARD_FONT_FILES`（`:` 分隔）+ `PUBLISH_CARD_FONT_FAMILY` 指定字体文件 |
| 成片 / 文章封面 → PNG | `apps/api/src/publish/cover.renderer.ts`：视频封面深色「大字压边」按成片 `ratio`（缺省 9:16）；文章封面浅色「纸张」2.35:1（同批含公众号）或 16:9。`createJob` 时渲染落盘 `data/publish/<ws>/cover_<hash>.png`（同内容复用），放进 `VideoData.cover` / `ArticleData.cover`；副标题自动去掉正文开头的重复标题；preflight 给 `cover_rendered` 提示。动态类任务（图文）不渲染封面 |
| 指纹浏览器本地 API 接入（3 家） | `apps/api/src/publish/fingerprint.service.ts` 按 vendor 分派，三家都走本机回环 HTTP：
**AdsPower** `GET /api/v1/user/list`（每页 100 分页拉全）· `/api/v1/browser/start?user_id=`（90s）· `/browser/stop?user_id=`，无鉴权，默认 `http://127.0.0.1:50325`；
**比特浏览器 BitBrowser** `POST /browser/list`（`page` 从 0 开始、`pageSize` ≤100）· `/browser/open`（`queue:true`，传 `ignoreDefaultUrls:true` + `newPageUrl` 直接载入本站）· `/browser/close`，无鉴权，默认 `http://127.0.0.1:54345`；
**MoreLogin** `POST /api/env/page`（`pageNo/pageSize`，`data.dataList`）· `/api/env/start`（返回 `debugPort`）· `/api/env/close`，需 Header `X-Api-Id` / `X-Nonce-Id` / `Authorization=MD5(API ID+NonceId+SecretKey)`，默认 `http://127.0.0.1:40000`；MoreLogin 雪花 ID 超过 JS 安全整数，响应解析时按原文保留成字符串，避免丢精度后找不到环境。
统一路由 `GET/POST /publish/fingerprint/:vendor/profiles[/:pid/start|stop]`（`vendor ∈ adspower | bitbrowser | morelogin`），启动时传 `open_url`（仅允许与调用页同源或本机回环地址，否则 400）：AdsPower / MoreLogin 用返回的调试端口调 CDP `PUT /json/new?<url>`（老版本回退 GET），比特浏览器直接用 `newPageUrl`；没有端口或失败时 `opened_url:null` + `open_message` 提示手动访问。列表合并进程内启动状态（`running/debug_port`）。未启动客户端时返回 `ok:false` + 提示（含去系统设置入口），不报 500。
配置：「系统设置 → 发布」5 项——`ADSPOWER_API_BASE`、`BITBROWSER_API_BASE`、`MORELOGIN_API_BASE`、`MORELOGIN_API_ID`、`MORELOGIN_API_KEY`（后两项 secret），DB > env > 默认，即时生效。
前端 `PublishFingerprintProfiles.vue` 嵌在指纹浏览器弹窗顶部：品牌切换、搜索、打开 / 关闭 / 复制本站地址；MoreLogin 缺凭据时状态显示「需要 API ID / Key」并给出去系统设置填写入口。
验证方式：本地 mock 三家本地 API + 一个只接受 PUT 的 CDP，23 条 API 用例（列表 / 启动 / 关闭 / 错误 / 离线 / 同源拦截 / 雪花 ID / 签名）全部通过；浏览器里三个品牌切换、打开环境自动载入本站、提示文案、截图确认 |
| 04 封面页真实出图 | `CoverService.start` 用同一套 `cover.renderer` 按所选比例逐张渲染（深色 / 浅色交替），PNG 落盘 `data/publish/<ws>/`，`cover_projects.images[]` 记 `file / width / height / size`，`list()` 每次重新签媒体直链并返回同源 `path`；04 页结果卡显示真实图片、下载按钮可用，旧占位记录保留占位提示。成片发布时 `findCoverArtwork` 按「标题或文稿相同 + 比例相同」命中封面页产物则直接沿用（preflight 提示「将使用封面页生成的封面图」） |

**仍依赖 fork 扩展（`/Applications/MyMedia/project/multipost-extension`，不在本 monorepo）：**

- 在 `src/sync/common.ts` 的 `injectScriptsToTabs` / platform inject 返回处记录逐平台结果，并实现 `MULTIPOST_EXTENSION_GET_PUBLISH_RESULTS` 响应（本仓库协议已就绪，扩展一旦回传即生效）。
- 服务端排期队列（扩展轮询自建队列）需要扩展侧新增轮询 action。
- 去 multipost.app 上报等扩展侧清理。

**仍缺能力：** 封面页与成片的关联是「同标题 / 同文稿 + 同比例」自动匹配，不支持在发布抽屉里手动挑某一张封面；04 页的「画面重点 / 人物形象」仍不参与渲染（只记录在 payload）。

---

## 7. 风险与待定

| 项 | 说明 |
|---|---|
| 5 个平台账号不可校验 | 视频号/公众号/快手/微博/知乎 扩展无 getter，手动绑定的昵称只是展示；发错号只能靠用户自己核对浏览器登录态。UI 必须如实标注「不可校验」 |
| 无逐平台回执 | P0 的 `sent` ≠ 发布成功；文案不能写「已发布成功」，写「已交给扩展」 |
| 素材缺口 | 成片无独立封面文件、一稿多吃长文无封面 → 发布时自动渲染 PNG 并放进 `cover` / `images`；04 封面页产物同标题/同文稿且同比例时优先沿用（见 P1 落地状态）。无中文字体的服务器需配 `PUBLISH_CARD_FONT_FILES`，否则字形缺字 |
| 平台 DOM 改版 | 注入函数是平台 DOM 选择器，MultiPost 上游会挂；已在发布记录里保留原始错误提示的路由（P1） |
| 自动提交遇验证码/风控 | `auto` 模式可能卡在平台页；默认 `fill`（半自动）规避 |
| 扩展版本差异 | 商店版是含专有 Agent 模块的构建，`PLATFORMS` 返回里新平台名可能随版本变化；发布前可对比 `MULTIPOST_EXTENSION_PLATFORMS` 的 name 集合，缺失的平台提示「扩展版本不支持」 |
| 端口/域名变化 | 信任按 hostname（`localhost` 覆盖端口），但媒体签名 URL 用 `window.location.origin` 拼，别写死 3201 |
| 多成员共用工作台 | 绑的是「工作台 → 账号身份」；成员各用各的浏览器时，`mismatch` 校验会提示当前浏览器登录的不是绑定账号，需要自己绑定自己浏览器里的号（P0 每平台一条，不能两人各绑一个）——如要支持多账号，表结构需放开 UNIQUE 并加 `browser_profile`/`member` 维度，留 P2 |

---

## 8. 附：状态与错误码

**publish_jobs.status**：`pending`（已建未发）→ `sent`（扩展已接收）｜`failed`（扩展未接收：`untrusted` / `extension_timeout` / `bridge_error`）。P1：`partial` / `done`。

**publish_job_items.status**：`pending` → `sent` ｜ `failed`。P1：`success` / `failed`（带 reason）。

**preflight blocker codes**：`source_invalid`、`platform_unsupported_type`、`account_unbound`、`media_unavailable`、`compliance_blocked`。
**warning codes**：`cover_rendered`、`cards_rendered`、`title_too_long`、`content_too_long`、`compliance_review`、`account_unverified`。
