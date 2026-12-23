/** Skill 是可被模型按需加载的指令/知识包；Plugin 是带副作用的重资产，二者独立。 */
export type SkillSource = 'builtin' | 'github' | 'local';

/**
 * 全链路 9 个挂载环节：选题 / 成稿 / 成片 / 封面 / 一稿多吃 / 发布复盘 / 副驾 / 智能体规划 / 全局。
 * global 对所有环节生效，其余只在对应环节注入。
 *
 * copilot / agentic 原本是散落在调用点的野值字符串（'copilot' / 'copilot-agent'），
 * 既不在本词表里，injectPreview 又会静默降级到 global，导致这两个环节的技能注入
 * 和模型分流从未真正生效。收编进词表后它们成为一等环节。
 */
export const SKILL_SURFACES = [
  'sources',
  'writing',
  'production',
  'cover',
  'repurpose',
  'publish',
  'copilot',
  'agentic',
  'global',
] as const;

export type SkillSurface = (typeof SKILL_SURFACES)[number];

export const isSkillSurface = (v: unknown): v is SkillSurface =>
  typeof v === 'string' && (SKILL_SURFACES as readonly string[]).includes(v);

export interface Skill {
  id: string;
  /** 原始标识名（SKILL.md frontmatter name），改名不改它 */
  name: string;
  /** 管理员自定义显示名；空 = 显示原始 name */
  displayName?: string;
  /** 空 = 平台内置（管理端提供）；非空 = 该工作台用户自加，隔离可见 */
  ownerWorkspaceId?: string;
  scope?: 'platform' | 'workspace';
  description: string;
  source: SkillSource;
  owner?: string;
  repo?: string;
  ref?: string;
  subdir?: string;
  enabled: boolean;
  mountedSurfaces: string[];
  sha256?: string;
  installedAt: string;
  /** 安装时命中的 SKILL.md 路径，便于排查来源 */
  manifestPath?: string;
  /** 列表接口附带的正文字数（0 = 只有摘要，注入不会生效） */
  bodyLength?: number;
  /** 详情接口附带的 SKILL.md 正文 */
  body?: string;
  /** 本地导入时间（ISO）；「最近更新」排序取 installedAt / importedAt 中较新的一个 */
  importedAt?: string;
  /** 本地导入的原始文件名 */
  fileName?: string;
  /** 导入文件的字节数 */
  sizeBytes?: number;
}

export interface SkillMount {
  skillId: string;
  surface: SkillSurface;
  enabled: boolean;
}

/** 渐进披露：给 ai.service.ts 注入的最小摘要 */
export interface SkillContextItem {
  name: string;
  description: string;
}

/**
 * 精选目录条目（人工维护的「精选」，不是实时搜索结果的排序依据）。
 * stars 仅作展示提示，真实数据请走 GET /skills/github/search。
 */
export interface MarketSkill {
  owner: string;
  repo: string;
  description: string;
  stars: number;
  tags: string[];
  /** true = 人工精选条目，与 GitHub 实时搜索结果区分 */
  curated: true;
}

/** GitHub 搜索结果的精简结构（不含 rate limit 等原始字段） */
export interface GithubRepoItem {
  fullName: string;
  owner: string;
  repo: string;
  description: string;
  stars: number;
  updatedAt: string;
  topics: string[];
  htmlUrl: string;
  defaultBranch: string;
}

export interface GithubSearchResult {
  items: GithubRepoItem[];
  total: number;
  query: string;
  cached: boolean;
  error?: string;
}

/** 真实安装结果：失败时 ok=false 且不抛 500 */
export interface InstallGithubResult {
  ok: boolean;
  message?: string;
  skill?: Skill;
  surfaces?: SkillSurface[];
  manifestPath?: string;
  sha256?: string;
}
