# 多工作台 = 多套工具台：实现说明

> 对象：`metadream-media`（`apps/api` NestJS + `node:sqlite`，`apps/web` Nuxt 4 `ssr:false`）
> 目的：把「新建工作台后整站变成另一套工具台、所有步骤规则都要重新配」这个产品概念真正落到代码里，并记录验证方式。
> 相关文档：`docs/WORKSPACE_AUDIT.md`（改造前的隔离审计）、`docs/LAYOUT_RESEARCH.md`（布局调研与改造方案）。

---

## 一、概念怎么定义

一个**工作台（workspace）**就是一套完整的工具台，包含三样东西：

| 层 | 内容 | 存储 |
|---|---|---|
| **骨架** | 六步流水线哪些开着（选题 / 成稿 / 成片 / 视频封面 / 一稿多吃 / 复盘） | `workspace_settings.stage_enabled` |
| **规则** | 每步的默认参数（采集平台与门槛、写作偏好、封面画幅、多吃产出、复盘指标） | `workspace_settings.{collect,writing,cover,repurpose,review}_rules` |
| **数据** | 素材、稿件、封面、多吃产出、任务、成员、运营档案、账本 | 各业务表 `workspace_id` 列 |

三样都按 `workspace_id` 分。换工作台 = 换骨架 + 换规则 + 换数据，不是换皮肤。

**关键设计取舍**：导航结构恒定（六步名称、侧栏分组不变），变的是「哪些步骤出现」和「每步的默认值」。这样用户不必在两套骨架之间重建心智——调研结论见 `LAYOUT_RESEARCH.md` 第三节「作用域层 vs 整站换应用」。

---

## 二、数据层

### 2.1 表结构

```sql
CREATE TABLE IF NOT EXISTS workspace_settings (
  workspace_id TEXT PRIMARY KEY,
  template TEXT DEFAULT 'general',      -- 起点模板 key
  stage_enabled TEXT DEFAULT '{}',      -- {"sources":true,"production":false,...}
  collect_rules TEXT DEFAULT '{}',
  writing_rules TEXT DEFAULT '{}',
  cover_rules TEXT DEFAULT '{}',
  repurpose_rules TEXT DEFAULT '{}',
  review_rules TEXT DEFAULT '{}',
  updated_at TEXT
);
```

`apps/api/src/storage/storage.service.ts:244`

### 2.2 模板

五个起点模板（`apps/api/src/workspaces/templates.ts`）：

| key | 名称 | 步数 | 预置的重点 |
|---|---|---|---|
| `ai_media` | AI 自媒体口播 | 5 | 口播为主，选题看低粉爆款，成稿后做封面与一稿多吃 |
| `xhs_graphic` | 小红书图文 | 4 | 图文笔记为主，选题偏收藏率，成稿直接出 1~12 张图卡 |
| `wechat_article` | 公众号长文 | 5 | 长文为主，重逻辑与结构，封面只做头图 |
| `short_video` | 短视频成片 | 6 | 从口播稿一路做到成片，重剪辑与封面，复盘看播放与完播 |
| `general` | 空白工作台 | 6 | 所有阶段都打开，规则全用中性默认值 |

模板只是「规则的初始值」，不锁死任何东西。`applyTemplate()` 只重置六组规则，不动已采到的素材和稿件。

### 2.3 规则的读写

- `GET /workspaces/:id/settings` → 返回 `{ template, template_label, template_summary, stages, collect, writing, cover, repurpose, review, counts }`；`workspace_settings` 没行时按模板默认值兜底，不会 500。
- `PUT /workspaces/:id/settings` → 局部合并，只覆盖传进来的分组。
- `POST /workspaces/:id/apply-template` → 按模板重置规则。
- `POST /workspaces/:id/duplicate` → 复制出独立的一套（规则一定带走，`with_data:true` 时连素材一起）。
- `DELETE /workspaces/:id` → 连同该台全部业务表数据删除，至少保留一套。

---

## 三、前端层

### 3.1 规则面板

`apps/web/app/components/WorkspaceRulesPanel.vue`，挂在 `/settings` 的首个 tab「阶段与规则」。

七块内容，对应「这套工具台从哪来 → 开哪几步 → 每步怎么配」：

1. **这套工具台从哪来** — 五张模板卡（名称 + 步数 + 一句话说明 + 选中态），点一下即按该模板重置规则，弹 toast 说明「不会动已经采到的素材和稿件」。
2. **阶段开关** — 六个卡片式开关，带序号徽标；关掉的阶段侧栏立即消失。
3. **01 选题 · 采集规则** — 平台多选胶囊 + 关键词 + 每平台条数 / 粉丝上限 / 点赞下限 / 回看天数 + 排除词。
4. **02 成稿 · 写作规则** — 默认目标 / 篇幅倾向 / 版本数 / 保留天数 / 是否引用运营档案 / 默认 Skill / 禁用词。
5. **03 成片 · 剪辑规则** — 当前与成稿共用写作规则，页面显式说明这一点，不假装有独立配置。
6. **04 视频封面 · 出图规则** — 画幅多选 / 画面主体 / 标题条数 / 风格描述。
7. **05 一稿多吃 · 产出规则** — 默认产出（公众号长文 / 小红书图文）/ 图卡数量 / 文章类型 / 主题色。
8. **06 复盘 · 指标规则** — 统计窗口 / 自动同步 / 指标列表。

底部 sticky 保存条：`有未保存的改动` ↔ `规则已同步 · 2026-12-12 11:03`，两个按钮「还原 / 保存规则」，`dirty` 由 deep watch 维护。

### 3.2 规则驱动各页默认值

每个阶段页读本台规则作为**初始值**，用户手改后不再被覆盖（`*Touched` 标记）：

| 页面 | 读的规则 | 落地 |
|---|---|---|
| `pages/sources.vue` | `collect` | 关键词回填筛选抽屉；采集报价按规则算词数与平台数（3 词 × 1 平台 = 6 积分，而固定值是 2×3） |
| `pages/writing.vue` | `writing.default_goal` / `writing.length` | 目标胶囊预选中、篇幅下拉预选中 |
| `pages/cover.vue` | `cover.ratios` | `3:4`/`9:16` → 竖版，其余 → 横版 |
| `pages/repurpose.vue` | `repurpose.formats` / `theme` / `article_type` | 默认 tab 与主题色（`xhs→xiaohongshu`、`plum→book_purple` 需映射） |
| `pages/publish.vue` | `review.window_days` | 时间窗胶囊预选中 |
| `pages/today.vue` | `stages` | 流水线卡片按开关过滤 |

后端 `apps/api/src/sources/sources.service.ts` 的 `collectQuote()` / `collect()` 也读 `collect_rules`，所以「页面显示的积分」和「实际扣的积分」是同一套规则算出来的。

### 3.3 阶段关闭的表达

- 侧栏：`AppSidebar.vue` 的 `flow` 按 `stageEnabled()` 过滤，关掉的阶段直接不出现。
- 页面：`components/StageNotice.vue` 在页头下方插一条虚线提示——「「视频封面」在这个工作台里是关闭的。打开后这一页才会启用，页面里的规则也可以一起配。」+「去打开」按钮跳 `/settings?tab=rules`。
- 已覆盖：`writing` `production` `cover` `repurpose` `publish`。
- 首页 `today.vue` 的「创作流程」卡片同步过滤。

### 3.4 工作台身份可见性

- 侧栏顶部 `AppWorkspaceSwitcher.vue`：品牌与当前工作台合并为同一个切换入口（展开态：品牌名 / 台名 · `N 步`；收起态：品牌标），展开面板列出全部工作台，每项带模板名、计数（`素材 47 · 稿件 3`）和六段阶段条（关掉的段是灰的）。
- 顶栏面包屑首段 `AppTopbar.vue`：工作台胶囊（配色圆点 + 台名，`max-w-[14ch] truncate`）。
- 新建入口两处：顶栏「＋ 新建」是建任务；侧栏切换器里的「新建」和设置页的「＋ 新建工作台」才是建工作台。

### 3.5 生命周期

`/settings` →「基本设置」新增「这套工具台本身」面板：

- **改名** — 输入框 + 改名按钮，走 `PUT /workspaces/:id/profile`。
- **复制这套工具台 / 连同素材一起复制** — 走 `POST /workspaces/:id/duplicate`，复制后自动切到新的那套。
- **删除这套工具台** — 需输入台名确认，走 `DELETE /workspaces/:id`；只剩一套时按钮置灰并说明「只剩这一套，不能删」。删除后自动切回列表第一套。

### 3.6 切换与刷新保持

`switchWorkspace()` 三件事：写 `localStorage['metadream-workspace']`、`POST /auth/workspace` 落 cookie、清空 `useWorkspaceSettings` 缓存。刷新后 `loadSession()` 带 `?ws=` 让服务端校验归属，不合法才回落默认台。

页面靠 `watch(() => workspace.value?.id, load)` 重载，已覆盖 10 个页面（`billing` / `referral` 本次补上）。

---

## 四、视觉降噪（配合 `LAYOUT_RESEARCH.md` P0）

| 改动 | 文件 | 说明 |
|---|---|---|
| 内容区加宽 | `layouts/default.vue` | `max-w-[1120px]` → `max-w-[1360px]`，宽屏不再大片留白 |
| 抽屉组件 | `components/ui/Sheet.vue` | 右滑 420/560px，Teleport + Esc 关闭，替代各页自己发明的 `<details>` |
| 状态条 | `components/StatusStrip.vue` | 一行：工作台名 · 阶段数 / 中段插槽 / 右侧插槽 |
| 选题页重排 | `pages/sources.vue` | 九层同权重压成三层：页头 → 状态条（tab + 视图 + 筛选入口带角标）→ 主区；平台筛选、4 组筛选、采集规则全部进抽屉；卡片 `2 列 → xl:3 列` |

改造前后对比见 `docs/LAYOUT_RESEARCH.md` 第五节；实测截图 `/tmp/sources-new.png`、`/tmp/filter-sheet.png`。

---

## 五、验证记录

### 5.1 概念闭环（端到端）

1. 打开 `/settings?tab=rules`，确认 9 个 Panel 全部渲染。
2. 关掉「成片」→ 保存 → 状态条变「规则已同步」，侧栏立即少一项，`/production` 出现关闭提示。
3. 侧栏切换器「新建」→ 命名「家居好物号」→ 选「小红书图文」→ 创建并进入。
4. 落地 `/settings`：侧栏只剩 `01 选题 / 02 成稿 / 05 一稿多吃 / 06 复盘`，03/04 显示已关闭；模板卡高亮「小红书图文 4 步」。
5. `/sources` 采集报价 6 积分（3 词 × 1 平台），抽屉关键词回填「小红书运营, 图文笔记, 干货清单」，每平台条数 20。
6. `/writing` 预选「重构表达」，`/repurpose` 预选「小红书图文」，`/cover` 显示关闭提示，`/today` 只剩 5 步。
7. 切回 AI 自媒体工作台（规则改成 30 天 / 略长 / 4:3）：`/publish` 预选「近 30 天」，`/writing` 预选「更适合口播 + 略长」，`/cover` 预选「4:3 横版」。

### 5.2 生命周期

- 复制 → 出现「AI自媒体工作台 副本」，自动切过去，规则一致。
- 删除 → 输入台名确认，DB 里 `workspaces` 少一行、`workspace_settings` 少一行，自动切回第一套。
- 只剩一套时删除按钮置灰。

### 5.3 回归

- 17 个路由全部 200，h1 正确，无 `Cannot read properties`。
- 11 个页面逐一点击 main 内所有非提交按钮（`/sources` 12 个、`/writing` 14 个、`/settings` 14 个、`/help` 12 个…），**0 个运行时错误**。
- `apps/api` `tsc --noEmit` 干净。

---

## 六、后续补齐（2026-12-12）

上一节的「已知未做」五项已全部落地，详见 `docs/PRIVACY_HARDENING.md`：

| 项 | 现状 |
|---|---|
| 跨工作台越权 | 新增全局 `WorkspaceGuard`，所有 `/api/workspaces/:id/*` 校验 members 归属；service 层 13 处详情/写接口补 `workspace_id` 过滤，controller 不再丢弃 `:id`。冒烟：假台 ID → 403，跨台取素材 → 404。 |
| 积分账本 | `charge/refund` 全部带 ws；`GET /api/billing?workspace_id=` 流水按台隔离（余额全局）。前端 billing/tasks/布局三处都带 ws 参数。 |
| 模型连接 | `workspace_settings.model_config` 落库（含老库迁移），key 只回 `api_key_set` 布尔；测试写入读回一致、跨台隔离。 |
| 四步新建向导 | `WorkspaceCreateDialog.vue` 重写为 4 步：选起点（模板/从现有复制，卡片列出预置内容）→ 命名/赛道/配色 → 复制项（带代价说明）→ 确认（显式写「独立于 XX 工作台」）。后端 `create`/`duplicate` 支持 `track` 字段。 |
| 配置作用域徽标 | 新增 `ScopeBadge.vue`（本工作台 / 账号级 / 继承默认三态），已挂在 `StatusStrip`（规则条）与 `billing` 页头、流水 caption。 |

E2E 验证：ego-browser 走完 4 步向导成功建台（名称/赛道/配色均落库），已清理测试数据；ScopeBadge 在两处正确渲染。成片独立规则仍与成稿共用 `writing_rules`，页面已显式说明（非缺陷）。
