<template>
  <!-- 助手 run 作为对话里的一轮：用户气泡 + 助手一句话 + 确认卡；过程默认收起 -->
  <article v-if="run || assistant.error.value" class="grid select-text gap-1.5" data-assistant-conversation>
    <!-- 用户目标气泡 + 下方工具栏，与普通 Agent 消息同一套 -->
    <div v-if="run" class="grid justify-items-end gap-0.5">
      <CopilotEditComposer
        v-if="editingGoal"
        class="w-full max-w-[86%]"
        :message-id="`assistant-goal-${run.id}`"
        :initial-text="run.goal"
        placeholder="编辑目标后回车重新开始…"
        @commit="commitEditGoal"
        @cancel="editingGoal = false"
      />
      <div v-else class="max-w-[86%] whitespace-pre-wrap break-words rounded-xl bg-primary px-3.5 py-2 text-[13px] leading-relaxed text-primary-foreground">
        {{ run.goal || '助手任务' }}
      </div>
      <CopilotMessageActions
        v-if="!editingGoal"
        class="opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100"
        :message-id="`assistant-goal-${run.id}`"
        variant="user"
        label-suffix="用户消息"
        :show-edit="isTerminal"
        :show-resend="isTerminal"
        :show-delete="isTerminal"
        :disabled="!!assistant.busy.value"
        @copy="copyText(run.goal)"
        @edit="editingGoal = true"
        @quote="emit('quote', run.goal)"
        @resend="rerun(run.goal)"
        @delete="assistant.reset()"
      />
    </div>

    <p v-if="assistant.error.value" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive" role="alert">
      {{ assistant.error.value }}
    </p>

    <template v-if="run">
      <!-- 助手一句话结论：人话，不展示状态码与流程表单 -->
      <div class="flex items-start gap-1.5">
        <span class="mt-0.5 grid h-5 w-5 shrink-0 place-items-center" :class="tone">
          <Loader2 v-if="busyCreating || isWorking" class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <CircleCheck v-else-if="run.status === 'completed'" class="h-3.5 w-3.5" aria-hidden="true" />
          <XCircle v-else-if="run.status === 'failed'" class="h-3.5 w-3.5" aria-hidden="true" />
          <Minus v-else-if="run.status === 'cancelled'" class="h-3.5 w-3.5" aria-hidden="true" />
          <Sparkles v-else class="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <p class="min-w-0 flex-1 text-[13px] leading-relaxed">{{ headline }}</p>
      </div>
      <p v-if="assistant.notice.value" class="pl-6 text-[11.5px] leading-relaxed text-muted-foreground">{{ assistant.notice.value }}</p>
      <!-- 助手这句话的工具栏：复制 / 引用常有，重新生成与删除等终态 -->
      <div class="pl-6">
        <CopilotMessageActions
          class="opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100"
          :message-id="`assistant-reply-${run.id}`"
          variant="assistant"
          label-suffix="助手回复"
          :show-regenerate="isTerminal"
          :show-delete="isTerminal"
          :disabled="!!assistant.busy.value"
          @copy="copyText(headline)"
          @quote="emit('quote', headline)"
          @regenerate="rerun(run.goal)"
          @delete="assistant.reset()"
        />
      </div>

      <!-- 需要用户拍板的卡直接留在对话里，不收起 -->
      <div v-if="run.confirmations.length || awaitingStep" class="grid gap-2 pl-6">
        <template v-for="conf in run.confirmations" :key="conf.id">
          <AssistantClarifyCard
            v-if="conf.type === 'clarification'"
            :confirmation="conf"
            :busy="assistant.busy.value === `answer:${conf.id}`"
            @answer="(answers) => assistant.answerClarification(conf, answers)"
          />
          <AssistantConfirmCard
            v-else
            :confirmation="conf"
            :quote="assistant.quote.value"
            :busy="assistant.busy.value === `decide:${conf.id}`"
            @decide="(approved, budget) => assistant.decideConfirmation(conf, approved, budget)"
          />
        </template>
        <div v-if="awaitingStep" class="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/50 bg-popover px-3 py-2.5 shadow-lg">
          <span class="min-w-0 flex-1 text-[12px] leading-relaxed">
            这一步要你点头：{{ awaitingStep.title }}（{{ awaitingStep.credits }} 积分）。也可以直接回复「批准」或「跳过」。
          </span>
          <button
            type="button" :disabled="!!assistant.busy.value"
            class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] transition-colors hover:bg-secondary disabled:opacity-60"
            @click="assistant.confirmStep(awaitingStep, false)"
          >跳过</button>
          <button
            type="button" :disabled="!!assistant.busy.value"
            class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
            @click="assistant.confirmStep(awaitingStep, true)"
          >{{ assistant.busy.value === `step:${awaitingStep.id}` ? '处理中…' : '批准这一步' }}</button>
        </div>
      </div>

      <!-- 过程：默认收起 -->
      <div class="pl-6">
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
          :aria-expanded="processOpen"
          @click="processOpen = !processOpen"
        >
          <ChevronDown class="h-3 w-3 shrink-0 transition-transform" :class="processOpen ? '' : '-rotate-90'" aria-hidden="true" />
          <span>过程 · 已完成 {{ doneCount }}/{{ run.steps.length }} 步 · 整单 {{ run.totalCredits }} 积分<template v-if="run.budgetCredits !== null && run.budgetCredits !== undefined"> · 预算 {{ run.budgetCredits }}</template> · {{ run.mode === 'one_shot' ? '一步到位' : '陪跑' }}</span>
        </button>

        <div v-show="processOpen" class="mt-1.5 grid gap-2 border-l border-border pl-3">
          <ol v-if="run.steps.length" class="grid gap-1" aria-label="助手过程步骤">
            <li v-for="step in run.steps" :key="step.id" class="grid gap-0.5 py-0.5">
              <div class="flex items-baseline gap-2 text-[12px]">
                <span class="shrink-0 font-mono text-[10.5px] text-muted-foreground">{{ step.idx + 1 }}</span>
                <span class="min-w-0 flex-1 truncate" :title="step.tool">{{ step.title }}</span>
                <span class="shrink-0 text-[10.5px] text-muted-foreground">{{ assistantExpertLabel(step) }}</span>
                <span class="shrink-0 tabular-nums text-muted-foreground">{{ step.credits }} 积分</span>
                <span class="shrink-0 text-[10.5px]" :class="statusTone(step.status)">{{ assistantStatusLabel(step.status) }}</span>
              </div>
              <p class="pl-5 text-[11px] text-muted-foreground">{{ assistantArgsSummary(step.args) }}</p>
              <p v-if="step.result?.error" class="pl-5 text-[11px] leading-relaxed text-destructive">{{ step.result.error }}</p>
              <p v-else-if="step.result?.note" class="pl-5 text-[11px] leading-relaxed text-muted-foreground">{{ step.result.note }}</p>
            </li>
          </ol>
          <p v-else class="text-[12px] text-muted-foreground">后端尚未返回计划步骤。</p>

          <div v-if="run.artifacts.length" class="grid gap-1">
            <p class="text-[11.5px] font-medium">产物</p>
            <ul class="grid gap-1">
              <li v-for="a in run.artifacts" :key="a.id" class="text-[11.5px] leading-relaxed text-muted-foreground">
                <span class="text-foreground">{{ assistantToolLabel(a.kind) || a.kind || '产物' }}</span>
                <template v-if="a.summary"> · {{ a.summary }}</template>
              </li>
            </ul>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="!isAssistantTerminal(run.status)"
              type="button" :disabled="!!assistant.busy.value"
              class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-60"
              @click="assistant.cancelRun()"
            >{{ assistant.busy.value === 'cancel' ? '取消中…' : '取消任务' }}</button>
            <button
              v-else
              type="button"
              class="inline-flex h-7 items-center rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              @click="assistant.reset()"
            >收起这轮</button>
          </div>

          <!-- 设置与记忆：默认不占对话版面 -->
          <div>
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
              :aria-expanded="settingsOpen"
              @click="settingsOpen = !settingsOpen"
            >
              <ChevronDown class="h-3 w-3 shrink-0 transition-transform" :class="settingsOpen ? '' : '-rotate-90'" aria-hidden="true" />
              设置与记忆（发布预授权 / 专家 / 项目记忆）
            </button>
            <div v-show="settingsOpen" class="mt-1.5 grid gap-2">
              <AssistantPublishPreauth />
              <AssistantExpertsPanel />
              <AssistantMemoryPanel />
            </div>
          </div>
        </div>
      </div>
    </template>
  </article>
</template>

<script setup lang="ts">
import { ChevronDown, CircleCheck, Loader2, Minus, Sparkles, XCircle } from 'lucide-vue-next';
import CopilotMessageActions from './CopilotMessageActions.vue';
import CopilotEditComposer from './CopilotEditComposer.vue';
import { notify } from '~/composables/useSession';
import {
  assistantArgsSummary, assistantExpertLabel, assistantStatusLabel, assistantToolLabel,
  isAssistantTerminal, useAssistantRun,
} from '~/composables/useAssistantRun';

const emit = defineEmits<{ (e: 'quote', text: string): void }>();
const assistant = useAssistantRun();
const editingGoal = ref(false);
const run = computed(() => assistant.run.value);
const processOpen = ref(false);
const settingsOpen = ref(false);

const busyCreating = computed(() => assistant.busy.value === 'create');
const isTerminal = computed(() => !!run.value && isAssistantTerminal(run.value.status));
const doneCount = computed(() => run.value?.steps.filter((s) => s.status === 'succeeded').length ?? 0);
const awaitingStep = computed(() => {
  const r = run.value;
  if (!r || r.status !== 'awaiting_step_confirmation') return null;
  return r.steps.find((s) => s.status === 'pending' && s.confirmRequired && s.idx === r.currentStep) ?? null;
});
const currentStep = computed(() => {
  const r = run.value;
  if (!r) return null;
  return r.steps.find((s) => s.status === 'running' || s.status === 'waiting_external')
    ?? r.steps[r.currentStep] ?? null;
});
const isWorking = computed(() => ['running', 'waiting_external'].includes(run.value?.status ?? ''));
const tone = computed(() => {
  const s = run.value?.status;
  if (s === 'completed') return 'text-success';
  if (s === 'failed') return 'text-destructive';
  if (s === 'cancelled') return 'text-muted-foreground';
  return 'text-primary';
});

const headline = computed(() => {
  const r = run.value;
  if (!r) return '';
  if (busyCreating.value) return '好，我来安排这条流水线…';
  switch (r.status) {
    case 'awaiting_clarification': return '开始前有几个问题想跟你确认，答完我就继续。';
    case 'awaiting_approval': return r.mode === 'one_shot'
      ? `计划排好了，整单 ${r.totalCredits} 积分。你批准预算后我就连续做完，超了会停下来问你。`
      : `计划排好了，整单 ${r.totalCredits} 积分。先批准预算，之后每一步动手前我还会问你。`;
    case 'awaiting_step_confirmation': return awaitingStep.value
      ? `前面都顺，下一站是「${awaitingStep.value.title}」，等你点头我就动手。`
      : '等你确认后继续。';
    case 'running':
    case 'waiting_external': return currentStep.value
      ? `正在做「${currentStep.value.title}」，做完自动往下走，你不用盯着。`
      : '正在执行，做完自动往下走。';
    case 'completed': {
      const arts = r.artifacts.map((a) => a.summary).filter(Boolean);
      return arts.length ? `做完了。${arts.join('；')}` : '做完了，产物在过程里可以展开看。';
    }
    case 'cancelled': return '已取消，后面的步骤都停了。想重来直接再说一遍目标就行。';
    case 'failed': {
      const failed = r.steps.find((s) => s.status === 'failed_final' || s.status === 'failed');
      return failed?.result?.error ? `这一步没做成：${failed.result.error}` : '中途失败了，原因在过程里，展开能看到。';
    }
    default: return '我来处理，进展会直接出现在这条对话里。';
  }
});

function statusTone(status: string): string {
  if (status === 'succeeded') return 'text-emerald-600 dark:text-emerald-500';
  if (status === 'failed_final' || status === 'failed') return 'text-destructive';
  if (status === 'running' || status === 'waiting_external') return 'text-primary';
  return 'text-muted-foreground';
}


async function copyText(text: string) {
  const value = (text ?? '').trim();
  if (!value) { notify('这条内容还没生成完，暂时没有可复制的文字'); return; }
  try {
    if (navigator?.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else {
      const ta = document.createElement('textarea');
      ta.value = value; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    notify('已复制');
  } catch { notify('复制失败'); }
}

/** 终态后按原模式/预算重新开始一轮（编辑重发与重新生成共用） */
async function rerun(goal: string) {
  const r = run.value;
  if (!r || !isAssistantTerminal(r.status) || assistant.busy.value) return;
  assistant.state.mode = r.mode;
  assistant.state.goal = goal.trim();
  assistant.state.budgetInput = r.budgetCredits != null ? String(r.budgetCredits) : '';
  assistant.state.publishEnabled = false;
  assistant.state.publishPlatforms = [];
  assistant.state.publishAccountIds = [];
  assistant.state.publishWindowStart = '';
  assistant.state.publishWindowEnd = '';
  await assistant.createRun();
}
function commitEditGoal(text: string) {
  editingGoal.value = false;
  void rerun(text);
}

onMounted(() => { void assistant.refresh(); });
</script>
