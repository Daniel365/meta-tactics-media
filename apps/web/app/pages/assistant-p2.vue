<template>
  <div class="grid gap-3 py-20 text-center">
    <p class="text-[12.5px] text-muted-foreground">批量与定时已并入我的 Agent 任务页，正在打开…</p>
  </div>
</template>

<script setup lang="ts">
await navigateTo('/agent?tab=tasks', { replace: true });
</script>
