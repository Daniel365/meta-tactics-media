<script setup lang="ts">
import {
  Activity, Blocks, BookOpen, BookOpenText, Boxes, ChevronDown, Circle, Cpu, CreditCard, Gift, HardDrive, KeyRound, LayoutDashboard, ListTodo,
  LogOut, Megaphone, Menu, Mic, Package, PanelLeftClose, PanelLeftOpen, Receipt,
  Plug, ScanFace, ScrollText, Search, Settings2, Share2, ShieldAlert, ShieldCheck, Sparkles, Tags, Ticket, UserCog, Users, Wrench, X,
} from 'lucide-vue-next'
import { navContext, navFromMenus, navFromPermissions } from '~/utils/nav'
import { toPaged } from '~/utils/format'

const route = useRoute()
const auth = useAuth()
const api = useAdminApi()
const { confirm } = useConfirm()

const ICONS: Record<string, any> = {
  LayoutDashboard, Users, UserCog, Package, Gift, Tags, Receipt, BookOpen, Share2,
  CreditCard, Ticket, Megaphone, Boxes, ShieldCheck, Settings2, ScrollText, Circle,
  Cpu, Sparkles, Wrench, Blocks, Plug, ListTodo, Mic, ShieldAlert, BookOpenText, HardDrive, Activity, ScanFace,
}

/** 侧边栏：优先 auth/me 的 menus（visible 且 type=menu/directory），为空时按 permissions 兜底 */
const navGroups = computed(
  () => navFromMenus(auth.menus.value, auth.permissions.value) ?? navFromPermissions(auth.permissions.value),
)
const ctx = computed(() => navContext(navGroups.value, route.path))

const ROLE_LABELS: Record<string, string> = {
  super_admin: '超级管理员', operator: '运营', finance: '财务',
}
const roleLabel = computed(
  () => ROLE_LABELS[auth.admin.value?.role_code ?? ''] ?? auth.admin.value?.role_code ?? '',
)
const adminInitial = computed(() => (auth.admin.value?.username ?? '管').slice(0, 1).toUpperCase())

/* ---- 折叠（仅桌面图标栏，localStorage 记忆；移动端抽屉始终展开） ---- */
const COLLAPSE_KEY = 'metadream-admin-sidebar-collapsed'
const collapsed = ref(false)
function toggleCollapsed() {
  collapsed.value = !collapsed.value
  try { localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0') } catch { /* 隐私模式忽略 */ }
}

/* ---- 移动端抽屉 ---- */
const mobileOpen = ref(false)
watch(() => route.path, () => { mobileOpen.value = false })
watch(mobileOpen, (open) => {
  if (import.meta.client) document.body.style.overflow = open ? 'hidden' : ''
})

/* ---- 待办徽标：只接真实计数，拿不到就不显示（不假装） ----
 * /user-assets ← GET /user-assets?status=pending&page=1&page_size=1 的 total（待审核资产）
 * /referral    ← GET /referral/settlements 中 status∈pending/draft/created 的批次数（待审核结算）
 * /risk-alerts ← GET /risk/alerts?status=pending&page=1&page_size=1 的 total（未处理风控告警）
 * 仅当该页在当前角色菜单里才请求；失败/无权限静默隐藏。 */
interface TodoBadge { count: number; label: string }
const badges = ref<Record<string, TodoBadge>>({})
async function fetchBadges() {
  const paths = new Set(navGroups.value.flatMap((g) => g.items.map((i) => i.path)))
  const next: Record<string, TodoBadge> = {}
  const jobs: Promise<void>[] = []
  if (paths.has('/user-assets')) {
    jobs.push((async () => {
      try {
        const data = await api.get('/user-assets?status=pending&page=1&page_size=1', { silent: true })
        const total = toPaged(data, 1, 1).total
        if (total > 0) next['/user-assets'] = { count: total, label: `${total} 个资产待审核` }
      } catch { /* 无权限/接口未上线：不显示 */ }
    })())
  }
  if (paths.has('/referral')) {
    jobs.push((async () => {
      try {
        const items = toPaged(await api.get('/referral/settlements', { silent: true })).items
        const n = items.filter((s: any) => ['pending', 'draft', 'created'].includes(String(s.status))).length
        if (n > 0) next['/referral'] = { count: n, label: `${n} 个结算批次待审核` }
      } catch { /* 同上 */ }
    })())
  }
  if (paths.has('/risk-alerts')) {
    jobs.push((async () => {
      try {
        const data = await api.get('/risk/alerts?status=pending&page=1&page_size=1', { silent: true })
        const total = toPaged(data, 1, 1).total
        if (total > 0) next['/risk-alerts'] = { count: total, label: `${total} 条风控告警待处理` }
      } catch { /* 无权限/接口未上线：不显示 */ }
    })())
  }
  await Promise.all(jobs)
  badges.value = next
}
watch(() => route.path, () => { void fetchBadges() })

/* ---- 全局搜索：跳转式（无全局搜索接口）——选范围、输关键词，跳列表页带 ?q= 查询 ---- */
const SEARCH_TARGETS = [
  { path: '/users', label: '用户', placeholder: '搜用户：邮箱 / 昵称 / ID' },
  { path: '/orders', label: '订单', placeholder: '搜订单：订单号 / 用户' },
  { path: '/coupons', label: '兑换码', placeholder: '搜兑换码：码值' },
]
const searchTarget = ref('/users')
const searchKeyword = ref('')
const searchOptions = SEARCH_TARGETS.map((t) => ({ value: t.path, label: t.label }))
/* Input 组件实例：⌘K 时聚焦其根元素（或内部 input） */
const searchInput = ref<any>(null)
function focusSearch() {
  // 全能输入框根节点是 wrapper div，聚焦走组件暴露的 focus()
  if (typeof searchInput.value?.focus === 'function') { searchInput.value.focus(); return }
  const root = searchInput.value?.$el ?? searchInput.value
  root?.querySelector?.('input')?.focus()
}
const mobileSearchOpen = ref(false)
const searchPlaceholder = computed(
  () => SEARCH_TARGETS.find((t) => t.path === searchTarget.value)?.placeholder ?? '搜索',
)
async function submitSearch() {
  const q = searchKeyword.value.trim()
  mobileSearchOpen.value = false
  await navigateTo({ path: searchTarget.value, query: q ? { q } : undefined })
}

/* ---- 环境标识：按 hostname 判断，不写死 ---- */
const envLabel = ref('')
const envIsLocal = ref(true)
function detectEnv() {
  const h = window.location.hostname
  envIsLocal.value = h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
    || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h)
  envLabel.value = envIsLocal.value ? '本地开发' : '线上环境'
}

/* ---- 管理员菜单：DropdownMenu 组件自带开关/外部点击/Esc ---- */
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') mobileOpen.value = false
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    focusSearch()
  }
}
onMounted(() => {
  try { collapsed.value = localStorage.getItem(COLLAPSE_KEY) === '1' } catch { /* 忽略 */ }
  detectEnv()
  void fetchBadges()
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  document.body.style.overflow = ''
})

async function onLogout() {
  const ok = await confirm({ title: '退出登录？', desc: '将清除管理员会话，需要重新登录。', confirmText: '退出' })
  if (ok) await auth.logout()
}
</script>

<template>
  <TooltipProvider>
  <div class="flex min-h-screen">
    <!-- 移动端遮罩 -->
    <div v-if="mobileOpen" class="fixed inset-0 z-30 bg-[oklch(0.3_0.03_55/0.42)] lg:hidden" @click="mobileOpen = false" />

    <!-- 侧边栏 -->
    <aside
      class="fixed inset-y-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-line-subtle glass-chrome transition-[transform,width] duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0"
      :class="[mobileOpen ? 'translate-x-0' : '-translate-x-full', collapsed ? 'lg:w-[4.25rem]' : 'lg:w-64']"
    >
      <!-- 品牌区 -->
      <div
        class="flex h-14 shrink-0 items-center gap-3 px-4"
        :class="collapsed ? 'lg:justify-center lg:px-0' : ''"
      >
        <span class="grid size-9 shrink-0 place-items-center rounded-md bg-brand text-[15px] font-semibold text-brand-foreground">元</span>
        <div class="min-w-0 flex-1" :class="collapsed ? 'lg:hidden' : ''">
          <p class="truncate text-[15px] font-semibold leading-tight text-ink">元弈梦媒后台</p>
          <p class="truncate text-[12px] leading-tight text-ink-tertiary">MetaDream Admin</p>
        </div>
        <Button
          variant="ghost" size="icon" class="size-9 text-ink-secondary lg:hidden"
          aria-label="关闭菜单"
          @click="mobileOpen = false"
        >
          <X class="size-5" />
        </Button>
      </div>
      <Separator />

      <!-- 菜单：五组，分组标题克制（无大写 mono 眉题），单色图标，菜单 14px -->
      <nav class="nav-scroll flex-1 overflow-y-auto px-3 py-3" aria-label="后台菜单">
        <div v-for="(group, gi) in navGroups" :key="group.name" class="mb-5 last:mb-1">
          <p
            class="px-2.5 pb-1.5 text-[12px] font-medium text-ink-tertiary"
            :class="collapsed ? 'lg:hidden' : ''"
          >
            {{ group.name }}
          </p>
          <Separator
            v-if="collapsed && gi > 0"
            class="mx-2 mb-2 hidden w-auto lg:block"
            aria-hidden="true"
          />
          <NuxtLink
            v-for="item in group.items"
            :key="item.path"
            :to="item.path"
            :title="badges[item.path] ? `${item.name} · ${badges[item.path].label}` : item.name"
            :aria-current="route.path === item.path ? 'page' : undefined"
            class="type-menu relative flex items-center gap-2.5 rounded-md px-2.5 py-2 transition-colors"
            :class="[
              route.path === item.path
                ? 'bg-brand-soft font-semibold text-brand-strong'
                : 'font-normal text-ink-secondary hover:bg-muted hover:text-ink',
              collapsed ? 'lg:justify-center lg:px-0' : '',
            ]"
          >
            <span
              v-if="route.path === item.path"
              class="absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-brand"
              aria-hidden="true"
            />
            <component :is="ICONS[item.icon] ?? Circle" class="size-4 shrink-0" :stroke-width="1.8" />
            <span class="min-w-0 flex-1 truncate" :class="collapsed ? 'lg:hidden' : ''">{{ item.name }}</span>
            <Badge
              v-if="badges[item.path]"
              variant="warning"
              class="type-numeric ml-auto shrink-0 px-1.5 py-px text-[12px] font-semibold leading-4"
              :class="collapsed ? 'lg:hidden' : ''"
            >{{ badges[item.path].count > 99 ? '99+' : badges[item.path].count }}</Badge>
            <span
              v-if="badges[item.path] && collapsed"
              class="absolute right-2 top-1.5 hidden size-2 rounded-full bg-warn lg:block"
              aria-hidden="true"
            />
          </NuxtLink>
        </div>
        <p v-if="!navGroups.length" class="px-2.5 py-4 text-[13px] leading-relaxed text-ink-tertiary">
          当前角色暂无可访问菜单，请联系超级管理员授权。
        </p>
      </nav>

      <!-- 底部：管理员信息 + 退出 -->
      <Separator />
      <div class="px-3 py-3">
        <div class="flex items-center gap-2.5 px-1" :class="collapsed ? 'lg:flex-col lg:gap-2 lg:px-0' : ''">
          <Avatar
            class="size-8 shrink-0"
            :title="`${auth.admin.value?.username ?? ''} · ${roleLabel}`"
          >
            <AvatarFallback class="bg-secondary text-[13px] font-semibold text-ink-secondary">{{ adminInitial }}</AvatarFallback>
          </Avatar>
          <div class="min-w-0 flex-1" :class="collapsed ? 'lg:hidden' : ''">
            <p class="truncate text-[13px] font-medium leading-tight text-ink">{{ auth.admin.value?.username ?? '—' }}</p>
            <p class="truncate text-[12px] leading-tight text-ink-tertiary">{{ roleLabel }}</p>
          </div>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost" size="icon" class="size-8 shrink-0 text-ink-secondary hover:text-ink"
                aria-label="退出登录"
                @click="onLogout"
              >
                <LogOut class="size-[18px]" :stroke-width="1.8" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>退出登录</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </aside>

    <!-- 主区域 -->
    <div class="flex min-w-0 flex-1 flex-col">
      <header class="glass-topbar sticky top-0 z-20">
        <div class="flex h-14 items-center gap-2 px-3 sm:gap-3 sm:px-4 xl:px-5">
          <Button
            variant="ghost" size="icon" class="size-9 text-ink-secondary lg:hidden"
            aria-label="打开菜单"
            @click="mobileOpen = true"
          >
            <Menu class="size-5" />
          </Button>
          <Tooltip>
            <TooltipTrigger as-child>
              <Button
                variant="ghost" size="icon"
                class="hidden size-9 text-ink-secondary hover:text-ink lg:inline-flex"
                :aria-label="collapsed ? '展开菜单' : '折叠菜单'"
                @click="toggleCollapsed"
              >
                <PanelLeftOpen v-if="collapsed" class="size-5" :stroke-width="1.8" />
                <PanelLeftClose v-else class="size-5" :stroke-width="1.8" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{{ collapsed ? '展开菜单' : '折叠菜单' }}</TooltipContent>
          </Tooltip>

          <!-- 面包屑 + 页标题  -->
          <div class="min-w-0 flex-1">
            <Breadcrumb v-if="ctx.group">
              <BreadcrumbList class="flex-nowrap gap-1 text-[12px] leading-tight text-ink-tertiary sm:gap-1">
                <BreadcrumbItem class="truncate">{{ ctx.group }}</BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem class="truncate">
                  <BreadcrumbPage class="truncate text-ink-tertiary">{{ ctx.name }}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <!-- 全局搜索（跳转式：到对应列表页带 ?q= 查询，无全局搜索接口） -->
          <form
            class="hidden shrink-0 items-center gap-2 md:flex"
            title="跳转式搜索：到对应列表页按关键词查询"
            @submit.prevent="submitSearch"
          >
            <Select
              v-model="searchTarget" :options="searchOptions"
              class="w-24 text-[13px] text-ink-secondary" aria-label="搜索范围"
            />
            <SearchBox
              ref="searchInput"
              v-model="searchKeyword"
              :placeholder="searchPlaceholder"
              class="w-44 text-[13px] lg:w-52"
              clearable
              aria-label="全局搜索关键词"
            />
            <Tooltip>
              <TooltipTrigger as-child>
                <Button
                  type="submit" variant="ghost" size="icon"
                  class="size-9 shrink-0 text-ink-secondary hover:text-ink"
                  aria-label="搜索"
                >
                  <Search class="size-4" :stroke-width="1.8" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>搜索（⌘K 聚焦）</TooltipContent>
            </Tooltip>
          </form>
          <Button
            variant="ghost" size="icon" class="size-9 text-ink-secondary md:hidden"
            aria-label="打开搜索"
            @click="mobileSearchOpen = !mobileSearchOpen"
          >
            <Search class="size-5" :stroke-width="1.8" />
          </Button>

          <!-- 环境标识 -->
          <Badge
            v-if="envLabel"
            :variant="envIsLocal ? 'maintenance' : 'success'"
            class="hidden shrink-0 gap-1.5 px-2.5 py-1 text-[12px] font-medium sm:inline-flex"
          >
            <span class="size-1.5 rounded-full" :class="envIsLocal ? 'bg-maintenance' : 'bg-success'" aria-hidden="true" />
            {{ envLabel }}
          </Badge>

          <RealtimeBell />

          <!-- 管理员菜单 -->
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="ghost"
                class="h-auto shrink-0 gap-1.5 px-1.5 py-1"
                aria-label="管理员菜单"
              >
                <Avatar class="size-8">
                  <AvatarFallback class="bg-secondary text-[13px] font-semibold text-ink-secondary">{{ adminInitial }}</AvatarFallback>
                </Avatar>
                <span class="hidden text-left xl:block">
                  <span class="block max-w-28 truncate text-[13px] font-medium leading-tight text-ink">
                    {{ auth.admin.value?.username ?? '—' }}
                  </span>
                  <span class="block text-[12px] leading-tight text-ink-tertiary">{{ roleLabel }}</span>
                </span>
                <ChevronDown class="size-4 text-ink-tertiary" :stroke-width="1.8" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-52">
              <DropdownMenuLabel class="font-normal">
                <p class="truncate text-[13px] font-medium text-ink">{{ auth.admin.value?.username ?? '—' }}</p>
                <p class="text-[12px] text-ink-tertiary">{{ roleLabel }} · 与前台邮箱账号为两套独立体系</p>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="navigateTo('/change-password')">
                <KeyRound class="size-4" :stroke-width="1.8" />修改密码
              </DropdownMenuItem>
              <DropdownMenuItem @select="onLogout">
                <LogOut class="size-4" :stroke-width="1.8" />退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <!-- 移动端搜索行 -->
        <Separator v-if="mobileSearchOpen" class="md:hidden" />
        <form
          v-if="mobileSearchOpen"
          class="flex items-center gap-2 px-4 py-2.5 md:hidden"
          @submit.prevent="submitSearch"
        >
          <Select
            v-model="searchTarget" :options="searchOptions"
            class="w-24 shrink-0 text-[13px] text-ink-secondary" aria-label="搜索范围"
          />
          <SearchBox
            v-model="searchKeyword"
            :placeholder="searchPlaceholder"
            class="min-w-0 flex-1 text-[14px]"
            clearable
            aria-label="全局搜索关键词"
          />
          <Button type="submit" size="sm">搜索</Button>
        </form>
        <Separator />
      </header>

      <main class="w-full min-w-0 flex-1 p-3 sm:p-4 xl:px-5">
        <slot />
      </main>
    </div>
  </div>
  </TooltipProvider>
</template>
