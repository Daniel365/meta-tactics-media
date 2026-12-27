<template>
  <Teleport to="body">
    <div
      ref="dockRef"
      class="fixed left-1/2 z-[92] -translate-x-1/2 transition-[width,transform] duration-200"
      :style="containerStyle"
      :data-state="expanded ? 'open' : 'pill'"
      :data-position="position"
      role="region"
      aria-label="AI 助手"
      @focusout="onFocusOut"
    >
      <!-- 展开态：完整 surface（与胶囊共用同一外壳，不重建 DOM 之外的 textarea 之外的东西） -->
      <div
        v-if="expanded"
        class="flex flex-col overflow-hidden rounded-[14px] border border-border bg-popover/95 shadow-[0_18px_60px_-16px_rgba(0,0,0,0.45)] backdrop-blur-md"
        :style="{ height: `${panelHeight}px` }"
        role="dialog"
        aria-modal="false"
        aria-label="AI 助手对话"
      >
        <AssistantChatSurface
          ref="surfaceRef"
          variant="dock"
          :autofocus="true"
          @collapse="collapse()"
          @close="collapse()"
        />
      </div>

      <CopilotPill
        v-else
        :text="chat.pillText"
        :waiting="chat.waitingRuns.length > 0"
        :running="chat.activeRuns.length > 0 || chat.sending_count > 0"
        @expand="expand()"
      />
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { useAssistantChatStore } from '~/stores/assistant-chat';

type DockPosition = 'center' | 'right' | 'docked';

const props = withDefaults(defineProps<{
  position?: DockPosition;
  /** 面板高度（px），窄屏自动收敛 */
  height?: number;
}>(), { position: 'center', height: 560 });

const chat = useAssistantChatStore();
const dockRef = ref<HTMLElement | null>(null);
const surfaceRef = ref<any>(null);

const expanded = ref(false);
const panelHeight = ref(props.height);
const coarsePointer = ref(false);

/** 收起条件（文档 §5.6）：空闲、无草稿、无队列、无待答交互 */
const canCollapse = computed(() => !chat.draft.trim() && chat.waitingRuns.length === 0);

const containerStyle = computed(() => {
  const base = { bottom: 'calc(env(safe-area-inset-bottom) + 12px)' };
  if (!expanded.value) return { ...base, width: 'auto' };
  return {
    ...base,
    width: 'min(calc(100vw - 32px), 720px)',
  };
});

/* ---------------- 展开 / 收起 ---------------- */

async function expand(focus = true) {
  expanded.value = true;
  await nextTick();
  panelHeight.value = Math.min(props.height, Math.max(320, window.innerHeight - 140));
  if (focus) surfaceRef.value?.focusComposer?.();
}

function collapse() {
  // Esc / 收起按钮：留草稿（不清 input）
  expanded.value = false;
}

/* 等你确认时展开；只是运行中不抢屏，胶囊一行状态就够 */
watch(() => chat.waitingRuns.length, (n, prev) => {
  if (n > 0 && n !== prev && !expanded.value) void expand(false);
});

/* 失焦收起：只处理「焦点真的移到了面板外的可聚焦元素」（键盘 Tab 场景）。
 * 拖选/点击面板内的纯文本时浏览器把 relatedTarget 置为 null，此时指针仍在面板内，
 * 绝不能收起——外部点击统一由下面的 pointerdown 监听判定。 */
let blurTimer: ReturnType<typeof setTimeout> | null = null;
function onFocusOut(e: FocusEvent) {
  if (coarsePointer.value) return;            // 移动端软键盘收起会触发 blur
  const next = e.relatedTarget as Node | null;
  if (!next) return;                          // 点/拖非聚焦文本：relatedTarget 为 null，保留面板
  if (dockRef.value?.contains(next)) return;  // 焦点仍在本面板内
  if (blurTimer) clearTimeout(blurTimer);
  blurTimer = setTimeout(() => {
    if (!expanded.value) return;
    if (!canCollapse.value) return;
    const active = document.activeElement;
    if (active && dockRef.value?.contains(active)) return;
    expanded.value = false;
  }, 120);
}

/* ---------------- 键盘：⌘J 聚焦/展开；Esc 收起 ---------------- */

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  const tag = node.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || node.isContentEditable) {
    // 副驾自己的输入框允许 ⌘J（聚焦幂等），其它输入框不抢
    return !dockRef.value?.contains(node);
  }
  return false;
}

function onKeydown(e: KeyboardEvent) {
  const meta = e.metaKey || e.ctrlKey;
  if (meta && !e.altKey && !e.shiftKey && (e.key === 'j' || e.key === 'J' || e.code === 'KeyJ')) {
    // 与命令面板/搜索共存：它们打开时不抢
    if (document.querySelector('[data-command-palette-root], [role="dialog"][aria-modal="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    if (expanded.value) surfaceRef.value?.focusComposer?.();
    else void expand(true);
    return;
  }
  if (e.key === 'Escape' && expanded.value) {
    if (!dockRef.value) return;
    // 只在焦点位于副驾内时处理，避免抢走别的弹层 Esc
    const active = document.activeElement;
    if (!active || !dockRef.value.contains(active)) return;
    e.preventDefault();
    e.stopPropagation();
    collapse();
  }
}

/* 点击面板外部才收起（pointerdown 先于 blur，不受 relatedTarget=null 干扰） */
function onPointerDown(e: PointerEvent) {
  if (!expanded.value || coarsePointer.value || !canCollapse.value) return;
  const target = e.target as Node | null;
  if (!target) return;
  if (dockRef.value?.contains(target)) return; // 面板内任何点击/拖选/滚动都不关
  if ((target as HTMLElement).closest?.('[data-command-palette-root]')) return;
  // 全局语音控制（顶栏按钮 / 监听浮层）不算“面板外点击”，避免语音交互收起副驾
  if ((target as HTMLElement).closest?.('[data-voice-button], [data-testid="voice-toggle"], [data-testid="voice-overlay"]')) return;
  expanded.value = false;
}

onMounted(() => {
  coarsePointer.value = window.matchMedia('(pointer: coarse)').matches;
  window.addEventListener('keydown', onKeydown, true);
  window.addEventListener('pointerdown', onPointerDown, true);
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('pointerdown', onPointerDown, true);
  if (blurTimer) clearTimeout(blurTimer);
});

defineExpose({ expand, collapse });
</script>
