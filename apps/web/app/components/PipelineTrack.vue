<script setup lang="ts">
import { STATE_COLOR, STATE_ICON, STAGE_LABEL } from '~/types/pipeline';
import type { PipelineData, StageKey, ThreadItem } from '~/types/pipeline';

const props = defineProps<{ data: PipelineData; loading?: boolean }>();
const emit = defineEmits<{
  focus: [threadId: string];
  skip: [payload: { threadId: string; stage: StageKey }];
  archive: [threadId: string];
  restore: [threadId: string];
}>();

const view = ref<'active' | 'trash'>('active');
const showAllStages = ref(false);

const items = computed<ThreadItem[]>(() => view.value === 'trash' ? props.data.trash : props.data.active);

function go(item: ThreadItem) {
  navigateTo(item.nextHref);
}
function cellOf(item: ThreadItem, key: StageKey) {
  return item.stages[key] ?? { key, state: 'todo' as const };
}
function stageDone(item: ThreadItem, key: StageKey) {
  return ['done', 'skipped'].includes(cellOf(item, key).state);
}
function visibleStages(data: PipelineData): StageKey[] {
  const keys = (data.enabledStages?.length ? data.enabledStages : data.stagesMeta.map((s) => s.key));
  return showAllStages.value ? keys : keys.filter((k) => k !== 'review');
}
function toggleSkip(item: ThreadItem, key: StageKey) {
  emit('skip', { threadId: item.threadId, stage: key });
}
</script>

<template>
  <section class="space-y-4">
    <header class="flex items-center justify-between gap-3 flex-wrap">
      <div class="flex items-center gap-2">
        <h2 class="text-base font-semibold">工作台</h2>
        <span class="text-xs text-muted">{{ data.active.length }} 条内容线 · 只显示进度未到「复盘」的</span>
      </div>
      <div class="flex items-center gap-2 text-xs">
        <button
          class="px-2.5 py-1 rounded border border-line"
          :class="view === 'active' ? 'bg-ink text-paper border-ink' : ''"
          @click="view = 'active'"
        >进行中</button>
        <button
          class="px-2.5 py-1 rounded border border-line"
          :class="view === 'trash' ? 'bg-ink text-paper border-ink' : ''"
          @click="view = 'trash'"
        >回收区</button>
        <button class="px-2.5 py-1 rounded border border-line" @click="showAllStages = !showAllStages">
          {{ showAllStages ? '收起复盘' : '显示复盘' }}
        </button>
      </div>
    </header>

    <div v-if="loading && !data" class="text-sm text-muted">加载中…</div>
    <div v-else-if="!items.length" class="border border-dashed border-line rounded-lg p-8 text-center text-sm text-muted">
      {{ view === 'trash' ? '回收区是空的' : '还没有内容线，去「选题」建一条' }}
    </div>

    <article
      v-for="item in items"
      :key="item.threadId"
      class="border border-line rounded-lg p-4 background-card space-y-3"
      :class="data.focusThreadId === item.threadId ? 'ring-1 ring-accent' : ''"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span
              v-if="data.focusThreadId === item.threadId"
              class="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent shrink-0"
            >主推</span>
            <h3 class="font-medium text-sm truncate">{{ item.title }}</h3>
          </div>
          <p class="text-xs text-muted mt-1">{{ item.stepProgress }} 步 · 更新于 {{ item.updatedAt?.slice(0, 16) }}</p>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button
            v-if="view === 'active'"
            class="text-xs px-2 py-1 rounded border border-line hover:bg-ink hover:text-paper"
            @click="emit('focus', item.threadId)"
          >设为主推</button>
          <button
            v-if="view === 'active'"
            class="text-xs px-2 py-1 rounded border border-line hover:bg-ink hover:text-paper"
            @click="emit('archive', item.threadId)"
          >归档</button>
          <button
            v-if="view === 'trash'"
            class="text-xs px-2 py-1 rounded border border-line hover:bg-ink hover:text-paper"
            @click="emit('restore', item.threadId)"
          >恢复</button>
        </div>
      </div>

      <!-- 7 段进度条：当前位置高亮，已完成/跳过灰显，失败红标，可跳过段双击跳过 -->
      <div class="flex flex-wrap items-center gap-1.5">
        <template v-for="(key, idx) in visibleStages(data)" :key="key">
          <button
            class="flex items-center gap-1 px-2 py-1 rounded text-xs border transition-colors"
            :class="[
              cellOf(item, key).state === 'running' ? 'border-blue-500 bg-blue-500/10' :
              cellOf(item, key).state === 'failed' ? 'border-red-500 bg-red-500/10' :
              cellOf(item, key).state === 'done' ? 'border-emerald-500/40 bg-emerald-500/5' :
              cellOf(item, key).state === 'skipped' ? 'border-line opacity-50' : 'border-line',
              item.currentStage === key ? 'ring-1 ring-accent' : '',
            ]"
            :title="cellOf(item, key).blocker || STAGE_LABEL[key]"
            @click="go({ ...item, nextHref: cellOf(item, key).href || item.nextHref })"
            @dblclick="key === 'repurpose' && toggleSkip(item, key)"
          >
            <span :class="STATE_COLOR[cellOf(item, key).state]">{{ STATE_ICON[cellOf(item, key).state] }}</span>
            <span>{{ STAGE_LABEL[key] }}</span>
          </button>
          <span v-if="idx < visibleStages(data).length - 1" class="text-muted text-xs">›</span>
        </template>
      </div>

      <div class="flex items-center justify-between gap-3 border-t border-line pt-3">
        <p class="text-xs" :class="item.currentState === 'failed' ? 'text-red-600' : 'text-muted'">
          <span v-if="item.currentState === 'failed'">⚠ {{ item.blocker || item.nextAction }}</span>
          <span v-else>{{ item.nextAction }}</span>
        </p>
        <button class="shrink-0 text-xs px-3 py-1.5 rounded bg-ink text-paper hover:opacity-90" @click="go(item)">
          {{ item.nextLabel }} →
        </button>
      </div>
    </article>
  </section>
</template>
