<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next';
import { STATE_COLOR, STATE_ICON, STAGE_LABEL } from '~/types/pipeline';
import type { PipelineData, StageKey, ThreadItem } from '~/types/pipeline';

const props = defineProps<{ data: PipelineData; loading?: boolean }>();
const emit = defineEmits<{
  focus: [threadId: string];
  skip: [payload: { threadId: string; stage: StageKey }];
  archive: [threadId: string];
  restore: [threadId: string];
  remove: [threadId: string];
  batch: [payload: { action: 'archive' | 'restore' | 'delete'; threadIds: string[] }];
}>();

type ViewKey = 'active' | 'done' | 'trash';
const view = ref<ViewKey>('active');
const showAllStages = ref(false);
const selected = ref<Set<string>>(new Set());

// 删除二次确认：单条与批量共用一个弹窗，pending 记录待删 id 与展示标题
const confirmOpen = ref(false);
const pending = ref<{ ids: string[]; label: string } | null>(null);

// 完成线判定：currentStage 为空 = 全段 done（已进复盘），与后端 deriveThread 口径一致
const isDone = (i: ThreadItem) => i.currentStage === null;
const doneItems = computed(() => props.data.active.filter(isDone));
const doingItems = computed(() => props.data.active.filter((i) => !isDone(i)));
const items = computed<ThreadItem[]>(() =>
  view.value === 'trash' ? props.data.trash : view.value === 'done' ? doneItems.value : doingItems.value,
);
const allSelected = computed(() => items.value.length > 0 && items.value.every((i) => selected.value.has(i.threadId)));

function switchView(next: ViewKey) {
  view.value = next;
  selected.value = new Set();
}
function toggleOne(id: string) {
  const s = new Set(selected.value);
  if (s.has(id)) s.delete(id); else s.add(id);
  selected.value = s;
}
function toggleAll() {
  selected.value = allSelected.value ? new Set() : new Set(items.value.map((i) => i.threadId));
}

function askDelete(ids: string[], label: string) {
  if (!ids.length) return;
  pending.value = { ids, label };
  confirmOpen.value = true;
}
function confirmDelete() {
  if (!pending.value) return;
  const ids = pending.value.ids;
  if (ids.length === 1) emit('remove', ids[0]);
  else emit('batch', { action: 'delete', threadIds: ids });
  selected.value = new Set();
  confirmOpen.value = false;
  pending.value = null;
}
function cancelDelete() {
  confirmOpen.value = false;
  pending.value = null;
}

function runBatch(action: 'archive' | 'restore') {
  const ids = [...selected.value];
  if (!ids.length) return;
  emit('batch', { action, threadIds: ids });
  selected.value = new Set();
}

function go(item: ThreadItem) {
  navigateTo(item.nextHref);
}
function cellOf(item: ThreadItem, key: StageKey) {
  return item.stages[key] ?? { key, state: 'todo' as const };
}
function visibleStages(data: PipelineData): StageKey[] {
  const keys = (data.enabledStages?.length ? data.enabledStages : data.stagesMeta.map((s) => s.key));
  return showAllStages.value ? keys : keys.filter((k) => k !== 'review');
}
/** 术语副标题：流程条是主路径，段名行话就地解释（图例行 + chip 悬停共用一份） */
const STAGE_HINT: Partial<Record<StageKey, string>> = {
  writing: '成稿 = 把选题写成稿、定稿',
  production: '成片 = 配音拼画面，出视频',
  repurpose: '一稿多吃 = 一篇定稿，改成多平台版本',
};

function toggleSkip(item: ThreadItem, key: StageKey) {
  emit('skip', { threadId: item.threadId, stage: key });
}
</script>

<template>
  <section class="space-y-4">
    <header class="flex items-center justify-between gap-3 flex-wrap">
      <div class="flex items-baseline gap-2.5 flex-wrap">
        <h2 class="text-base font-semibold">工作台</h2>
        <span class="text-xs text-muted">
          {{ view === 'done' ? `${doneItems.length} 条已完成` : view === 'trash' ? `${data.trash.length} 条在回收区` : `${doingItems.length} 条进行中` }}
          · {{ view === 'active' ? '进度未到「复盘」的' : view === 'done' ? '全流程走完的线' : '已归档或已删除' }}
        </span>
      </div>
      <div class="flex items-center gap-2 text-xs">
        <button
          class="px-2.5 py-1 rounded-lg border border-border transition-colors"
          :class="view === 'active' ? 'bg-ink text-paper border-ink' : 'hover:bg-secondary'"
          @click="switchView('active')"
        >进行中 <span class="opacity-60">{{ doingItems.length }}</span></button>
        <button
          class="px-2.5 py-1 rounded-lg border border-border transition-colors"
          :class="view === 'done' ? 'bg-ink text-paper border-ink' : 'hover:bg-secondary'"
          @click="switchView('done')"
        >已完成 <span class="opacity-60">{{ doneItems.length }}</span></button>
        <button
          class="px-2.5 py-1 rounded-lg border border-border transition-colors"
          :class="view === 'trash' ? 'bg-ink text-paper border-ink' : 'hover:bg-secondary'"
          @click="switchView('trash')"
        >回收区 <span class="opacity-60">{{ data.trash.length }}</span></button>
        <button class="px-2.5 py-1 rounded-lg border border-border transition-colors hover:bg-secondary" @click="showAllStages = !showAllStages">
          {{ showAllStages ? '收起复盘' : '显示复盘' }}
        </button>
      </div>
      <!-- 入口定位（#6）：流程条是主路径，左导航只是去任意页面、新建只是开新线 -->
      <p class="w-full text-xs leading-relaxed text-muted">
        主路径：按这条线往下走，点当前段或右下「下一步」即可，不必去左导航找入口。
        <span class="opacity-80">{{ STAGE_HINT.writing }} · {{ STAGE_HINT.production }} · {{ STAGE_HINT.repurpose }}。</span>
      </p>
    </header>

    <!-- 多选常开：选中条始终在场，不再有「开启/退出多选」开关 -->
    <div v-if="items.length" class="flex items-center gap-2 flex-wrap rounded-lg border border-border bg-paper px-3 py-2 text-xs">
      <label class="flex items-center gap-1.5 cursor-pointer select-none">
        <input type="checkbox" :checked="allSelected" @change="toggleAll" />
        <span>全选</span>
      </label>
      <span class="text-muted">已选 {{ selected.size }} 条</span>
      <span class="ml-auto flex items-center gap-2">
        <template v-if="view !== 'trash'">
          <Button size="sm" variant="outline" :disabled="!selected.size" @click="runBatch('archive')">批量归档</Button>
        </template>
        <template v-else>
          <Button size="sm" variant="outline" :disabled="!selected.size" @click="runBatch('restore')">批量恢复</Button>
          <Button size="sm" variant="destructive" :disabled="!selected.size" @click="askDelete([...selected], `选中的 ${selected.size} 条内容线`)">批量删除</Button>
        </template>
      </span>
    </div>

    <div v-if="loading && !data" class="grid gap-3" aria-busy="true">
      <div v-for="i in 3" :key="i" class="rounded-xl border border-border bg-card p-4">
        <div class="h-4 w-1/3 animate-pulse rounded bg-selected" />
        <div class="mt-3 flex flex-wrap gap-1.5"><span v-for="j in 6" :key="j" class="h-7 w-16 animate-pulse rounded-lg bg-selected/70" /></div>
        <div class="mt-3 h-3 w-2/3 animate-pulse rounded bg-selected/60" />
      </div>
      <p class="flex items-center gap-2 text-xs text-muted"><Loader2 class="h-3.5 w-3.5 animate-spin" />全环节进度加载中…</p>
    </div>
    <div v-else-if="!items.length" class="border border-dashed border-border rounded-lg p-8 text-center text-sm text-muted">
      {{ view === 'trash' ? '回收区是空的' : view === 'done' ? '还没有已完成的内容线，全流程走完的会出现在这里' : '还没有进行中的内容线，去「选题」建一条，或点右上「新建」写个标题立项' }}
    </div>

    <article
      v-for="item in items"
      :key="item.threadId"
      class="rounded-xl border border-border bg-card p-4 space-y-3 transition-colors"
      :class="[
        data.focusThreadId === item.threadId ? 'ring-1 ring-accent' : '',
        selected.has(item.threadId) ? 'border-accent/60 bg-selected/40' : '',
      ]"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <label class="flex items-center gap-1.5 cursor-pointer select-none shrink-0" :title="selected.has(item.threadId) ? '取消选中' : '选中'">
              <input type="checkbox" :checked="selected.has(item.threadId)" @change="toggleOne(item.threadId)" />
            </label>
            <span
              v-if="data.focusThreadId === item.threadId"
              class="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent shrink-0"
            >主推</span>
            <h3 class="font-medium text-sm truncate">{{ item.title }}</h3>
          </div>
          <p class="text-xs text-muted mt-1 pl-6">{{ item.stepProgress }} 步 · 更新于 {{ item.updatedAt?.slice(0, 16) }}</p>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <template v-if="view !== 'trash'">
            <Button v-if="data.focusThreadId !== item.threadId" size="sm" variant="ghost" @click="emit('focus', item.threadId)">设为主推</Button>
            <Button size="sm" variant="ghost" @click="emit('archive', item.threadId)">归档</Button>
          </template>
          <template v-else>
            <Button size="sm" variant="ghost" @click="emit('restore', item.threadId)">恢复</Button>
            <Button size="sm" variant="destructive" @click="askDelete([item.threadId], `「${item.title}」`)">删除</Button>
          </template>
        </div>
      </div>

      <!-- 7 段进度条：当前位置高亮，已完成/跳过灰显，失败红标，可跳过段双击跳过 -->
      <div class="flex flex-wrap items-center gap-1.5">
        <template v-for="(key, idx) in visibleStages(data)" :key="key">
          <button
            class="flex items-center gap-1 px-2 py-1 rounded-lg text-xs border border-border transition-colors"
            :class="[
              cellOf(item, key).state === 'running' ? 'border-blue-500 bg-blue-500/10' :
              cellOf(item, key).state === 'failed' ? 'border-destructive bg-destructive/10' :
              cellOf(item, key).state === 'done' ? 'border-success/40 bg-success/5' :
              cellOf(item, key).state === 'skipped' ? 'opacity-50' : '',
              item.currentStage === key ? 'ring-1 ring-accent' : '',
            ]"
            :title="cellOf(item, key).blocker || STAGE_HINT[key] || STAGE_LABEL[key]"
            :aria-label="STAGE_HINT[key] || STAGE_LABEL[key]"
            @click="go({ ...item, nextHref: cellOf(item, key).href || item.nextHref })"
            @dblclick="key === 'repurpose' && toggleSkip(item, key)"
          >
            <Loader2 v-if="cellOf(item, key).state === 'running'" class="h-3.5 w-3.5 animate-spin text-blue-600" />
            <span v-else :class="STATE_COLOR[cellOf(item, key).state]">{{ STATE_ICON[cellOf(item, key).state] }}</span>
            <span>{{ STAGE_LABEL[key] }}</span>
          </button>
          <span v-if="idx < visibleStages(data).length - 1" class="text-muted text-xs" aria-hidden="true">›</span>
        </template>
      </div>

      <div class="flex items-center justify-between gap-3 border-t border-border pt-3">
        <p class="text-xs" :class="item.currentState === 'failed' ? 'text-destructive' : 'text-muted'">
          <span v-if="item.currentState === 'failed'">⚠ {{ item.blocker || item.nextAction }}</span>
          <span v-else>{{ item.nextAction }}</span>
        </p>
        <Button size="sm" variant="primary" @click="go(item)">{{ item.nextLabel }} →</Button>
      </div>
    </article>

    <Dialog v-model="confirmOpen" title="删除内容线" :description="`即将永久删除${pending?.label ?? ''}，此操作不可恢复。`">
      <p class="text-[12.5px] leading-relaxed text-muted-foreground">确认要删除吗？删除后这些内容线将无法找回。</p>
      <template #footer>
        <Button variant="ghost" @click="cancelDelete">取消</Button>
        <Button variant="destructive" @click="confirmDelete">确认删除</Button>
      </template>
    </Dialog>
  </section>
</template>
