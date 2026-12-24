/**
 * 模型中心：三种来源（内置 / 自备 Key / 本地桥接）× 十个环节的路由。
 *
 * 与后端 apps/api/src/models 一一对应：
 *   GET  /models                    模型清单（含 mode/kinds/group_key/endpoint/secret_hint）
 *   GET  /models/scene-routes       矩阵：每个 (环节, 类别) 实际命中什么、是否继承
 *   PUT  /models/scene-routes       设置单个格子
 *   POST /models/scene-routes/batch 一键铺满（如「全用某个引擎」）
 *   POST /models/discover           拉 BYOK 的模型目录（不落库）
 *   GET  /models/groups             本地引擎模型分组
 *   POST /models/groups             接入本地引擎（一次把该引擎全部模型建成一个分组）
 *   POST /models/groups/:key/sync   重新拉目录，增量同步分组
 *   DELETE /models/groups/:key      移除分组（组内模型一起删）
 *   GET  /plugins/:id/engines       插件中心的本地引擎清单（模型管理只消费，不自己检测）
 *
 * 设计要点：矩阵的行是**路由键**，列是该键需要的**模型类别**。
 * `inherited=true` 表示这个环节没单独配、在用全局继承来的模型——UI 必须显示成浅色，
 * 不能画得跟用户配过一样，否则用户以为配了其实没配。
 */

export type ModelMode = 'builtin' | 'byok' | 'bridge';
export type ModelKind = 'text' | 'image' | 'video';

export interface ModelView {
  id: string;
  key: string;
  label: string;
  mode: ModelMode;
  /** 可多选：同一模型可同时用于文本 / 生图 / 生视频环节 */
  kinds: ModelKind[];
  provider: string;
  endpoint: string;
  model_id: string;
  capabilities: Record<string, any>;
  credit_multiplier: number;
  enabled: boolean;
  /** 本地引擎整体开关（插件中心）；false = 引擎停用，不进模型选择（与单模型 enabled 独立） */
  engine_enabled?: boolean;
  workspace_id: string;
  sort_order: number;
  source: string;
  builtin: boolean;
  /** 所属分组 key（来自本地引擎的模型）；'' = 未分组 */
  group_key: string;
  /** 仅 bridge 模式有意义：本机失败后是否回落云端内置通道 */
  fallback: 'none' | 'builtin';
  owner_type?: 'platform' | 'user';
  instance_id?: string;
  secret_hint?: string;
  created_at: string;
  updated_at: string;
}

export interface SceneRoute {
  surface: string;
  kind: ModelKind;
  label: string;
  model_key: string;
  resolvedFrom: 'workspace' | 'user' | 'env' | 'template';
  resolvedKey: string;
  degraded: boolean;
  degradedReason?: string;
  /** 命中的不是本环节自己的配置 → 在用继承来的模型 */
  inherited: boolean;
  bridgeBlocked: boolean;
}

/** 本地引擎（插件中心 → 本地桥接 的引擎清单） */
export interface EngineView {
  id: string;
  label: string;
  vendor: string;
  bin: string;
  /** 安装命令（插件中心展示用；模型管理不展示） */
  install: string;
  docs: string;
  /** 是否已接入非交互调用（false = 只做了检测/安装引导） */
  chat?: boolean;
  installed: boolean;
  /** 是否启用（false = 已安装但被用户在本地桥接里手动禁用，不参与桥接与模型接入） */
  enabled?: boolean;
  path?: string;
  version?: string;
  /** command = 后端执行安装命令；open = 打开官方下载页（桌面应用） */
  installKind?: 'command' | 'open';
  /** 后端正在执行该引擎的安装命令 */
  installing?: boolean;
  /** 该引擎已接入分组的模型 + 展示开关（enabled=false = 隐藏，不进模型选择） */
  models?: EngineModelView[];
}

/** 本地引擎的一个模型（插件中心行内展开配置展示/隐藏） */
export interface EngineModelView {
  id: string;
  key: string;
  label: string;
  model_id: string;
  /** true = 展示（进成稿/成片等模型选择）；false = 隐藏 */
  enabled: boolean;
}

/** 模型分组：一个本地引擎接入后形成的组（Codex CLI / OpenCode / Pi …） */
export interface ModelGroupView {
  key: string;
  label: string;
  source: string;
  provider: string;
  plugin_id: string;
  workspace_id: string;
  sort_order: number;
  installed: boolean;
  version?: string;
  chat: boolean;
  model_count: number;
  created_at: string;
  updated_at: string;
}

/** 接入 / 同步分组接口的返回 */
export interface AttachResult {
  group: ModelGroupView | null;
  added: number;
  removed: number;
  models: ModelView[];
}

/** 移除分组接口的返回：affected_routes = 被删模型当前被多少条路由引用 */
export interface RemoveGroupResult {
  deleted: string;
  removed_models: number;
  affected_routes: number;
}

/** 「本地 agent 模式」所在插件：引擎清单与启停联动都在这 */
export const LOCAL_ENGINE_PLUGIN_ID = 'local-agent-bridge';

export const MODE_LABEL: Record<ModelMode, string> = {
  builtin: '内置',
  byok: '自带 Key',
  bridge: '本机桥接',
};

export const KIND_LABEL: Record<ModelKind, string> = {
  text: '文本',
  image: '生图',
  video: '生视频',
};

/** 路由键展示名：与后端 ROUTE_KEY_SPEC.label 一致；后端也会回 label，这里只做兜底 */
const SURFACE_FALLBACK: Record<string, string> = {
  sources: '选题',
  writing: '成稿',
  production: '成片',
  cover: '封面',
  repurpose: '一稿多吃',
  publish: '发布复盘',
  copilot: '副驾',
  agentic: '智能体规划',
  polish: '输入润色',
  global: '全局兜底',
};

export const surfaceLabelOf = (s: string) => SURFACE_FALLBACK[s] ?? s;

export const useModels = () => {
  const api = useApi();

  const models = ref<ModelView[]>([]);
  const routes = ref<SceneRoute[]>([]);
  /** 本地引擎模型分组（Codex CLI / OpenCode …）；models[].group_key 指向它的 key */
  const groups = ref<ModelGroupView[]>([]);
  const loading = ref(false);
  const saving = ref<string>('');
  const error = ref('');

  /** 记住当前工作台，写操作后回刷才不会掉回全局视角 */
  const currentWs = ref('');
  /** 读模型清单 + 矩阵 + 分组（纯读，无副作用） */
  const load = async (workspaceId = currentWs.value) => {
    currentWs.value = workspaceId;
    loading.value = true;
    error.value = '';
    try {
      const qs = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : '';
      const [m, r, g] = await Promise.all([
        api.get<{ models: ModelView[] }>(`/models${qs}`),
        api.get<{ routes: SceneRoute[] }>(`/models/scene-routes${qs}`),
        api.get<{ groups: ModelGroupView[] }>(`/models/groups${qs}`),
      ]);
      models.value = m.models ?? [];
      routes.value = r.routes ?? [];
      groups.value = g.groups ?? [];
    } catch (e: any) {
      error.value = e?.message ?? '加载失败';
    } finally {
      loading.value = false;
    }
  };

  /**
   * 某类别的可选模型。
   *
   * `keepKey` 传入当前格子已配的模型 key：即使它被停用也要列出来，
   * 否则 `<select>` 找不到匹配项会渲染成空白，用户以为「没配」——
   * 但库里其实配着，只是停用了，这正是最该被看见的状态。
   */
  const modelsOfKind = (kind: ModelKind, keepKey = '') =>
    models.value.filter(
      (m) =>
        (m.kinds ?? []).includes(kind) &&
        // 单模型隐藏（enabled=false）与引擎整体停用（engine_enabled=false）任一关掉都不进选择；
        // 当前已选中的保留（标停用），不丢选择
        ((m.enabled && m.engine_enabled !== false) || m.key === keepKey),
    );

  /** 矩阵按环节分组：一行一个环节，一行内可能有多个 kind 的格子 */
  const grouped = computed(() => {
    const out: Array<{ surface: string; label: string; cells: SceneRoute[] }> = [];
    const bySurface = new Map<string, SceneRoute[]>();
    for (const r of routes.value) {
      const list = bySurface.get(r.surface) ?? [];
      list.push(r);
      bySurface.set(r.surface, list);
    }
    for (const [surface, cells] of bySurface) {
      out.push({ surface, label: cells[0]?.label || surfaceLabelOf(surface), cells });
    }
    return out;
  });

  const setRoute = async (workspaceId: string, surface: string, kind: ModelKind, modelKey: string) => {
    saving.value = `${surface}:${kind}`;
    error.value = '';
    try {
      await api.put('/models/scene-routes', {
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        surface,
        kind,
        model_key: modelKey,
      });
      await load(workspaceId);
    } catch (e: any) {
      error.value = e?.message ?? '保存失败';
      throw e;
    } finally {
      saving.value = '';
    }
  };

  /** 一键铺满：把某个模型套到所有允许它的环节（polish 会跳过 bridge） */
  const batchApply = async (workspaceId: string, modelKey: string) => {
    saving.value = 'batch';
    error.value = '';
    try {
      const res = await api.post<{ applied: string[]; skipped: Array<{ surface: string; reason: string }> }>(
        '/models/scene-routes/batch',
        { ...(workspaceId ? { workspace_id: workspaceId } : {}), model_key: modelKey },
      );
      await load(workspaceId);
      return res;
    } catch (e: any) {
      error.value = e?.message ?? '批量应用失败';
      throw e;
    } finally {
      saving.value = '';
    }
  };

  const create = async (body: Record<string, any>) => {
    const row = await api.post<ModelView>('/models', body);
    await load(currentWs.value);
    return row;
  };

  const update = async (id: string, body: Record<string, any>) => {
    const row = await api.put<ModelView>(`/models/${id}`, body);
    await load(currentWs.value);
    return row;
  };

  const remove = async (id: string) => {
    const res = await api.del(`/models/${id}`);
    await load();
    return res;
  };

  /** 拉目录：不落库，只回候选列表；codex 拿不到时会返回空（后端不假装能发现） */
  const discover = (mode: 'bridge' | 'byok', opts: { provider?: string; endpoint?: string; api_key?: string } = {}) =>
    api.post<{ models: Array<{ modelId: string; label: string; contextWindow?: number }>; error?: string }>(
      '/models/discover',
      { mode, ...opts },
    );

  const probe = (id: string) =>
    api.post<{ probe: { ok: boolean; latencyMs: number; detail: string; models?: any[] } }>(`/models/${id}/probe`);

  /** 插件中心的本地引擎清单（模型管理只消费这个，不自己扫 PATH） */
  const engines = (pluginId = LOCAL_ENGINE_PLUGIN_ID) =>
    api.get<{ engines: EngineView[]; observedAt?: string }>(`/plugins/${pluginId}/engines`);

  /**
   * 开放本地引擎：建分组并写入该引擎的模型。
   * enabledModels 传了 = 只开放勾选的 modelId（其余进组但停用）；不传 = 全部开放。
   */
  const attachEngine = async (engine: string, enabledModels?: string[]) => {
    const res = await api.post<AttachResult>(
      `/plugins/${LOCAL_ENGINE_PLUGIN_ID}/engines/${encodeURIComponent(engine)}/attach`,
      {},
    );
    await load(currentWs.value);
    return res;
  };

  /** 重新拉目录，增量同步一个已有分组 */
  const syncGroup = async (key: string) => {
    const res = await api.post<AttachResult>(`/plugins/${LOCAL_ENGINE_PLUGIN_ID}/engines/${encodeURIComponent(key.replace(/^engine:/, ''))}/sync`, {});
    await load(currentWs.value);
    return res;
  };

  /** 移除分组：分组行 + 组内模型一起删（引用的路由会降级；key 稳定，重新接入即恢复） */
  const removeGroup = async (key: string) => {
    const res = await api.post<RemoveGroupResult>(`/plugins/${LOCAL_ENGINE_PLUGIN_ID}/engines/${encodeURIComponent(key.replace(/^engine:/, ''))}/detach`, {});
    await load(currentWs.value);
    return res;
  };

  return {
    models,
    routes,
    groups,
    grouped,
    loading,
    saving,
    error,
    load,
    modelsOfKind,
    setRoute,
    batchApply,
    create,
    update,
    remove,
    discover,
    probe,
    engines,
    attachEngine,
    syncGroup,
    removeGroup,
  };
};
