<template>
  <!--
    提取记录详情：抽屉内的二级视图（PRD §3.3「查看文稿」）。
    嵌套 SideDrawer 是支持的（SideDrawer 用打开序号决定层级，一次 Esc 只关最上层），
    所以这里直接再开一层，而不是在导入抽屉里就地换内容——
    就地换内容会把用户的四个 tab 状态顶掉，关掉详情就回不到刚才填的表单。
  -->
  <SideDrawer
    :model-value="modelValue"
    :title="record?.title || '文稿'"
    :description="subtitle"
    size="lg"
    storage-key="intake-record-detail"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="grid gap-3.5">
      <div v-if="error" class="rounded-lg border border-destructive/40 bg-destructive/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-destructive">
        {{ error }}
      </div>

      <!-- 首屏骨架 -->
      <div v-if="loading && !record" class="grid gap-2">
        <Skeleton variant="text" class="w-2/3" />
        <Skeleton variant="line" />
        <Skeleton variant="line" />
        <Skeleton variant="line" class="w-4/5" />
      </div>

      <template v-else-if="record">
        <!-- 状态条：转写中要能看到「已用 Ns」在涨，失败要能看到原因 -->
        <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/40 px-2.5 py-2">
          <Badge :class="statusClass">{{ statusText }}</Badge>
          <span v-if="record.engine" class="font-mono text-[10.5px] text-muted-foreground">{{ engineLabel }}</span>
          <span v-if="record.chars" class="font-mono text-[10.5px] text-muted-foreground">{{ record.chars.toLocaleString('zh-CN') }} 字</span>
          <span class="ml-auto font-mono text-[10.5px] text-muted-foreground">{{ fmtTime(record.created_at) }}</span>
        </div>

        <p v-if="record.error" class="rounded-lg border border-destructive/40 bg-destructive/[0.06] px-2.5 py-2 text-[11.5px] leading-relaxed text-destructive">
          {{ record.error }}
        </p>

        <!-- 转写中：正文还没有，如实说明在等什么，不画进度条假装有进度 -->
        <div
          v-if="record.status === 'running' || record.status === 'pending'"
          class="grid gap-1 rounded-lg border border-warning/40 bg-warning/[0.06] px-2.5 py-2"
        >
          <p class="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
            <Loader2 class="h-3.5 w-3.5 animate-spin text-warning" />
            正在转写 · 已用 {{ elapsed }}s
          </p>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            页面会自动刷新，30 分钟未完成会停止并提示重试。
          </p>
        </div>

        <!-- 全文 -->
        <CollapsibleModule title="文稿全文" :badge="`${fulltext.length.toLocaleString('zh-CN')} 字`">
          <template #meta>
            <span class="text-[11px] leading-relaxed text-muted-foreground">
              超限不会截断冒充全文；读取不完整时会明确报错，不使用简介代替全文。
            </span>
          </template>
          <pre
            v-if="fulltext"
            class="max-h-[52vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-secondary/40 p-3 text-[12.5px] leading-7 text-foreground"
          >{{ fulltext }}</pre>
          <Empty
            v-else
            mark="文"
            title="还没有正文"
            description="转写完成或重新提取后，全文会显示在这里。"
          />
        </CollapsibleModule>

        <!-- 原作信息 -->
        <CollapsibleModule v-if="record.source" title="原作信息" default-collapsed>
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[11.5px]">
            <dt class="text-muted-foreground">平台</dt>
            <dd>{{ record.platform_label || '—' }}</dd>
            <dt class="text-muted-foreground">作者</dt>
            <dd class="truncate">{{ record.source.author || '—' }}</dd>
            <dt class="text-muted-foreground">来源</dt>
            <dd class="truncate">{{ record.kind_label }} · {{ record.origin_url || '本地导入' }}</dd>
          </dl>
        </CollapsibleModule>
      </template>

      <Empty v-else mark="录" title="记录不存在" description="这条记录可能已被删除。" />
    </div>

    <template #footer>
      <Button size="sm" variant="ghost" @click="emit('update:modelValue', false)">关闭</Button>
      <Button v-if="canRetry" size="sm" variant="outline" :disabled="busy" @click="retry">
        {{ busy ? '提交中…' : '重新提取' }}
      </Button>
      <Button v-if="record?.origin_url" size="sm" variant="outline" @click="openOrigin">查看原作 ↗</Button>
      <Button v-if="record" size="sm" variant="ghost" class="text-destructive hover:bg-destructive/10" @click="remove">删除</Button>
      <Button
        v-if="record?.source_id"
        size="sm"
        variant="primary"
        @click="writeFromSource"
      >
        <PenLine class="h-3.5 w-3.5" />带入成稿
      </Button>
    </template>
  </SideDrawer>
</template>

<script setup lang="ts">
import { Loader2, PenLine } from 'lucide-vue-next';
import type { IntakeRecordDetail as Detail } from './types';
import { useRealtimeStore } from '~/stores/realtime';

const props = defineProps<{ modelValue: boolean; workspaceId: string; recordId: string }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; changed: [] }>();

const api = useApi();
const router = useRouter();

const record = ref<Detail | null>(null);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const elapsed = ref(0);

/**
 * 转写中的记录要轮询到终态（PRD §3.3）。
 * 间隔 2.5 秒：记录状态的更新粒度是「job 跑完」，比这更密只是白打接口；
 * 终止条件是记录本身的 status 进入终态，而不是轮询次数——30 分钟的任务不能被「轮了 60 次」判超时。
 */
let timer: ReturnType<typeof setTimeout> | null = null;
const stopPoll = () => {
  if (timer) clearTimeout(timer);
  timer = null;
};

const fetchRecord = async () => {
  if (!props.workspaceId || !props.recordId) return;
  loading.value = !record.value;
  error.value = '';
  try {
    record.value = await api.get<Detail>(`/workspaces/${props.workspaceId}/intake/records/${props.recordId}`);
    elapsed.value = Number(record.value?.elapsed_sec ?? 0);
  } catch (e: any) {
    error.value = e?.message ?? '记录加载失败';
  } finally {
    loading.value = false;
    schedule();
  }
};

const schedule = () => {
  stopPoll();
  const s = record.value?.status;
  if (s !== 'running' && s !== 'pending') return;
  // 60s 对账兜底；状态变化由 job:updated 事件即时触发 fetchRecord
  timer = setTimeout(async () => {
    elapsed.value += 60;
    await fetchRecord();
  }, 60_000);
};

watch(
  () => [props.modelValue, props.recordId],
  ([open]) => {
    if (!open) {
      stopPoll();
      return;
    }
    record.value = null;
    void fetchRecord();
  },
  { immediate: true },
);

const offJobEvent = useRealtimeStore().on('job:updated', () => {
  if (record.value?.status === 'running' || record.value?.status === 'pending') void fetchRecord();
});
onBeforeUnmount(() => { stopPoll(); offJobEvent(); });

/* ---------- 徽标 ---------- */

const statusText = computed(() => {
  const r = record.value;
  if (!r) return '';
  if (r.status === 'success') return r.partial ? '仅文案' : '成功 · 已入库';
  if (r.status === 'partial') return '仅文案';
  if (r.status === 'running' || r.status === 'pending') return '转写中';
  return '失败';
});

const statusClass = computed(() => {
  const s = record.value?.status;
  if (s === 'success' && !record.value?.partial) return 'border-transparent bg-success/12 text-success';
  if (s === 'running' || s === 'pending') return 'border-transparent bg-warning/12 text-warning';
  if (s === 'failed') return 'border-transparent bg-destructive/12 text-destructive';
  return 'border-transparent bg-secondary text-muted-foreground';
});

const engineLabel = computed(() => {
  const map: Record<string, string> = {
    direct: '直接提取',
    'faster-whisper': 'faster-whisper 本地转写',
    'metadata-fallback': '文案兜底（非完整口播）',
    manual: '人工录入',
  };
  return map[record.value?.engine ?? ''] ?? record.value?.engine ?? '';
});

const subtitle = computed(() => {
  const r = record.value;
  if (!r) return '正在读取记录…';
  return [r.kind_label, r.platform_label, r.chars ? `${r.chars.toLocaleString('zh-CN')} 字` : '']
    .filter(Boolean)
    .join(' · ');
});

const fulltext = computed(() => String(record.value?.fulltext ?? ''));

const fmtTime = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const canRetry = computed(() => {
  const r = record.value;
  if (!r) return false;
  return r.status === 'failed' && (r.kind === 'url' || Boolean(r.source_id));
});

/* ---------- 动作 ---------- */

const openOrigin = () => {
  const url = record.value?.origin_url;
  if (url && typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
};

/**
 * 带入成稿：走 writing.vue 已有的 ?source= 契约。
 * 正文由成稿页按 source id 自己取（它已经实现了「原稿预填」），
 * 这里只负责把 id 带过去，不在 URL 里塞几万字。
 */
const writeFromSource = () => {
  const sid = record.value?.source_id;
  if (!sid) return;
  emit('update:modelValue', false);
  void router.push({ path: '/writing', query: { source: sid } });
};

const retry = async () => {
  const r = record.value;
  if (!r) return;
  busy.value = true;
  try {
    await api.post(`/workspaces/${props.workspaceId}/intake/records/${r.id}/retry`);
    notify('已重新提交，进度见这条记录');
    emit('changed');
    await fetchRecord();
  } catch (e: any) {
    error.value = e?.message ?? '重试失败';
  } finally {
    busy.value = false;
  }
};

const remove = async () => {
  const r = record.value;
  if (!r) return;
  if (typeof window !== 'undefined' && !window.confirm(`删除记录「${r.title || '未命名素材'}」？素材本身不会删除。`)) return;
  busy.value = true;
  try {
    await api.del(`/workspaces/${props.workspaceId}/intake/records/${r.id}`);
    notify('记录已删除');
    emit('changed');
    emit('update:modelValue', false);
  } catch (e: any) {
    error.value = e?.message ?? '删除失败';
  } finally {
    busy.value = false;
  }
};
</script>
