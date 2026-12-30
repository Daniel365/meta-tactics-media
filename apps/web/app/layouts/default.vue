<template>
  <div class="min-h-screen bg-background">
    <AppSidebar :open="navOpen" :collapsed="collapsed" @close="navOpen = false" />
    <div :class="cn('flex min-h-screen flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-[60px]' : 'lg:pl-[248px]')">
      <AppTopbar :title="title" :collapsed="collapsed" @toggle="navOpen = true" @collapse="toggleCollapse" />

      <!-- 大屏不放中央 gutter：容器贴内容区弹性撑开，2560+ 超宽屏才收边 -->
      <main class="w-full flex-1 px-4 pb-20 pt-5 sm:px-6 sm:pt-7 lg:px-8 2xl:mx-auto 2xl:max-w-[1720px]">
        <slot />
      </main>

      <footer class="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-4 text-[11px] text-muted-foreground sm:px-6 lg:px-8 2xl:mx-auto 2xl:max-w-[1720px]">
        <span>{{ brandName }} 内容工作室</span>
        <span>本机存储 · 手工创作随时可用</span>
      </footer>
    </div>

    <!-- 全局命令面板（⌘/Ctrl+K） -->
    <CommandPaletteProvider />

    <!-- 浮动工具 -->
    <div class="fixed bottom-4 right-4 z-40 flex flex-col items-end gap-2 sm:bottom-6 sm:right-6">
      <Transition enter-active-class="transition duration-150" enter-from-class="translate-y-1 opacity-0">
        <button
          v-if="showTop"
          type="button"
          class="grid h-9 w-9 place-items-center rounded-full border border-border bg-card text-muted-foreground shadow-sm hover:text-foreground"
          aria-label="回到顶部"
          @click="scrollTop"
        >
          <ArrowUp class="h-4 w-4" />
        </button>
      </Transition>
      <button
        type="button"
        class="grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-primary shadow-lg transition-transform hover:scale-105"
        aria-label="打开 AI 助手"
        @click="openCopilot('chat')"
      >
        <Sparkles class="h-4.5 w-4.5" />
      </button>
      <button
        type="button"
        class="relative grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-[16px] shadow-lg transition-transform hover:scale-105"
        aria-label="打开系统公告"
        @click="announceOpen = true"
      >
        <Megaphone class="h-4.5 w-4.5" />
        <span v-if="announcements.length" class="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-card bg-success" />
      </button>
    </div>

    <Dialog v-model="announceOpen" title="系统公告">
      <ul v-if="announcements.length" class="grid gap-3">
        <li v-for="a in announcements" :key="a.id" class="grid gap-1 border-b border-border pb-3 last:border-0 last:pb-0">
          <strong class="text-[13.5px]">{{ a.title }}</strong>
          <small class="text-[12px] leading-relaxed text-muted-foreground">{{ a.body }}</small>
          <small class="font-mono text-[10.5px] text-muted-foreground">{{ (a.created_at ?? '').slice(0, 10) }}</small>
        </li>
      </ul>
      <p v-else class="text-[12.5px] text-muted-foreground">暂无公告。</p>
    </Dialog>

    <Dialog v-model="helperOpen" title="创作助手" description="不知道下一步做什么时，从这里直接跳过去。">
      <div class="grid gap-2">
        <button
          v-for="h in helpers"
          :key="h.to"
          type="button"
          class="flex items-start gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:bg-secondary"
          @click="goHelper(h.to)"
        >
          <component :is="h.icon" class="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <span class="grid gap-0.5">
            <strong class="text-[13px] font-semibold">{{ h.label }}</strong>
            <small class="text-[11.5px] leading-relaxed text-muted-foreground">{{ h.hint }}</small>
          </span>
        </button>
      </div>
      <template #footer>
        <span class="text-[11.5px] text-muted-foreground">还有问题？看「帮助与产品手册」里的常见问题。</span>
        <Button size="sm" @click="goHelper('/help')">打开手册</Button>
      </template>
    </Dialog>

    <!-- 全局提示：顶部居中，Teleport 到 body 且层级高于 Dialog(z-[120])/抽屉(z-[121])/媒体预览(z-[130])，弹窗内报错也能看见 -->
    <Teleport to="body">
      <div class="pointer-events-none fixed left-1/2 top-4 z-[200] grid w-[min(92vw,560px)] -translate-x-1/2 justify-items-center gap-2 sm:top-6">
        <TransitionGroup enter-active-class="transition duration-150" enter-from-class="-translate-y-1 opacity-0" leave-active-class="transition duration-150" leave-to-class="opacity-0">
          <div v-for="t in toasts" :key="t.id" class="max-w-full rounded-lg bg-foreground px-3.5 py-2 text-center text-[12.5px] font-medium leading-relaxed text-background shadow-xl">{{ t.text }}</div>
        </TransitionGroup>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ArrowUp, Compass, FileText, Images, Megaphone, PlusCircle, Sparkles } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { openCopilot } from '~/composables/useCopilot';

const brandName = useAppConfig().brand.name;
const route = useRoute();
const api = useApi();
const workspace = useWorkspace();
const me = useMe();
const toasts = useToast();
const navOpen = ref(false);
const announceOpen = ref(false);
const helperOpen = ref(false);
const helpers = [
  { label: '今天写什么', hint: '看跨平台热点与低粉爆款，挑一个选题直接开写。', to: '/sources', icon: Compass },
  { label: '继续上次的稿子', hint: '成稿里保留 30 天，接着改或定稿。', to: '/writing', icon: FileText },
  { label: '定稿做多端', hint: '把定稿变成公众号长文或小红书图文。', to: '/repurpose', icon: PlusCircle },
  { label: '做一张视频封面', hint: '从口播稿提炼标题，选人物与画幅出图。', to: '/cover', icon: Images },
];
const goHelper = (to: string) => {
  helperOpen.value = false;
  navigateTo(to);
};
const announcements = ref<any[]>([]);
const showTop = ref(false);

const LEGACY_COLLAPSE_KEY = 'metadream-sidebar-collapsed';
/** 侧栏每次进入默认展开；手动收起只在本次会话有效，不持久化 */
const collapsed = ref(false);
const toggleCollapse = () => {
  collapsed.value = !collapsed.value;
};

const STAGE_MAP: Record<string, string> = {
  '/today': '今天从哪开始',
  '/sources': '选题',
  '/insights': '热点分析',
  '/writing': '成稿',
  '/library': '成稿',
  '/cover': '视频封面',
  '/repurpose': '一稿多吃',
  '/publish': '复盘',
  '/tasks': '任务与成果',
  '/billing': '会员与积分',
  '/orders': '我的订单',
  '/referral': '邀请奖励',
  '/settings': '工作台设置',
  '/help': '帮助与产品手册',
  '/styles': 'IP 风格',
  '/production': '成片',
  '/plugins': '插件中心',
  '/knowledge': '知识库连接',
  '/skills': '技能中心',
  '/distribute': '发布',
};
const title = computed(() => STAGE_MAP[route.path] ?? '今天从哪开始');

const scrollTop = () => window.scrollTo({ top: 0, behavior: 'smooth' });
const onScroll = () => {
  showTop.value = window.scrollY > 420;
};

watch(() => route.path, () => {
  navOpen.value = false;
  window.scrollTo({ top: 0 });
});

const onSidebarToggle = (e: Event) => { collapsed.value = Boolean((e as CustomEvent).detail?.collapsed); };
onMounted(async () => {
  window.addEventListener('metadream:toggle-sidebar', onSidebarToggle);
  collapsed.value = false;
  try {
    localStorage.removeItem(LEGACY_COLLAPSE_KEY);
  } catch { /* noop */ }
  window.addEventListener('scroll', onScroll, { passive: true });

  try {
    // 用本地记住的工作台恢复，刷新后不会被踢回默认台
    await loadSession();
  } catch { /* noop */ }
  try {
    announcements.value = await api.get(`/workspaces/${workspace.value?.id ?? 'any'}/announcements`);
  } catch { announcements.value = []; }
  try {
    useBilling().value = await api.get(`/billing?workspace_id=${encodeURIComponent(workspace.value?.id ?? '')}`);
  } catch { /* noop */ }
  try {
    await loadWorkspaceSettings();
  } catch { /* noop */ }
});

// 切换工作台后：公告、积分、规则全部换一套，页面自己 watch workspace.id 重载数据
watch(() => workspace.value?.id, async (id, prev) => {
  if (!id || id === prev) return;
  try {
    announcements.value = await api.get(`/workspaces/${id}/announcements`);
  } catch { announcements.value = []; }
  try {
    useBilling().value = await api.get(`/billing?workspace_id=${encodeURIComponent(id)}`);
  } catch { /* noop */ }
  try {
    await loadWorkspaceSettings(id);
  } catch { /* noop */ }
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('metadream:toggle-sidebar', onSidebarToggle);
});
</script>
