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
