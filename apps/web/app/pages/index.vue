<template>
  <div class="grid gap-3 py-20 text-center">
    <p class="text-[12.5px] text-muted-foreground">正在进入我的 Agent…</p>
  </div>
</template>

<script setup lang="ts">
await navigateTo('/agent?tab=today', { replace: true });
</script>
