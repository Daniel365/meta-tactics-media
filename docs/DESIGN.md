# 元弈梦媒 DESIGN

## 平台内容组件（硬规则，2026-12-28 定版）

平台内容（小红书/公众号/抖音/视频号等采集与导入内容）的展现只认一套
**平台内容组件**（`apps/web/app/components/platform-content/`），数据只认
统一模型 `PlatformContent`（后端 `apps/api/src/content/platform-content.ts`，
字段全下划线，缺失一律 `null`）。

新页面 / 新卡片 / 新详情必须遵守：

1. **必须用形态组件拼装**：列表用 `ContentCard`，详情用 `ContentDetail`
   （经 `MediaPreview` 按 `form` 路由），图片数组用 `MediaGallery`，
   作者用 `AuthorLine`，指标用 `StatsLine`，封面用 `CoverImage`，
   完整度用 `CompletenessHint`。禁止自创卡片/详情/指标格式化。
2. **形态决定展现，平台只决定取值**：`form`
   （`card_note`/`rich_article`/`short_video`/`hotspot`）入库即定；
   页面禁止靠平台猜类型（不许出现「小红书就是笔记/公众号就是图文」式判断），
   禁止直接读上游字段（`platform_fields`、各通道原始字段名）。
3. **指标口径一处**：`fmtStat` 全站同一格式化，`null` 显「—」、真 0 显 0；
   粉丝/播放的 0 是未取得。后端 `stats.reads`（阅读）与 `stats.plays`（播放）分开，
   公众号在看进 `stats.watch`，不混装。
4. **封面回退一处**：`CoverImage` 代理 → 直链 → 平台无图底图 → 中性占位；
   无图底图按平台配置在 `platform-content/cover-fallback.ts`
   （`fallback_url` 用自有存储相对路径 `/api/images/...`，不写死域名；
   默认小红书红底 logo，新增平台只加一行配置），底图 contain 完整居中 +
   同图模糊垫底不裁主体；没配底图的平台走中性面 + 细平台色条 + 首字。
   失败文案「封面未取到」，不冒充原作失效。
5. **完整度明示**：`completeness.level != full` 时用 `CompletenessHint`
   明示缺什么并提供补采（原按钮 loading，完成后刷新详情）；
   摘要 `digest` 不冒充正文 `body`，缺失不假装齐全。
6. **样式基线**：shadcn/ui 令牌、14px 正文、玻璃感（`bg-card/90 backdrop-blur`），
   做减法——不加多余按钮，生成/加载状态改原按钮。
7. **小图标按钮一处**：纯图标操作（卡片 footer 的 …/外链/删除、抽屉关闭）
   只用 `ui/IconButton`（24px 框 + 14px 图标 + 统一 hover），禁止各卡自创
   图标框尺寸/底色；`ContentCard` 右侧图标走 `#actions-right` 插槽与
   「打开原文」相邻右对齐，禁止双 `ml-auto` 把图标组撑开。
8. **选题推荐收抽屉**：飙升选题 + 今日选题推荐入口在筛选按钮旁
   （`SourceFilterBar`「选题推荐」），点开右侧 `SideDrawer` 展示原组件，
   不再内联大面板压看板、不再与看板互斥 tab。

存量补采策略（定版）：点开详情即时补采 + 后台分批限速
（每工作台 30 分钟一批、每批 3 条串行），不要求用户重采。
