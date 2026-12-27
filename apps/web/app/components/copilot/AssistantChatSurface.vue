<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-hidden" data-assistant-chat :aria-busy="chat.sending_count ? 'true' : 'false'">
    <header v-if="showHeader" class="flex shrink-0 items-center gap-2.5 border-b border-border px-3.5 py-2.5">
      <div class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
        <Sparkles class="h-3.5 w-3.5" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 flex-1 gap-0.5">
        <h2 class="truncate text-[13px] font-semibold leading-tight">AI 助手</h2>
        <span class="truncate text-[10.5px] text-muted-foreground">{{ subtitle }}</span>
      </div>
      <button
        type="button"
        class="grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        :aria-label="variant === 'dock' ? '收起助手' : '关闭助手'"
        @click="emit(variant === 'dock' ? 'collapse' : 'close')"
      >
        <component :is="variant === 'dock' ? ChevronDown : X" class="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </header>

    <div ref="scrollRef" class="min-h-0 flex-1 select-text overflow-y-auto overscroll-contain px-3.5 py-3" @scroll.passive="onScroll">
      <div v-if="!chat.messages.length && !chat.unlinkedActiveRuns.length" class="grid place-content-center gap-4 py-6">
        <div class="grid justify-items-center gap-1.5 text-center">
          <div class="grid h-10 w-10 place-items-center rounded-2xl border border-primary/30 bg-primary/10 text-primary">
            <MessageSquareText class="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <p class="text-[13.5px] font-semibold">说一句话，我来做</p>
          <p class="max-w-[420px] text-[11.5px] leading-relaxed text-muted-foreground">
            直接交代就行：找选题、成稿、成片，或者「做一条小红书+公众号」整条交给我。过程默认收起，花钱和发布前会在对话里问你。
          </p>
        </div>
        <div class="grid gap-1.5">
          <button
            v-for="s in SUGGESTIONS" :key="s" type="button"
            class="group flex items-center gap-2 rounded-lg border border-border bg-secondary/30 px-2.5 py-1.5 text-left text-[12px] text-foreground/85 transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground"
            @click="sendText(s)"
          >
            <ChevronRight class="h-3 w-3 shrink-0 text-muted-foreground group-hover:text-primary" aria-hidden="true" />
            <span class="flex-1">{{ s }}</span>
          </button>
        </div>
      </div>

      <div v-else class="grid gap-3" role="log" aria-label="AI 助手对话">
        <template v-for="m in chat.messages" :key="m.id">
          <div :class="m.role === 'user' ? 'flex justify-end' : 'flex justify-start'">
            <div
              class="max-w-[88%] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed sm:max-w-[78%]"
              :class="m.role === 'user' ? 'bg-primary text-primary-foreground' : 'border border-border bg-secondary/50'"
            >
              <p class="whitespace-pre-wrap break-words">{{ m.content }}</p>
            </div>
          </div>
          <AssistantRunCard v-if="m.run_id && chat.runs[String(m.run_id)]" :run-id="String(m.run_id)" />
        </template>
        <!-- 别处/定时发起的进行中活，也回到同一段对话里 -->
        <AssistantRunCard v-for="r in chat.unlinkedActiveRuns" :key="`active-${r.id}`" :run-id="r.id" />
        <p v-if="chat.sending_count" class="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 class="h-3.5 w-3.5 animate-spin" />正在想…可以继续说下一件，并行做。
        </p>
      </div>

      <button
        v-if="!atBottom && chat.messages.length" type="button"
        class="sticky bottom-1 mx-auto mt-2 flex items-center gap-1 rounded-full border border-border bg-popover/95 px-2.5 py-1 text-[10.5px] text-muted-foreground shadow-md backdrop-blur transition-colors hover:text-foreground"
        @click="scrollToBottom(true)"
      >有新内容 · 回到底部</button>
    </div>

    <div class="shrink-0 border-t border-border bg-secondary/15 px-2.5 pb-2 pt-2">
      <p v-if="error || chat.error" class="mb-1 px-1 text-[11px] text-destructive" role="alert">{{ error || chat.error }}</p>
      <div class="flex flex-col rounded-[14px] border border-border bg-card shadow-sm transition-colors focus-within:border-ring/60">
        <label class="sr-only" for="assistant-chat-input">跟 AI 助手说话</label>
        <textarea
          id="assistant-chat-input" ref="textareaRef" v-model="chat.draft" rows="1"
          aria-label="跟 AI 助手说话"
          placeholder="说目标就行，例如：做一条讲 AI 编程工具的小红书+公众号…"
          class="min-h-[36px] w-full resize-none bg-transparent pl-3.5 pr-2 pt-1 text-[13.5px] leading-[24px] outline-none placeholder:text-muted-foreground/70"
          style="max-height: 240px" autocomplete="off" spellcheck="false"
          @input="autoGrow" @keydown="onKeydown"
          @compositionstart="composing = true" @compositionend="onCompositionEnd"
        />
        <div class="flex items-center justify-between gap-3 px-2 pb-1 pt-0.5">
          <div class="flex min-w-0 items-center gap-2">
            <VoiceInput
              v-model="chat.draft" insert-mode="append" anchor="textarea"
              aria-label="语音输入" anchor-selector="#assistant-chat-input"
              @error="(msg: string) => notify(msg)"
            />
            <span class="truncate font-mono text-[10px] text-muted-foreground/75">Enter 发送 · ⇧↵ 换行</span>
          </div>
          <button
            type="button"
            class="grid h-[34px] w-[34px] shrink-0 translate-y-[-2px] place-items-center rounded-full transition-all disabled:cursor-default"
            :class="chat.draft.trim() ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'bg-secondary text-muted-foreground'"
            :disabled="!chat.draft.trim()" aria-label="发送" title="发送"
            @mousedown.prevent @click="sendText()"
          >
            <Loader2 v-if="chat.sending_count" class="h-4 w-4 animate-spin" aria-hidden="true" />
            <ArrowUp v-else class="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowUp, ChevronDown, ChevronRight, Loader2, MessageSquareText, Sparkles, X } from 'lucide-vue-next';
import { stageTitleFor } from '~/composables/useCopilot';
import { notify } from '~/composables/useSession';
import { useAssistantChatStore } from '~/stores/assistant-chat';

const props = withDefaults(defineProps<{
  variant?: 'dock' | 'panel';
  showHeader?: boolean;
  autofocus?: boolean;
}>(), { variant: 'dock', showHeader: true, autofocus: false });
const emit = defineEmits<{ (e: 'close'): void; (e: 'collapse'): void }>();

const SUGGESTIONS = [
  '做一条讲 AI 编程工具的小红书+公众号，做到待发布',
  '今天有什么选题值得做，挑一个成稿',
  '把当前这条推进到待发布',
  '记住：我主要做 AI 工具类内容，标题别太夸张',
];

const chat = useAssistantChatStore();
const route = useRoute();
const scrollRef = ref<HTMLElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const error = ref('');
const atBottom = ref(true);
const composing = ref(false);
let compositionTimer: ReturnType<typeof setTimeout> | null = null;

const subtitle = computed(() => {
  const title = stageTitleFor(String(route?.path ?? ''));
  const waiting = chat.waitingRuns.length;
  const active = chat.activeRuns.length;
  if (waiting) return `${waiting} 件等你确认`;
  if (active) return `${active} 件正在做`;
  return title ? `在${title}页 · 直接交代` : '直接交代，我来做';
});

function onScroll() {
  const el = scrollRef.value;
  if (!el) return;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
}
function scrollToBottom(smooth = false) {
  const el = scrollRef.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  atBottom.value = true;
}
watch(() => [chat.messages.length, chat.revision, chat.sending_count], async () => {
  if (!atBottom.value) return;
  await nextTick();
  scrollToBottom(false);
});

function context() {
  return {
    thread_id: String(route?.query?.content ?? route?.query?.threadId ?? '') || undefined,
    stage: stageTitleFor(String(route?.path ?? '')) || undefined,
  };
}
async function sendText(text?: string) {
  error.value = '';
  atBottom.value = true;
  try { await chat.send(text, context()); }
  catch (e: any) { error.value = e?.message ?? '发送失败'; }
  await nextTick();
  autoGrow();
  textareaRef.value?.focus();
}
function autoGrow() {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.max(36, Math.min(el.scrollHeight, 240))}px`;
  el.style.overflowY = el.scrollHeight > 240 ? 'auto' : 'hidden';
}
watch(() => chat.draft, async () => { await nextTick(); autoGrow(); });
function onCompositionEnd() {
  if (compositionTimer) clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => { composing.value = false; }, 80);
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); emit('collapse'); return; }
  if (e.key !== 'Enter' || e.repeat || e.shiftKey) return;
  if (e.isComposing || e.keyCode === 229 || composing.value) return;
  e.preventDefault();
  e.stopPropagation();
  void sendText();
}
async function resetScroll() { await nextTick(); scrollToBottom(false); }
defineExpose({ resetScroll, focusComposer: () => textareaRef.value?.focus(), scrollToBottom });
onMounted(async () => {
  void chat.refresh();
  await nextTick();
  autoGrow();
  scrollToBottom(false);
  if (props.autofocus) textareaRef.value?.focus();
});
</script>
