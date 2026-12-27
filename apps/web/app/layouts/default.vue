<template>
  <div class="min-h-screen bg-background">
    <AppSidebar :open="navOpen" :collapsed="collapsed" @close="navOpen = false" />
    <div :class="cn('flex min-h-screen flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-[60px]' : 'lg:pl-[248px]')">
      <AppTopbar :title="title" :collapsed="collapsed" @toggle="navOpen = true" @collapse="toggleCollapse" />

      <main class="w-full flex-1 px-4 pb-24 pt-5 sm:px-6 sm:pt-7 lg:px-8 2xl:mx-auto 2xl:max-w-[1720px]">
        <slot />
      </main>

      <footer class="flex w-full flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-4 text-[11px] text-muted-foreground sm:px-6 lg:px-8 2xl:mx-auto 2xl:max-w-[1720px]">
        <span>{{ brandName }} 内容工作室</span>
        <span>我的 Agent 推进到待发布，发布由你确认</span>
      </footer>
    </div>

    <!-- 命令面板（⌘⇧P）+ Agent dock：入口收敛到同一 Agent 面 -->
    <CommandPaletteProvider />

    <!-- 只留回顶：浮动副驾按钮、公告喇叭、helper 死弹窗已删 -->
    <Transition enter-active-class="transition duration-150" enter-from-class="translate-y-1 opacity-0">
      <button
        v-if="showTop"
        type="button"
        class="fixed bottom-4 right-4 z-40 grid h-9 w-9 place-items-center rounded-full border border-border bg-card text-muted-foreground shadow-sm hover:text-foreground sm:bottom-6 sm:right-6"
        aria-label="回到顶部"
        @click="scrollTop"
      >
        <ArrowUp class="h-4 w-4" />
      </button>
    </Transition>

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
import { ArrowUp } from 'lucide-vue-next';
import { cn } from '~/lib/utils';

const brandName = useAppConfig().brand.name;
const route = useRoute();
const api = useApi();
const workspace = useWorkspace();
const toasts = useToast();
const navOpen = ref(false);
const showTop = ref(false);

const COLLAPSE_KEY = 'metadream-sidebar-collapsed';
const collapsed = ref(false);
const toggleCollapse = () => {
  collapsed.value = !collapsed.value;
  try {
    localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0');
  } catch { /* noop */ }
};

const STAGE_MAP: Record<string, string> = {
  '/agent': '我的 Agent',
  '/inbox': '收件箱',
  '/today': '内容线',
  '/sources': '选题',
  '/writing': '成稿',
  '/library': '成稿',
  '/cover': '视频封面',
  '/repurpose': '一稿多吃',
  '/publish': '复盘',
  '/tasks': '任务',
  '/records': '生成记录',
  '/billing': '会员与积分',
  '/orders': '我的订单',
  '/referral': '邀请奖励',
  '/settings': '工作台设置',
  '/help': '帮助与产品手册',
  '/styles': 'IP 风格',
  '/production': '成片',
  '/plugins': '插件中心',
  '/skills': '技能中心',
  '/distribute': '发布',
};
const title = computed(() => STAGE_MAP[route.path] ?? '我的 Agent');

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
  try {
    collapsed.value = localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch { /* noop */ }
  window.addEventListener('scroll', onScroll, { passive: true });

  try {
    await loadSession();
  } catch { /* noop */ }
  try {
    useBilling().value = await api.get(`/billing?workspace_id=${encodeURIComponent(workspace.value?.id ?? '')}`);
  } catch { /* noop */ }
  try {
    await loadWorkspaceSettings();
  } catch { /* noop */ }
});

watch(() => workspace.value?.id, async (id, prev) => {
  if (!id || id === prev) return;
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
