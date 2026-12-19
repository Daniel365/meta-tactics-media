<template>
  <div class="page-stack">
    <PageHeader eyebrow="STAGE 07 · 复盘" title="复盘" description="导入账号作品数据，按播放、涨粉、互动看相对位置，再决定下周做什么。">
      <template #actions>
        <Button size="sm" @click="navigateTo('/repurpose')">去一稿多吃 →</Button>
        <Button size="sm" :disabled="busy" @click="load">刷新</Button>
      </template>
    </PageHeader>

    <PipelineContextBar stage="review" />
    <StageNotice v-if="!stageOn" index="07" label="复盘" />

    <Panel title="复盘账号" description="添加账号后可导入作品快照并生成 AI 复盘报告。">
      <template #actions>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" :disabled="!activeAccount" @click="importOpen = true">导入作品数据</Button>
          <Button size="sm" variant="primary" @click="addOpen = true">＋ 添加账号</Button>
        </div>
      </template>
      <div class="flex flex-wrap gap-1.5">
        <template v-if="showReviewSkeleton"><Skeleton variant="line" class="h-7 w-28 rounded-full" /><Skeleton variant="line" class="h-7 w-24 rounded-full" /></template>
        <ChipGroup
          v-else
          v-model="activeAccount"
          :options="accounts.map((a) => ({ key: a.id, label: a.handle }))"
          aria-label="选择复盘账号"
          :empty-text="`还没有添加${platformLabel('douyin')}账号。`"
        />
      </div>
    </Panel>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
      <Panel :title="`近 ${days} 天经营简报`">
        <template #actions>
          <span v-if="reviewRules?.auto_sync !== undefined" class="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-muted">{{ reviewRules.auto_sync ? '自动同步：开' : '自动同步：关' }}</span>
          <Segmented :model-value="days" @update:model-value="pickDays" :options="[{ key: '7', label: '近 7 天' }, { key: '30', label: '近 30 天' }, { key: '90', label: '近 90 天' }]" />
        </template>
        <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <template v-if="showReviewSkeleton">
            <div v-for="i in 4" :key="i" class="grid gap-1.5 rounded-[12px] border border-border p-3"><Skeleton variant="text" class="w-16" /><Skeleton variant="block" class="h-6 w-24" /></div>
          </template>
          <Stat v-else v-for="k in kpis" :key="k.label" :label="k.label" :value="k.value" :description="k.hint" />
        </div>
        <div v-if="flow.length" class="mt-3.5 grid gap-2" aria-label="近期数据流转漏斗">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <strong class="text-[12.5px]">数据流转</strong>
            <span class="text-[11.5px] text-muted">近 {{ days }} 天从曝光到涨粉的逐级转化效率</span>
          </div>
          <div class="flex items-stretch gap-1">
            <template v-for="(s, i) in flow" :key="s.key">
              <div class="grid min-w-0 flex-1 content-start gap-1 rounded-[9px] border border-border px-2 py-1.5" :class="i === 0 ? 'bg-secondary/40' : ''">
                <span class="truncate text-[11px] text-muted">{{ s.label }}</span>
                <span class="font-mono text-[12px] font-semibold" :class="s.pct >= 0.05 ? 'text-accent' : 'text-muted'">{{ fmtRate(s.pct) }}</span>
                <b class="text-[11.5px] font-medium">{{ s.abs }}</b>
                <div class="h-1 overflow-hidden rounded-full bg-secondary">
                  <div class="h-full rounded-full" :class="i === flow.length - 1 ? 'bg-accent' : 'bg-primary'" :style="{ width: `${s.bar}%` }" />
                </div>
              </div>
              <span v-if="i < flow.length - 1" class="self-center text-[11px] text-muted/60">→</span>
            </template>
          </div>
        </div>

        <details class="mt-3 rounded-[10px] border border-border px-3 py-2">
          <summary class="cursor-pointer text-[12px] font-semibold text-muted">更多指标</summary>
          <div class="mt-2 grid grid-cols-2 gap-1.5 text-[12px] text-muted sm:grid-cols-3">
            <span v-for="m in moreMetrics" :key="m.label">{{ m.label }}：{{ m.value }}</span>
          </div>
        </details>
        <Empty v-if="!metrics?.posts" mark="数" title="还没有可比较的作品数据" description="导入作品数据后，逐条作品和指标会显示在这里。" class="mt-3" />
      </Panel>

      <Panel title="用户画像" description="年龄、性别、地域与兴趣分布。">
        <div v-if="showReviewSkeleton" class="grid gap-2"><Skeleton variant="line" v-for="i in 4" :key="i" class="h-5" /></div>
        <div v-else-if="audienceRows.length" class="grid gap-2 text-[12.5px]">
          <div v-for="row in audienceRows" :key="row.key" class="flex items-center justify-between gap-2 border-b border-border pb-1.5 last:border-0">
            <span class="text-muted">{{ row.label }}</span><b>{{ row.value }}</b>
          </div>
        </div>
        <p v-else class="text-[12.5px] text-muted">导入账号数据后显示画像。</p>
      </Panel>
    </div>

    <Panel title="作品发布日历" description="按发布日查看作品数量与快照状态。">
      <div class="grid max-w-2xl grid-cols-7 gap-1 text-center">
        <span v-for="d in ['一', '二', '三', '四', '五', '六', '日']" :key="d" class="py-1 font-mono text-[10.5px] text-muted">{{ d }}</span>
        <template v-if="showReviewSkeleton">
          <Skeleton v-for="i in 35" :key="i" variant="block" class="h-11 rounded-[8px]" />
        </template>
        <template v-else>
          <div
            v-for="(cell, i) in calendarCells"
            :key="i"
            :class="cn('grid h-11 place-items-center rounded-[8px] border text-[11.5px]', cell.count ? 'border-accent/40 bg-selected font-semibold text-accent' : 'border-border/60 text-muted/70')"
            :aria-label="cell.label"
          >{{ cell.day }}</div>
        </template>
      </div>
    </Panel>

    <Panel title="作品数据" :description="`共 ${(metrics?.posts ?? []).length} 条 · 点击作品的「数据拆解」可查看各项指标对比中位数与优缺点诊断。`">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[680px] text-[12.5px]">
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">作品</th><th>播放/阅读</th><th>涨粉</th><th>点赞</th><th>收藏</th><th>评论</th><th>评分</th><th></th></tr>
          </thead>
          <tbody>
            <tr v-if="showReviewSkeleton"><td colspan="8" class="py-2"><SkeletonTable :rows="6" :cols="8" /></td></tr>
            <template v-else>
              <tr v-for="p in metrics?.posts ?? []" :key="p.id" class="border-b border-border/60">
                <td class="max-w-[240px] truncate py-2 font-medium">{{ p.title }}</td>
                <td>{{ p.plays }}</td><td>{{ p.fans_delta }}</td><td>{{ p.likes }}</td><td>{{ p.saves }}</td><td>{{ p.comments }}</td>
                <td><Badge :tone="bandTone(p.band)">{{ p.score ?? '—' }} {{ bandLabel(p.band) }}</Badge></td>
                <td><Button size="sm" variant="link" @click="notify('数据拆解：演示环境仅展示可用指标')">数据拆解</Button></td>
              </tr>
              <tr v-if="!(metrics?.posts ?? []).length"><td colspan="8" class="py-6 text-center text-muted">导入作品数据后，逐条作品和指标会显示在这里。</td></tr>
            </template>
          </tbody>
        </table>
      </div>
      <div class="mt-3 flex items-center justify-between gap-2 text-[12px] text-muted">
        <span>共 {{ (metrics?.posts ?? []).length }} 条</span>
        <div class="flex items-center gap-1.5"><Button size="sm" disabled>上一页</Button><span>1 / 1</span><Button size="sm" disabled>下一页</Button></div>
      </div>
      <!-- P2-①：未关联复盘单独分区，提示手动绑定（只补关系，不阻断） -->
      <div v-if="(metrics?.unlinkedPosts ?? []).length" class="mt-4 rounded-lg border border-dashed border-warning/50 bg-warning/5 px-3 py-2.5">
        <p class="text-[12px] font-medium text-warning">未关联复盘 · {{ metrics.unlinkedPosts.length }} 条</p>
        <p class="mt-0.5 text-[11.5px] text-muted">这些作品标题没匹配到内容线。可在流水线里手动关联，关联后该线的「复盘」段会自动完成。</p>
        <ul class="mt-2 flex flex-wrap gap-1.5">
          <li v-for="p in metrics.unlinkedPosts" :key="p.id" class="flex items-center gap-1 rounded bg-bg px-2 py-0.5 text-[11.5px]">
            <span class="max-w-[220px] truncate">{{ p.title }}</span>
            <Button size="sm" variant="link" @click="openLink(p.id)">关联到内容线</Button>
          </li>
        </ul>
      </div>
    </Panel>

    <div class="grid gap-4 lg:grid-cols-2">
      <Panel title="哪些作品值得复验" description="导入可比较的作品数据后，显示高于同期中位数的作品和排期入口。">
        <SkeletonRows v-if="showReviewSkeleton" :count="3" />
        <p v-else-if="!topPosts.length" class="text-[12.5px] text-muted">暂无高于同期中位数的作品。</p>
        <ul v-else class="grid gap-1.5">
          <li v-for="p in topPosts" :key="p.id" class="flex items-center justify-between gap-2 rounded-[10px] border border-border px-3 py-2 text-[12.5px]">
            <span class="truncate">{{ p.title }}</span><Badge tone="success">{{ p.score }}</Badge>
          </li>
        </ul>
      </Panel>
      <Panel title="复盘结论" description="基于作品证据记录值得复用与需要调整的做法。">
        <div class="grid gap-2.5">
          <div class="grid gap-1"><strong class="text-[13px]">继续做</strong><Textarea v-model="keepDoing" rows="3" placeholder="有作品证据后，记录值得复用的做法。" smart target-id="publish.keepDoing" field-hint="继续做复盘结论" ai-mode="polish" /></div>
          <div class="grid gap-1"><strong class="text-[13px]">少做</strong><Textarea v-model="stopDoing" rows="3" placeholder="有作品证据后，记录需要调整的做法。" smart target-id="publish.stopDoing" field-hint="少做复盘结论" ai-mode="polish" /></div>
        </div>
      </Panel>
    </div>

    <Panel title="记录作品观察" description="先导入作品快照，再选作品和分析维度。">
      <p class="text-[12.5px] text-muted">选择作品后可记录钩子、结构与评论反馈。</p>
    </Panel>

    <Panel title="下周选题策略和测试计划" description="有可比较的数据后，显示带依据的测试方向。">
      <p class="text-[12.5px] text-muted">导入更多作品后，这里会给出 A/B 测试方向与推荐选题。</p>
    </Panel>

    <Panel title="下周排期" description="预览 → 修改 → 确认。">
      <template #actions>
        <Button size="sm" :disabled="!accounts.length" @click="notify('添加账号后可以生成下周方案')">AI 生成下周方案</Button>
        <Button size="sm">修改</Button>
        <Button size="sm" variant="primary">确认排期</Button>
      </template>
      <p class="text-[12.5px] text-muted">添加账号后可以生成下周方案，确认的排期也会在这里显示。</p>
    </Panel>

    <details class="rounded-[14px] border border-border bg-card px-4 py-3">
      <summary class="cursor-pointer text-[13px] font-semibold">评分怎么算 <span class="ml-1 font-normal text-muted">播放 35% · 涨粉 25% · 点赞 20% · 收藏 15% · 评论 5%</span></summary>
      <div class="mt-2 grid gap-1.5 text-[12px] leading-relaxed text-muted">
        <p>播放 35% · 涨粉 25% · 点赞 20% · 收藏 15% · 评论 5%</p>
        <p>综合对比账号全期与同期作品的相对位置：按播放/阅读 35%、涨粉 25%、点赞 20%、收藏 15%、评论 5% 加权，并结合同期中位数对数比值拉开梯队（12–97 分）。缺失的指标不计入分母，按其余可用指标重算权重。</p>
        <p><Badge tone="success">🔥 80–97 高表现</Badge> <Badge tone="muted">● 45–79 常规</Badge> <Badge tone="danger">↓ 0–44 偏低</Badge></p>
      </div>
    </details>

    <Dialog v-model="addOpen" title="添加复盘账号" :description="`当前支持${platformLabel('douyin')}账号主页链接；导入作品 CSV 后即可生成报告。`">
      <form class="grid gap-3" @submit.prevent="addAccount">
        <Label label="账号主页链接"><Input v-model="newHandle" placeholder="https://www.douyin.com/user/…" /></Label>
        <Button variant="primary" type="submit" :disabled="!newHandle || adding">{{ adding ? '添加中…' : '添加账号' }}</Button>
      </form>
    </Dialog>

    <Dialog v-model="importOpen" title="导入作品数据" description="每行一条作品：标题,播放,涨粉,点赞,收藏,评论,发布日期。可用 Excel 复制后直接粘贴。">
      <div class="grid gap-3">
        <Textarea v-model="csv" rows="8" placeholder="用 3 个问题让 AI 写稿,42000,320,2100,430,160,2026-11-28&#10;口播第一句就流失一半人,18000,96,880,120,54,2026-11-30" />
        <p v-if="importError" class="text-[12px] text-danger">{{ importError }}</p>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="importOpen = false">取消</Button>
          <Button variant="primary" :disabled="importing || !csv.trim()" @click="doImport">{{ importing ? '导入中…' : `导入 ${parsedRows.length} 条` }}</Button>
        </div>
      </div>
    </Dialog>

    <!-- P2-①：把未关联复盘手动绑定到内容线（只补关系，不阻断） -->
    <Dialog v-model="linkOpen" title="关联到内容线" description="选择这条已发布作品对应的内容线，关联后该线的「复盘」段会自动完成。">
      <div class="grid gap-3">
        <label class="text-[12px] text-muted">内容线</label>
        <select v-model="linkThreadId" class="w-full rounded-[8px] border border-border bg-card px-2.5 py-2 text-[12.5px]">
          <option value="" disabled>请选择内容线…</option>
          <option v-for="t in linkThreads" :key="t.threadId" :value="t.threadId">{{ t.title }}</option>
        </select>
        <p v-if="linkError" class="text-[12px] text-danger">{{ linkError }}</p>
        <div class="flex justify-end gap-2">
          <Button variant="outline" @click="linkOpen = false">取消</Button>
          <Button variant="primary" :disabled="linking || !linkThreadId" @click="doLink">{{ linking ? '关联中…' : '确认关联' }}</Button>
        </div>
      </div>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import { platformLabel } from '~/constants/catalog';

const api = useApi();
const stageOn = computed(() => stageEnabled('review'));
const workspace = useWorkspace();

const AUDIENCE_LABEL: Record<string, string> = { age: '年龄', gender: '性别', region: '地域', interest: '兴趣' };

/** 后端 audience 目前只返回字符串值，归一成可渲染的行；空值直接不显示，避免出现空行 */
const audienceRows = computed(() => {
  const a = metrics.value?.audience;
  if (!a || typeof a !== 'object') return [];
  return Object.entries(a as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => ({ key: k, label: AUDIENCE_LABEL[k] ?? k, value: String(v) }));
});

const accounts = ref<any[]>([]);
const activeAccount = ref('');
const metrics = ref<any>(null);
const calendar = ref<any>(null);
const reviewLoading = ref(false);
const showReviewSkeleton = useDeferredLoading(reviewLoading);
const days = ref('7');
/** 复盘窗口默认值取自工作台规则 */
const reviewRules = computed(() => useWorkspaceSettings().value[workspace.value?.id ?? '']?.review ?? {});
const daysTouched = ref(false);
const pickDays = (v: string) => {
  daysTouched.value = true;
  days.value = v;
};
watch(reviewRules, (r) => {
  if (daysTouched.value || !r?.window_days) return;
  days.value = String(r.window_days);
}, { immediate: true, deep: true });
const busy = ref(false);
const addOpen = ref(false);
const newHandle = ref('');
const adding = ref(false);
const keepDoing = ref('');
const stopDoing = ref('');

/** 工作台 review.metrics 指标名 → 页面对应卡片；未配置指标时全部展示 */
const METRIC_DEFS: Record<string, { key: string; label: string; hint: string; main: boolean }> = {
  播放: { key: 'plays', label: '播放量', hint: '', main: true },
  完播: { key: 'finish_rate', label: '完播率', hint: '按作品均值', main: true },
  互动: { key: 'engagement', label: '互动率', hint: '点赞+收藏+评论', main: true },
  涨粉: { key: 'fans_delta', label: '新增粉丝', hint: '净增', main: true },
  净增粉丝: { key: 'fans_delta', label: '净增粉丝', hint: '净增', main: false },
  点赞: { key: 'likes', label: '点赞', hint: '', main: false },
  收藏: { key: 'saves', label: '收藏', hint: '', main: false },
  评论: { key: 'comments', label: '评论', hint: '', main: false },
  私信: { key: 'dm', label: '私信', hint: '', main: false },
  发布: { key: 'posts', label: '发布数量', hint: '', main: false },
  发布数量: { key: 'posts', label: '发布数量', hint: '', main: false },
};
const configuredMetrics = computed(() => {
  const list = reviewRules.value?.metrics;
  if (!Array.isArray(list) || !list.length) return null;
  return list.map((m: string) => METRIC_DEFS[String(m).trim()]).filter(Boolean);
});
const metricValue = (key: string) => {
  if (key === 'finish_rate' || key === 'engagement') return metrics.value?.totals?.[key] ?? '—';
  return metrics.value?.totals?.[key] ?? 0;
};
const kpis = computed(() => {
  const defs = configuredMetrics.value
    ? configuredMetrics.value.filter((d: any) => d.main)
    : ['播放', '涨粉', '完播', '互动'].map((k) => METRIC_DEFS[k]);
  return defs.map((d: any) => ({
    label: d.label,
    value: metricValue(d.key),
    hint: d.key === 'plays' ? '近 ' + days.value + ' 天' : d.hint,
  }));
});
const moreMetrics = computed(() => {
  const defs = configuredMetrics.value
    ? configuredMetrics.value.filter((d: any) => !d.main)
    : ['发布数量', '点赞', '收藏', '评论', '私信', '净增粉丝'].map((k) => METRIC_DEFS[k]);
  return defs.map((d: any) => ({ label: d.label, value: metricValue(d.key) }));
});
const topPosts = computed(() => (metrics.value?.posts ?? []).filter((p: any) => (p.score ?? 0) >= 45).slice(0, 5));

/** 数据流转漏斗：曝光→点赞→收藏→评论→涨粉，比率全由 totals 现算，无额外后端 */
const fmtRate = (p: number) => (p >= 1 ? '100%' : p >= 0.01 ? `${(p * 100).toFixed(1)}%` : p > 0 ? `${(p * 100).toFixed(2)}%` : '0%');
const flow = computed(() => {
  const t = metrics.value?.totals;
  if (!t?.plays) return [];
  const steps = [
    { key: 'plays', label: '播放曝光', abs: t.plays ?? 0 },
    { key: 'likes', label: '点赞认可', abs: t.likes ?? 0 },
    { key: 'saves', label: '收藏沉淀', abs: t.saves ?? 0 },
    { key: 'comments', label: '评论互动', abs: t.comments ?? 0 },
    { key: 'fans', label: '新增粉丝', abs: t.fans_delta ?? 0 },
  ];
  return steps.map((s, i) => {
    const pct = i === 0 ? 1 : s.abs / (t.plays || 1);
    // sqrt 压缩：后段比率极小（如粉播比 0.8%）仍可见，纯线性会让最后几格归零
    return { ...s, pct, bar: Math.min(100, Math.max(6, Math.sqrt(Math.max(0, pct)) * 180)) };
  });
});

const calendarCells = computed(() => {
  const month = calendar.value?.month ?? new Date().toISOString().slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const total = new Date(y, m, 0).getDate();
  const counts: Record<string, number> = calendar.value?.counts ?? {};
  const cells: any[] = [];
  for (let i = 0; i < offset; i += 1) cells.push({ day: '', count: 0, label: '空格' });
  for (let d = 1; d <= total; d += 1) {
    const key = `${month}-${String(d).padStart(2, '0')}`;
    const count = counts[key] ?? 0;
    cells.push({ day: d, count, label: `${key}，${count ? `发布 ${count} 条` : '未纳入快照'}` });
  }
  return cells;
});

const bandLabel = (b: string) => ({ high: '高表现', normal: '常规', low: '偏低' } as Record<string, string>)[b] ?? '';
const bandTone = (b: string) => (b === 'high' ? 'success' : b === 'low' ? 'danger' : 'muted');

const load = async () => {
  const ws = await ensureWorkspace();
  const id = ws?.id;
  if (!id) return;
  busy.value = true;
  reviewLoading.value = true;
  try {
    try { await loadWorkspaceSettings(id); } catch { /* 规则加载失败时用默认窗口 */ }
    try {
      const res = await api.get(`/workspaces/${id}/review-accounts`);
      accounts.value = res.accounts ?? [];
      if (!activeAccount.value && accounts.value.length) activeAccount.value = accounts.value[0].id;
    } catch { accounts.value = []; }
    try { metrics.value = await api.get(`/workspaces/${id}/review-metrics?days=${days.value}`); } catch { metrics.value = null; }
    try { calendar.value = await api.get(`/workspaces/${id}/review-calendar`); } catch { calendar.value = null; }
  } finally {
    busy.value = false;
    reviewLoading.value = false;
  }
};

const importOpen = ref(false);
const importing = ref(false);
const importError = ref('');
const csv = ref('');

/** P2-①：未关联复盘手动绑定到内容线 */
const linkOpen = ref(false);
const linking = ref(false);
const linkError = ref('');
const linkReviewId = ref('');
const linkThreadId = ref('');
const linkThreads = ref<any[]>([]);
const openLink = async (reviewId: string) => {
  linkReviewId.value = reviewId;
  linkThreadId.value = '';
  linkError.value = '';
  linkOpen.value = true;
  const id = workspace.value?.id;
  if (!id) return;
  try {
    const data = await api.get<any>(`/workspaces/${id}/pipeline`);
    linkThreads.value = (data?.active ?? []).map((i: any) => ({ threadId: i.threadId, title: i.title }));
  } catch { linkThreads.value = []; }
};
const doLink = async () => {
  const id = workspace.value?.id;
  if (!id || !linkThreadId.value) return;
  linking.value = true;
  linkError.value = '';
  try {
    await api.post(`/workspaces/${id}/review-accounts/${activeAccount.value}/link`, {
      reviewId: linkReviewId.value, threadId: linkThreadId.value,
    });
    linkOpen.value = false;
    notify('已关联到内容线');
    await load();
  } catch (e: any) {
    linkError.value = e.message ?? '关联失败';
  } finally {
    linking.value = false;
  }
};

const parsedRows = computed(() => {
  return csv.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const cells = line.split(/[,\t]/).map((c) => c.trim());
      const [title, plays, fans, likes, saves, comments, date] = cells;
      return {
        title: title || '未命名作品',
        plays: Number(plays ?? 0) || 0,
        fans_delta: Number(fans ?? 0) || 0,
        likes: Number(likes ?? 0) || 0,
        saves: Number(saves ?? 0) || 0,
        comments: Number(comments ?? 0) || 0,
        published_at: date || new Date().toISOString().slice(0, 10),
      };
    });
});

const doImport = async () => {
  const id = workspace.value?.id;
  importError.value = '';
  if (!parsedRows.value.length) {
    importError.value = '没有识别到有效数据行。';
    return;
  }
  importing.value = true;
  try {
    const result = await api.post<any>(`/workspaces/${id}/review-accounts/${activeAccount.value}/import`, { rows: parsedRows.value });
    importOpen.value = false;
    csv.value = '';
    await load();
    const unlinked = result?.unlinked ?? 0;
    notify(unlinked
      ? `已导入 ${result?.imported ?? parsedRows.value.length} 条，其中 ${unlinked} 条未匹配到内容线（可在作品数据行手动关联）`
      : `已导入 ${result?.imported ?? parsedRows.value.length} 条作品`);
  } catch (e: any) {
    importError.value = e.message ?? '导入失败';
  } finally {
    importing.value = false;
  }
};

const addAccount = async () => {
  const id = workspace.value?.id;
  adding.value = true;
  try {
    await api.post(`/workspaces/${id}/review-accounts`, { handle: newHandle.value, platform: 'douyin' });
    addOpen.value = false;
    newHandle.value = '';
    await load();
    notify('账号已添加，可导入作品数据');
  } catch (e: any) {
    notify(e.message ?? '添加失败');
  } finally {
    adding.value = false;
  }
};

watch(days, load);
watch(() => workspace.value?.id, load);
onMounted(load);
</script>
