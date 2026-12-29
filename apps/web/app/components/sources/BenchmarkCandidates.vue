<template>
  <section class="grid gap-2 rounded-xl border border-border bg-card p-3.5" aria-label="系统推荐对标候选">
    <header class="flex flex-wrap items-start justify-between gap-2">
      <div class="grid gap-0.5">
        <h3 class="text-[13.5px] font-semibold">系统推荐 · 值得对标的作者（{{ bm.candidates.value.length }} 位）</h3>
        <p class="text-[11px] leading-relaxed text-muted-foreground">
          从你已采集的选题作者里聚合，按低粉爆款 / 同赛道高产出 / 跨平台同名 / 黑马雷达四类理由推荐，理由带门槛数字。确认才加入监控，忽略后不再推荐；粉丝或点赞没取到的不假零、不参与判定。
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
    <ul v-else class="grid gap-1.5 lg:grid-cols-2">
      <li v-for="c in bm.candidates.value" :key="c.id" class="grid content-start gap-1.5 rounded-lg border border-border/70 p-2.5">
        <div class="flex items-start gap-2.5">
          <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-selected text-[13px] font-semibold text-muted-foreground">
            <img v-if="c.avatar_url" :src="c.avatar_url" :alt="c.name" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
            <template v-else>{{ c.name.slice(0, 1) }}</template>
          </span>
          <div class="grid min-w-0 flex-1 gap-0.5">
            <strong class="truncate text-[12.5px] font-semibold">{{ c.name }}</strong>
            <p class="text-[10.5px] text-muted-foreground">
              {{ platformLabel(c.platform) }} · 已采 {{ c.work_count }} 条（近 30 天 {{ c.recent_30d_count }} 条）
              <template v-if="c.follower_count"> · {{ fmt(c.follower_count) }} 粉</template><template v-else> · 粉丝未取到</template>
              <template v-if="c.best_likes !== null"> · 最高赞 {{ fmt(c.best_likes) }}</template>
              <template v-if="c.median_likes !== null"> · 中位赞 {{ fmt(c.median_likes) }}</template>
            </p>
          </div>
        </div>
        <ul class="grid gap-0.5">
          <li v-for="r in c.reasons" :key="r" class="text-[11px] leading-relaxed text-foreground/85">· {{ r }}</li>
        </ul>
        <a v-if="c.sample_url" :href="c.sample_url" target="_blank" class="line-clamp-1 text-[11px] text-muted-foreground hover:underline">代表作：{{ c.sample_title }} ↗</a>
        <div class="flex flex-wrap items-center gap-1.5">
          <Button size="sm" class="h-7 px-2.5 text-[11px]" :disabled="busy.has(c.id)" @click="accept(c)">
            {{ busy.has(c.id) ? '加入中…' : '加入监控' }}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 px-2.5 text-[11px] text-muted-foreground" :disabled="busy.has(c.id)" @click="ignore(c)">忽略</Button>
          <span v-if="c.platform === 'wechat'" class="text-[10px] text-muted-foreground">公众号只手动添加，不自动监控</span>
          <span v-else-if="c.platform === 'douyin'" class="text-[10px] text-muted-foreground">抖音暂不支持自动同步新作</span>
          <span v-else class="text-[10px] text-muted-foreground">小红书每天自动同步 1 次</span>
        </div>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { fmtStat } from '~/components/platform-content/types';
import type { BenchmarkCandidate } from '~/composables/useBenchmark';

const props = defineProps<{ bm: ReturnType<typeof useBenchmark> }>();
const busy = reactive(new Set<string>());
const fmt = fmtStat;
const platformLabel = (p: string) => ({ douyin: '抖音', xiaohongshu: '小红书', wechat: '公众号' } as Record<string, string>)[p] ?? p;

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
