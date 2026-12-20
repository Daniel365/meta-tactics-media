# 元弈梦媒 MetaDream

AI 自媒体内容工作台：NestJS 后端 + Nuxt 前端，Tailwind + shadcn 风格原子组件，PC / 手机自适应。

> 本项目最初一对一复刻 `https://gxai.sscps.cn/workbench#referral` 的交互与设计，现已独立品牌化为「元弈梦媒 MetaDream」；原站点仅作历史参考，不再作为品牌标识。

- 需求文档：[docs/PRD.md](docs/PRD.md)
- 技术文档：[docs/TECH.md](docs/TECH.md)
- 线上原版截图与文案采集：[shots/](shots)、[assets/](assets)

## 快速开始

```bash
pnpm install --allow-build=esbuild     # pnpm 12 默认拦截 build script，必须显式放行 esbuild
pnpm dev                               # 同时起 api(3101) + web(3100)，两端都热更新
```

打开 http://127.0.0.1:3100 会自动进入 `#/today`。

**开发态不需要 build。** `pnpm dev` 起的是：

- web：`nuxt dev`（Vite HMR），改 `.vue` / `.ts` / `main.css` 保存即生效，**不整页刷新、不丢组件状态**
- api：`tsc --watch` 增量编译，解析到 `Found 0 errors` 才重启 node，改 `apps/api/src` 保存后自动重编译重启（约 1–3s）

`pnpm build` 只用于出生产包（`pnpm start` 跑 `.output` + `dist`）。开发时不要再手动 build —— 之前的坑就是
3100 上跑的是 `.output/server/index.mjs` 生产包，源码改了页面永远不动，只能每次 `nuxt build` + 重启。

> 后端为什么不用 tsx 直跑：容器里用 tsx 跑 `src/main.ts` 会丢失 `emitDecoratorMetadata`，
> Nest 依赖注入拿到 undefined。所以 watch 模式编译产物后跑 node，而不是绕过 tsc。

## 功能

| 页面 | 路由 | 说明 |
| --- | --- | --- |
| 最强编导 | `/today` | 首页：素材推荐、六步创作流程、最近稿件、素材/稿件计数 |
| 选题 | `/sources` | 选题雷达（15 条种子素材、低粉爆款判定、四组筛选、排序）、今日选题、素材库、导入、对标账号 |
| 成稿 | `/writing` | 单篇改写 / 按主题原创 / 按原稿开头续写；三版口播；原文-改稿双栏对照；历史稿件；定稿 |
| 视频封面 | `/cover` | 文稿或 MP4 参考 → AI 出 5 条标题 → 选人物与画幅 → 生成封面 |
| 一稿多吃 | `/repurpose` | 公众号长文（正文 + 1~6 张动态配图）/ 小红书图文；5 套排版主题；iframe 实时预览；复制富文本 / 下载 HTML |
| 复盘 | `/publish` | 账号、7 天简报、用户画像、发布日历、作品表（评分 12–97）、值得复验、复盘结论、下周策略、下周排期 |
| 任务与成果 | `/tasks` | 文稿任务、积分消耗与退还、账号与风格任务 |
| 会员与积分 | `/billing` | 余额、会员身份、套餐与充值、积分消耗标准、变动明细 |
| 邀请奖励 | `/referral` | 推广链接/码、首单 20% + 复购 10%、返佣账本、套餐返佣对照表、绑定邀请人 |
| 工作台设置 | `/settings` | 外观（浅色 / 深色 / 跟随系统 + 4 套强调色）、项目赛道、运营档案、服务连接、空间成员、创建空间 |
| IP 风格 | `/styles` | 粘贴参考作品 → AI 提炼语气、节奏、结构、口头禅、结尾、禁区 |
| 成片 | `/production` | 03 阶段占位页（说明将来的配音、字幕、自动剪辑） |
| 帮助与产品手册 | `/help` | 8 节流程说明 + 5 条 FAQ + 搜索 |

## 主题与布局

- **两套相互正交的维度**：明暗（浅色 / 深色 / 跟随系统，localStorage `metadream-color-mode`）与配色（书卷紫 / 沉稳蓝 / 清爽绿 / 暖琥珀，`data-project-theme`，同时写回后端 `profile.theme`）。
- 全部颜色走 `oklch` CSS 变量。`--secondary` / `--sidebar` / `--ring` 用 `color-mix` 从 `--primary` 派生，所以换一个 `--primary` 就会同时带动强调色、浅底与侧栏底色，深浅色各有一套派生规则。
- 首屏无闪烁：`nuxt.config.ts` 的 `app.head.script` 内联一段极简脚本，在 CSS 生效前就把 `.dark` 与 `data-project-theme` 打到 `<html>` 上。
- 布局：侧栏 248px，可折叠成 60px 图标栏（localStorage `metadream-sidebar-collapsed`）；顶栏 56px 吸顶，含面包屑、⌘K 搜索、主题切换、新建任务；内容区 `max-w-[1120px]` 居中。
- 移动端（<1024px）：侧栏变抽屉 + 半透明遮罩，顶栏只保留汉堡、标题、搜索与新建，所有页面单列堆叠。

## 计费与任务

- `apps/api/src/common/pricing.ts` 是唯一计费事实源：会员写稿 2 分、非会员 4 分、三版 12 分、
  公众号长文 = 正文 + 配图张数 × 4、转写每 5 分钟 5 分向上取整、知识库按条数 ×2（5~60）、采集每次请求 2 分、AI 复盘 8 分、今日选题 0 分。
- 每次扣分先进 `ledger`，任务失败或用户取消在同一个事务里退分（`kind=refund`）。
- 邀请返佣：首笔实付 20%，首笔后 90 天内复购 10%，15 天冻结，按自然月结算，退款按原比例冲回，仅单级直推。
