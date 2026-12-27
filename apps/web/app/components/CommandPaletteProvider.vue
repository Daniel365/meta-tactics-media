<template>
  <CopilotPanel />
</template>

<script setup lang="ts">
/**
 * 命令面板宿主组件：主代理在 layouts/default.vue 或 app.vue 挂载一行
 * `<CommandPaletteProvider />` 即可。组件自身完成：
 *  1. 注入跨平台 CommandBridge 真实实现（注册表顶层不碰 useRouter/useState）；
 *  2. 注册 / 卸载全局键盘监听；
 *  3. 渲染 Teleport 到 body 的 CommandPalette。
 *
 * 侧栏折叠采用自定义事件 'metadream:toggle-sidebar' 广播，并同步写入
 * 'metadream-sidebar-collapsed' localStorage；主代理可在 default.vue 的
 * onMounted 里加 window.addEventListener('metadream:toggle-sidebar', toggleCollapse)
 * 实现 UI 同步，不挂载也不会报错。
 */
import CopilotPanel from './copilot/CopilotPanel.vue';
import { setCommandBridge } from '~/composables/useCommands';
import { useCommandPalette } from '~/composables/useCommandPalette';
import { openCopilot } from '~/composables/useCopilot';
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
  openAssistant: () => openCopilot('chat'),
  toggleSidebar: () => {
    if (typeof window === 'undefined') return;
    let next = false;
    try {
      next = localStorage.getItem(COLLAPSE_KEY) !== '1';
      localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch {
      /* noop */
    }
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
    try {
      return stageEnabled(key);
    } catch {
      return true;
    }
  },
});

const removeKeys = ref<(() => void) | null>(null);

onMounted(() => {
  removeKeys.value = palette.installGlobalKeys();
});

onBeforeUnmount(() => {
  removeKeys.value?.();
});
</script>
