import { computed, reactive } from 'vue';
import { useRoute } from 'vue-router';
import type { AppCommand } from './useCommands';
import { useAssistantChatStore } from '~/stores/assistant-chat';

export type CopilotMode = 'chat' | 'commands';
export type CopilotMessage = { role: 'user' | 'assistant'; content: string };

type CopilotState = {
  open: boolean;
  mode: CopilotMode;
  messages: CopilotMessage[];
  input: string;
  loading: boolean;
  error: string;
};

const state = reactive<CopilotState>({
  open: false,
  mode: 'chat',
  messages: [],
  input: '',
  loading: false,
  error: '',
});

export const SUGGESTIONS = [
  '做一条讲 AI 编程工具的小红书+公众号，做到待发布',
  '今天有什么选题值得做，挑一个成稿',
  '把当前这条推进到待发布',
];

export const STAGE_TITLES: Record<string, string> = {
  '/today': '今天从哪开始',
  '/sources': '选题',
  '/writing': '成稿',
  '/library': '成稿 / 素材库',
  '/production': '成片',
  '/cover': '视频封面',
  '/repurpose': '一稿多吃',
  '/publish': '复盘',
  '/tasks': '任务与成果',
  '/billing': '会员与积分',
  '/referral': '邀请奖励',
  '/settings': '工作台设置',
  '/help': '帮助与产品手册',
  '/styles': 'IP 风格',
  '/plugins': '插件中心',
  '/skills': '技能管理',
};

export function stageTitleFor(routePath: string): string {
  if (STAGE_TITLES[routePath]) return STAGE_TITLES[routePath];
  const prefix = Object.keys(STAGE_TITLES)
    .sort((a, b) => b.length - a.length)
    .find((item) => routePath.startsWith(`${item}/`));
  return prefix ? STAGE_TITLES[prefix] : '';
}

/** 模块级入口：供全局快捷键 / 命令面板等无 setup 上下文处调用 */
export const copilotIsOpen = computed(() => state.open);
export function openCopilot(nextMode: CopilotMode = 'chat') {
  state.open = true;
  state.mode = nextMode;
  state.error = '';
}
export function closeCopilot() {
  state.open = false;
  state.loading = false;
}
export function toggleCopilot(nextMode: CopilotMode = 'chat') {
  if (state.open && state.mode === nextMode) closeCopilot();
  else openCopilot(nextMode);
}

export function useCopilot() {
  const api = useApi();
  const route = useRoute();
  const isOpen = computed(() => state.open);
  const mode = computed(() => state.mode);
  const messages = computed(() => state.messages);
  const loading = computed(() => state.loading);

  function clearConversation() {
    state.messages = [];
    state.error = '';
  }

  async function sendQuestion(text?: string) {
    const question = String(text ?? state.input).trim();
    if (!question) return;
    state.input = '';
    state.loading = true;
    state.error = '';
    try {
      // 对话式：后端自己判断直答还是开干，前端不分流
      await useAssistantChatStore().send(question, {
        thread_id: String(route?.query?.content ?? '') || undefined,
        stage: stageTitleFor(String(route?.path ?? '')) || undefined,
      });
    } catch (error) {
      state.error = error instanceof Error ? error.message : '请求失败';
    } finally {
      state.loading = false;
    }
  }

  return {
    state,
    isOpen,
    mode,
    messages,
    loading,
    suggestions: SUGGESTIONS,
    setMode: (next: CopilotMode) => { state.mode = next; },
    openCopilot,
    closeCopilot,
    close: closeCopilot,
    toggleCopilot,
    clearConversation,
    sendQuestion,
    stageTitleFor,
  };
}

export function copilotCommandAction(command: AppCommand) {
  return command.run;
}
