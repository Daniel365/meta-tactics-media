<template><div /></template>

<script setup lang="ts">
import { openCopilot } from '~/composables/useCopilot';

// 旧工作台链接兼容：AI 助手已回归对话，落回今日页并打开对话。
onMounted(async () => {
  await navigateTo('/today', { replace: true });
  openCopilot('chat');
});
</script>
