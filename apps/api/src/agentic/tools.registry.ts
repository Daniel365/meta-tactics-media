import { AgentActionType } from './schema';
import {
  MODELS, PLATFORMS, PLATFORM_KEYS, RATIOS, SCENE_CONFIG, modelLabel, ratioLabel, ratiosFor, resolutionsFor,
} from '../common/catalog/catalog';

const SET_FILTER_PLATFORM_DESCRIPTION = [
  `设置选题筛选（场景1核心）。平台用稳定 key：${PLATFORM_KEYS.join('/')}（共 ${PLATFORM_KEYS.length} 个）。`,
  `中文别名：${PLATFORMS.filter((p) => p.key !== 'other').map((p) => `${p.aliases.slice(0, 3).join('/')}→${p.key}`).join('；')}。`,
  '「微信视频号 / 视频号」= wechat_channels，「微信公众号 / 微信」= wechat，不可混淆；「已加入素材库」（口语「我的收藏/收藏」）= saved（虚拟筛选项）。',
  `成片默认比例 ${RATIOS[0].key}（${ratioLabel(RATIOS[0].key)}）；「最近」归一化为「近 7 天」。`,
].join('');

/**
 * §4.1 的类型含 12 个动作；§4.2 首批暴露 16 个原子动作，P0 追加第 17 个 produceVideo。
 * 多出的动作在此扩展；schema.ts 同步新增 produceVideo / cancelProduction 及其标签类型。
 */
export type AgentToolName =
  | AgentActionType
  | 'saveSource'
  | 'newDraft'
  | 'refresh'
  | 'toggleTheme'
  | 'copyUrl';

/**
 * 轻量 JSON Schema（只覆盖本注册表所需子集：type/enum/required/properties/items/minItems/maximum/minimum）。
 * 不引入新依赖（项目未安装 zod），手写校验供服务端白名单使用。
 */
export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  description?: string;
  enum?: readonly unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean | JsonSchema;
}

export interface ToolDefinition {
  name: AgentToolName;
  description: string;
  parameters: JsonSchema;
  confirmRequired: boolean;
  compensation?: { type: AgentActionType; params: Record<string, unknown> };
}

export class ToolValidationError extends Error {
  constructor(public readonly toolName: string, message: string) {
    super(`${toolName}: ${message}`);
  }
}

const S = (description: string): JsonSchema => ({ type: 'string', description });
const ARRAY_STRING = (description: string, minItems = 0): JsonSchema => ({
  type: 'array', items: S(''), description, minItems,
});
const DAYS = {
  type: 'string',
  enum: ['近 24 小时', '近 7 天', '近 30 天', '全部'],
  description: '时间范围。中文别名归一化：「最近 / 近期」→ 近 7 天，「今天」→ 近 24 小时；模型只输出上述枚举值，前端负责最终归一化。',
} as const;
const ANGLE = {
  type: 'string',
  enum: ['低粉爆款', '上升热点', '今日热搜', '全部'],
  description: '选题角度，前端 ANGLE_OPTIONS 值；用户说「低粉爆款」直接输出该值。',
} as const;
const SORT = {
  type: 'string', enum: ['heat', 'ratio', 'new'], description: '排序：热度/爆款比/最新。',
} as const;
const MODE = {
  type: 'string', enum: ['rewrite', 'original', 'continuation'], description: '成稿模式：改写/原创/续写。',
} as const;

const PRODUCTION_RATIO = {
  type: 'string',
  enum: SCENE_CONFIG.video.ratios,
  description: `成片画幅（即梦视频口径，共 ${SCENE_CONFIG.video.ratios.length} 项）：${SCENE_CONFIG.video.ratios.join(' / ')}；默认 ${SCENE_CONFIG.video.defaults.ratio}。`,
} as const;
const PRODUCTION_RESOLUTION = {
  type: 'string',
  enum: SCENE_CONFIG.video.resolutions.video,
  description: `成片清晰度，默认 ${SCENE_CONFIG.video.defaults.resolution}；可选：${(SCENE_CONFIG.video.resolutions.video ?? []).join(' / ')}。`,
} as const;
const PRODUCTION_MODEL = {
  type: 'string',
  enum: SCENE_CONFIG.video.models,
  description: `成片模型，默认 ${SCENE_CONFIG.video.defaults.model}；可选：${SCENE_CONFIG.video.models.map((k) => `${k}（${modelLabel(k)}）`).join(' / ')}。`,
} as const;

/**
 * 文档 §4.2 的 16 个原子动作 + P0 第 17 个 produceVideo（服务端白名单 + schema）。
 * confirmRequired 覆盖 collect、generateDraft、produceVideo（均消耗额度）。
 */
export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: 'navigate',
    description: '页面跳转。复用前端 nav.* 命令；path 使用应用内路由，如 /sources、/writing、/production。',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: { path: { type: 'string', description: '目标路由，必须为应用内路径，如 /sources。' } },
    },
    confirmRequired: false,
    compensation: { type: 'navigate', params: { path: '/' } },
  },
  {
    name: 'setFilter',
    description: SET_FILTER_PLATFORM_DESCRIPTION,
    parameters: {
      type: 'object',
      required: ['platforms'],
      properties: {
        platforms: {
          type: 'array', items: { type: 'string', enum: PLATFORM_KEYS },
          description: '平台 key 列表，来源 SOURCE_PLATFORMS；中文别名按 description 归一化。',
          minItems: 1,
        },
        keyword: { type: 'string', description: '搜索关键词，如 codex、gpt 6.3。' },
        days: DAYS,
        angle: ANGLE,
        sort: SORT,
      },
    },
    confirmRequired: false,
    compensation: { type: 'setFilter', params: { platforms: [], days: '全部', angle: '全部', sort: 'heat' } },
  },
  {
    name: 'searchTopics',
    description: '搜索/列出话题候选。可复用 POST /workspaces/:id/sources/topics + GET /sources；P0 由前端执行回填，服务端不直接取数。关键词与平台别名归一化规则同 setFilter。',
    parameters: {
      type: 'object',
      required: ['keyword'],
      properties: {
        keyword: S('搜索关键词，如 gpt 6.3。'),
        days: DAYS,
        platforms: { type: 'array', items: { type: 'string', enum: PLATFORM_KEYS }, description: '平台 key 列表，中文别名同 setFilter。' },
        limit: { type: 'integer', description: '返回候选条数，默认 5，范围 1~20。', minimum: 1, maximum: 20 },
      },
    },
    confirmRequired: false,
  },
  {
    name: 'selectTopic',
    description: '选中一个话题（sourceId 来自 searchTopics 回填的候选）。',
    parameters: {
      type: 'object', required: ['sourceId'],
      properties: {
        sourceId: S('候选话题 id。'),
        reason: S('选择理由，如「热度最高且符合今日」。'),
      },
    },
    confirmRequired: false,
    compensation: { type: 'selectTopic', params: { sourceId: '' } },
  },
  {
    name: 'collect',
    description: '按规则采集热点（消耗积分，必须二次确认）。复用 page.collect / POST /sources/collect。',
    parameters: {
      type: 'object',
      properties: {
        keywords: S('采集关键词，多个用逗号分隔。'),
        limit: { type: 'integer', description: '采集条数，默认 10，范围 1~100。', minimum: 1, maximum: 100 },
      },
    },
    confirmRequired: true,
  },
  {
    name: 'saveSource',
    description: '把一条选题加入素材库（幂等），复用 POST /sources/:sid/save。',
    parameters: { type: 'object', required: ['sourceId'], properties: { sourceId: S('素材 id。') } },
    confirmRequired: false,
  },
  {
    name: 'generateDraft',
    description: '成稿（场景2核心，写操作/额度，必须二次确认）。用户习惯未知时先产出 clarify 工具调用，确认后再生成。复用 POST /workspaces/:id/writing + AiService.write。',
    parameters: {
      type: 'object', required: ['mode'],
      properties: {
        topicId: S('话题 id，来自 selectTopic。'),
        title: S('指定标题（可选）。'),
        mode: MODE,
        goals: { type: 'array', items: S(''), description: '成稿目标，如「干货教程风」。' },
        styleProfileId: S('用户风格档案 id，来自偏好/澄清回填。'),
      },
    },
    confirmRequired: true,
    compensation: { type: 'saveDraft', params: { contentId: '', body: '' } },
  },
  {
    name: 'saveDraft',
    description: '保存稿件修订，复用 POST /contents/:cid/revisions。',
    parameters: {
      type: 'object', required: ['contentId', 'body'],
      properties: { contentId: S('稿件 id。'), body: S('修订后的正文。') },
    },
    confirmRequired: false,
  },
  {
    name: 'newDraft',
    description: '新建草稿，复用 page.newDraft。',
    parameters: { type: 'object', properties: {} },
    confirmRequired: false,
  },
  {
    name: 'importMaterials',
    description: '打开/执行素材导入，复用 page.import / POST /sources/import。',
    parameters: { type: 'object', properties: { urls: ARRAY_STRING('要导入的 URL 列表，为空则打开导入面板。') } },
    confirmRequired: false,
  },
  {
    name: 'refresh',
    description: '刷新当前页面数据，复用 page.refresh。',
    parameters: { type: 'object', properties: {} },
    confirmRequired: false,
  },
  {
    name: 'toggleTheme',
    description: '切换明暗主题，复用 tool.theme。',
    parameters: { type: 'object', properties: {} },
    confirmRequired: false,
  },
  {
    name: 'copyUrl',
    description: '复制当前页面链接，复用 tool.copyUrl。',
    parameters: { type: 'object', properties: {} },
    confirmRequired: false,
  },
  {
    name: 'voiceStart',
    description: '开启语音输入（SpeechRecognition.start）。lang 默认 zh-CN。',
    parameters: {
      type: 'object',
      properties: {
        lang: { type: 'string', description: '识别语言，默认 zh-CN。' },
        continuous: { type: 'boolean', description: '是否连续识别，默认 true。' },
      },
    },
    confirmRequired: false,
  },
  {
    name: 'voiceStop',
    description: '停止语音输入（SpeechRecognition.stop）。',
    parameters: { type: 'object', properties: {} },
    confirmRequired: false,
  },
  {
    name: 'clarify',
    description: '缺参数/不懂用户习惯时向用户提问，渲染选项卡片；用户选择作为 tool_result 回填后继续。不要输出文本提问，必须用本工具。',
    parameters: {
      type: 'object', required: ['question', 'options'],
      properties: {
        question: S('要向用户澄清的问题，中文。'),
        options: {
          type: 'array', minItems: 2, maxItems: 4,
          description: '2~4 个选项卡片，每项含 id/label/可选 description。',
          items: {
            type: 'object', required: ['id', 'label'],
            properties: {
              id: S('选项 id，如 dry/story/sharp。'),
              label: S('选项标题，如 干货教程风。'),
              description: S('选项后果说明，如「步骤清晰，偏理性」。'),
            },
          },
        },
        context: S('补充上下文（可选）。'),
      },
    },
    confirmRequired: false,
  },
  {
    name: 'produceVideo',
    description: '成片（第 17 个动作，消耗额度，必须二次确认）。复用 POST /workspaces/:id/production/jobs：从稿件/话题生成视频任务，返回 jobId 与可轮询状态。topicId/contentId 来自前序 selectTopic/generateDraft 的真实回填；script 可写 {{generateDraft.body}} 模板引用，禁止编造素材 id。',
    parameters: {
      type: 'object',
      required: ['script'],
      properties: {
        topicId: S('话题 id，来自 selectTopic 的真实候选。'),
        contentId: S('稿件 id，来自 generateDraft 的真实回填。'),
        script: S('成片脚本/文案，支持 {{generateDraft.body}} 引用前序结果。'),
        title: S('成片标题（可选）。'),
        mode: {
          type: 'string', enum: ['auto', 'draft', 'script'],
          description: '成片模式：auto=按前序结果自动选择，draft=按稿件，script=按脚本。',
        },
        ratio: PRODUCTION_RATIO,
        resolution: PRODUCTION_RESOLUTION,
        model: PRODUCTION_MODEL,
        voice: S('配音音色标识（可选，透传 production jobs）。'),
        source_id: S('素材来源 id（可选，透传 production jobs）。'),
      },
    },
    confirmRequired: true,
    // Saga 补偿：用本次 create 返回的 jobId 替换模板后 DELETE jobs/:jobId。
    compensation: { type: 'cancelProduction', params: { jobId: '{{produceVideo.jobId}}' } },
  },
  {
    name: 'cancelProduction',
    description: 'produceVideo 的 Saga 补偿动作：按 jobId 取消/删除 production job（DELETE /workspaces/:id/production/jobs/:jobId）。内部动作，通常由补偿流程自动调用。',
    parameters: {
      type: 'object', required: ['jobId'],
      properties: { jobId: S('要取消的 production job id，来自 produceVideo 结果。') },
    },
    confirmRequired: false,
  },
];

export const TOOL_NAMES: AgentToolName[] = TOOL_REGISTRY.map((t) => t.name);

const TOOL_MAP = new Map(TOOL_REGISTRY.map((t) => [t.name, t]));

export function getTool(name: string): ToolDefinition | undefined {
  return TOOL_MAP.get(name as AgentToolName);
}

/** 返回模型可用的 OpenAI-compatible tools 定义（服务端持有，前端不传可执行代码）。 */
export function openAITools(): Array<{ type: 'function'; function: { name: string; description: string; parameters: JsonSchema } }> {
  return TOOL_REGISTRY.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** 按最小 JSON Schema 子集校验参数；返回中文错误描述，成功返回 null。 */
export function validateParams(schema: JsonSchema, value: unknown, path = '$'): string | null {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.enum && !schema.enum.includes(value)) {
    return `${path} 必须是以下值之一：${schema.enum.join(' / ')}`;
  }
  if (schema.type && typeOf(value) !== schema.type) {
    // JSON 只有 number，没有独立 integer 类型：integer 契约用 Number.isInteger 校验。
    if (!(schema.type === 'integer' && typeof value === 'number' && Number.isInteger(value))) {
      return `${path} 应为 ${schema.type}，实际为 ${typeOf(value)}`;
    }
  }
  if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj)) return `${path}.${key} 为必填`;
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in obj) {
        const err = validateParams(child, obj[key], `${path}.${key}`);
        if (err) return err;
      }
    }
  }
  if (schema.type === 'array' && Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return `${path} 至少需要 ${schema.minItems} 项`;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${path} 最多 ${schema.maxItems} 项`;
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const err = validateParams(schema.items, value[i], `${path}[${i}]`);
        if (err) return err;
      }
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} 不能小于 ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} 不能大于 ${schema.maximum}`;
  }
  return null;
}

/** 校验并归一化一个模型 tool_call 的 arguments 字符串。 */
export function parseToolArguments(name: string, raw: string): Record<string, unknown> {
  const tool = getTool(name);
  if (!tool) throw new ToolValidationError(name, '未注册的工具名（服务端白名单拒绝）');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || '{}');
  } catch {
    throw new ToolValidationError(name, 'arguments 不是合法 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ToolValidationError(name, 'arguments 必须是 JSON 对象');
  }
  const err = validateParams(tool.parameters, parsed);
  if (err) throw new ToolValidationError(name, err);
  return parsed as Record<string, unknown>;
}
