<template>
  <article class="grid content-start gap-2 rounded-xl border border-border bg-card p-3 transition-colors hover:border-ring/50">
    <header class="flex items-start gap-2.5">
      <span class="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-selected text-[13px] font-semibold text-muted-foreground">
        <img v-if="creator.avatar_url" :src="creator.avatar_url" :alt="creator.name" class="h-full w-full object-cover" loading="lazy" referrerpolicy="no-referrer" />
        <template v-else>{{ creator.name.slice(0, 1) }}</template>
      </span>
      <div class="grid min-w-0 flex-1 gap-0.5">
        <a v-if="creator.sec_uid" :href="`https://www.douyin.com/user/${creator.sec_uid}`" target="_blank" class="truncate text-[13px] font-semibold hover:underline">{{ creator.name }}</a>
        <strong v-else class="truncate text-[13px] font-semibold">{{ creator.name }}</strong>
        <p class="text-[10.5px] text-muted-foreground">
          <template v-if="creator.followers">{{ fmt(creator.followers) }} 粉 · </template>{{ creator.sub_track || '未细分' }}
        </p>
      </div>
      <button
        v-if="followed"
        type="button"
        class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary"
        @click="emit('open')"
      >✓ 已加对标</button>
      <button
        v-else
        type="button"
        class="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10.5px] transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
        :disabled="following"
        @click="emit('follow', creator)"
      >{{ following ? '加入中…' : '＋ 加入对标' }}</button>
    </header>

    <div class="flex flex-wrap gap-1">
      <span v-if="creator.tier_label" class="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">{{ creator.tier_label }}</span>
      <span v-if="creator.low_fan_hit" class="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">🔥 低粉爆款作者</span>
      <span v-if="!creator.identity_verified" class="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-600">昵称匹配 · 待核对</span>
    </div>

    <div class="grid grid-cols-4 gap-1 rounded-lg border border-border/70 px-2 py-1.5 text-center">
      <div class="grid gap-0.5">
        <span class="text-[9.5px] text-muted-foreground">样本作品</span>
        <strong class="text-[11.5px] tabular-nums">{{ creator.work_count }} 条</strong>
      </div>
      <div class="grid gap-0.5">
        <span class="text-[9.5px] text-muted-foreground">高表现爆款</span>
        <strong class="text-[11.5px] tabular-nums text-primary">🔥 {{ creator.high_likes }} 条</strong>
      </div>
      <div class="grid gap-0.5">
        <span class="text-[9.5px] text-muted-foreground">点赞中位数</span>
        <strong class="text-[11.5px] tabular-nums">{{ fmt(creator.median_likes) }}</strong>
      </div>
      <div class="grid gap-0.5">
        <span class="text-[9.5px] text-muted-foreground">近 7 天采集到</span>
        <strong class="text-[11.5px] tabular-nums">{{ creator.recent_7d }} 条</strong>
      </div>
    </div>

    <a
      v-if="creator.best_url"
      :href="creator.best_url"
      target="_blank"
      class="grid gap-0.5 rounded-lg border border-border/70 p-2.5 transition-colors hover:border-ring/60"
    >
      <span class="line-clamp-2 text-[11.5px] font-medium leading-snug">{{ creator.best_title || '代表作' }}</span>
      <span class="text-[10px] text-muted-foreground">🔥 {{ fmt(creator.best_likes) }} 赞 · 最高表现作品 ↗</span>
    </a>

    <div class="flex flex-wrap gap-1.5">
      <Button size="sm" variant="dark" class="h-6 px-2 text-[10.5px]" @click="emit('open')">查看作品与报告 →</Button>
      <a v-if="creator.sec_uid" :href="`https://www.douyin.com/user/${creator.sec_uid}`" target="_blank" rel="noopener noreferrer" class="inline-flex items-center rounded-md border border-border px-2 py-1 text-[10.5px] hover:border-accent" :aria-label="`查看 ${creator.name} 的主页（新标签打开）`">查看主页 ↗</a>
      <a v-if="creator.best_url" :href="creator.best_url" target="_blank" class="inline-flex items-center rounded-md border border-border px-2 py-1 text-[10.5px] hover:border-accent">原作品 ↗</a>
    </div>
  </article>
</template>

<script setup lang="ts">
import type { SectorCreator } from '~/composables/useBenchmark';
import { fmtStat } from '~/components/platform-content/types';

defineProps<{ creator: SectorCreator; followed?: boolean; following?: boolean }>();
const emit = defineEmits<{ follow: [SectorCreator]; open: [] }>();
const fmt = fmtStat;
</script>
