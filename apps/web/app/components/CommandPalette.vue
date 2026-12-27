<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-100 ease-in"
      leave-to-class="opacity-0"
    >
      <!-- z-[119]：盖住顶栏 z-[115]/流水线胶囊 z-[114]/移动侧栏 z-[117]，低于 Dialog z-[120]/SideDrawer 与通知抽屉 z-[121] -->
      <div
        v-if="palette.state.open"
        class="fixed inset-0 z-[119] flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]"
        @click.self="close"
      >
        <Transition
          appear
          enter-active-class="transition duration-150 ease-out"
          enter-from-class="-translate-y-2 scale-[0.98] opacity-0"
        >
          <div
            class="flex max-h-[72vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-[0_24px_70px_-12px_rgba(0,0,0,0.55)]"
            role="dialog"
            aria-modal="true"
            aria-label="命令面板"
          >
            <!-- 搜索输入框 -->
            <div class="flex items-center gap-3 border-b border-border px-4">
              <Search class="h-[18px] w-[18px] shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <Input
                  ref="inputRef"
                  v-model="palette.query"
                  type="text"
                  class="h-14 bg-transparent text-[15px] placeholder:text-muted-foreground/70"
                  placeholder="命令：搜索命令、导航到任意页面…（⌘K 是我的 Agent）"
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="cmdk-listbox"
                  :aria-activedescendant="activeId"
                  autocomplete="off"
                  spellcheck="false"
                  smart
                  target-id="command.search"
                  :supports-ai="false"
                  field-hint="命令搜索"
                  @keydown="onKeydown"
                />
              </div>
              <kbd class="hidden shrink-0 rounded border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">esc</kbd>
            </div>

            <!-- 分组结果列表 -->
            <div id="cmdk-listbox" ref="listRef" class="min-h-[180px] flex-1 overflow-y-auto overscroll-contain px-2 py-2" role="listbox" aria-label="可用命令">
              <template v-if="groupedCommands.length">
                <div v-for="section in groupedCommands" :key="section.group" class="mb-1.5 last:mb-0">
                  <div class="px-2.5 pb-1 pt-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/80">
                    {{ section.group }} · {{ section.items.length }}
                  </div>
                  <button
                    v-for="cmd in section.items"
                    :key="cmd.id"
                    :id="`cmdk-${cmd.id}`"
                    type="button"
                    role="option"
                    :aria-selected="isActive(cmd)"
                    :class="[
                      'group flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors',
                      isActive(cmd) ? 'bg-primary/10 text-foreground' : 'text-foreground/80 hover:bg-secondary/70',
                      cmd.danger && 'text-destructive',
                    ]"
                    @mouseenter="setActive(cmd)"
                    @click="select(cmd)"
                  >
                    <span
                      :class="[
                        'grid h-8 w-8 shrink-0 place-items-center rounded-md border',
                        isActive(cmd) ? 'border-primary/30 bg-primary/15 text-primary' : 'border-border bg-secondary/50 text-muted-foreground group-hover:text-foreground',
                      ]"
                    >
                      <component :is="cmd.icon" class="h-[15px] w-[15px]" />
                    </span>
                    <span class="grid min-w-0 flex-1 gap-0.5">
                      <span class="flex items-center gap-2 truncate text-[13px] font-medium leading-snug">
                        {{ cmd.title }}
                        <span v-if="cmd.danger" class="rounded border border-destructive/40 px-1 py-px font-mono text-[9px] uppercase tracking-wide">危险</span>
                        <span v-if="isConfirming(cmd)" class="rounded border border-amber-500/50 bg-amber-500/10 px-1 py-px text-[10px] text-amber-500">确认执行？</span>
                      </span>
                      <span v-if="cmd.subtitle" class="truncate text-[11px] leading-snug text-muted-foreground">{{ cmd.subtitle }}</span>
                    </span>
                    <kbd v-if="cmd.shortcut" class="shrink-0 rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{{ cmd.shortcut }}</kbd>
                    <CornerDownLeft v-if="isActive(cmd)" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </button>
                </div>
              </template>

              <!-- 空态 -->
              <div v-else class="grid min-h-[180px] place-items-center gap-2 py-8 text-center">
                <div class="grid h-10 w-10 place-items-center rounded-xl border border-border bg-secondary/40 text-muted-foreground">
                  <Search class="h-4 w-4" />
                </div>
                <p class="text-[13px] font-medium">没有匹配的命令</p>
                <p class="text-[11.5px] text-muted-foreground">换个关键词试试，例如「选题」「采集」「主题」</p>
              </div>
            </div>

            <!-- 底部快捷键提示条 -->
            <footer class="flex items-center justify-between gap-3 border-t border-border bg-secondary/25 px-4 py-2.5 text-[10.5px] text-muted-foreground">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span class="flex items-center gap-1"><kbd class="rounded border border-border px-1 py-px font-mono">↑↓</kbd> 选择</span>
                <span class="flex items-center gap-1"><kbd class="rounded border border-border px-1 py-px font-mono">↵</kbd> 执行</span>
                <span class="flex items-center gap-1"><kbd class="rounded border border-border px-1 py-px font-mono">esc</kbd> 关闭</span>
                <span v-if="isConfirming(current)" class="text-amber-500">再次回车确认危险操作</span>
              </div>
              <span class="shrink-0 font-mono">{{ flatCount }} 条命令</span>
            </footer>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { CornerDownLeft, Search } from 'lucide-vue-next';
import type { AppCommand } from '~/composables/useCommands';
import { useCommandPalette, groupedCommands } from '~/composables/useCommandPalette';

const palette = useCommandPalette();
const inputRef = ref<{ focus: () => void } | null>(null);
const listRef = ref<HTMLElement | null>(null);

const flatCount = computed(() => groupedCommands.value.reduce((n, g) => n + g.items.length, 0));
const flatCommands = computed(() => groupedCommands.value.flatMap((g) => g.items));
const current = computed<AppCommand | null>(() => flatCommands.value[palette.state.index] ?? null);
const activeId = computed(() => (current.value ? `cmdk-${current.value.id}` : undefined));

const isActive = (cmd: AppCommand) => current.value?.id === cmd.id;
const isConfirming = (cmd: AppCommand | null) => Boolean(cmd && palette.confirmId.value === cmd.id);
const setActive = (cmd: AppCommand) => {
  const idx = flatCommands.value.findIndex((c) => c.id === cmd.id);
  if (idx >= 0) palette.state.index = idx;
};
const select = (cmd: AppCommand) => {
  setActive(cmd);
  void palette.runCommand(cmd);
};
const close = () => palette.close();

/** 输入框 keydown；window 层全局监听负责统一的 ↑↓/Enter/Esc 逻辑，这里处理输入相关特例 */
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Home') {
    e.preventDefault();
    palette.state.index = 0;
  } else if (e.key === 'End') {
    e.preventDefault();
    palette.state.index = Math.max(0, flatCommands.value.length - 1);
  }
};

/** 打开时自动聚焦输入框；查询变化后把选中项滚动进视野 */
watch(
  () => palette.state.open,
  async (open) => {
    if (!open) return;
    await nextTick();
    inputRef.value?.focus();
  },
);
watch(
  () => palette.state.index,
  async () => {
    await nextTick();
    listRef.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  },
);
</script>
