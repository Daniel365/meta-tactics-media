<template>
  <div class="w-full">
    <!-- 输入卡：圆角 14px、focus-within 描边（文档 §5.3） -->
    <div
      class="flex flex-col rounded-[14px] border border-border bg-card shadow-sm transition-colors focus-within:border-ring/60"
      :data-phase="phase"
    >
      <label class="sr-only" for="copilot-composer-input">给副驾下指令</label>
      <textarea
        id="copilot-composer-input"
        ref="textareaRef"
        v-model="draft"
        rows="1"
        :aria-label="'给副驾下指令'"
        :placeholder="placeholder"
        class="copilot-composer__input min-h-[36px] w-full resize-none bg-transparent pl-3.5 pr-2 pt-1 text-[13.5px] leading-[24px] outline-none placeholder:text-muted-foreground/70"
        style="max-height: 336px"
        autocomplete="off"
        spellcheck="false"
        @input="autoGrow"
        @keydown="onKeydown"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
      />

      <div class="flex items-center justify-between gap-3 px-2 pb-1 pt-0.5">
        <div class="flex min-w-0 items-center gap-2">
          <!-- 语音输入：独立组件，实时转写填入草稿；松手定稿不自动发送 -->
          <div class="relative shrink-0">
            <VoiceInput
              v-model="draft"
              insert-mode="append"
              anchor="textarea"
              aria-label="语音输入指令"
              anchor-selector="#copilot-composer-input"
              test-id="copilot-voice-btn"
              @error="(msg: string) => notify(msg)"
            />
          </div>
          <!-- 本轮规划模型：只覆盖这一轮，不改工作台路由配置 -->
          <CopilotModelPicker />
          <span class="truncate font-mono text-[10px] text-muted-foreground/75">
            <template v-if="running">Enter 停止排队中的新消息 · ⇧↵ 换行</template>
            <template v-else>Enter 发送 · ⇧↵ 换行 · ⌘J 聚焦</template>
          </span>
          <button
            v-if="queuedCount"
            type="button"
            class="shrink-0 rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
            :aria-label="`${queuedCount} 条消息排队中，查看队列`"
            @click="emit('focusQueue')"
          >{{ queuedCount }} 排队</button>
        </div>

        <!-- 发送 / 停止同位：同一个 34px 圆钮，按 phase 换图标与语义 -->
        <button
          ref="actionRef"
          type="button"
          class="grid h-[34px] w-[34px] shrink-0 translate-y-[-2px] place-items-center rounded-full transition-all disabled:cursor-default"
          :class="actionClass"
          :disabled="actionDisabled"
          :aria-label="actionLabel"
          :aria-disabled="actionDisabled ? 'true' : undefined"
          :title="actionLabel"
          @mousedown.prevent
          @click="onAction"
        >
          <Loader2 v-if="phase === 'submitted'" class="h-4 w-4 animate-spin" aria-hidden="true" />
          <Square v-else-if="running" class="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          <ArrowUp v-else class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- 无障碍：执行状态播报（不播秒数） -->
    <p class="sr-only" role="status" aria-live="polite">{{ liveText }}</p>
  </div>
</template>

<script setup lang="ts">
import { ArrowUp, Loader2, Square } from 'lucide-vue-next';
import { useAgenticCopilot } from '~/composables/useAgenticCopilot';
import { useAssistantRun } from '~/composables/useAssistantRun';
import { notify } from '~/composables/useSession';

const props = withDefaults(defineProps<{
  placeholder?: string;
  /** dock 形态：更紧凑、接管 ⌘J 聚焦 */
  variant?: 'panel' | 'dock';
  autofocus?: boolean;
}>(), {
  placeholder: '说目标就行，例如：做一期讲 AI 编程工具的短视频…', 
  variant: 'panel',
  autofocus: false,
});

const emit = defineEmits<{
  (e: 'escape'): void;
  (e: 'focusQueue'): void;
  (e: 'submitted'): void;
}>();

const copilot = useAgenticCopilot();
const assistant = useAssistantRun();
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const actionRef = ref<HTMLButtonElement | null>(null);

/** 本地 draft 与 store.input 双向保持一致（语音注入也走 store） */
const draft = computed({
  get: () => copilot.state.input,
  set: (v: string) => { copilot.state.input = v; },
});

const phase = copilot.phase;
const queuedCount = copilot.queuedCount;
const running = computed(() => phase.value === 'submitted' || phase.value === 'streaming');
const actionDisabled = computed(() => (running.value ? false : !copilot.state.input.trim()));

const actionClass = computed(() => {
  if (running.value) return 'bg-foreground text-background hover:bg-foreground/90';
  if (actionDisabled.value) return 'bg-secondary text-muted-foreground';
  return 'bg-primary text-primary-foreground hover:bg-primary/90';
});

const actionLabel = computed(() => {
  if (phase.value === 'submitted') return '正在提交，点击停止';
  if (phase.value === 'streaming') return '停止执行（保留已输入内容）';
  if (actionDisabled.value) return '发送（请输入内容后可用）';
  return '发送';
});

const liveText = computed(() => {
  if (phase.value === 'submitted') return '正在提交给副驾';
  if (phase.value === 'streaming') return `副驾正在执行${copilot.currentAction.value ? ` ${copilot.currentAction.value}` : ''}`;
  if (phase.value === 'stopped') return '已停止，已输入内容保留';
  if (queuedCount.value) return `${queuedCount.value} 条消息排队中`;
  // 空闲时播报上一轮的结果（含失败），保证读屏用户能听到终态
  const last = copilot.lastTurn.value;
  if (last) {
    if (last.status === 'failed') return '上一轮执行失败，可在结论卡查看原因';
    if (last.status === 'completed' && last.steps.length) {
      const done = last.steps.filter((s) => s.status === 'succeeded').length;
      return `已执行完成，成功 ${done} 步`;
    }
  }
  return '';
});

/** 多行自适应：先归零再量 scrollHeight，夹在 36–336 之间（文档 §5.3） */
function autoGrow() {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  const next = Math.max(36, Math.min(el.scrollHeight, 336));
  el.style.height = `${next}px`;
  el.style.overflowY = el.scrollHeight > 336 ? 'auto' : 'hidden';
}

watch(() => copilot.state.input, async () => { await nextTick(); autoGrow(); });

/* ---------------- IME 防护 ---------------- */
const composing = ref(false);
let compositionTimer: ReturnType<typeof setTimeout> | null = null;

function onCompositionStart() {
  composing.value = true;
  if (compositionTimer) clearTimeout(compositionTimer);
}
function onCompositionEnd() {
  // Safari 在 compositionend 之后紧跟一次 Enter，用 80ms 兜住
  if (compositionTimer) clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => { composing.value = false; }, 80);
}
function isComposing(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229 || composing.value;
}

async function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    emit('escape');
    return;
  }
  if (e.key !== 'Enter') return;
  // 长按 Enter：repeat 事件一律吞掉，避免连发
  if (e.repeat) {
    e.preventDefault();
    return;
  }
  // 中文输入法选词回车：不发送
  if (isComposing(e)) return;
  if (e.shiftKey) return; // 换行交给浏览器原生行为
  e.preventDefault();
  e.stopPropagation();
  const steer = e.metaKey || e.ctrlKey;
  await doSubmit(steer);
}

async function doSubmit(steer = false) {
  const text = copilot.state.input.trim();
  if (!text) {
    textareaRef.value?.focus();
    return;
  }
  // 流水线意图与进行中任务的自然回复走助手内核，其余走 Agent 对话
  if (await assistant.handleChat(text)) {
    copilot.state.input = '';
  } else {
    await copilot.submit(text, { steer });
  }
  emit('submitted');
  await nextTick();
  autoGrow();
  // 焦点不丢：发送后仍在输入框
  textareaRef.value?.focus();
}

async function onAction() {
  if (running.value) {
    copilot.abortTurn();
    await nextTick();
    textareaRef.value?.focus();
    return;
  }
  if (actionDisabled.value) {
    textareaRef.value?.focus();
    return;
  }
  await doSubmit();
}

function focus() {
  textareaRef.value?.focus();
}

defineExpose({ focus, autoGrow });

onMounted(async () => {
  await nextTick();
  autoGrow();
  if (props.autofocus) textareaRef.value?.focus();
});
</script>
