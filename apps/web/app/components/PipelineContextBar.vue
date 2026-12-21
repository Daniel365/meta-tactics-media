<script setup lang="ts">
/**
 * 全局流水线导航条（docs/PIPELINE_REDESIGN.md §5.4）。
 * 顶栏下方居中的悬浮胶囊：把工作台配置的创作环节全部展示，替代左侧「创作流程」菜单。
 * 有 ?content= 锁定该线；否则用主推 focus。数据来自共享 usePipeline（不另起轮询）。
 */
import {
  AlertCircle, ArrowRight, ChartNoAxesCombined, Check, Circle, Clapperboard, Compass, Images,
  Loader2, Minus, PenTool, Repeat2, Send, Star,
} from 'lucide-vue-next';
import type { Component } from 'vue';
import { STAGE_LABEL, STAGE_HREF } from '~/types/pipeline';
import type { StageKey, StageState } from '~/types/pipeline';

const FALLBACK_STAGES: StageKey[] = ['sources', 'writing', 'production', 'cover', 'repurpose', 'distribute', 'review'];
const PATH_STAGE: Record<string, StageKey> = {
  '/sources': 'sources', '/writing': 'writing', '/production': 'production', '/cover': 'cover',
  '/repurpose': 'repurpose', '/distribute': 'distribute', '/publish': 'review',
};

// 每个环节自己的图标：和侧栏/命令面板的创作流程图标一一对应。
const STAGE_ICON: Record<StageKey, Component> = {
  sources: Compass,
  writing: PenTool,
  production: Clapperboard,
  cover: Images,
  repurpose: Repeat2,
  distribute: Send,
  review: ChartNoAxesCombined,
};

const route = useRoute();
const workspace = useWorkspace();
const wsId = computed(() => String(workspace.value?.id ?? ''));
const pipeline = usePipeline(wsId);
const contentId = computed(() => String(route.query.content ?? ''));
const currentStage = computed<StageKey | null>(() => PATH_STAGE[route.path] ?? null);

const thread = computed(() => {
  const data = pipeline.data.value;
  if (!data) return null;
  const id = contentId.value;
  if (id) return data.active.find((t) => t.threadId === id || t.contentId === id) ?? null;
  return data.active.find((t) => t.threadId === data.focusThreadId) ?? null;
});

/** 工作台配置的环节全部展示（不再截断到当前环节）；配置未加载时回退到全部 7 段。 */
const cells = computed(() => {
  const data = pipeline.data.value;
  const keys = data?.enabledStages?.length ? data.enabledStages : FALLBACK_STAGES;
  return keys.map((k, i) => {
    const cell = thread.value?.stages[k];
    const base = cell?.href || STAGE_HREF[k];
    const [path, query = ''] = base.split('?');
    const params = new URLSearchParams(query);
    const id = thread.value?.contentId || thread.value?.threadId || contentId.value;
    if (id && !params.has('content')) params.set('content', id);
    params.set('from', 'pipeline');
    return {
      key: k,
      index: i + 1,
      label: STAGE_LABEL[k],
      state: (cell?.state ?? 'todo') as StageState,
      href: `${path}?${params.toString()}`,
    };
  });
});

// 状态 → lucide 图标：统一线性笔画。
const stateIcon: Record<StageState, Component> = {
  done: Check,
  running: Loader2,
  failed: AlertCircle,
  todo: Circle,
  skipped: Minus,
};

// 状态 → 语义色 token：明暗主题自适应。
const stateTone: Record<StageState, string> = {
  done: 'text-success',
  running: 'text-primary',
  failed: 'text-destructive',
  todo: 'text-muted',
  skipped: 'text-muted/60',
};
</script>

<template>
  <!-- 容器查询壳：按顶栏实际可用宽度切换单行胶囊 / 双行紧凑卡，不依赖视口宽度 -->
  <div class="pipeline-context-shell">
    <nav
      aria-label="创作流程"
      data-pipeline-context
      class="pipeline-context-bar pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-border bg-card/95 py-1.5 pl-3 pr-2 shadow-lg shadow-black/[0.06] backdrop-blur-md dark:border-border/80 dark:shadow-black/30"
    >
      <!-- 当前内容 / 总览入口 -->
      <NuxtLink
        to="/today"
        class="pipeline-context-current flex min-w-0 shrink-0 items-center gap-1.5 rounded-full px-1 py-0.5 transition-colors hover:text-primary"
        title="今天从哪开始 · 总览"
      >
        <Star class="h-3.5 w-3.5 shrink-0 fill-primary text-primary" aria-hidden="true" />
        <span class="pipeline-context-caption hidden shrink-0 text-[11px] text-muted-foreground md:inline">当前内容</span>
        <span class="pipeline-context-title max-w-[10ch] truncate text-[12px] font-semibold text-foreground sm:max-w-[20ch]">
          {{ thread ? `《${thread.title}》` : '开始第一条创作' }}
        </span>
      </NuxtLink>

      <span class="pipeline-context-divider mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

      <!-- 工作台配置的全部环节；宽屏一行胶囊，窄容器改 7 等分纵向节点 -->
      <div class="pipeline-context-scroller flex min-w-0 flex-1 items-center overflow-x-auto scrollbar-none">
        <ol class="pipeline-context-stages flex items-center gap-1">
          <li v-for="c in cells" :key="c.key" class="pipeline-context-step">
            <NuxtLink
              :to="c.href"
              :aria-current="c.key === currentStage ? 'step' : undefined"
              class="pipeline-context-stage group inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[12px] transition-colors"
              :class="c.key === currentStage
                ? 'is-current bg-primary font-semibold text-primary-foreground shadow-sm'
                : 'text-foreground/75 hover:bg-secondary hover:text-foreground'"
              :title="`前往${c.label}${c.key === currentStage ? '（当前环节）' : '，查看或重新编辑'}`"
            >
              <component
                :is="STAGE_ICON[c.key]"
                class="pipeline-context-stage-icon h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <span class="pipeline-context-stage-label whitespace-nowrap">{{ c.label }}</span>
              <component
                :is="stateIcon[c.state]"
                class="pipeline-context-stage-state h-3 w-3 shrink-0"
                :class="[
                  c.key === currentStage ? 'text-primary-foreground/85' : stateTone[c.state],
                  c.state === 'running' ? 'animate-spin' : '',
                ]"
                aria-hidden="true"
              />
            </NuxtLink>
          </li>
        </ol>
      </div>

      <span class="pipeline-context-divider mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />

      <!-- 查看流水线（窄容器保留，不再按视口隐藏） -->
      <NuxtLink
        to="/today"
        class="pipeline-context-overview hidden shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/10 sm:inline-flex"
      >
        流水线
        <ArrowRight class="h-3 w-3" aria-hidden="true" />
      </NuxtLink>
    </nav>
  </div>
</template>

<style scoped>
.pipeline-context-shell {
  display: flex;
  flex: 1 1 100%;
  min-width: 0;
  justify-content: center;
  container-type: inline-size;
}

/* 单行胶囊靠内容实测约需 960px；留出字体差异余量，可用宽度 ≤ 980px 时改双行卡片 */
@container (max-width: 980px) {
  .pipeline-context-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "current overview"
      "stages stages";
    align-items: center;
    column-gap: 0.5rem;
    row-gap: 0.25rem;
    width: 100%;
    padding: 0.375rem 1px 0.25rem;
    border-radius: 1.125rem;
  }

  .pipeline-context-current {
    grid-area: current;
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    padding-left: 0.375rem;
  }

  .pipeline-context-caption {
    display: none;
  }

  .pipeline-context-title {
    flex: 1 1 auto;
    min-width: 0;
    max-width: 100%;
  }

  .pipeline-context-divider {
    display: none;
  }

  .pipeline-context-overview {
    grid-area: overview;
    display: inline-flex;
    padding-right: 0.375rem;
  }

  .pipeline-context-scroller {
    grid-area: stages;
    flex: none;
    width: 100%;
    overflow-x: visible;
  }

  .pipeline-context-stages {
    width: 100%;
    gap: 0;
  }

  .pipeline-context-step {
    flex: 1 1 0%;
    min-width: 0;
  }

  .pipeline-context-stage {
    display: grid;
    grid-template-columns: auto auto;
    grid-template-areas:
      "icon state"
      "label label";
    place-content: center;
    justify-items: center;
    align-items: center;
    column-gap: 0.1875rem;
    row-gap: 0.125rem;
    width: 100%;
    min-width: 0;
    min-height: 2.75rem;
    padding: 0.25rem 0.0625rem;
    border-radius: 0.75rem;
    font-size: 0.6875rem;
    line-height: 1.2;
    text-align: center;
  }

  .pipeline-context-stage-icon {
    grid-area: icon;
  }

  .pipeline-context-stage-label {
    grid-area: label;
    justify-self: center;
    max-width: 100%;
    line-height: 1.2;
  }

  .pipeline-context-stage-state {
    grid-area: state;
  }
}

/* 最窄档（约 320px 视口）：7 等分每格约 44px，四字环节用 10.5px 保证不截断 */
@container (max-width: 322px) {
  .pipeline-context-stage {
    font-size: 0.65625rem;
  }
}
</style>
