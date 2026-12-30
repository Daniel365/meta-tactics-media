<template>
  <div class="page-stack text-[14px]">
    <p class="text-muted-foreground">知识连接已收进插件中心，正在跳转…</p>
  </div>
</template>

<script setup lang="ts">
/**
 * 旧「知识库连接」页已下线（George 定版：这个页面不展示）。
 * ima / Obsidian / 飞书的安装、配置、状态、索引、回写规则全部只在插件中心
 * 对应插件详情维护与使用；旧路由跳插件中心知识连接分类，
 * 带 ?provider=ima|obsidian|feishu 时直达对应插件详情，不留空白页。
 */
import { KNOWLEDGE_PLUGIN_IDS, type KnowledgeProvider } from '~/composables/useKnowledge';

definePageMeta({ title: '插件中心' });

const route = useRoute();
const provider = String(route.query.provider ?? '') as KnowledgeProvider;
await navigateTo(
  provider in KNOWLEDGE_PLUGIN_IDS ? `/plugins/${KNOWLEDGE_PLUGIN_IDS[provider]}` : '/plugins?category=knowledge',
  { replace: true },
);
</script>
