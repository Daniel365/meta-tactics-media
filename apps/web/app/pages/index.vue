<template>
  <div class="grid gap-3 py-20 text-center">
    <p class="text-[12.5px] text-muted">正在进入工作台…</p>
  </div>
</template>

<script setup lang="ts">
await navigateTo('/today', { replace: true });
</script>
