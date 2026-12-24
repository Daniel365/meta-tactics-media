<template>
  <div class="rounded-xl border border-primary/35 bg-primary/5 px-3 py-2.5" data-assistant-clarify role="group" aria-label="澄清问题">
    <div class="flex items-start gap-2">
      <span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border border-primary/40 bg-primary/10 text-primary">
        <HelpCircle class="h-3 w-3" aria-hidden="true" />
      </span>
      <div class="grid min-w-0 flex-1 gap-2.5">
        <p class="text-[12.5px] font-medium leading-snug">{{ confirmation.title || '先确认几个关键选择，再继续' }}</p>

        <div v-for="q in questions" :key="q.key" class="grid gap-1.5">
          <p class="text-[12px] font-medium leading-snug">{{ q.question }}</p>
          <div class="grid gap-1.5" :class="q.options.length > 2 ? 'sm:grid-cols-2' : ''">
            <button
              v-for="opt in q.options"
              :key="opt.value"
              type="button"
              :disabled="busy"
              :aria-pressed="answers[q.key] === opt.value && !freeText[q.key]"
              class="grid gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors enabled:hover:border-primary/60 enabled:hover:bg-primary/10 disabled:opacity-60"
              :class="answers[q.key] === opt.value && !freeText[q.key] ? 'border-primary/60 bg-primary/10' : 'border-border bg-background'"
              @click="pick(q.key, opt.value)"
            >
              <span class="flex items-center gap-1.5 text-[12px] font-medium">
                <Check v-if="answers[q.key] === opt.value && !freeText[q.key]" class="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                <span class="min-w-0">{{ opt.label }}</span>
                <span v-if="opt.recommended" class="shrink-0 rounded border border-primary/40 px-1 py-px text-[9.5px] text-primary">推荐</span>
              </span>
            </button>
          </div>
          <input
            v-if="q.allowFreeText"
            v-model="freeText[q.key]"
            type="text"
            :disabled="busy"
            class="h-8 rounded-lg border border-border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground/70 focus:border-primary/50"
            placeholder="或自己补充一句（填写后以补充为准）"
            :aria-label="`补充：${q.question}`"
          />
        </div>

        <p v-if="!questions.length" class="text-[11.5px] text-destructive">澄清卡未携带问题（payload.questions 为空），无法回答；请取消本次任务后重试。</p>
        <div v-else class="flex flex-wrap items-center justify-end gap-2">
          <button
            v-if="hasRecommended"
            type="button"
            :disabled="busy"
            class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] transition-colors hover:bg-secondary disabled:opacity-60"
            @click="submitRecommended"
          >按推荐继续</button>
          <button
            type="button"
            :disabled="busy || !complete"
            class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            @click="submit"
          >{{ busy ? '提交中…' : '提交回答' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, HelpCircle } from 'lucide-vue-next';
import type { AssistantConfirmation } from '~/composables/useAssistantRun';

interface ClarifyQuestion {
  key: string;
  question: string;
  options: Array<{ value: string; label: string; recommended: boolean }>;
  allowFreeText: boolean;
}

const props = withDefaults(defineProps<{ confirmation: AssistantConfirmation; busy?: boolean }>(), { busy: false });
const emit = defineEmits<{ (e: 'answer', answers: Record<string, string>): void }>();

/** 一张卡最多 3 问（后端契约），超出的不渲染也不提交 */
const questions = computed<ClarifyQuestion[]>(() => {
  const raw = props.confirmation.payload?.questions;
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).map((q: any, i: number) => ({
    key: String(q?.key ?? `q${i + 1}`),
    question: String(q?.question ?? q?.title ?? `问题 ${i + 1}`),
    options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
      value: String(o?.value ?? o?.id ?? o?.label ?? ''),
      label: String(o?.label ?? o?.value ?? o?.id ?? ''),
      recommended: o?.recommended === true,
    })).filter((o: { value: string }) => o.value),
    allowFreeText: q?.allowFreeText !== false,
  }));
});

const answers = reactive<Record<string, string>>({});
const freeText = reactive<Record<string, string>>({});

watch(questions, (qs) => {
  for (const q of qs) {
    if (!(q.key in answers)) answers[q.key] = q.options.find((o) => o.recommended)?.value ?? '';
    if (!(q.key in freeText)) freeText[q.key] = '';
  }
}, { immediate: true });

const hasRecommended = computed(() => questions.value.some((q) => q.options.some((o) => o.recommended)));
const complete = computed(() => questions.value.length > 0
  && questions.value.every((q) => (freeText[q.key] ?? '').trim() || answers[q.key]));

function pick(key: string, value: string) {
  answers[key] = value;
  freeText[key] = '';
}
function collect(useRecommended: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions.value) {
    const free = (freeText[q.key] ?? '').trim();
    if (free && !useRecommended) { out[q.key] = free; continue; }
    const rec = q.options.find((o) => o.recommended)?.value;
    out[q.key] = useRecommended ? (rec ?? answers[q.key] ?? q.options[0]?.value ?? '') : (answers[q.key] ?? '');
  }
  return out;
}
function submit() { if (complete.value) emit('answer', collect(false)); }
function submitRecommended() { emit('answer', collect(true)); }
</script>
