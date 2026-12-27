<template>
  <Teleport to="body">
    <button
      v-if="visible"
      type="button"
      class="fixed bottom-4 left-1/2 z-[92] flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-popover/95 py-2 pl-3 pr-4 text-[12.5px] shadow-[0_18px_60px_-16px_rgba(0,0,0,0.45)] backdrop-blur-md transition-transform hover:scale-[1.02] sm:bottom-6"
      aria-label="打开我的 Agent"
      @click="openAgent('chat')"
    >
      <Sparkles class="h-4 w-4 shrink-0 text-primary" />
      <span class="truncate font-medium">我的 Agent</span>
      <span v-if="agent.pending_count" class="shrink-0 rounded-full bg-destructive px-1.5 font-mono text-[10px] leading-4 text-white">
        {{ agent.pending_count > 99 ? '99+' : agent.pending_count }} 待处理
      </span>
      <span v-else-if="agent.runningCount" class="flex shrink-0 items-center gap-1 text-muted-foreground">
        <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />{{ agent.runningCount }} 进行中
      </span>
      <span v-else class="hidden shrink-0 text-muted-foreground sm:inline">交代一句委托</span>
    </button>
  </Teleport>
</template>

<script setup lang="ts">
import { Sparkles } from 'lucide-vue-next';
import { openAgent } from '~/composables/useAgentEntry';
import { useAgentStore } from '~/stores/agent';

const route = useRoute();
const agent = useAgentStore();
const visible = computed(() => !['/agent', '/login', '/forgot-password', '/reset-password'].includes(route.path));
</script>
