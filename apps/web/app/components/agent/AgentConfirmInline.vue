<template>
  <div class="rounded-xl border border-amber-500/50 bg-card p-3.5" role="alertdialog" :aria-label="title">
    <div class="flex items-start gap-2.5">
      <span class="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400">
        <ShieldAlert class="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <div class="grid min-w-0 flex-1 gap-1">
        <strong class="text-[13px] leading-snug">{{ title }}</strong>
        <span v-if="detail" class="text-[12px] leading-relaxed text-muted-foreground">{{ detail }}</span>
      </div>
    </div>

    <!-- 澄清：最多 3 问合并一张卡，选项点选 -->
    <div v-if="isClarify" class="mt-3 grid gap-3">
      <div v-for="q in questions" :key="q.key" class="grid gap-1.5">
        <p class="text-[12.5px] font-medium">{{ q.question }}</p>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="opt in q.options" :key="opt.value" type="button"
            class="rounded-full border px-3 py-1 text-[12.5px] transition-colors"
            :class="answers[q.key] === opt.value ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border text-muted-foreground hover:text-foreground'"
            :aria-pressed="answers[q.key] === opt.value"
            @click="answers[q.key] = opt.value"
          >{{ opt.label }}<span v-if="opt.recommended" class="ml-1 text-[10px]">推荐</span></button>
        </div>
        <Input v-model="freeText[q.key]" placeholder="或自己补充一句" :aria-label="`补充：${q.question}`" />
      </div>
      <div class="flex justify-end gap-2">
        <Button size="sm" variant="ghost" :disabled="busy" @click="submitClarify(true)">按推荐继续</Button>
        <Button size="sm" variant="primary" :disabled="busy || !clarifyComplete" @click="submitClarify(false)">
          <Loader2 v-if="busy" class="h-3.5 w-3.5 animate-spin" />{{ busy ? '提交中…' : '提交回答' }}
        </Button>
      </div>
    </div>

    <template v-else>
      <ul v-if="quoteSteps.length" class="mt-3 grid gap-1 rounded-lg bg-secondary/50 px-3 py-2">
        <li v-for="(s, i) in quoteSteps" :key="`${s.tool}-${i}`" class="flex items-baseline justify-between gap-3 text-[12px]">
          <span class="min-w-0 truncate">{{ i + 1 }}. {{ s.title }}</span>
          <span class="shrink-0 tabular-nums text-muted-foreground">{{ s.credits }} 积分</span>
        </li>
        <li class="flex items-baseline justify-between gap-3 border-t border-border pt-1 text-[12.5px] font-medium">
          <span>整单合计（后端报价）</span><span class="tabular-nums">{{ totalCredits }} 积分</span>
        </li>
      </ul>

      <label v-if="isBudget" class="mt-3 grid gap-1.5 text-[12px] text-muted-foreground">
        批准预算上限（积分，超限暂停）
        <Input v-model="budget" type="number" min="0" inputmode="numeric" aria-label="批准预算上限（积分）" class="max-w-44" />
      </label>
      <p v-if="isPublish" class="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        发布永不默认全自动。确认后才对外发布；不确认就停在待发布，可去发布页逐条处理。
      </p>

      <div class="mt-3 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" :disabled="busy" @click="decide(false)">{{ rejectLabel }}</Button>
        <Button size="sm" variant="primary" :disabled="busy" @click="decide(true)">
          <Loader2 v-if="busy" class="h-3.5 w-3.5 animate-spin" />{{ busy ? '处理中…' : approveLabel }}
        </Button>
      </div>
    </template>
    <p v-if="error" class="mt-2 text-[12px] text-destructive" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { Loader2, ShieldAlert } from 'lucide-vue-next';
import { agentToolLabel, useAgentStore } from '~/stores/agent';

const props = defineProps<{ confirmation: any; quote?: any }>();
const emit = defineEmits<{ decided: [] }>();
const agent = useAgentStore();
const error = ref('');
const busy = computed(() => agent.isBusy(`confirm:${props.confirmation.id}`));

const type = computed(() => String(props.confirmation.type ?? ''));
const isBudget = computed(() => type.value === 'budget_approval');
const isClarify = computed(() => /clarif/.test(type.value) || Array.isArray(props.confirmation.payload?.questions));
const isPublish = computed(() => /publish/.test(type.value));
const title = computed(() => String(props.confirmation.title || '')
  || (isBudget.value ? '批准整单计划与预算？' : isPublish.value ? '确认发布？' : isClarify.value ? '先确认几个关键选择' : '需要你确认后继续'));
const detail = computed(() => {
  if (isBudget.value) return '批准后按所选自主等级推进到待发布；实际扣分以后端结算为准，超预算暂停。陪跑也会先出这张预算卡。';
  return String(props.confirmation.payload?.detail ?? props.confirmation.payload?.reason ?? '');
});
const approveLabel = computed(() => (isBudget.value ? '批准预算并开始' : isPublish.value ? '确认发布' : '确认执行'));
const rejectLabel = computed(() => (isPublish.value ? '先不发布' : '拒绝'));

const totalCredits = computed(() => Number(
  props.confirmation.payload?.total_credits ?? props.confirmation.payload?.totalCredits
  ?? props.quote?.total_credits ?? props.quote?.totalCredits ?? 0,
) || 0);
const quoteSteps = computed(() => {
  const raw = props.confirmation.payload?.steps ?? props.quote?.steps ?? [];
  return (Array.isArray(raw) ? raw : []).map((s: any) => ({
    tool: String(s.tool ?? ''),
    title: agentToolLabel(s.tool, s.title),
    credits: Number(s.credits) || 0,
  }));
});
const budget = ref(String(totalCredits.value || ''));
watch(totalCredits, (v) => { if (v && !budget.value) budget.value = String(v); });

const questions = computed(() => {
  const raw = props.confirmation.payload?.questions;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).map((q: any, i: number) => ({
    key: String(q?.key ?? `q${i + 1}`),
    question: String(q?.question ?? q?.title ?? `问题 ${i + 1}`),
    options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
      value: String(o?.value ?? o?.id ?? o?.label ?? ''),
      label: String(o?.label ?? o?.value ?? o?.id ?? ''),
      recommended: o?.recommended === true,
    })).filter((o: any) => o.value),
  }));
});
const answers = reactive<Record<string, string>>({});
const freeText = reactive<Record<string, string>>({});
watch(questions, (qs) => {
  for (const q of qs) {
    if (!(q.key in answers)) answers[q.key] = q.options.find((o: any) => o.recommended)?.value ?? '';
    if (!(q.key in freeText)) freeText[q.key] = '';
  }
}, { immediate: true });
const clarifyComplete = computed(() => questions.value.length > 0
  && questions.value.every((q: any) => (freeText[q.key] ?? '').trim() || answers[q.key]));

async function decide(approved: boolean) {
  error.value = '';
  try {
    await agent.decideConfirmation(
      props.confirmation, approved,
      isBudget.value && approved ? Math.max(0, Math.floor(Number(budget.value) || 0)) : undefined,
    );
    emit('decided');
  } catch (e: any) { error.value = e?.message ?? '处理失败'; }
}
async function submitClarify(useRecommended: boolean) {
  error.value = '';
  const out: Record<string, string> = {};
  for (const q of questions.value) {
    const free = (freeText[q.key] ?? '').trim();
    if (free && !useRecommended) { out[q.key] = free; continue; }
    const rec = q.options.find((o: any) => o.recommended)?.value;
    out[q.key] = useRecommended ? (rec ?? answers[q.key] ?? q.options[0]?.value ?? '') : (answers[q.key] ?? '');
  }
  try {
    await agent.answerClarification(props.confirmation, out);
    emit('decided');
  } catch (e: any) { error.value = e?.message ?? '提交失败'; }
}
</script>
