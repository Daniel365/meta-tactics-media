# 元弈梦媒复刻 —— 技术设计文档（Tech Spec）

> 目标：用 **NestJS + Nuxt** 实现「元弈梦媒 MetaDream」工作台；最初参照 `https://gxai.sscps.cn/workbench` 的功能与布局。
> 线上实现为 Vite + React SPA（hash 路由），本复刻改为 **NestJS REST + Nuxt 3 应用**，路由改为 Nuxt 文件路由 + `#` 兼容层。
> 需求源：`docs/PRD.md`。

---

## 1. 架构总览

```
┌────────────────────────────┐        ┌──────────────────────────┐
│  Nuxt 4 (apps/web)         │  HTTP  │  NestJS 11 (apps/api)    │
│  :3000                     │ ─────► │  :3001/api               │
│                            │  JSON  │                          │
│  · app.vue / layouts       │        │  · AuthModule            │
│  · pages/workbench/*.vue   │        │  · WorkspaceModule       │
│  · composables/useApi      │        │  · BillingModule         │
│  · assets/css/tokens.css   │        │  · ReferralModule        │
│  · stores/ (useState)      │        │  · SourceModule          │
└────────────────────────────┘        │  · WritingModule         │
                                      │  · RepurposeModule       │
                                      │  · CoverModule           │
                                      │  · ReviewModule          │
                                      │  · TaskModule            │
                                      │  · SettingsModule        │
                                      │  StorageModule (sqlite)  │
                                      └──────────────────────────┘
```

- 前端不做 SSR 数据依赖：所有页面在 `onMounted` 拉数据，`ssr: false` 也可以，但保留 SSR 骨架以减少首屏空闪。
- 开发期通过 Nuxt `routeRules` 把 `/api/**` 代理到 `http://localhost:3001`。
- 状态管理用 Nuxt `useState`（会话级）+ `useAsyncData`（页面级），不引入 Pinia，减少依赖。

### 1.1 目录结构

```
metadream-media/
├── docs/
│   ├── PRD.md
│   └── TECH.md
├── assets/                 # 线上快照（DOM/CSS/JS/接口采样），仅参考，不参与构建
├── shots/                  # 线上截图，用于像素比对
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── app.module.ts
│   │   │   ├── common/           # 装饰器、异常过滤器、分页、计价工具
│   │   │   ├── storage/          # sqlite 连接 + 迁移 + 种子
│   │   │   ├── auth/
│   │   │   ├── workspaces/
│   │   │   ├── billing/
│   │   │   ├── referral/
│   │   │   ├── sources/
│   │   │   ├── writing/
│   │   │   ├── repurpose/
│   │   │   ├── cover/
│   │   │   ├── review/
│   │   │   ├── tasks/
│   │   │   └── settings/
│   │   └── tsconfig.json
│   │   └── data/app.db           # 运行时生成
│   └── web/
│       ├── nuxt.config.ts
│       ├── app.vue
│       ├── layouts/workbench.vue
│       ├── pages/
│       │   ├── index.vue                 # 重定向 /workbench
│       │   ├── login.vue
│       │   └── workbench/
│       │       ├── index.vue             # today
│       │       ├── sources.vue
│       │       ├── writing.vue
│       │       ├── cover.vue
│       │       ├── repurpose.vue
│       │       ├── publish.vue
│       │       ├── tasks.vue
│       │       ├── billing.vue
│       │       ├── referral.vue
│       │       ├── settings.vue
│       │       └── help.vue
│       ├── components/
│       │   ├── shell/{Sidebar,Topbar,AccountMenu,AnnouncementDock,SupportBubble}.vue
│       │   ├── ui/{PageHeading,Panel,Segment,Tabs,Dialog,EmptyState,Chip,Fieldset}.vue
│       │   └── feature/{ReferralLedger,PricingTable,ChargeSpec,BillingOverview,...}.vue
│       ├── composables/{useApi,useTheme,useBilling,useToast,useConfirm}.vue
│       └── assets/css/{tokens,base,components,workbench}.css
```

---

## 2. 前端设计

### 2.1 设计令牌（`assets/css/tokens.css`）

必须逐字照抄线上变量，保证像素一致：

```css
:root{
  --bg:#f6f3f0; --paper:#fffefc; --side:#efe9e5;
  --sideink:#49353f; --sidemuted:#6b5d64;
  --ink:#30272c; --muted:#6b5d64;
  --accent:#843d60; --on:#fff; --selected:#f3e6ed;
  --border:#e1d7dc; --radius:12px;
  --sidebar-width:216px;
  --card-shadow:0 12px 40px rgba(48,39,44,.06);
  --font-sans:Inter,"Noto Sans SC","PingFang SC","Microsoft YaHei UI",sans-serif;
  --font-serif:"Noto Serif SC","Source Han Serif SC","Songti SC",serif;
}
:root[data-project-theme="blue"]{ --accent:#28649e; --selected:#e3eef8; --side:#e8eef4; }
:root[data-project-theme="green"]{ --accent:#287457; --selected:#e4f2ea; --side:#e8f0eb; }
:root[data-project-theme="amber"]{ --accent:#99631e; --selected:#f8edda; --side:#f3ece0; }
:root[data-project-theme="plum"]{ /* 默认书卷紫，等同 :root */ }
```

关键尺度（实测）：侧栏 240px 外壳 / 内层 nav 宽 215px、圆角 10px、13.5px/600；`button.primary` 12px/600、圆角 7px、padding 9px 14px、`#843d60`；`h1` serif 38px/47.5、`letter-spacing:-0.38px`；页脚 11px `#a4a99e`；正文 14px/22.4。

### 2.2 布局（`layouts/workbench.vue`）

```
<div class="app-shell">
  <Sidebar/>
  <div class="main-column">
    <Topbar/>            <!-- breadcrumb + steps + search + 新建任务 + 公告 -->
    <main><slot/></main>
    <footer>元弈梦媒 · 内容工作室 <span>本机存储 · 手工创作随时可用</span></footer>
  </div>
  <SupportBubble/><AnnouncementDock/>
</div>
```

- `#stage` 由 `main[data-stage]` 标识，不同 stage 有独立背景纹理（`data-stage="today"` 无卡片容器，其余页面用 `.page-fieldset` 白卡包裹）。
- ≤900px：侧栏变抽屉，`☰` 呼出；顶部步骤条横向滚动。

### 2.3 路由与 hash 兼容

线上 URLs 形如 `/workbench#referral`。Nuxt 用路径路由，同时提供兼容：

1. `/workbench/:stage` 为真实路由（`/workbench/referral`）。
2. `app.vue` 内中间件：若 `location.hash` 命中 `today|sources|writing|cover|repurpose|publish|tasks|billing|referral|settings|help|styles`，`navigateTo('/workbench/'+hash, {replace:true})`。
3. 顶部步骤条与侧栏链接统一用 `NuxtLink` 指向路径形式。

这样用户原书签 `/workbench#referral` 仍可直达。

### 2.4 状态与数据获取

```ts
// composables/useApi.ts
export const useApi = () => {
  const cfg = useRuntimeConfig()
  const base = cfg.public.apiBase // dev: http://localhost:3001
  const csrf = useState<string>('csrf', () => '')
  async function request<T>(path: string, opts: any = {}): Promise<T> {
    const res = await $fetch<T>(`${base}/api${path}`, {
      credentials: 'include',
      ...opts,
      headers: { 'content-type': 'application/json', ...(opts.headers||{}) },
    })
    return res
  }
  return { get: request, post: (p,b)=>request(p,{method:'POST',body:b}), put: ..., del: ... }
}
```

- 全局 `workspaceId` 存在 `useState('ws')`，切换工作台后 `refreshNuxtData()`。
- 主题：`useTheme()` 读写 `data-project-theme` 到 `<html>`，并持久化到工作台 profile。

### 2.5 页面 → 组件映射

| 页面 | 主要组件 |
| --- | --- |
| today | `HomeWelcome`、`HomeSearchPanel`、`HomePick`、`WorkflowGrid`、`RecentProjects`、`HomeCounts` |
| sources | `TopicSourceTabs`、`TopicBoard`（`PlatformTabs`/`BoardSidebar`/`BoardResults`）、`MaterialFulltextDialog` |
| writing | `WritingModeSegment`、`WritingSettings`（原稿/改稿目的/篇幅/更多选项）、`WritingCompare` |
| cover | `CoverControls`（内容参考/标题/画面重点/人物/画幅）、`CoverResults`、`CoverOriginalDialog` |
| repurpose | `PublishFormats`、`WechatCompose`、`WechatTypeset`（5 主题）、`XhsCompose` |
| publish | `AccountPanel`、`BriefPanel`（4 指标 + 趋势）、`PersonaPanel`、`PublishCalendar`、`WorkList`、`RevalidateList`、`ConclusionPanel`、`NextWeekPlan` |
| tasks | `StatCards`、`TaskTabs`、`TaskTable` |
| billing | `BillingHero`、`BillingOverview`、`BillingTabs`、`PlanCards`、`TopupCards`、`ChargeSpec`、`LedgerList`、`OrderConfirmDialog` |
| referral | `ReferralHero`、`ReferralLinkBox`、`RuleCards`、`CommissionLedger`、`PackageCommissionTable`、`CommissionTable`、`BindInviterForm` |
| settings | `SettingsTabs`、`ProjectThemeForm`、`EditorialProfile`、`ServiceConnection`、`MembersTab`、`InvitesTab`、`CreateWorkspaceForm` |
| help | `HelpSearch`、`HelpToc`、`HelpArticle`、`FaqAccordion` |

---

## 3. 后端设计

### 3.1 启动与配置

```ts
// src/main.ts
const app = await NestFactory.create(AppModule, { cors: { origin: ['http://localhost:3000'], credentials: true } });
app.setGlobalPrefix('api');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
app.use(cookieParser());
await app.listen(3001);
```

`app.module.ts` 引入 StorageModule（全局）+ 各业务模块。

### 3.2 存储

- 依赖 Node 内置 `node:sqlite`（`DatabaseSync`），零外部依赖，文件 `apps/api/data/app.db`。
- 启动时 `StorageService.onModuleInit()`：执行 `schema.sql`（`CREATE TABLE IF NOT EXISTS`），再 `seed()`（幂等，仅在空表时插入演示数据：1 个工作台、owner 用户、300 积分、5 个商品、返佣码）。
- 表结构：

```sql
users(id TEXT PK, email, name, wechat_openid, created_at)
workspaces(id TEXT PK, name, track, theme, role_owner_id, created_at)
members(id PK, workspace_id, user_id, role)
profiles(workspace_id PK, configured INT, days INT, exclude TEXT, keywords TEXT, minimum INT, requirements TEXT, theme TEXT, track TEXT, x_accounts TEXT)
editorial_profiles(workspace_id PK, account_id, revision, positioning, conversion, audience, goals, voice, cta, limits)
balances(user_id PK, credits INT, member_sku TEXT, member_expires_at TEXT)
ledger(id PK, user_id, workspace_id, kind, reference, label, delta INT, balance_after INT, created_at)
products(sku PK, kind, label, amount_fen INT, credits INT, days INT, enabled INT, sort_order INT)
orders(id PK, user_id, sku, amount_fen, credits, status, created_at, paid_at)
referral_codes(code PK, user_id, created_at)
referrals(id PK, inviter_id, invitee_id, bound_at, first_paid_at, expires_at)
commissions(id PK, referral_id, order_id, amount_fen, rate, status, frozen_until, settled_at, created_at)
sources(id PK, workspace_id, platform, title, author, url, kind, fans INT, likes INT, published_at, fulltext, saved INT, created_at)
contents(id PK, workspace_id, title, body, mode, status, revision, parent_id, created_at, updated_at)
jobs(id PK, workspace_id, type, status, credits, refunded, error, payload, result, created_at, finished_at)
review_accounts(id PK, workspace_id, platform, handle, followers, created_at)
review_posts(id PK, account_id, title, plays, likes, saves, comments, fans_delta, published_at, extra)
cover_projects(id PK, workspace_id, payload, images, created_at)
repurpose_outputs(id PK, workspace_id, content_id, revision_id, format, title, body, images, theme, created_at)
announcements(id PK, title, body, level, created_at)
```

### 3.3 REST 契约

与线上同构（字段名保持 snake_case，方便前后端一比一对照）：

#### auth
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/me` | `{user:{id,email,name}, csrf_token}`；未登录 401 |
| GET | `/api/auth/status` | `{authenticated, providers:{wechat:boolean,email:boolean}}` |
| POST | `/api/auth/login` | `{email,password}` → 设置 cookie |
| POST | `/api/auth/logout` | 清 cookie |

#### workspaces
| 方法 | 路径 |
| --- | --- |
| GET | `/api/workspaces` → `[{id,name,role}]` |
| POST | `/api/workspaces` `{name}` |
| GET | `/api/workspaces/:id/profile` |
| PUT | `/api/workspaces/:id/profile` |
| GET/PUT | `/api/workspaces/:id/editorial-profile` |
| GET | `/api/workspaces/:id/members` |
| GET/PUT | `/api/workspaces/:id/model` → `{configured,managed,base_url,model}` |
| GET | `/api/workspaces/:id/sources?platform=&type=&days=` |
| GET | `/api/workspaces/:id/contents` |
| GET | `/api/workspaces/:id/jobs` |
| GET | `/api/workspaces/:id/receipts` |

#### billing
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/billing` | 见 PRD §4.9；返回 `enabled, mode, balance, member, daily, products, catalog_revision, prices, ledger, pending, trial, payment_ready` |
| GET | `/api/billing/referral` | `{code,url,invited_count,commissions,frozen_fen,available_fen,settled_fen,adjustment_fen,rules}` |
| POST | `/api/billing/referral/bind` | `{code}`，一次性绑定，不可自绑 |
| POST | `/api/billing/quote` | `{kind, params}` → `{credits, breakdown[]}` |
| POST | `/api/billing/orders` | `{sku, catalog_revision}` → `{id,status,pay_url?}` |
| GET | `/api/billing/orders/:id` | 轮询支付状态 |

**计价函数**（`common/pricing.ts`）：

```ts
export const PRICES = { rewrite:4, original:4, continuation:4, rewrite_variants:12,
  topic_daily:10, collection:2, analysis:5, knowledge_analysis:2, transcription:5,
  image:4, video_cover:4, deep_article:4, ai_review:8 } as const;

export function isMember(bal): boolean
export function quote(kind, params, member) {
  switch(kind){
    case 'writing': return member ? 2 : 4;                       // 改写/原创/续写
    case 'rewrite_variants': return 12;
    case 'deep_article': {                                       // 正文 + 配图
      const body = member ? 2 : 4;
      const imgs = clamp(params.images ?? 0, 0, 6);
      return { credits: body + imgs * PRICES.image, breakdown:[{label:'正文',credits:body},{label:`配图 × ${imgs}`,credits:imgs*4}] };
    }
    case 'transcription': return Math.ceil((params.seconds ?? 0)/300) * PRICES.transcription;
    case 'knowledge_analysis': return clamp((params.count ?? 0) * 2, 5, 60);
    case 'collection': return (params.keywords ?? 0) * (params.platforms ?? 0) * PRICES.collection;
    case 'video_cover': return PRICES.video_cover;
    case 'ai_review': return PRICES.ai_review;
    case 'topic_daily': return 0;
  }
}
```

#### 业务资源
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/workspaces/:id/sources` | 导入素材（链接 / 文本 / 文件） |
| POST | `/api/workspaces/:id/sources/collect` | 按规则采集（先 quote 再扣分） |
| POST | `/api/workspaces/:id/sources/:sid/extract` | 提取全文，建 job |
| POST | `/api/workspaces/:id/writing` | `{mode:'rewrite'|'original'|'continuation', source_id?, text?, goals[], length, requirements, avoid_words, skills[], use_ip}` → 建 job，返回 `{job_id, credits}` |
| GET | `/api/workspaces/:id/contents/:cid` | 稿件 + 版本 |
| POST | `/api/workspaces/:id/contents/:cid/revisions` | 另存版本（定稿） |
| POST | `/api/workspaces/:id/repurpose` | `{content_id, revision_id, format:'wechat'|'xhs', article_type, requirements, image_count}` |
| GET | `/api/workspaces/:id/repurpose/:rid` | 结果 |
| POST | `/api/workspaces/:id/repurpose/:rid/typeset` | `{theme}` → HTML |
| POST | `/api/workspaces/:id/cover/titles` | `{text? \|\| video_ref}` → 5 个标题方案 |
| POST | `/api/workspaces/:id/cover` | `{titles, portrait, ratios, focus}` → 任务 |
| GET/POST | `/api/workspaces/:id/review-accounts` | 账号增删 |
| POST | `/api/workspaces/:id/review-accounts/:aid/import` | CSV 导入 |
| GET | `/api/workspaces/:id/review-accounts/:aid/metrics?days=7` | 简报指标 |
| GET | `/api/workspaces/:id/jobs/:jid` | 任务状态（前端轮询） |
| POST | `/api/workspaces/:id/jobs/:jid/cancel` | 中断并退分 |

统一错误体：`{statusCode, message, code}`。

### 3.4 计费与退分链路

```
POST /writing
  ├─ quote(...) 计算 credits
  ├─ assert balance >= credits（否则 402 {code:'INSUFFICIENT_CREDITS'})
  ├─ balance -= credits; ledger(+ delta=-credits, kind='writing')
  ├─ jobs.insert(status='queued')
  └─ runAsync(job)                    ← setImmediate 模拟执行
       成功 → jobs.status='success'，写入 contents
       失败/取消 → balance += credits; ledger(+delta=credits, kind='refund'); jobs.refunded=1
```

所有扣分/退分都在一个事务里做（sqlite `BEGIN IMMEDIATE`）。

### 3.5 AI 生成策略

- `AiService.generate(prompt, opts)`：若 `OPENAI_BASE_URL` / `OPENAI_API_KEY` 存在则走真实调用；否则返回**本地模板稿**（可复现，便于离线演示）。
- 模板按 `mode` 分支：rewrite 保留原稿首段逐字，后续段落按 goals 重组；original 按主题生成大纲 → 段落；continuation 从原稿末段续写。
- 长文：H2 小标题 + 3~5 段 + 配图规划（`sections × 1`，上限 6）。
- 封面标题：5 个方案，长度 10~18 字，含数字/悬念/对比三种钩子。

### 3.6 复盘评分

```
score = 0.35*normalize(plays) + 0.25*normalize(fans_delta) + 0.20*normalize(likes)
      + 0.15*normalize(saves) + 0.05*normalize(comments)
```
`normalize` 为账号内 min-max；数据不足（<3 条）时全部标「数据不足」灰点。归因私信量与互动率不进评分，只展示。

### 3.7 安全与校验

- 全部写接口用 `class-validator` DTO；文本字段 `@MaxLength`（对应线上：改稿要求 8000、案例替换 4000、规避词 2500、长文要求 3000、封面文案 16000、画面重点 160）。
- 会话：HttpOnly cookie `metadream_sid`（旧名 `sid` 与网关同名会互顶，仅 DB 有效时兼容接受并迁移补写新名），`SameSite=Lax`，30 天滑动续期；管理员 cookie `metadream_admin_sid`（配置时长，默认 12h，同样滑动续期）。写操作校验 `X-CSRF-Token`（开发期可关）。
- 返佣绑定：同一 user 只能被绑定一次、不能绑自己、不能绑已被他人绑定的账号。
- 金额一律整数分（`*_fen`），展示层 `/100` 格式化。

### 3.8 环境变量

```
PORT=3001
DATABASE_PATH=./data/app.db
SESSION_SECRET=dev-secret
OPENAI_BASE_URL=            # 可选，留空用本地模板
OPENAI_API_KEY=
OPENAI_MODEL=doubao-seed-2-1-pro-260915
NUXT_PUBLIC_API_BASE=http://localhost:3001
```

---

## 4. 实现顺序（本次执行计划）

1. 根 workspace + api/web 包（已完成）。
2. `apps/api`：StorageService（schema + seed）→ Auth → Workspaces → Billing/Referral → 其余资源 → 计价与任务链路。
3. `apps/web`：tokens/base CSS → shell 布局 → 11 个页面（先静态一比一，再接数据）。
4. 起服务，用 ego-browser 打开 `http://localhost:3000/workbench/referral` 与线上截图逐屏比对，修间距/字号/颜色。
5. 跑通三条主链：改稿扣分 → 任务记录 → 定稿 → 一稿多吃；采集报价 → 扣分；返佣绑定 → 明细。

## 5. 验收

- `pnpm dev` 同时起 3001/3000，无报错。
- 11 个页面 1440×900 截图与线上差异仅在内容数据（计数、时间）。
- 所有计费动作有 quote 弹窗、ledger 落账、失败退分。
- 邀请页 5 行套餐返佣表金额精确为 ¥17.80 / ¥8.90 / ¥27.80 / ¥13.90 / ¥2.00 / ¥1.00 / ¥9.00 / ¥4.50 / ¥19.80 / ¥9.90。

---

## 6. 实际落地状态（复刻完成后回填）

### 6.1 技术栈实况

| 层 | 线上原版 | 本次复刻 |
| --- | --- | --- |
| 前端 | Vite + React 单页，hash 路由 | Nuxt 4 + Vue 3.5（`ssr: false`）+ Tailwind 4 + 自制 shadcn 风格原子组件 |
| 样式 | 单个 `index-*.css`（381 KB，类名扁平） | `app/assets/css/main.css`（`@theme` 令牌 + 4 套主题变量）+ Tailwind 工具类 |
| 后端 | 未公开（同源 `/api`） | NestJS 11 + `node:sqlite`（同步驱动，零外部依赖） |
| 异步任务 | 服务端队列 + 轮询 | `jobs` 表 + `setImmediate` 执行 + 前端 350 ms 轮询 |
| 计费 | 服务端计价 + ledger | `pricing.ts` 纯函数报价 + `ledger` 表 + 失败/取消事务内退分 |

### 6.2 目录（实际）

```
metadream-media/
├─ apps/api/                     NestJS
│  ├─ data/app.db                sqlite（自动建表 + 种子）
│  └─ src/
│     ├─ main.ts                 全局前缀 /api、cookie-parser、CORS、ValidationPipe
│     ├─ app.module.ts
│     ├─ common/{pricing,ai.service,ai.module}.ts
│     ├─ storage/{storage.service,storage.module}.ts     22 张表 + 种子
│     ├─ auth/ workspaces/ billing/ referral/ sources/
│     ├─ writing/ repurpose/ cover/ review/ tasks/ settings/
├─ apps/web/                     Nuxt
│  ├─ nuxt.config.ts             tailwind(vite 插件) + /api devProxy
│  └─ app/
│     ├─ app.vue                 注入 data-project-theme
│     ├─ layouts/default.vue     侧栏 + 顶栏 + 页脚 + 公告 + toast
│     ├─ components/AppSidebar.vue AppTopbar.vue
│     ├─ components/ui/*.vue     Button Card Panel Tabs Segmented Dialog Input Textarea Select Label Badge Empty Stat
│     ├─ composables/{useApi,useSession}.ts
│     ├─ lib/utils.ts            cn()
│     └─ pages/{index,today,sources,writing,cover,repurpose,publish,tasks,billing,referral,settings,help}.vue
└─ docs/{PRD.md,TECH.md}
```

### 6.3 接口清单（实测可用）

```
GET  /api/auth/me                       {user, workspace, csrf_token}
GET  /api/workspaces                    列表
POST /api/workspaces                    新建空间
GET|PUT  /api/workspaces/:id/profile                     名称/赛道/配色/采集规则
GET|PUT  /api/workspaces/:id/editorial-profile           运营档案 7 字段
GET|PUT  /api/workspaces/:id/model                       模型连接
GET      /api/workspaces/:id/members   PUT /members   DELETE /members/:mid
GET  /api/workspaces/:id/{receipts,announcements,help}
GET  /api/billing                      余额/会员/套餐/价格表/ledger
POST /api/billing/quote                报价
POST /api/billing/orders               下单
POST /api/billing/orders/:id/pay       支付（mock 直通，到账 + 开会员 + 写 ledger）
GET  /api/billing/referral             推广码/返佣账本/规则
POST /api/billing/referral/bind        绑定邀请人
GET  /api/workspaces/:id/sources       素材（15 条种子，含 low_fans 判定）
POST /api/workspaces/:id/sources       手动导入
POST /api/workspaces/:id/sources/:sid/save            收藏
POST /api/workspaces/:id/sources/:sid/extract/quote   转写报价
POST /api/workspaces/:id/sources/:sid/extract         转写
POST /api/workspaces/:id/sources/collect/quote|collect  关键词采集
POST /api/workspaces/:id/sources/topics/quote|topics    今日选题
POST /api/workspaces/:id/writing/quote|writing          改稿/原创/续写/三版
GET  /api/workspaces/:id/contents      稿件列表
GET  /api/workspaces/:id/contents/:cid 稿件详情
POST /api/workspaces/:id/contents/:cid/revisions        定稿
GET|POST /api/workspaces/:id/repurpose                  一稿多吃
GET  /api/workspaces/:id/repurpose/:rid/preview?theme=  HTML 预览（5 套排版）
POST /api/workspaces/:id/video-covers/titles|quote|video-covers
GET  /api/workspaces/:id/video-covers
GET|POST /api/workspaces/:id/review-accounts
POST /api/workspaces/:id/review-accounts/:aid/import    作品数据
GET  /api/workspaces/:id/review-metrics?days=
GET  /api/workspaces/:id/review-calendar?month=
GET  /api/workspaces/:id/jobs   GET /jobs/:jid   POST /jobs/:jid/cancel
```

### 6.4 启动

```bash
cd metadream-media
pnpm install --allow-build=esbuild     # pnpm 12 必须显式放行 esbuild
pnpm dev                               # api(3101) + web(3100) 同时起，两端都热更新
```

**开发态不 build。** 分工：

| 进程 | dev 脚本 | 热更新机制 | 生效延迟 |
| --- | --- | --- | --- |
| web | `nuxt dev --port 3100 --host 127.0.0.1` | Vite HMR（HMR 边界内组件替换，不整页 reload） | < 300ms |
| api | `node scripts/dev.mjs` | tsc 增量编译，解析输出里的 `Found 0 errors` 才重启（一次编译一次重启） | 1–3s |

`pnpm build` / `pnpm start` 只用于生产包（`.output` + `dist`）。

> **为什么 `--host 127.0.0.1`**：不带 host 时 Nuxt 4 默认只监听 `[::1]`，`http://127.0.0.1:3100` 会
> `ECONNREFUSED`，而 e2e 底座 `e2e/ego-harness.mjs` 里的 `BASE` 写死 `127.0.0.1:3100`。显式绑 IPv4 后
> `localhost` 与 `127.0.0.1` 都可访问。

> **为什么 api 不用 tsx**：tsx 走 esbuild，不支持 `emitDecoratorMetadata`，Nest DI 会拿到 undefined。
> 所以 watch 模式仍是「tsc 编译产物 + node 跑产物」，只是把一次性的 `tsc && node` 换成常驻 watch。

> **为什么不用 `node --watch dist/main.js`**：tsc 一次编译要写几十个 `.js`，`node --watch` 监听整个
> `dist` 会在一次编译里触发多次重启（实测 14 次编译 → 9 次重启），而且类型报错时也会拿半新半旧的
> 产物起服务。`scripts/dev.mjs` 改为解析 `tsc --watch` 的 stdout：只有出现 `Found 0 errors` 才重启，
> 有错误就打印并跳过重启，一次编译严格对应一次重启。

### 6.4.1 热更新故障排查

| 现象 | 根因 | 处置 |
| --- | --- | --- |
| 改前端页面完全不动 | 3100 上跑的是 `node .output/server/index.mjs` 生产包 | 杀掉该进程，改用 `pnpm dev` |
| 改前端不动但控制台有 vite 连接 | 浏览器开的是 `localhost`，dev 只绑了 `[::1]`，命中的是另一个旧进程 | `lsof -nP -iTCP:3100 -sTCP:LISTEN` 查实际进程 |
| 起第二个 dev 报 "Another Nuxt dev server is already running" | `.nuxt/dev` 锁残留 | 按提示 kill 旧 PID，或 `NUXT_IGNORE_LOCK=1` |
| 改 api 源码无反应 | 用的是 `pnpm --filter @metadream/api dev:once` 或手动 `node dist/main.js` | 改用 `pnpm dev:api`（watch 版） |
| 起 dev 前提示端口被占用 | 上次 `pnpm start` 或手起的生产包还在 | `pnpm guard` 查占用；`kill <pid>` 后重跑（`MD_DEV_GUARD=strict` 可让它直接失败） |


### 6.5 与线上的已知差异

1. **无真实 AI**：未配置 `OPENAI_API_KEY` 时 `AiService` 走本地模板稿（保留开头逐字、三段式原创、三版切口、长文小标题、封面标题 5 条），用于演示全链路；配置后自动切真实模型。
2. **无真实支付**：`POST /billing/orders/:id/pay` 直接置为已支付并加积分，`payment_ready: true` 仅为对齐线上响应结构。
3. **素材/复盘为演示数据**：素材是 15 条惰性种子；复盘作品由「导入作品数据」粘贴 CSV 写入，评分按 12–97 分线性映射（线上是 min-max + 中位数对数比值）。
4. **未实现管理端**：线上还有 `/admin/accounts`、`/admin/billing`、`/admin/invites`、`/admin/wechat`、`/admin/writing-service`，PRD 已列为 P1，不在本次范围。
5. **03 成片**：入口早已可用，真机已跑通一句话成片（口播稿→MP4+SRT，见 `docs/COPILOT_ONE_SHOT_VIDEO_DELIVERY.md`）。旧口径「待开发不可进入」已过时。当前画面层是渐变+烧字幕+ffmpeg zoompan；方案 A 正接入 OpenFilm 可编辑时间线（详见 `docs/VIDEO_GENERATION_LEVERAGE_PLAN.md`）。

## 7. 主题系统与布局（第二轮改造）

### 7.1 为什么重做

原版线上是「一套配色一套变量」（`root[data-project-theme=blue]` 直接覆盖 `--bg/--paper/--side/--accent…`），4 套主题 × 明暗 = 40 个变量要手写维护，且没有深色模式。复刻时改成 **两个正交维度**：

| 维度 | 取值 | 存储 | 作用位置 |
| --- | --- | --- | --- |
| 明暗 | `light` / `dark` / `system` | `localStorage["metadream-color-mode"]` | `<html class="dark">` + `color-scheme` |
| 强调色 | `plum` / `blue` / `green` / `amber` | `localStorage["metadream-palette"]` + 后端 `profile.theme` | `<html data-project-theme>` |

两者独立组合，实际得到 4 × 2 = 8 套视觉，但只需要维护「一份 neutral 明色 + 一份 neutral 暗色 + 4 个 `--primary`」。

### 7.2 令牌结构（`apps/web/app/assets/css/main.css`）

```css
@custom-variant dark (&:where(.dark, .dark *));
@theme inline {                     /* 语义色 → CSS 变量，供 Tailwind 生成 bg-/text-/border- 工具类 */
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-primary: var(--primary);
  --color-secondary: var(--secondary);
  --color-muted-foreground: var(--muted-foreground);
  --color-border: var(--border);
  /* … card / popover / input / ring / sidebar / destructive / success */
  --radius-lg: var(--radius);
}
:root {
  --radius: 0.75rem;
  --background: oklch(1 0 0);
  --foreground: oklch(0.16 0 0);
  --muted: oklch(0.968 0 0);
  --muted-foreground: oklch(0.52 0 0);
  --border: oklch(0.916 0 0);
  --primary: oklch(0.47 0.19 300);           /* 默认书卷紫 */
  /* 派生：只换 --primary 就能带走整片界面 */
  --secondary: color-mix(in oklab, var(--primary) 7%, white);
  --secondary-foreground: color-mix(in oklab, var(--primary) 55%, var(--foreground));
  --sidebar: color-mix(in oklab, var(--primary) 4%, oklch(0.988 0 0));
  --ring: var(--primary);
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.97 0 0);
  --card: oklch(0.185 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.715 0 0);
  --border: oklch(1 0 0 / 12%);
  --secondary: color-mix(in oklab, var(--primary) 16%, oklch(0.245 0 0));
  --sidebar: color-mix(in oklab, var(--primary) 8%, oklch(0.125 0 0));
}
:root[data-project-theme='blue']  { --primary: oklch(0.48 0.12 250); }
.dark[data-project-theme='blue']  { --primary: oklch(0.78 0.09 250); }
```

要点：

1. **不要**把 `--color-muted` 映射到 `--muted`（那是背景灰），要映射到 `--muted-foreground`，否则 `text-muted` 写法的文字与背景同色，整页看起来是空的。旧别名保留为 `--color-subtle`。
2. `color-mix(in oklab, …)` 让强调色在浅底与深底上都能自动获得合适的对比度，不用为每套配色单独调 12 个变量。
3. `@theme inline` 是必须的：不加 `inline` 时 Tailwind 会把变量值内联展开，运行时切换 `.dark` 不生效。

### 7.3 切换逻辑

- `app/composables/useTheme.ts` 导出 `useTheme()`（`mode / resolved / setMode / toggle / init`）与 `usePalette()`（`palette / set / init / apply`）。
- **红线**：`useState()` 必须写在函数体内。写在模块顶层会抛 `NUXT_E1001: A composable that requires access to the Nuxt instance was called outside of a plugin, Nuxt hook, Nuxt middleware, or Vue setup function`，整个 app 渲染成空白。
- `init()` 在 `app.vue` 的 `onMounted` 调用：读 localStorage → 计算实际值 → 写 `<html>` 的 class / `colorScheme` / `dataset`；system 模式下监听 `matchMedia('(prefers-color-scheme: dark)')`。
- **首屏防闪**：`nuxt.config.ts` 里 `app.head.script` 内联一段 200 字节脚本，在首帧前把 class 与 data 属性打好，避免刷新时白一下再变黑。
- 配色与后端同步：`settings` 页保存时 `PUT /workspaces/:id/profile`，`app.vue` 里 `watch(() => workspace.value?.theme)` 把它应用到 `dataset.projectTheme`。

### 7.4 布局重构

| 区域 | 规格 |
| --- | --- |
| 侧栏 | 248px 展开 / 60px 折叠；分组：品牌 → 工作台切换 → 创作流程 6 项 → 工作室 4 项 → 资源 2 项 → 账户卡 + 主题切换；折叠态只留图标并对齐居中，账户菜单绝对定位弹出 |
| 顶栏 | 56px 吸顶 `bg-background/80 backdrop-blur-md`；移动端汉堡 + 面包屑 + 搜索图标；桌面 PanelLeft 折叠按钮 + 面包屑 + ⌘K 搜索 + 主题切换 + 新建 |
| 内容区 | `max-w-[1120px]` 居中，`px-4 sm:px-6 lg:px-8`，`pb-20` |
| 页脚 | 两行小字：`元弈梦媒 · 内容工作室` / `本机存储 · 手工创作随时可用` |
| 浮动层 | 右下角「创作助手」（Sparkles）+「系统公告」（Megaphone，带未读绿点）+ 回到顶部（滚动 420px 后出现） |

断点策略：`lg`(1024px) 为唯一结构断点——以上是固定侧栏，以下是抽屉；卡片网格用 `sm`/`xl` 做增量列数，不做专门的「平板版」。

### 7.5 组件规范

`apps/web/app/components/ui/` 下 14 个原子组件全部是 shadcn-vue 风格（cva + `cn()` + `inheritAttrs: false` + `v-bind="$attrs"`）：

`Button`（default/primary/secondary/ghost/outline/destructive/link × sm/default/lg/icon）、`Card`、`Panel`（title/description + header/actions/footer 三个插槽）、`PageHeader`（eyebrow/title/description/size + actions）、`Tabs`、`Segmented`、`Badge`、`Stat`、`Empty`、`Label`、`Input`、`Textarea`、`Select`、`Dialog`（移动端底部抽屉 / 桌面居中）。

约束：
- 所有表单控件必须用 `:value` + `@input` 手写 v-model，**不能**解构 `defineProps()` 后再绑（会变成非响应式常量，输入框永远显示初始值）。
- `Panel` 的 `<slot name="header">` 必须在 `<h2 v-if="title">` 之前，否则自定义标题被吞。
