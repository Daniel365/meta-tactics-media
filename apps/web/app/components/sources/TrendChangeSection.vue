<template>
  <!-- insights 变化区（七点 P0-7）：与选题抽屉同源双窗聚合，这里放全量主题表 -->
  <section id="trend-change" class="grid scroll-mt-28 content-start gap-2.5 rounded-xl border border-border bg-card p-3.5" aria-label="这期变了什么">
    <header class="flex flex-wrap items-start justify-between gap-2">
      <div class="grid gap-0.5">
        <h3 class="text-[13.5px] font-semibold">这期变了什么？</h3>
        <p class="text-[11px] text-muted-foreground">
          近 {{ trend?.window_days ?? 7 }} 天 vs 前 {{ trend?.window_days ?? 7 }} 天 · 主题是你的采集关键词 · 只报条数差，不用百分比
        </p>
      </div>
      <div class="flex gap-1" role="group" aria-label="变化时间窗">
        <button
          v-for="opt in WINDOW_OPTIONS" :key="opt.value" type="button"
          class="rounded-full border px-2.5 py-1 text-[11.5px] transition-colors"
          :class="windowDays === opt.value ? 'border-foreground bg-foreground font-semibold text-background' : 'border-border bg-card text-muted-foreground hover:text-foreground'"
          @click="setWindow(opt.value)"
        >{{ opt.label }}</button>
      </div>
    </header>

    <div v-if="loading && !trend" class="h-40 animate-pulse rounded-xl bg-secondary/60" aria-busy="true" aria-label="正在算这期变化" />
    <p v-else-if="error" class="text-[12px] text-destructive" role="alert">
      {{ error }} <button type="button" class="underline" @click="load">重试</button>
    </p>
    <template v-else-if="trend">
      <p class="text-[13.5px] font-medium leading-relaxed">{{ trend.conclusion }}</p>
      <div class="flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
        <span>本期 <b>{{ trend.totals.current }}</b> 条（上期 {{ trend.totals.previous }} 条，{{ trend.totals.diff > 0 ? `+${trend.totals.diff}` : trend.totals.diff }}）</span>
        <span v-for="p in trend.totals.by_platform" :key="p.platform">{{ p.label }} {{ p.previous }} → <b>{{ p.current }}</b></span>
        <span>近 24 小时新增 <b>{{ trend.quality.fresh_24h }}</b> 条</span>
        <span>本期低粉爆款 <b>{{ trend.quality.low_fans_current }}</b> 条</span>
        <span>超千赞 <b>{{ trend.quality.likes_over_1000_current }}</b> 条</span>
        <span v-if="trend.quality.reads_over_1000_current">超千阅读 <b>{{ trend.quality.reads_over_1000_current }}</b> 条</span>
      </div>
      <p v-if="!trend.sample.sufficient" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ trend.sample.insufficient_reason }}</p>
      <TrendThemeTable :themes="trend.themes" :platforms="trend.platforms" @drill="(d) => emit('drill', d)" />
      <p class="text-[11px] leading-relaxed text-muted-foreground">
        {{ trend.basis }}发布时间覆盖 {{ Math.round(trend.sample.coverage * 100) }}%。
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
import TrendThemeTable from '~/components/sources/TrendThemeTable.vue';

const props = withDefaults(defineProps<{ workspaceId?: string }>(), { workspaceId: '' });
const emit = defineEmits<{ (e: 'drill', payload: any): void }>();
const api = useApi();
const WINDOW_OPTIONS = [
  { value: 7, label: '近 7 天' },
  { value: 3, label: '近 3 天' },
  { value: 14, label: '近 14 天' },
];
const windowDays = ref(7);
const trend = ref<any>(null);
const loading = ref(false);
const error = ref('');

const load = async () => {
  if (!props.workspaceId) return;
  loading.value = true;
  error.value = '';
  try {
    trend.value = await api.get(`/workspaces/${props.workspaceId}/sources/trend?window=${windowDays.value}`);
  } catch (e: any) {
    error.value = `变化没算出来：${e?.message ?? '未知错误'}，其余分析不受影响。`;
  } finally {
    loading.value = false;
  }
};
const setWindow = (v: number) => { windowDays.value = v; void load(); };
watch(() => props.workspaceId, () => { trend.value = null; void load(); }, { immediate: true });
</script>
