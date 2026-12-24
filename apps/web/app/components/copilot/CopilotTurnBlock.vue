<template>
  <article
    class="group/turn grid select-text gap-1.5"
    :data-turn-id="turn.id"
    :data-message-id="turn.messageId ?? turn.id"
    :data-parent-id="turn.parentId"
    :data-retry-of="turn.retryOf"
    :data-status="turn.status"
    :data-version="turn.version ?? 1"
  >
    <!-- 用户气泡 + 下方工具栏（Codex 式：常显淡色图标，不藏 hover） -->
    <div class="grid justify-items-end gap-0.5">
      <CopilotEditComposer
        v-if="turn.editing"
        class="w-full max-w-[86%]"
        :message-id="turn.messageId ?? turn.id"
        :initial-text="turn.userText"
        @commit="(text) => submitEdit(text)"
        @cancel="cancelEdit"
      />
      <div v-else class="max-w-[86%] whitespace-pre-wrap break-words rounded-xl bg-primary px-3.5 py-2 text-[13px] leading-relaxed text-primary-foreground">
        {{ turn.userText }}
      </div>
      <CopilotMessageActions
        v-if="!turn.deleted && !turn.editing"
        class="opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100"
        :message-id="turn.messageId ?? turn.id"
        variant="user"
        label-suffix="用户消息"
        :timestamp="timeLabel(turn.startedAt)"
        @copy="emit('copy', userMessage)"
        @delete="emit('delete', userMessage)"
        @edit="startEdit"
        @quote="emit('quote', turn.userText)"
        @resend="emit('resend', { message: userMessage, content: turn.userText })"
      />
    </div>

    <!-- L1：Turn 头（一行结论状态 + 展开/收起） -->
    <div class="flex items-center gap-1">
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[11.5px] transition-colors hover:bg-secondary/40"
        :aria-expanded="expanded"
        :aria-label="`${statusText}，${expanded ? '收起' : '展开'}详情`"
        @click="expanded = !expanded"
      >
        <span class="grid h-3.5 w-3.5 shrink-0 place-items-center" :class="statusTone">
          <Loader2 v-if="isRunning" class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <CircleCheck v-else-if="turn.status === 'completed'" class="h-3.5 w-3.5" aria-hidden="true" />
          <XCircle v-else-if="turn.status === 'failed'" class="h-3.5 w-3.5" aria-hidden="true" />
          <Minus v-else-if="turn.status === 'stopped'" class="h-3.5 w-3.5" aria-hidden="true" />
          <AlertCircle v-else class="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <span class="min-w-0 flex-1 truncate" :class="statusTone">{{ statusText }}</span>
        <span v-if="(turn.version ?? 1) > 1" class="shrink-0 rounded bg-secondary px-1 font-mono text-[10px] text-muted-foreground">v{{ turn.version }}</span>
        <ChevronDown class="h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform" :class="expanded ? '' : '-rotate-90'" aria-hidden="true" />
      </button>
    </div>

    <div class="grid gap-1.5">
      <!-- L2 结论卡：始终可见，过程收起不藏结论 -->
      <div>
        <CopilotOutcomeCard
          v-if="turn.outcome"
          :outcome="turn.outcome"
          :show-retry="turn.status === 'failed'"
          @retry="emit('retry', turn)"
          @navigate="emit('navigate')"
        />
        <!--
          还没有 outcome（例如等待用户确认）但助手已经说了话：这段也必须显示。
          旧实现整块挂在 v-if="turn.outcome" 上，而 outcome 要等整轮结束才生成，
          于是「好，按这句话出片…」在等待确认期间完全不可见——用户只看到步骤卡和确认按钮，
          既不知道助手打算做什么，也没有复制入口。
        -->
        <div
          v-else-if="turn.assistantText"
          class="mt-2 rounded-xl border border-border bg-secondary/25 px-3 py-2.5"
          data-layer="L2-text"
        >
          <p class="whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">{{ turn.assistantText }}</p>
        </div>
        <CopilotMessageActions
          v-if="turn.outcome || turn.assistantText"
          class="mt-0.5 opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100"
          :message-id="assistantMessageId"
          variant="assistant"
          label-suffix="助手回复"
          :timestamp="timeLabel(turn.endedAt ?? turn.startedAt)"
          @copy="emit('copy', assistantMessage)"
          @delete="emit('delete', assistantMessage)"
          @quote="emit('quote', assistantMessage.content)"
          @regenerate="emit('regenerate', assistantMessage)"
        />
      </div>

      <!-- L2' 澄清卡（等用户作答） -->
      <CopilotClarifyCard
        v-if="turn.clarify"
        :clarify="turn.clarify"
        @choose="(id) => emit('clarify', id)"
      />

      <!-- L3 过程：默认收起，点状态行展开 -->
      <div v-show="expanded" class="grid gap-1.5">
      <CopilotStepList :steps="turn.steps" :turn-id="turn.id" :default-open="false" />

      <!-- L4 思考链：无 reasoning 数据源 → lines 为空 → 整层不渲染 -->
      <CopilotReasoning
        :lines="reasoning"
        :summary="reasoningSummary"
        :streaming="isRunning"
        :duration-ms="turn.endedAt ? turn.endedAt - turn.startedAt : 0"
        :aborted="turn.status === 'stopped'"
      />
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { AlertCircle, ChevronDown, CircleCheck, Loader2, Minus, XCircle } from 'lucide-vue-next';
import CopilotMessageActions from './CopilotMessageActions.vue';
import CopilotEditComposer from './CopilotEditComposer.vue';
import { formatDuration, stepLabel, type CopilotTurn, type AgenticCopilotMessage } from '~/composables/useAgenticCopilot';
import type { PlanOutcome } from '~/composables/useAgenticCopilot';

const props = defineProps<{
  turn: CopilotTurn;
  reasoning?: string[];
}>();

const emit = defineEmits<{
  (e: 'copy', message: AgenticCopilotMessage): void;
  (e: 'delete', message: AgenticCopilotMessage): void;
  (e: 'edit', payload: { message: AgenticCopilotMessage; content: string }): void;
  (e: 'resend', payload: { message: AgenticCopilotMessage; content: string }): void;
  (e: 'regenerate', message: AgenticCopilotMessage): void;
  (e: 'retry', turn: CopilotTurn): void;
  (e: 'navigate'): void;
  (e: 'clarify', choiceId: string): void;
  (e: 'quote', text: string): void;
}>();

const expanded = ref(false); // 过程默认收起，结论常显
const tick = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;

const RUNNING: string[] = ['planning', 'executing', 'awaiting_confirm', 'awaiting_clarify', 'compensating'];
const isRunning = computed(() => RUNNING.includes(props.turn.status));

/** 供操作条传出的消息对象（与 turn 字段保持同步） */
const userId = computed(() => props.turn.messageId ?? props.turn.id);
const userMessage = computed<AgenticCopilotMessage>(() => ({
  id: userId.value,
  role: 'user',
  content: props.turn.userText,
  at: props.turn.startedAt,
  parentId: props.turn.parentId,
  version: props.turn.version ?? 1,
  retryOf: props.turn.retryOf,
  editing: props.turn.editing,
  deleted: props.turn.deleted,
  editedAt: props.turn.editedAt,
}));
const assistantMessageId = computed(() => `assistant-${props.turn.id}`);
const assistantMessage = computed<AgenticCopilotMessage>(() => ({
  id: assistantMessageId.value,
  role: 'assistant',
  content: props.turn.assistantText ?? props.turn.outcome?.summary ?? '',
  at: props.turn.endedAt ?? props.turn.startedAt,
  parentId: props.turn.messageId ?? props.turn.id,
  version: props.turn.version ?? 1,
  retryOf: props.turn.retryOf,
}));

function timeLabel(at?: number): string {
  if (!at) return '';
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function startEdit() {
  emit('edit', { message: userMessage.value, content: props.turn.userText });
}
function submitEdit(text: string) {
  emit('resend', { message: userMessage.value, content: text });
}
function cancelEdit() {
  props.turn.editing = false;
}

const statusTone = computed(() => {
  if (props.turn.status === 'completed') return 'text-success';
  if (props.turn.status === 'failed') return 'text-destructive';
  if (props.turn.status === 'stopped') return 'text-muted-foreground';
  return 'text-primary';
});

const statusText = computed(() => {
  const t = props.turn;
  if (t.status === 'planning') return '正在规划…';
  if (t.status === 'executing') {
    const running = t.steps.find((s) => s.status === 'running');
    const done = t.steps.filter((s) => s.status === 'succeeded').length;
    return running
      ? `正在执行 ${stepLabel(running.action)} · 第 ${done + 1}/${t.steps.length} 步 · ${formatDuration(tick.value - t.startedAt)}`
      : `正在执行 · ${done} 步已完成 · ${formatDuration(tick.value - t.startedAt)}`;
  }
  if (t.status === 'awaiting_confirm') return '等待你确认';
  if (t.status === 'awaiting_clarify') return '等待你选择';
  if (t.status === 'compensating') return '正在回滚（Saga 补偿）…';
  if (t.status === 'failed') {
    return `✗ 失败${t.endedAt ? ` · 用时 ${formatDuration(t.endedAt - t.startedAt)}` : ''}`;
  }
  if (t.status === 'stopped') {
    // 停止不显示耗时（文档 §4 Q1）
    return `已停止 · ${t.steps.filter((s) => s.status === 'succeeded').length} 步完成`;
  }
  const parts = ['✓ 已完成'];
  if (t.endedAt) parts.push(`用时 ${formatDuration(t.endedAt - t.startedAt)}`);
  if (t.toolCalls) parts.push(`${t.toolCalls} 次工具调用`);
  return parts.join(' · ');
});

/** 折叠头摘要 = 当前步骤 + 已完成步数（文档 §4 Q3） */
const reasoningSummary = computed(() => {
  const running = props.turn.steps.find((s) => s.status === 'running');
  const done = props.turn.steps.filter((s) => s.status === 'succeeded').length;
  if (running) return `正在 ${stepLabel(running.action)} · 已找到/已完成 ${done} 步`;
  return `执行步骤 ${props.turn.steps.length} 个 · 完成 ${done} 个`;
});

onMounted(() => { if (isRunning.value) timer = setInterval(() => { tick.value = Date.now(); }, 1000); });
onUnmounted(() => { if (timer) clearInterval(timer); });
watch(isRunning, (v) => {
  if (v && !timer) timer = setInterval(() => { tick.value = Date.now(); }, 1000);
  if (!v && timer) { clearInterval(timer); timer = null; }
});
</script>
