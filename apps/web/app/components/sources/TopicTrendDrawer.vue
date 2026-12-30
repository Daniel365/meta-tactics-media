<template>
  <!--
    选题抽屉五层行动简报（七点 P0-7 §7.4）：只答「今天写什么」。
    数据与 insights 变化区同源（GET sources/trend 双窗聚合），
    旧飙升卡的估算环比/升温曲线已下线，不在此出现。
  -->
  <div class="grid gap-4" data-topic-trend-drawer>
    <!-- 时间窗三档 -->
    <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="变化时间窗">
      <button
        v-for="opt in WINDOW_OPTIONS" :key="opt.value" type="button"
        class="rounded-full border px-3 py-1.5 text-[12.5px] transition-colors"
        :class="windowDays === opt.value ? 'border-foreground bg-foreground font-semibold text-background' : 'border-border bg-card text-muted-foreground hover:text-foreground'"
        @click="setWindow(opt.value)"
      >{{ opt.label }}</button>
      <button type="button" class="ml-auto text-[11.5px] text-muted-foreground hover:text-foreground" :disabled="loading" @click="load">
        {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <div v-if="loading && !trend" class="grid gap-2.5" aria-busy="true" aria-label="正在算这期变化">
      <div class="h-16 animate-pulse rounded-xl bg-secondary/60" />
      <div class="grid grid-cols-3 gap-2.5"><div v-for="i in 3" :key="i" class="h-24 animate-pulse rounded-xl bg-secondary/60" /></div>
      <div class="h-40 animate-pulse rounded-xl bg-secondary/60" />
    </div>
    <p v-else-if="error" class="rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-[12.5px] text-destructive" role="alert">
      {{ error }} <button type="button" class="underline" @click="load">重试</button>
    </p>

    <template v-else-if="trend">
      <!-- ① 一句话结论 -->
      <section class="rounded-xl border border-primary/25 bg-primary/[0.04] px-4 py-3.5" aria-label="一句话结论">
        <p class="text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">今天先写什么</p>
        <p class="mt-1 text-[15px] font-semibold leading-relaxed">{{ trend.conclusion }}</p>
        <p v-if="!trend.sample.sufficient" class="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{{ trend.sample.insufficient_reason }}</p>
      </section>

      <!-- ② 变化卡 ×3 -->
      <section class="grid gap-2.5 sm:grid-cols-3" aria-label="变化卡">
        <button
          v-for="card in trend.change_cards" :key="card.kind" type="button"
          class="grid content-start gap-1 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:border-primary/40"
          @click="emit('drill', card.drill ?? {})"
        >
          <span class="text-[11px] font-semibold text-muted-foreground">{{ card.title }}</span>
          <span v-if="card.evidence_value != null" class="flex items-baseline gap-1.5">
            <strong class="text-[20px] leading-none">{{ card.evidence_value }}</strong>
            <small class="text-[11px] text-muted-foreground">{{ card.evidence_label }}</small>
          </span>
          <span class="text-[12px] leading-relaxed text-muted-foreground">{{ card.text }}</span>
        </button>
      </section>

      <!-- ③ 主题涨跌小表 Top5 -->
      <section class="grid gap-2" aria-label="主题涨跌">
        <div class="flex items-baseline justify-between gap-2">
          <h3 class="text-[14px] font-semibold">哪个主题在变多、哪个在变少</h3>
          <span class="text-[11px] text-muted-foreground">近 {{ trend.window_days }} 天 vs 前 {{ trend.window_days }} 天 · 条数</span>
        </div>
        <TrendThemeTable :themes="trend.themes" :platforms="trend.platforms" :limit="5" @drill="(d) => emit('drill', d)" />
        <p v-if="trend.themes.length > 5" class="text-[11px] text-muted-foreground">
          只显示变化最大的 5 个主题，全部 {{ trend.themes.length }} 个在热点分析的变化区。
        </p>
      </section>

      <!-- ④ 可直接写的选题建议 ×3 + 今日推荐原作（并入建议区，保留 reason 与写稿出口） -->
      <section class="grid gap-2.5" aria-label="可直接写的选题建议">
        <h3 class="text-[14px] font-semibold">可直接写的选题</h3>
        <ol v-if="trend.suggestions.length" class="grid gap-2.5">
          <li v-for="(s, i) in trend.suggestions" :key="s.keyword" class="grid gap-1.5 rounded-xl border border-border bg-card p-3.5">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <strong class="min-w-0 flex-1 text-[14px] leading-snug"><span class="mr-1.5 text-primary">{{ i + 1 }}</span>{{ s.title }}</strong>
              <Button size="sm" @click="emit('write', s.title)">按此写稿</Button>
            </div>
            <p class="text-[12px] leading-relaxed text-muted-foreground">为什么：{{ s.why }}</p>
            <p v-if="s.reference" class="text-[12px] leading-relaxed text-muted-foreground">
              参考原作：
              <a v-if="s.reference.url" :href="s.reference.url" target="_blank" rel="noreferrer" class="font-medium text-foreground hover:underline">{{ s.reference.title }}</a>
              <span v-else class="font-medium text-foreground">{{ s.reference.title }}</span>
              <span> · {{ s.reference.platform_label }}<template v-if="s.reference.native_value != null"> · {{ s.reference.native_label }} {{ fmtStat(s.reference.native_value) }}</template><template v-if="s.reference.low_fans"> · 低粉爆款</template></span>
            </p>
          </li>
        </ol>
        <p v-else class="rounded-xl border border-dashed border-border px-3 py-3 text-[12px] leading-relaxed text-muted-foreground">
          这期还没有能直接写的建议，先按规则采一批再回来。
        </p>

        <div class="grid gap-2 pt-1">
          <div class="grid gap-0.5">
            <h4 class="text-[13px] font-semibold">参考原作推荐</h4>
            <p class="text-[11.5px] leading-relaxed text-muted-foreground">打开抽屉时按本工作台素材实时挑的，挑一条就能直接写稿。</p>
            <p v-if="knowledgeNote" class="text-[11.5px] leading-relaxed text-primary">{{ knowledgeNote }}</p>
          </div>
          <div v-if="topicsLoading && !topics.length" aria-busy="true" aria-label="正在加载参考原作推荐">
            <SkeletonRows :count="3" />
          </div>
          <ol v-else-if="displayTopics.length" class="grid gap-2.5">
            <li v-for="(t, i) in displayTopics" :key="t.id">
              <!-- 整卡点击弹详情；写稿走显式按钮（stop 不误触详情） -->
              <ContentCard :item="t" layout="horizontal" @open="openTopicPreview(i)">
                <template #badges>
                  <span class="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium leading-[14px] text-foreground/80">推荐 {{ i + 1 }}</span>
                </template>
                <template #actions>
                  <Button size="sm" @click.stop="emit('write', t.title)">按此选题写稿</Button>
                </template>
                <template #footer>
                  <p class="text-[11.5px] leading-relaxed text-muted">{{ t.reason }}</p>
                  <p v-if="t.knowledge_hits?.length" class="mt-1 text-[11.5px] leading-relaxed text-primary">
                    引用你的资料：{{ t.knowledge_hits.map((h: any) => `《${h.title}》（置信度 ${h.confidence}）`).join('、') }}
                  </p>
                </template>
              </ContentCard>
            </li>
          </ol>
          <p v-else class="text-[12px] text-muted-foreground">暂无参考原作，先采一批素材。</p>
        </div>
      </section>

      <!-- ⑤ 证据下钻 + 口径 -->
      <footer class="grid gap-1.5 border-t border-border pt-3">
        <button type="button" class="justify-self-start text-[12.5px] font-medium text-primary hover:underline" @click="navigateTo('/insights#trend-change')">
          看完整变化分析 →
        </button>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          {{ trend.basis }}本期 {{ trend.sample.current_total }} 条、上期 {{ trend.sample.previous_total }} 条，
          发布时间覆盖 {{ Math.round(trend.sample.coverage * 100) }}%。
        </p>
      </footer>
    </template>

    <!-- 参考原作详情：盖在抽屉之上，关闭只关详情、抽屉状态保留 -->
    <MediaPreview
      v-model:open="topicPreviewOpen"
      v-model:index="topicPreviewIndex"
      :items="topicPreviewItems"
      :workspace-id="workspaceId"
    />
  </div>
</template>

<script setup lang="ts">
import ContentCard from '~/components/platform-content/ContentCard.vue';
import { fmtStat } from '~/components/platform-content/types';
import TrendThemeTable from '~/components/sources/TrendThemeTable.vue';

const props = withDefaults(defineProps<{
  workspaceId?: string;
  open?: boolean;
  topics?: any[];
  topicsLoading?: boolean;
}>(), { workspaceId: '', open: false, topics: () => [], topicsLoading: false });
const emit = defineEmits<{
  (e: 'write', title: string): void;
  (e: 'drill', payload: any): void;
}>();

/** 参考原作点击弹详情：topics 是 sources 行，打标走 source 详情解析 */
const topicPreviewOpen = ref(false);
const topicPreviewIndex = ref(0);
const topicPreviewItems = ref<any[]>([]);
const openTopicPreview = (idx: number) => {
  topicPreviewItems.value = displayTopics.value.map((it) => ({ ...it, __preview_kind: 'source' }));
  topicPreviewIndex.value = Math.min(Math.max(idx, 0), Math.max(topicPreviewItems.value.length - 1, 0));
  topicPreviewOpen.value = true;
};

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

const crossTopics = ref<any[] | null>(null);
const knowledgeNote = ref('');
const displayTopics = computed(() => crossTopics.value ?? props.topics);
const loadCross = async () => {
  if (!props.workspaceId) return;
  try {
    const out: any = await api.get(`/knowledge/index/topic-cross?workspace_id=${encodeURIComponent(props.workspaceId)}`);
    if (Array.isArray(out?.topics) && out.topics.length) crossTopics.value = out.topics;
    knowledgeNote.value = out?.knowledge?.note ?? '';
  } catch { /* 交叉失败保持原推荐，不假装 */ }
};
const load = async () => {
  if (!props.workspaceId) return;
  loading.value = true;
  error.value = '';
  try {
    trend.value = await api.get(`/workspaces/${props.workspaceId}/sources/trend?window=${windowDays.value}`);
  } catch (e: any) {
    error.value = `变化没算出来：${e?.message ?? '未知错误'}`;
  } finally {
    loading.value = false;
  }
};
const setWindow = (v: number) => { windowDays.value = v; void load(); };
// 打开抽屉才拉，关着不白跑；换工作台后旧结论作废
watch(() => props.open, (open) => { if (open) { void load(); void loadCross(); } });
watch(() => props.workspaceId, () => { trend.value = null; crossTopics.value = null; if (props.open) { void load(); void loadCross(); } });
</script>
