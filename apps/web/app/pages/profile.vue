<template>
  <div class="page-stack text-[14px]">
    <Panel title="作战简报">
      <p class="text-[13px] text-muted-foreground">入口已改名为「作战简报」，正在跳转…</p>
    </Panel>
  </div>
</template>

<script setup lang="ts">
/** 旧入口（我的画像/今日简报）重定向到作战简报，保留 tab/period 参数。 */
definePageMeta({ title: '作战简报' });
const route = useRoute();
await navigateTo({ path: '/brief', query: route.query }, { replace: true });
</script>
