export const useWorkspace = () => useState<any>('workspace', () => null);
export const useWorkspaces = () => useState<any[]>('workspaces', () => []);
export const useMe = () => useState<any>('me', () => null);
export const useBilling = () => useState<any>('billing', () => null);
export const useToast = () => useState<{ id: number; text: string }[]>('toast', () => []);

/** 当前工作台的完整规则（阶段开关 + 五组规则），按 id 缓存 */
export const useWorkspaceSettings = () => useState<Record<string, any>>('workspace-settings', () => ({}));

/** 工作台模板（身份卡 + 阶段开关 + 规则默认值），切换器、规则设置、新建向导共用 */
export const useWorkspaceTemplates = () => useState<any[]>('workspace-templates', () => []);

export const notify = (text: string) => {
  const list = useToast();
  const id = Date.now() + Math.random();
  list.value.push({ id, text });
  setTimeout(() => {
    list.value = list.value.filter((t) => t.id !== id);
  }, 2600);
};

export const wsPath = (suffix = '') => {
  const ws = useWorkspace();
  return `/workspaces/${ws.value?.id}${suffix}`;
};

export const fmtCredits = (n: number) => `${n} 积分`;
export const fmtYuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

const WS_KEY = 'metadream-workspace';

/** 是否已登录（有 metadream_sid cookie 才算，服务端 status 也认这个） */
export const isAuthenticated = async (): Promise<boolean> => {
  if (import.meta.server) return false;
  try {
    const api = useApi();
    const status = await api.get<any>('/auth/status');
    return Boolean(status?.authenticated);
  } catch {
    return false;
  }
};

export const readStoredWorkspace = (): string => {
  if (import.meta.server) return '';
  try {
    return localStorage.getItem(WS_KEY) ?? '';
  } catch {
    return '';
  }
};

export const storeWorkspace = (id: string) => {
  if (import.meta.server) return;
  try {
    localStorage.setItem(WS_KEY, id);
  } catch {
    /* 隐私模式下忽略 */
  }
};

/**
 * 拉一次会话：当前身份 + 当前工作台 + 工作台列表。
 * 优先用本地记住的工作台，服务端会校验归属，不合法则回落到默认台。
 */
export const loadSession = async () => {
  const api = useApi();
  const workspace = useWorkspace();
  const workspaces = useWorkspaces();
  const me = useMe();
  const stored = readStoredWorkspace();
  const data = await api.get<any>(`/auth/me${stored ? `?ws=${encodeURIComponent(stored)}` : ''}`);
  me.value = data?.user ?? null;
  workspace.value = data?.workspace ?? null;
  workspaces.value = data?.workspaces ?? [];
  if (workspace.value?.id) storeWorkspace(workspace.value.id);
  return data;
};

/** 页面可能在 layout 之前挂载，这里兜底拿到当前工作台 */
export const ensureWorkspace = async () => {
  const workspace = useWorkspace();
  if (workspace.value?.id) return workspace.value;
  const api = useApi();
  const list = await api.get<any[]>('/workspaces');
  const stored = readStoredWorkspace();
  workspace.value = list?.find((w) => w.id === stored) ?? list?.[0] ?? null;
  if (workspace.value?.id) storeWorkspace(workspace.value.id);
  return workspace.value;
};

/**
 * 切换工作台：一套新工具台，所有页面随之换数据与规则。
 * 1) 写入本地与服务端 cookie（刷新后仍是它）；2) 清空按台缓存的规则；
 * 3) 刷新列表里的计数；4) 通知关注 workspace.id 的页面重载。
 */
export const switchWorkspace = async (id: string, opts: { silent?: boolean } = {}) => {
  const api = useApi();
  const workspace = useWorkspace();
  const workspaces = useWorkspaces();
  const settings = useWorkspaceSettings();
  const found = workspaces.value.find((w) => w.id === id);
  if (!found) return null;
  workspace.value = found;
  storeWorkspace(id);
  settings.value = {};
  try {
    await api.post('/auth/workspace', { workspace_id: id });
  } catch {
    /* cookie 只是加速，失败不影响本地记忆 */
  }
  if (!opts.silent) notify(`已切换到「${found.name}」`);
  return found;
};

/** 当前工作台的规则快照；没缓存就去取 */
export const loadWorkspaceSettings = async (id?: string, force = false) => {
  const workspace = useWorkspace();
  const cache = useWorkspaceSettings();
  const wsid = id ?? workspace.value?.id;
  if (!wsid) return null;
  if (!force && cache.value[wsid]) return cache.value[wsid];
  const api = useApi();
  const data = await api.get<any>(`/workspaces/${wsid}/settings`);
  cache.value = { ...cache.value, [wsid]: data };
  return data;
};

/** 保存规则：只提交改动的分组，后端做局部合并 */
export const saveWorkspaceSettings = async (patch: Record<string, any>, id?: string) => {
  const workspace = useWorkspace();
  const cache = useWorkspaceSettings();
  const wsid = id ?? workspace.value?.id;
  if (!wsid) return null;
  const api = useApi();
  const data = await api.put<any>(`/workspaces/${wsid}/settings`, patch);
  cache.value = { ...cache.value, [wsid]: data };
  return data;
};

/** 模板清单只拉一次；各个入口读同一份 state，避免列表与选中态各说各话 */
export const loadWorkspaceTemplates = async (force = false) => {
  const templates = useWorkspaceTemplates();
  if (!force && templates.value.length) return templates.value;
  const api = useApi();
  templates.value = await api.get<any[]>('/workspaces/templates');
  return templates.value;
};

/**
 * 按模板重置某套工作台的阶段与规则。
 * 后端是唯一重置来源；成功后同时更新规则缓存与列表/当前工作台的模板标识，
 * 顶栏阶段条、设置页高亮和切换器里的选中态都跟随同一份结果。
 */
export const applyWorkspaceTemplate = async (key: string, id?: string) => {
  const workspace = useWorkspace();
  const workspaces = useWorkspaces();
  const cache = useWorkspaceSettings();
  const wsid = id ?? workspace.value?.id;
  if (!wsid) return null;
  const api = useApi();
  const data = await api.post<any>(`/workspaces/${wsid}/apply-template`, { template: key });
  cache.value = { ...cache.value, [wsid]: data };
  workspaces.value = workspaces.value.map((w) =>
    w.id === wsid ? { ...w, template: data.template, template_label: data.template_label, stages: data.stages } : w,
  );
  if (workspace.value?.id === wsid) {
    workspace.value = { ...workspace.value, template: data.template, template_label: data.template_label, stages: data.stages };
  }
  return data;
};

/** 列表卡片每行数量的静态 Tailwind 映射（JIT 需要完整类名，不能动态拼接） */
const GRID_COLS: Record<number, string> = {
  2: 'xl:grid-cols-2',
  3: 'xl:grid-cols-3',
  4: 'xl:grid-cols-4',
  5: 'xl:grid-cols-5',
  6: 'xl:grid-cols-6',
  7: 'xl:grid-cols-7',
  8: 'xl:grid-cols-8',
};
export const gridColsClass = () => {
  const cache = useWorkspaceSettings();
  const workspace = useWorkspace();
  const s = cache.value[workspace.value?.id];
  // 默认 6 列（用户定版）：大屏下信息密度优先，卡片窄一点换取一屏更多信息。
  const cols = Number(s?.display?.grid_columns ?? 6);
  return GRID_COLS[cols] ?? GRID_COLS[6];
};

/** 阶段是否在当前工作台启用 */
export const stageEnabled = (key: string) => {
  const cache = useWorkspaceSettings();
  const workspace = useWorkspace();
  const s = cache.value[workspace.value?.id];
  if (!s) return true;
  const v = s.stages?.[key];
  return v === undefined ? true : Boolean(v);
};
