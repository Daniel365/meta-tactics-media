<script setup lang="ts">
import type { PricingCart } from '~/composables/usePricingCart';

/**
 * 购物车式价格明细（统一计价层展示组件）。
 * 紧凑版贴生成按钮：总价 + 展开；展开版逐行清单（功能×数量=积分、折扣、额度、总价）。
 * 只渲染 usePricingCart 的 lines/total，不算价。
 */
const props = withDefaults(defineProps<{
  cart: PricingCart;
  /** 额度制等场景的补充说明（如扣月额度分钟） */
  hint?: string;
}>(), { hint: '' });
const open = ref(false);
const lines = computed(() => props.cart.lines.value);
const total = computed(() => props.cart.total.value);
const hasDetail = computed(() => lines.value.length > 1 || props.cart.discountCredits.value > 0);
const fmt = (n: number | null) => (n === null ? '—' : n > 0 ? `+${n}` : `${n}`);
</script>

<template>
  <div v-if="total !== null || lines.length" class="text-[11.5px] leading-relaxed text-muted">
    <span aria-live="polite">
      本次 <b class="text-ink">{{ total ?? '—' }}</b> 积分
      <template v-if="cart.listTotal.value && total !== null && cart.listTotal.value > total">
        （原价 {{ cart.listTotal.value }}，已省 {{ cart.listTotal.value - total }}）
      </template>
      <span v-if="cart.capped.value" class="ml-1 rounded bg-emerald-600/10 px-1.5 py-0.5 text-emerald-600">
        已封顶 {{ cart.capCredits.value }} 积分，封顶抵扣 {{ cart.capOffset.value }}
      </span>
      <template v-if="hint"> · {{ hint }}</template>
      <button v-if="hasDetail" type="button" class="ml-1 text-accent hover:underline" @click="open = !open">
        价格明细 {{ open ? '收起' : '展开' }}
      </button>
      <span v-if="cart.mismatch.value" class="ml-1">· 价格已按后台定价校准</span>
    </span>
    <div v-if="open && hasDetail" class="mt-1.5 grid gap-0.5 rounded-lg border border-line bg-surface/60 px-3 py-2">
      <div v-for="l in lines" :key="l.id" class="flex items-baseline justify-between gap-3">
        <span :class="l.displayOnly ? 'text-muted' : 'text-ink'">
          {{ l.label }}<template v-if="l.quantity > 1"> × {{ l.quantity }}{{ l.unit }}</template><template v-if="l.note"> · {{ l.note }}</template>
        </span>
        <span :class="(l.credits ?? 0) < 0 ? 'text-emerald-600' : 'text-ink'">
          {{ l.credits === 0 ? '免费' : `${fmt(l.credits)} 积分` }}
        </span>
      </div>
      <div class="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-1 font-medium text-ink">
        <span>合计（{{ lines.filter(l => !l.displayOnly).length }} 项）</span>
        <span>{{ total ?? '—' }} 积分</span>
      </div>
    </div>
  </div>
</template>
