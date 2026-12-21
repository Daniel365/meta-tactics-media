# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

MetaDream 的内容创作者和系统管理员都会使用技能模块；创作者是主要用户。创作者在选题、成稿、成片、封面、一稿多吃、复盘、副驾、智能体规划等创作环节中，按环节找到合适技能，确认启停、挂载和注入效果。管理员在同一处审计来源、状态、覆盖与卸载。

## Product Purpose

让「技能」从散落的指令包变成可发现、可判断、可配置的创作能力。成功标准是用户能在 2 次点击内定位某环节的技能，理解它会被注入到哪里，并完成启停、挂载、导入或安装。

## Positioning

以创作环节为唯一主分类，把挂载关系和正文注入效果作为一等可见信息；市场与已安装分离，导入与安装分离，不靠伪造热度数据帮助用户判断。

## Operating Context

运行在 MetaDream 工作台的 `/skills` 全页，以及创作页内的 `SkillSelector` / `SkillManagerDrawer` 抽屉。桌面工作台是主要场景，同时要在 1024、1280、1440 三档视口与可拖拽抽屉中稳定工作。用户会从本地拖入 `SKILL.md` / `.md`，或从 GitHub 市场卡片一键安装技能。

## Capabilities and Constraints

- 主分类按 `mountedSurfaces` 的创作环节；`global` 单独成组，不混入环节视角。
- 来源和状态只作为工具条筛选，不进入左栏。
- 市场是独立抽屉，由页头「发现技能」打开；不展示手动填写 `owner/repo`。
- 导入统一走 `SkillImportDialog`，P0 支持单个 `SKILL.md` 与多选 `.md`，后端 `preview → commit` 两段提交，默认停用。
- 技能详情必须包含摘要、正文预览、挂载开关、来源与校验、注入效果预览。
- 启停、挂载、卸载是全局管理语义；`SkillSelector` 的勾选只决定本次请求使用哪些技能，不改全局启停。
- 产品事实、现有接口、现有文案与数据保持不变；不新增使用量、安装量、更新时间等无后端支撑的字段。
- 保留紫色主色与 MetaDream 工作台语境。
- 页面与抽屉都要响应式无溢出、键盘可达；不伪造数据。

## Brand Commitments

- 品牌：元弈梦媒 MetaDream。
- 视觉语境：紫色主色的工作台产品，不跳到陌生品牌语言。
- 用户侧术语：技能、发现技能、导入技能、挂载环节、启用/停用、卸载、连接器。

## Evidence on Hand

- 设计文档：`docs/research/SKILL_MANAGER_CATEGORY_IMPORT_REDESIGN.md`。
- 技能页入口：`apps/web/app/pages/skills/index.vue`。
- 全页/抽屉共享面板：`apps/web/app/components/skills/SkillManagerPanel.vue`。
- 详情面板：`apps/web/app/components/skills/SkillDetailInspector.vue`。
- 导入弹窗：`apps/web/app/components/skills/SkillImportDialog.vue`。
- 市场抽屉：`apps/web/app/components/SkillMarketDrawer.vue`。
- 后端技能模块：`apps/api/src/skills/`。
- 现有 e2e：`e2e/skill-import-spec.mjs`、`e2e/skill-ui-spec.mjs`。

## Product Principles

1. 场景优先：先回答「它在哪个创作环节」，再回答「它从哪来、现在什么状态」。
2. 一个主轴：分类只保留一套维度，筛选条件不进入左栏。
3. 渐进披露：列表看摘要，详情看正文、挂载和注入效果。
4. 默认收口：新装和新导入技能默认停用，由用户显式启用与挂载。
5. 不发明数据：界面上出现的每个数字和排序项都有后端字段支撑。

## Accessibility & Inclusion

- 1024、1280、1440 三档视口及抽屉宽度变化时无横向溢出、无重叠。
- 所有操作键盘可达，卡片、Switch、筛选、导入拖拽区都有明确焦点与标签。
- 状态不只靠颜色表达，启用/停用同时有文字说明。
