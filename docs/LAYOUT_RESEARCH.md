# MetaDream 布局调研与改造建议

对象：`apps/web`（Nuxt 4 + Tailwind，SSR 关闭）｜参照站：https://gxai.sscps.cn/workbench
调研方式：抓各产品官方文档正文（Descript、Opus Clip、Linear、Figma、Vercel、飞书、Typefully 有 `.md` 或 llms.txt 直出），结合 `shots/` 实机截图比对。

---

## 一、问题诊断

### 1.1 层级坍塌：概览、操作、配置同权重

`layouts/default.vue:7` 是单列 `max-w-[1120px]`，所有块走 `@utility page-stack`（`assets/css/main.css:229`，统一 `gap: 1.25rem`），且都是 `Panel.vue` 的 `rounded-xl border bg-card`。"今天写什么"的决策卡与"近 14 天"单选，边框、圆角、底色完全一致，没有东西告诉眼睛先看哪个。

`pages/sources.vue`（476 行）最严重，自上而下九层：PageHeader → 5 张 tab 卡片 → 二级视图胶囊 → Panel 内 8 个平台胶囊 → 积分提示条 + 3 按钮 → 计数 + 排序 Select → `lg:grid-cols-[190px_1fr]` 左列四组 radio（17 项）→ 卡片网格。九层常驻同权重。**问题是没分层。**

### 1.2 配置内联堆叠，选中态过度强调

`sources.vue` 筛选器常驻正文左列，选中态统一 `bg-selected`（紫底白字），17 项默认 4 个选中——`shots/full-sources.png` 左栏是一整片紫块，读不出哪些是条件、哪些是生效状态。

同类：`settings.vue` 两个 `<details>` 装「用 AI 问答建档」「逐项填写」，`cover.vue` 装「导入文稿」，`publish.vue` 两处，全站共 8 处。折叠是本地最优、全局最差——每页各自发明收纳。NN/g 的结论很直接：手风琴缩短页面却抬高交互成本，逼用户逐个点标题（[Accordions](https://www.nngroup.com/articles/accordions-complex-content/)）。

### 1.3 顶部条塞四件不相干的事

`AppTopbar.vue`（156 行）在 56px 里塞：面包屑、六步步骤条、全局搜索、`＋ 新建`。步骤条在 `/tasks`、`/billing`、`/settings` 照样渲染——看积分账单时顶部还提示"01 选题 02 成稿"，纯噪音。

### 1.4 浮动球压主内容

`layouts/default.vue:18-47` 三个固定球钉在右下，`max-w-[1120px]` 居中后主区右缘正好落在球下——`shots/full-sources.png` 里球压住卡片。

### 1.5 多工作台在界面上"不存在"

这是第二条反馈的根因。切换器是原生 `<select>`（`AppSidebar.vue:29-46`），`text-[12.5px]`、36px 高，在侧栏第二行；面包屑里有工作台名但与页标题同级同色；切完之后所有面板一模一样，差异只有侧栏那一行字。

于是"新建工作台 = 一份新工具台"在界面上零表达——用户抱怨的不是功能，是**系统状态不可见**。

### 1.6 新建入口语义错误

`AppSidebar.vue` 的 `onSwitch` 里，选中 `＋ 新建工作台` 直接 `navigateTo('/settings')`——"新建"= 跳去设置页填个名字（`settings.vue:148-153`）。没有"规则全新""要不要复制""素材与模型是否共享"的表达。用户建完才发现是空的——`docs/PRD.md:311` 的 FAQ「为什么我新建的『女性成长』工作台，里面没有统一看板？」正是这个缺口的用户原话。

---

## 二、参照产品调研

| 产品 | 页面 | 做法 | 可借鉴 |
|---|---|---|---|
| Linear | [Workspaces](https://linear.app/docs/workspaces) / [Custom Views](https://linear.app/docs/custom-views) | 工作区=数据家，左上角名点开即设置；视图=可保存的筛选器集合，侧栏分 Workspace/Team 两组 | 工作区名做成可点的身份锚点而非下拉；筛选存成"视图"对象 |
| Notion | [Intro to teamspaces](https://www.notion.com/help/intro-to-teamspaces) | 新建 teamspace 强制填名称+描述+图标+访问级别三选；可设默认；官方建议最多 3 个 | 新建流程当场做命名/用途/可见性三决定，抑制无限新建 |
| Figma | [Team, folder, file organization](https://www.figma.com/best-practices/team-file-organization/) | 五层 Organization→Workspace→Team→Folder→File；子级继承父级权限 | 继承单向、显式、可覆盖；层级深度设上限 |
| Vercel | [Environment variables](https://vercel.com/docs/environment-variables) | 变量可声明在 team 级或 project 级；team 级只对**被链接的**项目生效 | 双归属 + 显式链接生效，是作用域模型最好的参照 |
| Descript | [Drive view](https://help.descript.com/descript-tour/drive-view) / [Editor](https://help.descript.com/descript-tour/the-editor-interface) / [View menu](https://help.descript.com/descript-tour/view-menu) | 侧栏三段 Home/Recents/Shared 后列 workspace；编辑区右侧面板组可逐个开关；时间线三档密度 | 工作台切换与页面导航分属两区；右栏按需开关；密度是标配 |
| Opus Clip | [Brand Kit](https://help.opus.pro/docs/article/how-to-use-brand-kit) / [Recipes](https://help.opus.pro/docs/article/how-to-use-recipes) | Brand Kit 是外观独立对象可 Save as new kit；Recipe 是流程配置独立对象内置 8 预设 | 配置对象化 + 从预设派生；外观与流程拆成两个可复用对象 |
| Typefully | [Social Sets](https://support.typefully.com/en/articles/8717684-social-sets-and-accounts) | 一个 Social Set 一组账号，每套有独立 drafts/schedule/analytics/settings | "每套独立"必须在界面上有可见物 |
| 飞书多维表格 | [使用视图](https://www.feishu.cn/hc/zh-CN/articles/360049067931) | 筛选/分组/排序只在该视图内生效；改完是临时配置，上方出现「清除/保存」，不保存刷新即重置；有紧凑模式 | 配置的归属单位是"视图"；临时 vs 已保存要有明确状态与两个按钮 |
| Buffer | [Calmer Buffer](https://buffer.com/resources/introducing-a-calmer-more-flexible-buffer/) | 重设计目标是"让 Buffer 更平静、更清晰"；核心动作是把功能收进一个集中侧栏，侧栏随 context 变化 | 侧栏随当前工作台/步骤变化，而非一次性平铺所有入口 |
| Retool | [App builder](https://docs.retool.com/build/apps/concepts/app-builder) | 三区：左侧面板（AI/数据/代码）+ 预览画布 + 顶部 navbar；选中才在右侧改属性 | 属性配置永不占据主画布 |
| Jasper | [Jasper IQ](https://www.jasper.ai/) | 品牌上下文拆成 Brand Voice / Style Guide / Knowledge 等独立对象 | 风格、素材、模型连接应是可被引用的上下文对象 |

---

## 三、布局模式清单

**1｜三区骨架：导航 + 主画布 + 上下文栏**
问题：配置与内容抢地。证据：Retool 三区布局。
落地：`layouts/default.vue:7` 的 `<main>` 改 `grid-cols-[minmax(0,1fr)_320px]`，右栏 `xl` 以上常驻、以下收抽屉，内容由 `useContextPanel()` 注入。

**2｜配置抽屉化：配置进 Sheet，不进正文**
问题：`sources.vue` 左列 190px 常驻筛选器 + 17 个选中胶囊。证据：飞书视图配置是独立面板；Retool 属性只在选中时出现。
落地：新增 `components/ui/Sheet.vue`（复用 `Dialog.vue` 的 Teleport/Transition，把 `items-end sm:items-center` 改成 `inset-y-0 right-0 w-[420px]`）；筛选器整块搬进去，正文只留一行可点摘要。

**3｜三层分离：概览层 / 操作层 / 配置层**
问题：九层同权重。证据：Linear 列表页 = 概览 + 顶部 filter + Settings 配置页。
落地：每页固定三段——页头（标题 + 一句话 + 唯一主 CTA）／状态条（工作台 + 规则摘要 + 保存状态）／主区。配置不进主区。

**4｜视图即配置容器**
问题：配置无处安放，每次进页面重设。证据：Linear `Save view`；飞书"只在该视图内生效"。
落地：`sources.vue` 顶部胶囊升级为"视图"，各持有筛选 JSON；新增 `useViewPreset.ts` 管 `{id,name,filters}`。

**5｜作用域徽标：每项配置标出属于谁**
问题：规则归属无从判断。证据：Vercel team/project 双归属；Figma 子级继承父级。
落地：新增 `ui/ScopeBadge.vue`，三态 `账号级`（灰）/`工作台级`（主色）/`全局默认`（虚线+斜体），挂配置项标题右侧，点开说明继承来源。

**6｜工作台身份条**
问题：切了工作台页面长得一样。证据：Typefully 每套有独立数据；Descript 侧栏分列 workspace。
落地：`AppTopbar.vue` 面包屑首段改成胶囊（配色点 + 名称 + 角色 + `⌄`，配色数据 `docs/PRD.md:93` 已有），点开是卡片式面板；切换时顶部闪 2px 配色条作为确认。

**7｜从模板起步**
问题：新建后一片空白。证据：Opus Clip 8 个 Recipe 预设；Notion 新建强制填四项。
落地：新建改 4 步向导，第一步选模板（AI 自媒体/女性成长/知识科普/空白），每卡列出"会预置什么"。

**8｜密度切换**
问题：密集页在不同任务下需要不同密度。证据：Descript 时间线三档；飞书紧凑模式。
落地：列表区加三段 `Segmented`（紧凑/标准/宽松），映射卡片 `py-2/py-3.5/py-5` 与摘要行显隐，存 `useDensity.ts`。

**9｜每屏一个主 CTA**
问题：`sources.vue` 一屏 6 个同级按钮。证据：NN/g 渐进披露（[链接](https://www.nngroup.com/articles/progressive-disclosure/)）。
落地：`PageHeader` 的 `#actions` 只允许 1 个 `variant="primary"`，其余降为 `ghost size="sm"` 移入状态条或 `⋯`。

**10｜侧栏随 context 变化**
问题：侧栏三组 12 项固定，与当前页无关。证据：Buffer「Channels in your sidebar adapt to whichever context you're in」（[链接](https://buffer.com/changelog/a-refreshed-navigation-visual-design-for-buffer)）。
落地：`AppSidebar.vue:156-163` 的 `flow` 每项加 `children`，当前步骤展开子项（01 选题下展开雷达/情报/对标/素材库），非当前折叠为单行。

**11｜折叠不是收纳，是延迟**
问题：8 处 `<details>` 各页各自发明。证据：NN/g 指出手风琴增加交互成本。落地：配置类改 Sheet，说明类直接展开。

**12｜状态条**
问题：生效规则散落，用户不知道自己在什么配置下。证据：飞书视图上方常驻"最新操作 + 清除 + 保存"。
落地：新增 `StatusStrip.vue`，40px 常驻页头下方：`[配色点] 工作台 · 角色 ｜ 规则 3 条生效 ｜ [未保存 保存/清除] ｜ [密度]`。

---

## 四、多工作台概念的界面表达

### 范式 A：工作台 = 应用（App-switcher）

整站重新加载，侧栏、主题、导航全部替换，顶部是图标网格切换器，进入后看不到其他工作台痕迹。

- 优：隔离感最强。劣：**切换成本极高**，与"单人/小团队"定位冲突——用户往往要跨台搬稿子（PRD:28 说素材按工作台独立，真实需求却是两台间搬运）。适合企业级多租户。

### 范式 B：工作台 = 作用域层（Scope layer）

工作台不是"另一个应用"，而是当前应用的一个作用域。导航结构恒定，只有数据、规则、配置随作用域切换；每项配置带作用域徽标，顶部常驻身份条，切换轻量、原地发生。

- 优：导航心智稳定，切换成本低，规则独立通过徽标**逐项**表达，比整站换皮更精确。劣：隔离感弱，需靠徽标与状态条持续提示。Vercel、Linear 走这条。

### 范式 C：工作台 = 项目容器（Drive 式）

工作台是装项目的容器。侧栏第一段是 Home/Recents/Shared（跨台聚合），第二段才是工作台列表。

- 优：跨台聚合天然成立，新建=新建文件夹，心智最轻。劣：降格成文件夹后"规则独立"更难表达。Descript 用 Personal/General 可见性差异补，规则仍要进项目设置。

### 推荐：B 为主 + 嫁接 C 的聚合入口

三条理由：

1. **不能选 A**。六步流水线是全站唯一骨架（`AppSidebar.vue:156-163` 的 `flow` + `layouts/default.vue` 的 `STAGE_MAP`）。切换若整站换结构，用户要在两套骨架间重建心智——这正是"等于一份新工具台"的**成因**，不是解法。
2. **规则独立性 B 表达更准**。用户要确认的不是"这是另一个应用"，而是"我改的采集规则不会污染另一个工作台"，这需要逐项归属标注。
3. **C 的聚合可低成本嫁接**。侧栏「创作流程」之上加一段"最近"（跨台 3 条），拿到 C 的便利又不牺牲 B 的结构稳定。

三条界面规则：

- **可见**：任何因工作台而变的配置，标题右侧必须有 `ScopeBadge`；无徽标 = 全局默认。
- **可追溯**：点徽标展开固定格式「继承自 账号默认 → 本工作台已覆盖」（Vercel 双归属即此格式）。
- **可复制**：新建必须显式选"从模板 / 从现有复制 / 空白"，复制项以 checklist 呈现（素材库、采集规则、IP 风格、模型连接、成员）。Opus Clip 的 `Save as new kit` 即此交互。

---

## 五、MetaDream 具体改造方案

### 5.1 侧边栏（`AppSidebar.vue`）

```
┌──────────────────────────────┐
│ 稿 元弈梦媒            [«]  │ 品牌行 + 折叠按钮（保留）
├──────────────────────────────┤
│ ● AI自媒体工作台       ⌄    │ 身份条：配色点+名称+角色，卡片弹出
│   管理员 · 3 条规则生效      │ ← 替代原生 <select>（29-46 行）
├──────────────────────────────┤
│ 最近                         │ 新增：跨工作台最近 3 条（范式 C）
│  · 为什么你的口播留不住人    │
├──────────────────────────────┤
│ 创作流程                     │
│ 01 选题              ▾      │ 当前步骤展开子项
│    ├ 选题雷达  ├ 视频情报    │
│    ├ 对标账号  └ 素材库      │
│ 02 成稿 / 03 成片 / 04 封面  │
│ 05 一稿多吃 / 06 复盘        │
├──────────────────────────────┤
│ 工作室  任务与成果 / 会员    │
│         邀请奖励 / 工作台设置│
│ 资源    IP 风格 / 帮助       │
├──────────────────────────────┤
│ 微 微信用户  wechat_9a…  ⌃  │
└──────────────────────────────┘
```

1. 原生 `<select>` 换 `components/WorkspaceSwitcher.vue`：36px 胶囊（配色点 8px + 名称 + 角色 + `⌄`），面板复用 `Dialog.vue` 的 Teleport 改 popover，列工作台（名称/角色/规则条数/最近活跃）+ 底部 `＋ 新建工作台`。
2. 新增「最近」段，数据取已有 `/api/contents?limit=3`。
3. `flow` 数组（156-163 行）每项加 `children`，`sources.vue` 的 5 个 tab 从页内移到侧栏子项——**这是删掉页内 tab 卡片那一层的前提**。
4. 折叠态（`w-[60px]`）只留配色点，`title` 显示全名。

### 5.2 顶部条（`AppTopbar.vue`）

```
┌────────────────────────────────────────────────────────────────┐
│ ● AI自媒体工作台 ⌄ / 选题    [⌘K 搜索素材与稿件]     [＋ 采集] │
└────────────────────────────────────────────────────────────────┘
  ↑ 工作台胶囊（模式6）  ↑ 页面名      ↑ 全局搜索     ↑ 唯一主 CTA
```

1. **删掉六步步骤条**——与侧栏「创作流程」重复，非流程页是噪音。要进度感就在 `StatusStrip` 放一行小圆点（`● ● ○ ○ ○ ○`），仅流程页显示。
2. 面包屑首段升级为工作台胶囊，点击打开与侧栏同一个 `WorkspaceSwitcher`。
3. `＋ 新建`（96-130 行，18 项三组 Dialog）收敛为当前页单一主操作：`sources` 是「采集」、`writing` 是「新稿」、`cover` 是「生成封面」；跨页跳转移入 `⌘K`。

### 5.3 页面骨架（`PageShell.vue`）

```
┌────────┬─────────────────────────────────────┬──────────────┐
│        │ 页头  01 选题                       │ 上下文栏     │
│ 侧栏   │  挑选参考内容，提取全文，再进入成稿 │ （可开关）   │
│ 248px  │                       [＋ 采集]     │              │
│        ├─────────────────────────────────────┤ 当前视图     │
│        │ 状态条（40px 常驻）                 │ · 今日推荐   │
│        │ ● AI自媒体·管理员｜3 条规则生效     │ · 低粉爆款   │
│        │           [未保存 保存/清除][密度]  │              │
│        ├─────────────────────────────────────┤ 生效规则     │
│        │ 主区                                │ · 关键词 12  │
│        │ 筛选：全部类型·近7天·3条件 ▾        │ · 粉丝<1万   │
│        │ ┌──────┐┌──────┐┌──────┐            │ [编辑规则→]  │
│        │ │卡片  ││卡片  ││卡片  │            │              │
│        │ └──────┘└──────┘└──────┘            │ 任务 · 采集中1│
└────────┴─────────────────────────────────────┴──────────────┘
```

1. `layouts/default.vue:7` 改 `grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_320px] gap-6`；`max-w-[1120px]` → `max-w-[1440px]`（三区需要宽度）。
2. 新增 `components/PageShell.vue`：四槽位 `header`/`status`/`main`/`context`，`context` 在 `xl` 以下收抽屉；各 `pages/*.vue` 根的 `page-stack` 换为 `<PageShell>`。
3. 新增 `StatusStrip.vue`、`ContextPanel.vue`；三个浮动球归位：公告 → 状态条右侧铃铛，创作助手 → 上下文栏底部，回顶 `bottom-6 right-6` 且滚动 >600px 才出现。

### 5.4 配置的归属与收纳

| 配置项 | 现在 | 新位置 | 归属 | 组件 |
|---|---|---|---|---|
| 采集关键词与规则 | `sources.vue` 内联 | 上下文栏「生效规则」+ Sheet | 工作台级 | `Sheet.vue` |
| 选题角度 | `sources.vue` 按钮内联 | 同上 Sheet 第二段 | 工作台级 | `Sheet.vue` |
| 类型/来源/时间筛选 | 左列 190px 常驻 | 筛选 Sheet + 主区一行摘要 | 视图级 | `Sheet` + `useViewPreset` |
| 排序 | Select | 主区摘要行右侧 | 视图级 | `Select.vue` |
| 平台选择（8 胶囊） | Panel 内 | 筛选 Sheet 第一组 | 视图级 | `Sheet.vue` |
| 稿件保留 30 天提示 | `writing.vue` 顶部条 | 状态条右侧小字 | 全局 | `StatusStrip.vue` |
| 写稿模式/来源模式 | `writing.vue` 页头 | 保留（属操作层） | — | `Segmented.vue` |
| 项目名称/赛道/配色 | `settings.vue` basic | 保留 + 挂徽标 | 工作台级 | `ScopeBadge.vue` |
| 运营档案 7 字段 | 两个 `<details>` | 独立 Sheet | 账号级 | `Sheet.vue` |
| IP 风格 | `styles.vue` | 保留独立页，上下文栏引用 | 账号级 | — |
| 模型连接 | `settings.vue` services | 保留 + 挂徽标 | 工作台级 | `ScopeBadge.vue` |
| 密度 | 无 | 状态条三段控件 | 账号级 | `Segmented.vue` |

### 5.5 新建工作台引导（`NewWorkspaceWizard.vue`）

```
Step 1/4 选择起点
┌────────────┐┌────────────┐┌────────────┐┌────────────┐
│AI自媒体 ★  ││女性成长    ││知识科普    ││空白        │
│六步全开    ││4步+图文    ││5步         ││只建骨架    │
│12关键词    ││8关键词     ││10关键词    ││无预置      │
└────────────┘└────────────┘└────────────┘└────────────┘
                                  [从现有工作台复制 →]

Step 2/4 命名与赛道
  名称 [女性成长        ]   赛道 [个人成长 ▾]
  配色 ● 书卷紫  ○ 沉稳蓝  ○ 清爽绿  ○ 暖琥珀
  ⓘ 名称、赛道、配色只影响本工作台。

Step 3/4 复制哪些内容（仅当 Step1 选「从现有复制」）
  ☑ 采集关键词与规则（12 条）
  ☑ IP 风格库（3 套）
  ☐ 素材库（128 份，复制后两台各存一份）
  ☐ 模型连接（需重新填写密钥）
  ☐ 成员（当前 1 人）

Step 4/4 确认
  将创建：女性成长 · 个人成长 · 书卷紫
  预置：六步流水线 / 8 个采集关键词 / 2 套风格
  独立于：AI自媒体工作台（素材、稿件、任务、规则互不可见）
                        [返回]  [创建工作台]
```

要点：Step1 卡片必须**列出会预置什么**；Step3 每项标注代价（"复制后两台各存一份"）；Step4 显式写"独立于 XX 工作台"，直接回答 PRD:311 的 FAQ。

### 5.6 视觉降噪五动作

1. **选中态降权**：`sources.vue` 筛选器从 `bg-selected`（紫底白字）改 `border-accent/40 bg-accent/8 text-accent`；一屏最多 2 个实心强调块（主 CTA + 当前工作台）。
2. **留白节奏**：`page-stack` 统一 `1.25rem` 改为分层——页头→状态条 `0.75rem`、状态条→主区 `1.5rem`、卡片间 `1rem`。分组间距必须大于组内间距，这是分组能被读出来的唯一手段。
3. **字号收敛**：现并存 `10.5~15px` 八档，收敛为四档：`11px` 元信息 / `12.5px` 正文 / `14px` 小标题 / `16-19px` 区块标题。
4. **边框收敛**：`Panel`/`Card`/`Stat` 视觉雷同。改为只有 `Panel` 有边框，`Card` 仅底色，`Stat` 仅数字；一屏实线边框 ≤ 5 处。
5. **图标克制**：`flow` 组 6 个数字徽标现全为 accent 色，等于没有重点。改 `text-muted-foreground`，仅当前项 accent。

---

## 六、落地优先级

### P0（结构性问题，不做则其余无意义）

| # | 改动 | 文件 | 工作量 |
|---|---|---|---|
| 1 | 新增 `Sheet.vue`（右滑抽屉，复用 Dialog 的 Teleport/Transition） | `components/ui/Sheet.vue`（新建） | 0.5d |
| 2 | 新增 `PageShell.vue` 四槽位，layout 改三区栅格 | `components/PageShell.vue`（新建）、`layouts/default.vue:7` | 1d |
| 3 | `sources.vue` 筛选器搬进 Sheet，主区留一行摘要 | `pages/sources.vue`（190px 左列整段） | 1.5d |
| 4 | 新增 `WorkspaceSwitcher.vue` 替换原生 `<select>` | `AppSidebar.vue:29-46`、`AppTopbar.vue` | 1d |
| 5 | 新增 `StatusStrip.vue`（工作台 + 规则数 + 未保存状态） | `components/StatusStrip.vue`（新建） | 0.5d |
| 6 | 删顶部六步步骤条，进度感移交 StatusStrip | `components/AppTopbar.vue` | 0.25d |
| 7 | 清掉 8 处 `<details>`，配置类改 Sheet、说明类改展开 | `cover/settings/publish/writing/referral/help.vue` | 0.5d |

### P1（概念表达与降噪）

| # | 改动 | 文件 | 工作量 |
|---|---|---|---|
| 8 | 新增 `ScopeBadge.vue`，挂到赛道/配色/模型连接/采集规则 | `components/ui/ScopeBadge.vue`（新建）、`settings.vue`、`sources.vue` | 1d |
| 9 | 新增 `NewWorkspaceWizard.vue` 四步向导，替换 `navigateTo('/settings')` | `NewWorkspaceWizard.vue`（新建）、`AppSidebar.vue` onSwitch、`settings.vue:148-153` | 1.5d |
| 10 | 新增 `useViewPreset.ts`，顶部胶囊升级为可保存视图 | `composables/useViewPreset.ts`（新建）、`sources.vue` | 1d |
| 11 | 新增 `ContextPanel.vue`（当前视图/生效规则/任务） | `components/ContextPanel.vue`（新建） | 1d |
| 12 | `flow` 加 `children` 展开当前步骤；移除页内 5 个 tab 卡片 | `AppSidebar.vue:156-163`、`sources.vue` | 1d |
| 13 | 视觉降噪五动作 | `assets/css/main.css`、各 `pages/*.vue`、`ui/Panel.vue` | 1.5d |
| 14 | 浮动球归位 | `layouts/default.vue:18-47` | 0.25d |

### P2（体验打磨）

| # | 改动 | 文件 | 工作量 |
|---|---|---|---|
| 15 | 新增 `useDensity.ts` + 状态条三段密度控件 | `composables/useDensity.ts`（新建）、`StatusStrip.vue` | 0.5d |
| 16 | 侧栏「最近」段（跨工作台 3 条） | `AppSidebar.vue`、`useApi.ts` 加 `/api/contents/recent` | 0.5d |
| 17 | 切换工作台时顶部 2px 配色条动效 | `layouts/default.vue` | 0.25d |
| 18 | `＋ 新建` 从 18 项收敛为当前页主操作，跨页跳转移入 `⌘K` | `AppTopbar.vue:96-130` | 1d |
| 19 | `writing.vue`/`cover.vue` 左栏宽度统一到 PageShell context 栏 | `pages/writing.vue`、`pages/cover.vue` | 0.5d |
| 20 | `tasks.vue`/`billing.vue` 套 StatusStrip，去掉页头与 Tabs 间的空白层 | `pages/tasks.vue`、`pages/billing.vue` | 0.5d |

合计 P0 5.25d、P1 7.25d、P2 3.25d。

---

## 参考链接

**产品文档**

- Linear Workspaces — https://linear.app/docs/workspaces
- Linear Custom Views — https://linear.app/docs/custom-views
- Notion Intro to teamspaces — https://www.notion.com/help/intro-to-teamspaces
- Figma Team, folder, and file organization — https://www.figma.com/best-practices/team-file-organization/
- Vercel Environment variables — https://vercel.com/docs/environment-variables
- Descript Drive view — https://help.descript.com/descript-tour/drive-view
- Descript Editor interface — https://help.descript.com/descript-tour/the-editor-interface
- Descript View menu — https://help.descript.com/descript-tour/view-menu
- Opus Clip Brand Kit — https://help.opus.pro/docs/article/how-to-use-brand-kit
- Opus Clip Recipes — https://help.opus.pro/docs/article/how-to-use-recipes
- Typefully Social Sets and Accounts — https://support.typefully.com/en/articles/8717684-social-sets-and-accounts
- 飞书 使用多维表格视图 — https://www.feishu.cn/hc/zh-CN/articles/360049067931
- Retool App builder — https://docs.retool.com/build/apps/concepts/app-builder
- Jasper IQ — https://www.jasper.ai/

**设计原则**

- Buffer — Introducing a Calmer, More Flexible Buffer — https://buffer.com/resources/introducing-a-calmer-more-flexible-buffer/
- Buffer — A refreshed navigation & visual design — https://buffer.com/changelog/a-refreshed-navigation-visual-design-for-buffer
- NN/g Progressive Disclosure — https://www.nngroup.com/articles/progressive-disclosure/
- NN/g Accordions on Desktop — https://www.nngroup.com/articles/accordions-complex-content/

**本项目内参照**

- 线上参照站 — https://gxai.sscps.cn/workbench
- 实机截图 — `shots/full-sources.png`、`shots/full-today.png`
- 产品约定 — `docs/PRD.md`（第 28、93、292-302、311 行）
