/** 统一流水线类型（docs/PIPELINE_REDESIGN.md §3.3），与后端 pipeline.service.ts 对齐 */

export type StageKey =
  | 'sources' | 'writing' | 'production' | 'cover'
  | 'repurpose' | 'distribute' | 'review';

export type StageState = 'done' | 'running' | 'failed' | 'todo' | 'skipped';

export interface StageCell {
  key: StageKey;
  state: StageState;
  evidence?: string;
  blocker?: string;
  checks?: Array<{ label: string; ok: boolean }>;
  jobId?: string;
  href?: string;
  warning?: boolean;
  skipped?: boolean;
  stale?: boolean;
}

export interface ThreadItem {
  threadId: string;
  contentId: string;
  title: string;
  updatedAt: string;
  status: 'ok' | 'warning' | 'error';
  stages: Partial<Record<StageKey, StageCell>>;
  currentStage: StageKey | null;
  currentLabel: string;
  isCurrentDone: boolean;
  currentState: StageState | null;
  stepProgress: string;
  nextAction: string;
  nextLabel: string;
  nextHref: string;
  blocker?: string;
}

export interface PipelineData {
  workspaceId: string;
  generatedAt: string;
  stagesMeta: Array<{ key: StageKey; label: string; href: string }>;
  enabledStages: StageKey[];
  active: ThreadItem[];
  trash: ThreadItem[];
  focusThreadId: string | null;
}

export interface PipelineSummary {
  workspaceId: string;
  generatedAt: string;
  /** 请求的线 id 回显（?threadId= / ?content=），未指定为 '' */
  requestedThreadId?: string;
  /** 指定线汇总（未指定或线不存在时回落 focus） */
  current?: PipelineSummary['focus'];
  focus: {
    threadId: string;
    title: string;
    currentStage: StageKey | null;
    currentLabel: string;
    isCurrentDone: boolean;
    currentState: StageState | null;
    stepProgress: string;
    nextLabel: string;
    nextHref: string;
    blocker?: string;
    stages?: Partial<Record<StageKey, StageState>>;
  } | null;
  running: Array<{ threadId: string; stage: StageKey; jobId: string; progress: number }>;
  attention: Array<{
    threadId: string; title: string; stage: StageKey | null;
    state: StageState | null; blocker?: string; href: string;
  }>;
  counts: { active: number; error: number; running: number };
  enabledStages: StageKey[];
}

export const STAGE_LABEL: Record<StageKey, string> = {
  sources: '选题', writing: '成稿', production: '成片', cover: '封面',
  repurpose: '一稿多吃', distribute: '发布', review: '复盘',
};

/**
 * 工作台阶段清单（01~07，含发布）——唯一来源。
 * 切换器（AppWorkspaceSwitcher）与工作台设置（WorkspaceRulesPanel）共用，
 * 避免两处各写一份、段数/标签对不上（切换器曾漏掉 distribute）。
 */
export const WORKSPACE_STAGES: ReadonlyArray<{ key: StageKey; index: string; label: string }> = [
  { key: 'sources', index: '01', label: '选题' },
  { key: 'writing', index: '02', label: '成稿' },
  { key: 'production', index: '03', label: '成片' },
  { key: 'cover', index: '04', label: '视频封面' },
  { key: 'repurpose', index: '05', label: '一稿多吃' },
  { key: 'distribute', index: '06', label: '发布' },
  { key: 'review', index: '07', label: '复盘' },
];

export const STAGE_HREF: Record<StageKey, string> = {
  sources: '/sources', writing: '/writing', production: '/production', cover: '/cover',
  repurpose: '/repurpose', distribute: '/distribute', review: '/publish',
};

export const STATE_ICON: Record<StageState, string> = {
  done: '✓', running: '◐', failed: '⚠', todo: '○', skipped: '–',
};

export const STATE_COLOR: Record<StageState, string> = {
  done: 'text-emerald-600', running: 'text-blue-600', failed: 'text-red-600',
  todo: 'text-muted', skipped: 'text-muted/50',
};
