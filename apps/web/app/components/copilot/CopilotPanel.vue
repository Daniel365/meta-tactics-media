<template>
  <!-- 悬浮输入区（⌘J）：模态关闭时才出现；与模态同一份 store，不抢命令面板焦点 -->
  <CopilotDock v-if="!copilot.isOpen.value" />

  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-100 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="copilot.isOpen.value"
        class="fixed inset-0 z-[120] flex items-end justify-center bg-black/60 px-0 backdrop-blur-[2px] sm:items-start sm:px-4 sm:pt-[8vh]"
        :class="voice.isActive.value ? 'pointer-events-none' : 'pointer-events-auto'"
        @click.self="copilot.close()"
      >
        <div
          class="relative flex h-[90vh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-popover text-popover-foreground shadow-[0_24px_80px_-12px_rgba(0,0,0,0.6)] sm:h-auto sm:max-h-[82vh] sm:max-w-[820px] sm:rounded-2xl"
          role="dialog"
          aria-modal="true"
          aria-label="全局 Agentic Copilot"
          @keydown="onDialogKeydown"
        >
          <header class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
            <div class="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-primary/30 bg-primary/10 text-primary">
              <Sparkles class="h-[18px] w-[18px]" aria-hidden="true" />
            </div>
            <div class="grid min-w-0 flex-1 gap-0.5">
              <h2 class="truncate text-[14px] font-semibold leading-tight">元弈梦媒 · Agentic Copilot</h2>
              <div class="flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                <span class="truncate">当前：{{ currentTitle || currentPath }}</span>
                <span v-if="copilot.planId.value" class="font-mono">· {{ copilot.planId.value.slice(-8) }}</span>
              </div>
            </div>

            <div class="hidden shrink-0 items-center gap-0.5 rounded-lg border border-border bg-secondary/40 p-0.5 sm:flex">
              <button
                type="button"
                class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
                :class="!showAssistant && copilot.mode.value === 'chat' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="setMode('chat')"
              >Agent</button>
              <button
                type="button"
                class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
                :class="showAssistant ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="showAssistant = true"
              >助手</button>
              <button
                type="button"
                class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
                :class="!showAssistant && copilot.mode.value === 'commands' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="setMode('commands')"
              >命令</button>
            </div>

            <button
              type="button"
              class="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              aria-label="关闭副驾"
              title="关闭"
              @click="copilot.close()"
            >
              <X class="h-4 w-4" aria-hidden="true" />
            </button>
          </header>

          <!-- AI 助手 run：陪跑/一步到位、整单报价与逐阶段确认卡（复用本面板） -->
          <AssistantRunPanel v-if="showAssistant" class="min-h-0 flex-1" />

          <!-- Agent：turn 分层的线程 + 队列 + 发送/停止同位输入区 -->
          <CopilotSurface
            v-else-if="copilot.mode.value === 'chat'"
            ref="surfaceRef"
            class="min-h-0 flex-1"
            variant="panel"
            :show-header="false"
            :autofocus="true"
            @close="copilot.close()"
          />

          <!-- 命令 Tab：保留现有 useCommands 注册表；动作执行仍只来自 tool_calls -->
          <template v-else>
            <div class="flex items-center gap-2.5 border-b border-border px-4">
              <Search class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                ref="commandInputRef"
                v-model="palette.state.query"
                type="text"
                class="h-12 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground/70"
                placeholder="搜索命令、导航到任意页面…"
                aria-label="搜索命令"
                autocomplete="off"
                spellcheck="false"
                @keydown="onCommandKeydown"
              />
            </div>
            <div ref="commandListRef" class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
              <div v-for="section in palette.groupedCommands.value" :key="section.group" class="mb-1.5 last:mb-0">
                <div class="px-2.5 pb-1 pt-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/80">
                  {{ section.group }} · {{ section.items.length }}
                </div>
                <button
                  v-for="cmd in section.items"
                  :key="cmd.id"
                  type="button"
                  role="option"
                  :aria-selected="isActive(cmd)"
                  :class="[
                    'group flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                    isActive(cmd) ? 'bg-primary/10 text-foreground' : 'text-foreground/80 hover:bg-secondary/70',
                    cmd.danger && 'text-destructive',
                  ]"
                  @mouseenter="setActive(cmd)"
                  @click="selectCommand(cmd)"
                >
                  <span class="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-border bg-secondary/50 text-muted-foreground">
                    <component :is="cmd.icon" class="h-[15px] w-[15px]" />
                  </span>
                  <span class="grid min-w-0 flex-1 gap-0.5">
                    <span class="flex items-center gap-2 truncate text-[13px] font-medium leading-snug">
                      {{ cmd.title }}
                      <span v-if="cmd.danger" class="rounded border border-destructive/40 px-1 py-px font-mono text-[9px] uppercase tracking-wide">危险</span>
                    </span>
                    <span v-if="cmd.subtitle" class="truncate text-[11px] leading-snug text-muted-foreground">{{ cmd.subtitle }}</span>
                  </span>
                  <kbd v-if="cmd.shortcut" class="shrink-0 rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{{ cmd.shortcut }}</kbd>
                </button>
              </div>
              <div v-if="!palette.groupedCommands.value.length" class="grid min-h-[180px] place-items-center gap-2 py-8 text-center">
                <p class="text-[13px] font-medium">没有匹配的命令</p>
                <p class="text-[11.5px] text-muted-foreground">换个关键词试试，例如「选题」「采集」</p>
              </div>
            </div>
            <footer class="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-secondary/25 px-4 py-2.5 text-[10.5px] text-muted-foreground">
              <span><kbd class="rounded border border-border px-1 py-px font-mono">↑↓</kbd> 选择 · <kbd class="rounded border border-border px-1 py-px font-mono">↵</kbd> 执行 · <kbd class="rounded border border-border px-1 py-px font-mono">esc</kbd> 关闭</span>
              <span class="font-mono">{{ flatCount }} 条命令</span>
            </footer>
          </template>

          <div class="flex shrink-0 items-center justify-center gap-1 border-t border-border bg-secondary/20 py-1.5 sm:hidden">
            <button type="button" class="rounded-md px-3 py-1 text-[11px]" :class="!showAssistant && copilot.mode.value === 'chat' ? 'bg-background text-foreground' : 'text-muted-foreground'" @click="setMode('chat')">Agent</button>
            <button type="button" class="rounded-md px-3 py-1 text-[11px]" :class="showAssistant ? 'bg-background text-foreground' : 'text-muted-foreground'" @click="showAssistant = true">助手</button>
            <button type="button" class="rounded-md px-3 py-1 text-[11px]" :class="!showAssistant && copilot.mode.value === 'commands' ? 'bg-background text-foreground' : 'text-muted-foreground'" @click="setMode('commands')">命令</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { Search, Sparkles, X } from 'lucide-vue-next';
import type { AppCommand } from '~/composables/useCommands';
import { useCommandPalette, groupedCommands } from '~/composables/useCommandPalette';
import { copilotStageTitle, useAgenticCopilot } from '~/composables/useAgenticCopilot';
import { useVoiceAssistant } from '~/composables/useVoiceAssistant';

const copilot = useAgenticCopilot();
const voice = useVoiceAssistant();
const palette = useCommandPalette();
const route = useRoute();
const surfaceRef = ref<any>(null);
const commandInputRef = ref<HTMLInputElement | null>(null);
const commandListRef = ref<HTMLElement | null>(null);
/** AI 助手页签为面板本地状态，不改副驾 chat/commands 模式机 */
const showAssistant = ref(false);

const currentPath = computed(() => String(route?.path ?? '/'));
const currentTitle = computed(() => copilotStageTitle(currentPath.value));
const flatCommands = computed(() => groupedCommands.value.flatMap((g) => g.items));
const flatCount = computed(() => flatCommands.value.length);

const setMode = (mode: 'chat' | 'commands') => {
  showAssistant.value = false;
  copilot.setMode(mode);
  palette.state.query = '';
  palette.state.index = 0;
};
const isActive = (cmd: AppCommand) => flatCommands.value[palette.state.index]?.id === cmd.id;
const setActive = (cmd: AppCommand) => {
  const idx = flatCommands.value.findIndex((c) => c.id === cmd.id);
  if (idx >= 0) palette.state.index = idx;
};
const selectCommand = async (cmd: AppCommand) => {
  setActive(cmd);
  await palette.runCommand(cmd);
  copilot.close();
};

/** 模态形态才 trap 焦点；悬浮形态不 trap（文档 §5.10） */
const onDialogKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    copilot.close();
  }
};

const onCommandKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    copilot.close();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    e.stopPropagation();
    palette.move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    palette.move(-1);
  } else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    e.stopPropagation();
    void palette.runCommand();
    copilot.close();
  }
};

watch(() => copilot.isOpen.value, async (open, wasOpen) => {
  if (open && !wasOpen) {
    palette.state.query = '';
    palette.state.index = 0;
    await nextTick();
    if (!showAssistant.value && copilot.mode.value === 'chat') surfaceRef.value?.resetScroll?.();
    else if (!showAssistant.value) commandInputRef.value?.focus();
  }
});
watch(() => copilot.mode.value, async () => {
  await nextTick();
  if (showAssistant.value) return;
  if (copilot.mode.value === 'chat') surfaceRef.value?.focusComposer?.();
  else commandInputRef.value?.focus();
});
watch(() => palette.state.index, async () => {
  await nextTick();
  commandListRef.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
});
</script>
