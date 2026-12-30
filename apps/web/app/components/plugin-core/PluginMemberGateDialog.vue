<template>
  <Dialog v-model="open" class="sm:max-w-lg" :title="view ? `${view.name} · 怎么获得` : '怎么获得'"
    description="三条路并列、价格真实，不藏买断入口。">
    <div v-if="view" class="grid gap-3" data-member-gate>
      <p class="flex flex-wrap items-center gap-1.5 text-[13px]">
        <PluginPriceBadges :price-types="view.priceTypes" :pricing="view.pricing" />
        <span class="text-muted-foreground">{{ priceLine }}</span>
      </p>
      <p v-if="ctx && !ctx.paid_enabled" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-400" data-paid-disabled>
        付费生态尚未开启：现在不能积分买断，也不假装可买。会员通道与试用（如有）不受影响；已买断授权继续有效。
      </p>
      <p v-if="!ctx" class="text-[12.5px] text-muted-foreground">会员/付费状态接口尚未就绪（联调点），以下按插件声明展示，购买动作不会假装成功。</p>

      <div class="grid gap-2">
        <button v-if="view.priceTypes.includes('member')" type="button" class="rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2.5 text-left text-[13px] hover:bg-amber-400/20" @click="goBilling">
          <b>{{ memberCta }}</b>
          <span class="block text-[12px] text-muted-foreground">开通后可免费装这个及同档高级插件；会员到期停用、配置保留，续费恢复。</span>
        </button>
        <button v-if="pointsPrice" type="button" :disabled="busy || (ctx ? !ctx.paid_enabled : false)"
          class="rounded-lg border border-border px-3 py-2.5 text-left text-[13px] hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-55" @click="buyout">
          <b>积分买断单买</b>
          <span class="block text-[12px] text-muted-foreground">
            {{ pointsPrice }} 积分，购买即授权、长期有效，不受会员到期影响。
            <template v-if="ctx?.points_balance !== undefined">当前余额 {{ ctx.points_balance }} 积分（以后端报价为准）。</template>
            <template v-if="ctx && !ctx.paid_enabled">付费未开启，暂不可买。</template>
          </span>
        </button>
        <button v-if="trialDays" type="button" :disabled="busy"
          class="rounded-lg border border-border px-3 py-2.5 text-left text-[13px] hover:bg-secondary disabled:opacity-55" @click="trial">
          <b>先免费试用 {{ trialDays }} 天</b>
          <span class="block text-[12px] text-muted-foreground">完整功能、每账号一次；到期停用保留配置，转会员或买断无缝恢复。</span>
        </button>
        <p v-if="perUse" class="rounded-lg border border-border px-3 py-2.5 text-[13px]">
          <b>按次使用积分</b>
          <span class="block text-[12px] text-muted-foreground">每次 {{ perUse }} 积分，调用前明示、失败不扣费、余额不足不调用。</span>
        </p>
      </div>
      <p v-if="error" class="text-[12.5px] text-destructive">{{ error }}</p>
    </div>
    <template #footer>
      <Button variant="ghost" @click="open = false">先看看</Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
/** 会员未达标引导一屏（规范 §13.5）：开通/买断/试用三路并列，付费开关关明示。 */
import type { PluginView } from '~/components/plugin-core/model';
import type { PluginPricingContext } from '~/types/plugin';

const open = defineModel<boolean>({ default: false });
const props = defineProps<{ view: PluginView | null; ctx?: PluginPricingContext | null }>();
const emit = defineEmits<{ done: [] }>();
const center = usePluginCenter();
const busy = ref(false);
const error = ref('');

const pointsPrice = computed(() => props.view?.pricing?.points_price ?? null);
const perUse = computed(() => props.view?.pricing?.per_use_points ?? null);
const trialDays = computed(() => props.view?.pricing?.trial_days ?? 0);
const tierLabel = computed(() => (props.view?.pricing?.member_tier === 'pro' ? 'Pro 会员' : '会员'));
const memberCta = computed(() =>
  props.ctx?.member_active ? `升级到${tierLabel.value}免费装` : `开通${tierLabel.value}免费装`);
const priceLine = computed(() => {
  const v = props.view; if (!v) return '';
  if (v.priceTypes.includes('member') && pointsPrice.value) return `${tierLabel.value}免费 · 非会员 ${pointsPrice.value} 积分买断`;
  if (v.priceTypes.includes('member')) return `${tierLabel.value}专享，无积分单买`;
  if (perUse.value) return `按次 ${perUse.value} 积分`;
  if (pointsPrice.value) return `${pointsPrice.value} 积分买断`;
  return '免费';
});

function goBilling() { open.value = false; navigateTo('/billing'); }
async function buyout() {
  if (!props.view || busy.value) return;
  busy.value = true; error.value = '';
  try {
    const r = await center.purchasePlugin(props.view.id);
    if (r.ok) { open.value = false; emit('done'); } else error.value = r.message;
  } finally { busy.value = false; }
}
async function trial() {
  if (!props.view || busy.value) return;
  busy.value = true; error.value = '';
  try {
    const r = await center.startTrial(props.view.id);
    if (r.ok) { open.value = false; emit('done'); } else error.value = r.message;
  } finally { busy.value = false; }
}
</script>
