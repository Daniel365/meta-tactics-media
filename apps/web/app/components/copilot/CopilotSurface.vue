<template>
  <div
    class="flex min-h-0 flex-1 flex-col overflow-hidden"
    data-copilot-surface
    :data-variant="variant"
    :aria-busy="running ? 'true' : 'false'"
  >
    <!-- header -->
    <header v-if="showHeader" class="flex shrink-0 items-center gap-2.5 border-b border-border px-3.5 py-2.5">
      <div class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
        <Sparkles class="h-3.5 w-3.5" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 flex-1 gap-0.5">
        <h2 class="truncate text-[13px] font-semibold leading-tight">创作副驾</h2>
        <div class="flex items-center gap-1.5 truncate text-[10.5px] text-muted-foreground">
          <span class="truncate">{{ stageTitle || currentPath }}</span>
          <span v-if="copilot.planId.value" class="font-mono">· {{ copilot.planId.value.slice(-8) }}</span>
        </div>
      </div>

      <slot name="header-extra" />

      <button
        v-if="variant === 'dock'"
        type="button"
        class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="收起副驾（保留草稿）"
        title="收起（Esc）"
        @click="emit('collapse')"
      >
        <ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        v-else
        type="button"
        class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        aria-label="关闭副驾面板"
        title="关闭"
        @click="emit('close')"
      >
        <X class="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </header>

    <!-- 线程滚动区 -->
    <div
      ref="scrollRef"
      class="min-h-0 flex-1 select-text overflow-y-auto overscroll-contain px-3.5 py-3"
      data-copilot-thread
      @scroll.passive="onScroll"
    >
      <!-- 空态 -->
      <div v-if="!copilot.turns.value.length && !assistant.run.value && !assistant.error.value" class="grid place-content-center gap-4 py-6">
        <div class="grid justify-items-center gap-1.5 text-center">
          <div class="grid h-10 w-10 place-items-center rounded-2xl border border-primary/30 bg-primary/10 text-primary">
            <MessageSquareText class="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <p class="text-[13.5px] font-semibold">说一句话，我来替你执行</p>
          <p class="max-w-[420px] text-[11.5px] leading-relaxed text-muted-foreground">
            直接说目标就行：找素材、成稿，或者「做一期讲 AI 编程工具的短视频」整条流水线交给我。过程默认收起，需要你拍板时我会在对话里问。
          </p>
        </div>
        <div class="grid gap-1.5">
          <p class="px-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground/80">试试这样说</p>
          <button
            v-for="s in SUGGESTIONS"
            :key="s"
            type="button"
            class="group flex items-center gap-2 rounded-lg border border-border bg-secondary/30 px-2.5 py-1.5 text-left text-[12px] text-foreground/85 transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground"
            @click="onSuggestion(s)"
          >
            <ChevronRight class="h-3 w-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
            <span class="flex-1">{{ s }}</span>
          </button>
        </div>
      </div>

      <!-- turn 列表：Agent 轮次与助手 run 同一线程 -->
      <div v-else class="grid gap-3" role="log" aria-label="副驾对话与执行记录">
        <CopilotTurnBlock
          v-for="turn in copilot.turns.value"
          :key="turn.id"
          :turn="turn"
          :reasoning="turn.id === copilot.activeTurn.value?.id ? copilot.reasoning.value : []"
          @retry="onRetry"
          @navigate="onNavigate"
          @clarify="copilot.answerClarify"
          @copy="onCopy"
          @delete="onDelete"
          @edit="onEdit"
          @resend="onResend"
          @regenerate="onRegenerate"
          @quote="onQuote"
        />
        <AssistantConversationBlock v-if="assistant.run.value || assistant.error.value" @quote="onQuote" />
      </div>

      <!-- 回到底部 -->
      <button
        v-if="!atBottom && copilot.turns.value.length"
        type="button"
        class="sticky bottom-1 mx-auto mt-2 flex items-center gap-1 rounded-full border border-border bg-popover/95 px-2.5 py-1 text-[10.5px] text-muted-foreground shadow-md backdrop-blur transition-colors hover:text-foreground"
        @click="scrollToBottom(true)"
      >有新内容 · 回到底部</button>
    </div>

    <!-- 底部：确认卡 / 队列 / 输入 -->
    <div class="shrink-0 border-t border-border bg-secondary/15 px-2.5 pb-2 pt-2">
      <CopilotConfirmCard
        v-if="copilot.awaitingConfirm.value"
        class="mb-2"
        :confirm="copilot.awaitingConfirm.value"
        @decide="copilot.confirmAction"
      />
      <div v-if="copilot.state.error" class="mb-1 px-1 text-[11px] text-destructive">{{ copilot.state.error }}</div>

      <CopilotQueueDock
        class="mb-1.5"
        :items="copilot.queue.value"
        :busy="running"
        @remove="copilot.removeQueued"
        @edit="copilot.editQueued"
        @send-now="copilot.sendQueuedNow"
      />

      <CopilotComposer
        ref="composerRef"
        :variant="variant"
        :autofocus="autofocus"
        @escape="emit('collapse')"
        @focus-queue="composerRef?.focus()"
        @submitted="onSubmitted"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown, ChevronRight, MessageSquareText, Sparkles, X } from 'lucide-vue-next';
import { useAssistantRun } from '~/composables/useAssistantRun';
import { copilotStageTitle, useAgenticCopilot, type CopilotTurn, type AgenticCopilotMessage } from '~/composables/useAgenticCopilot';

const props = withDefaults(defineProps<{
  variant?: 'dock' | 'panel';
  showHeader?: boolean;
  autofocus?: boolean;
  stageTitle?: string;
}>(), {
  variant: 'dock',
  showHeader: true,
  autofocus: false,
  stageTitle: '',
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'collapse'): void;
  (e: 'navigate'): void;
}>();

const SUGGESTIONS = [
  '做一期讲 AI 编程工具的短视频，陪跑我一步步确认',
  '帮我找抖音，关于 codex 的，要最近的，低粉爆款',
  '找今天 gpt 6.3 的模型话题，选一个按我的习惯成稿',
  '打开素材库并导入这批链接',
  '带我去成稿页，新建空白稿',
];

const copilot = useAgenticCopilot();
const assistant = useAssistantRun();
const route = useRoute();
const scrollRef = ref<HTMLElement | null>(null);
const composerRef = ref<{ focus: () => void } | null>(null);

const currentPath = computed(() => String(route?.path ?? '/'));
const running = computed(() => ['submitted', 'streaming'].includes(copilot.phase.value));

/* ---------- 贴底才跟随（文档 §5.9 滚动规则） ---------- */
const atBottom = ref(true);
const THRESHOLD = 48;

function onScroll() {
  const el = scrollRef.value;
  if (!el) return;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= THRESHOLD;
}
function scrollToBottom(smooth = false) {
  const el = scrollRef.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  atBottom.value = true;
}
function followIfAtBottom() {
  if (atBottom.value) scrollToBottom(false);
}

// 新 turn / 新步骤 / 状态变化：只有用户本来就在底部才跟随
watch(() => copilot.turns.value.length, () => nextTick(followIfAtBottom));
watch(
  () => copilot.turns.value.map((t) => `${t.id}:${t.status}:${t.steps.length}`).join('|'),
  () => nextTick(followIfAtBottom),
);

async function onSuggestion(text: string) {
  if (await assistant.handleChat(text)) { nextTick(() => scrollToBottom(false)); return; }
  await copilot.submit(text);
}
watch(() => assistant.run.value?.status, () => nextTick(followIfAtBottom));

function onSubmitted() {
  // 用户已上滑时不抢位置（文档 §5.9：只有贴底才跟随）。
  // 新 turn 的插入由 watch 走 followIfAtBottom，同样只在贴底时生效。
  if (atBottom.value) nextTick(() => scrollToBottom(false));
}

function onRetry(turn: CopilotTurn) {
  void copilot.submit(turn.userText);
}
function onNavigate() { emit('navigate'); }

/* ---------- 消息操作事件透传（docs/COPILOT_ONE_SHOT_PIPELINE_RESEARCH.md §4.2）---------- */
function onCopy(message: AgenticCopilotMessage) { void copilot.copyMessage(message.id); }
function onDelete(message: AgenticCopilotMessage) { copilot.deleteMessage(message.id); }
function onEdit(payload: { message: AgenticCopilotMessage; content: string }) {
  copilot.setMessageEditing(payload.message.id, true);
}
function onResend(payload: { message: AgenticCopilotMessage; content: string }) {
  void copilot.editAndResend(payload.message.id, payload.content);
}
function onRegenerate(message: AgenticCopilotMessage) {
  void copilot.regenerateMessage(message.id);
}
/** 引用：把原文以 > 引用块填进输入框（保留已有草稿），聚焦等用户接着说 */
function onQuote(text: string) {
  const quoted = (text ?? '').trim().split('\n').map((line) => `> ${line}`).join('\n');
  if (!quoted) return;
  const draft = copilot.state.input.trim();
  copilot.state.input = draft ? `${quoted}\n\n${draft}` : `${quoted}\n\n`;
  nextTick(() => composerRef.value?.focus());
}

async function resetScroll() {
  await nextTick();
  scrollToBottom(false);
}

defineExpose({ resetScroll, focusComposer: () => composerRef.value?.focus(), scrollToBottom });
</script>
