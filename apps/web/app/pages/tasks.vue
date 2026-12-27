<template>
  <div class="page-stack">
    <PageHeader title="任务与成果" description="查看文稿任务进度、积分消耗与退还记录，以及账号与风格分析任务。">
      <template #actions>
        <Button size="sm" :disabled="busy" @click="load">刷新</Button>
      </template>
    </PageHeader>

    <div class="grid gap-3 sm:grid-cols-3">
      <Stat label="当前可用积分" :value="`${billing?.balance ?? '—'}`" hint="实时" description="提交任务前弹窗确认积分，平台失败自动退回。" />
      <Stat label="记录内累计消耗" :value="`-${spent} 积分`" description="当前筛选范围内的扣分合计。" />
      <Stat label="记录内累计退还" :value="`+${refunded} 积分`" description="平台原因失败自动原路退回。" />
    </div>

    <Tabs v-model="tab" :tabs="tabs" />

    <Panel v-if="tab === 'jobs'">
      <div v-if="listError" class="mb-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[11.5px] text-destructive">加载失败：{{ listError }} · <button type="button" class="underline" @click="load">重试</button></div>
      <SkeletonRows v-else-if="showJobsSkeleton" :count="4" />
      <template v-else>
        <div v-if="jobs.length" class="grid gap-2">
          <div v-for="j in jobs" :key="j.id" class="grid gap-1.5 rounded-[12px] border border-border p-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <strong class="text-[13px]">{{ j.label }}</strong>
              <Badge :tone="j.status === 'success' ? 'success' : j.status === 'failed' ? 'danger' : 'muted'">{{ statusLabel(j.status) }}</Badge>
            </div>
            <small class="text-[11.5px] text-muted">{{ typeLabel(j.type) }} · {{ j.credits }} 积分 · {{ (j.created_at ?? '').slice(0, 16).replace('T', ' ') }}</small>
            <p v-if="j.error" class="text-[11.5px] text-destructive">{{ j.error }}</p>
            <div class="flex flex-wrap gap-1.5">
              <Button v-if="j.status === 'running' || j.status === 'queued'" size="sm" @click="cancel(j)">取消任务</Button>
              <Button v-if="j.status === 'success'" size="sm" @click="openResult(j)">查看结果</Button>
              <span v-if="j.refunded" class="self-center text-[11px] text-muted-foreground">已退分</span>
            </div>
          </div>
        </div>
        <Empty v-else mark="文" title="暂无文稿任务" description="在「02 成稿」发起改写或原创后，任务进度会显示在这里。" />
      </template>
    </Panel>

    <Panel v-else-if="tab === 'ledger'">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[560px] text-[12.5px]">
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">时间</th><th>类型</th><th>说明</th><th>变动</th><th>余额</th></tr>
          </thead>
          <tbody>
            <tr v-if="showLedgerSkeleton"><td colspan="5" class="py-2"><SkeletonTable :rows="5" :cols="5" /></td></tr>
            <template v-else>
              <tr v-for="row in billing?.ledger ?? []" :key="row.created_at" class="border-b border-border/60">
                <td class="py-2">{{ (row.created_at ?? '').slice(0, 16).replace('T', ' ') }}</td>
                <td>{{ kindLabel(row.kind) }}</td>
                <td class="max-w-[260px] truncate">{{ row.label }}</td>
                <td :class="row.delta > 0 ? 'font-semibold text-success' : 'font-semibold text-danger'">{{ row.delta > 0 ? '+' : '' }}{{ row.delta }}</td>
                <td>{{ row.balance_after }}</td>
              </tr>
              <tr v-if="!(billing?.ledger ?? []).length"><td colspan="5" class="py-6 text-center text-muted">暂无积分变动记录。</td></tr>
            </template>
          </tbody>
        </table>
      </div>
    </Panel>

    <Panel v-else>
      <Empty mark="账" title="暂无账号与风格任务" description="在「工作台设置」录入个人 IP 资料后，风格分析任务会显示在这里。" />
    </Panel>

    <Dialog v-model="resultOpen" :title="resultJob?.label ?? '任务结果'" :description="resultJob ? `${typeLabel(resultJob.type)} · ${resultJob.credits} 积分` : ''">
      <div class="grid gap-3">
        <pre class="max-h-[52vh] overflow-auto rounded-lg border border-border bg-secondary/40 p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">{{ resultText }}</pre>
        <div v-if="resultJob" class="flex justify-end gap-2">
          <Button size="sm" @click="resultOpen = false">关闭</Button>
          <Button v-if="resultLink" size="sm" variant="primary" @click="goResult">去查看</Button>
        </div>
      </div>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
const api = useApi();
const workspace = useWorkspace();
const billing = useBilling();

const tab = ref('jobs');
const jobs = ref<any[]>([]);
const busy = ref(false);
const listLoading = ref(false);
const listError = ref('');
const showJobsSkeleton = useDeferredLoading(listLoading);
const showLedgerSkeleton = useDeferredLoading(listLoading);

const tabs = computed(() => [
  { key: 'jobs', label: '文稿任务', hint: `（${jobs.value.length}）` },
  { key: 'ledger', label: '积分消耗与退还', hint: `（${(billing.value?.ledger ?? []).length}）` },
  { key: 'style', label: '账号与风格任务', hint: '（0）' },
]);

const spent = computed(() => (billing.value?.ledger ?? []).filter((r: any) => r.delta < 0).reduce((s: number, r: any) => s + Math.abs(r.delta), 0));
const refunded = computed(() => (billing.value?.ledger ?? []).filter((r: any) => r.kind === 'refund').reduce((s: number, r: any) => s + r.delta, 0));

const resultOpen = ref(false);
const resultJob = ref<any>(null);
const resultText = computed(() => {
  const r = resultJob.value?.result ?? {};
  if (!r || !Object.keys(r).length) return '该任务没有返回内容。';
  if (typeof r === 'string') return r;
  if (r.title || r.body) return `${r.title ?? ''}\n\n${r.body ?? ''}`.trim();
  if (Array.isArray(r.titles)) return r.titles.map((t: any) => (typeof t === 'string' ? t : t.title)).join('\n');
  return JSON.stringify(r, null, 2);
});

const RESULT_LINK: Record<string, string> = {
  writing: '/writing',
  writing_variants: '/writing',
  deep_article: '/repurpose',
  xhs: '/repurpose',
  repurpose: '/repurpose',
  cover: '/cover',
  transcription: '/sources',
  collection: '/sources',
  knowledge_analysis: '/styles',
  review: '/publish',
};
const resultLink = computed(() => (resultJob.value ? RESULT_LINK[resultJob.value.type] ?? '' : ''));

const openResult = (j: any) => {
  resultJob.value = j;
  resultOpen.value = true;
};
const goResult = () => {
  const to = resultLink.value;
  resultOpen.value = false;
  if (to) navigateTo(to);
};

const statusLabel = (s: string) => ({ queued: '排队中', running: '生成中', success: '已完成', failed: '失败', cancelled: '已取消' } as Record<string, string>)[s] ?? s;
const typeLabel = (t: string) => ({ writing: '写稿', writing_variants: '一键三版', deep_article: '公众号长文', xhs: '小红书图文', repurpose: '一稿多吃', transcription: '提取转写', collection: '关键词采集', knowledge_analysis: '知识库分析', cover: '封面', review: '复盘分析' } as Record<string, string>)[t] ?? t;
const kindLabel = (k: string) => ({ invite_bonus: '邀请赠送', charge: '消耗', refund: '退还', topup: '充值', order: '订单', commission: '返佣' } as Record<string, string>)[k] ?? k;

const load = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  busy.value = true;
  listLoading.value = true;
  listError.value = '';
  try {
    try { jobs.value = await api.get(`/workspaces/${id}/jobs`); }
    catch (e: any) { jobs.value = []; listError.value = e.message ?? '任务加载失败'; }
    try { billing.value = await api.get(`/billing?workspace_id=${encodeURIComponent(id)}`); }
    catch { /* noop */ }
  } finally {
    busy.value = false;
    listLoading.value = false;
  }
};

const cancel = async (j: any) => {
  try {
    await api.post(`/workspaces/${workspace.value.id}/jobs/${j.id}/cancel`, {});
    await load();
    notify('任务已取消，积分已退回');
  } catch (e: any) {
    notify(e.message ?? '取消失败');
  }
};

watch(() => workspace.value?.id, load);
onMounted(load);
</script>
