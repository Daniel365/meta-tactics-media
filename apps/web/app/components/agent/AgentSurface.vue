<template>
  <div class="page-stack">
    <PageHeader
      :eyebrow="todayLabel"
      title="我的 Agent"
      :description="`${agent.agent.agent_name || '梦媒搭档'} · 记得你的定位和目标，替你推进到待发布，该问的时候才问。`"
      size="lg"
    >
      <template #actions>
        <span v-if="agent.runningCount" class="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-1 text-[12px] text-primary">
          <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />{{ agent.runningCount }} 个委托进行中
        </span>
        <Button
          variant="outline" :disabled="agent.isBusy('agent:pause')"
          @click="agent.setPaused(!agent.agent.paused)"
        >
          <Loader2 v-if="agent.isBusy('agent:pause')" class="h-4 w-4 animate-spin" />
          {{ agent.agent.paused ? '恢复我的 Agent' : '暂停我的 Agent' }}
        </Button>
      </template>
    </PageHeader>

    <Tabs v-model="tab" :tabs="tabs" aria-label="我的 Agent" />

    <p v-if="agent.error" class="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-[13px] text-destructive" role="alert">
      {{ agent.error }}
    </p>

    <AgentToday v-if="tab === 'today'" @go="go" @open-task="openTask" />
    <AgentChat v-else-if="tab === 'chat'" @open-task="openTask" />
    <AgentTasks v-else-if="tab === 'tasks'" :focus-task-id="focusTaskId" />
    <AgentMemory v-else-if="tab === 'memory'" />
    <AgentInbox v-else-if="tab === 'inbox'" @open-task="openTask" />
  </div>
</template>

<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next';
import { useAgentStore, type AgentTab } from '~/stores/agent';

const route = useRoute();
const router = useRouter();
const agent = useAgentStore();
const workspace = useWorkspace();

const VALID: AgentTab[] = ['today', 'chat', 'tasks', 'memory', 'inbox'];
const tab = computed<AgentTab>({
  get: () => {
    const q = String(route.query.tab ?? 'today') as AgentTab;
    return VALID.includes(q) ? q : 'today';
  },
  set: (v) => { void router.replace({ query: { ...route.query, tab: v } }); },
});
const focusTaskId = computed(() => String(route.query.task ?? ''));
const tabs = computed(() => [
  { key: 'today', label: '今日' },
  { key: 'chat', label: '对话' },
  { key: 'tasks', label: '任务', hint: agent.runningCount ? String(agent.runningCount) : undefined },
  { key: 'memory', label: '记忆' },
  { key: 'inbox', label: '收件箱', hint: agent.pending_count ? String(agent.pending_count) : undefined },
]);
const todayLabel = computed(() => {
  const d = new Date();
  const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日${week}`;
});

function go(next: AgentTab) { tab.value = next; }
function openTask(id: string) {
  void router.replace({ query: { ...route.query, tab: 'tasks', task: id } });
}

onMounted(async () => {
  const ws = await ensureWorkspace().catch(() => null);
  agent.start(String(ws?.id ?? workspace.value?.id ?? ''));
  await agent.refreshAll().catch(() => null);
});
watch(() => workspace.value?.id, (id) => {
  if (id) agent.start(String(id));
});
</script>
