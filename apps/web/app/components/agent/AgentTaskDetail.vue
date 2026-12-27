<template>
  <SkeletonRows v-if="!detail" :count="2" />
  <div v-else class="grid gap-3">
    <div class="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
      <span class="rounded-full border border-border px-2 py-0.5">{{ agentStatusLabel(detail.status) }}</span>
      <span v-if="detail.autonomy_level">{{ autonomyLabel }}</span>
      <span>已花 {{ detail.spent_credits || 0 }} 积分</span>
      <span v-if="detail.budget_credits != null">预算上限 {{ detail.budget_credits }} 积分</span>
      <span v-if="detail.total_credits">整单报价 {{ detail.total_credits }} 积分</span>
      <span class="ml-auto flex gap-1.5">
        <Button v-if="isAgentRunning(detail.status)" size="sm" variant="ghost" :disabled="busy('pause')" @click="act('pause')">
          <Loader2 v-if="busy('pause')" class="h-3.5 w-3.5 animate-spin" />暂停
        </Button>
        <Button v-if="isAgentRunning(detail.status) || detail.status === 'paused'" size="sm" variant="ghost" :disabled="busy('cancel')" @click="act('cancel')">
          <Loader2 v-if="busy('cancel')" class="h-3.5 w-3.5 animate-spin" />取消
        </Button>
        <Button v-if="['failed', 'failed_final', 'paused', 'cancelled'].includes(detail.status)" size="sm" variant="outline" :disabled="busy('retry')" @click="act('retry')">
          <Loader2 v-if="busy('retry')" class="h-3.5 w-3.5 animate-spin" />重试
        </Button>
      </span>
    </div>

    <!-- 阶段进度：全程可见，过程默认折叠一行 -->
    <ol v-if="detail.steps?.length" class="flex flex-wrap items-center gap-1" aria-label="阶段进度">
      <template v-for="(s, i) in detail.steps" :key="s.id">
        <li
          class="rounded-full border px-2 py-0.5 text-[11.5px]"
          :class="stepClass(s.status)"
        >{{ stepMark(s.status) }} {{ s.title }}<span v-if="s.credits" class="opacity-70"> · {{ s.credits }}分</span></li>
        <li v-if="i < detail.steps.length - 1" class="text-muted-foreground" aria-hidden="true">›</li>
      </template>
    </ol>

    <AgentConfirmInline
      v-for="c in pendingConfirmations" :key="c.id"
      :confirmation="c" :quote="detail.quote"
      @decided="reload"
    />

    <div v-if="detail.status === 'completed'" class="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3.5">
      <strong class="text-[13px]">已到待发布</strong>
      <p class="mt-1 text-[12px] leading-relaxed text-muted-foreground">没有自动发布。检查产物后，在发布页逐条确认发布。</p>
      <Button size="sm" variant="primary" class="mt-2" @click="navigateTo(publishHref)">去确认发布</Button>
    </div>

    <div v-if="detail.artifacts?.length" class="grid gap-1.5 sm:grid-cols-2">
      <button
        v-for="a in detail.artifacts" :key="a.id" type="button"
        class="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-left transition-colors hover:bg-secondary/60 disabled:cursor-default"
        :disabled="!a.href"
        @click="a.href && navigateTo(a.href)"
      >
        <Package class="h-4 w-4 shrink-0 text-primary" />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[12.5px] font-medium">{{ a.summary }}</span>
          <small class="text-[11px] text-muted-foreground">{{ artifactKindLabel(a.kind) }}{{ a.href ? ' · 点击直达' : '' }}</small>
        </span>
        <ArrowUpRight v-if="a.href" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>

    <details class="group rounded-lg border border-border px-3 py-2">
      <summary class="cursor-pointer list-none text-[12px] text-muted-foreground">
        过程 · {{ doneSteps }}/{{ detail.steps?.length ?? 0 }} 步已完成，点击展开时间线
      </summary>
      <ol class="mt-2 grid gap-1.5 border-t border-border pt-2">
        <li v-for="s in detail.steps" :key="`tl-${s.id}`" class="flex flex-wrap items-baseline gap-2 text-[12px]">
          <span class="w-16 shrink-0 text-muted-foreground">{{ agentStatusLabel(s.status) }}</span>
          <span class="min-w-0 flex-1">{{ s.title }}<span v-if="s.error" class="text-destructive"> · {{ s.error }}</span></span>
          <span v-if="s.credits" class="tabular-nums text-muted-foreground">{{ s.credits }} 积分</span>
        </li>
        <li v-for="e in detail.events" :key="e.id" class="flex flex-wrap items-baseline gap-2 text-[11.5px] text-muted-foreground">
          <span class="w-16 shrink-0 font-mono">{{ fmtAgentTime(e.created_at).slice(11) }}</span>
          <span class="min-w-0 flex-1">{{ eventLabel(e) }}</span>
        </li>
      </ol>
    </details>
    <p v-if="error" class="text-[12px] text-destructive" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, Loader2, Package } from 'lucide-vue-next';
import {
  agentStatusLabel, fmtAgentTime, isAgentRunning, useAgentStore, AUTONOMY_OPTIONS,
} from '~/stores/agent';

const props = defineProps<{ taskId: string }>();
const agent = useAgentStore();
const error = ref('');
const detail = computed(() => agent.task_details[props.taskId] ?? null);
const pendingConfirmations = computed(() =>
  (detail.value?.confirmations ?? []).filter((c: any) => c.status === 'pending'));
const doneSteps = computed(() =>
  (detail.value?.steps ?? []).filter((s: any) => ['succeeded', 'skipped'].includes(s.status)).length);
const autonomyLabel = computed(() =>
  AUTONOMY_OPTIONS.find((o) => o.key === detail.value?.autonomy_level)?.label ?? detail.value?.autonomy_level);
const publishHref = computed(() => detail.value?.thread_id
  ? `/distribute?content=${encodeURIComponent(detail.value.thread_id)}` : '/distribute');
const busy = (a: string) => agent.isBusy(`task:${a}:${props.taskId}`);

const stepMark = (s: string) => ({ succeeded: '✓', running: '●', waiting_external: '●', failed: '!', failed_final: '!', skipped: '–' } as any)[s] ?? '○';
const stepClass = (s: string) => {
  if (s === 'succeeded') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
  if (['running', 'waiting_external', 'awaiting_client'].includes(s)) return 'border-primary/50 bg-primary/10 text-primary';
  if (['failed', 'failed_final'].includes(s)) return 'border-destructive/50 bg-destructive/10 text-destructive';
  if (s === 'skipped') return 'border-border text-muted-foreground opacity-60';
  return 'border-border text-muted-foreground';
};
const artifactKindLabel = (k: string) => ({
  topic: '选题', topics: '选题', draft: '成稿', production: '成片', video: '成片',
  cover: '封面', repurpose: '一稿多吃', publish_preview: '待发布', review: '复盘',
} as any)[k] ?? (k || '产物');
const eventLabel = (e: any) => String(
  e.payload?.message ?? e.payload?.title ?? e.payload?.summary
  ?? ({ 'run.created': '委托已创建', 'run.completed': '委托完成', 'run.failed': '委托失败', 'step.succeeded': '一步完成', 'step.failed': '一步失败' } as any)[e.type]
  ?? e.type ?? '事件',
);

async function reload() {
  try { await agent.refreshTaskDetail(props.taskId); } catch (e: any) { error.value = e?.message ?? '加载任务失败'; }
}
async function act(action: 'cancel' | 'pause' | 'retry') {
  error.value = '';
  try { await agent.taskAction(props.taskId, action); } catch (e: any) { error.value = e?.message ?? '操作失败'; }
}
onMounted(() => { if (!detail.value) void reload(); });
watch(() => props.taskId, () => { if (!detail.value) void reload(); });
/* 全局对账（socket 失效信号/30s）后，进行中任务详情同步刷新；终态不重复拉 */
watch(() => agent.revision, () => {
  if (detail.value && isAgentRunning(detail.value.status)) void reload();
});
</script>
