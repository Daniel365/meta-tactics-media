---
title: 元造梦媒技能管理分类、导入与布局重构方案
date: 2026-12-21
version: v2.1
status: p0-implemented
scope: apps/web + apps/api/src/skills
refs:
  - docs/SKILL_MARKET_RESEARCH.md
  - docs/research/SKILL_MANAGER_DRAWER_STYLE_FIX.md
  - /Users/daniel/.memory/projects/metadream-skill-market.md
---

# 元造梦媒技能管理分类、导入与布局重构方案

> 目标：把「技能管理」从一组平铺、混合维度的列表，重构成用户能按创作任务找到技能、能直接导入本地技能、能在全屏页与嵌入式抽屉里都稳定工作的模块。
>
> 本文先做设计，随后已按 P0 落地代码；P1/P2 仍按本文分批推进。

## 修订记录

| 版本 | 日期 | 内容 |
|---|---|---|
| v1 | 2026-12-21 | 初稿：信息架构、全页/抽屉布局、导入三步、接口草图、验收 AC-01..15 |
| v2 | 2026-12-21 | 按 §17 审核意见修订：市场落位统一为独立抽屉（R4）；来源/状态只在工具条（R5）；抽屉以现行 `SideDrawer` 720px 可拖拽重写现状与容器规格，组件名改 `SideDrawer.vue`（R1、R2）；区分 `SkillSelector` / `SkillQuickPicker` / `SkillManagerDrawer` 三个组件（R3）；市场只展示 GitHub 星数（R6）；导入改为 `preview → commit` 两段接口并补齐范围、解析、重名、幂等、响应语义（§8、§9）；连接器与插件/套件移入附录 A；验收按 P0/P1/P2 分组并补负向用例；补回写规则、ESC 栈归属、注入预览、响应式双表 |
| v2.1 | 2026-12-21 | P0 实现回写：新增 `skill-import.service.ts` 与 `POST /skills/import/preview`、`POST /skills/import`；前端重写 `SkillCard.vue`、新增 `SkillDetailInspector.vue` / `SkillImportDialog.vue` / `useOverlayStack.ts` / `Switch.vue`，`SkillManagerPanel.vue` 左栏分类+工具条+三列详情、市场删手填 owner/repo，`SkillSelector` 加导入入口；新增 `e2e/skill-import-spec.mjs` 与 `e2e/skill-ui-spec.mjs` |

---

## 0. 假设与边界

- 工作区：`/Applications/MyWork/meta-tactics/meta-tactics-media/apps/web`，后端 `apps/api/src/skills`。
- 设计工具上下文：impeccable `context` 在该工作区返回 `NO_PRODUCT_MD`，但存在 incumbent visual implementation。也就是说：保留现有产品事实、功能、内容与视觉语言，只重排信息架构、层级和布局，不另起一套视觉世界。
- 本次未发起交互式方向选择：当前 UI 工作区唯一，且用户直接要求产出文档；按 `apps/web` 推定并在本文标注。若后续方向变更，优先改「分类主轴」和「全页/抽屉布局」两节，其余细节可沿用。
- 核心事实：Skill 是「SKILL.md + 附属文件」的按需指令包；Plugin 是带运行时生命周期的扩展单元；套件是组合产物（见附录 A）。
- 现有 surface 共 9 个：`sources | writing | production | cover | repurpose | publish | copilot | agentic | global`。其中 `global` 是跨环节生效标记，不是创作环节。本文的中文显示名沿用 `SURFACE_LABEL`：选题 / 成稿 / 成片 / 封面 / 一稿多吃 / 复盘 / 副驾 / 智能体规划 / 全局。
- **本次范围**：技能页 `/skills` 全页、`SkillManagerDrawer` 管理器抽屉、`SkillSelector` 底部加入口、`SkillMarketDrawer` 删除手填区、导入弹窗与后端导入接口。连接器管理、插件、套件不在本次范围，只在页头保留入口与路线图（附录 A）。
- **代码现状（2026-12-21 核对）**：
  - `SkillManagerPanel.vue`：根节点 `mx-auto w-full max-w-[1180px] @container`；embedded 模式用 `@xl:grid-cols-4`（4 张 Stat 卡）与 `@2xl:grid-cols-[200px_minmax(0,1fr)]`，非 embedded 模式用 `sm:` / `lg:` 视口断点。
  - `SkillManagerDrawer.vue`：`<SideDrawer size="lg" storage-key="skill-manager">`，`lg` 预设 720px，支持拖拽改宽并把宽度记忆在 localStorage（`metadream-drawer-w:skill-manager`）。
  - `SideDrawer.vue`：抽壳组件，负责标题、关闭、ESC、遮罩、滚动容器与拖拽把手。`Sheet.vue` 是另一个 ui 组件，本次不涉及。
  - `SkillSelector.vue`：自带 `SideDrawer` 的快捷选择器，只列出当前环节**已启用**的技能，`v-model:skills` 是「本次请求选中哪些」，不改全局启停。
  - `SkillQuickPicker.vue`：另一组件，「勾选即启用/停用」（全局开关）。
  - `SkillMarketDrawer.vue`：市场抽屉，含「或手动填写 owner/repo」折叠区与 GitHub 搜索。
  - 后端 `MARKET` 只有 `stars` / `tags`，没有使用量、安装量、更新时间。
  - 后端已有 `GET /api/skills/inject-preview?surface=&ids=`，返回某环节实际注入的文本。

---

## 1. 用户诉求拆解

用户原话与目标对应：

| 诉求 | 用户说的 | 设计结论 |
|---|---|---|
| 分类混乱 | 「skill 管理没有分类，很散，用户不知道怎么去找」 | 用「创作环节」作为主分类，来源/状态只做工具条筛选；全局技能单独成组 |
| 参考 WorkBuddy | 「参考 workbuddy 的技能市场，怎么去做交互的，怎么分类，怎么友好的用户交互，安装skill」 | 借鉴「市场 / 已安装」分离、卡片热度、一键安装、启停与卸载分离、搜索；按元造梦媒的环节模型重构 |
| 去掉 owner/repo 输入 | 「或手动填写 owner/repo 这个不太好用，就不要了」 | 前端删除手动 GitHub 表单；GitHub 安装只保留市场卡片的一键安装 |
| 增加导入 | 「改成直接在技能模块增加导入功能，可以直接导入skill的」 | 新增统一「导入技能」入口；P0 支持单个 `SKILL.md` 与多选 `.md`，两段式「预览 → 提交」，默认停用，预览期选挂载 |
| 样式重构 | 「技能管理这个页面需要样式布局重构下 /impeccable」 | 全页改三区工作台；嵌入式抽屉改紧凑主从布局；移除嵌套卡片、重复标题、整页级状态卡和横向溢出 |

---

## 2. WorkBuddy 拆解：值得抄什么，改造成什么

参考来源：[WorkBuddy 官方技能文档](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)、[搞懂 AI 的 WorkBuddy 技能市场教程](https://gaodong.ai/workbuddy/5-advanced/03-skills-market)。

### 2.1 WorkBuddy 的交互骨架

| 维度 | WorkBuddy 做法 | 用户价值 |
|---|---|---|
| 入口 | 左侧栏「专家·技能·连接器」→「技能」页签 | 和能力中心放一起，用户找能力时有稳定入口 |
| 一级分区 | 「技能市场」+「已安装」 | 找新技能和管已有技能分开，心智负担低 |
| 市场分类 | 推荐 / SkillHub / 套件 | 先给可信精选，再给社区长尾，再给组合包 |
| 市场信息 | 卡片展示使用量、安装量 | 用热度降低选择成本 |
| 排序 | 综合 / 使用量 / 安装量 / 更新，默认综合降序 | 用户可按目标切换，不必读完全部卡片 |
| 安装 | 卡片右上 `+` 一键安装；成功后顶部提示 | 路径短，反馈明确 |
| 添加入口 | 添加技能 → 上传技能 / 创建技能 / 查找技能 | 把「本地导入」「生成新技能」「搜索市场」放在同一个菜单 |
| 管理 | 搜索、启停、单个卸载、批量卸载 | 关闭和卸载语义分开，文件保留与彻底移除分开 |
| 对话侧 | 当前对话勾选技能 | 用户知道这次任务到底用了哪些技能 |

### 2.2 元造梦媒要借用与要差异化的地方

借用：

- 市场与已安装分开，入口稳定。
- 卡片展示可判断的信息：来源、正文长度、热度、已挂载环节。
- 安装后默认停用，由用户决定挂到哪个环节。
- 搜索 + 排序 + 启停 + 卸载形成完整闭环。

差异与不照搬：

- WorkBuddy 用「推荐 / SkillHub / 套件」做市场分类；元造梦媒的业务核心是「环节」，主分类必须是创作环节，全页左栏直接按 `SURFACE_LABEL` 中文名展示。
- WorkBuddy 的「套件」对应组合包，放 P2（见附录 A）。
- 不照搬「添加技能」下拉菜单：页头只放两个按钮，主按钮「导入技能」、次按钮「发现技能」，不加「创建技能」入口，避免第三个动作抢焦点。
- WorkBuddy 的市场热度是真实使用量；我们后端没有这组数据，卡片只展示真实存在的 GitHub 星数，不伪造使用量/安装量/更新时间。
- 用户明确要求去掉 owner/repo 手填；GitHub 安装只从市场卡片触发。
- 元造梦媒多了「挂载矩阵」和「正文注入预览」，这是产品特性，应成为详情面板的主内容，而不是藏在 JSON 里。

---

## 3. 现状问题诊断

### 3.1 信息架构问题

当前 `apps/web/app/components/skills/SkillManagerPanel.vue` 左侧树把三类维度混在同一层：

- 来源：`全部技能 / 内置技能 / GitHub / 本地导入`
- 状态：`已启用 / 已停用`
- 环节：`按环节挂载` 下的 9 个 surface

这导致用户看到一个长树，但每个节点都在回答不同问题：

- 「这是什么来源？」
- 「现在开没开？」
- 「它用在哪个环节？」

用户在找技能时脑子里的第一句话通常是「我要给封面找技能」，而不是「我要找 GitHub 来源的、已启用的技能」。来源和状态是筛选条件，不是分类主体。此外「按环节挂载」按 surface 字段匹配，而实际有用的是挂载关系 `mountedSurfaces`，两者混用会让「封面」视角漏掉只挂载、未写 surface 的技能。

### 3.2 交互问题

- 市场抽屉 `apps/web/app/components/SkillMarketDrawer.vue` 把 GitHub 搜索和「或手动填写 owner/repo」放在同一层，用户容易把「搜索」「手填」「精选」混为一谈。
- 安装按钮、卸载按钮、启停开关、挂载按钮都平铺在卡片 footer，层级重。
- 卡片上同时出现 `id`、来源色点、来源文字、已挂载环节 chips 和「已挂载 N 个环节」，同一信息说两遍；对用户价值低的内部 id 占了位置。
- 全页与抽屉共用同一个 `SkillManagerPanel.vue`，抽屉里直接渲染了全页的状态卡和工具栏。
- 两个抽屉的职责在代码里是分开的（`SkillSelector` 选本次请求用的技能；`SkillManagerDrawer` 管全局启停与挂载），但文档 v1 把它们写成了一个，容易把「已选 3/7」错误地带进管理器。

### 3.3 样式与容器现状（2026-12-21 重新核对）

旧诊断产物 `docs/research/SKILL_MANAGER_DRAWER_STYLE_FIX.md` 针对的是早期 560px `Sheet wide` 版本（`scrollWidth 622 > 549`、4 张 110px 状态卡、72px 宽卡片等），**已不能作为现行验收基线**。

按当前代码能确认的：

- 抽屉外壳是 `SideDrawer.vue`，`size="lg"` 预设 720px，可拖拽改宽并记忆宽度。
- `SkillManagerPanel.vue` 根已带 `@container`，嵌入式布局已改用容器查询变体（`@xl:grid-cols-4`、`@2xl:grid-cols-[200px_minmax(0,1fr)]`），「视口断点误判」在嵌入式模式下已不成立。
- 仍然成立的：抽屉内只要容器 ≥ `@xl` 就会渲染 4 张 Stat 卡和 200px 左栏，形成整页级重布局；卡片信息重复；全页与抽屉共用的工具条 `w-44` 搜索框在窄容器里挤压；ESC 关闭多层的归属没有统一在 `SideDrawer.vue`。

因此本文对抽屉的要求不再引用旧像素值，全部改为可测量的验收口径（§12.2、§15 AC-12），实现时以 720px 默认宽度与 520px 最小宽度实测为准。

---

## 4. 设计原则

1. **场景优先**：主分类回答「我在哪个创作环节」，来源和状态只做筛选。
2. **一个主轴**：左侧只有一套分类轴，不再把来源/状态/环节混成一棵树。
3. **渐进披露**：列表看摘要，详情看正文和挂载；不把所有操作堆在卡片上。
4. **全页与抽屉同源不同壳**：共享数据、卡片、状态机；布局按容器宽度切换，不按视口宽度切换。
5. **安装与导入分离**：市场负责发现与一键安装；导入负责本地技能；owner/repo 手填入口移除。
6. **默认收口**：新装/新导入技能默认停用，用户确认启用并挂载后才参与对应环节。
7. **保留视觉世界**：继续用现有 token、Button、Panel、Badge、Input、`SideDrawer`、Dialog；不新增颜色变量、不引入新 ui 组件、不另起紫色渐变、发光、emoji 标签等新语言。
8. **状态可见且单一来源**：启停、挂载、正文长度、来源、校验结果都有明确反馈；任何状态只在一处控件上表达，变更后用接口返回的数据回写列表、计数和摘要条。
9. **不发明数据**：界面上出现的每个数字/排序项都必须有后端字段支撑；没有的字段先不要出现在 P0。

---

## 5. 新信息架构

### 5.1 顶层结构

`/skills` 全页只有一个一级区段「我的技能」；市场不并入全页，继续由页头「发现技能」打开独立抽屉 `SkillMarketDrawer`。

```text
能力中心（页头面包屑，非本页内容）
├─ 技能            → /skills（本文对象）
└─ 连接器          → 页头入口跳转（只做入口，见附录 A）

技能 /skills
└─ 我的技能（左栏）
   ├─ 全部技能
   ├─ 按创作环节
   │  ├─ 选题 sources
   │  ├─ 成稿 writing
   │  ├─ 成片 production
   │  ├─ 封面 cover
   │  ├─ 一稿多吃 repurpose
   │  ├─ 复盘 publish
   │  ├─ 副驾 copilot
   │  └─ 智能体规划 agentic
   └─ 全局技能（global）

页头按钮
├─ [发现技能] → SkillMarketDrawer（独立抽屉：推荐精选 + GitHub 搜索 + 排序）
└─ [导入技能] → SkillImportDialog
```

说明与决策：

- **市场落位：方案 B**。市场是「发现」动作，不是第二个列表页，用独立抽屉不占左栏；全页左栏不再出现「技能市场」「我的来源」等子树。
- **来源维度只在一处**：工具条「来源筛选：全部 / 内置 / GitHub / 本地导入」。
- **状态维度只在一处**：工具条「状态筛选：全部 / 已启用 / 已停用」。左栏不放「已启用 / 已停用」入口，避免与工具条重复。
- **全局技能**单独成组，因为 `global` 跨所有环节生效，语义与创作环节不同。
- 左栏共 10 项：全部技能、8 个创作环节、全局技能。每项右侧显示数量。

### 5.2 筛选与排序

内容区顶部工具条：

| 控件 | 选项 | 默认值 |
|---|---|---|
| 搜索 | 名称 / 描述 / ID / 来源（在当前左栏视角内过滤） | 空 |
| 来源筛选 | 全部 / 内置 / GitHub / 本地导入 | 全部 |
| 状态筛选 | 全部 / 已启用 / 已停用 | 全部 |
| 排序 | 最近更新（默认）/ 名称 / 正文长度 | 最近更新 |
| 视图 | 卡片 / 紧凑列表 | 卡片 |

- 左栏视角、搜索、来源、状态、排序之间是 AND 关系。
- 市场抽屉排序（P0）：星数（默认）/ 最近更新 / 名称。数据来源：`MARKET` 的 `stars`，GitHub 搜索沿用后端 `sort: 'stars' | 'updated'`。
- 市场卡片不显示使用量、安装量、更新时间；这三项的真实埋点排序放 P2。

### 5.3 分类标签体系

每个 Skill 展示三类标签：

| 类型 | 示例 | 用途 | 阶段 |
|---|---|---|---|
| 环节标签 | 成稿 / 封面 / 全局 | 挂载关系（已安装）或建议环节（市场） | P0 |
| 来源标签 | 内置 / GitHub / 本地导入 | 卡片上的一枚文本 chip | P0 |
| 能力标签 | 结构化输出 / 文案 / 审核 / 检索 / 剪辑 | 搜索关键词与推荐 | P1，见下 |

能力标签在 P1 单建独立关键词表（`capabilityTags` 字段 + 导入预览里允许用户补打）。**不复用 `suggestSurfaces()`**：它推断的是挂载环节，复用会把「封面 / 写作」当成能力标签，与环节标签重复。P1 若不做关键词表，就删除能力标签这一行，不在 P0 留半成品字段。

---

## 6. 全页布局方案

### 6.1 结构

```text
┌──────────────────────────────────────────────────────────────┐
│ 能力中心 / 连接器                        （顶部入口，只跳转）  │
│ 技能  管理创作各环节使用的指令包    [发现技能]  [导入技能]     │
├────────────────┬───────────────────────────────┬─────────────┤
│ 左栏 224px     │ 工具条：搜索 · 来源 · 状态 · 排序 · 视图 │ 详情 360px  │
│ 全部技能       │ 摘要：已安装 12 · 已启用 8 · 覆盖 5 个环节 │ 摘要        │
│ 按创作环节     │                               │ 正文预览    │
│  选题 … 智能体 │ 卡片网格（auto-fill 240px）    │ 挂载开关    │
│ 全局技能       │                               │ 注入效果预览 │
│                │                               │ 来源与校验  │
└────────────────┴───────────────────────────────┴─────────────┘
```

- 默认选中「全部技能」；未选中任何卡片时右侧详情区显示引导文案（「从左侧选一个技能查看正文与挂载」），不自动展开第一个。
- 页头两个按钮：次按钮 `[发现技能]` 打开 `SkillMarketDrawer`；主按钮 `[导入技能]` 打开 `SkillImportDialog`。

### 6.2 视觉规则

- 页面容器：`mx-auto w-full max-w-[1440px] px-6 py-6`，全页 gutter 一致。
- 三栏 gap：`16px`；左栏 `w-56 shrink-0`；详情 `w-[360px] shrink-0`；内容区显式 `min-w-0`。
- 卡片网格：`grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]`，避免单列 grid 被长内容撑破（见 memory `css-grid-single-column-overflow`）。
- 左栏是平铺列表，不是卡片树：每组一个 12px 标题，下面 32px 行高，选中态用左侧 2px accent 指示条 + 浅背景；每行右侧灰色数量。
- 摘要条是一行文字 chips：`已安装 12 · 已启用 8 · 覆盖 5 个环节 · 本地导入 3`。替代原 4 张大状态卡。
- 卡片是单层容器：去掉 `Panel` 内的伪嵌套，卡片自身就是 border + bg + radius。
- 卡片 footer 只放主操作：启停 Switch + 「详情」；卸载收进卡片 `...` 菜单。
- 详情面板：`sticky; top: 16px`，**自身不做独立滚动**，跟随页面滚动；只有「正文预览」块在超过约 24 行时折叠，提供「展开全文 / 收起」，避免滚动套滚动。
- 页面宽度不足时详情改为右侧浮出覆盖层，规则见 §12.1。
- 所有长 ID、repo、sha256 用 `truncate` 或 `break-all`，并给 `title`。
- 空态不是一句「暂无数据」：要有动作入口，如「导入 SKILL.md」「去市场看看」。

### 6.3 卡片内容

```text
┌──────────────────────────────┐
│ 封面标题公式           [Switch]│
│ 按爆款公式生成 10 个备选标题    │
│ [封面] [成稿] [本地导入]       │
│ 正文 1,240 字          详情 → │
└──────────────────────────────┘
```

信息优先级：名称 → 状态 → 描述 → 环节 → 来源 → 正文长度 → 操作。

- 展示：名称（一行截断）、描述（两行截断）、环节 chips（即挂载关系；`global` 显示为「全局」）、来源文本 chip（内置 / GitHub / 本地导入，含 GitHub 时 hover 显示 `owner/repo`）、正文长度、启停 Switch、详情入口。
- 不展示：技能 `id`、「已挂载 N 个环节」这类与 chips 重复的汇总。
- Switch 必须 `@click.stop`，点开关只切启停，不触发「点卡片进详情」；「详情」与卡片主体都进详情。
- 卡片主体是键盘可达的按钮语义（Enter / Space 进入详情）。
- 市场卡片（`SkillMarketDrawer` 内）：名称、`owner/repo`、描述两行、`★ 1,234`（标签写「GitHub 星数」）、建议环节 chips、右上 `+ 安装` / `已安装`。

---

## 7. 嵌入式抽屉布局方案

### 7.1 三个组件，别混

| 组件 | 在哪 | 职责 | 本次改动 |
|---|---|---|---|
| `SkillSelector.vue` | 创作页头部（如 writing / cover / production） | 只列「当前环节 + 已启用」的技能；`v-model:skills` 决定**本次请求**带哪些技能，不改全局启停；点「管理全部技能 →」emit `manage` | 抽屉底部加「导入技能」；其余语义不变（§10.4） |
| `SkillQuickPicker.vue` | 全局副驾 / Agent 快捷勾选 | 勾选即启用 / 停用（全局开关） | 不改 |
| `SkillManagerDrawer.vue` | 「管理全部技能 →」、`/skills` 之外的嵌入式管理入口 | 全局启停、挂载、卸载、导入 | **本次重构对象** |

关键区分：管理器没有「已选 x / y」「本次使用」「完成勾选」这类语义。它只有全局状态：已启用 N / 共 M。

### 7.2 管理器容器（`SideDrawer.vue`）

- 抽壳：`SideDrawer.vue` 负责标题、关闭按钮、ESC、遮罩、滚动容器、拖拽把手；内容区 padding 由 `SideDrawer` 统一给，`SkillManagerPanel` 在抽屉内 padding 清零。`Sheet.vue` 不在本次改动里。
- 宽度：沿用 `size="lg"`（720px 预设）与可拖拽 + localStorage 记忆；新增约束：最小宽度 520px，最大宽度 `min(920px, calc(100vw - 48px))`。拖拽宽度被记住，刷新后保持。
- 抽屉内一律用容器查询，以 `SkillManagerPanel` 根的 `@container` 为容器：

```css
/* 管理器的两种容器态（示意） */
@container (max-width: 619px) {
  /* 窄态：隐藏左栏，分类收为顶部下拉 */
}
@container (min-width: 620px) {
  /* 宽态：左栏 176px（当前环节 / 全部技能 / 已启用）+ 单列 compact 列表 */
}
```

- 宽态阈值 620px 与最小宽度 520px 兼容：默认 720px 是宽态；用户把抽屉拖到 619px 以下自动进窄态，这是预期行为，不是溢出。
- 高度沿用 `SideDrawer` 既有行为，不另设固定高度。

### 7.3 管理器布局（主从）

```text
┌──────────────────────────────────────────────┐
│ 技能管理                                 [×]  │
├────────────┬─────────────────────────────────┤
│ 176px      │ 搜索                            │
│ 当前环节   │                                 │
│ 全部技能   │ compact 列表（单列）             │
│ 已启用     │                                 │
├────────────┴─────────────────────────────────┤
│ 已启用 7 / 共 12          [导入技能]  [完成]  │
└──────────────────────────────────────────────┘
```

- 从创作页打开时，左栏首项为「当前环节（写作）」，默认选中它，只列挂载到该环节的技能；「全部技能」= 不带过滤；「已启用」= 全部已启用技能（`enabled = true`，不带环节过滤）。管理器左栏**不放**「已停用」「本地导入」「内置」。
- 窄态（容器 < 620px）：左栏隐藏，顶部改为「分类」下拉，选项为 全部技能 / 当前环节 / 已启用。
- 底部 sticky 操作栏常驻：左侧计数文字「已启用 7 / 共 12」，右侧次按钮「导入技能」、主按钮「完成」。「完成」只是关闭抽屉，不提交任何勾选。
- 卡片用 `compact` 变体：单行标题、两行内描述、启停 Switch、只读环节 chips；点卡片进详情视图；点 Switch 只切启停。
- 详情视图：在同一个 `SideDrawer` 内把内容整体替换为 `SkillDetailInspector`，顶部提供「← 返回」；不再打开第二层 Sheet。返回时保留左栏、搜索词与滚动位置。
- 抽屉里不出现 4 张 Stat 卡、不出现全页 PageHeader、不出现嵌套 `Panel`、不出现 `scrollWidth > clientWidth`。
- 从 `SkillSelector` 内触发导入：导入完成后打开管理器并定位该技能（见 §10.4）。

### 7.4 ESC 栈

由 `SideDrawer.vue` 统一维护全局栈（如现版本无栈则在此新增，业务抽屉不各自监听 `keydown.esc`），只有栈顶响应 Escape：

1. 若有打开中的 Dialog / Dropdown / Popover：它们先关（导入弹窗 `SkillImportDialog` 优先于抽屉）。
2. 若抽屉处于详情视图：回到列表视图。
3. 否则关闭抽屉。

关闭后焦点回到触发按钮（`SkillSelector` 的触发按钮、卡片的「管理全部技能 →」等）。

---

## 8. 导入技能交互

### 8.1 入口

| 位置 | 形式 | 文案 |
|---|---|---|
| `/skills` 全页页头 | 主按钮 | 导入技能 |
| `SkillManagerDrawer` 底部操作栏 | 次按钮 | 导入技能 |
| 空态（全页与抽屉） | 主 CTA | 导入 SKILL.md |
| `SkillSelector` 抽屉底部 | 次按钮 | 导入技能 |

所有入口打开同一个 `SkillImportDialog.vue`。不设「添加技能」下拉菜单。

### 8.2 支持范围

| 阶段 | 支持 | 说明 |
|---|---|---|
| P0 | 单个 `SKILL.md`、一个或多个 `.md` / `.markdown`，每个文件是一个独立技能 | P0 的 UI 文案只写「SKILL.md / .md」，不出现 zip、文件夹字样 |
| P1 | 目录、`.zip` 技能包 | 浏览器目录选择需 `webkitdirectory` 取 `webkitRelativePath`，拖入目录需 `DataTransferItem.webkitGetAsEntry()` 递归；上传时把相对路径一并传给后端并保留 `references/*.md` 等层级；zip 解压限制见 §8.5 |

### 8.3 三步流程

```text
1. 选择文件
   ┌─────────────────────────────────────┐
   │  拖入 SKILL.md 或 .md 到这里          │
   │  支持 SKILL.md、.md，可一次选多个      │
   │            [选择文件]                │
   └─────────────────────────────────────┘
   前端只做扩展名、单文件大小、数量预检；不发解析。

2. 预览与校验（后端 preview 返回，不落库）
   ┌ 封面标题公式.md ─────────────── 可导入 ┐
   │ 名称：封面标题公式（来自 frontmatter）  │
   │ 描述：按爆款公式生成 10 个备选标题        │
   │ 正文：1,240 字 · 24.3 KB · SHA-256 abcd… │
   │ 建议挂载：[封面] [成稿]（可改）           │
   └────────────────────────────────────────┘
   ┌ 老技能.md ─────────────── 重名，与「老技能」(local) 冲突 ┐
   │ 同名冲突： ( ) 另存副本，生成 local-laojineng-2（默认）   │
   │            ( ) 覆盖现有本地技能（保留启用状态与挂载）      │
   │            ( ) 跳过                                       │
   └───────────────────────────────────────────────────────────┘
   全局选项：[ ] 导入后立即启用（默认关）
   底部：[取消]  [确认导入 2 项]

3. 结果
   已导入 1 项 · 跳过 0 · 失败 0
   ✓ 封面标题公式 → local-fengmian-biaoti-gongshi（默认停用）
   [查看详情]  [继续导入]  [完成]
```

- 预览里每张候选卡显示：文件名、解析出的名称与来源（frontmatter / 标题 / 文件名）、描述或「未填写描述」提示、正文字数、字节数、sha256 前 8 位、建议挂载、状态（可导入 / 重名冲突 / 已存在相同内容 / 无法导入 + 原因）。
- 「导入后立即启用」是全局的，默认关；挂载环节按候选单独勾选，默认取 `suggestSurfaces()`，可取消。
- 挂载与启停独立：停用状态下挂载关系也写入，只是 `SkillSelector` 只列已启用技能，启用后才出现。

### 8.4 解析与校验规则（P0）

| 项 | 规则 |
|---|---|
| 接受类型 | 按扩展名 `.md` / `.markdown`（文件名 `SKILL.md` 同样匹配）；其他类型前端直接拒绝，文案「只支持 .md 文件」 |
| 单文件大小 | ≤ 512 KB；超出→该文件标记「无法导入：超过 512 KB」 |
| 数量 | 单次 ≤ 20 个文件；超出前端拦截并提示 |
| 空文件 | 0 字节或去空白后为空 → 失败「文件为空」 |
| 编码 | 去 BOM，要求 UTF-8；非法 UTF-8 → 失败「需要 UTF-8 编码」 |
| 名称 `name` | 依次取 frontmatter `name` → 正文第一个 `# 标题` → 文件名去扩展名；截断到 80 字符。`nameFrom` 告诉前端来源；走文件名兜底时预览显示提示，不阻断 |
| 描述 `description` | frontmatter `description` → 正文第一段非标题文本；截断到 400 字符；都没有则为空串，列表显示「未填写描述」，预览给提示但不阻断 |
| 正文长度 | 展示字数；超 6000 字提示「较长，注入时按现有策略处理」，不阻断 |
| 正文不改写 | 原样保存正文（去 BOM 后），不做标题/段落重排 |
| 建议挂载 | `suggestSurfaces()`（现有函数，输入 name + description） |
| 校验结果 | 逐候选展示，互不影响；预览阶段不写库、不写盘 |

### 8.5 重名、副本、覆盖、幂等（P0）

本地导入技能的 `id` 规则：`local-<slug(name)>`，slug 为小写、非字母数字转 `-`、去首尾 `-`。例如 `local-fengmian-biaoti-gongshi`。

| 情形 | 处理 |
|---|---|
| 无冲突 | 动作 `create`，`id = local-<slug>` |
| 与已有技能 `id` 相同 | 标记重名冲突，`conflictWith` 返回对方 `id / name / source / sameContent` |
| 默认动作 | 冲突时默认 `copy`（另存副本），生成新 `id = local-<slug>-<n>`，`n` 取最小可用正整数（-2、-3…）；**不改**任何现有技能的 `id`、`skills[]`、挂载关系 |
| 相同内容 | 冲突对象 `sha256` 与本次相同 → `sameContent: true`，默认动作改为 `skip`（跳过，内容相同），用户可手动改为 `copy` |
| 覆盖 | 仅当冲突对象 `source === 'local'` 时可选。覆盖保留原 `id / enabled / 挂载关系 / importedAt 之外的时间字段`，只更新 `name / description / body / bodyLength / sha256 / fileName / sizeBytes / manifestPath`；若本次勾选「立即启用」则改为启用。与内置、GitHub 技能冲突时**不提供**覆盖 |
| 幂等 | 同一批重复提交同一 token 视为无效（token 一次性）；对已存在的相同内容再次导入，命中「相同内容 → 默认跳过」 |
| 默认状态 | `enabled = false`；仅当 `enable: true` 时启用 |

### 8.6 与 GitHub 手填的关系

- 删除 `SkillMarketDrawer.vue` 中「或手动填写 owner/repo」折叠区及其表单状态、文案与样式。
- 市场卡片继续走 `installGithub`，用户只点卡片上的安装按钮。
- `POST /api/skills/install` 作为兼容内部接口保留，但前端不再展示入口、不出现在文案和引导里。
- 导入流程不使用 GitHub URL，不走 `assertAllowedUrl`，因为来源是本地文件。

---

## 9. 数据与接口方案

### 9.1 模型字段

在现有 `SkillItem` 上补齐或明确：

```ts
type SkillSource = 'builtin' | 'github' | 'local';

interface SkillItem {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  enabled: boolean;
  mountedSurfaces: SkillSurface[];
  bodyLength?: number;
  body?: string;
  sha256?: string;
  manifestPath?: string;
  owner?: string;
  repo?: string;
  ref?: string;
  subdir?: string;
  installedAt?: string;
  importedAt?: string;     // 新增：本地导入时间（ISO）
  fileName?: string;       // 新增：本地导入原文件名
  sizeBytes?: number;      // 新增：正文字节数
  fileCount?: number;      // P1：技能包文件数
  capabilityTags?: string[]; // P1：独立关键词表
}
```

不新增任何「使用量 / 安装量 / 更新时间 / 推荐度」字段（P2 埋点另行设计）。「最近更新」排序用现有 `installedAt / importedAt` 中较新的一个。

### 9.2 接口：preview → commit 两段

**第一段：预览（不落库、不写盘）**

```http
POST /api/skills/import/preview
Content-Type: multipart/form-data

files: File[]   // 1..20 个，每个 ≤512KB，.md / .markdown
```

响应：

```ts
interface ImportPreviewCandidate {
  candidateId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  status: 'ok' | 'conflict' | 'invalid';
  reason?: string;            // status = invalid 时的原因
  parsed?: {
    name: string;
    description: string;
    bodyLength: number;
    nameFrom: 'frontmatter' | 'heading' | 'filename';
    descriptionFrom: 'frontmatter' | 'paragraph' | 'none';
  };
  suggestedSurfaces: SkillSurface[];
  conflictWith?: { id: string; name: string; source: SkillSource; sameContent: boolean };
  defaultAction: 'create' | 'copy' | 'overwrite' | 'skip';
  proposedId: string;         // create：local-<slug>；copy：local-<slug>-<n>；overwrite：原 id
}

interface ImportPreviewResponse {
  token: string;              // 预览批次句柄
  expiresAt: string;          // ISO，默认 10 分钟后过期
  candidates: ImportPreviewCandidate[];
}
```

暂存策略：服务端进程内 `Map<token, { files, createdAt, used }>`，TTL 10 分钟，每用户最多 5 个未提交批次；不写数据库、不写磁盘。服务重启或过期后 token 失效，返回 `410 { code: 'IMPORT_TOKEN_EXPIRED' }`，前端提示「预览已过期，请重新选择文件」。

**第二段：提交（一次性）**

```http
POST /api/skills/import
Content-Type: application/json

{
  token: string,
  items: Array<{
    candidateId: string,
    action: 'create' | 'copy' | 'overwrite' | 'skip',
    enable?: boolean,          // 默认 false
    mounts?: SkillSurface[]    // 缺省取 suggestedSurfaces
  }>
}
```

响应：

```ts
interface ImportCommitResponse {
  status: 'ok' | 'partial' | 'failed';
  results: Array<{
    candidateId: string;
    fileName: string;
    outcome: 'created' | 'overwritten' | 'copied' | 'skipped' | 'failed';
    id?: string;
    reason?: string;
  }>;
}
```

语义：

- `status`：无 `failed` → `ok`（全是 `skipped` 也算 `ok`）；有成功也有 `failed` → `partial`；没有任何成功且存在 `failed` → `failed`。
- 每条候选独立落库，一条失败不影响其他条；`overwrite` 与 `copied` 都在结果里带最终 `id`。
- `overwrite` 仅在后端再次校验冲突对象 `source === 'local'`，否则该条 `failed`（`reason: '只能覆盖本地导入的技能'`）。
- token 用后即废；重复提交返回 `409 { code: 'IMPORT_TOKEN_USED' }`。

### 9.3 后端实现落点

- `apps/api/src/skills/skill.controller.ts`：新增 `POST /skills/import/preview`、`POST /skills/import`。
- `apps/api/src/skills/dto/skill.dto.ts`：新增 `CommitImportDto`（含 `items` 校验）；preview 走 multipart，不建 DTO 文件字段。
- 新增 `apps/api/src/skills/skill-import.service.ts`：集中放扩展名/大小校验、BOM 与 UTF-8 检查、`name`/`description` 解析回退、slug 与副本 id、冲突判定、token 暂存与过期、commit 执行；P1 的 zip 解压、相对路径保留、symlink 检查也放这里。
- `apps/api/src/skills/skill.service.ts`：复用 `parseFrontmatter()`、`suggestSurfaces()`、`sha256`、`persist()`、`persistMount()`；对外暴露 `previewImport()` / `commitImport()` 或由 controller 调 `SkillImportService` 后写回。
- `apps/api/src/skills/skill.entity.ts`：补 `importedAt / fileName / sizeBytes`（P1 再补 `fileCount / capabilityTags`）。
- P1 zip 限制（先写进设计）：压缩包 ≤ 10 MB；条目数 ≤ 1000；解压后总大小 ≤ 20 MB；单条目解压后大小 / 压缩后大小 ≤ 100:1；拦截 `../`、绝对路径、盘符、zip slip 与 symlink 条目，逐条失败且不落盘。
- 文件上传方式：P0 用现有项目已启用的 multipart 方案（不新增依赖）；若现有只用 JSON body，则 preview 接受 `multipart/form-data` 需要确认 `@nestjs/platform-express` 的 `FilesInterceptor` 可用，不可用则改用 `{ files: [{ fileName, contentBase64 }] }` JSON，前端 `await file.text()` 读取。实现时二选一并写进接口测试。

### 9.4 前端实现落点

| 文件 | 改动 |
|---|---|
| `apps/web/app/components/skills/SkillManagerPanel.vue` | 全页三区布局、左栏单轴（全部/环节/全局）、工具条、摘要条、空态；详情面板走 `SkillDetailInspector`；embedded 模式隐藏 Stat 卡与 PageHeader，padding 清零 |
| `apps/web/app/components/skills/SkillManagerDrawer.vue` | 保留 `SideDrawer size="lg"` 与可拖拽，最小宽 520；容器查询宽/窄态；compact 单列、主从详情、底部计数与「导入技能 / 完成」 |
| `apps/web/app/components/ui/SideDrawer.vue` | 维护 ESC 栈与焦点回退；支持 `minWidth`（默认值不变，管理器传 520） |
| `apps/web/app/components/SkillCard.vue` | 单层卡片、不再展示 `id` 与「已挂载 N 个环节」；`compact` 变体；Switch `@click.stop`；卡片主体键盘可达 |
| `apps/web/app/components/SkillMarketDrawer.vue` | 删除 owner/repo 手填区及文案；卡片只展示 GitHub 星数；排序 星数 / 最近更新 / 名称 |
| `apps/web/app/components/skills/SkillImportDialog.vue`（新增） | 选文件 → 预览与校验 → 结果；多候选、重名动作、挂载与立即启用；从 `SkillSelector` 打开时结果页多一个「启用并挂载到<当前环节>」 |
| `apps/web/app/components/skills/SkillDetailInspector.vue`（新增） | 摘要 / 正文预览（可折叠）/ 挂载开关 / 来源与校验（sha256、文件名、大小、时间）/ 注入效果预览；JSON 放折叠区 |
| `apps/web/app/components/SkillSelector.vue` | 抽屉底部加「导入技能」（打开 `SkillImportDialog`）；不改勾选语义 |
| `apps/web/app/composables/useSkills.ts` | 新增 `importPreview(files)`、`importCommit(payload)`；`SkillItem` 补字段 |
| `apps/web/app/pages/skills/index.vue` | 接入新 Panel；title / description / 面包屑收口 |
| `apps/web/app/pages/skills/[id].vue` | 复用 `SkillDetailInspector` 内容块，保持全页详情一致 |

---

## 10. 交互细节

### 10.1 查找技能

1. 用户进入 `/skills`，默认选中「我的技能 → 全部技能」。
2. 左栏点击「封面」，内容区只显示**挂载到 `cover`** 的技能（按 `mountedSurfaces` 判断；`global` 不混入，它在「全局技能」单独看）。
3. 工具条搜索「标题」，在当前视角内按名称 / 描述 / ID / 来源过滤。
4. 来源筛选切到「本地导入」、状态筛选切到「已启用」，结果继续收窄；「清空筛选」一键恢复默认。
5. 点击卡片或「详情」，右侧 inspector 展开该技能详情。
6. 任一左栏项的右侧数量 = 该视角下技能总数（不受搜索与筛选影响），保持稳定参照。

### 10.2 安装市场技能

1. 页头点击「发现技能」，打开 `SkillMarketDrawer`（独立抽屉，不是 `/skills` 的子页）。
2. 抽屉内是「推荐精选」（来自后端 curated `MARKET`，按人工顺序）与 GitHub 搜索（关键词搜索仓库，按 星数 / 最近更新 排序）。
3. 卡片展示：名称、`owner/repo`、描述、`GitHub 星数 ★ 1,234`、建议环节 chips。不展示使用量、安装量、更新时间。
4. 点击卡片右上 `+`：按钮进入 loading，禁止重复点击；成功后顶部 toast「已安装「XX」，默认停用」，toast 带「去挂载」。
5. 点「去挂载」→ 打开该技能详情并定位到挂载区；卡片 `+` 变为「已安装」，再点进详情。
6. 未登录 / 网络失败等错误用既有 toast 文案，不新增专门页面。

### 10.3 导入本地技能

1. 在 §8.1 任一入口点击「导入技能」，打开 `SkillImportDialog`。
2. 拖入或选择 `SKILL.md` / `.md`（可多选，最多 20 个）。
3. 前端预检扩展名、大小、数量；通过后立即调 `importPreview(files)`，弹窗进入「解析中」加载态。
4. 预览卡逐条展示解析结果、建议挂载、字数、字节数、sha256 前 8 位；重名或相同内容的候选展示可选动作，默认按 §8.5。
5. 用户可逐条改挂载、改重名动作，全局勾选「导入后立即启用」（默认关）。
6. 点击「确认导入 N 项」调 `importCommit`；按钮 loading，禁止重复提交；`invalid` 与 `skip` 的候选不提交。
7. 结果页逐条展示 `created / overwritten / copied / skipped / failed` 与原因；顶部汇总「已导入 x · 覆盖 y · 跳过 z · 失败 w」。
8. 结果页动作：「查看详情」（有成功项时，打开第一条成功的详情）、「继续导入」（回到第 1 步，清空 token）、「完成」（关闭弹窗并刷新列表与计数）。在 `SkillSelector` 内打开时，有成功项时额外显示主按钮「启用并挂载到<当前环节>」，点击后对该技能 `setEnabled(true)` + `setMount(surface, true)`，然后打开 `SkillManagerDrawer` 定位到它。
9. token 过期（410）时提示「预览已过期，请重新选择文件」并回到第 1 步，不静默失败。

### 10.4 在创作页使用技能（两个入口分清）

`SkillSelector`（既有行为，本次只加导入）：

1. 创作页头部显示当前环节已启用技能数。
2. 点击打开它自己的 `SideDrawer`，只列出当前环节**已启用**的技能。
3. 用户勾选「本次请求要用的技能」，底部显示已选数；点「完成」关闭，结果以 `skills[]` 随请求传给后端。**它不改全局启停**，也不写挂载关系。
4. 底部新增「导入技能」→ 打开 `SkillImportDialog`；导入的新技能默认停用，所以不会立刻出现在只列已启用的选择器里；结果页的「启用并挂载到<当前环节>」按钮是用户显式启用它的唯一快捷路径（也可以点「管理全部技能 →」去启用）。
5. 点「管理全部技能 →」：先关闭 `SkillSelector` 的抽屉，再打开 `SkillManagerDrawer`（由页面既有 `@manage` 处理）。

`SkillManagerDrawer`：全局启停 / 挂载 / 卸载 / 导入，没有「已选」计数与勾选语义（§7.3）。

`SkillQuickPicker`：保持现状（勾选即启停），不在本次改动。

### 10.5 启停、挂载、卸载与回写

- 启停是全局开关：停用的技能保留在列表里，但不出现在 `SkillSelector` 候选里（已勾选的失效 id 由 `SkillSelector.load()` 自动剔除）。
- 挂载是关系：一个技能可挂多个环节，`global` 单独展示为「全局生效」；在详情里用 checkbox 调 `setMount(id, surface, enabled)`。
- 卸载是删除：需要二次确认，确认后从列表和挂载关系中移除（`DELETE /skills/:id`）。
- 卡片只放启停 Switch；详情做挂载与卸载；三者不放在同一行抢主操作。
- **回写规则**：任何 `setEnabled` / `setMount` / `uninstall` / 导入成功后，用接口返回的 `skill` 回写列表，并同步底部/全页的计数与摘要条；若详情当前打开的是被卸载的技能，关闭详情并选中相邻卡片；若卸载的是列表最后一项，详情回到空引导文案。

### 10.6 注入效果预览（P0）

- 详情面板新增「注入效果预览」块，调用现有 `GET /api/skills/inject-preview?surface=<surface>&ids=<id>`（实际签名以实现时 controller 为准），展示该技能在某个已挂载环节里实际会被注入的文本。
- 默认展示第一个已挂载的创作环节（`global` 不作为默认）；没有挂载时不发请求，显示「挂载到环节后可预览注入效果」。
- 内容过长时与正文预览同样折叠；这里是只读预览，不提供编辑。
- 在线编辑正文、名称、描述不在 P0/P1 承诺范围内；改名称/描述排 P1，正文编辑明确不做。

---

## 11. 状态、空态与反馈

| 状态 | 表现 |
|---|---|
| 加载中 | 左栏与工具条先出，内容区 skeleton 卡片；详情面板显示「载入详情」 |
| 空：无已安装技能 | 文字标记「技」，文案「还没有技能。导入一个 SKILL.md，或去市场挑一个。」按钮「导入技能」「发现技能」 |
| 空：分类下无技能 | 「这个环节还没有技能。」按钮「去导入」「去发现」 |
| 搜索/筛选无结果 | 「没有匹配当前条件的技能。」按钮「清空筛选」 |
| 预览解析中 | 弹窗内逐候选 loading 占位，可取消（取消不发 commit） |
| 预览过期 | 提示「预览已过期，请重新选择文件」，回到选文件步 |
| 导入部分失败 | 结果页逐条列出 `failed` + 原因，成功项已落库并刷新列表 |
| 安装中 | 卡片按钮 loading，禁止重复点击 |
| 安装成功 | toast「已安装「XX」，默认停用」+「去挂载」 |
| 启用/停用成功 | Switch 即时更新；抽屉底部计数与摘要条同步；轻量 toast |
| 挂载变更成功 | 详情 checkbox 更新；卡片 chips 更新；摘要条「覆盖 N 个环节」更新 |
| 卸载成功 | 列表移除，toast「已卸载 XX」，提供撤销入口（撤销 P1） |
| 请求失败 | 保持操作前状态，toast 错误原因；不乐观回滚计数 |

---

## 12. 响应式与可访问性

### 12.1 全页（`/skills`，按视口宽度）

| 视口宽度 | 行为 |
|---|---|
| ≥ 1440px | 左栏 224px + 内容区（auto-fill 卡片）+ 详情 360px 常驻 |
| 1280–1439px | 左栏 208px + 内容区 + 详情 320px 常驻 |
| 1024–1279px | 左栏 208px + 内容区（2 列以内）；详情改为**右侧浮出覆盖层**：`position: fixed; right: 0; width: 360px;` 盖在主内容之上，带遮罩，点外部或 ESC 关闭，主内容不被挤压 |
| 768–1023px | 左栏折叠为内容区顶部「分类」下拉；卡片按 auto-fill 排，最小宽低于 240px 时单列；工具条换行 |
| < 768px | 单列；工具条收成「筛选」按钮打开底部 sheet；详情仍为浮出覆盖层（全宽） |

### 12.2 抽屉（`SideDrawer` 内部，按容器宽度）

| 容器宽度 | 行为 |
|---|---|
| ≥ 620px | 宽态：左栏 176px（当前环节 / 全部技能 / 已启用）+ 单列 compact 列表；底部计数 + 导入技能 + 完成 |
| 520–619px | 窄态：隐藏左栏，顶部改「分类」下拉；列表单列；底部按钮不变 |
| 最小拖拽宽 520px | 窄态，不允许再拖窄；`scrollWidth <= clientWidth` |
| 视口 < 768px（`SkillSelector` 与 `SkillManagerDrawer` 的 `SideDrawer` 外壳） | 抽屉占满视口宽度（沿用 `SideDrawer` 自身移动端行为）；内部仍按上表容器宽度走宽/窄态 |

- 抽屉宽度记忆只影响用户下次打开，不影响 §12.1 全页。

### 12.3 可访问性

- 搜索框、筛选、排序均有可见 label 或 `aria-label`。
- 卡片操作按钮有明确 `aria-label`，如「启用技能 封面标题公式」。
- 状态变化用 `aria-live="polite"` 播报（启停成功、导入结果汇总）。
- Switch 使用原生 button role 且键盘可操作；卡片主体可 Tab 聚焦、Enter/Space 进入详情。
- 导入拖拽区支持键盘「选择文件」；拖拽悬停有可见高亮。
- 抽屉与 Dialog 焦点 trapped，关闭后焦点回到触发元素；ESC 只关栈顶（§7.4）。
- 颜色不作为唯一状态标识；启用/停用同时用文字和圆点。
- 所有可点区域最小 32px 高。

---

## 13. 反模式清单（实现时逐条避免）

1. 左栏把来源、状态、环节混成一棵长树。
2. 同一状态在两处控件上表达（左栏「已启用」+ 工具条状态筛选；市场「我的来源」+ 来源筛选）。
3. 抽屉里复用全页状态卡和 PageHeader。
4. `Panel` 套 `Panel`、卡片套卡片。
5. 双层 padding 造成内容区过窄。
6. `w-44 ml-auto` 搜索框挤压窄容器。
7. 管理器抽屉里出现「已选 x / y」「勾选本次使用」这类选择器语义。
8. 嵌套 Sheet / 第二层抽屉，或一次 Escape 关掉多层。
9. 卡片 footer 塞满启停、挂载、卸载、详情、安装；卡片上重复展示 `id` 与「已挂载 N 个环节」。
10. 卡片 Switch 不加 `@click.stop`，点开关同时打开详情。
11. 手工 owner/repo 输入框重新出现。
12. 详情只给 JSON，不给自然语言摘要和正文预览；或长正文用 sticky + 内部滚动形成滚动套滚动。
13. 单列 grid 被长 ID / sha256 撑破整页宽度。
14. 空态没有下一步动作。
15. 用 `suggestSurfaces()` 推导能力标签；或界面展示后端不存在的数据（使用量、安装量、更新时间、综合推荐度）。
16. `overwrite` 覆盖内置/GitHub 技能，或让「另存副本」改动已有技能的 `id`。
17. 前端自己解析 SKILL.md 做正式校验，与后端两套规则漂移。

---

## 14. 实施计划

### P0：必须落地

- [ ] 删除 `SkillMarketDrawer.vue` 的 owner/repo 手填区、折叠状态与文案；市场卡片只展示 GitHub 星数；市场排序 星数 / 最近更新 / 名称。
- [ ] 新增 `SkillImportDialog.vue` 与后端 `POST /api/skills/import/preview`、`POST /api/skills/import`；P0 支持单个 `SKILL.md` 与多选 `.md`；默认停用；重名/副本/覆盖/相同内容规则按 §8.5。
- [ ] 左栏改为「全部技能 / 8 个创作环节 / 全局技能」单轴；来源与状态只留工具条筛选。
- [ ] 全页改三区工作台，摘要条替代 4 张 Stat 卡；页头按钮 `[发现技能]`、`[导入技能]`；能力中心面包屑与连接器入口（只做入口）。
- [ ] 管理器抽屉：保留 `SideDrawer size="lg"`（720px）与可拖拽 + 记忆；新增最小宽 520；容器查询宽/窄态；隐藏 Stat 卡与 PageHeader；compact 单列；主从详情；底部「已启用 N / 共 M · 导入技能 · 完成」。
- [ ] `SideDrawer.vue` 统一 ESC 栈与焦点回退。
- [ ] `SkillDetailInspector.vue`：摘要 / 正文预览（折叠）/ 挂载开关 / 来源与校验 / 注入效果预览（复用 `/api/skills/inject-preview`）；JSON 放折叠区；操作后回写列表、计数与摘要条。
- [ ] `SkillSelector.vue` 抽屉底部加「导入技能」，结果页提供「启用并挂载到<当前环节>」；勾选语义不变。
- [ ] 修复双层 padding、搜索框挤压、长内容溢出；`SkillCard` 去 id 与重复汇总、Switch `@click.stop`、卡片键盘可达。

### P1：体验增强

- [ ] 导入支持目录与 `.zip` 技能包：保留相对路径；解压上限与 zip slip / symlink 检查按 §9.3；结果页按成功/跳过/失败分栏。
- [ ] 市场按环节推荐（用现有 `tags` 与建议环节）与筛选。
- [ ] 能力标签：单建关键词表，导入预览可补打，按标签搜索（不复用 `suggestSurfaces`）。
- [ ] 卸载撤销。
- [ ] 导入后可改名称/描述（不改正文）。
- [ ] 详情与列表的进一步打磨：紧凑列表视图、批量启停。
- [ ] 连接器管理页与技能↔连接器双向关联（独立文档，见附录 A）。

### P2：规模化

- [ ] 技能套件（对应 WorkBuddy「套件」）：组合产物，包含 N 技能 + N 连接器 + 默认挂载。
- [ ] 批量启停 / 批量卸载 / 批量挂载。
- [ ] 版本与更新提示。
- [ ] 使用量、安装量、最近更新的真实埋点与市场排序。
- [ ] 导入后自动生成 README / manifest 摘要。
- [ ] 插件与套件分开作为能力中心入口：插件管运行时扩展，套件管组合包；与技能、连接器统一搜索。

---

## 15. 验收标准

### 15.1 P0（随技能重构一起验收）

| 编号 | 验收项 | 通过标准 |
|---|---|---|
| AC-01 | 按环节找技能 | 从 `/skills` 进入，点左栏任一创作环节，1 次点击（合计 2 次内）看到该环节技能；环节视角只含 `mountedSurfaces` 含该环节的技能，`global` 不混入；每项右侧数量等于该视角总数 |
| AC-02 | 手填入口移除 | 市场抽屉、技能页、管理器抽屉、空态均无 `owner/repo` 手填表单、折叠区、占位文案 |
| AC-03 | 导入 SKILL.md 主链路 | 拖入合法 `SKILL.md` → 预览返回名称、描述、建议挂载、字数、sha256 → 确认导入成功；导入后 `enabled = false`，列表与计数刷新 |
| AC-04 | 导入负向用例 | 超过 512KB、非 `.md`、空文件、非法 UTF-8、超过 20 个文件：前端或 preview 给出明确原因且不落库；preview 前后 `GET /skills` 列表与数量不变 |
| AC-05 | 重名、副本、覆盖 | 与本地技能同名冲突时默认「另存副本」，生成 `local-<slug>-2` 新 id，原技能 id / 挂载 / 启用不变；选「覆盖」保留原 id、`enabled`、挂载，只更新内容与 sha256；与内置/GitHub 冲突时不提供覆盖，强行提交返回 `failed` |
| AC-06 | 相同内容重复导入 | 与现有技能 sha256 相同的候选默认「跳过（内容相同）」，可改为另存副本；选跳过时提交结果 `outcome: skipped`，列表无新增 |
| AC-07 | 导入挂载与启用 | 预览可逐条勾挂载、全局勾「立即启用」（默认关）；导入后对应环节（已启用时）`SkillSelector` 可见；从 `SkillSelector` 内导入默认停用，结果页「启用并挂载到<当前环节>」点击后才出现在该选择器 |
| AC-08 | 结果语义 | 批量中一条失败不影响其他条；`status = ok` 仅当无 `failed`；全部失败为 `failed`；响应带逐条 `outcome` 与 `reason`；token 过期返回 410 并提示重新选文件 |
| AC-09 | 市场一键安装 | 卡片 `+` 安装成功 toast「已安装「XX」，默认停用」并带「去挂载」；市场卡片只展示 GitHub 星数，全页与抽屉不出现使用量/安装量/更新时间 |
| AC-10 | 启停、卸载分离与回写 | 停用后技能保留列表；卸载二次确认后移除；启停/挂载/卸载成功后卡片、底部计数「已启用 N / 共 M」、摘要条同步；详情打开的技能被卸载时关闭详情并定位相邻卡片 |
| AC-11 | 管理器不是选择器 | `SkillManagerDrawer` 内无「已选 x/y」、无勾选计数；底部为「已启用 N / 共 M · 导入技能 · 完成」；「完成」只关闭抽屉，不发请求 |
| AC-12 | 抽屉宽度与无溢出 | 1920×866、1280×800 下默认宽 720px；拖到 520px 进窄态（左栏隐藏、分类下拉），再拖不更窄；三种宽度下 `scrollWidth <= clientWidth`；抽屉内无 4 张 Stat 卡、无 PageHeader、无嵌套 Panel；刷新后保持拖拽宽度 |
| AC-13 | ESC 分层 | 管理器详情视图第一次 ESC 返回列表、第二次关闭抽屉；导入 Dialog 打开时 ESC 先关 Dialog；每次关闭后焦点回到触发元素 |
| AC-14 | 搜索与筛选 | 搜索 + 来源 + 状态 + 排序组合过滤正确，「清空筛选」一键恢复；左栏无来源、无已启用/已停用入口；市场无「我的来源」 |
| AC-15 | 全页响应式 | 1024、1280、1440 三档符合 §12.1，无重叠、无横向滚动；1024–1279 详情为右侧浮出覆盖层，点外部或 ESC 关闭 |
| AC-16 | 键盘与开关 | Tab 可达全部操作，Space/Enter 可切换与进入详情；点卡片 Switch 不打开详情；拖拽区可键盘选文件 |
| AC-17 | 详情可读与注入预览 | 摘要 / 正文 / 挂载 / 来源四块均有自然语言标签，JSON 在折叠区；注入效果预览能展示某已挂载环节的实际注入文本；长正文详情随页面滚动，仅正文块折叠，无嵌套滚动区 |
| AC-18 | 视觉一致（可测） | 未新增颜色变量、未引入新 ui 组件（只用现有 Button/Panel/Badge/Input/SideDrawer/Dialog）；无嵌套卡片、无双层 padding、无重复 PageHeader |
| AC-19 | 数据量 | 本地构造 100+ 技能：全页与抽屉滚动、搜索、切换环节渲染正常，无卡死、无溢出（必要时虚拟化） |
| AC-20 | 页头入口 | 「发现技能」打开 `SkillMarketDrawer`；「导入技能」打开 `SkillImportDialog`；能力中心连接器入口可跳转（只验入口可达） |

建议 e2e 标记：`data-skill-nav-scope`、`data-skill-import-trigger`、`data-skill-import-file`、`data-skill-import-preview`、`data-skill-import-commit`、`data-skill-import-result`、`data-skill-card`、`data-skill-card-switch`、`data-skill-detail-inspector`、`data-skill-mount-toggle`、`data-skill-inject-preview`、`data-skill-market-install`。沿用现有 `data-skill-id`、`data-skill-enabled`。

### 15.2 P1

| 编号 | 验收项 | 通过标准 |
|---|---|---|
| P1-AC-01 | zip / 目录导入 | 目录导入保留 `references/*.md` 相对层级；zip ≤10MB、≤1000 条目、解压后 ≤20MB、单条目解压比 ≤100:1；`../`、绝对路径、zip slip、symlink 逐条报失败且不落任何文件 |
| P1-AC-02 | 混合批量结果 | 一批中含成功、跳过、失败三类时结果页分栏展示，汇总数字与逐条结果一致 |
| P1-AC-03 | 能力标签 | 标签来自独立关键词表；导入预览可补打；搜索能按标签过滤；与环节标签无重复取值 |
| P1-AC-04 | 卸载撤销 | 卸载后 toast 的撤销在窗口期内恢复技能及其挂载关系 |
| P1-AC-05 | 连接器双向关联 | 见附录 A；由独立文档验收，不计入本文 AC-20 之外的技能验收 |

### 15.3 P2

| 编号 | 验收项 | 通过标准 |
|---|---|---|
| P2-AC-01 | 真实热度埋点 | 使用量/安装量上线后，市场排序可用且数值来自真实事件表 |
| P2-AC-02 | 套件原子安装 | 一个套件（N 技能 + N 连接器 + 默认挂载）可一键安装，任一子项失败时整体不留下半成品 |
| P2-AC-03 | 批量与版本 | 批量启停/卸载/挂载可用；有更新版本时列表给出提示 |

---

## 16. 结论

这次重构的核心不是把技能列表重新排一遍，而是把「找技能」的主问题从「它从哪来」改成「它服务哪个创作环节」。WorkBuddy 提供的是市场与已安装分离、热度信息、一键安装、上传导入、启停/卸载分离这些通用交互；元造梦媒在这些骨架上补自己的环节模型、挂载关系和正文注入可见性，砍掉拿不到的数据和多余的入口。

市场保持独立抽屉、由页头「发现技能」打开；全页只做「我的技能」一件事。导入是本次最重的新功能，必须按「后端 preview 不落库 → commit 一次性提交」两段来做，并写死重名、副本、覆盖、相同内容的规则，否则三步预览无法真正落地。

连接器、插件、套件属于能力中心的其他模块，本文只在页头保留入口与路线图（附录 A），不让技能重构被连接器鉴权与权限治理拖住。

P0 落地后，用户应该能在 2 次点击内找到某环节的技能，能把一个 `SKILL.md` 拖进来看到解析结果再导入，并能在全页和抽屉两种容器里获得一致、稳定、无溢出的体验。

---

## 17. 审核记录（2026-12-21，对照代码；v2 已落实）

> 本节保留为 v1 审核记录与追溯，正文 v2 已按此修订。修订注：R3 原文把 `QuickPicker` 的「勾选即启用/停用」误归到 `SkillSelector`，代码核对后 `SkillSelector` 只做本次请求勾选、不改启停，v2 已按 §7.1、§10.4 更正，以正文为准。

结论：**方向成立，可以进实现；但文档里有 6 处硬伤会直接导致 P0 返工或验收假绿，先修再开工。**

### 17.1 通过项

- 主分类从「来源 / 状态 / 环节」混树收敛为单轴「创作环节」，来源与状态降为筛选，判断正确。
- 全页与抽屉「同源不同壳」、用 container query 而非视口断点，方向正确。
- 导入三步（选来源 → 预览校验 → 结果）+ 默认停用 + 预览期勾选挂载，安全默认合理。
- 反模式清单、验收表、e2e `data-*` 标记具体可执行。

### 17.2 必须改（P0 阻塞）

| # | 问题 | 证据 | v2 修法 |
|---|---|---|---|
| R1 | 抽屉现状与文档不符 | `SkillManagerDrawer.vue` 现用 `SideDrawer size="lg"`（预设 720px，且带拖拽改宽 + `storageKey="skill-manager"` 记忆到 localStorage），不是 560px `Sheet wide`。§3.3 的 110px 卡 / `scrollWidth 622` 是旧版数据 | §3.3 重新诊断并声明旧数据作废；§7.2 沿用 720px 可拖拽，最小宽 520，窄态阈值容器 620 |
| R2 | 组件名写错 | 文档通篇写 `Sheet.vue` 负责标题/ESC/滚动，实际抽壳组件是 `SideDrawer.vue` | 全文改 `SideDrawer.vue`；ESC 栈由它统一维护（§7.4） |
| R3 | 两个「抽屉」被写成同一个 | 创作页有 `SkillSelector`（本次请求勾选，`skills[]` 随请求传后端，不改启停）、`SkillQuickPicker`（勾选即启停）与 `SkillManagerDrawer`（全局管理）三个组件 | §7.1 三个组件分表；§7.3 管理器去掉勾选计数；§10.4 改写 `SkillSelector` 行为并加导入落点 |
| R4 | 市场到底放哪，文档两套说法 | v1 §5.1 把市场列为 `/skills` 一级区段并带子树，§6.1 布局无它，§10.2 又写进入市场 | 统一为方案 B：市场是独立抽屉，由页头「发现技能」打开；§5.1 子树移出（§5.1、§10.2、AC-20） |
| R5 | 来源维度出现三次 | v1 左栏状态 + 市场「我的来源」+ 工具条来源筛选 | 来源、状态都只在工具条；删市场「我的来源」与左栏已启用/已停用入口（§5.1、§5.2） |
| R6 | 排序/卡片信息写了不存在的数据 | 后端 `MARKET` 只有 `stars / tags`，v1 §10.2 却要求显示使用量、安装量、更新时间 | P0 只显示 GitHub 星数与「星数 / 最近更新 / 名称」排序；三项数据挪 P2 埋点（§5.2、§6.3、§10.2、AC-09） |

### 17.3 导入设计的缺口（用户最在意的功能，需补齐规格）

1. **目录导入在浏览器拿不到层级**：`<input type=file>` 要 `webkitdirectory`，取 `webkitRelativePath`；拖入目录要 `DataTransferItem.webkitGetAsEntry()` 递归；且上传是多文件扁平流。若后端不保留相对路径，`references/*.md` 会被拍平。→ v2 §8.2 明确 P0 只做单文件与多选 `.md`，目录/zip 放 P1 并写明必须保留相对路径。
2. **解析放哪一侧没定**：预览需要 frontmatter 解析、`suggestSurfaces()`、重名检测，全在后端。→ v2 §9.2 拆 `POST /skills/import/preview`（不落库）→ `POST /skills/import`（提交）；前端只做扩展名与大小预检，避免两套实现漂移。
3. **重名与 id 策略缺失**：→ v2 §8.5 写死 `local-<slug>`、副本 `-2/-3…`、覆盖仅限本地且保留 `enabled`/挂载、相同内容默认跳过、token 一次性。
4. **响应语义模糊**：→ v2 §9.2 改 `status: 'ok' | 'partial' | 'failed'` + 逐条 `outcome/reason`，并补 AC-06、AC-08。
5. **zip 解压上限只写了压缩包**：→ v2 §9.3 补解压后总大小 ≤ 20MB、解压比 ≤ 100:1、条目数 ≤ 1000。
6. **编辑/导出缺失**：→ v2 P0 只做改挂载与启停；改名称/描述放 P1；明确不做在线编辑正文。

### 17.4 交互与布局细节

- **卡片**：→ §6.3 去 `id` 与「已挂载 N 个环节」，只留名称/状态/描述/环节 chips/来源 chip/正文长度；Switch `@click.stop`。
- **数据回写**：→ §10.5 写死用返回的 `skill` 回写列表、计数、摘要条；卸载当前详情技能时关闭并定位相邻卡片。
- **Inspector 滚动**：→ §6.2 详情 sticky 但不独立滚动，跟随页面，只折叠长正文块。
- **响应式表**：→ §12 拆全页（视口）与抽屉（容器）两张表；1024–1279 详情为覆盖层浮出；`<768 抽屉全屏` 指 `SideDrawer` 外壳。
- **「添加技能」菜单**：→ §2.2、§6.1 统一为页头两个按钮 `[发现技能]`、`[导入技能]`，不设下拉菜单。

### 17.5 范围与验收

- **连接器与插件/套件超出本文范围**：→ 移入附录 A，P0 只留页头入口（AC-20），连接器管理页与双向关联由独立文档验收。
- **能力标签不能复用 `suggestSurfaces()`**：→ §5.3 P1 单建关键词表，否则删除。
- **验收错配**：→ §15 按 P0/P1/P2 分组，zip/目录与连接器双向关联移出 P0。
- **验收缺项**：→ 补 AC-04 负向用例、AC-05 重名、AC-06 幂等、AC-08 部分成功、AC-12 拖宽后窄态、AC-19 100+ 数据量；AC-18 改为可测口径。
- **可用的现成能力**：→ §10.6 详情接入 `GET /api/skills/inject-preview`，写入 P0 与 AC-17。

---

## 附录 A：能力中心路线图（非本次范围，独立文档）

本节登记的定位与后续模块需求，不进入本文 P0/P1 验收与排期。

### A.1 能力中心信息架构

```text
能力中心
├─ 技能      ← 本文对象
├─ 连接器    ← 入口已在技能页头；管理页另立文档
├─ 插件      ← P2 预留：运行时扩展单元
└─ 套件      ← P2 预留：组合产物 / 场景包
```

### A.2 连接器（为什么并列而不混编）

- WorkBuddy 把「专家 / 技能 / 连接器」并列，说明它们都是扩展能力的一等公民；用户找能力时，心智里不会严格区分「技能正文」和「外部服务连接器」。
- 但 Skill 与 Connector 的数据模型不同：Skill 是本地指令包，主字段是 `surface`、`content`、`enabled`；Connector 是外部能力接入，主字段是连接键、Server、工具清单、鉴权态、作用域。硬塞进「按创作环节」会让分类失真。
- DSH 侧已有成熟连接器能力（`mcp_connector_catalog` / `mcp_connector_status` / `mcp_connector_tools_list` / `mcp_connector_*`），缺的是统一入口与关联视图，不是重造底座。
- 后续连接器管理页第一版四块：连接状态、已启用 Server、工具清单、授权/健康状态；安装与权限治理复用现有能力。
- 双向关联（P1，独立文档验收 AC-15）：技能详情展示「依赖连接器」chips 跳连接器详情；连接器详情展示「可用于技能」跳技能详情。
- 命名：用户侧叫「连接器」，技术侧保留 MCP Connector 术语，不在 UI 暴露 `owner/repo` 类安装参数。

### A.3 插件与套件的定性（P2 预留）

结论：**套件是组合产物；插件不是组合产物，而是运行时扩展载体。**

| 名称 | 本质 | 典型内容 | 能力中心位置 |
|---|---|---|---|
| 技能 | 指令包 | `SKILL.md` + 附属 md | 一级：技能 |
| 连接器 | 外部能力接入 | MCP Server / tools / 鉴权 | 一级：连接器 |
| 插件 | 运行时扩展单元 | manifest + code + lifecycle + UI slot + service | 一级：插件（P2） |
| 套件 | 面向场景的组合产物 | 多个 Skill + Connector + 默认挂载 + 配置/提示词 | 一级：套件（P2） |

- 插件可以包含技能或连接器，但判定标准是「有没有运行时副作用/生命周期」，不是「组没组合」。
- 套件才是组合/打包产物：把散落的技能、连接器、默认配置组装成可一键安装的场景包，例如「爆款封面套件」= 3 个封面 Skill + 1 个图像 Connector + 默认挂载。
- P2 不要把「插件/套件」合并成一个入口；分开叫「插件」和「套件」，套件卡片标注「包含 N 技能 / N 连接器」。

### A.4 待建独立文档

- 连接器管理页 PRD（含双向关联与 AC-15）。
- 套件格式（manifest、子项依赖、原子安装/卸载）PRD。
