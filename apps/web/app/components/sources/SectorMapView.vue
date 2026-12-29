<template>
  <div class="grid gap-3">
    <!-- 骨架屏：只在 summary 请求超过 180 ms 时亮，快请求直接出内容 -->
    <SectorMapSkeleton v-if="bm.showSummarySkeleton.value" />

    <template v-else>
      <div v-if="bm.summaryError.value && !bm.summary.value" class="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-[11.5px] text-destructive">
        发现对标博主加载失败：{{ bm.summaryError.value }} ·
        <button type="button" class="underline" @click="bm.loadSummary()">重试</button>
      </div>

      <template v-if="summary">
        <!-- 总览：4 张数字卡 + 搜索 + 两个动作 -->
        <section class="grid gap-2.5 rounded-xl border border-border bg-card p-3.5">
          <div class="grid gap-1">
            <h2 class="text-[15px] font-semibold leading-snug sm:text-[16px]">发现对标博主</h2>
            <p class="text-[11.5px] leading-relaxed text-muted-foreground">
              按赛道找值得对标的博主并加入监控（{{ summary.groups.length }} 大主赛道 ·
              {{ summary.groups.reduce((n, g) => n + g.sub_tracks.length, 0) }} 个细分）
              · {{ summary.method }} · 截至 {{ asOf }}。
            </p>
            <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
              <span v-if="summary.best_group">🔥 {{ summary.best_group.label }} 近 7 天点赞中位数 {{ summary.best_group.change >= 0 ? '+' : '' }}{{ summary.best_group.change }}%（按采集观测时间分窗）</span>
              <span v-else>赛道升温基线待建（前窗样本不足，不构造基线）</span>
              <NuxtLink to="/insights#sector-heating" class="font-medium text-primary hover:underline">看赛道分析 →</NuxtLink>
            </p>
          </div>

          <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <div class="grid gap-1 rounded-lg border border-border/70 px-3 py-2.5">
              <span class="text-[10.5px] text-muted-foreground">聚类对标博主样本池</span>
              <strong class="text-[17px] font-semibold leading-none">{{ fmt(summary.total_verified_creators) }}<span class="ml-1 text-[11px] font-normal text-muted-foreground">位</span></strong>
              <span class="text-[10.5px] leading-snug text-muted-foreground">来自本工作台真实采集作品（{{ fmt(summary.scanned_works) }} 条观测）</span>
            </div>
            <div class="grid gap-1 rounded-lg border border-border/70 px-3 py-2.5">
              <span class="text-[10.5px] text-muted-foreground">一级主赛道 × 二级细分</span>
              <strong class="text-[17px] font-semibold leading-none">{{ summary.groups.length }}<span class="ml-1 text-[11px] font-normal text-muted-foreground">大类</span> · {{ summary.groups.reduce((n, g) => n + g.sub_tracks.length, 0) }}<span class="ml-1 text-[11px] font-normal text-muted-foreground">细分</span></strong>
              <span class="text-[10.5px] leading-snug text-muted-foreground">{{ summary.groups.map((g) => g.key).join(' · ') }}</span>
            </div>
            <div class="grid gap-1 rounded-lg border border-border/70 px-3 py-2.5">
              <span class="text-[10.5px] text-muted-foreground">近 {{ summary.window_days }} 天聚类作品样本</span>
              <strong class="text-[17px] font-semibold leading-none">{{ fmt(summary.matched_works) }}<span class="ml-1 text-[11px] font-normal text-muted-foreground">条</span></strong>
              <span class="text-[10.5px] leading-snug text-muted-foreground">
                {{ summary.unclassified_works ? `另有 ${summary.unclassified_works} 条未命中赛道规则（如实计数，不硬凑）` : '全部作品均已归类' }}
              </span>
            </div>
            <div class="grid gap-1 rounded-lg border border-primary/30 bg-primary/[0.05] px-3 py-2.5">
              <span class="text-[10.5px] text-muted-foreground">🔥 近期表现最佳主赛道</span>
              <strong class="text-[17px] font-semibold leading-none text-primary">
                {{ summary.best_group?.label ?? '暂无' }}
                <!-- 所有赛道都是 0% 时不要谎报「最佳 +0%」，直接说明基线还没建立 -->
                <span v-if="summary.best_group" class="ml-1 text-[12px]">
                  {{ summary.best_group.change ? `${summary.best_group.change >= 0 ? '+' : ''}${summary.best_group.change}%` : '基线待建' }}
                </span>
              </strong>
              <span class="text-[10.5px] leading-snug text-muted-foreground">近 7 天 vs 前 7 天点赞中位数，按采集观测时间分窗（非发布时间）</span>
            </div>
          </div>

          <form class="flex flex-wrap items-center gap-2" @submit.prevent="applyFilter">
            <Input v-model="keyword" class="h-8 min-w-[260px] flex-1 text-[12px]" placeholder="例如：搞钱、工作流、Agent、AI 编程、短剧、资讯（留空展示全部主赛道 × 细分）" />
            <Button size="sm" type="submit">筛选赛道</Button>
            <Button size="sm" variant="ghost" :disabled="refreshing" @click="refresh">{{ refreshing ? '刷新中…' : '刷新博主样本' }}</Button>
          </form>
        </section>

        <!-- 系统推荐候选：选题作者聚合四类理由，确认才加入监控 -->
        <BenchmarkCandidates :bm="bm" />

        <!-- 赛道三图（份额/升温/细分）只在 /insights 渲染一处（§5），本页只找人 -->

        <!-- 主赛道卡 -->
        <div v-if="visibleGroups.length" class="grid gap-2.5 lg:grid-cols-2">
          <SectorGroupCard
            v-for="(g, i) in visibleGroups"
            :key="g.key"
            :group="g"
            :index="String(i + 1).padStart(2, '0')"
            :active="bm.drill.value?.group === g.key"
            :active-sub="bm.drill.value?.group === g.key ? bm.drill.value?.sub : ''"
            @drill="onDrill"
          />
        </div>
        <Empty
          v-else
          mark="赛"
          title="这个关键词没有命中任何主赛道"
          description="换个词试试，或清空搜索看 4 大主赛道 × 全部细分的全景。"
        />

        <!-- 下钻：博主网格 -->
        <section v-if="bm.drill.value" class="grid gap-2.5 rounded-xl border border-primary/40 bg-primary/[0.03] p-3.5">
          <header class="flex flex-wrap items-center justify-between gap-2">
            <div class="grid gap-0.5">
              <h3 class="text-[13.5px] font-semibold">
                {{ bm.drill.value.group }}<template v-if="bm.drill.value.sub"> · {{ bm.drill.value.sub }}</template> 的博主
              </h3>
              <p class="text-[11px] text-muted-foreground">按粉丝量排序 · 展示前 12 位 · 数据来自本工作台已采集作品</p>
            </div>
            <Button size="sm" variant="ghost" @click="bm.clearDrill()">收起</Button>
          </header>

          <AccountCardSkeleton v-if="bm.showCreatorsSkeleton.value" :count="4" compact />
          <template v-else>
            <div v-if="bm.creators.value.length" class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              <SectorCreatorCard
                v-for="c in bm.creators.value"
                :key="c.sec_uid || c.name"
                :creator="c"
                :followed="bm.isFollowed(c)"
                :following="following.has(c.sec_uid || c.name)"
                @follow="onFollow(c)"
                @open="emit('openMonitors', c)"
              />
            </div>
            <Empty v-else mark="博" title="这个细分下还没有可展示的博主" description="该细分作品样本太少，先采集一批再回来。" />
          </template>
        </section>

        <!-- 黑马雷达 -->
        <section v-if="summary.dark_horse_radar.recent_dark_horses.length" class="grid gap-2 rounded-xl border border-border bg-card p-3.5">
          <header class="flex flex-wrap items-center justify-between gap-2">
            <div class="grid gap-0.5">
              <h3 class="text-[13.5px] font-semibold">🐎 低粉高赞黑马雷达 · {{ summary.dark_horse_radar.dark_horse_count }} 位</h3>
              <p class="text-[11px] text-muted-foreground">与热点分析同一低粉判定（工作台规则）：粉丝 ≤ {{ fmt(summary.dark_horse_radar.threshold?.low_fans_max ?? 10000) }} 且单条点赞 ≥ {{ fmt(summary.dark_horse_radar.threshold?.low_fans_min_likes ?? 1000) }}、赞/粉 ≥ {{ summary.dark_horse_radar.threshold?.like_fan_ratio_min ?? 1 }}，起号可复制性最高的一批对标对象</p>
            </div>
            <span v-if="summary.dark_horse_radar.rising_keywords.length" class="text-[10.5px] text-muted-foreground">
              关联细分：{{ summary.dark_horse_radar.rising_keywords.join(' · ') }}
            </span>
          </header>
          <ul class="grid gap-1.5 sm:grid-cols-2">
            <li v-for="d in summary.dark_horse_radar.recent_dark_horses" :key="d.best_aweme_id || d.name" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-border/70 px-2.5 py-2">
              <a :href="d.best_url || '#'" target="_blank" class="grid min-w-0 gap-0.5">
                <strong class="truncate text-[12px] font-medium hover:underline">{{ d.name }} · {{ fmt(d.followers) }} 粉</strong>
                <span class="line-clamp-1 text-[10.5px] text-muted-foreground">{{ d.best_title }}</span>
              </a>
              <span class="grid shrink-0 justify-items-end gap-0.5">
                <strong class="font-mono text-[11.5px] tabular-nums text-primary">{{ d.like_fan_ratio }}×</strong>
                <span class="text-[10px] text-muted-foreground">赞 {{ fmt(d.best_likes) }}</span>
              </span>
            </li>
          </ul>
        </section>

        <p v-if="Object.keys(summary.source_counts).length" class="text-[10.5px] text-muted-foreground">
          数据来源：{{ Object.entries(summary.source_counts).map(([k, v]) => `${k} ${v} 条`).join(' · ') }}
        </p>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { SectorCreator, SectorGroup } from '~/composables/useBenchmark';
import { fmtStat } from '~/components/platform-content/types';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark>; initialSector?: string; initialSub?: string }>();
const emit = defineEmits<{ openMonitors: [SectorCreator] }>();

const summary = computed(() => props.bm.summary.value);
const keyword = ref('');
const appliedKeyword = ref('');
const refreshing = ref(false);
const following = reactive(new Set<string>());

const asOf = computed(() => {
  const raw = summary.value?.as_of;
  if (!raw) return '—';
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return String(raw);
  return `${String(t.getMonth() + 1).padStart(2, '0')}/${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
});

/** 搜索只在本地过滤主赛道 / 细分，不再多发一次接口（参考站的 directions 参数等价于这个） */
const visibleGroups = computed<SectorGroup[]>(() => {
  const list = summary.value?.groups ?? [];
  const k = appliedKeyword.value.trim().toLowerCase();
  if (!k) return list;
  return list
    .map((g) => {
      const hitMacro = `${g.key} ${g.label} ${g.audience}`.toLowerCase().includes(k);
      const subs = g.sub_tracks.filter((s) => s.name.toLowerCase().includes(k));
      return hitMacro ? g : subs.length ? { ...g, sub_tracks: subs } : null;
    })
    .filter(Boolean) as SectorGroup[];
});

/** 纯本地过滤：主赛道 / 细分关键词搜索不需要再打一次接口（参考站的 directions 也是这个语义） */
const applyFilter = () => { appliedKeyword.value = keyword.value; };

const refresh = async () => {
  refreshing.value = true;
  try {
    await props.bm.loadSummary();
    notify('博主样本已刷新'); 
  } finally {
    refreshing.value = false;
  }
};

const onDrill = (group: string, sub: string) => {
  const cur = props.bm.drill.value;
  if (cur && cur.group === group && cur.sub === sub) { props.bm.clearDrill(); return; }
  void props.bm.loadCreators(group, sub);
};

const onFollow = async (c: SectorCreator) => {
  const key = c.sec_uid || c.name;
  following.add(key);
  try {
    await props.bm.followCreator(c, c.macro);
  } finally {
    following.delete(key);
  }
};

const fmt = fmtStat;

/** insights 下钻带赛道参数进来：自动展开该赛道博主，不用自己再找 */
let autoDrilled = '';
watch(
  () => [props.initialSector, props.initialSub, summary.value] as const,
  ([sector, sub, s]) => {
    if (!sector || !s) return;
    const key = `${sector}|${sub ?? ''}`;
    if (autoDrilled === key) return;
    if (!s.groups.some((g) => g.key === sector)) return;
    autoDrilled = key;
    void props.bm.loadCreators(sector, sub ?? '');
  },
  { immediate: true },
); 
</script>
