<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <CashierHost />
</template>

<script setup lang="ts">
import { useRealtimeStore } from '~/stores/realtime';
import { usePipelinesStore } from '~/stores/pipelines';
import { useAssistantChatStore } from '~/stores/assistant-chat';
const { init } = useTheme();
const palette = usePalette();
useHead({
  htmlAttrs: { lang: 'zh-CN' },
  bodyAttrs: { class: 'min-h-screen bg-background text-foreground antialiased' },
});

const workspace = useWorkspace();
watch(
  () => workspace.value?.theme,
  (t) => t && palette.apply(t),
);

// 实时连接随登录态启停：有 me 才连 /user，登出/被踢断开
const me = useMe();
const realtime = useRealtimeStore();
watch(
  () => me.value?.id,
  (id) => { if (id) realtime.start(); else realtime.stop(); },
  { immediate: true },
);
watch(
  () => workspace.value?.id,
  (id) => { if (id) realtime.switchWorkspace(id); },
);

// 全局多流水线 store 单例启停：任务登记/等待/完成缓存跨页存活，切页完成也能回填
const pipelines = usePipelinesStore();
const route = useRoute();
watch(
  () => [me.value?.id, workspace.value?.id] as const,
  ([meId, wsId]) => {
    if (meId && wsId) pipelines.start(String(wsId));
    else if (!meId) pipelines.reset();
  },
  { immediate: true },
);
// 对话式 AI 助手：消息与进行中的活跨页存活，刷新回来都在
const assistantChat = useAssistantChatStore();
watch(
  () => [me.value?.id, workspace.value?.id] as const,
  ([meId, wsId]) => {
    if (meId) assistantChat.start(String(wsId ?? ''));
    else assistantChat.reset();
  },
  { immediate: true },
);
watch(
  () => String(route.query.content ?? route.query.threadId ?? ''),
  (threadId) => pipelines.setCurrentThread(threadId),
  { immediate: true },
);

onMounted(async () => {
  init();
  palette.init();
});
</script>
