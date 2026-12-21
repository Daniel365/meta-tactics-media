<template>
  <div class="page-stack">
    <PageHeader title="插件详情" description="该功能已迁移到后台管理，不再对普通用户开放。" />
    <Panel title="已迁移到后台「插件中心」" description="插件启停、安装卸载、配置与本地桥接，请在后台（3102）维护。">
      <div class="grid gap-3 text-[13px] leading-relaxed text-muted-foreground">
        <p>前台只保留创作所需能力：模型下拉、技能勾选等只读选用不受影响。</p>
        <p>
          管理员请打开
          <a href="http://127.0.0.1:3102" target="_blank" rel="noreferrer" class="font-medium text-foreground underline underline-offset-2">后台管理（3102）</a>
          登录后进入「插件中心」。
        </p>
        <p><NuxtLink to="/today" class="font-medium text-foreground underline underline-offset-2">回到创作首页</NuxtLink></p>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
definePageMeta({ title: '插件详情' });
</script>
