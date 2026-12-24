/**
 * Agentic Copilot 前端 Action Registry（唯一动作真源）
 *
 * 设计约束：
 * - 只执行这里注册过的原子动作；模型/后端返回的未知动作一律拒绝。
 * - executor 在调用时才取桥接与 API，避免模块初始化触碰 Nuxt setup 上下文。
 * - write/danger 动作通过 confirmRequired 标记，由 UI 二次确认后执行。
 */
import {
  allCommands,
  getCommandBridge,
  type AppCommand,
  type CommandBridge,
} from './useCommands';
import {
  applySourcesFilterFromCopilot,
  SOURCE_PLATFORMS,
  type SourcesFilterBridgeParams,
} from './useSourcesFilter';
import { normalizeRatio, SCENE_CONFIG, configForScene } from '~/constants/catalog';

/**
 * 文档 §4.2 首批 16 个原子动作（这里含 saveSource 扩展，共 17 个；
 * 前端只认本注册表内的动作名，未知 tool_call 一律忽略）。
 * confirmRequired=true：collect、generateDraft（写操作/消耗额度）。
 */
export type AgentActionType =
  | 'navigate'
  | 'setFilter'
  | 'searchTopics'
  | 'selectTopic'
  | 'collect'
  | 'saveSource'
  | 'generateDraft'
  | 'saveDraft'
  | 'newDraft'
  | 'importMaterials'
  | 'produceVideo'
  | 'cancelProduction'
  | 'refresh'
  | 'toggleTheme'
  | 'copyUrl'
  | 'voiceStart'
  | 'voiceStop'
  | 'clarify'
  | 'notify';

export interface ClarifyOption {
  id: string;
  label: string;
  description?: string;
}

export interface CopilotActionContext {
  api: ReturnType<typeof useApi>;
  workspaceId?: string;
  routePath: string;
  [key: string]: unknown;
}

export interface CopilotActionResult {
  ok: boolean;
  data?: Record<string, any>;
  error?: string;
  /** 交给 UI：澄清选项卡片 */
  clarify?: { question: string; context?: string; options: ClarifyOption[] };
  /** 交给 UI：需要二次确认的动作描述 */
  confirm?: { title: string; detail: string };
  /** 等待用户补充/确认，不回填 tool_result */
  deferred?: boolean;
}

export interface CopilotActionDefinition {
  name: AgentActionType;
  confirmRequired: boolean;
  run: (params: Record<string, any>, ctx: CopilotActionContext) => Promise<CopilotActionResult> | CopilotActionResult;
}

export interface CopilotVoiceBridge {
  start: (opts?: { lang?: string; continuous?: boolean }) => Promise<string> | string;
  stop: () => Promise<string> | string;
}
let voiceBridge: CopilotVoiceBridge | null = null;
export function registerCopilotVoiceBridge(bridge: CopilotVoiceBridge | null) {
  voiceBridge = bridge;
}
/** 语音桥接统一收敛为 Promise<string>，避免 void/undefined 进入 tool_result */
const voiceText = async (value: Promise<string> | string | void | null | undefined): Promise<string> => {
  const text = await Promise.resolve(value);
  return typeof text === 'string' ? text.trim() : '';
};

const value = (v: unknown): string => String(v ?? '').trim();
const bool = (v: unknown, fallback = false): boolean => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return /^(1|true|yes)$/i.test(v.trim());
  return fallback;
};
const num = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const arrayOfStrings = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map((item) => value(item)).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);
  return [];
};

/** 从「AI 或用户」的描述中提取一组话题候选（统一 tool_result 结构） */
function topicsFromPayload(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.topics)) return payload.topics;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function topicsFromCurrentPage(ctx: CopilotActionContext, params: Record<string, any>): any[] {
  const raw = (window as any).__METADREAM_COPILOT_TOPICS__;
  let topics = topicsFromPayload(raw);
  if (!topics.length) {
    try {
      topics = topicsFromPayload(JSON.parse(sessionStorage.getItem('metadream:copilot:topics') ?? '[]'));
    } catch {
      topics = [];
    }
  }
  const keyword = value(params.keyword).toLowerCase();
  if (keyword) {
    const filtered = topics.filter((t: any) =>
      `${t.title ?? ''} ${t.reason ?? ''} ${t.author ?? ''}`.toLowerCase().includes(keyword),
    );
    if (filtered.length) topics = filtered;
  }
  const platforms = arrayOfStrings(params.platforms);
  if (platforms.length) {
    const allowed = new Set(platforms.map((p) => {
      const found = SOURCE_PLATFORMS.find((x) => x.key === p || x.label === p);
      return found?.key ?? p;
    }));
    const filtered = topics.filter((t: any) => allowed.has(t.platform ?? t.source));
    if (filtered.length) topics = filtered;
  }
  return topics.slice(0, Math.max(1, Math.min(20, num(params.limit, 5))));
}

function setSelectedTopic(topic: any) {
  if (typeof window === 'undefined') return;
  (window as any).__METADREAM_COPILOT_SELECTED_TOPIC__ = topic;
  try {
    sessionStorage.setItem('metadream:copilot:selected-topic', JSON.stringify(topic));
  } catch {
    /* noop */
  }
  window.dispatchEvent(new CustomEvent('metadream:copilot:topic-selected', { detail: topic }));
}

function getSelectedTopic(): any {
  if (typeof window !== 'undefined') {
    const live = (window as any).__METADREAM_COPILOT_SELECTED_TOPIC__;
    if (live) return live;
    try {
      const saved = sessionStorage.getItem('metadream:copilot:selected-topic');
      if (saved) return JSON.parse(saved);
    } catch {
      /* noop */
    }
  }
  return null;
}

function findCommand(id: string): AppCommand | undefined {
  return allCommands.value.find((cmd) => cmd.id === id);
}

function bridge(): CommandBridge {
  return getCommandBridge();
}

/** 16 动作注册表（服务端 schema 与前端执行器一一对应；saveSource 为第 6 项） */
export const COPILOT_ACTIONS: Record<AgentActionType, CopilotActionDefinition> = {
  navigate: {
    name: 'navigate',
    confirmRequired: false,
    async run(params) {
      const path = value(params.path);
      if (!path.startsWith('/')) return { ok: false, error: 'navigate.path 必须是应用内路径' };
      // 已迁后台的管理面：副驾不再导航过去（前台只剩迁移说明页）
      if (/^\/(system\/settings|models|skills|plugins)(\/|$|\?)/.test(path)) {
        return { ok: false, error: '该功能已迁移到后台管理（3102），前台不再开放' };
      }
      await bridge().navigate(path);
      return { ok: true, data: { path } };
    },
  },
  setFilter: {
    name: 'setFilter',
    confirmRequired: false,
    async run(params) {
      const patch = params as SourcesFilterBridgeParams;
      // navigate→setFilter 组合里，sources.vue 挂载注册 bridge 是异步的；短轮询等待。
      let applied = applySourcesFilterFromCopilot(patch);
      if (!applied) {
        for (let i = 0; i < 20 && !applied; i++) {
          await new Promise((r) => setTimeout(r, 50));
          applied = applySourcesFilterFromCopilot(patch);
        }
      }
      if (!applied) {
        return { ok: false, error: '当前页尚未注册筛选桥接，请先打开选题页' };
      }
      return { ok: true, data: { applied: true, params: patch } };
    },
  },
  searchTopics: {
    name: 'searchTopics',
    confirmRequired: false,
    async run(params, ctx) {
      const keyword = value(params.keyword);
      const limit = Math.max(1, Math.min(20, num(params.limit, 5)));
      let topics = topicsFromCurrentPage(ctx, { ...params, limit });
      if (!topics.length && ctx.workspaceId) {
        try {
          const res = await ctx.api.post(`/workspaces/${ctx.workspaceId}/sources/topics`, { keyword });
          topics = topicsFromPayload(res);
        } catch {
          topics = [];
        }
      }
      if (!topics.length && ctx.workspaceId) {
        const sources = await ctx.api.get(`/workspaces/${ctx.workspaceId}/sources`);
        topics = topicsFromPayload(sources)
          .map((s: any) => ({ id: s.id, sourceId: s.id, title: s.title, reason: s.reason ?? `${s.author ?? ''} · ${s.likes ?? 0} 赞`, platform: s.platform, url: s.url, cover_url: s.cover_url }))
          .filter((t: any) => !keyword || `${t.title ?? ''} ${t.reason ?? ''}`.toLowerCase().includes(keyword.toLowerCase()));
      }
      topics = topics.slice(0, limit);
      if (typeof window !== 'undefined') {
        (window as any).__METADREAM_COPILOT_TOPICS__ = topics;
        try { sessionStorage.setItem('metadream:copilot:topics', JSON.stringify(topics)); } catch { /* noop */ }
      }
      if (!topics.length) return { ok: false, error: `未找到与「${keyword}」相关的选题候选（零结果不算成功）`, data: { topics, count: 0, keyword } };
      return { ok: true, data: { topics, count: topics.length, keyword } };
    },
  },
  selectTopic: {
    name: 'selectTopic',
    confirmRequired: false,
    async run(params, ctx) {
      const sourceId = value(params.sourceId) || value(params.topicId);
      if (!sourceId) return { ok: false, error: 'selectTopic.sourceId 缺失' };
      let topics = topicsFromCurrentPage(ctx, { keyword: '', limit: 20 });
      const topic = topics.find((t: any) => String(t.id ?? t.sourceId) === sourceId);
      // 找不到真实候选不拼造 topic：id 必须来自真实查询
      if (!topic) return { ok: false, error: `选题 ${sourceId} 不在真实候选中，未选中` };
      setSelectedTopic(topic);
      return { ok: true, data: { selected: topic, reason: value(params.reason) } };
    },
  },
  collect: {
    name: 'collect',
    confirmRequired: true,
    async run(params, ctx) {
      const keywords = arrayOfStrings(params.keywords).join(', ');
      // 采集入口：复用命令桥接（page.collect → /sources?action=collect），保留现有页面表单与积分校验。
      bridge().startCollect();
      // 可选直连 API：显式指定 apiOnly 且 workspace 就绪时调用后端采集接口。
      if (bool(params.apiOnly) && ctx.workspaceId) {
        const result = await ctx.api.post(`/workspaces/${ctx.workspaceId}/sources/collect`, {
          keywords,
          limit: Math.max(1, Math.min(100, num(params.limit, 10))),
        });
        return { ok: true, data: { started: true, keywords, result } };
      }
      // 只打开采集页不算采集完成：明示未执行，禁止假成功
      return { ok: false, error: '已打开采集页但尚未真正采集（需在采集页确认或走 apiOnly 直连），未回报完成', data: { opened: true, keywords, collected: false } };
    },
  },
  saveSource: {
    name: 'saveSource',
    confirmRequired: false,
    async run(params, ctx) {
      const sourceId = value(params.sourceId);
      if (!sourceId) return { ok: false, error: 'saveSource.sourceId 缺失' };
      if (!ctx.workspaceId) return { ok: false, error: '工作区未就绪' };
      const result = await ctx.api.post(`/workspaces/${ctx.workspaceId}/sources/${encodeURIComponent(sourceId)}/save`, {});
      return { ok: true, data: { sourceId, result } };
    },
  },
  generateDraft: {
    name: 'generateDraft',
    confirmRequired: true,
    async run(params, ctx) {
      const topic = getSelectedTopic();
      const mode = ['rewrite', 'original', 'continuation'].includes(value(params.mode)) ? value(params.mode) : 'original';
      const title = value(params.title) || value(topic?.title) || value(params.topicId) || 'AI 选题成稿';
      const goals = arrayOfStrings(params.goals);
      const query = new URLSearchParams({ mode, topic: title });
      if (topic?.id || params.topicId) query.set('source', value(topic?.id ?? params.topicId));
      if (goals.length) query.set('pkg', encodeURIComponent(JSON.stringify({ goals, styleProfileId: value(params.styleProfileId) })));
      await bridge().navigate(`/writing?${query.toString()}`);
      // 成片链需要真实正文：显式 apiOnly（或后续 produceVideo 要 script）时直连写作接口并回填 body。
      const needBody = bool(params.apiOnly) || bool(params.returnBody);
      if (needBody && ctx.workspaceId) {
        const created = await ctx.api.post(`/workspaces/${ctx.workspaceId}/writing`, {
          mode,
          title,
          topic: title,
          goal: goals.join('；') || '更适合口播',
          text: '',
          source_id: value(topic?.id ?? params.topicId) || undefined,
          styleProfileId: value(params.styleProfileId) || undefined,
        });
        // 写作接口异步：先拿 job_id，短轮询到正文；失败则回退成仅导航。
        let body = String(created?.body ?? '');
        let contentId = value(created?.content_id ?? created?.id);
        if (!body && created?.job_id && ctx.workspaceId) {
          for (let i = 0; i < 60 && !body; i++) {
            await new Promise((r) => setTimeout(r, 500));
            try {
              const job = await ctx.api.get(`/workspaces/${ctx.workspaceId}/jobs/${created.job_id}`);
              if (job?.status === 'success') {
                const res = job.result ?? {};
                body = String(res?.content?.body ?? res?.body ?? '');
                contentId = value(res?.content?.content_id ?? res?.content_id ?? contentId);
              } else if (job?.status === 'failed' || job?.status === 'cancelled') {
                break;
              }
            } catch { /* 继续轮询 */ }
          }
        }
        return {
          ok: true,
          data: { navigated: true, mode, title, topicId: value(params.topicId) || topic?.id, body, contentId, hasBody: Boolean(body) },
        };
      }
      // 只导航到写作页不算成稿完成：明示未生成正文，禁止假成功
      return { ok: false, error: '已打开写作页但尚未生成正文（需在写作页确认生成或走 apiOnly 直连），未回报成稿完成', data: { navigated: true, mode, title, topicId: value(params.topicId) || topic?.id, body: '', hasBody: false } };
    },
  },
  saveDraft: {
    name: 'saveDraft',
    confirmRequired: false,
    async run(params, ctx) {
      const contentId = value(params.contentId);
      const body = value(params.body);
      if (!contentId || !body) return { ok: false, error: 'saveDraft 需要 contentId 与 body' };
      if (!ctx.workspaceId) return { ok: false, error: '工作区未就绪' };
      const res = await ctx.api.post(`/workspaces/${ctx.workspaceId}/contents/${encodeURIComponent(contentId)}/revisions`, { body });
      return { ok: true, data: { contentId, saved: res } };
    },
  },
  newDraft: {
    name: 'newDraft',
    confirmRequired: false,
    async run() {
      await bridge().newDraft();
      return { ok: true, data: { opened: true } };
    },
  },
  importMaterials: {
    name: 'importMaterials',
    confirmRequired: false,
    async run(params, ctx) {
      const urls = arrayOfStrings(params.urls);
      if (urls.length && ctx.workspaceId) {
        const res = await ctx.api.post(`/workspaces/${ctx.workspaceId}/sources/import`, { urls });
        return { ok: true, data: { imported: urls.length, result: res } };
      }
      bridge().openImport();
      return { ok: true, data: { opened: true, urls } };
    },
  },
  produceVideo: {
    name: 'produceVideo',
    confirmRequired: true,
    async run(params, ctx) {
      if (!ctx.workspaceId) return { ok: false, error: '工作区未就绪' };
      const topic = getSelectedTopic();
      const script = value(params.script);
      // script 允许 {{generateDraft.body}} 模板：执行器已把真实正文回填进 params，这里再兜一层。
      const cleanScript = script.replace(/\{\{[^}]+\}\}/g, '').trim();
      if (!cleanScript) {
        return { ok: false, error: '缺少口播稿正文，请先生成稿件再成片' };
      }
      const videoScene = SCENE_CONFIG.video;
      const requestedRatio = normalizeRatio(value(params.ratio) || videoScene.defaults.ratio);
      // 只在场景允许的画幅集合内接受，非法回落默认；清晰度/模型按场景契约校验并透传
      const ratio = (videoScene.ratios as readonly string[]).includes(requestedRatio) ? requestedRatio : videoScene.defaults.ratio;
      const requestedModel = value(params.model);
      const model = (videoScene.models as readonly string[]).includes(requestedModel) ? requestedModel : videoScene.defaults.model;
      const allowedRes = (model ? configForScene('video', model as any).resolutions.video : videoScene.resolutions.video) ?? [];
      const requestedRes = value(params.resolution) || videoScene.defaults.resolution;
      const resolution = (allowedRes as readonly string[]).includes(requestedRes) ? requestedRes : videoScene.defaults.resolution;
      const title = value(params.title).replace(/\{\{[^}]+\}\}/g, '').trim() || value(topic?.title) || '一句话成片';
      const contentId = value(params.contentId);
      const topicId = value(params.topicId);
      const sourceType = contentId ? 'content' : topicId ? 'topic' : 'sentence';
      const res = await ctx.api.post(`/workspaces/${ctx.workspaceId}/production/jobs`, {
        script: cleanScript,
        title,
        ratio,
        resolution,
        model,
        // 模型没指定音色就不传，由后端按工作台默认解析（→ 全局 → 内置兜底）；
        // 前端别自己填死一个 key，否则用户改了默认音色这里还在用旧值。
        voice: value(params.voice) || undefined,
        source_id: contentId || topicId || undefined,
        source_type: sourceType,
        content_id: contentId || undefined,
        topic_id: topicId || undefined,
      });
      const jobId = value(res?.id ?? res?.job_id);
      // 带参跳回成片页：任务角标 + 来源预填，结果卡也能复用同一条深链
      const query = new URLSearchParams({ job: jobId, source: sourceType, title });
      if (contentId) query.set('content', contentId);
      if (topicId) query.set('topic', topicId);
      const deepLink = `/production?${query.toString()}`;
      if (typeof window !== 'undefined') {
        (window as any).__METADREAM_COPILOT_LAST_JOB__ = jobId;
        (window as any).__METADREAM_COPILOT_LAST_DEEP_LINK__ = deepLink;
        (window as any).__METADREAM_COPILOT_LAST_PRODUCE__ = { jobId, contentId, topicId, title };
      }
      await bridge().navigate(deepLink);
      return { ok: true, data: { jobId, ratio, title, chars: cleanScript.length, deepLink, contentId, topicId } };
    },
  },
  cancelProduction: {
    name: 'cancelProduction',
    confirmRequired: false,
    async run(params, ctx) {
      const jobId = value(params.jobId);
      if (!jobId) return { ok: false, error: 'cancelProduction.jobId 缺失' };
      if (!ctx.workspaceId) return { ok: false, error: '工作区未就绪' };
      await ctx.api.del(`/workspaces/${ctx.workspaceId}/production/jobs/${encodeURIComponent(jobId)}`);
      return { ok: true, data: { jobId, cancelled: true } };
    },
  },
  refresh: {
    name: 'refresh',
    confirmRequired: false,
    async run() {
      bridge().refresh();
      return { ok: true, data: { refreshed: true } };
    },
  },
  toggleTheme: {
    name: 'toggleTheme',
    confirmRequired: false,
    async run() {
      bridge().toggleTheme();
      return { ok: true, data: { toggled: true } };
    },
  },
  copyUrl: {
    name: 'copyUrl',
    confirmRequired: false,
    async run() {
      await bridge().copyUrl();
      return { ok: true, data: { copied: true } };
    },
  },
  voiceStart: {
    name: 'voiceStart',
    confirmRequired: false,
    async run(params) {
      if (!voiceBridge) {
        return { ok: false, error: '当前环境未注册语音桥接，可直接输入文本' };
      }
      const text = await voiceText(voiceBridge.start({ lang: value(params.lang) || 'zh-CN', continuous: bool(params.continuous, false) }));
      return { ok: true, data: { text, voice: 'started' } };
    },
  },
  voiceStop: {
    name: 'voiceStop',
    confirmRequired: false,
    async run() {
      if (!voiceBridge) return { ok: false, error: '当前环境未注册语音桥接' };
      const text = await voiceText(voiceBridge.stop());
      return { ok: true, data: { text, voice: 'stopped' } };
    },
  },
  clarify: {
    name: 'clarify',
    confirmRequired: false,
    async run(params) {
      const options = (Array.isArray(params.options) ? params.options : [])
        .map((o: any) => ({
          id: value(o?.id),
          label: value(o?.label),
          description: value(o?.description) || undefined,
        }))
        .filter((o: ClarifyOption) => o.id && o.label);
      if (options.length < 2) return { ok: false, error: 'clarify.options 至少需要 2 个选项' };
      return {
        ok: true,
        deferred: true,
        clarify: {
          question: value(params.question) || '请选择一个选项继续',
          context: value(params.context) || undefined,
          options: options.slice(0, 4),
        },
        data: { options: options.slice(0, 4) },
      };
    },
  },
  notify: {
    name: 'notify',
    confirmRequired: false,
    async run(params, ctx) {
      const message = value(params.message) || value(params.content) || value(params.text);
      if (message) {
        try { ((ctx.ui as any)?.notify as ((s: string) => void) | undefined)?.(message); } catch { /* noop */ }
      }
      return { ok: true, data: { message } };
    },
  },
};

export const COPILOT_ACTION_NAMES = Object.keys(COPILOT_ACTIONS) as AgentActionType[];

export function isAgentActionType(name: unknown): name is AgentActionType {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(COPILOT_ACTIONS, name);
}
