# MediaPreview：素材详情按类型分流（视频 / 图文 / 公众号长文）

> 目标：素材库（`/library`）点开任何一条素材都能「看得到东西」。
> 视频照旧播放；图文显示配图 + 正文；公众号长文显示原文正文 + 排版说明。
> 不再出现「这条素材只记录了封面与链接」这种什么都看不到的兜底页。

---

## 1. 现状与问题

### 1.1 现在只有一个预览组件

`apps/web/app/components/VideoPreview.vue`（289 行）承担了三处详情：

| 接入点 | 传入 `__preview_kind` | 详情请求 |
| --- | --- | --- |
| `pages/sources.vue` 选题雷达 | `source` | `POST /workspaces/:id/video-intel/videos/:vid/preview`（带 source 行反查视频情报） |
| `pages/sources.vue` 视频情报 | —（默认） | `GET /workspaces/:id/video-intel/videos/:vid/preview` |
| `components/library/LibraryBrowser.vue` | `source` / `library` | 同上，或干脆不发请求 |

组件内部分成两支：

- `isStillOnly`（`__preview_kind === 'library'`）→ 只画封面 + 一句「在线播放源已过期或未接入」，**没有正文**；
- 其余 → 走视频情报预览，左 `<video>`、右侧作者/互动/摘要/拆解/热评。

### 1.2 图文、公众号文章为什么打不开

`LibraryBrowser.vue:247` 的 `toPreviewItem()`：

```ts
const toPreviewItem = (i: LibraryItem) => (i.source_id && i.video_ready
  ? { ...i, id: i.source_id, __preview_kind: 'source' }   // 走视频情报
  : { ...i, cover: i.cover || '', __preview_kind: 'library' }); // 只画封面
```

分流的判据只有 **`video_ready`**，完全不看 `type`。而 `video_ready` 由后端 `LibraryService.hasPlayableSource()`
算出，判据是「封面来自上游 `/video-intel/cover/:id`」或「aweme_id 在 video_intel 里有上游封面」——
**本质上是「这条是抖音视频」的同义词**。于是：

| 素材类型 | `video_ready` | 实际走的支 | 结果 |
| --- | --- | --- | --- |
| 抖音视频 | true | 视频情报预览 | ✅ 正常播放 |
| 小红书图文（`type: post`） | false | `library` 支 | ⚠️ 只有封面，正文空白 |
| 公众号长文（`type: article`） | false | `library` 支 | ⚠️ 只有封面，正文空白 |
| 图片（`type: image`） | false | `library` 支 | ⚠️ 一张小图，不能放大、不能翻图 |
| 无封面的导入链接 | false | `library` 支 | ❌ 连封面都没有，整屏「暂无封面」 |

即使侥幸走了 `source` 支（有 `source_id` 但没视频源的情况），`VideoPreview` 也是拿 `video-intel/preview`
去查一个**抖音视频情报行**：`findVideoRowForSource()` 靠 `aweme_id` 反查 `video_intel`，
公众号/小红书行没有 `aweme_id`，永远查不到 → 左侧 `<video>` 拿不到 `stream_url`，
落到「视频暂时无法播放 + 打开原视频」，右侧是 `sourceToItem()` 拼出来的假互动数据。

### 1.3 正文其实已经有了，只是没展示

`sources.fulltext` 是正文的唯一归属（`apps/api/src/intake/intake.service.ts:182` 注释即此口径），
素材库里每条素材都挂着 `source_id`。也就是说：

- 公众号文章入库时正文可能已经在 `sources.fulltext`；
- 粘贴文稿 / 本地文稿 / 音视频转写也都写在这里；
- 但素材库详情**一次都没读过它**。

当前真实数据分布（`apps/api/data/app.db`）：

```
platform     kind  n    有正文  有封面
douyin       work  628    57     538
douyin       hot    99     0      90
xiaohongshu  work   27     0       0
wechat       work   18     0       0
x             work  18     0       0
youtube       work   18     0       0
```

即：非抖音素材目前**既没有正文也没有封面**。所以光改前端不够——
必须补一条「打开详情时按需抓正文/配图」的路径，否则图文详情的正文区永远是空的。

### 1.4 列表层已经把类型分好了，详情层没跟上

`library/shared.ts` 的 `LibraryItem.type` 有 `video | image | article | post | other`，
`BaseMediaItem` 也已经在卡面上区分「视频 / 图片 / 图文 / 动态」。
唯独点开之后，三种素材走同一条渲染路径。**差异只存在于列表，不存在于详情。**

---

## 2. 方案

### 2.1 目录与职责

```
apps/web/app/components/MediaPreview/
├── index.vue          # 主组件：开关 / 键盘 / 上下切换 / body 锁滚动 / 按类型选子组件
├── VideoPreview.vue   # 原 VideoPreview 原样搬入（视频支，行为零改动）
├── ImagePreview.vue   # 新增：配图浏览（单图 / 多图网格 / 大图缩放）
├── ArticlePreview.vue # 新增：公众号长文（正文 + 目录 + 打开原文）
└── shared.ts          # 主组件与三个子组件共用的类型、正文清洗、请求封装
```

> Nuxt 组件扫描配置为 `pathPrefix: false`（`nuxt.config.ts:14`），搬进子目录后
> 仍以 `<VideoPreview>` / `<MediaPreview>` 自动注册，三处接入点不需要改 import。
> `MediaPreview/index.vue` 会注册成 `<MediaPreview>`；**注意**它同时也会让
> `MediaPreview` 这个目录名与组件名共存，需确认无 NUXT_B3011 重名（`.vue` 才会注册，`shared.ts` 不会）。

### 2.2 类型分流（主组件只做路由，不做渲染）

主组件接收与现在完全一致的 props/emit，保证三处接入点零改动：

```ts
defineProps<{ open: boolean; items: any[]; index: number; workspaceId?: string }>();
defineEmits<{ 'update:open': [boolean]; 'update:index': [number] }>();
```

分流判据（顺序即优先级，写在 `MediaPreview/shared.ts` 的 `resolvePreviewMode()` 里）：

```ts
export type PreviewMode = 'video' | 'image' | 'article' | 'text';

export const resolvePreviewMode = (item: any, detail?: any): PreviewMode => {
  // 1. 明确标了可播源 → 视频（维持现有 video-intel 行为，不受 type 影响）
  if (item?.__preview_kind === 'source' && item?.video_ready) return 'video';
  if (item?.__preview_kind === 'videoIntel') return 'video';
  // 2. 有正文 → 长文（公众号 / 粘贴文稿 / 转写稿都归这里）
  if (String(detail?.fulltext ?? item?.fulltext ?? '').trim().length >= TEXT_MIN) return 'article';
  // 3. 有配图 → 图集
  if ((detail?.images?.length ?? 0) > 0 || item?.type === 'image') return 'image';
  // 4. 有链接的短内容（小红书 note / X / 公众号无正文）→ 短图文
  return 'text';
};
```

要点：

- **`video_ready` 不再是唯一判据**，只在第一条里用；`type` 参与判断；
- 判据函数是**纯函数**，子组件与主组件共用，也方便单测；
- `TEXT_MIN = 80`：少于 80 字不认为是「长文」，走 `text` 支（显示正文但不用目录/排版），
  避免一句话的素材撑起一个阅读器。

### 2.3 数据：素材详情接口

新增 `GET /api/library/:id/detail`（挂在 `LibraryController`，和 `/cover` 一样**不挂 workspace**，
理由同现有注释：素材可能引用别的工作台的公开作品，挂工作台会被 `WorkspaceGuard` 拦成 403）。

响应形状：

```jsonc
{
  "id": 9,
  "title": "…",
  "type": "article",
  "source": "wechat",
  "url": "https://mp.weixin.qq.com/s/…",
  "author": "…",
  "cover": "/api/library/…/cover",
  "cover_source_url": "https://mmbiz.qpic.cn/…",
  "published_at": "2026-12-16T09:07:36.447Z",
  "created_at": "…",
  "stats": { "likes": 9200, "comments": null, "collects": null, "plays": null },
  "source_id": "…",           // sources 行 id
  "fulltext": "……",           // sources.fulltext
  "fulltext_kind": "transcript" | "metadata" | "none",   // 复用 isRealTranscript 口径
  "images": ["/api/library/…/cover", "https://…"],       // 配图列表（见 §2.4）
  "images_source": "sources" | "page" | "cover_only",
  "excerpt": "首 160 字",
  "fetched_at": "…"          // 本次补抓的时间，无补抓为 null
}
```

实现要点：

1. `LibraryService.detail(id)`：查内存 `items` map → 取 `source_id` → 查 `sources` 行；
2. `fulltext` 走 `isRealTranscript()`（`source-analysis.service.ts:34`）判定 `fulltext_kind`，
   **元数据兜底不冒充正文**（现在这套判定已在选题页用过，直接复用，不新造口径）；
3. 没有正文且 `type ∈ {article, post}` 时，按需触发补抓（见 §2.4），补抓结果写回 `sources.fulltext`；
4. 纯演示条目（`id <= 7`，无 `source_id`）直接返回 `fulltext_kind: 'none'`，
   前端显示「这条是演示素材」的说明，不再假装有内容。

### 2.4 补抓：非抖音素材的正文与配图

现状：`SourcesService.importFromUrl()` 只对抖音（gateway）和 B 站（公开 API）做了元数据解析，
其它平台一律落到 `meta` 兜底（标题 = `导入作品 xxx`，`fulltext = ''`）。
而公众号 / 小红书恰好是「网页正文能直接抓到」的典型——它们是**长文平台**，
页面里就有完整 `<div id="js_content">` 或 `<div id="detail-desc">`。

在 `apps/api/src/sources/` 新增 `web-article.resolver.ts`：

```ts
// 公众号：mp.weixin.qq.com/s/xxx
//   正文：#js_content 内 HTML（<p>/<section>/<img>），去标签保留段落与换行
//   配图：#js_content 内 <img data-src="…">（懒加载属性优先，src 常是占位）
//   标题：og:title / #activity-name
//   作者：#js_name / meta[property="og:article:author"]
// 小红书：xiaohongshu.com/explore/xxx（需登录，页面 SSR 常被跳登录）
//   正文：meta[name="description"] + __INITIAL_STATE__ 里的 note.desc
//   配图：note.imageList[].urlDefault / urlPre
// 通用：og:title / og:description / og:image（复用 resources/resolvers.ts: resolveFromPage 的思路）
```

接入点：`SourcesService.importFromUrl()` 在 `platform !== 'douyin' && platform !== 'bilibili'` 时
先试 `resolveWebArticle(url)`，成功则把 `fulltext / cover_url / title / author / published_at` 一起写进 `sources`。
失败**不报错**，维持现有兜底（这条链接仍然入库，只是没有正文）。

**付费/登录墙**：抓不到正文时不写空串冒充，而是返回 `reason`，前端在正文区显示
「原站需要登录/付费，正文未获取」并给「打开原文」按钮。**不伪造正文**。

### 2.5 子组件职责

#### `VideoPreview.vue`（搬入）
保持现有行为：`video-intel` 详情、stream 代理重试、比例自适应、热评。
两处改动：

1. 删掉 `isStillOnly` 那一支——纯素材不再进这个组件，由主组件路由到 `ImagePreview` / `TextPreview`；
2. 新增 `embedded` prop。主组件已经把遮罩和 header 画好了，子组件不能再套一层
   `fixed inset-0 z-[130]`，否则叠两个全屏容器、按键被两处监听各响应一次
   （实测会一次跳两条）。`embedded` 时：不 Teleport、不画 header、
   不注册 keydown、不碰 `body.overflow`——这三件事全部归主组件。

> 踩过的坑：`body.style.overflow` 的保存/恢复必须只有一层在做。
> 两层各自「保存当前值 → 写入 hidden → 关闭时恢复」，先关的那层会把
> 另一层的锁一起解掉，表现为关掉预览后背景能滚。

#### `ImagePreview.vue`（新增）
- 单图：大图居中，`object-contain`，点击切换 1:1 / 适应；
- 多图：左侧主图 + 底部缩略图条（`↑↓` 仍是上一条/下一条素材，`←→` 切图）；
- 右侧信息栏：标题、作者、来源、入库时间、互动数据（有则显示，无则「—」）、
  「打开原文」「下载图片」；
- 图片地址统一走 `/api/library/:id/cover` 代理（跨台可读、签名不过期），原图直链作二级回退，
  回退逻辑复用 `BaseMediaItem` 的三级回退思路（`media/BaseMediaItem.vue:226`）。

#### `ArticlePreview.vue`（新增）
- 左侧：阅读区（最大宽度 `68ch`，行高 1.9，`whitespace-pre-wrap` 保留段落），
  顶部粘一条工具栏：字数 / 正文来源标记（`已入库正文` / `仅标题` / `原站需登录`）+ 「打开原文」；
- 右侧：作者卡、发布/入库时间、互动数据、**目录**（按正文里的标题行 / 短行启发式提取，
  没有标题行就不显示目录，不硬造）；
- 正文过长（> 8000 字）时折叠后 1/3，带「展开全文」，避免一次性灌满滚动条；
- 元数据兜底（`fulltext_kind: 'metadata'`）时**明确标注**：「这条只有标题与链接，正文未获取」。

#### `TextPreview.vue`（新增，短内容兜底）
封面大图 + 标题 + 一句正文 + 「打开原文」。用于小红书 note、X 动态这类抓不到正文的短内容。
它的存在就是为了**让 `library` 支那句「这条素材只记录了封面与链接」彻底消失**。

### 2.5.1 导入路径：素材库条目现在才真正挂到 sources

实施时发现的第二个坑，比渲染层更根本：

`LibraryService.importUrls()` 原来**只**调 `resolveCover(url)`——按 URL 反查已有封面。
它既不建 `sources` 行，也不解析正文。于是素材库导入的公众号链接：

- `source_id` 为空 → 详情接口没有正文可读；
- 即使渲染层做对了，打开的也是一条没有正文的素材。

所以导入改为逐条走 `SourcesService.importFromUrl()`（它内部已经接了
抖音 gateway / B 站 API / 网页正文三条解析路径），拿到真实 `sources` 行再挂到素材上。
素材库从此只是 `sources` 的一个视图，正文与配图都不另存一份。

配套：`defaultWorkspaceId()`。素材库路径不挂 `/workspaces`（跨台可读），
但 `sources` 行必须有 `workspace_id`，取「最近有素材的工作台」当归属。

### 2.6 接入点改动

三处调用点 props/emit 完全不变，因此：

- `pages/sources.vue`：`<VideoPreview>` → `<MediaPreview>`（一行）；
- `components/library/LibraryBrowser.vue`：同上；并**修正 `toPreviewItem()`**：

```ts
const toPreviewItem = (i: LibraryItem) => {
  // 有可播源才是视频；其余类型保留 type 交给主组件分流，不再一律打成 'library'
  if (i.video_ready && i.source_id) return { ...i, id: i.source_id, __preview_kind: 'source' };
  return { ...i, cover: i.cover || '', __preview_kind: 'media' };
};
```

主组件对 `__preview_kind === 'media'` 的条目调用新接口 `GET /library/:id/detail`（带 `id` 与可选 `workspaceId`），
`videoIntel` / `source` 条目仍走原 `video-intel/preview`。**两条数据通路分开，互不影响。**

### 2.7 不变式（实现时必须守住）

1. **视频行为零回归**：`VideoPreview` 的播放、重试、比例、热评逻辑原样搬入，不做「顺手优化」；
2. **不伪造内容**：抓不到正文就标注抓不到，不用 `metadataText()` 拼的假正文冒充；
3. **不发无意义请求**：`__preview_kind === 'videoIntel'` 走 GET、`'source'` 走 POST、
   `'media'` 走 `/library/:id/detail`，三路各自独立，不互相回退；
4. **竞态守卫**：沿用 `loadDetail()` 里的 `loadSeq` 序号守卫，切条丢弃过期响应；
5. **键盘**：`↑/↓` 换素材、`←/→` 换图（仅 image/article 支）、`Esc` 关闭，行为在三个子组件里一致；
6. **滚动锁**：`body` 溢出锁只由主组件管，子组件不得重复设置（现版在 `VideoPreview` 里，搬入时保留在主组件）。

---

## 3. 实施步骤

| # | 内容 | 文件 |
| --- | --- | --- |
| 1 | 建目录，把 `VideoPreview.vue` 原样移入，删掉 `isStillOnly` 支 | `components/MediaPreview/VideoPreview.vue` |
| 2 | 写共用类型 / 分流函数 / 正文清洗 | `components/MediaPreview/shared.ts` |
| 3 | 主组件：开关、键盘、body 锁、按 mode 渲染子组件 | `components/MediaPreview/index.vue` |
| 4 | `ImagePreview.vue` / `ArticlePreview.vue` / `TextPreview.vue` | 同目录 |
| 5 | 后端 `GET /library/:id/detail` | `api/src/library/library.controller.ts` + `library.service.ts` |
| 6 | 非抖音正文/配图补抓 | `api/src/sources/web-article.resolver.ts` + `sources.service.ts` |
| 7 | 两处接入点换组件 + 修正 `toPreviewItem` | `library/LibraryBrowser.vue`、`pages/sources.vue` |
| 8 | 验证：视频 / 图文 / 公众号 / 图片 / 无封面五条路径 | 见 §4 |

## 4. 验证结果（2026-12-19，本机 3100/3101）

用真实公众号文章（`mp.weixin.qq.com/s/eD1YLJ5sWRHa7MknEe5LzQ`）跑通了全链路：

| 检查项 | 结果 |
| --- | --- |
| 解析器抓正文 | ✅ 标题「抖音关于人工智能生成内容的平台规范暨行业倡议」、作者「知识产权那点事」、1985 字、3 张图 |
| 配图代理 | ✅ `img/0` 200 image/png 162KB、`img/1` 200 image/gif 424KB、`cover` 200 image/jpeg 25KB |
| 长文详情渲染 | ✅ header「长文预览」、正文 1985 字、「已入库正文」标记、3 张图实际出图（392×325 / 658×494 / 640×356） |
| 抖音视频播放 | ✅ 2428s 时长、播放到 8.6s、`readyState=4`、无降级 UI |
| 视频支不叠层 | ✅ `[data-video-preview]` 计数 = 1 |
| 短内容兜底 | ✅ header「素材预览」，显示封面 + 标题 + 「这条是演示素材，没有关联的原作正文」 |
| 键盘 | ✅ `↓` 从 2/11 切到 3/11（未双跳）；`Esc` 关闭后 `body.overflow` 恢复为 unset |
| 选题雷达接入点 | ✅ 视频预览正常、真实数据、单层遮罩 |

未覆盖：小红书真实链接（本机无可用样例，且未登录时常被跳登录页；
代码路径会返回 `reason: 小红书要求登录后才会下发笔记正文`，不写假正文）。
