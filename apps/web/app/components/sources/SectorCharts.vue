<template>
  <div class="grid gap-3 lg:grid-cols-2">
    <!-- ① 四大主赛道环形饼图 -->
    <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
      <header class="flex flex-wrap items-start justify-between gap-2">
        <div class="grid gap-0.5">
          <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">DONUT PIE · 赛道份额分布</p>
          <h3 class="text-[13.5px] font-semibold">🍩 四大一级主赛道 · 内容与博主占比饼图</h3>
        </div>
        <span class="text-[10.5px] text-muted-foreground">点击扇区或图例下钻</span>
      </header>

      <p v-if="!slices.length" class="grid min-h-[148px] place-items-center px-4 text-center text-[12px] leading-relaxed text-muted-foreground">
        本周期赛道样本为 0 条，先跑一次采集后这里显示各赛道份额。
      </p>
      <div v-else class="flex flex-wrap items-center gap-3">
        <div class="relative h-[148px] w-[148px] shrink-0">
          <VChart
            :spec="pieSpec" :height="148" aria-label="主赛道份额环形图"
            @chart-click="onPieClick"
          />
          <div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <strong class="text-[13px] font-semibold leading-none text-foreground">{{ centerMain }}</strong>
            <span class="mt-1 text-[8.5px] leading-none text-muted-foreground">{{ centerSub }}</span>
          </div>
        </div>

        <ul class="grid min-w-0 flex-1 gap-1.5">
          <li
            v-for="s in slices"
            :key="s.key"
            class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-selected"
            :class="activeKey === s.key && 'bg-selected'"
            @click="emit('drill', s.key, '')"
          >
            <span class="h-2.5 w-2.5 shrink-0 rounded-sm" :style="{ background: s.color }" />
            <span class="min-w-0 flex-1 truncate text-[12px]">{{ s.label }}</span>
            <span class="shrink-0 font-mono text-[11.5px] tabular-nums text-muted-foreground">{{ s.pct }}%</span>
          </li>
        </ul>
      </div>
    </section>

    <!-- ② 双周期升温折线 -->
    <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5">
      <header class="flex flex-wrap items-start justify-between gap-2">
        <div class="grid gap-0.5">
          <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">MULTI-LINE TREND · 双周期热度蹿升曲线</p>
          <h3 class="text-[13.5px] font-semibold">📈 四大主赛道 · 点赞中位数双周期（按采集观测时间分窗，非发布时间）</h3>
        </div>
        <span
          v-if="bestGroup"
          class="rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
          :class="bestGroup.change > 0 ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground'"
        >{{ bestGroup.change > 0 ? `🔥 ${bestGroup.label} +${bestGroup.change}%` : '基线待建 · 样本不足' }}</span>
      </header>

      <VChart :spec="lineSpec" :height="168" aria-label="主赛道双周期升温折线图" />

      <p v-if="sampleNote" class="text-[10.5px] leading-relaxed text-muted-foreground">{{ sampleNote }}</p>
    </section>

    <!-- ③ 二级细分横向柱状 -->
    <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5 lg:col-span-2">
      <header class="flex flex-wrap items-start justify-between gap-2">
        <div class="grid gap-0.5">
          <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">SUB-TRACK BAR · 二级细分对比</p>
          <h3 class="text-[13.5px] font-semibold">📊 二级细分赛道横向柱状 · 按点赞中位数排序（点击下钻博主）</h3>
        </div>
        <span class="text-[10.5px] text-muted-foreground">共 {{ subRows.length }} 个细分</span>
      </header>

      <VChart
        :spec="barSpec" :height="barHeight" aria-label="二级细分赛道点赞中位数横向柱状图"
        empty-text="还没有可聚类的二级细分样本，先跑一次采集。"
        @chart-click="onBarClick"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
import type { SectorGroup } from '~/composables/useBenchmark';
import { fmtStat } from '~/components/platform-content/types';
import { chartAxes, chartColors, chartLegend, chartTooltip, seriesColors, tokenColor } from '~/utils/chart-theme';

const props = defineProps<{
  groups: SectorGroup[];
  activeKey?: string;
  bestGroup?: { key: string; label: string; change: number } | null;
}>();

const emit = defineEmits<{ drill: [group: string, sub: string] }>();

/** 配色：主色 + 五个语义色，由 VChart 主题工具解析令牌 */
const palette = () => seriesColors();
const colorOf = (macro: string) => {
  const i = props.groups.findIndex((g) => g.key === macro);
  const list = palette();
  return list[(i < 0 ? 0 : i) % list.length];
};

const totalWorksRaw = computed(() => props.groups.reduce((n, g) => n + g.work_count, 0));
const totalWorks = computed(() => totalWorksRaw.value || 1);
const activeGroup = computed(() => props.groups.find((g) => g.key === props.activeKey));
const centerMain = computed(() => (activeGroup.value ? `${activeGroup.value.share_pct}%` : `${props.groups.length} 赛道`));
const centerSub = computed(() => (activeGroup.value ? '内容占比' : `共 ${totalWorksRaw.value} 条`));
const fmt = fmtStat;

/* ── ① 环形饼图 ───────────────────────────────────────────── */
const slices = computed(() => props.groups
  .filter((g) => g.work_count > 0)
  .map((g) => ({
    key: g.key,
    label: g.label,
    value: g.work_count,
    pct: Math.round((g.work_count / totalWorks.value) * 1000) / 10,
    color: colorOf(g.key),
    valueText: `${g.work_count} 条`,
    pctText: `${Math.round((g.work_count / totalWorks.value) * 1000) / 10}%`,
  })));

const pieSpec = computed<Record<string, any> | null>(() => {
  const list = slices.value;
  if (!list.length) return null;
  const domain = list.map((s) => s.key);
  const range = list.map((s) => s.color);
  return {
    type: 'pie',
    data: [{ id: 'slices', values: list }],
    categoryField: 'key',
    valueField: 'value',
    outerRadius: 0.94,
    innerRadius: 0.62,
    padAngle: 0.02,
    color: { type: 'ordinal', domain, range },
    label: { visible: false },
    legends: chartLegend(false),
    tooltip: {
      ...chartTooltip,
      content: [
        { key: '赛道', value: 'label' },
        { key: '作品数', value: 'valueText' },
        { key: '占比', value: 'pctText' },
      ],
    },
    style: { opacity: (datum: any) => (props.activeKey && datum.key !== props.activeKey ? 0.28 : 1) },
    animationAppear: { duration: 400 },
  };
});

function onPieClick(params: any) {
  const key = params?.datum?.key ?? params?.datum?.datum?.key;
  if (key) emit('drill', String(key), '');
}

/* ── ② 双周期升温折线 ──────────────────────────────────────── */
const lineSeries = computed(() => props.groups
  .filter((g) => g.series?.[0]?.points?.length)
  .map((g, i) => ({
    key: g.key,
    color: colorOf(g.key),
    opacity: props.activeKey && props.activeKey !== g.key ? 0.25 : 1,
    data: g.series[0].points.map((p) => ({ x: p.label, y: p.median_likes, yText: `${fmt(p.median_likes)} 赞` })),
  })));

const lineSpec = computed<Record<string, any> | null>(() => {
  if (!lineSeries.value.length) return null;
  return {
    type: 'common',
    data: lineSeries.value.map((s) => ({ id: s.key, values: s.data })),
    series: lineSeries.value.map((s, i) => ({
      type: 'line',
      id: s.key,
      dataIndex: i,
      xField: 'x',
      yField: 'y',
      style: { stroke: s.color, lineWidth: 2.2, opacity: s.opacity },
      point: { visible: true, style: { fill: s.color, size: 3, opacity: s.opacity } },
    })),
    axes: chartAxes(),
    legends: chartLegend(false),
    tooltip: { ...chartTooltip, content: [{ key: '点赞中位数', value: 'yText' }] },
  };
});

const sampleNote = computed(() => {
  const s = props.groups[0]?.series?.[0];
  if (!s) return '';
  const base = `窗口按采集观测时间分（非发布时间）；首个赛道近 7 天 ${s.observed.recent} 条 / 前 7 天 ${s.observed.previous} 条。`;
  return s.observed.previous > 0 ? base : `${base}前窗无样本时只画近 7 天真实点，不构造基线点。`;
});

/* ── ③ 二级细分横向柱状 ────────────────────────────────────── */
const subRows = computed(() => props.groups
  .flatMap((g) => g.sub_tracks.map((s) => ({ ...s, macro: g.key })))
  .filter((s) => s.work_count > 0)
  .sort((a, b) => b.median_likes - a.median_likes));

const barHeight = computed(() => Math.max(120, subRows.value.length * 34 + 32));

const barSpec = computed<Record<string, any> | null>(() => {
  const list = subRows.value;
  if (!list.length) return null;
  const values = list.map((s) => ({
    ...s,
    name: `${s.name} · ${s.macro}`,
    value: s.median_likes,
    creatorText: s.sample_creators?.join('、') || '—',
    medianText: `${fmt(s.median_likes)} 赞`,
    sampleText: `${s.work_count} 条（${s.share_pct}%）`,
  }));
  return {
    type: 'bar',
    direction: 'horizontal',
    data: [{ id: 'sub', values }],
    xField: 'value',
    yField: 'name',
    color: { type: 'ordinal', domain: list.map((s) => s.macro), range: [...new Set(list.map((s) => colorOf(s.macro)))] },
    style: {
      fill: (datum: any) => colorOf(datum.macro),
      cornerRadius: [0, 3, 3, 0],
      opacity: (datum: any) => (props.activeKey && datum.macro !== props.activeKey ? 0.28 : 1),
    },
    label: {
      visible: true,
      position: 'right',
      style: { fontSize: 10, fill: chartColors.axisText() },
      formatMethod: (v: any) => fmt(typeof v === 'object' ? v?.value : Number(v)),
    },
    axes: [
      {
        orient: 'left', type: 'band',
        label: { style: { fontSize: 10.5, fill: chartColors.axisText() } },
        grid: { visible: false }, domainLine: { visible: false }, tick: { visible: false },
      },
      {
        orient: 'bottom', type: 'linear',
        label: { style: { fontSize: 10, fill: chartColors.axisText() }, formatMethod: (v: any) => fmt(Number(v)) },
        grid: { visible: true, style: { stroke: chartColors.grid(), lineWidth: 1 } },
        domainLine: { visible: false }, tick: { visible: false },
      },
    ],
    legends: chartLegend(false),
    tooltip: {
      ...chartTooltip,
      content: [
        { key: '赛道', value: 'macro' },
        { key: '代表博主', value: 'creatorText' },
        { key: '点赞中位数', value: 'medianText' },
        { key: '样本', value: 'sampleText' },
      ],
    },
  };
});

function onBarClick(params: any) {
  const datum = params?.datum?.datum ?? params?.datum;
  const macro = datum?.macro;
  const name = datum?.name;
  if (macro) emit('drill', String(macro), String(name ?? ''));
}
</script>
