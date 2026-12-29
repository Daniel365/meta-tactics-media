<template>
  <section class="grid gap-2 rounded-xl border border-border bg-card p-3.5" aria-label="系统推荐对标候选">
    <header class="flex flex-wrap items-start justify-between gap-2">
      <div class="grid gap-0.5">
        <h3 class="text-[13.5px] font-semibold">系统推荐 · 值得对标的作者（{{ bm.candidates.value.length }} 位）</h3>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          从你已采集的选题作者里聚合，按低粉爆款 / 同赛道高产出 / 跨平台同名 / 黑马雷达四类理由推荐，理由带门槛数字。确认才加入监控，忽略后不再推荐；粉丝或点赞没取到的显示「—」、不假零。
        </p>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          点表头可按粉丝数 / 中位表现（平台口径）/ 最高表现 / 已采作品 / 低粉爆款排序（降序 → 升序 → 回推荐序），缺失值始终沉底。加入监控后与 02 监控博主同字段同数字。当前：<span class="font-medium text-foreground">{{ sortLabel }}</span>
        </p>
      </div>
      <Button size="sm" variant="ghost" :disabled="bm.candidatesLoading.value" @click="bm.loadCandidates()">
        {{ bm.candidatesLoading.value ? '提取中…' : '重新提取' }}
      </Button>
    </header>

    <div v-if="bm.candidatesLoading.value && !bm.candidates.value.length" class="grid gap-1.5" aria-busy="true">
      <div v-for="n in 3" :key="n" class="h-14 animate-pulse rounded-lg bg-secondary/60" />
    </div>
    <p v-else-if="!bm.candidates.value.length" class="rounded-md border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
      暂时没有达到推荐门槛的作者。先多采一批选题，或去下方赛道博主里挑、自己粘贴添加。
    </p>
    <Table v-else class="rounded-lg border border-border/70" table-class="min-w-[1210px] table-fixed">
      <TableCaption class="sr-only">系统推荐对标候选，可按粉丝数、中位点赞、最高点赞、已采作品、低粉爆款排序</TableCaption>
      <colgroup>
        <col class="w-[190px]" /><col class="w-[320px]" /><col class="w-[80px]" /><col class="w-[115px]" />
        <col class="w-[105px]" /><col class="w-[95px]" /><col class="w-[85px]" /><col class="w-[220px]" />
      </colgroup>
      <TableHeader>
        <TableRow class="bg-secondary/40 hover:bg-secondary/40">
          <TableHead
            v-for="col in columns"
            :key="col.label"
            :class="col.numeric ? 'text-right' : ''"
            :aria-sort="col.key ? ariaSort(col.key) : undefined"
            :title="col.title"
          >
            <button
              v-if="col.key"
              type="button"
              class="inline-flex items-center gap-1 rounded px-0.5 py-0.5 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              :class="sort.key === col.key ? 'font-semibold text-foreground' : ''"
              :aria-label="`按${col.label}排序，当前${sort.key === col.key ? (sort.dir === 'desc' ? '降序，再点切升序' : '升序，再点回推荐序') : '未排序，点击降序'}`"
              @click="toggleSort(col.key)"
            >
              {{ col.label }}
              <ArrowDown v-if="sort.key === col.key && sort.dir === 'desc'" class="h-3 w-3" aria-hidden="true" />
              <ArrowUp v-else-if="sort.key === col.key" class="h-3 w-3" aria-hidden="true" />
              <ArrowUpDown v-else class="h-3 w-3 opacity-50" aria-hidden="true" />
            </button>
            <template v-else>{{ col.label }}</template>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="c in sorted" :key="c.id">
          <TableCell>
            <div class="flex items-start gap-2.5">
              <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-selected text-[13px] font-semibold text-muted-foreground">
                <img v-if="c.avatar_url" :src="c.avatar_url" :alt="c.name" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
                <template v-else>{{ c.name.slice(0, 1) }}</template>
              </span>
              <div class="grid min-w-0 gap-0.5">
                <a v-if="c.profile_url" :href="c.profile_url" target="_blank" rel="noopener noreferrer" class="max-w-[180px] truncate text-[13px] font-semibold hover:underline" :title="`${c.name} · 查看主页`">{{ c.name }}</a>
                <strong v-else class="max-w-[180px] truncate text-[13px] font-semibold" :title="c.name">{{ c.name }}</strong>
                <span class="text-[10.5px] text-muted-foreground">{{ platformLabel(c.platform) }}</span>
                <span class="text-[10px] leading-snug text-muted-foreground">{{ syncNote(c.platform) }}</span>
              </div>
            </div>
          </TableCell>
          <TableCell>
            <ul class="grid gap-0.5">
              <li v-for="r in c.reasons" :key="r" class="text-[11.5px] leading-relaxed text-foreground/85">· {{ r }}</li>
            </ul>
            <a v-if="c.sample_url" :href="c.sample_url" target="_blank" class="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground hover:underline">代表作：{{ c.sample_title }} ↗</a>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            <span v-if="c.follower_count" class="font-medium">{{ fmt(c.follower_count) }}</span>
            <span v-else class="text-muted-foreground" title="粉丝未取到">—</span>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            <span v-if="(c.median_performance ?? c.median_likes) !== null" class="font-medium">{{ fmt(c.median_performance ?? c.median_likes) }}</span>
            <span v-else class="text-muted-foreground" :title="`${c.metric_label ?? '点赞'}未取到`">—</span>
            <span class="block text-[10px] text-muted-foreground">{{ c.metric_label ?? '点赞' }}中位</span>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            <span v-if="(c.best_performance ?? c.best_likes) !== null">{{ fmt(c.best_performance ?? c.best_likes) }}</span>
            <span v-else class="text-muted-foreground" :title="`${c.metric_label ?? '点赞'}未取到`">—</span>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            <span class="font-medium">{{ c.work_count }} 条</span>
            <span class="block text-[10.5px] text-muted-foreground">近 30 天 {{ c.recent_30d_count }} 条</span>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            <span :class="c.low_fans_hits ? 'font-medium text-primary' : 'text-muted-foreground'">{{ c.low_fans_hits }} 条</span>
          </TableCell>
          <TableCell>
            <div class="flex flex-nowrap items-center gap-1.5">
              <a
                v-if="c.profile_url"
                :href="c.profile_url"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2.5 text-[11px] font-medium transition-colors hover:border-primary hover:text-primary"
                :aria-label="`查看 ${c.name} 的主页（新标签打开）`"
              >查看主页 ↗</a>
              <span
                v-else
                class="inline-flex h-7 shrink-0 cursor-not-allowed items-center rounded-md border border-border/60 px-2.5 text-[11px] text-muted-foreground/60"
                :title="profileNote(c.platform)"
                aria-disabled="true"
              >查看主页</span>
              <Button size="sm" class="h-7 shrink-0 px-2.5 text-[11px]" :disabled="busy.has(c.id)" @click="accept(c)">
                {{ busy.has(c.id) ? '加入中…' : '加入监控' }}
              </Button>
              <Button size="sm" variant="ghost" class="h-7 shrink-0 px-2.5 text-[11px] text-muted-foreground" :disabled="busy.has(c.id)" @click="ignore(c)">忽略</Button>
            </div>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </section>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-vue-next';
import { fmtStat } from '~/components/platform-content/types';
import type { BenchmarkCandidate } from '~/composables/useBenchmark';
import {
  CANDIDATE_SORT_LABELS,
  nextCandidateSort,
  sortCandidates,
  type CandidateSortKey,
  type CandidateSortState,
} from '~/components/sources/candidateSort';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark> }>();
const busy = reactive(new Set<string>());
const fmt = fmtStat;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;
/** 无主页链接时的置灰说明：不拿代表作冒充主页 */
const profileNote = (p: string) =>
  p === 'wechat' ? '公众号没有公开主页链接，可点代表作看原文' : '未取到主页标识（只有抖音号/昵称），暂时打不开主页';
const syncNote = (p: string) =>
  p === 'wechat' ? '公众号只手动添加，不自动监控' : p === 'douyin' ? '抖音暂不支持自动同步新作' : '小红书每天自动同步 1 次';

/** 表格列：数值列都可排序，表头写清口径（中位/最高点赞均按已采作品计） */
const columns: Array<{ key: CandidateSortKey | null; label: string; numeric?: boolean; title?: string }> = [
  { key: null, label: '博主' },
  { key: null, label: '推荐理由' },
  { key: 'follower_count', label: '粉丝数', numeric: true, title: '已采集数据里的作者粉丝数，未取到显示 — 并沉底' },
  { key: 'median_likes', label: '中位表现（平台口径）', numeric: true, title: '公众号阅读、其余点赞的中位数，未取到显示 — 并沉底' },
  { key: 'best_likes', label: '最高表现（平台口径）', numeric: true, title: '已采作品单条最高原生指标，未取到显示 — 并沉底' },
  { key: 'work_count', label: '已采作品', numeric: true, title: '本工作台已采集到的该作者作品数' },
  { key: 'low_fans_hits', label: '低粉爆款', numeric: true, title: '命中低粉判定（粉丝≤门槛、单条原生指标≥门槛、指标/粉≥1）的已采作品数' },
  { key: null, label: '操作' },
];

/** 默认系统推荐序（后端顺序）；点表头 降序→升序→回推荐序，缺失沉底 */
const sort = ref<CandidateSortState>({ key: null, dir: 'desc' });
const sorted = computed(() => sortCandidates(props.bm.candidates.value, sort.value));
const sortLabel = computed(() =>
  sort.value.key ? `${CANDIDATE_SORT_LABELS[sort.value.key]}${sort.value.dir === 'desc' ? '降序' : '升序'}` : '系统推荐序',
);
const toggleSort = (key: CandidateSortKey) => { sort.value = nextCandidateSort(sort.value, key); };
const ariaSort = (key: CandidateSortKey) =>
  sort.value.key === key ? (sort.value.dir === 'desc' ? 'descending' : 'ascending') : 'none';

const accept = async (c: BenchmarkCandidate) => {
  busy.add(c.id);
  try { await props.bm.acceptCandidate(c); }
  catch (e: any) { notify(e?.message ?? '加入监控失败'); }
  finally { busy.delete(c.id); }
};
const ignore = async (c: BenchmarkCandidate) => {
  busy.add(c.id);
  try { await props.bm.ignoreCandidate(c); }
  catch (e: any) { notify(e?.message ?? '忽略失败'); }
  finally { busy.delete(c.id); }
};

onMounted(() => { void props.bm.loadCandidates(); });
</script>
