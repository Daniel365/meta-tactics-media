<template><div /></template>

<script setup lang="ts">
/** 旧入口重定向：自制相关已独立为「插件开发」模块 /plugins/develop */
definePageMeta({ title: '插件开发' });
await navigateTo('/plugins/develop', { replace: true });
</script>
