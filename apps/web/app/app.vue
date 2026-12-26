<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <CashierHost />
</template>

<script setup lang="ts">
import { useRealtimeStore } from '~/stores/realtime';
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

onMounted(async () => {
  init();
  palette.init();
});
</script>
