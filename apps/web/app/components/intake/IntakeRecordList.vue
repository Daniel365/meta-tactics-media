<template>
  <!--
    提取记录列表：四个导入 tab 共用同一个列表（PRD §3.2）。
    第五个 tab「提取记录」= 这个组件的全量视图（full=true 时出 kind/status 筛选、搜索、分页）。

    为什么一个组件而不是四个：参照站的做法也是四个入口下常驻同一份记录，
    用户切 tab 时看到的是同一批行。复制四份必然漂移（徽标口径、字段名、分页逻辑各写一遍）。
  -->
  <section class="grid gap-2" data-intake-records>
    <header v-if="full" class="grid gap-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          v-for="k in kindOptions"
          :key="k.key"
          type="button"
          class="rounded-full px-2.5 py-1 text-[11.5px] transition-colors"
          :class="kind === k.key ? 'bg-foreground font-medium text-background' : 'border border-border bg-card text-muted-foreground hover:text-foreground'"
          :aria-pressed="kind === k.key"
          @click="setKind(k.key)"
        >{{ k.label }}</button>
        <span class="ml-auto font-mono text-[10.5px] text-muted-foreground">{{ totalHint }}</span>
      </div>
      <Input
        :model-value="q"
        size="sm"
        placeholder="按标题或链接搜索"
        aria-label="搜索提取记录"
        @update:model-value="onSearch"
      />
    </header>

    <header v-else class="flex items-center justify-between gap-2">
      <h3 class="text-[12.5px] font-medium text-foreground">文稿提取记录</h3>
      <button
        type="button"
        class="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        :disabled="loading"
        @click="reload"
      >{{ loading ? '刷新中…' : '刷新' }}</button>
    </header>

    <p v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-destructive">
      {{ error }}
    </p>

    <!-- 首屏骨架：只在「还没拿到任何数据」时出现，刷新时不闪 -->
    <div v-if="loading && !items.length" class="grid gap-1.5">
      <Skeleton v-for="i in 3" :key="i" variant="line" />
    </div>

    <Empty
      v-else-if="!items.length"
      mark="录"
      title="还没有提取记录"
      description="从上面任一入口导入一条试试。"
    />

    <ul v-else class="grid gap-1.5">
      <li
        v-for="r in items"
        :key="r.id"
        class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 rounded-lg border border-border bg-background/40 px-2.5 py-2"
        :data-intake-record="r.id"
      >
        <div class="grid min-w-0 gap-1">
          <div class="flex min-w-0 items-center gap-1.5">
            <Badge v-if="r.platform_label" tone="outline" class="shrink-0">{{ r.platform_label }}</Badge>
            <p class="min-w-0 truncate text-[12.5px] font-medium text-foreground" :title="r.title">
              {{ r.title || '未命名素材' }}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
            <Badge :class="statusClass(r)" :tone="'muted'">{{ statusText(r) }}</Badge>
            <span class="text-muted-foreground/60">·</span>
            <span>{{ r.kind_label }}</span>
            <span class="text-muted-foreground/60">·</span>
            <span class="font-mono">{{ fmtTime(r.created_at) }}</span>
            <template v-if="r.chars">
              <span class="text-muted-foreground/60">·</span>
              <span class="font-mono">{{ r.chars.toLocaleString('zh-CN') }} 字</span>
            </template>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            :data-intake-open="r.id"
            @click="emit('open', r.id)"
          >查看文稿</Button>

          <div class="relative">
            <button
              type="button"
              class="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              :aria-label="`更多操作：${r.title || '未命名素材'}`"
              :aria-expanded="menuId === r.id"
              @click.stop="toggleMenu(r.id)"
            >
              <MoreHorizontal class="h-3.5 w-3.5" />
            </button>
            <div
              v-if="menuId === r.id"
              class="absolute right-0 top-8 z-10 grid w-36 gap-0.5 rounded-lg border border-border bg-popover p-1 shadow-lg"
              @click.stop
            >
              <button
                v-if="canRetry(r)"
                type="button"
                class="rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary"
                @click="retry(r)"
              >重新提取</button>
              <button
                type="button"
                class="rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary disabled:opacity-50"
                :disabled="copying === r.id"
                @click="copyFulltext(r)"
              >{{ copying === r.id ? '复制中…' : '复制全文' }}</button>
              <button
                v-if="r.origin_url"
                type="button"
                class="rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary"
                @click="openOrigin(r.origin_url)"
              >打开原作 ↗</button>
              <button
                type="button"
                class="rounded-md px-2 py-1.5 text-left text-[11.5px] text-destructive transition-colors hover:bg-destructive/10"
                @click="remove(r)"
              >删除记录</button>
            </div>
          </div>
        </div>
      </li>
    </ul>

    <div v-if="full && hasMore" class="flex justify-center">
      <Button size="sm" variant="outline" :disabled="loading" @click="loadMore">
        {{ loading ? '加载中…' : '再显示 20 条' }}
      </Button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { MoreHorizontal } from 'lucide-vue-next';
import type { IntakeRecord } from './types';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * 提取记录（PRD §3.3）。
 *
 * 组件自己拉数据而不是由抽屉下发：四个 tab 都是 v-if 挂载的，
 * 同一时刻只有一个列表活着，自取数据不会重复请求；
 * 而且切 tab 回来时重新挂载即自动拿到最新状态（转写中的行会变成成功/失败）。
 */
const props = withDefaults(
  defineProps<{
    workspaceId: string;
    /** 全量视图：带 kind 筛选、搜索、分页 */
    full?: boolean;
  }>(),
  { full: false },
);

const emit = defineEmits<{ open: [string]; changed: [] }>();

const api = useApi();

const items = ref<IntakeRecord[]>([]);
const loading = ref(false);
const error = ref('');
const cursor = ref<string | null>(null);
const hasMore = ref(false);

const kind = ref('all');
const q = ref('');
const totalHint = ref('');

const menuId = ref('');
const copying = ref('');

const kindOptions = [
  { key: 'all', label: '全部' },
  { key: 'url', label: '公开链接' },
  { key: 'text', label: '粘贴文稿' },
  { key: 'file', label: '本地文稿' },
  { key: 'media', label: '上传音视频' },
] as const;

/** 精简视图只看最近几条，够「导入完立刻确认这一条进来了」用 */
const PAGE = computed(() => (props.full ? 20 : 6));

const fetchPage = async (append: boolean) => {
  if (!props.workspaceId) return;
  loading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams();
    if (props.full) {
      if (kind.value !== 'all') params.set('kind', kind.value);
      if (q.value.trim()) params.set('q', q.value.trim());
    }
    params.set('limit', String(PAGE.value));
    if (append && cursor.value) params.set('cursor', cursor.value);

    const res = await api.get<{ items: IntakeRecord[]; next_cursor: string | null; has_more: boolean }>(
      `/workspaces/${props.workspaceId}/intake/records?${params.toString()}`,
    );
    const list = Array.isArray(res?.items) ? res.items : [];
    items.value = append ? [...items.value, ...list] : list;
    cursor.value = res?.next_cursor ?? null;
    hasMore.value = Boolean(res?.has_more);
    totalHint.value = append ? `已载入 ${items.value.length} 条` : `${list.length} 条`;
  } catch (e: any) {
    error.value = e?.message ?? '提取记录加载失败';
  } finally {
    loading.value = false;
    schedulePoll();
  }
};

const reload = () => {
  cursor.value = null;
  void fetchPage(false);
};
const loadMore = () => void fetchPage(true);

/* ---------- 搜索：输入即搜，但压 300ms，避免每敲一个字打一次接口 ---------- */
let searchTimer: ReturnType<typeof setTimeout> | null = null;
const onSearch = (v: string) => {
  q.value = v;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    cursor.value = null;
    void fetchPage(false);
  }, 300);
};

const setKind = (k: string) => {
  kind.value = k;
  cursor.value = null;
  void fetchPage(false);
};

/* ---------- 刷新：job:updated 事件触发，60s 对账兜底（原 3s 轮询已删） ---------- */

let pollTimer: ReturnType<typeof setTimeout> | null = null;
const hasRunning = computed(() => items.value.some((r) => r.status === 'running' || r.status === 'pending'));

const schedulePoll = () => {
  if (pollTimer) clearTimeout(pollTimer);
  if (!hasRunning.value) return;
  pollTimer = setTimeout(() => {
    // 只刷新首页：翻到第 N 页时不该把整段列表重拉一遍
    if (cursor.value && items.value.length > PAGE.value) {
      void refreshInPlace();
    } else {
      void fetchPage(false);
    }
  }, 60_000);
};

/** 原地刷新当前可见范围（不动分页游标），用于长列表在后台悄悄更新状态 */
const refreshInPlace = async () => {
  try {
    const params = new URLSearchParams();
    if (props.full) {
      if (kind.value !== 'all') params.set('kind', kind.value);
      if (q.value.trim()) params.set('q', q.value.trim());
    }
    params.set('limit', String(Math.max(PAGE.value, items.value.length)));
    const res = await api.get<{ items: IntakeRecord[] }>(
      `/workspaces/${props.workspaceId}/intake/records?${params.toString()}`,
    );
    const fresh = new Map((res?.items ?? []).map((r) => [r.id, r]));
    items.value = items.value.map((r) => fresh.get(r.id) ?? r);
  } catch {
    /* 轮询失败静默：下一轮再来，不弹错误打扰用户 */
  } finally {
    schedulePoll();
  }
};

let offJobEvent: (() => void) | null = null;
onMounted(() => {
  void fetchPage(false);
  offJobEvent = useRealtimeStore().on('job:updated', () => {
    if (hasRunning.value) void fetchPage(false);
  });
});
onBeforeUnmount(() => {
  if (pollTimer) clearTimeout(pollTimer);
  if (searchTimer) clearTimeout(searchTimer);
  offJobEvent?.();
});

/* ---------- 徽标与文案（PRD §3.3 四档） ---------- */

const statusText = (r: IntakeRecord) => {
  if (r.status === 'success') return r.partial ? '仅文案' : '成功 · 已入库';
  if (r.status === 'partial') return '仅文案';
  if (r.status === 'running' || r.status === 'pending') return `转写中 · 已用 ${r.elapsed_sec}s`;
  return r.error ? `失败 · ${r.error}` : '失败';
};

/** 转写中的黄色 Badge 没有 tone 档位，用 tone=muted + 覆盖色，交给 tailwind-merge 收尾 */
const statusClass = (r: IntakeRecord) => {
  if (r.status === 'success' && !r.partial) return 'border-transparent bg-success/12 text-success';
  if (r.status === 'running' || r.status === 'pending') return 'border-transparent bg-warning/12 text-warning';
  if (r.status === 'failed') return 'border-transparent bg-destructive/12 text-destructive';
  return 'border-transparent bg-secondary text-muted-foreground';
};

const fmtTime = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/* ---------- 行内动作 ---------- */

const canRetry = (r: IntakeRecord) => r.status === 'failed' && (r.kind === 'url' || Boolean(r.source_id));

const toggleMenu = (id: string) => {
  menuId.value = menuId.value === id ? '' : id;
};

const openOrigin = (url: string) => {
  menuId.value = '';
  if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
};

const copyFulltext = async (r: IntakeRecord) => {
  copying.value = r.id;
  try {
    // 列表行不带正文（几万字不进列表响应），复制时单取一次详情
    const d = await api.get<{ fulltext: string }>(`/workspaces/${props.workspaceId}/intake/records/${r.id}`);
    const text = String(d?.fulltext ?? '');
    if (!text) {
      notify('这条记录还没有正文');
      return;
    }
    await navigator.clipboard.writeText(text);
    notify(`已复制 ${text.length} 字`);
    menuId.value = '';
  } catch (e: any) {
    notify(e?.message ?? '复制失败');
  } finally {
    copying.value = '';
  }
};

const retry = async (r: IntakeRecord) => {
  menuId.value = '';
  try {
    await api.post(`/workspaces/${props.workspaceId}/intake/records/${r.id}/retry`);
    notify('已重新提交，进度见这条记录');
    emit('changed');
    reload();
  } catch (e: any) {
    notify(e?.message ?? '重试失败');
  }
};

const remove = async (r: IntakeRecord) => {
  menuId.value = '';
  if (typeof window !== 'undefined' && !window.confirm(`删除记录「${r.title || '未命名素材'}」？素材本身不会删除。`)) return;
  try {
    await api.del(`/workspaces/${props.workspaceId}/intake/records/${r.id}`);
    notify('记录已删除');
    emit('changed');
    reload();
  } catch (e: any) {
    notify(e?.message ?? '删除失败');
  }
};

/* 菜单点空白关闭：挂在 window 上比自绘遮罩省事，且不会挡住行内其它按钮 */
const onWindowClick = () => {
  menuId.value = '';
};
onMounted(() => window.addEventListener('click', onWindowClick));
onBeforeUnmount(() => window.removeEventListener('click', onWindowClick));

defineExpose({ reload });
</script>
