<template>
  <div class="grid gap-4">
    <Panel :padded="false" class="overflow-hidden">
      <div ref="scrollRef" class="max-h-[56vh] min-h-[280px] overflow-y-auto px-4 py-4 sm:px-5">
        <div v-if="!agent.messages.length" class="grid place-items-center gap-2 py-10 text-center">
          <Sparkles class="h-5 w-5 text-primary" />
          <p class="text-[14px] font-medium">我是{{ agent.agent.agent_name || '梦媒搭档' }}，你的内容运营搭档</p>
          <p class="max-w-md text-[12.5px] leading-relaxed text-muted-foreground">
            交代目标就行，我拆解、报价、推进到待发布。花钱超阈值和发布前会问你；每一步可查、可停。
          </p>
        </div>
        <ol v-else class="grid gap-3">
          <template v-for="m in agent.messages" :key="m.id">
            <li v-if="dayLabel(m)" class="text-center text-[11px] text-muted-foreground">{{ dayLabel(m) }}</li>
            <li :class="m.role === 'user' ? 'flex justify-end' : 'flex justify-start'">
              <div
                class="max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed sm:max-w-[76%]"
                :class="m.role === 'user' ? 'bg-primary text-primary-foreground' : 'border border-border bg-secondary/50'"
              >
                <p class="whitespace-pre-wrap break-words">{{ m.content }}</p>
                <p v-if="m.payload?.quote_credits" class="mt-1 text-[11.5px] opacity-75">后端报价 {{ m.payload.quote_credits }} 积分</p>
              </div>
            </li>
            <li v-if="m.run_id && agent.task_details[m.run_id]" class="max-w-[94%] sm:max-w-[86%]">
              <div class="rounded-2xl border border-border bg-card p-3.5">
                <button type="button" class="mb-2 flex w-full items-center gap-2 text-left" @click="emit('open-task', String(m.run_id))">
                  <strong class="min-w-0 flex-1 truncate text-[13px]">{{ agent.task_details[m.run_id].goal }}</strong>
                  <span class="shrink-0 text-[11.5px] text-muted-foreground">{{ agentStatusLabel(agent.task_details[m.run_id].status) }} →</span>
                </button>
                <AgentTaskDetail :task-id="String(m.run_id)" />
              </div>
            </li>
          </template>
        </ol>
        <p v-if="agent.sending_count" class="mt-3 flex items-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 class="h-3.5 w-3.5 animate-spin" />正在拆解委托…可以继续发下一条，多个委托并行。
        </p>
      </div>

      <div class="border-t border-border px-4 py-3 sm:px-5">
        <div class="mb-2 flex flex-wrap items-center gap-1.5">
          <button
            v-for="s in starters" :key="s" type="button"
            class="rounded-full border border-border px-2.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
            @click="agent.draft = s"
          >{{ s }}</button>
        </div>
        <div v-if="agent.context" class="mb-2 flex flex-wrap items-center gap-1.5">
          <span class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/40 bg-primary/5 px-2.5 py-1 text-[11.5px]">
            <span class="min-w-0 truncate">当前内容线《{{ agent.context.title || '未命名' }}》<span v-if="agent.context.stage"> · {{ agent.context.stage }}</span></span>
            <button type="button" class="shrink-0 text-muted-foreground hover:text-foreground" aria-label="摘除上下文" @click="agent.clearContext()">
              <X class="h-3 w-3" />
            </button>
          </span>
          <span class="text-[11px] text-muted-foreground">Agent 知道你在说这条线</span>
        </div>
        <form class="grid gap-2" @submit.prevent="send">
          <Textarea
            v-model="agent.draft" rows="3"
            placeholder="交代一句委托，例如：帮我做一条小红书+公众号，半自动跑到待发布"
            aria-label="给我的 Agent 发消息"
            @keydown.enter.exact.prevent="send"
          />
          <div class="flex flex-wrap items-center gap-2">
            <Segmented v-model="autonomy" :options="AUTONOMY_OPTIONS" aria-label="自主等级" />
            <span class="hidden text-[11.5px] text-muted-foreground lg:inline">{{ autonomyHint }}</span>
            <Button type="submit" variant="primary" class="ml-auto" :disabled="!agent.draft.trim()">
              <Loader2 v-if="agent.sending_count" class="h-4 w-4 animate-spin" />
              {{ agent.sending_count ? '发送中…可继续发' : '发送委托' }}
            </Button>
          </div>
        </form>
        <p v-if="error || agent.error" class="mt-2 text-[12px] text-destructive" role="alert">{{ error || agent.error }}</p>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { Loader2, Sparkles, X } from 'lucide-vue-next';
import { agentStatusLabel, AUTONOMY_OPTIONS, useAgentStore, type AutonomyLevel } from '~/stores/agent';

const emit = defineEmits<{ 'open-task': [string] }>();
const agent = useAgentStore();
const scrollRef = ref<HTMLElement | null>(null);
const error = ref('');
const starters = ['做一条小红书+公众号到待发布', '今天有什么选题值得做', '复盘上周并给下周计划'];
const autonomy = computed<AutonomyLevel>({
  get: () => agent.autonomy_level,
  set: (v) => { agent.autonomy_level = v; },
});
const autonomyHint = computed(() => AUTONOMY_OPTIONS.find((o) => o.key === agent.autonomy_level)?.hint ?? '');

const seenDays = new Set<string>();
function dayLabel(m: any): string {
  const day = String(m.created_at ?? '').slice(0, 10);
  if (!day || seenDays.has(`${day}:${m.id}`)) return '';
  const firstOfDay = agent.messages.find((x: any) => String(x.created_at ?? '').slice(0, 10) === day);
  if (firstOfDay?.id !== m.id) return '';
  const today = new Date().toISOString().slice(0, 10);
  return day === today ? '今天' : day;
}

async function send() {
  if (!agent.draft.trim()) return;
  error.value = '';
  try {
    await agent.sendMessage();
  } catch (e: any) {
    error.value = e?.message ?? '发送失败';
  }
}
async function loadRunDetails() {
  const runIds = [...new Set(agent.messages.map((m: any) => String(m.run_id ?? '')).filter(Boolean))].slice(-10);
  await Promise.allSettled(runIds.map((id) => agent.refreshTaskDetail(id)));
}
onMounted(async () => {
  await agent.refreshConversation().catch(() => null);
  await loadRunDetails();
  await nextTick();
  if (scrollRef.value) scrollRef.value.scrollTop = scrollRef.value.scrollHeight;
});
watch(() => agent.messages.length, async () => {
  await nextTick();
  if (scrollRef.value) scrollRef.value.scrollTop = scrollRef.value.scrollHeight;
});
</script>
