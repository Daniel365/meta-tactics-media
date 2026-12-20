import { computed, reactive } from 'vue';
import { useRoute } from 'vue-router';
import { allCommands, type AppCommand } from './useCommands';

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
  '素材库怎么用？',
  '如何采集热点？',
  '带我去成稿环节',
  '现在能执行哪些命令？',
  '一稿多吃怎么操作？',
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

function systemPrompt(routePath: string): string {
  const title = stageTitleFor(routePath);
  const commands = allCommands.value
    .map((cmd) => `- ${cmd.id}：${cmd.title}${cmd.subtitle ? `（${cmd.subtitle}）` : ''} [${cmd.group}]${cmd.shortcut ? ` 快捷键 ${cmd.shortcut}` : ''}`)
    .join('\n');

  return `你是「元造梦媒」工作台的系统副驾，服务创作团队。你必须用中文回答，语气简洁、具体、可执行；像一个熟悉本系统每个环节的人，主动帮助用户理解和操作。

系统环节与定位：
- 今天从哪开始 /today：首页总览，快速进入常用工作。
- 选题 /sources：发现热点、采集素材线索、确定创作方向。
- 成稿 /writing：把选题和素材写成口播稿/文稿，支持改写和续写。
- 素材库 /library：集中管理图片、视频、音频和文稿素材；成稿环节可导入素材。
- 成片 /production：把文稿推进为视频产出，管理制作进度。
- 视频封面 /cover：为成片生成或选择封面图。
- 一稿多吃 /repurpose：把一篇稿件改写成多平台、多形式内容。
- 复盘 /publish：查看发布结果和数据表现，反哺下一轮选题。
- 任务与成果 /tasks：查看进行中的任务与已完成产出。
- 会员与积分 /billing、邀请奖励 /referral、工作台设置 /settings、技能管理 /skills、IP 风格 /styles、插件中心 /plugins、帮助 /help 为支撑功能。

当前页面：${routePath || '/'}${title ? `（${title}）` : ''}。回答时优先结合当前页面解释下一步。

系统命令（可建议用户执行，但不要编造列表外的命令ID）：
${commands}

输出协议：
1. 先用 1–3 句话直接回答问题，必要时给编号步骤。
2. 如果适合执行系统命令，单独一行写：建议操作：[命令ID]
3. 如果适合跳转页面，单独一行写：建议导航：/路径
4. 不确定就说不确定，并给出最接近的入口；绝不编造命令ID或路径。
5. 涉及删除、采集等危险/写操作时提醒用户需要二次确认。`;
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
    if (!question || state.loading) return;
    state.input = '';
    state.messages.push({ role: 'user', content: question });
    state.loading = true;
    state.error = '';

    const routePath = String(route?.path ?? '/');
    const history = state.messages.slice(0, -1).slice(-12);

    try {
      const res = await api.post<{ answer?: string }>('/copilot/chat', {
        message: question,
        history,
        system: systemPrompt(routePath),
        route: routePath,
        title: stageTitleFor(routePath),
      });
      state.messages.push({
        role: 'assistant',
        content: String(res?.answer ?? '暂时没有拿到回答，请稍后再试。'),
      });
    } catch (error) {
      state.error = error instanceof Error ? error.message : '请求失败';
      state.messages.push({
        role: 'assistant',
        content: '副驾连接暂时失败。你可以切到「命令」Tab 搜索并执行 24 条系统命令，也可以稍后再问。',
      });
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
    toggleCopilot,
    clearConversation,
    sendQuestion,
    stageTitleFor,
  };
}

export function copilotCommandAction(command: AppCommand) {
  return command.run;
}
