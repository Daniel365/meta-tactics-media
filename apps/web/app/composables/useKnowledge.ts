/**
 * 知识库连接（ima / Obsidian / 飞书）前端契约层。
 * 字段与后端全下划线对齐；连接默认关闭，分级授权（只读检索 / 导入 / 回写）分开授予。
 * 管理端不管用户的连接，凭证只归用户本人（ima Key 加密存储、脱敏回显）。
 */
export type KnowledgeProvider = 'obsidian' | 'feishu' | 'ima';
export type KnowledgeStatus = 'disabled' | 'not_configured' | 'ready' | 'error';

export interface KnowledgePermissions {
  read: boolean;
  import: boolean;
  write: boolean;
}

export interface KnowledgeIndexStatus {
  entry_count: number;
  vector_count: number;
  mode: 'keyword' | 'hybrid';
  mode_label: string;
  last_indexed_at: string | null;
  degraded_reason: string | null;
  credits: number;
}

export interface KnowledgeIndexHit {
  provider: KnowledgeProvider;
  external_id: string;
  title: string;
  source_url?: string | null;
  source_id?: string | null;
  excerpt?: string | null;
  excerpt_missing?: boolean;
  paragraph_index: number;
  confidence: number;
  score: number;
}

export interface KnowledgeConnector {
  provider: KnowledgeProvider;
  enabled: boolean;
  permissions: KnowledgePermissions;
  config: Record<string, any>;
  status: KnowledgeStatus;
  status_message?: string;
  updated_at?: string;
  index?: KnowledgeIndexStatus | null;
}

export interface KnowledgeSearchItem {
  external_id: string;
  title: string;
  excerpt?: string;
  source_url?: string;
  updated_at?: string;
  provider: KnowledgeProvider;
}

export interface KnowledgeExportReceipt {
  provider: KnowledgeProvider;
  external_id?: string;
  url?: string;
  path?: string;
}

export const KNOWLEDGE_PROVIDERS: KnowledgeProvider[] = ['ima', 'obsidian', 'feishu'];

/** 内置知识连接器插件 id（用户插件中心维护与配置；状态/配置单一真相仍是知识连接器） */
export const KNOWLEDGE_PLUGIN_IDS: Record<KnowledgeProvider, string> = {
  ima: 'knowledge-ima',
  obsidian: 'knowledge-obsidian',
  feishu: 'knowledge-feishu',
};
export const knowledgeProviderOfPlugin = (pluginId: string): KnowledgeProvider | null =>
  (Object.entries(KNOWLEDGE_PLUGIN_IDS).find(([, id]) => id === pluginId)?.[0] as KnowledgeProvider) ?? null;

export const KNOWLEDGE_META: Record<
  KnowledgeProvider,
  {
    name: string;
    tagline: string;
    description: string;
    export_label: string;
    trust: { read_scope: string; stored_where: string; who_can_see: string; how_to_disconnect: string };
  }
> = {
  ima: {
    name: 'ima',
    tagline: '资料库与问答',
    description: '查你 ima 知识库与笔记里的资料，挑中的条目加入选题池或素材库；成品也可回存 ima。',
    export_label: '存到 ima',
    trust: {
      read_scope: '只在你点搜索时，按关键词查你的 ima 知识库与笔记；不全量搬运、不后台扫描。',
      stored_where: '搜索结果不落库；只有你亲手加入选题池/素材库的条目才存进梦媒，并标注来源 ima。凭证加密存储、脱敏回显。',
      who_can_see: '只有你本人。管理端看不到你的连接、凭证与内容，不跨用户混用，不拿你的知识训练模型。',
      how_to_disconnect: '在本页点「断开连接」删除配置与凭证；也可去 ima 开放接口页撤销这把钥匙。已加入素材库的条目保留。',
    },
  },
  obsidian: {
    name: 'Obsidian',
    tagline: '本地长期沉淀',
    description: '读你指定文件夹里的笔记当原料，精选素材与复盘写回你指定的导出文件夹。原文不出你的电脑。',
    export_label: '存到 Obsidian',
    trust: {
      read_scope: '只读你亲手勾选的文件夹，范围外等于不存在；没有全库默认，不碰 Obsidian 配置目录、不改你手写的笔记。',
      stored_where: '笔记原文留在你电脑的 vault 里；只有你亲手加入选题池/素材库的条目才存进梦媒，并标注来源 Obsidian。',
      who_can_see: '只有你本人。管理端看不到你的 vault 路径与笔记内容，不跨用户混用，不拿你的知识训练模型。',
      how_to_disconnect: '在本页点「断开连接」删除配置与索引；vault 里的文件一个不动。已加入素材库的条目保留。',
    },
  },
  feishu: {
    name: '飞书',
    tagline: '协作与交付',
    description: '用你自己的飞书身份查文档、把成稿发成飞书文档给人看；妙记与文档也可挑进素材库。',
    export_label: '发到飞书',
    trust: {
      read_scope: '只在你点搜索时查你的飞书文档；不读聊天记录、不后台扫描。',
      stored_where: '搜索结果不落库；只有你亲手加入选题池/素材库的条目才存进梦媒，并标注来源飞书。飞书授权留在你电脑上，token 不经梦媒。',
      who_can_see: '只有你本人。管理端看不到你的飞书内容，不跨用户混用，不拿你的知识训练模型。',
      how_to_disconnect: '在本页点「断开连接」删除配置与索引；飞书里的文档不动。已加入素材库的条目保留。',
    },
  },
};

export const KNOWLEDGE_STATUS_META: Record<KnowledgeStatus, { label: string; tone: 'muted' | 'accent' | 'success' | 'danger' }> = {
  disabled: { label: '未开启', tone: 'muted' },
  not_configured: { label: '未配置', tone: 'accent' },
  ready: { label: '已连接', tone: 'success' },
  error: { label: '异常', tone: 'danger' },
};

/** 后端没返回某一方时，前端诚实按未开启渲染，不假装已连接 */
export const defaultConnector = (provider: KnowledgeProvider): KnowledgeConnector => ({
  provider,
  enabled: false,
  permissions: { read: true, import: false, write: false },
  config: {},
  status: 'disabled',
  status_message: '',
});

export const normalizeConnector = (raw: any): KnowledgeConnector => {
  const provider = raw?.provider as KnowledgeProvider;
  const base = defaultConnector(provider);
  return {
    ...base,
    enabled: Boolean(raw?.enabled),
    permissions: {
      read: raw?.permissions?.read !== false,
      import: Boolean(raw?.permissions?.import),
      write: Boolean(raw?.permissions?.write),
    },
    config: {
      ...(raw?.config && typeof raw.config === 'object' ? raw.config : {}),
      // detected_vaults 约定在 obsidian config 里；顶层带了也认，不因此改契约其他部分
      ...(!raw?.config?.detected_vaults && Array.isArray(raw?.detected_vaults)
        ? { detected_vaults: raw.detected_vaults }
        : {}),
    },
    status: (['disabled', 'not_configured', 'ready', 'error'].includes(raw?.status)
      ? raw.status
      : raw?.enabled
        ? 'not_configured'
        : 'disabled') as KnowledgeStatus,
    status_message: raw?.status_message ?? '',
    updated_at: raw?.updated_at,
    index: raw?.index ?? null,
  };
};

export const useKnowledgeApi = () => {
  const api = useApi();
  return {
    listConnectors: async (): Promise<KnowledgeConnector[]> => {
      const data = await api.get<any>('/knowledge/connectors');
      const list: any[] = Array.isArray(data) ? data : (data?.connectors ?? []);
      const byProvider = new Map(list.map((c) => [c?.provider, normalizeConnector(c)]));
      return KNOWLEDGE_PROVIDERS.map((p) => byProvider.get(p) ?? defaultConnector(p));
    },
    saveConnector: (provider: KnowledgeProvider, body: { enabled: boolean; permissions: KnowledgePermissions; config: Record<string, any> }) =>
      api.put<any>(`/knowledge/connectors/${provider}`, body),
    disconnect: (provider: KnowledgeProvider) => api.del<any>(`/knowledge/connectors/${provider}`),
    search: async (provider: KnowledgeProvider, query: string, limit = 20): Promise<KnowledgeSearchItem[]> => {
      const data = await api.post<any>(`/knowledge/${provider}/search`, { query, limit });
      const items: any[] = Array.isArray(data) ? data : (data?.items ?? []);
      return items.map((it) => ({ ...it, provider: it?.provider ?? provider }));
    },
    importItem: (provider: KnowledgeProvider, body: { external_id: string; workspace_id: string; save_to_library?: boolean }) =>
      api.post<any>(`/knowledge/${provider}/import`, body),
    exportItem: (
      provider: KnowledgeProvider,
      body: { workspace_id: string; source_id?: string; title: string; content_markdown: string },
    ) => api.post<KnowledgeExportReceipt>(`/knowledge/${provider}/export`, body),
    indexStatus: () => api.get<any>('/knowledge/index/status'),
    rebuildIndex: (provider?: KnowledgeProvider) =>
      api.post<any>('/knowledge/index/rebuild', provider ? { provider } : {}),
    searchIndex: (query: string, limit = 10) =>
      api.post<any>('/knowledge/index/search', { query, limit }),
    citedDraft: (body: { workspace_id: string; topic: string }) =>
      api.post<any>('/knowledge/index/cited-draft', body),
    repurposeFromIndex: (body: { provider: KnowledgeProvider; external_id: string; workspace_id: string }) =>
      api.post<any>('/knowledge/index/repurpose', body),
    topicCross: (workspace_id: string) =>
      api.get<any>(`/knowledge/index/topic-cross?workspace_id=${encodeURIComponent(workspace_id)}`),
    listWriteRules: () => api.get<any>('/knowledge/write-rules'),
    createWriteRule: (body: any) => api.post<any>('/knowledge/write-rules', body),
    updateWriteRule: (id: string, body: any) => api.put<any>(`/knowledge/write-rules/${id}`, body),
    deleteWriteRule: (id: string) => api.del<any>(`/knowledge/write-rules/${id}`),
    previewWriteRule: (body: any) => api.post<any>('/knowledge/write-rules/preview', body),
    trialWrite: (id: string) => api.post<any>(`/knowledge/write-rules/${id}/trial`, {}),
    listWriteRecords: () => api.get<any>('/knowledge/write-rules/records/list'),
    obsidianFolders: async (vault_path: string): Promise<string[]> => {
      const data = await api.post<any>('/knowledge/obsidian/folders', { vault_path });
      const folders: any[] = Array.isArray(data) ? data : (data?.folders ?? []);
      return folders
        .map((f) => (typeof f === 'string' ? f : String(f?.path ?? f?.name ?? '')))
        .filter(Boolean);
    },
  };
};
