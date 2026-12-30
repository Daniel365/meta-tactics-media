<template>
  <div class="grid gap-3">
    <!-- 01 发现对标博主（找人）/ 02 监控博主（谁更新/谁起量/谁值得拆）；赛道三图只在 /insights -->
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        v-for="v in views"
        :key="v.key"
        type="button"
        :aria-pressed="tab === v.key"
        :class="cn(
          'rounded-lg px-3 py-1.5 text-[12.5px] transition-colors',
          tab === v.key ? 'bg-foreground font-medium text-background' : 'border border-border bg-card text-muted-foreground hover:text-foreground',
        )"
        @click="switchTab(v.key)"
      >
        {{ v.label }}<template v-if="v.key === 'monitors'">（{{ bm.accounts.value.length }}）</template>
      </button>
    </div>

    <SectorMapView v-if="tab === 'sector'" :bm="bm" :initial-sector="initialSector" :initial-sub="initialSub" @open-monitors="openMonitors" />
    <AccountMonitorView
      v-else
      :bm="bm"
      :focus-id="focusId"
      @back="switchTab('sector')"
      @extract="onExtract"
      @derive="onDerive"
    />

    <!-- 口播文案抽屉：复用视频情报的提取链路（按 aweme_id 找同工作台的视频情报行） -->
    <Dialog v-model="transcriptOpen" title="口播文案" :description="transcriptTitle">
      <div class="grid gap-3">
        <div v-if="transcriptLoading" class="grid gap-2">
          <Skeleton variant="line" class="w-1/2" />
          <Skeleton variant="text" class="w-full" />
          <Skeleton variant="text" class="w-11/12" />
          <p class="text-xs text-muted">本地转写中，1 分钟音频约需十几秒，请稍候…</p>
        </div>
        <template v-else>
          <p v-if="transcriptText" class="whitespace-pre-wrap text-[13px] leading-7">{{ transcriptText }}</p>
          <Empty v-else mark="文" title="暂无文案" description="该作品还没有可展示的文稿内容；可看原作，或等补采后重试。" />
        </template>
      </div>
      <template #footer><Button size="sm" @click="transcriptOpen = false">关闭</Button></template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import type { MonitorAccount, MonitorWork, SectorCreator } from '~/composables/useBenchmark';
import { useLibrarySave } from '~/composables/useLibrarySave';

const { ensureSavedForWrite } = useLibrarySave();
/** 写动作自动加入明示：只有 sources 来源作品能定位到素材行，视频情报行不冒充 */
const ensureWorkInLibrary = async (workspaceId: string, w: MonitorWork) => {
  if (w.source_kind !== 'sources' || !w.row_id) return;
  await ensureSavedForWrite({ workspaceId, item: w as any, id: String(w.row_id) });
};

const props = defineProps<{ initialView?: 'sector' | 'monitors' }>();
const route = useRoute();
const api = useApi();
const workspace = useWorkspace();

const bm = useBenchmark();
const tab = ref<'sector' | 'monitors'>((props.initialView ?? (String(route.query.view ?? '') === '02' ? 'monitors' : 'sector')));
const focusId = ref('');

const views = computed(() => [
  { key: 'sector' as const, label: '01 · 发现对标博主' },
  { key: 'monitors' as const, label: '02 · 监控博主' },
]);

/** insights 赛道下钻带上下文：?sector=<主赛道>&sub=<细分>，发现页自动展开该赛道博主 */
const initialSector = computed(() => String(route.query.sector ?? ''));
const initialSub = computed(() => String(route.query.sub ?? ''));

const router = useRouter();
const switchTab = (key: 'sector' | 'monitors') => {
  tab.value = key;
  const q: Record<string, string> = { ...route.query } as any;
  q.tab = 'accounts';
  q.view = key === 'monitors' ? '02' : '01';
  if (key !== 'monitors') { delete q.monitor_tab; delete q.account; }
  void router.replace({ query: q });
  if (key === 'monitors' && !bm.accounts.value.length && !bm.accountsLoading.value) void bm.loadAccounts();
};

/** 01 的博主卡点进 02：按 sec_uid / 昵称找到对应监控账号并展开 */
const openMonitors = (c: SectorCreator) => {
  const hit = bm.accounts.value.find((a) => (c.sec_uid && a.url?.includes(c.sec_uid)) || a.name === c.name);
  focusId.value = hit?.id ?? '';
  tab.value = 'monitors';
  const q: Record<string, string> = { ...route.query } as any;
  q.tab = 'accounts'; q.view = '02'; q.monitor_tab = 'accounts';
  if (hit?.id) q.account = hit.id;
  void router.replace({ query: q });
  if (!bm.accounts.value.length) void bm.loadAccounts();
};

/**
 * 提取文稿并拆解（统一链路，不弹空）：
 * - sources 来源作品：直接用已入库正文摘要/话题，公众号/小红书不再弹空文案
 * - 抖音情报行：走视频情报口播拆解；找不到行也明示原因并给原作入口
 */
const onExtract = async (a: MonitorAccount, w: MonitorWork) => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  await ensureWorkInLibrary(id, w);
  transcriptTitle.value = w.title;
  transcriptText.value = '';
  transcriptOpen.value = true;
  if (w.source_kind === 'sources') {
    transcriptLoading.value = false;
    const parts = [
      w.body_excerpt ? `正文摘要：\n${w.body_excerpt}` : '正文尚未补全（可去素材库手动粘贴回填或重新补采）。',
      w.topics?.length ? `话题：${w.topics.join('、')}` : '',
      `表现：${w.metric_label} ${w.metric_value ?? '未取到'}${w.multiplier !== null ? `，${w.multiplier}x 于同形态基线中位 ${w.baseline_median}` : `（${w.multiplier_note}）`}`,
      w.url ? `原作：${w.url}` : '',
    ].filter(Boolean);
    transcriptText.value = parts.join('\n\n');
    return;
  }
  transcriptLoading.value = true;
  try {
    const feed: any = await api.get(`/workspaces/${id}/video-intel/feed`);
    const all = [
      ...(feed?.hot_board ?? []),
      ...(feed?.accounts_videos ?? []),
      ...(feed?.url_videos ?? []),
      ...Object.values(feed?.keyword_groups ?? {}).flat(),
    ] as any[];
    const awemeId = String(w.work_key ?? '').replace('video_intel:', '');
    const row = all.find((v) => String(v.aweme_id) === awemeId || String(v.id) === String(w.row_id));
    if (!row?.id) {
      transcriptText.value = [
        '这条作品还没进视频情报的口播拆解链路（抖音暂不支持自动同步新作）。',
        `表现：${w.metric_label} ${w.metric_value ?? '未取到'}${w.multiplier !== null ? `，${w.multiplier}x 于基线中位 ${w.baseline_median}` : ''}`,
        w.topics?.length ? `话题：${w.topics.join('、')}` : '',
        w.url ? `原作：${w.url}` : '',
      ].filter(Boolean).join('\n\n');
      return;
    }
    const res = await api.post(`/workspaces/${id}/video-intel/videos/${row.id}/breakdown`, {});
    transcriptText.value = String(res?.breakdown ?? '') || '口播拆解暂无结果，请稍后重试或看原作。';
  } catch (e: any) {
    transcriptText.value = `拆解失败：${e?.message ?? '未知错误'}${w.url ? `\n\n原作：${w.url}` : ''}`;
  } finally {
    transcriptLoading.value = false;
  }
};

/** 爆款衍生：先自动加入素材库明示（sources 来源），再带着原作标题跳到成稿的改写模式 */
const onDerive = async (w: MonitorWork) => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (id) await ensureWorkInLibrary(id, w);
  await navigateTo(`/writing?mode=rewrite&topic=${encodeURIComponent(w.title)}`);
};

onMounted(() => { void bm.loadFirstScreen(); });
</script>
