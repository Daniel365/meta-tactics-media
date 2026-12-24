<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-hidden" data-assistant-panel>
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3">
      <div class="grid gap-3">
        <!-- 模式 + 目标 -->
        <section class="grid gap-2.5 rounded-xl border border-border bg-secondary/20 p-3">
          <div class="flex items-center justify-between gap-3">
            <div class="flex items-center gap-0.5 rounded-lg border border-border bg-background/60 p-0.5" role="tablist" aria-label="助手模式">
              <button
                type="button" role="tab" :aria-selected="assistant.mode.value === 'companion'"
                class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
                :class="assistant.mode.value === 'companion' ? 'bg-primary/10 text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="assistant.setMode('companion')"
              >陪跑</button>
              <button
                type="button" role="tab" :aria-selected="assistant.mode.value === 'one_shot'"
                class="rounded-md px-2.5 py-1 text-[11.5px] transition-colors"
                :class="assistant.mode.value === 'one_shot' ? 'bg-primary/10 text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="assistant.setMode('one_shot')"
              >一步到位</button>
            </div>
            <span class="flex shrink-0 items-center gap-1.5 text-[10.5px] text-muted-foreground" :title="`实时连接：${realtime.statusLabel}${realtime.connected ? '' : '，数据可能延迟'}`">
              <span class="h-1.5 w-1.5 rounded-full" :class="realtime.connected ? 'bg-emerald-500' : 'bg-amber-500'" />
              {{ realtime.statusLabel }}
            </span>
          </div>
          <p class="text-[11px] leading-relaxed text-muted-foreground">
            {{ assistant.mode.value === 'companion'
              ? '陪跑：选题→成稿→成片→封面逐阶段确认，发布只预览不发布。'
              : '一步到位：先批准整单报价与预算上限，预算内连续执行，超预算暂停。' }}
          </p>
          <textarea
            v-model="assistant.state.goal"
            rows="2"
            class="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-2 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground/70 focus:border-primary/50"
            placeholder="说清目标，例如：做一期讲 AI 编程工具的短视频"
            aria-label="助手目标"
          />
          <!-- 发布预授权：默认关闭，勾选后选平台/账号/时间窗，仅本次运行 -->
          <AssistantPublishPreauth />
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              预算上限
              <input
                v-model="assistant.state.budgetInput"
                type="number" min="0" inputmode="numeric"
                class="h-7 w-24 rounded-md border border-border bg-background px-2 text-right text-[12px] tabular-nums outline-none focus:border-primary/50"
                placeholder="留空待批准"
                aria-label="预算上限（积分，可留空）"
              />
              积分
            </label>
            <span class="flex-1" />
            <button
              v-if="assistant.run.value"
              type="button"
              class="inline-flex h-7 items-center rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              @click="assistant.reset()"
            >新建</button>
            <button
              type="button"
              :disabled="!!assistant.busy.value || !assistant.state.goal.trim()"
              class="inline-flex h-7 items-center rounded-md bg-primary px-3 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              @click="assistant.createRun()"
            >{{ assistant.busy.value === 'create' ? '创建中…' : '开始' }}</button>
          </div>
        </section>

        <p v-if="assistant.error.value" class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] leading-relaxed text-destructive" role="alert">
          {{ assistant.error.value }}
        </p>
        <p v-else-if="assistant.notice.value" class="rounded-lg border border-border bg-secondary/30 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          {{ assistant.notice.value }}
        </p>

        <!-- run 状态 + 计划 -->
        <section v-if="run" class="grid gap-2.5">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <strong class="min-w-0 flex-1 truncate text-[13px]" :title="run.goal">{{ run.goal || '助手任务' }}</strong>
            <span class="rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
              {{ run.mode === 'one_shot' ? '一步到位' : '陪跑' }} · {{ assistantStatusLabel(run.status) }}
            </span>
            <span class="text-[11px] tabular-nums text-muted-foreground">
              整单 {{ run.totalCredits }} 积分<template v-if="run.budgetCredits !== null && run.budgetCredits !== undefined"> · 预算 {{ run.budgetCredits }}</template>
            </span>
            <button
              v-if="!isAssistantTerminal(run.status)"
              type="button"
              :disabled="!!assistant.busy.value"
              class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-60"
              @click="assistant.cancelRun()"
            >{{ assistant.busy.value === 'cancel' ? '取消中…' : '取消任务' }}</button>
          </div>

          <ol v-if="run.steps.length" class="grid gap-1.5" aria-label="计划步骤">
            <li
              v-for="step in run.steps"
              :key="step.id"
              class="rounded-xl border border-border bg-background/60 px-3 py-2"
              :class="step.status === 'failed_final' ? 'border-destructive/40' : ''"
            >
              <div class="flex items-baseline gap-2">
                <span class="shrink-0 font-mono text-[10.5px] text-muted-foreground">{{ step.idx + 1 }}</span>
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1.5">
                    <span class="min-w-0 truncate text-[12.5px] font-medium" :title="step.tool">{{ step.title }}</span>
                    <span class="shrink-0 rounded border border-primary/30 bg-primary/10 px-1.5 py-px text-[10px] text-primary" :title="`本阶段专家：${assistantExpertLabel(step)}`">{{ assistantExpertLabel(step) }}</span>
                  </span>
                  <span class="block truncate text-[11px] text-muted-foreground">{{ assistantArgsSummary(step.args) }}</span>
                </span>
                <span class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{{ step.credits }} 积分</span>
                <span class="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10.5px]" :class="statusTone(step.status)">
                  {{ assistantStatusLabel(step.status) }}
                </span>
              </div>
              <p v-if="step.result?.error" class="mt-1 text-[11px] leading-relaxed text-destructive">{{ step.result.error }}</p>
              <p v-else-if="step.result?.note" class="mt-1 text-[11px] leading-relaxed text-muted-foreground">{{ step.result.note }}</p>

              <!-- 逐阶段确认卡：当前待确认的写/扣费步骤 -->
              <div v-if="isAwaitingStep(step)" class="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
                <span class="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
                  本阶段需确认：{{ step.title }}（{{ step.credits }} 积分）
                </span>
                <button
                  type="button"
                  :disabled="!!assistant.busy.value"
                  class="inline-flex h-7 items-center rounded-md border border-border bg-background px-2.5 text-[11.5px] transition-colors hover:bg-secondary disabled:opacity-60"
                  @click="assistant.confirmStep(step, false)"
                >跳过</button>
                <button
                  type="button"
                  :disabled="!!assistant.busy.value"
                  class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
                  @click="assistant.confirmStep(step, true)"
                >{{ assistant.busy.value === `step:${step.id}` ? '处理中…' : '批准本阶段' }}</button>
              </div>
            </li>
          </ol>
          <p v-else class="text-[12px] text-muted-foreground">后端尚未返回计划步骤。</p>

          <!-- 确认卡：澄清合并卡 / 整单预算卡 / 通用卡 -->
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

          <!-- 产物 -->
          <div v-if="run.artifacts.length" class="grid gap-1.5">
            <h3 class="text-[12px] font-medium">产物</h3>
            <ul class="grid gap-1.5">
              <li v-for="a in run.artifacts" :key="a.id" class="rounded-xl border border-border bg-secondary/20 px-3 py-2">
                <span class="block text-[12px] font-medium">{{ assistantToolLabel(a.kind) || a.kind || '产物' }}</span>
                <span v-if="a.summary" class="block text-[11.5px] leading-relaxed text-muted-foreground">{{ a.summary }}</span>
                <span v-if="a.refId" class="block font-mono text-[10.5px] text-muted-foreground">引用 {{ a.refId }}</span>
              </li>
            </ul>
          </div>
        </section>

        <p v-else class="px-1 py-4 text-center text-[12px] leading-relaxed text-muted-foreground">
          填写目标后开始。陪跑逐阶段确认，一步到位先批准整单预算；所有扣分以后端报价与结算为准。
        </p>

        <!-- 专家子 agent + 项目记忆（P1） -->
        <AssistantExpertsPanel />
        <AssistantMemoryPanel />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  assistantArgsSummary, assistantExpertLabel, assistantStatusLabel, assistantToolLabel, isAssistantTerminal,
  useAssistantRun, type AssistantStep,
} from '~/composables/useAssistantRun';
import { useRealtimeStore } from '~/stores/realtime';

const assistant = useAssistantRun();
const realtime = useRealtimeStore();
const run = computed(() => assistant.run.value);

function isAwaitingStep(step: AssistantStep): boolean {
  const r = run.value;
  if (!r || r.status !== 'awaiting_step_confirmation') return false;
  return step.status === 'pending' && step.confirmRequired && step.idx === r.currentStep;
}
function statusTone(status: string): string {
  if (status === 'succeeded') return 'text-emerald-600 dark:text-emerald-500';
  if (status === 'failed_final' || status === 'failed') return 'text-destructive';
  if (status === 'running' || status === 'waiting_external') return 'text-primary';
  return 'text-muted-foreground';
}

onMounted(() => { void assistant.refresh(); });
</script>
