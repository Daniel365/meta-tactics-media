<template>
  <div>
    <div
      v-if="visible"
      class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 hover:bg-secondary/60"
      :class="node.is_disabled && 'opacity-50'"
      :style="{ paddingLeft: `${8 + depth * 22}px` }"
    >
      <button
        v-if="node.children.length"
        type="button"
        class="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-secondary"
        :aria-label="open ? '收起' : '展开'"
        @click="open = !open"
      >
        <ChevronRight class="size-3.5 transition-transform" :class="open && 'rotate-90'" />
      </button>
      <span v-else class="size-5 shrink-0" />
      <input
        type="checkbox"
        class="size-4 shrink-0 accent-primary"
        :checked="state === 'all'"
        :indeterminate="state === 'some'"
        :disabled="node.is_disabled || !selectableLeaves.length"
        :aria-label="`勾选${node.display_name}`"
        @change="onToggle"
      />
      <span
        class="min-w-0 truncate text-[14px]"
        :class="[
          depth === 0 ? 'font-semibold' : depth === 1 ? 'font-medium' : '',
          node.is_sensitive && 'text-destructive',
        ]"
        v-html="highlightedName"
      />
      <Badge v-if="node.is_sensitive" tone="danger">敏感 · 单独勾选</Badge>
      <Badge v-if="node.is_disabled" tone="outline">{{ node.disabled_reason || '未连接' }}</Badge>
      <span class="ml-auto shrink-0 text-right text-[12px] tabular-nums text-muted-foreground">
        {{ node.item_count === null ? (node.is_disabled ? '— 未计入' : '条数未知') : `${node.item_count} 条` }}
        <span v-if="node.updated_at" class="hidden sm:inline"> · {{ fmtDate(node.updated_at) }}</span>
        <span v-if="node.count_note" class="block text-[11px]">{{ node.count_note }}</span>
      </span>
    </div>
    <template v-if="open || query">
      <AnalysisScopeTree
        v-for="child in node.children"
        :key="child.node_id"
        :node="child"
        :depth="depth + 1"
        :selected="selected"
        :query="query"
        :force-open="forceOpen"
        @toggle="(ids: string[], on: boolean) => emit('toggle', ids, on)"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * 分析范围三级树节点（数据源 → 分组 → 内容类型）：
 * 父勾选子继承、子取消父半选；敏感叶标红且父级勾选不带入，必须单独勾；
 * 未连接置灰；搜索命中展开高亮；只存叶级 selected_leaf_ids。
 */
import { ChevronRight } from 'lucide-vue-next';

export interface ScopeNode {
  node_id: string;
  node_level: string;
  display_name: string;
  item_count: number | null;
  updated_at: string | null;
  is_sensitive: boolean;
  is_disabled: boolean;
  disabled_reason: string | null;
  counts_toward_total?: boolean;
  count_note?: string | null;
  children: ScopeNode[];
}

const props = withDefaults(defineProps<{
  node: ScopeNode;
  depth?: number;
  selected: string[];
  query?: string;
  forceOpen?: boolean | null;
}>(), { depth: 0, query: '', forceOpen: null });

const emit = defineEmits<{ toggle: [string[], boolean] }>();

const open = ref(props.depth === 0 || props.node.node_id === 'knowledge:obsidian' || props.node.node_id === 'library:saved');
watch(() => props.forceOpen, (v) => { if (v !== null && v !== undefined) open.value = v; });

const leavesOf = (n: ScopeNode): ScopeNode[] =>
  n.children.length ? n.children.flatMap(leavesOf) : [n];
const selectableLeaves = computed(() => leavesOf(props.node).filter((l) => !l.is_disabled));
const state = computed<'all' | 'some' | 'none'>(() => {
  const leaves = selectableLeaves.value;
  if (!leaves.length) return 'none';
  const on = leaves.filter((l) => props.selected.includes(l.node_id)).length;
  return on === 0 ? 'none' : on === leaves.length ? 'all' : 'some';
});

const matches = (n: ScopeNode, q: string): boolean =>
  !q || n.display_name.toLowerCase().includes(q) || n.children.some((c) => matches(c, q));
const visible = computed(() => matches(props.node, props.query.trim().toLowerCase()));

const highlightedName = computed(() => {
  const name = props.node.display_name.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const q = props.query.trim();
  if (!q) return name;
  const idx = name.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return name;
  return `${name.slice(0, idx)}<mark class="rounded-sm bg-amber-300/60 px-0.5">${name.slice(idx, idx + q.length)}</mark>${name.slice(idx + q.length)}`;
});

const onToggle = (e: Event) => {
  const on = (e.target as HTMLInputElement).checked;
  const isLeaf = !props.node.children.length;
  // 敏感叶：只有亲手勾它自己才纳入；勾父级时跳过并由页面提示
  const ids = selectableLeaves.value
    .filter((l) => !(on && l.is_sensitive && !isLeaf))
    .map((l) => l.node_id);
  emit('toggle', ids, on);
};

const fmtDate = (v: string) => String(v).slice(0, 10);
</script>
