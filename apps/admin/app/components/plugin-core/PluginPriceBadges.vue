<template>
  <span class="inline-flex shrink-0 items-center gap-1" data-plugin-price-types>
    <span
      v-for="t in ordered"
      :key="t"
      :class="cn('inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium', toneClass(t))"
      :data-price-type="t"
    >{{ label(t) }}</span>
  </span>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层（管理端宿主适配）：价格类型标识（规范 §13.6），与用户端同形态。
 * 免费=绿、积分=主题强调色、会员=金；双通道双标识；顺序固定 会员→积分→免费。
 * 标识由 pricing 派生（model.ts / 后端 decorate），不许作者自填文案冒充。
 */
import { cn } from '~/lib/utils';
import type { PluginPriceType, PluginPricing } from './model';

const props = defineProps<{ priceTypes: PluginPriceType[]; pricing?: PluginPricing }>();
const ordered = computed<PluginPriceType[]>(() =>
  (['member', 'points', 'free'] as PluginPriceType[]).filter((t) => props.priceTypes.includes(t)),
);
const label = (t: PluginPriceType) => {
  if (t === 'free') return '免费';
  if (t === 'member') return props.pricing?.member_tier === 'pro' ? 'Pro 会员' : '会员';
  return '积分';
};
const toneClass = (t: PluginPriceType) =>
  ({
    free: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    points: 'border-primary/30 bg-primary/10 text-primary',
    member: 'border-amber-500/40 bg-amber-400/15 text-amber-700 dark:text-amber-300',
  })[t];
</script>
