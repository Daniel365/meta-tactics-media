<template>
  <div class="grid gap-2.5 rounded-lg border border-primary/30 bg-primary/[0.03] p-3">
    <!-- 骨架：报告接口按需才发，点开先出结构占位 -->
    <div v-if="loading" class="grid gap-2" data-report-skeleton>
      <div class="h-3 w-40 animate-pulse rounded bg-secondary" />
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div v-for="n in 4" :key="n" class="grid gap-1 rounded-md border border-border/70 px-2 py-1.5">
          <div class="h-2 w-12 animate-pulse rounded bg-secondary" />
          <div class="h-3.5 w-10 animate-pulse rounded bg-secondary" />
        </div>
      </div>
      <div class="h-2.5 w-full animate-pulse rounded bg-secondary" />
      <div class="h-2.5 w-3/4 animate-pulse rounded bg-secondary" />
      <div class="h-8 w-full animate-pulse rounded-md bg-secondary/70" />
    </div>

    <template v-else-if="report">
      <header class="flex flex-wrap items-center justify-between gap-2">
        <div class="grid gap-0.5">
          <h4 class="text-[12.5px] font-semibold">对标报告 · {{ report.name }}</h4>
          <p class="text-[10.5px] text-muted-foreground">{{ report.baseline_note }}</p>
        </div>
        <div class="flex items-center gap-1">
          <span class="text-[10.5px] text-muted-foreground">报告深度</span>
          <button
            v-for="d in depths"
            :key="d.key"
            type="button"
            :class="cn('rounded-full px-2 py-0.5 text-[10.5px] transition-colors', depth === d.key ? 'bg-foreground text-background' : 'border border-border text-muted-foreground hover:text-foreground')"
            @click="depth = d.key"
          >{{ d.label }}</button>
        </div>
      </header>

      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div class="grid gap-0.5 rounded-md border border-border/70 px-2 py-1.5">
          <span class="text-[10px] text-muted-foreground">近 7 天采集到</span>
          <strong class="text-[13px] tabular-nums">{{ report.new_this_round }} 条</strong>
        </div>
        <div class="grid gap-0.5 rounded-md border border-border/70 px-2 py-1.5">
          <span class="text-[10px] text-muted-foreground">近 7 天点赞中位</span>
          <strong class="text-[13px] tabular-nums">{{ fmt(report.windows.recent.median_likes) }}</strong>
        </div>
        <div class="grid gap-0.5 rounded-md border border-border/70 px-2 py-1.5">
          <span class="text-[10px] text-muted-foreground">前 7 天点赞中位</span>
          <strong class="text-[13px] tabular-nums">{{ fmt(report.windows.previous.median_likes) }}</strong>
        </div>
        <div class="grid gap-0.5 rounded-md border border-primary/30 px-2 py-1.5">
          <span class="text-[10px] text-muted-foreground">两轮变化</span>
          <strong class="text-[13px] tabular-nums" :class="(report.change_pct ?? 0) >= 0 ? 'text-primary' : 'text-muted-foreground'">
            {{ report.change_pct === null ? '基线待建' : `${report.change_pct >= 0 ? '+' : ''}${report.change_pct}%` }}
          </strong>
        </div>
      </div>

      <section v-if="report.topic_terms?.length || report.time_buckets?.length" class="grid gap-1.5 sm:grid-cols-2">
        <div v-if="report.topic_terms?.length" class="grid content-start gap-1 rounded-md border border-border/70 bg-card px-2.5 py-2">
          <h5 class="text-[11.5px] font-semibold">选题词分布（已匹配作品真实标签）</h5>
          <p class="flex flex-wrap gap-1">
            <span v-for="t in report.topic_terms" :key="t.term" class="rounded bg-secondary px-1.5 py-0.5 text-[10.5px]">{{ t.term }} ×{{ t.count }}</span>
          </p>
        </div>
        <div v-if="report.time_buckets?.length" class="grid content-start gap-1 rounded-md border border-border/70 bg-card px-2.5 py-2">
          <h5 class="text-[11.5px] font-semibold">采集时段分布（非发布时间）</h5>
          <p class="text-[10.5px] text-muted-foreground">{{ report.time_buckets.map((b) => `${b.label} ${b.count} 条`).join(' · ') }}</p>
        </div>
      </section>

      <section v-if="report.reusable_angles?.length" class="grid gap-1.5">
        <h5 class="text-[11.5px] font-semibold">可复用角度（规则算自高赞原作）</h5>
        <ul class="grid gap-1">
          <li v-for="(r, i) in report.reusable_angles" :key="i" class="grid gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-2 text-[11px] leading-relaxed">
            <p>{{ r.angle }}<span class="text-muted-foreground">（{{ r.evidence }}）</span></p>
            <div v-if="bm" class="flex flex-wrap gap-1.5">
              <Button size="sm" class="h-7 px-2.5 text-[11px]" :disabled="handoffBusy.has(`writing-${i}`)" @click="handoff(i, 'writing')">
                {{ handoffBusy.has(`writing-${i}`) ? '建流水线中…' : r.handoff_thread_id ? '打开已建流水线' : '用这个角度新建流水线' }}
              </Button>
              <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px]" :disabled="handoffBusy.has(`repurpose-${i}`)" @click="handoff(i, 'repurpose')">
                {{ handoffBusy.has(`repurpose-${i}`) ? '带入中…' : r.repurpose_thread_id ? '打开一稿多吃' : '一稿多吃入口' }}
              </Button>
              <span class="self-center text-[10px] text-muted-foreground">带来源标记：对标拆解报告</span>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="report.snapshot_trend" class="grid gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-2" aria-label="账号快照趋势">
        <h5 class="text-[11.5px] font-semibold">粉丝 / 表现快照趋势（已埋点 {{ report.snapshot_trend.sample_days }} 天）</h5>
        <template v-if="report.snapshot_trend.trend_ready">
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            {{ report.snapshot_trend.first_day }} → {{ report.snapshot_trend.latest_day }}
            <template v-if="report.snapshot_trend.follower_delta !== null"> · 粉丝 {{ report.snapshot_trend.follower_delta >= 0 ? '+' : '' }}{{ fmt(report.snapshot_trend.follower_delta) }}</template>
            <template v-else> · 粉丝变化未取到（缺失不算 0）</template>
            <template v-if="report.snapshot_trend.delta !== null"> · 点赞中位 {{ report.snapshot_trend.delta >= 0 ? '+' : '' }}{{ fmt(report.snapshot_trend.delta) }}</template>
            <template v-if="report.snapshot_trend.gap_days"> · 中间缺 {{ report.snapshot_trend.gap_days }} 天，只连真实点</template>
          </p>
          <ul class="grid gap-0.5 text-[10.5px] text-muted-foreground">
            <li v-for="pt in report.snapshot_trend.points" :key="pt.day" class="flex flex-wrap justify-between gap-2">
              <span>{{ pt.day }}</span>
              <span class="tabular-nums">{{ pt.follower_count ? `${fmt(pt.follower_count)} 粉` : '粉丝未取到' }} · 已匹配 {{ pt.work_count }} 条 · 中位赞 {{ pt.median_likes ?? '未取到' }}</span>
            </li>
          </ul>
        </template>
        <p v-else class="text-[11px] leading-relaxed text-muted-foreground">
          {{ report.snapshot_trend.note }}当前已知样本：{{ latestPointText }}。
        </p>
      </section>

      <section class="grid gap-1.5">
        <h5 class="text-[11.5px] font-semibold">可验证的打法</h5>
        <div v-if="report.playbook.length" class="grid gap-1.5">
          <div v-for="(p, i) in shownPlaybook" :key="i" class="grid gap-1 rounded-md border border-border/70 bg-card px-2.5 py-2">
            <a :href="p.source_work.url || '#'" target="_blank" class="line-clamp-1 text-[11.5px] font-medium hover:underline">
              {{ p.source_work.title }} · {{ fmt(p.source_work.likes) }} 赞 ↗
            </a>
            <p class="text-[10.5px] leading-relaxed text-muted-foreground">结构：{{ p.formula }}</p>
            <p class="text-[10.5px] leading-relaxed text-foreground/85">可复用角度：{{ p.reusable_angle }}</p>
          </div>
        </div>
        <p v-else class="rounded-md border border-dashed border-border px-2.5 py-2 text-[10.5px] text-muted-foreground">
          暂无可回查原作的样本，等既有采集匹配到该账号作品后再来看打法（抖音暂不支持自动同步）。
        </p>
      </section>

      <section v-if="depth !== 'quick' && report.samples.length" class="grid gap-1">
        <h5 class="text-[11.5px] font-semibold">样本（{{ report.samples.length }}）</h5>
        <ul class="grid gap-1">
          <li v-for="(s, i) in report.samples" :key="i" class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
            <a :href="s.url || '#'" target="_blank" class="line-clamp-1 text-[10.5px] hover:underline">{{ s.title }}</a>
            <span class="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{{ fmt(s.likes) }} 赞</span>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import { fmtStat } from '~/components/platform-content/types';
import type { MonitorReport } from '~/composables/useBenchmark';

const props = defineProps<{ report: MonitorReport | null; loading: boolean; bm?: ReturnType<typeof useBenchmark> }>();
const depth = ref<'quick' | 'standard' | 'full'>('standard');
const depths = [
  { key: 'quick', label: '快速' },
  { key: 'standard', label: '标准' },
  { key: 'full', label: '完整' },
] as const;

const shownPlaybook = computed(() => (depth.value === 'full' ? props.report?.playbook ?? [] : (props.report?.playbook ?? []).slice(0, 2)));
const fmt = fmtStat;
const handoffBusy = reactive(new Set<string>());
const latestPointText = computed(() => {
  const pts = props.report?.snapshot_trend?.points ?? [];
  const pt = pts[pts.length - 1];
  if (!pt) return '暂无快照';
  return `${pt.day} ${pt.follower_count ? `${fmtStat(pt.follower_count)} 粉` : '粉丝未取到'}、已匹配 ${pt.work_count} 条、中位赞 ${pt.median_likes ?? '未取到'}`;
});
const handoff = async (angle_index: number, target: 'writing' | 'repurpose') => {
  if (!props.bm || !props.report) return;
  const key = `${target}-${angle_index}`;
  handoffBusy.add(key);
  try {
    const res = await props.bm.toPipeline(props.report.monitor_id, angle_index, target);
    if (res?.href) await navigateTo(res.href);
  } catch (e: any) {
    notify(e?.message ?? '进流水线失败');
  } finally {
    handoffBusy.delete(key);
  }
};
</script>
