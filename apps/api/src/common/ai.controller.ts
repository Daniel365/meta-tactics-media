import { Body, Controller, Post } from '@nestjs/common';
import { AiService } from './ai.service';

interface CopilotChatDto {
  message?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  system?: string;
  route?: string;
  title?: string;
  workspace_id?: string;
}

interface PolishDto {
  text?: string;
  mode?: string;
  fieldHint?: string;
  tone?: string;
  targetLength?: number;
}

@Controller('copilot')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** POST /api/copilot/polish — 输入框文案优化（语音转写增强语料用） */
  @Post('polish')
  async polish(@Body() body: PolishDto): Promise<{ text: string; source: 'model' | 'fallback'; mode: string }> {
    return this.ai.polish(String(body?.text ?? ''), {
      mode: body?.mode,
      fieldHint: body?.fieldHint,
      tone: body?.tone,
      targetLength: body?.targetLength,
    });
  }

  @Post('chat')
  async chat(@Body() body: CopilotChatDto): Promise<{ answer: string; source: 'model' | 'fallback' }> {
    const question = String(body?.message ?? '').trim();
    const route = String(body?.route ?? '').trim();
    const title = String(body?.title ?? '').trim();
    const history = Array.isArray(body?.history) ? body.history.slice(-12) : [];
    const system = String(body?.system ?? '').trim() ||
      '你是「元弈梦媒」系统副驾，熟悉选题、成稿、成片、封面、一稿多吃、复盘全链路；用中文简洁回答，并在适合时给出可执行建议。';

    const historyText = history
      .filter((item) => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
      .map((item) => `${item.role === 'user' ? '用户' : '助手'}：${item.content}`)
      .join('\n');

    const promptParts = [
      historyText ? `最近对话：\n${historyText}` : '',
      `当前页面：${route || '/'}${title ? `（${title}）` : ''}`,
      `用户问题：${question || '请介绍这个系统'}`,
      '请直接给出中文回答；如需建议操作，单独一行写「建议操作：[命令ID]」；如需建议跳转，单独一行写「建议导航：/路径」。',
    ];

    let answer = '';
    try {
      answer = await this.ai.chat(promptParts.filter(Boolean).join('\n\n'), system, 'copilot');
    } catch {
      answer = '';
    }

    if (!answer.trim()) {
      return { answer: this.fallback(question, route), source: 'fallback' };
    }
    return { answer: answer.trim(), source: 'model' };
  }

  private fallback(question: string, route: string): string {
    const q = `${question} ${route}`.toLowerCase();
    if (/素材|library|导入/.test(q)) {
      return '素材库用于集中管理你要用到的图片、视频、音频和文稿素材；可以在成稿环节导入素材，把资料变成可写作的上下文。\n建议操作：[nav.library]\n建议操作：[page.import]';
    }
    if (/热点|采集|sources|选题/.test(q)) {
      return '选题环节负责发现热点和确定创作方向。你可以先采集热点，再进入成稿环节写第一版。\n建议操作：[page.collect]\n建议操作：[nav.sources]';
    }
    if (/成稿|写稿|writing|文稿/.test(q)) {
      return '成稿环节用于把选题和素材整理成可发布的口播稿/文稿，支持改写、续写和风格统一。\n建议操作：[nav.writing]\n建议操作：[page.newDraft]';
    }
    if (/成片|production|视频/.test(q)) {
      return '成片环节把文稿转化为视频产出，可以接续管理制作进度和成果。\n建议操作：[nav.production]';
    }
    if (/封面|cover/.test(q)) {
      return '视频封面环节用于为成片生成或挑选封面图，提升点击吸引力。\n建议操作：[nav.cover]';
    }
    if (/多吃|repurpose|分发|复用/.test(q)) {
      return '一稿多吃把一个稿件改写成多平台、多形式内容，提高复用效率。\n建议操作：[nav.repurpose]';
    }
    if (/复盘|发布|publish|数据/.test(q)) {
      return '复盘环节用于查看发布结果和数据表现，再反哺下一轮选题。\n建议操作：[nav.review]';
    }
    if (/任务|成果|tasks/.test(q)) {
      return '任务与成果集中展示你的进行中任务和已完成产出，适合查看进度。\n建议操作：[nav.tasks]';
    }
    if (/命令|快捷|command|能做什么/.test(q)) {
      return '我可以回答系统用法，也可以直接帮你跳转或执行动作。当前常用命令包括采集热点、新建草稿、导入素材、切换主题、复制当前链接；在面板里切到「命令」Tab 可查看全部 24 条。\n建议操作：[page.collect]\n建议操作：[page.newDraft]';
    }
    if (/带我去|跳转|打开/.test(q)) {
      return '我可以带你去任意环节。常用入口：选题、成稿、成片、封面、一稿多吃、复盘；也可以用「命令」Tab 搜索具体页面。\n建议操作：[nav.sources]\n建议操作：[nav.writing]';
    }
    return `当前在「${route || '工作台'}」。我是元弈梦媒系统副驾，了解选题、成稿、成片、封面、一稿多吃、复盘全链路，也能帮你跳转和执行命令。你可以问「素材库怎么用」「如何采集热点」「带我去成稿环节」。\n建议操作：[nav.sources]\n建议操作：[nav.writing]`;
  }
}
