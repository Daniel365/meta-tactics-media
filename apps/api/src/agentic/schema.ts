// 对应调研文档 §4.1 核心类型（Agentic Copilot）。前端可镜像此文件。

export type AgentActionType =
  | 'navigate'       // 页面跳转（复用 nav.* 命令）
  | 'setFilter'      // 设置选题筛选（场景1核心）
  | 'collect'        // 按规则采集
  | 'searchTopics'   // 搜索/列出话题候选
  | 'selectTopic'    // 选中一个话题
  | 'generateDraft'  // 成稿（场景2核心）
  | 'saveDraft'      // 保存稿件/修订
  | 'importMaterials'// 打开/执行素材导入
  | 'voiceStart' | 'voiceStop'   // 语音开关
  | 'clarify'        // 缺参数/不懂习惯 → 选项卡片
  | 'produceVideo'   // 成片：POST /workspaces/:id/production/jobs（第 17 个动作）
  | 'cancelProduction' // produceVideo 的 Saga 补偿动作（DELETE jobs/:jobId）
  | 'notify';        // 纯进度/结论播报（不改变状态）

/** 规划来源标签：前端据此区分「模型规划」与「规则兜底」，避免把兜底误当成模型意图。 */
export type PlanSourceLabel = 'model' | 'rule-composite' | 'rule-filter' | 'rule-one-shot' | 'fallback-answer';
export type IntentLabel =
  | 'composite_draft'      // 找话题 + 选一个 + 按习惯成稿
  | 'composite_video'      // 上述 + 成片
  | 'topic_filter'         // 仅筛选
  | 'general';

export interface ClarifyOption {
  id: string;
  label: string;       // 选项标题，如「偏干货教程」
  description?: string; // 每项后果/说明，参考 v0/agentic-ux「ask in options」
}

export interface AgentAction {
  id: string;                    // 本次调用唯一 id（对应 OpenAI tool_call.id / call_id）
  type: AgentActionType;
  params: Record<string, unknown>;
  confirmRequired?: boolean;     // 写操作/危险动作必须二次确认
  /** Saga 补偿：失败时回滚该动作所需的反向动作 id + 参数 */
  compensation?: { type: AgentActionType; params: Record<string, unknown> };
}

// 模型侧 tool_call（OpenAI-compatible）
export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: AgentActionType; arguments: string }; // arguments 为 JSON 字符串
}

// 回填给模型的工具结果
export interface ToolResultMessage {
  role: 'tool';
  tool_call_id: string;
  content: string; // JSON 序列化 {ok, data?, error?, stepStatus?}
}

// 执行进度事件（SSE 推给前端时间线）
export interface StepEvent {
  planId: string;
  stepId: string;
  action: AgentActionType;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'compensated' | 'skipped';
  message: string;         // 中文进度，如「正在按低粉爆款筛选抖音/codex…」
  at: number;
}

// 计划（Saga 实例）
export interface AgentPlan {
  planId: string;
  userId: string;
  steps: AgentAction[];
  cursor: number;          // 断点续跑位置
  status: 'planning' | 'running' | 'awaiting_clarify' | 'awaiting_confirm'
        | 'compensating' | 'completed' | 'failed';
  history: StepEvent[];
  /** 规划来源与意图标签：用于前端区分模型规划/规则兜底，避免误导用户。 */
  sourceLabel?: PlanSourceLabel;
  intent?: IntentLabel;
  /**
   * 本 plan 使用的模型 key（用户在副驾输入区显式选的）。
   * 存在 plan 上，后续 /result 续跑才能沿用同一个模型，不会中途掉回路由默认。
   */
  modelKey?: string;
  /** 实际命中模型的展示名，供前端在结论里说明「用的是谁」；与 modelKey 可能不同（继承/降级时） */
  modelLabel?: string;
}
