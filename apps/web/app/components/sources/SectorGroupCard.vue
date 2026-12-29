<template>
  <section
    class="grid content-start gap-2 rounded-xl border bg-card p-3.5 transition-colors"
    :class="active ? 'border-primary/60 ring-1 ring-primary/15' : 'border-border hover:border-ring/50'"
  >
    <header class="flex flex-wrap items-start justify-between gap-2">
      <div class="grid min-w-0 gap-1">
        <button type="button" class="flex items-baseline gap-1.5 text-left" @click="emit('drill', group.key, '')">
          <span class="font-mono text-[10.5px] text-muted-foreground">{{ index }}</span>
          <strong class="text-[13.5px] font-semibold leading-snug hover:underline">{{ group.label }}</strong>
        </button>
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">{{ group.audience }}</p>
      </div>
      <span
        class="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
        :class="change >= 0 ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground'"
      >{{ change >= 0 ? '✓' : '↓' }} {{ trend }}</span>
    </header>

    <div class="grid grid-cols-3 gap-2 rounded-lg border border-border/70 bg-secondary/25 px-2.5 py-2">
      <div class="grid gap-0.5">
        <span class="text-[10px] text-muted-foreground">大盘内容占比</span>
        <strong class="text-[12.5px] font-semibold tabular-nums">{{ group.share_pct }}%<span class="ml-1 text-[10.5px] font-normal text-muted-foreground">（{{ group.work_count }}条）</span></strong>
      </div>
      <div class="grid gap-0.5">
        <span class="text-[10px] text-muted-foreground">对标博主分布</span>
        <strong class="text-[12.5px] font-semibold tabular-nums">{{ group.creator_count }} 位<span class="ml-1 text-[10.5px] font-normal text-muted-foreground">（{{ group.creator_share_pct }}%）</span></strong>
      </div>
      <div class="grid gap-0.5">
        <span class="text-[10px] text-muted-foreground">双周期点赞中位变化</span>
        <strong class="text-[12.5px] font-semibold tabular-nums">
          {{ fmt(s.median.previous) }} → <span :class="change >= 0 ? 'text-primary' : 'text-muted-foreground'">{{ fmt(s.median.recent) }}</span>
        </strong>
      </div>
    </div>

    <p class="rounded-md bg-primary/[0.05] px-2.5 py-1.5 text-[11px] leading-relaxed text-foreground/85">
      💰 主流搞钱/变现路径：<span class="font-medium">{{ group.monetization }}</span>
    </p>

    <div class="flex items-center justify-between gap-2 pt-0.5">
      <span class="text-[11px] text-muted-foreground">包含 {{ group.sub_tracks.length }} 个二级细分方向（点击筛选博主）</span>
      <span class="text-[10.5px] text-muted-foreground">类内占比 · 代表博主</span>
    </div>

    <ul class="grid gap-1">
      <li v-for="sub in group.sub_tracks" :key="sub.name">
        <button
          type="button"
          class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-selected"
          :class="activeSub === sub.name && 'bg-selected'"
          @click="emit('drill', group.key, sub.name)"
        >
          <span class="grid min-w-0 gap-0.5">
            <strong class="truncate text-[12px] font-medium">{{ sub.name }}</strong>
            <span class="truncate text-[10.5px] text-muted-foreground">{{ sub.sample_creators.length ? sub.sample_creators.join('、') : '本周期暂无样本' }}</span>
          </span>
          <span class="grid shrink-0 justify-items-end gap-0.5">
            <span class="font-mono text-[11px] tabular-nums" :class="!sub.work_count && 'text-muted-foreground/60'">{{ sub.work_count }} 条</span>
            <span class="text-[10px] font-medium" :class="sub.work_count ? 'text-primary/80' : 'text-muted-foreground/60'">{{ sub.share_pct }}%</span>
          </span>
        </button>
      </li>
      <li v-if="!group.sub_tracks.length" class="px-1.5 py-2 text-[11px] text-muted-foreground">暂无二级细分样本。</li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import type { SectorGroup } from '~/composables/useBenchmark';
import { fmtStat } from '~/components/platform-content/types';

const props = defineProps<{ group: SectorGroup; index: string; active?: boolean; activeSub?: string }>();
const emit = defineEmits<{ drill: [group: string, sub: string] }>();

const s = computed(() => props.group.series?.[0] ?? {
  observed: { previous: 0, recent: 0 }, median: { previous: 0, recent: 0 }, change: 0, trend: '样本不足',
});
const change = computed(() => s.value.change ?? 0);
const trend = computed(() => s.value.trend ?? '样本不足');
const fmt = fmtStat;
</script>
