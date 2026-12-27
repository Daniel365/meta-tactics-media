<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <CashierHost />
</template>

<script setup lang="ts">
import { useRealtimeStore } from '~/stores/realtime';
import { usePipelinesStore } from '~/stores/pipelines';
import { useAgentStore } from '~/stores/agent';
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
watch(
  () => String(route.query.content ?? route.query.threadId ?? ''),
  (threadId) => pipelines.setCurrentThread(threadId),
  { immediate: true },
);

// 个人 Agent store 与 pipelines 并列单例：会话/任务/收件箱计数跨页存活，刷新按后端对账
const agent = useAgentStore();
watch(
  () => [me.value?.id, workspace.value?.id] as const,
  ([meId, wsId]) => {
    if (meId && wsId) agent.start(String(wsId));
    else if (!meId) agent.reset();
  },
  { immediate: true },
);
// 上下文 chip：当前内容线/阶段随路由进 Agent 对话，可在对话里摘除
const STAGE_BY_PATH: Record<string, string> = {
  '/sources': '选题段', '/writing': '成稿段', '/production': '成片段', '/cover': '封面段',
  '/repurpose': '一稿多吃段', '/distribute': '发布段', '/publish': '复盘段',
};
watch(
  () => [route.path, String(route.query.content ?? route.query.threadId ?? ''), pipelines.data] as const,
  ([path, threadId, data]) => {
    if (!threadId) return;
    const thread: any = (data as any)?.active?.find((t: any) => t.threadId === threadId || t.contentId === threadId);
    agent.setContext({
      thread_id: threadId,
      title: String(thread?.title ?? ''),
      stage: STAGE_BY_PATH[path] ?? '',
      href: path,
    });
  },
  { immediate: true },
);

onMounted(async () => {
  init();
  palette.init();
});
</script>
