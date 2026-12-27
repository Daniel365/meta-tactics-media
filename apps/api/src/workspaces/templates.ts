/**
 * 工作台模板：一个工作台 = 一套工具台。
 * 新建工作台时必须选定模板，模板决定：
 *  1) 哪些阶段（01~06）启用；
 *  2) 每个阶段的默认规则（采集、写稿、封面、一稿多吃、复盘）。
 * 之后所有规则都落在 workspace_settings 上，按工作台独立保存、互不影响。
 */
import { normalizePlatformConfig, platformLabel } from '../common/catalog/catalog';

export type StageKey = 'sources' | 'writing' | 'production' | 'cover' | 'repurpose' | 'distribute' | 'review';

export interface CollectRules {
  platforms: string[];
  keywords: string[];
  per_platform: number;
  low_fans_max: number;
  low_fans_min_likes: number;
  days: number;
  exclude: string[];
  /** 旧版全局最低点赞（已废弃为硬门槛：只作兼容回显，等于抖音门槛；硬过滤走分平台门槛） */
  min_likes?: number;
  /**
   * 分平台最低点赞（稿序形态：只有抖音标 1000 赞，其它平台各按自己的量级）。
   * 全局一个 min_likes 套所有平台会把小红书/公众号滤光——公众号点赞最高才几百。
   */
  platform_min_likes?: Record<string, number>;
  /** 分平台最低阅读（公众号看阅读量不看点赞，阅读量在网关条目 read_count） */
  platform_min_reads?: Record<string, number>;
  /** 补充监控要求（自由文本，随规则保存；不作硬过滤） */
  monitor_note?: string;
}

/** 分平台门槛默认值：抖音 1000 赞（稿序截图口径）、小红书 100 赞、公众号阅读 1000，其余不限（0）靠排序取前 N */
export const DEFAULT_PLATFORM_MIN_LIKES: Record<string, number> = {
  douyin: 1000, xiaohongshu: 100, wechat_channels: 0,
  bilibili: 0, kuaishou: 0, weibo: 0, zhihu: 0, x: 0, youtube: 0,
};
export const DEFAULT_PLATFORM_MIN_READS: Record<string, number> = { wechat: 1000 };

export interface WritingRules {
  default_goal: string;
  length: 'keep' | 'shorter' | 'longer';
  variants: number;
  use_ip: boolean;
  avoid_words: string[];
  retention_days: number;
  skills: string[];
}

export interface CoverRules {
  ratios: string[];
  focus: 'person' | 'title' | 'scene';
  style: string;
  title_count: number;
}

export interface RepurposeRules {
  formats: string[];
  image_count: number;
  theme: string;
  article_type: string;
}

export interface ReviewRules {
  window_days: number;
  metrics: string[];
  auto_sync: boolean;
}

/** 界面显示偏好：列表卡片每行的数量（移动端固定 2、平板固定 3，桌面按此值） */
export interface DisplayRules {
  grid_columns: number;
}

/**
 * 列表卡片桌面端默认每行数量。
 * 取 4 而不是 6：3:4 封面卡在 1600px 视口下约 300px 宽，6 列只有 199px，
 * 标题挤两行、指标行换行，整片读起来像表格。
 */
export const DEFAULT_GRID_COLUMNS = 6;

export interface WorkspaceTemplate {
  key: string;
  label: string;
  summary: string;
  /** 建台向导里给用户看的定位提示 */
  hint: string;
  stages: Record<StageKey, boolean>;
  collect: CollectRules;
  writing: WritingRules;
  cover: CoverRules;
  repurpose: RepurposeRules;
  review: ReviewRules;
}

const AI_MEDIA: WorkspaceTemplate = {
  key: 'ai_media',
  label: 'AI 自媒体口播',
  summary: '口播稿为主，选题看低粉爆款，成稿后做封面与一稿多吃。',
  hint: '适合做 AI 工具、效率、个人成长类口播账号。',
  stages: { sources: true, writing: true, production: true, cover: true, repurpose: true, distribute: true, review: true },
  collect: {
    platforms: ['douyin', 'xiaohongshu', 'wechat'],
    keywords: ['AI 写作', '自媒体', '口播'],
    per_platform: 10,
    low_fans_max: 10000,
    low_fans_min_likes: 1000,
    days: 7,
    exclude: [],
  },
  writing: {
    default_goal: '更适合口播',
    length: 'keep',
    variants: 3,
    use_ip: true,
    avoid_words: [],
    retention_days: 30,
    skills: [],
  },
  cover: { ratios: ['3:4', '9:16', '1:1'], focus: 'person', style: '大字标题 + 人物抠图', title_count: 5 },
  repurpose: { formats: ['wechat', 'xiaohongshu', 'wechat_channels'], image_count: 6, theme: 'plum', article_type: '观点长文' },
  review: { window_days: 7, metrics: ['播放', '完播', '点赞', '涨粉'], auto_sync: false },
};

const XHS_GRAPHIC: WorkspaceTemplate = {
  key: 'xhs_graphic',
  label: `${platformLabel('xiaohongshu')}图文`,
  summary: `${platformLabel('xiaohongshu')}图文笔记为主，选题偏收藏率，成稿直接出 1～12 张图卡。`,
  hint: '适合做生活方式、干货清单、好物种草类账号。',
  stages: { sources: true, writing: true, production: false, cover: false, repurpose: true, distribute: true, review: true },
  collect: {
    platforms: ['xiaohongshu'],
    keywords: ['小红书运营', '图文笔记', '干货清单'],
    per_platform: 20,
    low_fans_max: 5000,
    low_fans_min_likes: 500,
    days: 14,
    exclude: ['直播', '带货'],
  },
  writing: {
    default_goal: '重构表达',
    length: 'shorter',
    variants: 1,
    use_ip: true,
    avoid_words: ['最', '第一'],
    retention_days: 30,
    skills: ['清单体'],
  },
  cover: { ratios: ['3:4'], focus: 'title', style: '柔和背景 + 手写标题', title_count: 5 },
  repurpose: { formats: ['xiaohongshu', 'weibo', 'zhihu'], image_count: 9, theme: 'amber', article_type: '清单体' },
  review: { window_days: 7, metrics: ['曝光', '收藏', '点赞', '涨粉'], auto_sync: false },
};

const WECHAT_LONG: WorkspaceTemplate = {
  key: 'wechat_long',
  label: `${platformLabel('wechat')}长文`,
  summary: `${platformLabel('wechat')}长文为主，重逻辑与结构，专注长文成稿与分发。`,
  hint: '适合做行业分析、深度观点、品牌内容。',
  stages: { sources: true, writing: true, production: false, cover: false, repurpose: true, distribute: true, review: true },
  collect: {
    platforms: ['wechat', 'x'],
    keywords: ['行业观察', '深度长文'],
    per_platform: 10,
    low_fans_max: 100000,
    low_fans_min_likes: 200,
    days: 30,
    exclude: [],
  },
  writing: {
    default_goal: '理顺逻辑',
    length: 'longer',
    variants: 1,
    use_ip: true,
    avoid_words: [],
    retention_days: 90,
    skills: ['长文结构'],
  },
  cover: { ratios: ['16:9'], focus: 'title', style: '极简排版', title_count: 3 },
  repurpose: { formats: ['wechat'], image_count: 0, theme: 'blue', article_type: '深度长文' },
  review: { window_days: 30, metrics: ['阅读', '在看', '转发', '涨粉'], auto_sync: false },
};

const VIDEO_PROD: WorkspaceTemplate = {
  key: 'video_prod',
  label: '短视频成片',
  summary: '从口播稿一路做到成片，重剪辑与封面，复盘看播放与完播。',
  hint: '适合有剪辑流程、要出成片的团队。',
  stages: { sources: true, writing: true, production: true, cover: true, repurpose: true, distribute: true, review: true },
  collect: {
    platforms: ['douyin', 'youtube'],
    keywords: ['短视频', '口播'],
    per_platform: 15,
    low_fans_max: 10000,
    low_fans_min_likes: 1000,
    days: 7,
    exclude: [],
  },
  writing: {
    default_goal: '更适合口播',
    length: 'shorter',
    variants: 3,
    use_ip: true,
    avoid_words: [],
    retention_days: 30,
    skills: ['口播钩子'],
  },
  cover: { ratios: ['9:16'], focus: 'person', style: '高对比标题', title_count: 5 },
  repurpose: { formats: ['xiaohongshu', 'wechat', 'wechat_channels', 'kuaishou'], image_count: 6, theme: 'green', article_type: '口播转图文' },
  review: { window_days: 7, metrics: ['播放', '完播', '点赞', '评论'], auto_sync: true },
};

const GENERAL: WorkspaceTemplate = {
  key: 'general',
  label: '空白工作台',
  summary: '所有阶段都打开，规则全用中性默认值，进来自己配。',
  hint: '不确定选哪个就选这个，之后在工作台规则里逐项调整。',
  stages: { sources: true, writing: true, production: true, cover: true, repurpose: true, distribute: true, review: true },
  collect: {
    platforms: ['douyin', 'xiaohongshu', 'wechat', 'x', 'youtube'],
    keywords: [],
    per_platform: 10,
    low_fans_max: 10000,
    low_fans_min_likes: 1000,
    days: 7,
    exclude: [],
  },
  writing: {
    default_goal: '理顺逻辑',
    length: 'keep',
    variants: 1,
    use_ip: false,
    avoid_words: [],
    retention_days: 30,
    skills: [],
  },
  cover: { ratios: ['3:4'], focus: 'title', style: '', title_count: 3 },
  repurpose: { formats: ['wechat'], image_count: 3, theme: 'plum', article_type: '' },
  review: { window_days: 7, metrics: ['播放', '点赞', '涨粉'], auto_sync: false },
};

export const TEMPLATES: WorkspaceTemplate[] = [AI_MEDIA, XHS_GRAPHIC, WECHAT_LONG, VIDEO_PROD, GENERAL];

export const TEMPLATE_MAP: Record<string, WorkspaceTemplate> = Object.fromEntries(
  TEMPLATES.map((t) => [t.key, t]),
);

export const getTemplate = (key?: string): WorkspaceTemplate => TEMPLATE_MAP[key ?? ''] ?? GENERAL;

export const STAGE_META: Array<{ key: StageKey; index: string; label: string; path: string; rule: string }> = [
  { key: 'sources', index: '01', label: '选题', path: '/sources', rule: 'collect_rules' },
  { key: 'writing', index: '02', label: '成稿', path: '/writing', rule: 'writing_rules' },
  { key: 'production', index: '03', label: '成片', path: '/production', rule: 'writing_rules' },
  { key: 'cover', index: '04', label: '视频封面', path: '/cover', rule: 'cover_rules' },
  { key: 'repurpose', index: '05', label: '一稿多吃', path: '/repurpose', rule: 'repurpose_rules' },
  { key: 'distribute', index: '06', label: '发布', path: '/distribute', rule: '' },
  { key: 'review', index: '07', label: '复盘', path: '/publish', rule: 'review_rules' },
];

/** 由模板生成一份完整规则快照（写入 workspace_settings 的各列 JSON） */
export function rulesFromTemplate(t: WorkspaceTemplate) {
  const collect_rules = {
    ...t.collect,
    platform_min_likes: { ...DEFAULT_PLATFORM_MIN_LIKES, ...(t.collect.platform_min_likes ?? {}) },
    platform_min_reads: { ...DEFAULT_PLATFORM_MIN_READS, ...(t.collect.platform_min_reads ?? {}) },
  };
  const repurpose_rules = { ...t.repurpose };
  return {
    stage_enabled: { ...t.stages },
    collect_rules,
    writing_rules: { ...t.writing },
    cover_rules: { ...t.cover },
    repurpose_rules,
    review_rules: { ...t.review },
    display_rules: { grid_columns: DEFAULT_GRID_COLUMNS },
    // 工作台统一平台配置：采集平台 ∪ 一稿多吃产出平台（归一为 catalog key）；
    // 封面默认显式落种子：比例取模板首项（均为默认出图模型支持值，如 3:4），避免存量 4:5 式漂移
    platform_config: {
      ...normalizePlatformConfig({ collect: collect_rules, repurpose: repurpose_rules }),
      scene: {
        cover: {
          defaults: { ratio: t.cover.ratios[0] as any, resolution: 'auto' as const, model: 'seedream-5-5' as const },
        },
      },
    },
  };
}
