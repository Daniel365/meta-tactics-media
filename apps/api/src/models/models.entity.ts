import type { ModelKind } from '../common/catalog/route-keys';

/** 三种模型来源：平台内置（扣积分）/ 用户自备 Key（花自己的 token）/ 本地桥接（花本机 agent 额度） */
export type ModelMode = 'builtin' | 'byok' | 'bridge';

export type { ModelKind };

/** 资产归属：platform=平台供给两边只读；user=普通用户；admin=管理员个人（与用户端互不可见） */
export type OwnerType = 'platform' | 'user' | 'admin';
/** 个人资产作用域（owner_user_id 列存 owner id：user 时为 users.id，admin 时为 admin_users.id） */
export type PersonalOwnerType = 'user' | 'admin';

/** llm_models 行（sqlite 原样，数值字段是 0/1） */
export interface LlmModelRow {
  id: string;
  key: string;
  label: string;
  mode: ModelMode;
  /** 逗号分隔的多选类别，如 'text' / 'text,image'（见 common/catalog/model-kinds.ts）；老数据单值兼容 */
  kind: string;
  provider: string;
  /** byok: base_url；bridge: CLI 名或本地 HTTP 端点；builtin: 留空（读 env） */
  endpoint: string;
  /** 厂商侧模型 id（区别于我们的 key） */
  model_id: string;
  /** byok: 指向 llm_secrets.id */
  secret_ref: string;
  /** JSON：ratios / resolutions / contextWindow / maxTokens / supportsImages */
  capabilities: string;
  credit_multiplier: number;
  enabled: number;
  /**
   * 桥接失败后的降级策略。
   * 'none'（默认）= 不降级，宁可失败也不把数据悄悄发到云端；
   * 'builtin' = 回落到内置通道。仅 bridge 模式有意义。
   */
  fallback: 'none' | 'builtin';
  /** 平台行 ''=全站；用户行 ''=仅本人，非空=共享给该工作台（所有权仍属 owner） */
  workspace_id: string;
  sort_order: number;
  source: string;
  /** 所属模型分组（llm_model_groups.key）；'' = 未分组（预置 / 手建 / BYOK） */
  group_key: string;
  owner_type: OwnerType;
  owner_user_id: string;
  instance_id: string;
  created_at: string;
  updated_at: string;
}

/** llm_model_groups 行：一个本地引擎接入后形成的分组（Codex CLI / OpenCode …） */
export interface LlmModelGroupRow {
  id: string;
  /** 稳定标识：'engine:codex' */
  key: string;
  label: string;
  /** 分组来源；目前只有 'local-engine' */
  source: string;
  /** 引擎 id（bridge adapter 的 provider）：codex / opencode / pi … */
  provider: string;
  /** 由哪个插件产生（本地 agent 模式关闭时按它删组）：'local-agent-bridge' */
  plugin_id: string;
  workspace_id: string;
  owner_type: OwnerType;
  owner_user_id: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 分组视图：组行 + 引擎实时状态（来自插件中心的引擎清单）+ 组内模型数 */
export interface LlmModelGroupView {
  key: string;
  label: string;
  source: string;
  provider: string;
  plugin_id: string;
  workspace_id: string;
  owner_type?: OwnerType;
  sort_order: number;
  installed: boolean;
  /** 是否启用（false = 已安装但被用户在本地桥接里手动禁用） */
  enabled?: boolean;
  version?: string;
  chat: boolean;
  model_count: number;
  created_at: string;
  updated_at: string;
}

/** llm_scene_routes 行 */
export interface SceneRouteRow {
  /** platform=平台默认；user=工作台路由；admin=管理员个人路由（owner_id=admin_users.id） */
  owner_type: OwnerType;
  owner_id: string;
  workspace_id: string;
  surface: string;
  kind: ModelKind;
  model_key: string;
  updated_at: string;
}

/** 对外暴露的模型视图：绝不带明文 key，只给末四位提示 */
export interface LlmModelView {
  /** 内部 id：PUT/DELETE/probe 都按它定位（key 可被用户改，id 不变） */
  id: string;
  key: string;
  label: string;
  mode: ModelMode;
  /** 可多选：同一模型可同时用于文本 / 生图 / 生视频环节 */
  kinds: ModelKind[];
  provider: string;
  endpoint: string;
  model_id: string;
  capabilities: Record<string, unknown>;
  credit_multiplier: number;
  enabled: boolean;
  /** 本地引擎分组模型：引擎整体开关（插件中心）是否启用；false = 引擎已停用，不进模型选择（enabled 是单模型展示开关，两者独立） */
  engine_enabled?: boolean;
  fallback: 'none' | 'builtin';
  workspace_id: string;
  sort_order: number;
  source: string;
  builtin: boolean;
  /** 所属分组 key（来自本地引擎的模型）；'' = 未分组 */
  group_key: string;
  owner_type: OwnerType;
  instance_id: string;
  /** byok 才有：密钥末四位 */
  secret_hint?: string;
  created_at: string;
  updated_at: string;
}

/** 桥接/BYOK 探测出来的候选模型 */
export interface DiscoveredModel {
  modelId: string;
  label: string;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
  /** bridge/byok 探测时顺带返回的目录 */
  models?: DiscoveredModel[];
}
