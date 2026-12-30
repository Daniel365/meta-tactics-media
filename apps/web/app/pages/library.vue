<template>
  <div class="page-stack">
    <PageHeader title="素材库" description="素材库是你挑中的素材：在选题池点「加入素材库」收进来的都在这里，星标是精选，移出后选题池里还在。">
      <template #actions>
        <Button variant="primary" size="sm" @click="openInTopics">
          在选题页打开
        </Button>
      </template>
    </PageHeader>

    <LibraryBrowser />
  </div>
</template>

<script setup lang="ts">
/** 素材库页现在是薄壳：与选题页共用同一份 LibraryBrowser（筛选/卡片/预览），保证行为一致。 */
const openInTopics = () => navigateTo('/sources?tab=library');
</script>
