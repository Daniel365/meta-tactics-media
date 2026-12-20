<template>
  <aside
    :class="
      cn(
        'fixed inset-y-0 left-0 z-50 flex flex-col border-r border-border bg-side transition-[width,transform] duration-200 lg:translate-x-0',
        collapsed ? 'w-[60px]' : 'w-[248px]',
        open ? 'translate-x-0 shadow-2xl' : '-translate-x-full',
      )
    "
    aria-label="主导航"
  >
    <!-- 品牌 -->
    <div :class="cn('flex h-14 shrink-0 items-center border-b border-border', collapsed ? 'justify-center px-0' : 'gap-2 px-3')">
      <NuxtLink to="/today" class="flex min-w-0 items-center gap-2.5" @click="close">
        <span class="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] bg-primary font-serif text-[15px] font-bold text-primary-foreground">{{ brandName.charAt(0) }}</span>
        <span v-if="!collapsed" class="truncate font-serif text-[15px] font-bold tracking-tight">{{ brandName }}</span>
      </NuxtLink>
      <button
        v-if="!collapsed"
        type="button"
        class="ml-auto rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground lg:hidden"
        aria-label="关闭导航"
        @click="close"
      >✕</button>
    </div>

    <!-- 工作台切换：一套工作台 = 一套工具台 -->
    <div :class="cn('shrink-0 border-b border-border', collapsed ? 'px-1.5 py-2' : 'px-3 py-2.5')">
      <AppWorkspaceSwitcher :collapsed="collapsed" />
    </div>

    <!-- 导航：数据驱动，菜单树单一真源在 ~/lib/nav-config.ts -->
    <nav class="flex-1 overflow-y-auto overflow-x-hidden px-1.5 py-2.5 scrollbar-none" aria-label="主导航">
      <!-- 置顶独立入口：今天从哪开始（首页总览），始终排在所有分组之上 -->
      <button
        v-for="item in pinnedNav"
        :key="item.key"
        type="button"
        :title="collapsed ? item.label : undefined"
        :class="navClass(item)"
        :aria-current="isActive(item) ? 'page' : undefined"
        @click="go(item)"
      >
        <component
          v-if="navIcon(item.icon)"
          :is="navIcon(item.icon)!"
          class="h-4 w-4 shrink-0"
          :class="isActive(item) ? 'opacity-100' : 'opacity-65'"
          :style="!collapsed && item.icon === 'star' ? { transform: 'translateY(-1.5px)' } : undefined"
        />
        <span v-if="!collapsed" class="truncate">{{ item.label }}</span>
      </button>
      <template v-for="group in navSections" :key="group.key">
        <!-- 组标题：点标题折叠 / 展开；收起态没有组标题，折叠状态不可见也不可操作 -->
        <button
          v-if="!collapsed"
          type="button"
          class="mt-4 flex w-full items-center gap-1 rounded px-2 pb-1 text-left font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground transition-colors first:mt-0 hover:text-foreground"
          :aria-expanded="nav.isOpen(group.key)"
          :aria-controls="`nav-group-${group.key}`"
          @click="nav.toggle(group.key)"
        >
          <span class="truncate">{{ group.label }}</span>
          <ChevronDown
            class="ml-auto h-3 w-3 shrink-0 transition-transform"
            :class="!nav.isOpen(group.key) && '-rotate-90'"
          />
        </button>
        <div v-else class="my-2 border-t border-border" />

        <ul v-show="collapsed || nav.isOpen(group.key)" :id="`nav-group-${group.key}`" class="grid gap-0.5">
          <li v-for="item in visibleChildren(group)" :key="item.key">
            <button
              type="button"
              :title="collapsed ? (item.index ? `${item.index} ${item.label}` : item.label) : undefined"
              :class="navClass(item)"
              :aria-current="isActive(item) ? 'page' : undefined"
              @click="go(item)"
            >
              <span
                v-if="item.index"
                class="grid h-6 w-6 shrink-0 place-items-center rounded-md font-mono text-[10.5px] font-semibold"
                :class="isActive(item) ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'"
              >{{ item.index }}</span>
              <!-- 图标查白名单，未命中不渲染（不留空白占位） -->
              <component
                v-else-if="navIcon(item.icon)"
                :is="navIcon(item.icon)!"
                class="h-4 w-4 shrink-0"
                :class="isActive(item) ? 'opacity-100' : 'opacity-65'"
              />
              <span v-if="!collapsed" class="truncate">{{ item.label }}</span>
              <span
                v-if="!collapsed && badgeText(item)"
                class="ml-auto rounded-full border border-border px-1.5 py-0.5 text-[9px] text-muted-foreground"
              >{{ badgeText(item) }}</span>
            </button>
          </li>
        </ul>
      </template>
    </nav>

    <!-- 账户：触发器一行 + 一层浮层卡片（参考 gxai 侧栏账户区） -->
    <div ref="accountRef" class="relative shrink-0 border-t border-border p-1.5">
      <button
        v-if="!collapsed"
        type="button"
        class="flex w-full min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-secondary"
        :class="menuOpen && 'bg-secondary/70'"
        :aria-expanded="menuOpen"
        aria-haspopup="menu"
        @click="menuOpen = !menuOpen"
      >
        <span class="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-full bg-primary/10 text-[11.5px] font-semibold text-primary">
          <img v-if="me?.avatar" :src="me.avatar" alt="" class="h-full w-full object-cover" />
          <template v-else>{{ initial }}</template>
        </span>
        <span class="min-w-0 flex-1">
          <strong class="block truncate text-[12.5px] font-semibold leading-tight">{{ me?.name ?? '微信用户' }}</strong>
          <small class="block truncate text-[10.5px] leading-tight text-muted-foreground">{{ me?.email ?? '—' }}</small>
        </span>
        <ChevronsUpDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform" :class="menuOpen && 'rotate-180'" />
      </button>
      <div v-else class="grid justify-items-center">
        <button
          type="button"
          class="grid h-8 w-8 place-items-center overflow-hidden rounded-full bg-primary/10 text-[11.5px] font-semibold text-primary hover:bg-primary/15"
          :title="me?.email ?? '账户'"
          :aria-expanded="menuOpen"
          aria-haspopup="menu"
          @click="menuOpen = !menuOpen"
        >
          <img v-if="me?.avatar" :src="me.avatar" alt="" class="h-full w-full object-cover" />
          <template v-else>{{ initial }}</template>
        </button>
      </div>

      <Transition
        enter-active-class="transition duration-150 ease-out"
        enter-from-class="translate-y-1 opacity-0"
        leave-active-class="transition duration-100 ease-in"
        leave-to-class="translate-y-1 opacity-0"
      >
        <div
          v-if="menuOpen"
          role="menu"
          :class="cn(
            'absolute z-[60] w-[210px] rounded-[10px] border border-border bg-popover p-1.5 shadow-[0_14px_40px_-12px_rgba(0,0,0,0.22)]',
            collapsed ? 'bottom-1.5 left-[54px]' : 'bottom-full left-1.5 mb-1',
          )"
        >
          <!-- 身份块：无 hover，只读展示 -->
          <div class="grid gap-0.5 px-2.5 py-2">
            <strong class="text-[13px] font-semibold leading-snug">{{ me?.name ?? '微信用户' }}</strong>
            <small class="break-all text-[11px] leading-snug text-muted-foreground">{{ me?.email ?? '—' }}</small>
          </div>
          <div class="-mx-1.5 my-1 border-t border-border" />

          <button
            v-for="a in menuActions"
            :key="a.label"
            type="button"
            role="menuitem"
            class="flex w-full items-center rounded-md px-2.5 py-2 text-left text-[13px] text-foreground/85 transition-colors hover:bg-secondary hover:text-foreground"
            @click="runMenuAction(a)"
          >
            {{ a.label }}
          </button>

          <div class="-mx-1.5 my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center rounded-md px-2.5 py-2 text-left text-[13px] text-destructive transition-colors hover:bg-destructive/10"
            @click="runLogout"
          >
            退出登录
          </button>
        </div>
      </Transition>
    </div>
  </aside>

  <AppAccountDialog v-model="accountOpen" :mode="accountMode" @switch="accountMode = $event" @logout="onDialogLogout" />
  <PluginCenterDrawer />

  <Transition enter-active-class="transition-opacity" enter-from-class="opacity-0" leave-active-class="transition-opacity" leave-to-class="opacity-0">
    <div v-if="open" class="fixed inset-0 z-40 bg-black/45 lg:hidden" @click="close" />
  </Transition>
</template>

<script setup lang="ts">
import { ChevronDown, ChevronsUpDown } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { NAV_TREE, navNodeMatches, type NavNode } from '~/lib/nav-config';
import { navIcon } from '~/lib/nav-icons';
import { useNavState } from '~/composables/useNavState';

defineProps<{ open?: boolean; collapsed?: boolean }>();
const emit = defineEmits<{ close: [] }>();

const brandName = useAppConfig().brand.name;
const route = useRoute();
const me = useMe();
const workspace = useWorkspace();
const api = useApi();
const menuOpen = ref(false);
const accountRef = ref<HTMLElement | null>(null);
const workspaces = useWorkspaces();
const settingsCache = useWorkspaceSettings();

const close = () => emit('close');

const initial = computed(() => String(me.value?.name ?? '微').slice(0, 1) || '微');

/** 当前工作台的阶段开关：关掉的阶段直接不出现，而不是灰着占位 */
const stageOn = (key: string) => {
  const s = settingsCache.value[workspace.value?.id ?? ''];
  if (!s) return true;
  const v = s.stages?.[key];
  return v === undefined ? true : Boolean(v);
};

/**
 * 导航树：只渲染 NavNode.children（有组的节点）与 NavNode.path（帮助这类单行入口）。
 * 折叠状态存 localStorage，收起态没有组标题，折叠不可见也不可操作，所以忽略它全部展开。
 */
const nav = useNavState();
onMounted(() => nav.load());

/** 置顶独立入口：今天从哪开始（首页总览），始终排在所有分组之上 */
const pinnedNav = computed(() => NAV_TREE.filter((n) => n.pinned));
/** 创作流程已提升为顶栏常驻居中条，侧栏不再重复一条「创作流程」菜单 */
const navSections = computed(() => NAV_TREE.filter((n) => n.children?.length && n.key !== 'flow' && !n.pinned));
const navFooter = computed(() => NAV_TREE.filter((n) => n.path && !n.children?.length && !n.pinned));

/** 阶段开关过滤：关掉的阶段整条不出现 */
const visibleChildren = (group: NavNode) => (group.children ?? []).filter((item) => !item.stage || stageOn(item.stage));

const isActive = (item: NavNode) => navNodeMatches(item, route.path);

/** 插件中心统一收敛：插件入口只在 Drawer 内按 section 分组展示，侧栏恒定一个入口，插件数量与菜单项解耦 */
const pluginCenter = usePluginCenter();
const pluginEntryCount = ref(0);
watch(
  () => pluginCenter.groupedSlots.value.reduce((n, g) => n + g.slots.length, 0),
  (n) => (pluginEntryCount.value = n),
  { immediate: true },
);
const badgeText = (item: NavNode) => (item.badge === 'pluginCount' && pluginEntryCount.value > 0 ? String(pluginEntryCount.value) : '');
const actions: Record<string, () => unknown> = {
  pluginCenter: () => pluginCenter.openDrawer(undefined, 'entries'),
};
const accountOpen = ref(false);
const accountMode = ref<'profile' | 'wechat'>('profile');
const openAccount = (mode: 'profile' | 'wechat' = 'profile') => {
  menuOpen.value = false;
  accountMode.value = mode;
  accountOpen.value = true;
};
const logout = async () => {
  try { await api.post('/auth/logout'); } catch { /* 本地态照样清 */ }
  useMe().value = null;
  useWorkspace().value = null;
  useWorkspaces().value = [];
  try { localStorage.removeItem('metadream-workspace'); } catch { /* noop */ }
  notify('已退出登录');
  await navigateTo('/login', { replace: true });
};
/** 用户明确不要「空间设置」：菜单只有账户信息 / 绑定微信 / 帮助与产品手册 */
const menuActions = [
  { label: '账户信息', run: () => openAccount('profile') },
  { label: '绑定微信', run: () => openAccount('wechat') },
  { label: '帮助与产品手册', run: () => navigateTo('/help') },
];
const runMenuAction = (a: { run: () => unknown }) => {
  menuOpen.value = false;
  void a.run();
};
const runLogout = () => {
  menuOpen.value = false;
  void logout();
};
const onDialogLogout = () => {
  accountOpen.value = false;
  void logout();
};

/** 点外部关闭：监听 document，注意在卸载时解绑 */
const onDocPointerDown = (e: MouseEvent) => {
  if (!menuOpen.value) return;
  const el = accountRef.value;
  if (el && e.target instanceof Node && !el.contains(e.target)) menuOpen.value = false;
};
onMounted(() => document.addEventListener('mousedown', onDocPointerDown));
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocPointerDown));
watch(() => route.path, () => { menuOpen.value = false; });

const navClass = (item: NavNode) =>
  cn(
    'group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors',
    isActive(item) ? 'bg-secondary font-semibold text-foreground' : 'text-foreground/80 hover:bg-secondary/70 hover:text-foreground',
  );

const go = (item: NavNode) => {
  close();
  if (item.action) return actions[item.action]?.();
  if (item.path) void navigateTo(item.path);
};

onMounted(async () => {
  void loadPluginSlots();
  try {
    if (!workspaces.value.length) workspaces.value = await api.get('/workspaces');
    if (!workspace.value && workspaces.value.length) workspace.value = workspaces.value[0];
  } catch {
    workspaces.value = [];
  }
});
</script>
