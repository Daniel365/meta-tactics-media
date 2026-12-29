<template>
  <!-- 指标行：按形态选指标集，null 显「—」真 0 显 0，全站同一 fmtStat -->
  <div :class="cn('flex items-baseline gap-x-2.5 gap-y-0.5 text-[11px] leading-none', nowrap ? 'flex-nowrap overflow-hidden whitespace-nowrap' : 'flex-wrap')" data-stats-line>
    <span v-for="m in metrics" :key="m.key" class="flex items-baseline gap-1" :title="m.label">
      <span class="tabular-nums" :class="m.primary ? 'text-[15px] font-semibold text-foreground' : dark ? 'text-white/85' : 'text-foreground/75'">
        {{ fmtStat(content.stats[m.key]) }}
      </span>
      <span :class="dark ? 'text-white/50' : 'text-muted-foreground'">{{ m.short }}</span>
    </span>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { cn } from '~/lib/utils';
import { fmtStat, type PlatformContent } from './types';

const props = withDefaults(defineProps<{
  content: PlatformContent;
  dark?: boolean;
  /** compact 只显形态主指标 + 赞藏；full 显形态全集 */
  variant?: 'compact' | 'full';
  /** 横版卡单行不换行，与作者行基线对齐 */
  nowrap?: boolean;
}>(), { dark: false, variant: 'compact', nowrap: false });

type StatKey = keyof PlatformContent['stats'];
const LABEL: Record<StatKey, { label: string; short: string }> = {
  likes: { label: '点赞', short: '赞' },
  collects: { label: '收藏', short: '藏' },
  comments: { label: '评论', short: '评' },
  shares: { label: '分享', short: '转' },
  plays: { label: '播放', short: '播' },
  reads: { label: '阅读', short: '读' },
  watch: { label: '在看', short: '在看' },
};
const SETS: Record<PlatformContent['form'], { compact: StatKey[]; full: StatKey[] }> = {
  card_note: { compact: ['likes', 'collects'], full: ['likes', 'collects', 'comments', 'shares'] },
  rich_article: { compact: ['reads', 'likes'], full: ['reads', 'watch', 'likes', 'collects', 'comments', 'shares'] },
  short_video: { compact: ['likes', 'plays'], full: ['plays', 'likes', 'collects', 'comments', 'shares'] },
  hotspot: { compact: ['likes'], full: ['likes', 'comments', 'shares'] },
};
const metrics = computed(() =>
  SETS[props.content.form][props.variant].map((key, i) => ({ key, ...LABEL[key], primary: i === 0 })),
);
</script>
