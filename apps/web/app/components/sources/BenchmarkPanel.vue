<template>
  <div class="grid gap-3">
    <!-- 对标账号视图切换：01 发现对标博主（找人）/ 02 已监控账号（盯人+拆解）；赛道三图只在 /insights -->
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
          <Empty v-else mark="文" title="还没有文案" description="该作品还没有采集到口播全文；抖音暂不支持自动同步新作，等既有采集匹配到该作品后再试。" />
        </template>
      </div>
      <template #footer><Button size="sm" @click="transcriptOpen = false">关闭</Button></template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import type { MonitorAccount, MonitorWork, SectorCreator } from '~/composables/useBenchmark';

const props = defineProps<{ initialView?: 'sector' | 'monitors' }>();
const route = useRoute();
const api = useApi();
const workspace = useWorkspace();

const bm = useBenchmark();
const tab = ref<'sector' | 'monitors'>((props.initialView ?? (String(route.query.view ?? '') === '02' ? 'monitors' : 'sector')));
const focusId = ref('');

const views = computed(() => [
  { key: 'sector' as const, label: '01 · 发现对标博主' },
  { key: 'monitors' as const, label: '02 · 已监控账号作品与深度拆解' },
]);

/** insights 赛道下钻带上下文：?sector=<主赛道>&sub=<细分>，发现页自动展开该赛道博主 */
const initialSector = computed(() => String(route.query.sector ?? ''));
const initialSub = computed(() => String(route.query.sub ?? ''));

const switchTab = (key: 'sector' | 'monitors') => {
  tab.value = key;
  if (key === 'monitors' && !bm.accounts.value.length && !bm.accountsLoading.value) void bm.loadAccounts();
};

/** 01 的博主卡点进 02：按 sec_uid / 昵称找到对应监控账号并展开 */
const openMonitors = (c: SectorCreator) => {
  const hit = bm.accounts.value.find((a) => (c.sec_uid && a.url?.includes(c.sec_uid)) || a.name === c.name);
  focusId.value = hit?.id ?? '';
  tab.value = 'monitors';
  if (!bm.accounts.value.length) void bm.loadAccounts();
};

/** 提取文稿并拆解：走视频情报的既有链路（先按 aweme_id 找同工作台情报行） */
const transcriptOpen = ref(false);
const transcriptLoading = ref(false);
const transcriptText = ref('');
const transcriptTitle = ref('');

const onExtract = async (a: MonitorAccount, w: MonitorWork) => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  transcriptTitle.value = w.title;
  transcriptText.value = '';
  transcriptLoading.value = true;
  transcriptOpen.value = true;
  try {
    const feed: any = await api.get(`/workspaces/${id}/video-intel/feed`);
    const all = [
      ...(feed?.hot_board ?? []),
      ...(feed?.accounts_videos ?? []),
      ...(feed?.url_videos ?? []),
      ...Object.values(feed?.keyword_groups ?? {}).flat(),
    ] as any[];
    const row = all.find((v) => String(v.aweme_id) === String(w.id));
    if (!row?.id) {
      transcriptText.value = '';
      transcriptLoading.value = false;
      return;
    }
    const res = await api.post(`/workspaces/${id}/video-intel/videos/${row.id}/breakdown`, {});
    transcriptText.value = String(res?.breakdown ?? '');
  } catch (e: any) {
    transcriptText.value = '';
    notify(e?.message ?? '拆解失败');
  } finally {
    transcriptLoading.value = false;
  }
};

/** 爆款衍生：直接带着原作标题跳到成稿的改写模式 */
const onDerive = (w: MonitorWork) => {
  navigateTo(`/writing?mode=rewrite&topic=${encodeURIComponent(w.title)}`);
};

onMounted(() => { void bm.loadFirstScreen(); });
</script>
