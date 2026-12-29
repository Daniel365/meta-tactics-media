<template>
  <section class="grid content-start gap-2 rounded-xl border border-border bg-card p-3.5" aria-label="自己池子快照趋势">
    <header class="flex flex-wrap items-start justify-between gap-2">
      <div class="grid gap-0.5">
        <h3 class="text-[13.5px] font-semibold">自己池子这几天怎么变？</h3>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          每日快照真实计数（自己已入库池子，非全网、非官方热榜）。有几天画几天，缺日不补造。
        </p>
      </div>
      <span v-if="snap" class="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">
        已埋点 {{ snap.pool_days }} 天
      </span>
    </header>

    <div v-if="loading && !snap" class="grid gap-2" aria-busy="true">
      <div class="h-24 animate-pulse rounded-lg bg-secondary/60" />
      <div class="h-3 w-2/3 animate-pulse rounded bg-secondary" />
    </div>

    <template v-else-if="snap">
      <!-- 样本不足：只报当前真实值，不画假线 -->
      <div v-if="!snap.trend.trend_ready" class="grid gap-1.5 rounded-lg border border-dashed border-border px-3 py-2.5">
        <p class="text-[12px]">
          <template v-if="snap.latest">
            最新快照（{{ snap.latest.day }}）：池子共 <b class="tabular-nums">{{ snap.latest.total }}</b> 条
            <template v-if="platformText"> · {{ platformText }}</template>
            · 低粉爆款 {{ snap.latest.low_fans_count ?? 0 }} 条
          </template>
          <template v-else>还没有快照，明天起每天自动埋点。</template>
        </p>
        <p class="text-[11px] leading-relaxed text-muted-foreground">{{ snap.trend.note }}</p>
      </div>

      <!-- 真趋势线：只连真实快照点 -->
      <template v-else>
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px]">
          <span>{{ snap.trend.first_day }} → {{ snap.trend.latest_day }}</span>
          <span>池子 <b class="tabular-nums">{{ firstTotal }}</b> → <b class="tabular-nums">{{ latestTotal }}</b> 条</span>
          <strong class="tabular-nums" :class="(snap.trend.delta ?? 0) >= 0 ? 'text-primary' : 'text-muted-foreground'">
            {{ (snap.trend.delta ?? 0) >= 0 ? '+' : '' }}{{ snap.trend.delta }} 条
          </strong>
          <span v-if="snap.trend.gap_days" class="text-[11px] text-muted-foreground">中间缺 {{ snap.trend.gap_days }} 天快照，线只连真实点</span>
        </div>
        <svg :viewBox="`0 0 ${W} ${H}`" class="h-28 w-full" role="img" :aria-label="`池子总量 ${snap.trend.sample_days} 天趋势`">
          <polyline :points="linePoints" fill="none" stroke="currentColor" stroke-width="2" class="text-primary" stroke-linejoin="round" stroke-linecap="round" />
          <g v-for="p in dots" :key="p.day">
            <circle :cx="p.x" :cy="p.y" r="3.5" class="fill-primary" />
            <text :x="p.x" :y="H - 4" text-anchor="middle" class="fill-muted-foreground" font-size="9">{{ p.day.slice(5) }}</text>
            <text :x="p.x" :y="Math.max(10, p.y - 8)" text-anchor="middle" class="fill-foreground" font-size="10">{{ p.total }}</text>
          </g>
        </svg>
        <ul class="grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-2">
          <li v-for="p in snap.trend.points" :key="p.day" class="flex flex-wrap justify-between gap-2 border-t border-border/60 pt-1">
            <span>{{ p.day }}</span>
            <span class="tabular-nums">共 {{ p.total }} 条 · 低粉 {{ p.low_fans_count ?? 0 }} 条<template v-if="platformOf(p)"> · {{ platformOf(p) }}</template></span>
          </li>
        </ul>
      </template>

      <p class="text-[11px] leading-relaxed text-muted-foreground">
        素材指标快照已埋点 {{ snap.metric_days }} 天<template v-if="snap.metric_trend.trend_ready && latestMetric">
          · 最新一天点赞中位 {{ latestMetric.median_likes ?? '未取到' }}（覆盖 {{ latestMetric.likes_coverage }}/{{ latestMetric.source_count }} 条，缺失不算 0）
        </template><template v-else>，指标涨跌要等同一批素材积累多日快照，不用发布时间冒充。</template>
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
import type { SnapshotSummary, SnapshotTrendPoint } from '~/composables/useBenchmark';

const props = defineProps<{ snap: SnapshotSummary | null; loading: boolean }>();

const W = 640;
const H = 120;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
const platformOf = (p: SnapshotTrendPoint) =>
  Object.entries(p.by_platform ?? {}).map(([k, v]) => `${platformLabel(k)} ${v}`).join(' · ');
const platformText = computed(() => (props.snap?.latest ? platformOf(props.snap.latest) : ''));
const firstTotal = computed(() => props.snap?.trend.points[0]?.total ?? 0);
const latestTotal = computed(() => props.snap?.trend.points[props.snap.trend.points.length - 1]?.total ?? 0);
const latestMetric = computed(() => {
  const pts = props.snap?.metric_trend.points ?? [];
  return pts[pts.length - 1] ?? null;
});
const dots = computed(() => {
  const pts = props.snap?.trend.points ?? [];
  if (pts.length < 2) return [];
  const totals = pts.map((p) => p.total ?? 0);
  const min = Math.min(...totals);
  const max = Math.max(...totals);
  const span = Math.max(1, max - min);
  const padX = 36;
  const top = 18;
  const bottom = H - 22;
  return pts.map((p, i) => ({
    day: p.day,
    total: p.total ?? 0,
    x: padX + (i / (pts.length - 1)) * (W - padX * 2),
    y: bottom - (((p.total ?? 0) - min) / span) * (bottom - top),
  }));
});
const linePoints = computed(() => dots.value.map((d) => `${d.x},${d.y}`).join(' '));
</script>
