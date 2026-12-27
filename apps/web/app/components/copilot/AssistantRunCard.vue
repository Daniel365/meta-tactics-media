<template>
  <div v-if="run" class="rounded-2xl border border-border bg-card p-3.5" data-assistant-run>
    <div class="flex flex-wrap items-center gap-2">
      <Loader2 v-if="running && !waiting" class="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
      <span v-else class="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px]" :class="markClass">{{ mark }}</span>
      <strong class="min-w-0 flex-1 truncate text-[13px]">{{ run.goal }}</strong>
      <span class="shrink-0 text-[11.5px] text-muted-foreground">{{ runStatusLabel(run.status) }}</span>
    </div>

    <ol v-if="run.steps?.length" class="mt-2.5 flex flex-wrap items-center gap-1" aria-label="进度">
      <template v-for="(s, i) in run.steps" :key="s.id">
        <li class="rounded-full border px-2 py-0.5 text-[11.5px]" :class="stepClass(s.status)">
          {{ stepMark(s.status) }} {{ s.title }}<span v-if="s.credits" class="opacity-70"> · {{ s.credits }}分</span>
        </li>
        <li v-if="i < run.steps.length - 1" class="text-muted-foreground" aria-hidden="true">›</li>
      </template>
    </ol>
    <p class="mt-1.5 text-[11.5px] text-muted-foreground">
      已花 {{ run.spent_credits || 0 }} 积分<span v-if="run.total_credits"> · 整单报价 {{ run.total_credits }} 积分</span>
    </p>

    <!-- 确认卡内嵌在对话里，不跳页、不进收件箱 -->
    <div v-for="c in pending" :key="c.id" class="mt-3 rounded-xl border border-amber-500/50 p-3" role="alertdialog" :aria-label="confirmTitle(c)">
      <strong class="text-[13px]">{{ confirmTitle(c) }}</strong>
      <p v-if="confirmDetail(c)" class="mt-1 text-[12px] leading-relaxed text-muted-foreground">{{ confirmDetail(c) }}</p>

      <div v-if="isClarify(c)" class="mt-2.5 grid gap-3">
        <div v-for="q in questions(c)" :key="q.key" class="grid gap-1.5">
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
          <Button size="sm" variant="ghost" :disabled="busy(c)" @click="submitClarify(c, true)">按推荐继续</Button>
          <Button size="sm" variant="primary" :disabled="busy(c) || !clarifyComplete(c)" @click="submitClarify(c, false)">
            <Loader2 v-if="busy(c)" class="h-3.5 w-3.5 animate-spin" />{{ busy(c) ? '提交中…' : '就这样，继续' }}
          </Button>
        </div>
      </div>

      <template v-else>
        <ul v-if="quoteSteps(c).length" class="mt-2.5 grid gap-1 rounded-lg bg-secondary/50 px-3 py-2">
          <li v-for="(s, i) in quoteSteps(c)" :key="`${s.tool}-${i}`" class="flex items-baseline justify-between gap-3 text-[12px]">
            <span class="min-w-0 truncate">{{ i + 1 }}. {{ s.title }}</span>
            <span class="shrink-0 tabular-nums text-muted-foreground">{{ s.credits }} 积分</span>
          </li>
          <li class="flex items-baseline justify-between gap-3 border-t border-border pt-1 text-[12.5px] font-medium">
            <span>合计（后端报价）</span><span class="tabular-nums">{{ totalCredits(c) }} 积分</span>
          </li>
        </ul>
        <div class="mt-2.5 flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" :disabled="busy(c)" @click="decide(c, false)">{{ isPublish(c) ? '先不发布' : '不用了' }}</Button>
          <Button size="sm" variant="primary" :disabled="busy(c)" @click="decide(c, true)">
            <Loader2 v-if="busy(c)" class="h-3.5 w-3.5 animate-spin" />{{ busy(c) ? '处理中…' : approveLabel(c) }}
          </Button>
        </div>
      </template>
    </div>

    <div v-if="run.status === 'completed'" class="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3">
      <strong class="text-[13px]">做完了，已到待发布</strong>
      <p class="mt-0.5 text-[12px] text-muted-foreground">没有自动发布，你检查完再发。</p>
      <Button size="sm" variant="primary" class="mt-2" @click="navigateTo(publishHref)">去确认发布</Button>
    </div>

    <div v-if="run.artifacts?.length" class="mt-3 grid gap-1.5 sm:grid-cols-2">
      <button
        v-for="a in run.artifacts" :key="a.id" type="button"
        class="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-left transition-colors hover:bg-secondary/60 disabled:cursor-default"
        :disabled="!a.href"
        @click="a.href && navigateTo(a.href)"
      >
        <Package class="h-4 w-4 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate text-[12.5px] font-medium">{{ a.summary }}</span>
        <ArrowUpRight v-if="a.href" class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>

    <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
      <details class="min-w-0 flex-1">
        <summary class="cursor-pointer list-none text-[12px] text-muted-foreground">过程 · {{ doneSteps }}/{{ run.steps?.length ?? 0 }} 步，点击展开</summary>
        <ol class="mt-2 grid gap-1.5 border-t border-border pt-2">
          <li v-for="s in run.steps" :key="`tl-${s.id}`" class="flex flex-wrap items-baseline gap-2 text-[12px]">
            <span class="w-20 shrink-0 text-muted-foreground">{{ runStatusLabel(s.status) }}</span>
            <span class="min-w-0 flex-1">{{ s.title }}<span v-if="s.error" class="text-destructive"> · {{ s.error }}</span></span>
            <span v-if="s.credits" class="tabular-nums text-muted-foreground">{{ s.credits }} 积分</span>
          </li>
        </ol>
      </details>
      <Button v-if="running" size="sm" variant="ghost" :disabled="actionBusy('pause')" @click="act('pause')">暂停</Button>
      <Button v-if="running || run.status === 'paused'" size="sm" variant="ghost" :disabled="actionBusy('cancel')" @click="act('cancel')">取消</Button>
      <Button v-if="['failed', 'failed_final', 'paused', 'cancelled'].includes(run.status)" size="sm" variant="outline" :disabled="actionBusy('retry')" @click="act('retry')">
        <Loader2 v-if="actionBusy('retry')" class="h-3.5 w-3.5 animate-spin" />重试
      </Button>
    </div>
    <p v-if="error" class="mt-2 text-[12px] text-destructive" role="alert">{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, Loader2, Package } from 'lucide-vue-next';
import {
  isRunRunning, isRunWaitingUser, runStatusLabel, toolLabel, useAssistantChatStore,
} from '~/stores/assistant-chat';

const props = defineProps<{ runId: string }>();
const chat = useAssistantChatStore();
const error = ref('');
const answers = reactive<Record<string, string>>({});
const freeText = reactive<Record<string, string>>({});

const run = computed(() => chat.runs[props.runId] ?? null);
const running = computed(() => isRunRunning(run.value?.status));
const waiting = computed(() => isRunWaitingUser(run.value?.status));
const pending = computed(() => (run.value?.confirmations ?? []).filter((c: any) => c.status === 'pending'));
const doneSteps = computed(() => (run.value?.steps ?? []).filter((s: any) => ['succeeded', 'skipped'].includes(s.status)).length);
const publishHref = computed(() => run.value?.thread_id ? `/distribute?content=${encodeURIComponent(run.value.thread_id)}` : '/distribute');
const mark = computed(() => run.value?.status === 'completed' ? '✓' : waiting.value ? '?' : ['failed', 'failed_final'].includes(run.value?.status) ? '!' : '○');
const markClass = computed(() => run.value?.status === 'completed'
  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  : waiting.value ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
    : ['failed', 'failed_final'].includes(run.value?.status) ? 'bg-destructive/15 text-destructive' : 'bg-secondary text-muted-foreground');
const stepMark = (s: string) => ({ succeeded: '✓', running: '●', waiting_external: '●', failed: '!', failed_final: '!', skipped: '–' } as any)[s] ?? '○';
const stepClass = (s: string) => {
  if (s === 'succeeded') return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
  if (['running', 'waiting_external', 'awaiting_client'].includes(s)) return 'border-primary/50 bg-primary/10 text-primary';
  if (['failed', 'failed_final'].includes(s)) return 'border-destructive/50 bg-destructive/10 text-destructive';
  if (s === 'skipped') return 'border-border text-muted-foreground opacity-60';
  return 'border-border text-muted-foreground';
};

const isBudget = (c: any) => c.type === 'budget_approval';
const isPublish = (c: any) => /publish/.test(String(c.type ?? ''));
const isClarify = (c: any) => /clarif/.test(String(c.type ?? '')) || Array.isArray(c.payload?.questions);
const confirmTitle = (c: any) => String(c.title || '')
  || (isBudget(c) ? '这样做可以吗？' : isPublish(c) ? '确认发布？' : isClarify(c) ? '先确认几个选择' : '需要你确认后继续');
const confirmDetail = (c: any) => isBudget(c)
  ? '确认后我直接开干，做到待发布停下等你。超预算会暂停问你，不会乱花。'
  : String(c.payload?.detail ?? c.payload?.reason ?? '');
const approveLabel = (c: any) => (isBudget(c) ? '可以，开始做' : isPublish(c) ? '确认发布' : '确认执行');
const totalCredits = (c: any) => Number(c.payload?.total_credits ?? run.value?.quote?.total_credits ?? run.value?.total_credits ?? 0) || 0;
const quoteSteps = (c: any) => {
  const raw = c.payload?.steps ?? run.value?.quote?.steps ?? [];
  return (Array.isArray(raw) ? raw : []).map((s: any) => ({
    tool: String(s.tool ?? ''), title: toolLabel(s.tool, s.title), credits: Number(s.credits) || 0,
  }));
};
const questions = (c: any) => (Array.isArray(c.payload?.questions) ? c.payload.questions : []).slice(0, 3).map((q: any, i: number) => ({
  key: String(q?.key ?? `q${i + 1}`),
  question: String(q?.question ?? q?.title ?? `问题 ${i + 1}`),
  options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
    value: String(o?.value ?? o?.id ?? o?.label ?? ''),
    label: String(o?.label ?? o?.value ?? o?.id ?? ''),
    recommended: o?.recommended === true,
  })).filter((o: any) => o.value),
}));
watch(pending, (list) => {
  for (const c of list) for (const q of questions(c)) {
    if (!(q.key in answers)) answers[q.key] = q.options.find((o: any) => o.recommended)?.value ?? '';
    if (!(q.key in freeText)) freeText[q.key] = '';
  }
}, { immediate: true });
const clarifyComplete = (c: any) => questions(c).every((q: any) => (freeText[q.key] ?? '').trim() || answers[q.key]);
const busy = (c: any) => chat.isBusy(`confirm:${c.id}`);
const actionBusy = (a: string) => chat.isBusy(`run:${a}:${props.runId}`);

async function decide(c: any, approved: boolean) {
  error.value = '';
  try { await chat.decide(c, approved, isBudget(c) && approved ? totalCredits(c) : undefined); }
  catch (e: any) { error.value = e?.message ?? '处理失败'; }
}
async function submitClarify(c: any, useRecommended: boolean) {
  error.value = '';
  const out: Record<string, string> = {};
  for (const q of questions(c)) {
    const free = (freeText[q.key] ?? '').trim();
    if (free && !useRecommended) { out[q.key] = free; continue; }
    const rec = q.options.find((o: any) => o.recommended)?.value;
    out[q.key] = useRecommended ? (rec ?? answers[q.key] ?? q.options[0]?.value ?? '') : (answers[q.key] ?? '');
  }
  try { await chat.answer(c, out); } catch (e: any) { error.value = e?.message ?? '提交失败'; }
}
async function act(action: 'cancel' | 'pause' | 'retry') {
  error.value = '';
  try { await chat.runAction(props.runId, action); } catch (e: any) { error.value = e?.message ?? '操作失败'; }
}
onMounted(() => { if (!run.value) void chat.refreshRun(props.runId).catch(() => null); });
</script>
