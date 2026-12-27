<template>
  <button
    type="button"
    class="relative grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:border-ring/40 hover:text-foreground"
    :aria-label="`收件箱（${agent.pending_count} 件待处理）`"
    title="收件箱：待确认、失败、候选与建议都在这里"
    @click="openAgent('inbox')"
  >
    <Bell class="h-4 w-4" />
    <span
      v-if="agent.pending_count"
      class="absolute -right-1 -top-1 grid min-w-[16px] place-items-center rounded-full bg-destructive px-1 font-mono text-[10px] leading-4 text-white"
    >{{ agent.pending_count > 99 ? '99+' : agent.pending_count }}</span>
    <span
      v-else-if="!realtime.connected"
      class="absolute bottom-1 right-1 h-2 w-2 rounded-full border border-background"
      :class="realtime.status === 'reconnecting' || realtime.status === 'connecting' ? 'bg-amber-500' : 'bg-red-500'"
      aria-hidden="true"
    />
  </button>
</template>

<script setup lang="ts">
import { Bell } from 'lucide-vue-next';
import { openAgent } from '~/composables/useAgentEntry';
import { useAgentStore } from '~/stores/agent';
import { useRealtimeStore } from '~/stores/realtime';

/** 通知铃铛与收件箱合并一处：计数只数待处理，点击进我的 Agent 收件箱页签 */
const agent = useAgentStore();
const realtime = useRealtimeStore();
</script>
