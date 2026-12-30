import type { AdminMenu } from '~/types/admin'

/**
 * 侧边栏目录定义（前端分类映射，后端菜单表保持扁平一级、种子兼容）。
 * 分类：概览 / 用户与会员 / 交易与财务 / 供给与资产 / 系统设置。
 * 渲染优先按 auth/me 的 menus（RBAC 已授权的页面菜单）取条目，
 * 再按 path 映射到下面的分类；未知 path 归入「其他」。
 * 无 menus 时按 permissions 兜底。无权限的条目不显示，整组为空时整组隐藏。
 */
export interface NavItem {
  path: string
  name: string
  icon: string
  permissions: string[]
  /** 顶部栏一句话说明：这页是干什么的，不写口号 */
  description: string
}

export interface NavGroup {
  name: string
  items: NavItem[]
}

export const NAV_GROUPS: NavGroup[] = [
  {
    name: '概览',
    items: [
      { path: '/', name: '概览看板', icon: 'LayoutDashboard', description: '今日经营与待办，一眼看清', permissions: ['dashboard:read', 'system:read'] },
      { path: '/assistant', name: '管理助手', icon: 'Sparkles', description: '只读巡检、失败研判、积分异常退分提议闭环', permissions: ['system:read', 'admin-plugins:read'] },
    ],
  },
  {
    name: '用户与会员',
    items: [
      { path: '/users', name: '用户管理', icon: 'Users', description: '查用户、调积分、改会员状态', permissions: ['users:read'] },
      { path: '/system-users', name: '系统用户', icon: 'UserCog', description: '后台管理员账号、角色与启停', permissions: ['system-users:read'] },
      { path: '/risk-alerts', name: '风控告警', icon: 'ShieldAlert', description: '网关风控信号处理：限流、IP 禁止与封禁确认', permissions: ['risk:read'] },
      { path: '/products', name: '商品套餐', icon: 'Package', description: '会员套餐与积分包的定价和上下架', permissions: ['products:read', 'system:read'] },
      { path: '/benefits', name: '会员权益', icon: 'Gift', description: '会员权益版本发布与回滚', permissions: ['benefits:read', 'system:read'] },
      { path: '/feature-prices', name: '扣分表', icon: 'Tags', description: '各功能每次扣多少积分', permissions: ['prices:read', 'pricing:read', 'feature-prices:read', 'config:read'] },
    ],
  },
  {
    name: '交易与财务',
    items: [
      { path: '/orders', name: '订单管理', icon: 'Receipt', description: '支付订单查询、退款与关单', permissions: ['orders:read'] },
      { path: '/ledger', name: '积分账本', icon: 'BookOpen', description: '积分流水对账', permissions: ['ledger:read', 'finance:read', 'orders:read'] },
      { path: '/referral', name: '邀请分佣', icon: 'Share2', description: '邀请关系、佣金明细与结算打款', permissions: ['referral:read'] },
      { path: '/coupons', name: '兑换码', icon: 'Ticket', description: '兑换码批次生成与核销查询', permissions: ['coupons:read', 'referral:read', 'system:read'] },
    ],
  },
  {
    name: '供给与资产',
    items: [
      { path: '/gateway-assets', name: '网关监控', icon: 'Activity', description: '网关同步状态、调用量、内部成本与异常', permissions: ['gateway:read', 'system:read'] },
      { path: '/user-assets', name: '用户资产审核', icon: 'ShieldCheck', description: '用户提交资产的审核队列', permissions: ['assets:read', 'user-assets:read', 'system:read'] },
      { path: '/model-center', name: '模型中心', icon: 'Cpu', description: '平台供给、场景默认路由与用户模型聚合', permissions: ['models:read'] },
      { path: '/skill-center', name: '技能中心', icon: 'Sparkles', description: '技能启停、环节挂载与注入预览', permissions: ['skills:read'] },
      // 插件市场运营：上架审核/举报侵权/吊销下架/抽成结算；不管用户自用插件（与 /plugin-center 我的插件分离）
      { path: '/plugin-market', name: '插件市场运营', icon: 'Blocks', description: '市场审核队列、举报侵权、版本吊销与会员池结算', permissions: ['config:read', 'system:read'] },
      { path: '/voice-center', name: '音色中心', icon: 'Mic', description: '平台全局音色增删改与启停', permissions: ['voices:read'] },
      { path: '/digital-human-center', name: '数字人中心', icon: 'ScanFace', description: '平台数字人目录、预览图与可用状态', permissions: ['gateway:read'] },
    ],
  },
  {
    name: '系统设置',
    items: [
      { path: '/payment', name: '支付配置', icon: 'CreditCard', description: '微信与支付宝商户参数', permissions: ['payment:read', 'config:read'] },
      { path: '/configs', name: '配置中心', icon: 'Settings2', description: '全站动态配置，改完即时生效', permissions: ['config:read'] },
      { path: '/announcements', name: '公告管理', icon: 'Megaphone', description: '面向用户的公告发布', permissions: ['announcements:read', 'system:read'] },
      { path: '/compliance', name: '合规规则库', icon: 'ShieldAlert', description: '敏感词规则、分类与命中动作', permissions: ['compliance:read'] },
      { path: '/help-content', name: '帮助手册', icon: 'BookOpenText', description: '前台帮助与产品手册内容', permissions: ['help:read'] },
      { path: '/system-ops', name: '系统运维', icon: 'Wrench', description: '环境配置、采集通道与自动采集调度', permissions: ['system:read'] },
      // 运维插件：系统运维线（巡检/研判/积分异常），与管理员个人插件中心（我的插件/我的模型）分离，避免混淆
      { path: '/plugins', name: '运维插件', icon: 'Blocks', description: '系统运维插件：巡检、异常研判、积分异常检测', permissions: ['admin-plugins:read'] },
      // 管理员独立插件中心：自己的插件/引擎/模型，与用户端 3100 不互通，不绑定普通用户账号
      { path: '/plugin-center', name: '我的插件', icon: 'Plug', description: '管理员自己的插件与本地引擎，与用户端不互通', permissions: ['models:read'] },
      { path: '/my-models', name: '我的模型', icon: 'Boxes', description: '管理员自己的 BYOK 供应商、本地桥接与平台供给', permissions: ['models:read'] },
      { path: '/task-center', name: '任务中心', icon: 'ListTodo', description: '跨工作台任务查询与取消', permissions: ['tasks:read'] },
      { path: '/storage', name: '存储治理', icon: 'HardDrive', description: '文件用量、配额与临时文件清理', permissions: ['storage:read'] },
      { path: '/audit', name: '审计日志', icon: 'ScrollText', description: '管理员操作留痕查询', permissions: ['audit:read', 'system:read'] },
    ],
  },
]

export function hasPermission(granted: string[], wanted: string | string[]): boolean {
  const list = Array.isArray(wanted) ? wanted : [wanted]
  return list.some((w) =>
    granted.some((g) => g === '*' || g === w || (g.endsWith(':*') && w.startsWith(g.slice(0, -1)))),
  )
}

const DEF_BY_PATH: Record<string, NavItem> = Object.fromEntries(
  NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.path, i])),
)

/**
 * 由 menus 生成分类侧栏：menus 决定「能看哪些页」（RBAC），
 * NAV_GROUPS 决定「分到哪一组、组内顺序、图标与文案」。
 * 后端将来新增页面未登记分类时归入「其他」，不会丢菜单。
 * 返回 null 表示 menus 无可用 menu 行，调用方应走 permissions 兜底。
 */
export function navFromMenus(menus: AdminMenu[], permissions: string[]): NavGroup[] | null {
  const visible = (menus ?? []).filter((m) => m.visible === 1 || m.visible === true)
  const menuRows = visible.filter((m) => m.type === 'menu' && m.path)
  if (!menuRows.length) return null
  const allowed = menuRows
    .filter((m) => !m.permission || hasPermission(permissions, m.permission))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  const allowedPaths = new Set(allowed.map((m) => String(m.path)))
  const groups: NavGroup[] = NAV_GROUPS
    .map((g) => ({ name: g.name, items: g.items.filter((i) => allowedPaths.has(i.path)) }))
    .filter((g) => g.items.length)
  // 管理助手前端登记：后端菜单种子暂未含 /assistant（待后端补 menu_assistant 种子与角色授权），
  // 先按本页权限点补入口，避免页面已上线但侧栏不可达；页面接口仍由后端权限守卫。
  // 后端种子补齐后 allowedPaths 会含 /assistant，此分支自动失效。
  const assistantItem = DEF_BY_PATH['/assistant']
  if (assistantItem && !allowedPaths.has('/assistant') && hasPermission(permissions, assistantItem.permissions)) {
    const overview = groups.find((g) => g.name === '概览')
    if (overview) overview.items.push(assistantItem)
    else groups.unshift({ name: '概览', items: [assistantItem] })
  }
  const known = new Set(Object.keys(DEF_BY_PATH))
  const seen = new Set<string>()
  const orphans = allowed
    .filter((m) => !known.has(String(m.path)) && !seen.has(String(m.path)) && seen.add(String(m.path)))
    .map((m) => ({
      path: String(m.path),
      name: m.name,
      icon: 'Circle',
      description: '',
      permissions: m.permission ? [m.permission] : [],
    }))
  if (orphans.length) groups.push({ name: '其他', items: orphans })
  return groups.length ? groups : null
}

export function navFromPermissions(permissions: string[]): NavGroup[] {
  return NAV_GROUPS
    .map((g) => ({ name: g.name, items: g.items.filter((i) => hasPermission(permissions, i.permissions)) }))
    .filter((g) => g.items.length)
}

/** 不在侧栏里的页面（顶部栏面包屑/标题用） */
export const EXTRA_PAGES: Record<string, { group: string; name: string; description: string }> = {
  '/change-password': { group: '系统设置', name: '修改密码', description: '修改当前管理员登录密码' },
}

export interface NavContext { group: string; item: NavItem | null; name: string; description: string }

/** 当前路由在导航中的位置：分组 / 页名 / 说明（面包屑与顶部栏共用） */
export function navContext(groups: NavGroup[], path: string): NavContext {
  for (const g of groups) {
    const hit = g.items.find((i) => i.path === path)
    if (hit) return { group: g.name, item: hit, name: hit.name, description: hit.description }
  }
  const extra = EXTRA_PAGES[path]
  if (extra) return { group: extra.group, item: null, name: extra.name, description: extra.description }
  // 权限过滤后不在菜单里、但 NAV_GROUPS 有登记的页，仍给正确标题
  for (const g of NAV_GROUPS) {
    const hit = g.items.find((i) => i.path === path)
    if (hit) return { group: g.name, item: hit, name: hit.name, description: hit.description }
  }
  return { group: '', item: null, name: '后台管理', description: '' }
}
