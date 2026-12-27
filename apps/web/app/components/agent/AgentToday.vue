<template>
  <div class="grid gap-4">
    <div v-if="agent.agent.paused" class="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/50 bg-amber-500/5 px-4 py-3">
      <Pause class="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <p class="min-w-0 flex-1 text-[13px]">我的 Agent 已全局暂停：定时与主动行为都停了，正在跑的任务不受影响。</p>
      <Button size="sm" variant="primary" :disabled="agent.isBusy('agent:pause')" @click="agent.setPaused(false)">
        <Loader2 v-if="agent.isBusy('agent:pause')" class="h-3.5 w-3.5 animate-spin" />恢复
      </Button>
    </div>

    <Panel v-if="needs.length" title="需要你处理" :description="`${needs.length} 件待处理，处理完才消失`">
      <div class="grid gap-2">
        <AgentInboxItem
          v-for="item in needs.slice(0, 5)" :key="item.id" :item="item"
          @open-task="(id) => emit('open-task', id)"
        />
      </div>
      <Button v-if="needs.length > 5" variant="link" class="mt-2" @click="emit('go', 'inbox')">去收件箱看全部 →</Button>
    </Panel>

    <Panel title="正在帮你做" :description="running.length ? `${running.length} 个委托并行推进` : '现在没有进行中的委托'">
      <div v-if="running.length" class="grid gap-2">
        <button
          v-for="t in running" :key="t.id" type="button"
          class="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2.5 text-left transition-colors hover:bg-secondary/60"
          @click="emit('open-task', String(t.id))"
        >
          <span class="h-2 w-2 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate text-[13px] font-medium">{{ t.goal }}</span>
          <span class="text-[12px] text-muted-foreground">{{ agentStatusLabel(t.status) }}</span>
          <span v-if="t.pending_confirmations" class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">待确认</span>
          <span class="text-[12px] tabular-nums text-muted-foreground">已花 {{ t.spent_credits || 0 }} 分</span>
        </button>
      </div>
      <div v-else class="grid gap-3">
        <p class="text-[13px] leading-relaxed text-muted-foreground">
          交代一句就能开始，例如「帮我做一条小红书+公众号，半自动跑到待发布」。发布前会停下来等你确认。
        </p>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="s in starters" :key="s" type="button"
            class="rounded-full border border-border px-3 py-1 text-[12.5px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
            @click="delegate(s)"
          >{{ s }}</button>
        </div>
      </div>
    </Panel>

    <div class="grid gap-4 lg:grid-cols-2">
      <Panel title="今日建议" description="带理由与预估花费，一键委托或忽略">
        <div v-if="agent.suggestions.length" class="grid gap-2">
          <AgentInboxItem
            v-for="item in agent.suggestions" :key="item.id" :item="item"
            @open-task="(id) => emit('open-task', id)"
          />
        </div>
        <p v-else class="text-[13px] text-muted-foreground">今天没有新的建议。目标缺口、草稿闲置会在这里出现。</p>
      </Panel>

      <Panel title="目标进度" description="可计数的周期目标">
        <div v-if="agent.goals.length" class="grid gap-3">
          <div v-for="g in agent.goals" :key="g.id" class="grid gap-1.5">
            <div class="flex items-baseline justify-between gap-3 text-[13px]">
              <span class="min-w-0 truncate font-medium">{{ g.title }}</span>
              <span class="shrink-0 tabular-nums text-muted-foreground">
                {{ g.progress?.current_count ?? g.current_count ?? 0 }}/{{ g.target_count || '—' }}
                <span v-if="g.progress?.days_left != null"> · 还剩 {{ g.progress.days_left }} 天</span>
              </span>
            </div>
            <div class="h-1.5 overflow-hidden rounded-full bg-secondary" role="progressbar" :aria-valuenow="goalPct(g)" aria-valuemin="0" aria-valuemax="100">
              <div class="h-full rounded-full bg-primary transition-all" :style="{ width: `${goalPct(g)}%` }" />
            </div>
            <p v-if="g.progress?.behind" class="text-[12px] text-amber-700 dark:text-amber-400">进度落后，还差 {{ g.progress.remaining }} 条。</p>
          </div>
        </div>
        <div v-else class="grid gap-2">
          <p class="text-[13px] text-muted-foreground">还没有周期目标。定一个，Agent 才能盯缺口、给建议。</p>
          <Button size="sm" variant="outline" class="justify-self-start" @click="emit('go', 'memory')">去定目标</Button>
        </div>
        <p class="mt-3 border-t border-border pt-3 text-[12px] text-muted-foreground">
          余额 {{ agent.balance_credits }} 积分 · 今日已花 {{ agent.spent_today_credits }} 积分
        </p>
      </Panel>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Loader2, Pause } from 'lucide-vue-next';
import { agentStatusLabel, useAgentStore, type AgentTab } from '~/stores/agent';

const emit = defineEmits<{ go: [AgentTab]; 'open-task': [string] }>();
const agent = useAgentStore();
const needs = computed(() => agent.needsAttention.filter(
  (i: any) => !['suggestion', 'goal_gap', 'event_suggestion'].includes(i.type),
));
const running = computed(() => agent.runningTasks);
const starters = [
  '帮我做一条小红书+公众号，半自动跑到待发布',
  '看看今天有什么值得做的选题',
  '把闲置草稿推进到待发布',
];
const goalPct = (g: any) => {
  const target = Number(g.target_count) || 0;
  if (!target) return 0;
  const current = Number(g.progress?.current_count ?? g.current_count) || 0;
  return Math.min(100, Math.round((current / target) * 100));
};
function delegate(text: string) {
  agent.draft = text;
  emit('go', 'chat');
}
onMounted(() => { void agent.refreshToday().catch(() => null); });
</script>
