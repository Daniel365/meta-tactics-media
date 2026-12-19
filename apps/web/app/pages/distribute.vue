<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="STAGE 06 · 发布" title="发布"
      description="绑定各平台账号，把成片、多端内容或稿件交给本机浏览器里的 MultiPost 扩展，一键填到已登录的平台发布页。"
    >
      <template #actions>
        <Button size="sm" @click="navigateTo('/publish')">去复盘 →</Button>
        <Button size="sm" :disabled="busy" @click="load">刷新</Button>
      </template>
    </PageHeader>

    <PipelineContextBar stage="distribute" />
    <StageNotice v-if="!stageOn" index="06" label="发布" />

    <PublishSetupPanel />

    <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
      <Panel title="可发布内容" description="选一条内容发起一键发布。">
        <template #actions>
          <Segmented v-model="sourceKind" :options="sourceOptions" />
        </template>
        <SkeletonRows v-if="showSourcesSkeleton" :count="4" />
        <div v-else-if="currentSources.length" class="grid gap-1.5" data-publish-sources>
          <div
            v-for="s in currentSources" :key="s.type + ':' + s.id"
            class="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border px-3 py-2 text-[12.5px]"
          >
            <div class="grid min-w-0 flex-1 gap-0.5">
              <span class="truncate font-medium">{{ s.title }}</span>
              <span class="truncate text-[11px] text-muted">{{ s.meta }}</span>
            </div>
            <Button size="sm" variant="primary" @click="openPublish(s.type, s.id)">
              <Send class="h-3.5 w-3.5" />发布
            </Button>
          </div>
        </div>
        <Empty v-else mark="发" :title="emptyTitle[sourceKind]" :description="emptyDesc[sourceKind]" />
      </Panel>

      <Panel title="发布记录" description="最近 30 条 · 逐平台回执成功才算发布成功">
        <template #actions>
          <Badge tone="muted">{{ jobs.length }} 条</Badge>
        </template>
        <SkeletonRows v-if="showJobsSkeleton" :count="4" />
        <div v-else-if="jobs.length" class="grid gap-1.5" data-publish-jobs>
          <div v-for="j in jobs" :key="j.id" class="grid gap-1.5 rounded-[10px] border border-border px-3 py-2 text-[12.5px]" :data-job-id="j.id" :data-job-status="j.status">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="min-w-0 flex-1 truncate font-medium">{{ j.title || '（无标题）' }}</span>
              <div class="flex items-center gap-1.5">
                <Badge tone="outline">{{ j.content_kind_label }}</Badge>
                <Badge :tone="jobTone(j.status)">{{ jobLabel(j.status) }}</Badge>
                <Button
                  v-if="j.items.some((it) => it.status !== 'success')"
                  size="sm" data-job-retry @click="openRetry(j)"
                >重试</Button>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <Badge
                v-for="it in j.items" :key="it.id"
                :tone="itemTone(it.status)"
              >{{ it.label }} · {{ itemLabel(it.status) }}</Badge>
            </div>
            <div v-if="j.items.some((it) => it.error || it.result?.url)" class="grid gap-0.5">
              <template v-for="it in j.items" :key="it.id + ':detail'">
                <span v-if="it.status === 'failed' && it.error" class="text-[11px] leading-relaxed text-destructive">{{ it.label }}：{{ it.error }}</span>
                <a
                  v-if="it.result?.url" :href="it.result.url" target="_blank" rel="noopener noreferrer"
                  class="truncate text-[11px] text-accent hover:underline"
                >{{ it.label }}：{{ it.result.url }}</a>
              </template>
            </div>
            <span class="text-[11px] leading-relaxed text-muted">
              {{ j.mode === 'auto' ? '自动提交' : '只填写不提交' }}<template v-if="j.created_at"> · {{ fmtTime(j.created_at) }}</template><template v-if="j.retry_of"> · 重试自 {{ j.retry_of }}</template><template v-if="j.error"> · {{ j.error }}</template>
            </span>
          </div>
        </div>
        <Empty v-else mark="记" title="还没有发布记录" description="从左侧选一条内容发起一键发布，记录会出现在这里。" />
      </Panel>
    </div>

    <PublishDrawer v-model="drawerOpen" :source-type="target.type" :source-id="target.id" :retry-job-id="retryJobId" @done="loadJobs" />
  </div>
</template>

<script setup lang="ts">
/**
 * 06 发布：发布准备（PublishSetupPanel：安装扩展指引 / 绑定账号侧边栏 / 指纹浏览器指引）
 * + 可发布内容（成片 / 多端内容 / 稿件）+ 发布记录。
 * 真正的发布动作在 PublishDrawer 里：预检 → 建任务 → 交给 MultiPost 扩展。
 */
import { Send } from 'lucide-vue-next';
import type { PublishJob } from '~/composables/usePublish';

type SourceType = 'production' | 'repurpose' | 'content';

interface SourceRow { type: SourceType; id: string; title: string; meta: string }

const workspace = useWorkspace();
const api = useApi();
const publishApi = usePublish();
const stageOn = computed(() => stageEnabled('distribute'));

const busy = ref(false);
const sourceKind = ref<SourceType>('production');
const productionJobs = ref<any[]>([]);
const repurposeList = ref<any[]>([]);
const contents = ref<any[]>([]);
const jobs = ref<PublishJob[]>([]);
const jobsLoading = ref(false);
const sourcesLoading = ref(false);
const showJobsSkeleton = useDeferredLoading(jobsLoading);
const showSourcesSkeleton = useDeferredLoading(sourcesLoading);

const drawerOpen = ref(false);
const retryJobId = ref('');
const target = reactive<{ type: SourceType | ''; id: string }>({ type: '', id: '' });

const sourceOptions = [
  { key: 'production', label: '成片' },
  { key: 'repurpose', label: '多端内容' },
  { key: 'content', label: '稿件' },
];

const emptyTitle: Record<SourceType, string> = {
  production: '还没有可发布的成片',
  repurpose: '还没有可发布的多端内容',
  content: '还没有保存的稿件',
};
const emptyDesc: Record<SourceType, string> = {
  production: '先到「成片」生成一条成片，完成后就能在这里一键发布。',
  repurpose: '先到「一稿多吃」生成公众号长文等成稿，生成后在这里发布。',
  content: '先到「成稿」保存定稿，之后可以在这里发布为动态 / 图文。',
};

const asList = (data: any): any[] => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : []);

const fmtTime = (s?: string) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '');
const formatLabelOf = (f: string) => (f === 'xiaohongshu' ? '小红书图文' : f === 'wechat' ? '公众号长文' : (f || '内容'));

const currentSources = computed<SourceRow[]>(() => {
  if (sourceKind.value === 'production') {
    return productionJobs.value
      .filter((j) => j.status === 'success' && j.output_name)
      .map((j) => ({
        type: 'production' as const,
        id: String(j.id),
        title: String(j.title || '未命名成片'),
        meta: `成片${j.ratio ? ` · ${j.ratio}` : ''}${j.resolution ? ` · ${j.resolution}` : ''}${j.created_at ? ` · ${fmtTime(j.created_at)}` : ''}`,
      }));
  }
  if (sourceKind.value === 'repurpose') {
    return repurposeList.value.map((r) => ({
      type: 'repurpose' as const,
      id: String(r.id),
      title: String(r.title || '未命名内容'),
      meta: `${formatLabelOf(String(r.format ?? ''))}${r.excerpt ? ` · ${r.excerpt}` : ''}${r.created_at ? ` · ${fmtTime(r.created_at)}` : ''}`,
    }));
  }
  return contents.value.map((c) => ({
    type: 'content' as const,
    id: String(c.id),
    title: String(c.title || '未命名稿件'),
    meta: `${c.excerpt ? `${c.excerpt} · ` : ''}${c.status === 'final' ? '已定稿' : c.status === 'draft' ? '草稿' : String(c.status ?? '')}${c.updated_at ? ` · ${fmtTime(c.updated_at)}` : ''}`,
  }));
});

const jobTone = (s: string): 'success' | 'danger' | 'muted' | 'accent' => (
  s === 'done' ? 'success' : s === 'partial' ? 'accent' : s === 'failed' ? 'danger' : s === 'sent' ? 'success' : 'muted'
);
const jobLabel = (s: string) => ({
  pending: '待发送', sent: '已交给扩展', partial: '部分成功', done: '全部成功', failed: '失败',
} as Record<string, string>)[s] ?? s;
const itemTone = (s: string): 'success' | 'danger' | 'outline' | 'muted' => (
  s === 'success' ? 'success' : s === 'failed' ? 'danger' : s === 'sent' ? 'outline' : 'muted'
);
const itemLabel = (s: string) => ({
  pending: '待发送', sent: '已交给扩展', success: '已发布', failed: '失败',
} as Record<string, string>)[s] ?? s;

const openPublish = (type: SourceType, id: string) => {
  retryJobId.value = '';
  target.type = type;
  target.id = id;
  drawerOpen.value = true;
};

const openRetry = (j: PublishJob) => {
  retryJobId.value = j.id;
  target.type = j.source_type as SourceType;
  target.id = j.source_id;
  drawerOpen.value = true;
};

const loadSources = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  sourcesLoading.value = true;
  try {
    const [pj, rp, ct] = await Promise.all([
      api.get(`/workspaces/${id}/production/jobs`).catch(() => []),
      api.get(`/workspaces/${id}/repurpose`).catch(() => []),
      api.get(`/workspaces/${id}/contents`).catch(() => []),
    ]);
    productionJobs.value = asList(pj);
    repurposeList.value = asList(rp);
    contents.value = asList(ct);
  } finally {
    sourcesLoading.value = false;
  }
};

const loadJobs = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  jobsLoading.value = true;
  try {
    jobs.value = await publishApi.listJobs(id, 30);
  } catch {
    jobs.value = [];
  } finally {
    jobsLoading.value = false;
  }
};

const load = async () => {
  busy.value = true;
  try {
    await Promise.all([loadSources(), loadJobs()]);
  } finally {
    busy.value = false;
  }
};

watch(() => workspace.value?.id, (id, old) => {
  if (id && id !== old) load();
});
onMounted(load);
</script>
