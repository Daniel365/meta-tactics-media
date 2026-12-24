<template>
  <!--
    Codex 式消息工具栏：挂在每条消息正下方的一排淡色图标，常显不藏 hover，
    hover 时加深。用户消息右对齐、助手消息左对齐由调用方决定。
    复制成功后图标短暂变对勾，给即时反馈（toast 之外再有一层）。
  -->
  <div
    class="copilot-message-actions pointer-events-auto flex shrink-0 items-center gap-0.5"
    :data-message-id="messageId"
    data-message-actions
    role="toolbar"
    :aria-label="`消息操作${labelSuffix ? `（${labelSuffix}）` : ''}`"
    @click.stop
    @mousedown.stop
  >
    <span v-if="timestamp" class="mr-1 text-[10.5px] tabular-nums text-muted-foreground/70">{{ timestamp }}</span>
    <button
      type="button"
      class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-40"
      :disabled="disabled"
      :aria-label="copied ? '已复制' : `复制${labelSuffix}`"
      :title="copied ? '已复制' : '复制'"
      @click.stop="onCopy"
    >
      <Check v-if="copied" class="h-3.5 w-3.5 text-success" aria-hidden="true" />
      <Copy v-else class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    <button
      v-if="showEdit"
      type="button"
      class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-40"
      :disabled="disabled"
      :aria-label="`编辑${labelSuffix}`"
      title="编辑"
      @click.stop="emit('edit')"
    >
      <Pencil class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    <button
      v-if="showQuote"
      type="button"
      class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-40"
      :disabled="disabled"
      :aria-label="`引用${labelSuffix}到输入框`"
      title="引用"
      @click.stop="emit('quote')"
    >
      <MessageSquareQuote class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    <button
      v-if="showResend"
      type="button"
      class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-40"
      :disabled="disabled"
      :aria-label="`重新发送${labelSuffix}`"
      title="重新发送"
      @click.stop="emit('resend')"
    >
      <Send class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    <button
      v-if="showRegenerate"
      type="button"
      class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-40"
      :disabled="disabled"
      :aria-label="`重新生成${labelSuffix}`"
      title="重新生成"
      @click.stop="emit('regenerate')"
    >
      <RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
    <button
      v-if="showDelete"
      type="button"
      class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-destructive disabled:opacity-40"
      :disabled="disabled"
      :aria-label="`删除${labelSuffix || '消息'}`"
      title="删除"
      @click.stop="emit('delete')"
    >
      <Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { Check, Copy, MessageSquareQuote, Pencil, RefreshCw, Send, Trash2 } from 'lucide-vue-next';

const props = withDefaults(defineProps<{
  messageId: string;
  variant?: 'user' | 'assistant';
  showEdit?: boolean;
  showResend?: boolean;
  showRegenerate?: boolean;
  showQuote?: boolean;
  showDelete?: boolean;
  disabled?: boolean;
  timestamp?: string;
  labelSuffix?: string;
}>(), {
  variant: 'user',
  showEdit: undefined,
  showResend: undefined,
  showRegenerate: undefined,
  showQuote: true,
  showDelete: true,
  disabled: false,
  timestamp: '',
  labelSuffix: '',
});

const emit = defineEmits<{
  (e: 'copy'): void;
  (e: 'delete'): void;
  (e: 'edit'): void;
  (e: 'quote'): void;
  (e: 'resend'): void;
  (e: 'regenerate'): void;
}>();

const showEdit = computed(() => props.showEdit ?? props.variant === 'user');
const showResend = computed(() => props.showResend ?? props.variant === 'user');
const showRegenerate = computed(() => props.showRegenerate ?? props.variant === 'assistant');

const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
function onCopy() {
  emit('copy');
  copied.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copied.value = false; }, 1600);
}
onUnmounted(() => { if (copiedTimer) clearTimeout(copiedTimer); });
</script>
