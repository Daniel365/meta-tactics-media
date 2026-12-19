<script setup lang="ts">
/**
 * 创作页顶部上下文条（docs/PIPELINE_REDESIGN.md §5.4）。
 * 显示「当前内容《×》· 选题 ✓ › 成稿 ✓ › 成片 ●」，让人一眼知道自己在流水线哪一步。
 * 有 ?content= 就锁定那条线；没有就用主推 focus。数据来自全局共享的 usePipeline（不另起轮询）。
 */
import { STAGE_LABEL, STATE_ICON, STATE_COLOR } from '~/types/pipeline';
import type { StageKey } from '~/types/pipeline';

const props = defineProps<{ stage: StageKey }>();

const route = useRoute();
const workspace = useWorkspace();
const wsId = computed(() => String(workspace.value?.id ?? ''));
const pipeline = usePipeline(wsId);

const contentId = computed(() => String(route.query.content ?? ''));

const thread = computed(() => {
  const data = pipeline.data.value;
  if (!data) return null;
  const id = contentId.value;
  if (id) return data.active.find((t) => t.threadId === id || t.contentId === id) ?? null;
  return data.active.find((t) => t.threadId === data.focusThreadId) ?? null;
});

const cells = computed(() => {
  const enabled = pipeline.data.value?.enabledStages ?? [];
  const idx = enabled.indexOf(props.stage);
  const keys = idx >= 0 ? enabled.slice(0, idx + 1) : [props.stage];
  return keys.map((k) => ({
    key: k,
    label: STAGE_LABEL[k],
    state: thread.value?.stages[k]?.state ?? 'todo',
  }));
});
</script>

<template>
  <div v-if="thread" class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] border border-border bg-selected/30 px-3 py-2 text-[11.5px]" data-pipeline-context>
    <span class="font-semibold">当前内容《{{ thread.title }}》</span>
    <span class="text-muted">·</span>
    <template v-for="(c, i) in cells" :key="c.key">
      <span class="inline-flex items-center gap-1" :class="STATE_COLOR[c.state]">
        <span>{{ STATE_ICON[c.state] }}</span>{{ c.label }}
      </span>
      <span v-if="i < cells.length - 1" class="text-muted">›</span>
    </template>
    <NuxtLink to="/today" class="ml-auto text-accent hover:underline">查看流水线 →</NuxtLink>
  </div>
</template>
