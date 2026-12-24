<template>
  <div class="rounded-xl border border-amber-500/50 bg-popover p-3 shadow-lg" data-assistant-confirm role="alertdialog" :aria-label="title" aria-modal="false">
    <div class="flex items-start gap-2.5">
      <div class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-500">
        <ShieldAlert class="h-3.5 w-3.5" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 flex-1 gap-1">
        <strong class="text-[12.5px] leading-snug">{{ title }}</strong>
        <span v-if="detail" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ detail }}</span>
      </div>
    </div>

    <!-- 整单报价明细（后端重算，前端只展示） -->
    <ul v-if="quoteSteps.length" class="mt-2.5 grid gap-1 rounded-lg bg-secondary/40 px-2.5 py-2">
      <li v-for="(s, i) in quoteSteps" :key="`${s.tool}-${i}`" class="flex items-baseline justify-between gap-3 text-[11.5px]">
        <span class="min-w-0 truncate">{{ i + 1 }}. {{ s.title }}</span>
        <span class="shrink-0 tabular-nums text-muted-foreground">{{ s.credits }} 积分</span>
      </li>
      <li class="flex items-baseline justify-between gap-3 border-t border-border pt-1 text-[12px] font-medium">
        <span>整单合计</span>
        <span class="tabular-nums">{{ totalCredits }} 积分</span>
      </li>
    </ul>

    <dl v-if="rows.length" class="mt-2.5 grid gap-1 rounded-lg bg-secondary/40 px-2.5 py-2">
      <div v-for="r in rows" :key="r.label" class="flex items-baseline justify-between gap-3 text-[11.5px]">
        <dt class="text-muted-foreground">{{ r.label }}</dt>
        <dd class="min-w-0 truncate text-right tabular-nums">{{ r.value }}</dd>
      </div>
    </dl>

    <label v-if="isBudget" class="mt-2.5 flex items-center justify-between gap-3 text-[11.5px]">
      <span class="text-muted-foreground">批准预算上限（积分，超限暂停）</span>
      <input
        v-model="budget"
        type="number"
        min="0"
        inputmode="numeric"
        :disabled="busy"
        class="h-8 w-28 rounded-lg border border-border bg-background px-2.5 text-right text-[12px] tabular-nums outline-none focus:border-primary/50"
        aria-label="批准预算上限（积分）"
      />
    </label>

    <div class="mt-2.5 flex justify-end gap-2">
      <button
        type="button"
        :disabled="busy"
        class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] transition-colors hover:bg-secondary disabled:opacity-60"
        @click="emit('decide', false)"
      >{{ rejectLabel }}</button>
      <button
        type="button"
        :disabled="busy"
        class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
        @click="approve"
      >{{ busy ? '处理中…' : approveLabel }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ShieldAlert } from 'lucide-vue-next';
import { assistantToolLabel, type AssistantConfirmation, type AssistantQuote } from '~/composables/useAssistantRun';

const props = withDefaults(defineProps<{
  confirmation: AssistantConfirmation;
  quote?: AssistantQuote | null;
  busy?: boolean;
}>(), { quote: null, busy: false });
const emit = defineEmits<{ (e: 'decide', approved: boolean, budgetCredits?: number): void }>();

const isBudget = computed(() => props.confirmation.type === 'budget_approval');
const isRefund = computed(() => props.confirmation.type === 'refund_execute');
const title = computed(() => props.confirmation.title
  || (isBudget.value ? '批准整单计划与预算？' : isRefund.value ? '确认执行退分？' : '需要你确认后继续'));
const detail = computed(() => {
  if (isBudget.value) return '批准后按计划执行；实际扣分以后端结算为准，超过预算上限会暂停等你重新批准。';
  if (isRefund.value) return '确认后由宿主执行退分并回读账本，幂等防重退；高风险操作不会预授权。';
  return String(props.confirmation.payload?.detail ?? props.confirmation.payload?.reason ?? '');
});
const approveLabel = computed(() => (isBudget.value ? '批准整单' : isRefund.value ? '确认执行退分' : '确认执行'));
const rejectLabel = computed(() => (isRefund.value ? '取消' : '拒绝'));

const totalCredits = computed(() => Number(
  props.confirmation.payload?.totalCredits ?? props.quote?.totalCredits ?? 0,
) || 0);
const quoteSteps = computed(() => {
  const fromPayload = props.confirmation.payload?.steps;
  if (Array.isArray(fromPayload) && fromPayload.length) {
    return fromPayload.map((s: any) => ({
      tool: String(s.tool ?? ''),
      title: String(s.title ?? '') || assistantToolLabel(String(s.tool ?? '')),
      credits: Number(s.credits) || 0,
    }));
  }
  return props.quote?.steps ?? [];
});

/** 非预算卡的参数摘要行（退分金额/余额等），只展示标量字段 */
const rows = computed(() => {
  if (isBudget.value) return [];
  const p = props.confirmation.payload ?? {};
  const label: Record<string, string> = {
    amount: '退分积分', balanceBefore: '退分前余额', balanceAfter: '退分后余额',
    totalCredits: '整单积分', credits: '积分', userId: '用户', proposalId: '提议',
  };
  return Object.entries(p)
    .filter(([k, v]) => k in label && (typeof v === 'number' || typeof v === 'string'))
    .map(([k, v]) => ({ label: label[k], value: String(v) }));
});

const budget = ref(String(totalCredits.value || ''));
watch(totalCredits, (v) => { if (v) budget.value = String(v); });

function approve() {
  if (isBudget.value) {
    const n = Math.max(0, Math.floor(Number(budget.value) || 0));
    emit('decide', true, n);
  } else {
    emit('decide', true);
  }
}
</script>
