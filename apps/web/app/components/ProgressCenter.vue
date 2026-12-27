<template>
  <button
    type="button"
    class="relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[12px] text-muted-foreground transition-colors hover:border-ring/50 hover:text-foreground"
    :class="hasFailed ? 'border-destructive/60 text-destructive' : ''"
    aria-label="任务"
    :title="`${totalRunning} 个进行中，去我的 Agent 任务页`"
    @click="openAgent('tasks')"
  >
    <Activity class="h-3.5 w-3.5" />
    <span class="hidden sm:inline">任务</span>
    <span
      v-if="totalRunning"
      class="inline-flex min-w-[17px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] leading-[17px] text-primary-foreground"
    >{{ totalRunning }}</span>
  </button>
</template>

<script setup lang="ts">
import { Activity } from 'lucide-vue-next';
import { openAgent } from '~/composables/useAgentEntry';
import { useAgentStore } from '~/stores/agent';
import { usePipelinesStore } from '~/stores/pipelines';

/** 进度中心并入我的 Agent 任务页：顶栏只留一个带计数的入口 */
const agent = useAgentStore();
const pipelines = usePipelinesStore();
const totalRunning = computed(() => agent.runningCount + pipelines.runningCount);
const hasFailed = computed(() =>
  agent.tasks.some((t: any) => /failed/.test(String(t.status)))
  || pipelines.tasks.some((t: any) => /failed|error/.test(String(t.status))));
</script>
