<template>
  <div class="grid gap-2.5 rounded-lg border border-primary/30 bg-primary/[0.03] p-3">
    <div v-if="loading" class="grid gap-2" data-report-skeleton>
      <div class="h-3 w-40 animate-pulse rounded bg-secondary" />
      <div class="h-8 w-full animate-pulse rounded-md bg-secondary/70" />
    </div>
    <template v-else-if="report">
      <header class="grid gap-0.5">
        <h4 class="text-[12.5px] font-semibold">博主拆解 · {{ report.name }}</h4>
        <p class="text-[12px] leading-relaxed">{{ report.conclusion.text }}</p>
        <p class="text-[10.5px] text-muted-foreground">证据：{{ report.conclusion.evidence.join(' · ') }}</p>
      </header>
      <section v-if="report.reusable_angles.length" class="grid gap-1.5">
        <h5 class="text-[11.5px] font-semibold">可复用角度（规则生成）</h5>
        <ul class="grid gap-1">
          <li v-for="r in report.reusable_angles" :key="r.source_work_key" class="grid gap-1 rounded-md border border-border/70 bg-card px-2.5 py-2 text-[11px] leading-relaxed">
            <p>{{ r.angle }}<span class="text-muted-foreground">（{{ r.evidence }}）</span></p>
            <div v-if="bm" class="flex flex-wrap gap-1.5">
              <Button size="sm" class="h-7 px-2.5 text-[11px]" :disabled="handoffBusy.has(`w-${r.source_work_key}`)" @click="handoff(r.source_work_key, 'writing')">
                {{ handoffBusy.has(`w-${r.source_work_key}`) ? '建流水线中…' : r.handoff_thread_id ? '打开已建流水线' : '用这个角度新建流水线' }}
              </Button>
              <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px]" :disabled="handoffBusy.has(`r-${r.source_work_key}`)" @click="handoff(r.source_work_key, 'repurpose')">
                {{ handoffBusy.has(`r-${r.source_work_key}`) ? '带入中…' : r.repurpose_thread_id ? '打开一稿多吃' : '一稿多吃' }}
              </Button>
            </div>
          </li>
        </ul>
      </section>
      <p v-else class="rounded-md border border-dashed border-border px-2.5 py-2 text-[10.5px] text-muted-foreground">
        暂无可拆原作，等既有采集匹配到该博主作品后再来。
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { MonitorReport } from '~/composables/useBenchmark';

const props = defineProps<{ report: MonitorReport | null; loading: boolean; bm?: ReturnType<typeof useBenchmark> }>();
const handoffBusy = reactive(new Set<string>());
const handoff = async (source_work_key: string, target: 'writing' | 'repurpose') => {
  if (!props.bm || !props.report) return;
  const key = `${target === 'writing' ? 'w' : 'r'}-${source_work_key}`;
  handoffBusy.add(key);
  try {
    const res = await props.bm.toPipeline(props.report.monitor_id, source_work_key, target);
    if (res?.href) await navigateTo(res.href);
  } catch (e: any) {
    notify(e?.message ?? '进流水线失败');
  } finally {
    handoffBusy.delete(key);
  }
};
</script>
