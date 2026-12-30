<template>
  <article
    class="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-sm transition-colors hover:border-primary/40"
    data-market-card
  >
    <div class="flex min-w-0 items-start gap-3">
      <span
        class="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-secondary text-[15px] font-semibold"
        aria-hidden="true"
      >{{ initial }}</span>
      <div class="grid min-w-0 flex-1 gap-0.5">
        <p class="flex min-w-0 flex-wrap items-center gap-1.5">
          <NuxtLink
            :to="`/plugins/market/${encodeURIComponent(product.id)}`"
            class="min-w-0 truncate text-[14px] font-semibold hover:text-primary"
          >{{ product.name }}</NuxtLink>
          <PluginPriceBadges :price-types="product.price_types ?? []" :pricing="product.pricing" />
          <span
            v-if="product.recommended"
            class="shrink-0 rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
          >编辑推荐</span>
        </p>
        <p class="truncate text-[12px] text-muted-foreground">
          {{ categoryLabel }} · 作者 {{ authorLabel }}
          <template v-if="product.trust_label"> · {{ product.trust_label }}</template>
        </p>
      </div>
    </div>

    <p class="line-clamp-2 min-h-[40px] text-[13px] leading-relaxed text-muted-foreground">
      {{ product.summary || product.description }}
    </p>

    <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
      <span class="inline-flex items-center gap-1">
        <Star class="size-3.5" :class="product.rating_avg ? 'fill-amber-400 text-amber-400' : ''" />
        {{ product.rating_avg ? product.rating_avg.toFixed(1) : '暂无评分' }}
        <template v-if="product.rating_count">（{{ product.rating_count }}）</template>
      </span>
      <span class="inline-flex items-center gap-1">
        <Download class="size-3.5" />安装 {{ installLabel }}
      </span>
      <span v-if="permissionSummary" class="inline-flex min-w-0 items-center gap-1">
        <ShieldCheck class="size-3.5 shrink-0" /><span class="truncate">{{ permissionSummary }}</span>
      </span>
    </p>

    <div class="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-3">
      <!-- 金额只在商品卡与订单摘要展示；按钮只写业务动作 -->
      <span class="min-w-0 flex-1 text-[13px] font-medium">{{ priceLine }}</span>
      <Button size="sm" variant="ghost" @click="emit('view', product)">看权限</Button>
      <Button size="sm" variant="primary" :disabled="busy" @click="emit('action', product)">
        {{ busy ? '处理中…' : actionLabel }}
      </Button>
    </div>
    <p v-if="stateNote" class="text-[12px] leading-relaxed text-muted-foreground">{{ stateNote }}</p>
  </article>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层：市场商品卡（§11.6）。
 * 只露名称、一句话、作者、评分/安装量、价格标识与权限概要，不露配置控件。
 * 统计缺失明示「暂无评分 / —」，不假零；按钮不展示金额积分。
 */
import { Download, ShieldCheck, Star } from 'lucide-vue-next';
import { CATEGORY_LABEL } from '~/components/plugin-core/model';
import type { PluginMarketProduct } from '~/types/plugin';

const props = withDefaults(
  defineProps<{ product: PluginMarketProduct; busy?: boolean; paidEnabled?: boolean | null }>(),
  { busy: false, paidEnabled: null },
);
const emit = defineEmits<{ view: [PluginMarketProduct]; action: [PluginMarketProduct] }>();

const initial = computed(() => (props.product.name || '插').slice(0, 1));
const categoryLabel = computed(
  () => CATEGORY_LABEL[props.product.category ?? ''] ?? props.product.category ?? '其他',
);
const authorLabel = computed(
  () => props.product.author_name ?? props.product.author ?? props.product.provider ?? '未知作者',
);
const installLabel = computed(() => {
  const n = props.product.install_count;
  if (n === null || n === undefined) return '—';
  return n >= 10000 ? `${(n / 10000).toFixed(1)}万` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
});
const permissionSummary = computed(() => {
  const perms = props.product.permissions_declared ?? props.product.permissions ?? [];
  if (!perms.length) return '';
  const first = perms[0].label || perms[0].reason || '扩展权限';
  return perms.length > 1 ? `${first} 等 ${perms.length} 项权限` : first;
});
const tierLabel = computed(() => (props.product.pricing?.member_tier === 'pro' ? 'Pro 会员' : '会员'));
const priceLine = computed(() => {
  const p = props.product.pricing;
  const types = props.product.price_types ?? [];
  if (types.includes('member') && p?.points_price)
    return `${tierLabel.value}免费 · 非会员 ${p.points_price} 积分买断`;
  if (types.includes('member')) return `${tierLabel.value}免费 · 会员专享`;
  if (p?.per_use_points) return `按次 ${p.per_use_points} 积分 · 失败不扣费`;
  if (p?.points_price) return `${p.points_price} 积分 · 买断长期可用`;
  return '免费';
});
const actionLabel = computed(() => {
  const p = props.product;
  if (p.upgradable && p.installed) return '查看更新';
  if (p.installed || p.owned) return '去配置';
  if ((p.price_types ?? []).includes('member')) return '安装';
  if ((p.price_types ?? []).includes('points'))
    return p.pricing?.mode === 'per_use' ? '安装' : '购买';
  return '免费安装';
});
const stateNote = computed(() => {
  const p = props.product;
  if (p.grant_source === 'buyout') return '已买断 · 长期有效，不受会员到期影响。';
  if (p.grant_source === 'member') return '会员权益授权 · 会员到期停用、配置保留，续费恢复。';
  if (p.grant_source === 'trial') return '试用中 · 到期停用保留配置，转会员或买断无缝恢复。';
  if (p.grant_source === 'per_use') return '按次使用积分 · 调用前明示单价、失败不扣费。';
  if (props.paidEnabled === false && (p.price_types ?? []).includes('points') && !p.owned)
    return '付费生态尚未开启：暂不能积分购买，不假装可买；会员与免费通道不受影响。';
  return '';
});
</script>
