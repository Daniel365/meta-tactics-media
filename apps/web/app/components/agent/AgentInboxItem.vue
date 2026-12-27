<template>
  <article class="rounded-xl border border-border bg-card p-3.5">
    <div class="flex flex-wrap items-start gap-2">
      <span class="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">{{ inboxTypeLabel(item.type) }}</span>
      <div class="min-w-0 flex-1">
        <strong class="block text-[13px] leading-snug">{{ item.title }}</strong>
        <p v-if="item.reason" class="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{{ item.reason }}</p>
        <p class="mt-1 text-[11px] text-muted-foreground">
          {{ fmtAgentTime(item.created_at) }}
          <span v-if="item.quote_credits"> · 预估 {{ item.quote_credits }} 积分</span>
        </p>
      </div>
    </div>

    <!-- 确认类就地处理：拉任务详情内嵌确认卡 -->
    <div v-if="showConfirm" class="mt-3">
      <AgentTaskDetail v-if="item.run_id" :task-id="String(item.run_id)" />
      <p v-else class="text-[12px] text-muted-foreground">确认详情在任务页处理。</p>
    </div>

    <div v-else class="mt-3 flex flex-wrap justify-end gap-2">
      <Button v-if="item.run_id" size="sm" variant="ghost" @click="emit('open-task', String(item.run_id))">查看任务</Button>
      <Button size="sm" variant="ghost" :disabled="busy" @click="decide('dismiss')">
        <Loader2 v-if="busy" class="h-3.5 w-3.5 animate-spin" />忽略
      </Button>
      <Button v-if="canReject" size="sm" variant="outline" :disabled="busy" @click="decide('reject')">拒绝</Button>
      <Button size="sm" variant="primary" :disabled="busy" @click="primary">
        <Loader2 v-if="busy" class="h-3.5 w-3.5 animate-spin" />{{ busy ? '处理中…' : primaryLabel }}
      </Button>
    </div>
    <p v-if="error" class="mt-2 text-[12px] text-destructive" role="alert">{{ error }}</p>
  </article>
</template>

<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next';
import { fmtAgentTime, inboxTypeLabel, useAgentStore } from '~/stores/agent';

const props = defineProps<{ item: any }>();
const emit = defineEmits<{ 'open-task': [string]; handled: [] }>();
const agent = useAgentStore();
const error = ref('');
const busy = computed(() => agent.isBusy(`inbox:${props.item.id}`));
const isConfirmation = computed(() =>
  props.item.target_type === 'confirmation' || /confirmation|clarification|budget_approval/.test(String(props.item.type ?? '')));
const showConfirm = ref(false);
const canReject = computed(() => props.item.type === 'memory_candidate');
const primaryLabel = computed(() => {
  if (isConfirmation.value) return '去确认';
  if (props.item.type === 'task_failed') return '重试';
  if (props.item.type === 'memory_candidate') return '记住这条';
  if (['suggestion', 'goal_gap', 'event_suggestion'].includes(props.item.type)) return '一键委托';
  return '处理';
});

async function decide(decision: 'approve' | 'reject' | 'dismiss') {
  error.value = '';
  try {
    await agent.decideInbox(props.item, decision);
    emit('handled');
  } catch (e: any) { error.value = e?.message ?? '处理失败'; }
}
async function primary() {
  if (isConfirmation.value) {
    showConfirm.value = true;
    if (props.item.run_id) await agent.refreshTaskDetail(String(props.item.run_id)).catch(() => null);
    return;
  }
  await decide('approve');
}
</script>
