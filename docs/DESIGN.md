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
4. **封面三级回退一处**：`CoverImage` 代理 → 直链 → 平台色首字牌；
   失败文案「封面未取到」，不冒充原作失效。图片先存平台直链 + 本地代理，
   不转存自有存储（P0/P1 定版）。
5. **完整度明示**：`completeness.level != full` 时用 `CompletenessHint`
   明示缺什么并提供补采（原按钮 loading，完成后刷新详情）；
   摘要 `digest` 不冒充正文 `body`，缺失不假装齐全。
6. **样式基线**：shadcn/ui 令牌、14px 正文、玻璃感（`bg-card/90 backdrop-blur`），
   做减法——不加多余按钮，生成/加载状态改原按钮。

存量补采策略（定版）：点开详情即时补采 + 后台分批限速
（每工作台 30 分钟一批、每批 3 条串行），不要求用户重采。
