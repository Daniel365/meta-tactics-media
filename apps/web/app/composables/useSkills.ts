/** 技能：平台内置（管理端提供）+ 本工作台自加，隔离可见/可写，同音色/数字人定位。 */
export type SkillSource = 'builtin' | 'github' | 'local';

/** 全链路 9 个挂载环节，与后端 skill.entity.ts 的 SKILL_SURFACES 保持一致 */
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

export const SURFACE_LABEL: Record<SkillSurface, string> = {
  sources: '选题',
  writing: '成稿',
  production: '成片',
  cover: '封面',
  repurpose: '一稿多吃',
  publish: '复盘',
  copilot: '副驾',
  agentic: '智能体规划',
  global: '全局',
};

export const surfaceLabel = (s: string) => SURFACE_LABEL[s as SkillSurface] ?? s;

/** 侧栏/页面展示用：不含 global 的 8 个具体环节（含副驾与智能体规划） */
export const STAGE_SURFACES = SKILL_SURFACES.filter((s) => s !== 'global') as SkillSurface[];

export interface SkillItem {
  id: string;
  name: string;
  displayName?: string;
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
  manifestPath?: string;
  bodyLength?: number;
  body?: string;
  importedAt?: string;
  fileName?: string;
  sizeBytes?: number;
}

export interface SkillMount {
  skillId: string;
  surface: SkillSurface;
  enabled: boolean;
}

/** 人工精选条目（curated 恒为 true），与 GitHub 实时搜索结果区分 */
export interface MarketSkill {
  owner: string;
  repo: string;
  description: string;
  stars: number;
  tags: string[];
  curated: true;
}

/** GitHub 搜索结果精简结构 */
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

/** 真实安装响应：失败时 ok=false + message（后端不抛 500） */
export interface InstallGithubResult {
  ok: boolean;
  message?: string;
  skill?: SkillItem;
  surfaces?: SkillSurface[];
  manifestPath?: string;
  sha256?: string;
}

export interface SkillContextItem {
  name: string;
  description: string;
}

/** 导入预览的单个候选（后端 preview 返回，不落库） */
export interface ImportCandidate {
  candidateId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  status: 'ok' | 'conflict' | 'invalid';
  reason?: string;
  parsed?: {
    name: string;
    description: string;
    bodyLength: number;
    nameFrom: 'frontmatter' | 'heading' | 'filename';
    descriptionFrom: 'frontmatter' | 'paragraph' | 'none';
  };
  suggestedSurfaces: SkillSurface[];
  conflictWith?: { id: string; name: string; source: SkillSource; sameContent: boolean };
  defaultAction: 'create' | 'copy' | 'overwrite' | 'skip';
  proposedId: string;
}

export interface ImportPreviewResponse {
  token: string;
  expiresAt: string;
  candidates: ImportCandidate[];
}

export interface ImportCommitResult {
  candidateId: string;
  fileName: string;
  outcome: 'created' | 'overwritten' | 'copied' | 'skipped' | 'failed';
  id?: string;
  reason?: string;
}

export interface ImportCommitResponse {
  status: 'ok' | 'partial' | 'failed';
  results: ImportCommitResult[];
}

/** 导入预览：multipart，不落库；前端只做扩展名/大小/数量预检 */
export const importFilePrecheck = (files: File[]): string | null => {
  if (!files.length) return '请选择要导入的文件';
  if (files.length > 20) return '单次最多导入 20 个文件';
  for (const f of files) {
    if (!/\.(md|markdown)$/i.test(f.name)) return `「${f.name}」不是 .md 文件`;
    if (f.size > 512 * 1024) return `「${f.name}」超过 512 KB`;
    if (f.size === 0) return `「${f.name}」文件为空`;
  }
  return null;
};

export const useSkills = () => {
  const api = useApi();

  const list = (surface?: SkillSurface | string, workspaceId?: string) => {
    const qs = new URLSearchParams();
    if (surface) qs.set('surface', surface);
    if (workspaceId) qs.set('workspace_id', workspaceId);
    const suffix = qs.toString();
    return api.get<{ skills: SkillItem[] }>(`/skills${suffix ? `?${suffix}` : ''}`);
  };
  const createMine = (body: Record<string, any>) => api.post<{ skill: SkillItem }>('/skills/mine', body);
  const updateMine = (id: string, body: Record<string, any>) => api.post<{ skill: SkillItem | null }>(`/skills/mine/${id}/update`, body);
  const setMineEnabled = (id: string, enabled: boolean, workspaceId: string) =>
    api.post<{ skill: SkillItem | null }>(`/skills/mine/${id}/${enabled ? 'enable' : 'disable'}`, { workspace_id: workspaceId });
  const removeMine = (id: string, workspaceId: string) =>
    api.del<{ skill: SkillItem | null }>(`/skills/mine/${id}?workspace_id=${encodeURIComponent(workspaceId)}`);
  const market = () => api.get<{ items: MarketSkill[] }>('/skills/market');
  const mounts = () => api.get<{ mounts: SkillMount[] }>('/skills/mounts');
  const context = (surface: SkillSurface | string) =>
    api.get<{ skills: SkillContextItem[] }>(`/skills/context?surface=${encodeURIComponent(surface)}`);
  const detail = (id: string) => api.get<{ skill: SkillItem | null }>(`/skills/${id}`);
  /** 调试/详情用：某环节下勾选这些技能时，system 末尾实际注入的文本 */
  const injectPreview = (surface: SkillSurface | string, ids: string[] = []) =>
    api.get<{ surface: string; picked: string[]; length: number; text: string }>(
      `/skills/inject-preview?surface=${encodeURIComponent(surface)}&ids=${ids.map(encodeURIComponent).join(',')}`,
    );

  /** GitHub 仓库搜索：服务端 60s 缓存，失败时返回 { items: [], error } */
  const searchGithub = (params: { q?: string; sort?: 'stars' | 'updated'; page?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.q?.trim()) qs.set('q', params.q.trim());
    if (params.sort) qs.set('sort', params.sort);
    if (params.page && params.page > 1) qs.set('page', String(params.page));
    const suffix = qs.toString();
    return api.get<GithubSearchResult>(`/skills/github/search${suffix ? `?${suffix}` : ''}`);
  };

  /** 模拟安装（保留旧行为，不联网） */
  const install = (body: {
    source: 'github';
    repo: string;
    ref?: string;
    subdir?: string;
  }) => api.post<{ skill: SkillItem }>('/skills/install', body);

  /** 真实安装：拉 raw.githubusercontent.com 的 SKILL.md，默认启用=false */
  const installGithub = (body: { repo: string; ref?: string; subdir?: string }) =>
    api.post<InstallGithubResult>('/skills/install-github', body);

  const setEnabled = (id: string, enabled: boolean) =>
    api.post<{ skill: SkillItem | null }>(`/skills/${id}/${enabled ? 'enable' : 'disable'}`);

  const setMount = (id: string, surface: SkillSurface, enabled: boolean) =>
    api.post<{ skill: SkillItem | null }>(`/skills/${id}/mount`, { surface, enabled });

  const uninstall = (id: string) => api.del<{ skill: SkillItem | null }>(`/skills/${id}`);

  /** 本地导入第一段：选好的 .md 文件 → multipart 预览，不落库 */
  const importPreview = (files: File[]) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    return api.upload<ImportPreviewResponse>('/skills/import/preview', fd);
  };

  /** 本地导入第二段：token + 逐候选动作，一次性提交 */
  const importCommit = (payload: {
    token: string;
    items: Array<{ candidateId: string; action: 'create' | 'copy' | 'overwrite' | 'skip'; enable?: boolean; mounts?: SkillSurface[] }>;
  }) => api.post<ImportCommitResponse>('/skills/import', payload);

  return {
    list,
    createMine,
    updateMine,
    setMineEnabled,
    removeMine,
    market,
    mounts,
    context,
    detail,
    injectPreview,
    searchGithub,
    install,
    installGithub,
    setEnabled,
    setMount,
    uninstall,
    importPreview,
    importCommit,
  };
};
