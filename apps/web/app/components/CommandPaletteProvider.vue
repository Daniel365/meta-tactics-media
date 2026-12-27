<template>
  <CommandPalette />
  <AgentDock />
</template>

<script setup lang="ts">
/**
 * 全局入口宿主：命令面板（⌘⇧P，与 Agent 分开标题）+ Agent dock。
 * ⌘K / dock / 顶栏 / 侧栏全部打开同一「我的 Agent」面同一状态；
 * 旧 Copilot 弹窗与前端 tool loop 不再默认挂载（兼容代码保留）。
 */
import { setCommandBridge } from '~/composables/useCommands';
import { useCommandPalette } from '~/composables/useCommandPalette';
import { openAgent } from '~/composables/useAgentEntry';
import { useTheme } from '~/composables/useTheme';
import { stageEnabled } from '~/composables/useSession';

const route = useRoute();
const theme = useTheme();
const palette = useCommandPalette();
const COLLAPSE_KEY = 'metadream-sidebar-collapsed';

setCommandBridge({
  navigate: (to) => navigateTo(to),
  refresh: () => {
    if (typeof window !== 'undefined') window.location.reload();
  },
  newDraft: () => navigateTo('/writing'),
  startCollect: () => navigateTo('/sources?action=collect'),
  openImport: () => navigateTo('/library?action=import'),
  openPlugins: () => navigateTo('/plugins'),
  openAccount: () => navigateTo('/settings?tab=account'),
  openAssistant: () => openAgent('chat'),
  toggleSidebar: () => {
    if (typeof window === 'undefined') return;
    let next = false;
    try {
      next = localStorage.getItem(COLLAPSE_KEY) !== '1';
      localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch { /* noop */ }
    window.dispatchEvent(new CustomEvent('metadream:toggle-sidebar', { detail: { collapsed: next } }));
  },
  toggleTheme: () => theme.toggle(),
  copyUrl: async () => {
    if (typeof window === 'undefined') return;
    try {
      await navigator.clipboard.writeText(window.location.href);
      notify('已复制当前页链接');
    } catch {
      notify('复制失败，请手动复制地址栏链接');
    }
  },
  routePath: () => route.path,
  stageOn: (key: string) => {
    try { return stageEnabled(key); } catch { return true; }
  },
});

const removeKeys = ref<(() => void) | null>(null);
onMounted(() => { removeKeys.value = palette.installGlobalKeys(); });
onBeforeUnmount(() => { removeKeys.value?.(); });
</script>
