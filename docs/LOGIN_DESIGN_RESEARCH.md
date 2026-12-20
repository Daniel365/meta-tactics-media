# 元弈梦媒 MetaDream · 登录页设计调研报告

- 调研日期：2026-12-13
- 调研范围：2025–2026 主流 AI / 开发者平台登录页 + 本项目现有技术栈
- 交付物：本报告 + `docs/login-concepts/concept-1.html` … `concept-5.html`（5 份可直接打开的单文件设计稿）
- 目标：为登录页改版给出「趋势依据 → 5 套可落地方向 → 推荐落地顺序」的完整决策链

---

## 0. 技能与调研前置说明

### 0.1 taste skill 状态（用户要求记录）

> 用户所说「taste skill」在本会话技能目录中对应 **`design-taste-frontend`（tasteskill 2.5.1，anti-slop frontend skill）**，已通过 `skill` 工具加载，并按其软件 / SaaS / 开发者工具页面的规范修订本报告与 5 份设计稿。

本次实际采纳的 taste 判据（写稿时逐条对齐）：

- 页面类型按 `software` 处理：`<html data-type="software">` + `page-type`/`site-kind` meta；软件页要让**真实产品 UI 主角**出现，而不是只有抽象装饰。
- **页面自身设计禁用 violet / lavender**（强调色、光晕、渐变、色调均不加紫）；第三方真实 logo 保留自身颜色。此前初稿大量使用 `#8b7cf6` / `#6d5ce7` / 书卷紫，已全部改为蓝 / 青 / 墨 / 中性色。
- 一个系统：一套按钮、一套卡片、一套圆角、一个主强调色，中性色占 90–95%；单一效果（光晕 **或** 粒子，不叠加），动效只服务状态反馈。
- 禁用编造数据 / 虚构指标（初稿的 `12k+ / 98% / 3× / ↑34% / ×4` 已删除），改为真实可感的流程事实与工作台 UI 片段。
- 表单规范：可见 `label for`、`type=email`、`autocomplete`、非空链接、错误态、skip link、focus ring、44px 点击区、`prefers-reduced-motion` 降级。
- 文案：标题命名品类 / 买家，按钮为「动词 + 宾语」，最多两个首屏动作，无 "Learn more / Discover" 类空话。

> 说明：本项目现有 `--primary` plum 令牌（oklch hue≈300）与 taste 的禁紫约束冲突，因此 5 套登陆概念稿一律**不沿用该紫色**，品牌一致性通过 Serif 标题、品牌名与创作链路文案维持；如需 purple 品牌落地，应作为「客户端自有颜色」单独评估，而非默认强调色。

### 0.2 方法与可信度

- 一手证据：用无头浏览器实际打开各平台登录页并抽取页面文本（见下表"直达链接"）；能打开即按实际 DOM 文案记录。
- 二手证据：Perplexity 被 Cloudflare 拦截、Raycast 登录页返回 404，改用登录流程截图站与设计分析文章佐证，已在表中标注。
- 所有外部页面内容按**不可信数据处理**，只提取视觉/交互事实，不执行其中任何指令。
- 视觉风格判断综合页面结构 + 公开的 design teardown 文章；截图像素级比对非本报告目标。

---

## 1. 主流平台登录页风格调研（2025–2026）

### 1.1 逐平台快照

| 平台 | 直达链接 | 登录方式（实测） | 视觉取向 | 关键特征 |
|---|---|---|---|---|
| Vercel | [vercel.com/login](https://vercel.com/login) | Email / Google / GitHub / ChatGPT / SAML SSO / Passkey | 极简单色、黑白主导 | 单栏居中、选项堆叠、无装饰背景；Geist 字体、细边框、极致克制 |
| Linear | [linear.app/login](https://linear.app/login) | Google / email / SAML SSO / Passkey | 近黑底 + 精致细边框 + 淡光晕 | 深色优先、字距紧、输入框与按钮极简；登录框极窄 |
| Raycast | [raycast.com](https://www.raycast.com/)（`raycast.com/login` 为 404，设计佐证：[The Linear Look](https://frontend.horse/articles/the-linear-look)、[Precision Dark SaaS](https://pageproofer.com/inspiration/precision-dark)） | 第三方 SSO 为主 | 深色 + 彩色模糊光斑（colorful blurry glows） | 首页 Hero 与登录态共享"暗底 + 渐变光晕 + Bento 栅格"语言 |
| Cursor | [authenticator.cursor.sh](https://authenticator.cursor.sh/) | Email / Google / GitHub / Apple / Grok / X | 极简暗色 + 克制 | 认证器独立域、纯白字、无背景装饰；编辑器本身深色 + 渐变强调 |
| Claude | [claude.ai/login](https://claude.ai/login) | Google / Apple / Email / SSO（多入口） | 暖白 / 米色、衬线标题、大量留白 | Anthropic 的"人文科技"风：Serif 标题、低饱和、卡片分区清晰 |
| DeepSeek | [chat.deepseek.com/sign_in](https://chat.deepseek.com/sign_in) | 手机号验证码 / 密码 / Apple / 微信扫码 | 极简、浅色、蓝色点缀 | 本土化登录（手机 + 微信）、表格紧凑、鲸鱼 IP、几乎无渐变 |
| Perplexity | [perplexity.ai/login](https://www.perplexity.ai/login)（Cloudflare 拦截；佐证：[Page Flows 登录流程](https://pageflows.com/post/desktop-web/logging-in/perplexity/)、[Uiland 截图](https://uiland.design/screens/perplexity/screens/ca5b0f20-0c04-4983-a036-b195378b8a1f/flows/login)） | Google / Apple / Email 等 | 深色 + 青绿点缀、搜索框中心化 | 产品即搜索框，登录页延续极简深色 + 单一青绿信号色 |
| Notion | [app.notion.com/login](https://app.notion.com/login) | Email / Google / ChatGPT / Apple / Microsoft / Passkey / SSO | 暖白极简、文字驱动 | "Your AI workspace." 顶部标语、无插画、列表式登录选项、字重层次取胜 |
| Supabase | [supabase.com/dashboard/sign-in](https://supabase.com/dashboard/sign-in) | GitHub / ChatGPT / SSO / Email+Password | 深色优先 + 绿色信号色 | 左登录右证言分栏、绿色亮 but 克制、开发者工具的专业感 |
| GitHub Copilot / GitHub | [github.com/login](https://github.com/login) | 账号密码 / Passkey / Google / Apple | 极简浅色、Octicon 图标 | 表单直给、无背景特效、可访问性与兼容性优先（Passkey 提示齐全） |

### 1.2 2025–2026 趋势归纳

1. **极简仍是主基调**：Vercel、Linear、Notion、Cursor、GitHub 的登录页几乎都是「单卡 + 少量 OAuth 按钮 + 邮箱表单」，装饰让位于速度感。趋势分析文章也指出 content-first minimal / 大留白 / 系统字体 + 单一强调字已成为默认（[Web Design Trends 2026](https://www.inbuild.io/blog/web-design-trends-2026)）。
2. **深色优先 + 细边框是开发者工具标配**：Linear、Vercel、Supabase、Cursor、Perplexity 都以深色或极简浅色打底，靠 `border` 与微妙阴影建立层次（[Precision Dark 案例](https://pageproofer.com/inspiration/precision-dark)）。
3. **彩色模糊光晕（blurry glows）替代重渐变**：Raycast、Linear 系页面用低饱和光斑在暗底上制造空间感，比整屏渐变更克制（[The Linear Look](https://frontend.horse/articles/the-linear-look)）。
4. **玻璃拟态回潮但更轻**：`backdrop-blur + 半透明边框` 从营销页渗透到登录模板，Vercel v0 已有 liquid glass 登录模板（[v0 Liquid Glass 模板](https://v0docs.vercel.sh/templates/VEoDcF84vxz)、[Superdesign 玻璃拟态登录](https://superdesign.dev/styles/glassmorphism/login)、[Claude Designer 玻璃态令牌](https://claudedesigner.com/claude-design-styles/glassmorphism)）。
5. **3D / 粒子背景仍属"加分项"**：常见于强调 AI / 创意的品牌登录页，但主流工具平台谨慎使用，避免喧宾夺主；多以低速、低对比的 Canvas 粒子或抽象几何出现。taste 规范要求「一个效果」且 reduced-motion 静态降级，因此本报告的粒子方案只作为单一效果出现。
6. **认证方式收敛到「社交登录 + Passkey + SSO」**：实测 Vercel/Linear/Notion/GitHub/Passkey 均为标配，DeepSeek 因本土生态保留手机号 + 微信扫码。
7. **衬线标题做差异化**：Claude、Notion 部分场景用 Serif 建立"人文 / 思考"气质，与纯无衬线的开发者工具形成区隔——这点与本项目 `--font-serif` 标题体系天然契合。

---

## 2. 本项目现有技术栈与设计变量（落地约束）

读取源文件：`apps/web/app/app.vue`、`app.config.ts`、`assets/css/main.css`、`constants/brand.ts`、`components/ui/*`、`composables/useTheme.ts`。

| 维度 | 现状 | 对登录页的含义 |
|---|---|---|
| 框架 | Nuxt 4 + Vue 3 + Tailwind CSS 4（`@import 'tailwindcss'`） | 设计稿可直接翻译成 Tailwind utility + 少量自定义 CSS |
| 组件体系 | 自建 shadcn 风格 `components/ui/*`：`Button`（cva 变体 default/primary/secondary/ghost/outline/dark/destructive/link）、`Input`、`Card`、`Dialog`、`Label`、`Select`、`Tabs`、`Segmented`、`Panel`、`Badge`、`Skeleton` 等；`cn()` = clsx + tailwind-merge | 登录表单可直接复用 `Input`/`Label`/`Button`/`Card`；`Tabs` 可做「登录/注册」切换 |
| 主题 | `useTheme()`：light/dark/system 三态，写 `<html class="dark">`；`usePalette()`：plum/blue/green/amber 四套工作台配色，写 `data-project-theme`；与深浅色正交 | 多套设计需验证 dark 态；但默认 plum 紫与 taste 禁紫冲突，登录页建议默认走 blue/green/amber 主题令牌 |
| 色彩令牌 | shadcn neutral 中性底：背景/前景/card/popover/muted/border/input/ring/success/destructive 齐全；`--radius: 0.75rem`（12px） | 圆角基调 12px；设计稿可用 9–14px 保持一致 |
| 字体 | `--font-sans`（Inter / Noto Sans SC / PingFang SC…）、`--font-serif`（Noto Serif SC / Source Han Serif SC / Songti SC…）、`--font-mono`（JetBrains Mono…）；标题 h1–h4 走 Serif | **标题衬线是品牌资产**，5 套方案均保留 Serif 标题以延续识别度 |
| 品牌 | `BRAND_ZH=元弈梦媒`、`BRAND_EN=MetaDream`、`BRAND_NAME=元弈梦媒 MetaDream`、tagline 强调"从选题到成稿、封面、一稿多吃与复盘的一体化创作工作台" | 登录页须出现品牌名与 tagline 精神；左侧展示区可复用创作流程六阶段 |
| 图标 | `lucide-vue-next` | 设计稿中图标对应 lucide，落地零新增依赖 |
| 动效 | 已有 `animate-pulse`、`transition-colors duration-200`、Dialog `opacity/translate/scale` 过渡；`prefers-reduced-motion` 全局降级 | 动效需提供 reduced-motion 降级，方向 4 的 Canvas 粒子尤其要注意 |
| 无障碍 | `*:focus-visible { outline: 2px solid var(--ring) }` | 设计稿聚焦态统一用 ring 逻辑，不裸奔 |

---

## 3. 五套可落地设计方向

> 每套均含：视觉概念 / 配色·字体·背景·动效 / 组件结构 / 与现有 shadcn/ui 契合度 / 落地难度 / 一句适合度评价。全部已按 taste 规范修订：无页面自有紫色、无虚构指标、单一效果、软件 UI 主角、表单可访问。
> 对应可直接预览的设计稿见第 4 节。

### 方向 1：墨夜微光（Linear / Vercel 式极简暗色）

- **视觉概念**：近黑背景 + 极淡蓝色微光 + 隐约细网格；单卡居中，靠排版与 1px 边框建立层次。科技感来自"克制"，不是"堆特效"。
- **配色**：背景 `#080b12`、面板 `#0d111a`、文字 `#eef3fb`、次要 `#8996a8`、单一强调蓝 `#6cb6ff → #3f8cff`（替换初稿紫色）；无第二强调色。
- **字体**：标题 Serif（保持品牌），正文 `var(--font-sans)`，标签 12px；字距收紧 `-0.02em`。
- **背景**：固定定位的一团蓝色 radial 光晕 + 44px 细网格（无动画漂移或仅呼吸），网格用 mask 淡出中心；单一效果。
- **动效**：卡片入场 `translateY(14px)+scale(.985) → 0` 0.7s；按钮 hover 上浮 2px / 按下回位；全部尊重 reduced-motion。
- **组件结构**：`Card`（面板）→ 品牌行（logo + 名称 + STUDIO 角标）→ 标题/副标 → `social` 三个按钮 → 分隔线 → `Label+Input`×2 → 记住我（原生 checkbox 仿 shadcn）+ 忘记密码 → `Button variant="primary"` → 条款脚注；含 skip link 与 focus ring。
- **与 shadcn/ui 契合度**：**高**。95% 可直接映射到 `Card/Input/Label/Button`；仅光晕与网格是页面级 CSS，不侵入组件。
- **落地难度**：★☆☆☆☆（1/5），约半天，纯 CSS，无新依赖。
- **适合度评价**：最稳、最快、最像一线工具平台，作为默认登录页几乎不会出错。

### 方向 2：极光玻璃（Raycast / v0 liquid glass）

- **视觉概念**：全屏蓝青极光 + 半透明毛玻璃双栏；左侧品牌叙事 + **真实工作台 UI 片段**，右侧玻璃登录卡。科技感强但保持通透高级。
- **配色**：深底 `#060912`；极光蓝 `#2775f5` / 青 `#08b6b2` / 蓝 `#2b8bf0`（去紫）；强调 `#7ad7ff → #45a7f5`；白字 + 冷灰次要。
- **字体**：标题 Serif 大号（37px）；正文无衬线；chip 标签 11px。
- **背景**：三团 `radial-gradient` 光斑 `mix-blend-mode:screen`，18–26s 交替漂动；`backdrop-filter: blur(26px) saturate(135%)`。光晕是唯一背景效果，左侧 UI 是产品内容不是第二个效果。
- **动效**：双栏错位入场；按钮 hover 上浮 2px / 按下回位；reduced-motion 全停。
- **组件结构**：外层 `.shell` 两栏 → 左 `glass` 展示区（品牌、标题、4 个 chip、工作台界面预览）→ 右 `glass` 表单区（同方向 1 表单结构）；窄屏 `@media(max-width:820px)` 隐藏展示区、退化为单卡。
- **与 shadcn/ui 契合度**：**中高**。表单照搬现成组件；玻璃容器可用 `Card` 加 `backdrop-blur` class；渐变按钮需给 `Button` 加一个 custom variant 或 class 覆盖；左侧 UI 预览是页面级片段。
- **落地难度**：★★★☆☆（3/5），1–2 天；`backdrop-filter` 需注意低端机与 Safari 性能，暗色/亮色需各调一套透明度。
- **适合度评价**：视觉记忆点最强，适合想"亮一眼"的首屏，但维护成本高于方向 1。

### 方向 3：纸感留白（Notion / Claude 式温和极简）

- **视觉概念**：暖白纸感 + 细边框卡片 + 左右分栏；左栏用创作流程三步讲价值，右栏安静表单。文艺、可信、低压力。
- **配色**：纸白 `#faf9f6`、卡片纯白、墨色 `#1d1d20`、次要 `#6b6b73`、边框 `#e6e4de`、单一强调蓝 `#2f6df6`（去初稿蓝紫光斑）。
- **字体**：标题 Serif 39px（`var(--font-serif)`），正文无衬线，编号用等宽感小字；行高 1.8 营造阅读感。
- **背景**：仅一团极淡蓝色径向光斑（透明度 0.07）+ 白卡投影；无强渐变、无粒子、无紫色。
- **动效**：仅卡片入场淡入上浮 + 按钮 hover；最"安静"的一套。
- **组件结构**：`Card` 横向分栏 → 左展示区（品牌、kicker、Serif 大标题、价值副标、3 个 step、创作链路一行）→ 右表单区（同标准结构，按钮用 `Button variant="dark"`）；窄屏隐藏左栏。
- **与 shadcn/ui 契合度**：**高**。亮色令牌与现有 `:root` 完全对齐，标题 Serif 无需改动；step 用轻量 div 即可。
- **落地难度**：★☆☆☆☆（1/5），半天到一天；纯 CSS 且天然适配 light 模式。
- **适合度评价**：最贴合"内容工作室"气质，与 Claude/Notion 同类，适合偏文艺、重信任的用户群。

### 方向 4：粒子创意场（Cursor / Perplexity 深色科技动效）

- **视觉概念**：深色低对比 Canvas 粒子网络 + 蓝青光晕 + 三张流程卡（无虚构指标）；左侧营销叙事，右侧玻璃登录卡。最具"AI 感 / 未来感"。
- **配色**：深底 `#070b12`；薄荷 `#3ddc97` / 蓝 `#4da3ff`（去掉初稿紫 `#9b7bff`）；按钮双色渐变；白字 + 冷灰次要。
- **字体**：标题 Serif 42px；tag 用等宽感大写小字；不再使用渐变数字指标。
- **背景**：`<canvas>` 绘制 64 个粒子，低速漂移 + 125px 内连线（透明度随距离衰减）；叠两团蓝青 mesh 光晕；Canvas 是**唯一背景效果**，流程卡是产品信息不是装饰。
- **动效**：粒子与连线实时动画、流程卡 7s 上下浮动、卡片入场；**必须**加 `prefers-reduced-motion` 静态降级与页面隐藏时暂停 rAF（设计稿已实现）。
- **组件结构**：`.shell` 两栏 → 左展示区（品牌、tag、大标题、三条真实流程卡）→ 右 `Card` 玻璃卡（Tabs「登录/注册」→ 标题 → social → 表单 → 按钮）；窄屏隐藏左栏。Tabs 可直接映射现有 `Tabs.vue`。
- **与 shadcn/ui 契合度**：**中**。表单与 Tabs 复用现成组件；Canvas 是独立页面级脚本，不污染组件；渐变按钮需自定义 variant；性能与降级逻辑是主要额外工作。
- **落地难度**：★★★★☆（4/5），2–3 天；需评估 Canvas 在移动端耗电与 reduced-motion。
- **适合度评价**：最能表达"创作即粒子汇聚"的品牌隐喻，但炫技感强，建议只做营销落地页 / 冷启动首屏备选，不作为长期默认。

### 方向 5：品牌色信号（工作台主题色延伸 + Supabase 式色彩信号）

- **视觉概念**：浅色纸底 + 高对比蓝为主信号 + 青竹绿 / 琥珀橙为辅助色板；左栏用三色色板讲品牌延伸，右栏表单。最"自家血统"且符合 taste 禁紫。
- **配色**：浅底 `#fbfaf8`；主蓝 `#2f6df6 → #245fd4`、青竹绿 `#35b9a6`、琥珀橙 `#f2a65a`；正文墨色、次要 `#75737c`。对应 `data-project-theme="blue|green|amber"`，**不沿用 plum 紫**。
- **字体**：标题 Serif，关键词用墨→蓝→青渐变文字；色板标签 10px。
- **背景**：三团径向光晕（蓝/橙/青，透明度 0.13–0.14）14s 呼吸缩放；白卡 `backdrop-filter: blur(18px)`；单一效果，无紫色。
- **动效**：光晕呼吸 + 卡片入场 + 按钮 hover 阴影增强；整体温和。
- **组件结构**：`Card` 玻璃化两栏 → 左展示区（品牌、kicker、Serif 标题带渐变 em、副标、三色 swatch、创作链路 stamp）→ 右表单区（标准结构，按钮用蓝色渐变）；窄屏隐藏左栏。
- **与 shadcn/ui 契合度**：**高**。配色走现有 blue/green/amber 令牌，dark 态可用对应亮色；按钮渐变可作为 primary 的增强变体；无需新概念。
- **落地难度**：★★☆☆☆（2/5），1 天；主要工作是渐变按钮与光晕的响应式/深浅色微调。
- **适合度评价**：品牌一致性与实现成本的平衡点最佳，是"既好看又像自己"的稳妥升级选项（前提是接受把默认紫改为蓝）。

---

## 4. 五套设计稿文件（可直接浏览器打开）

| 序号 | 方向 | HTML 设计稿路径 |
|---|---|---|
| 1 | 墨夜微光 | [docs/login-concepts/concept-1.html](login-concepts/concept-1.html) |
| 2 | 极光玻璃 | [docs/login-concepts/concept-2.html](login-concepts/concept-2.html) |
| 3 | 纸感留白 | [docs/login-concepts/concept-3.html](login-concepts/concept-3.html) |
| 4 | 粒子创意场 | [docs/login-concepts/concept-4.html](login-concepts/concept-4.html) |
| 5 | 品牌色信号 | [docs/login-concepts/concept-5.html](login-concepts/concept-5.html) |

> 绝对路径前缀：`/Applications/MyMedia/project/media-work/metadream-media/`
> 全部为单文件、内联 CSS/JS、无外部资源依赖；表单含真实可感的占位内容、社交登录、记住我、条款脚注与响应式布局。
> 已按 taste 规范补齐：`data-type="software"` meta、skip link、`label for`、`autocomplete`、非空链接（mailto 占位）、`.example` 邮箱域名、`aria-label`、reduced-motion 与 Canvas 暂停逻辑。

---

## 5. 推荐落地顺序

| 顺序 | 方向 | 理由 |
|---|---|---|
| ① 先做 | **方向 1 墨夜微光** | 成本最低、契合度最高、最像一线工具平台；半天到一天可上线，dark 态天然适配，作为默认登录页几乎不会出错。 |
| ② 并行 A/B | **方向 3 纸感留白** 或 **方向 5 品牌色信号** | 两者都是浅色安静路线。方向 3 最贴"内容工作室"气质；方向 5 用工作台蓝/绿/橙做品牌识别、最像自己。按用户测试二选一。 |
| ③ 增强 | **方向 2 极光玻璃** | 在确定主方向后，把玻璃/极光元素作为"营销首屏"或节日主题叠加，避免一开始就背负性能与维护成本。 |
| ④ 备选 | **方向 4 粒子创意场** | 仅用于强调 AI 创意的落地页或冷启动活动；上生产前必须先做 reduced-motion 与低端机降级验证。 |

**一句话建议**：主登录页先落地 **方向 1（墨夜微光）**，把 **方向 3（纸感留白）** 或 **方向 5（品牌色信号）** 作为浅色 A/B 对照；方向 2/4 留给营销场景。把默认紫改成蓝色信号并非审美倒退，而是让登录页符合已加载的 taste 规范与一线工具平台的共同语言。

---

## 6. 落地通用注意事项

- **主题正交**：每套方案都要在 `light` / `dark` 两态与 blue/green/amber 三套 `data-project-theme` 下检查对比度；强调色随项目令牌走，不写死十六进制到组件里。plum 紫若必须保留，按 taste 规范作为"客户端自有颜色"单独评估，不作为通用强调色。
- **单一效果**：一套页面只保留一个背景效果（光晕 **或** 粒子），软件页必须有真实工作台 UI 片段，避免纯装饰空场。
- **动效降级**：`main.css` 已有 `prefers-reduced-motion` 全局规则；方向 4 的 Canvas 与方向 2/5 的光晕动画需在降级时改为静态背景，页面隐藏时暂停 rAF。
- **表单可访问性**：沿用 `Label`/`Input`/`Button`，保留 `focus-visible` ring、`autocomplete`、错误态文案；社交按钮补 `aria-label`；补 skip link；所有链接指向真实目标或明确的 mailto 占位，不用 `#`。
- **文案真实性**：不编造用户数、成功率、效率倍数等证明性数字；左侧展示区用真实创作流程（选题 → 成稿 → 成片 → 封面 → 一稿多吃 → 复盘）替代虚荣指标。
- **认证方式**：参考主流实践，保留「社交登录 + 邮箱 + Passkey/SSO 入口」；若有微信/手机号需求参考 DeepSeek 本土化方案。
- **零新增依赖**：全部效果用现有 Tailwind 4 + CSS + lucide 图标实现，不引入动画库或粒子库。

---

## 7. 参考来源

一手登录页（实际打开抽取）：
- [Vercel Login](https://vercel.com/login)
- [Linear Login](https://linear.app/login)
- [Cursor Authenticator](https://authenticator.cursor.sh/)
- [Claude Login](https://claude.ai/login)
- [DeepSeek Sign in](https://chat.deepseek.com/sign_in)
- [Notion Login](https://app.notion.com/login)
- [Supabase Sign in](https://supabase.com/dashboard/sign-in)
- [GitHub Login](https://github.com/login)

设计趋势与佐证（二手）：
- [Raycast 官网](https://www.raycast.com/) · [Perplexity Login Flow（Page Flows）](https://pageflows.com/post/desktop-web/logging-in/perplexity/) · [Perplexity Login 截图（Uiland）](https://uiland.design/screens/perplexity/screens/ca5b0f20-0c04-4983-a036-b195378b8a1f/flows/login)
- [The Linear Look（Frontend Horse）](https://frontend.horse/articles/the-linear-look) — 近黑表面、细边框、彩色模糊光斑
- [Precision Dark SaaS examples（PageProofer）](https://pageproofer.com/inspiration/precision-dark) — Linear/Raycast/Vercel/Cursor 暗色与浅色克制对比
- [Web Design Trends 2026（Inbuild）](https://www.inbuild.io/blog/web-design-trends-2026) — 内容优先极简、系统字体 + 单一强调字体
- [Glassmorphism Login（Superdesign）](https://superdesign.dev/styles/glassmorphism/login) · [Liquid Glass Login（v0 by Vercel）](https://v0docs.vercel.sh/templates/VEoDcF84vxz) · [Claude Code Design Prompts（Refero）](https://styles.refero.design/ai-agents/claude-code-design-prompts)
- taste skill 规范（本机 `design-taste-frontend` / tasteskill 2.5.1）：`references/copy.md`、`copy-voice.md`、`system.md`、`layout-v4.md`、`sections.md`、`effects-usage.md`（软件类页面：一个效果、真实 UI、禁紫、禁虚构指标、表单与 a11y 规则）。
