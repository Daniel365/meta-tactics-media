/**
 * 全局命令面板单例 store
 *
 * - 顶层只声明 reactive 状态与 computed，不依赖组件 setup 上下文；
 *   全局键盘监听由 Provider 在挂载时通过 installGlobalKeys() 注册 / 卸载。
 * - 命令注册表见 useCommands.ts；面板 UI 见 CommandPalette.vue。
 */
import type { AppCommand, CommandGroup } from './useCommands';
import { allCommands, COMMAND_GROUP_ORDER } from './useCommands';
import { openCopilot, closeCopilot, copilotIsOpen } from './useCopilot';

interface PaletteState {
  open: boolean;
  query: string;
  index: number;
  confirmId: string | null;
}

/** 模块级单例：任何组件、快捷键、插件调用都操作同一份状态 */
const state = reactive<PaletteState>({
  open: false,
  query: '',
  index: 0,
  confirmId: null,
});

const visibleCommands = computed<AppCommand[]>(() => {
  const q = state.query.trim().toLowerCase();
  return allCommands.value.filter((cmd) => {
    if (cmd.when && !cmd.when()) return false;
    if (!q) return true;
    const haystack = [cmd.title, cmd.subtitle ?? '', cmd.group, ...cmd.keywords].join(' ').toLowerCase();
    return q.split(/\s+/).every((part) => haystack.includes(part));
  });
});

/** 按 group 分组展示；组内顺序沿用注册表，空组不渲染 */
export const groupedCommands = computed<{ group: CommandGroup; items: AppCommand[] }[]>(() => {
  const groups = COMMAND_GROUP_ORDER.map((group) => ({
    group,
    items: visibleCommands.value.filter((cmd) => cmd.group === group),
  }));
  return groups.filter((g) => g.items.length > 0);
});

/** 扁平索引序列，供 ↑↓ 跨分组移动 */
const flatCommands = computed<AppCommand[]>(() => groupedCommands.value.flatMap((g) => g.items));

const clampIndex = () => {
  const max = Math.max(0, flatCommands.value.length - 1);
  if (state.index > max) state.index = max;
  if (state.index < 0) state.index = 0;
};

watch(flatCommands, clampIndex);

export const useCommandPalette = () => {
  const commands = computed(() => visibleCommands.value);

  const open = () => {
    state.open = true;
    state.index = 0;
    state.confirmId = null;
  };
  const close = () => {
    state.open = false;
    state.query = '';
    state.index = 0;
    state.confirmId = null;
  };
  const toggle = () => (state.open ? close() : open());

  const move = (delta: number) => {
    if (!flatCommands.value.length) return;
    state.index = (state.index + delta + flatCommands.value.length) % flatCommands.value.length;
  };

  /** 危险命令二次确认：第一次执行显示确认条，第二次真正运行 */
  const runCommand = async (command?: AppCommand | null) => {
    const cmd = command ?? flatCommands.value[state.index];
    if (!cmd) return;
    if (cmd.confirm && state.confirmId !== cmd.id) {
      state.confirmId = cmd.id;
      return;
    }
    state.confirmId = null;
    close();
    await cmd.run();
  };

  /** 全局键盘：Cmd/Ctrl+K 开关、Esc 关闭、↑↓ 移动、Enter 执行。
   *  面板 UI 打开时输入框的 keydown 会冒泡到 window，这里统一处理，避免双份监听。 */
  const onGlobalKeydown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && key === 'k' && !e.altKey) {
      e.preventDefault();
      // Cmd/Ctrl+K 现在打开对话式全局副驾；命令搜索保留为副驾的“命令”Tab。
      // 捕获阶段 stopPropagation，避免 AppTopbar 的素材搜索同时被触发。
      e.stopPropagation();
      if (typeof copilotIsOpen.value === 'boolean' && copilotIsOpen.value) closeCopilot();
      else openCopilot('chat');
      return;
    }
    // 副驾的命令 Tab 自行处理 Esc/↑↓/Enter；旧命令面板不再作为顶层入口。
    if (typeof copilotIsOpen.value === 'boolean' && copilotIsOpen.value) return;
    if (!state.open) return;
    if (key === 'escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (key === 'arrowdown') {
      e.preventDefault();
      move(1);
    } else if (key === 'arrowup') {
      e.preventDefault();
      move(-1);
    } else if (key === 'enter' && !e.isComposing) {
      e.preventDefault();
      void runCommand();
    }
  };

  const installGlobalKeys = () => {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('keydown', onGlobalKeydown, true);
    return () => window.removeEventListener('keydown', onGlobalKeydown, true);
  };

  return {
    state,
    commands,
    groupedCommands,
    currentIndex: computed(() => state.index),
    confirmId: computed(() => state.confirmId),
    open,
    close,
    toggle,
    move,
    runCommand,
    installGlobalKeys,
  };
};
