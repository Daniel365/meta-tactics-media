<template>
  <div class="grid gap-3 py-20 text-center">
    <p class="text-[12.5px] text-muted-foreground">正在打开收件箱…</p>
  </div>
</template>

<script setup lang="ts">
await navigateTo('/agent?tab=inbox', { replace: true });
</script>
