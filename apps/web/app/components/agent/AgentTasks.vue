<template>
  <div class="grid gap-4">
    <Panel title="全部委托" description="委托与流水线运行统一列表，多个委托并行不互斥">
      <template #actions>
        <Segmented v-model="filter" :options="filterOptions" aria-label="任务筛选" />
      </template>
      <div v-if="agent.loading && !agent.tasks.length"><SkeletonRows :count="3" /></div>
      <div v-else-if="visibleTasks.length" class="grid gap-2">
        <article
          v-for="t in visibleTasks" :key="t.id"
          class="rounded-xl border border-border px-3.5 py-3"
          :class="expandedId === String(t.id) && 'border-primary/40'"
        >
          <button type="button" class="flex w-full flex-wrap items-center gap-2 text-left" @click="toggle(t)">
            <span
              class="h-2 w-2 shrink-0 rounded-full"
              :class="isAgentRunning(t.status) ? 'animate-pulse bg-primary' : t.status === 'completed' ? 'bg-emerald-500' : /failed/.test(t.status) ? 'bg-destructive' : 'bg-muted-foreground/50'"
              aria-hidden="true"
            />
            <span class="min-w-0 flex-1">
              <strong class="block truncate text-[13.5px]">{{ t.goal }}</strong>
              <small class="text-[11.5px] text-muted-foreground">
                {{ agentStatusLabel(t.status) }} · {{ fmtAgentTime(t.created_at) }}
                <span v-if="t.source && t.source !== 'manual'"> · {{ sourceLabel(t.source) }}</span>
              </small>
            </span>
            <span v-if="t.pending_confirmations" class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">待确认 {{ t.pending_confirmations }}</span>
            <span class="text-[12px] tabular-nums text-muted-foreground">已花 {{ t.spent_credits || 0 }} 分</span>
            <ChevronDown class="h-4 w-4 shrink-0 text-muted-foreground transition-transform" :class="expandedId === String(t.id) && 'rotate-180'" />
          </button>
          <div v-if="expandedId === String(t.id)" class="mt-3 border-t border-border pt-3">
            <AgentTaskDetail :task-id="String(t.id)" />
          </div>
        </article>
      </div>
      <p v-else class="text-[13px] text-muted-foreground">暂无委托。去对话交代一句，或在下方建定时委托。</p>

      <div v-if="pipelines.runningTasks.length" class="mt-4 border-t border-border pt-3">
        <h3 class="mb-2 text-[12.5px] font-semibold">流水线生成任务</h3>
        <div class="grid gap-1.5">
          <button
            v-for="t in pipelines.runningTasks" :key="t.key" type="button"
            class="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-[12.5px] transition-colors hover:bg-secondary/60"
            :disabled="!t.href"
            @click="t.href && navigateTo(t.href)"
          >
            <span class="min-w-0 flex-1 truncate">{{ t.name }}</span>
            <span class="text-muted-foreground">{{ t.status }}</span>
            <span v-if="t.progress != null" class="tabular-nums text-muted-foreground">{{ Math.round(t.progress) }}%</span>
          </button>
        </div>
      </div>
      <p class="mt-3 text-[11.5px] text-muted-foreground">
        生成记录在<a class="text-primary hover:underline" href="/records" @click.prevent="navigateTo('/records')">产物视图</a>查看；批量与定时已并入本页。
      </p>
    </Panel>

    <div class="grid gap-4 lg:grid-cols-2">
      <Panel title="定时委托" description="模板化创建，带预算与自主等级，不开放任意 cron">
        <form class="grid gap-2" @submit.prevent="createSchedule">
          <Segmented v-model="scheduleForm.template" :options="templateOptions" aria-label="定时模板" />
          <div class="grid gap-2 sm:grid-cols-2">
            <Input v-model="scheduleForm.keyword" placeholder="关键词（可选）" aria-label="关键词" />
            <Input v-model="scheduleForm.time" placeholder="08:30" aria-label="时间" />
            <Input v-model="scheduleForm.budget_credits" type="number" min="0" placeholder="预算上限（积分）" aria-label="预算上限（积分）" />
            <Segmented v-model="scheduleForm.autonomy_level" :options="AUTONOMY_OPTIONS" aria-label="定时自主等级" />
          </div>
          <Button type="submit" variant="primary" class="justify-self-start" :disabled="creatingSchedule">
            <Loader2 v-if="creatingSchedule" class="h-4 w-4 animate-spin" />{{ creatingSchedule ? '创建中…' : '创建定时委托' }}
          </Button>
        </form>
        <ul v-if="agent.schedules.length" class="mt-3 grid gap-2">
          <li v-for="s in agent.schedules" :key="s.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-[12.5px]">
            <span class="min-w-0 flex-1">
              <strong class="block truncate">{{ scheduleLabel(s) }}</strong>
              <small class="text-muted-foreground">
                {{ s.cadence === 'weekly' ? '每周' : '每日' }} {{ s.time }} · 预算 {{ s.budget_credits }} 分
                <span v-if="s.last_result"> · 上次 {{ s.last_result }}</span>
              </small>
            </span>
            <Switch :model-value="Boolean(s.enabled)" :label="`启用${scheduleLabel(s)}`" @update:model-value="(v) => toggleSchedule(s, v)" />
          </li>
        </ul>
        <p v-if="scheduleError" class="mt-2 text-[12px] text-destructive" role="alert">{{ scheduleError }}</p>
      </Panel>

      <Panel title="授权与暂停" description="发布永不默认全自动；授权可一键撤销">
        <div class="grid gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[12.5px] text-muted-foreground">默认自主等级</span>
            <Segmented v-model="authForm.autonomy_level" :options="AUTONOMY_OPTIONS" aria-label="默认自主等级" />
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            <label class="grid gap-1 text-[12px] text-muted-foreground">
              单任务预算上限（积分）
              <Input v-model="authForm.budget_cap_credits" type="number" min="0" aria-label="单任务预算上限（积分）" />
            </label>
            <label class="grid gap-1 text-[12px] text-muted-foreground">
              单日花费上限（积分）
              <Input v-model="authForm.daily_cap_credits" type="number" min="0" aria-label="单日花费上限（积分）" />
            </label>
          </div>
          <p class="text-[12px] leading-relaxed text-muted-foreground">
            今日已花 {{ agent.spent_today_credits }} 积分。发布预授权默认关闭，只能逐条确认或单次任务内显式预授权。
          </p>
          <ul v-if="activeAuthorizations.length" class="grid gap-1.5 text-[12px] text-muted-foreground">
            <li v-for="a in activeAuthorizations" :key="a.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
              <span class="min-w-0 flex-1">{{ authorizationLabel(a) }}</span>
              <Button size="sm" variant="ghost" :disabled="savingAuth" @click="revoke(a)">撤销</Button>
            </li>
          </ul>
          <div class="flex flex-wrap gap-2">
            <Button variant="primary" :disabled="savingAuth" @click="saveAuth">
              <Loader2 v-if="savingAuth" class="h-4 w-4 animate-spin" />{{ savingAuth ? '保存中…' : '保存授权' }}
            </Button>
            <Button variant="destructive" :disabled="agent.isBusy('agent:pause')" @click="agent.setPaused(!agent.agent.paused)">
              <Loader2 v-if="agent.isBusy('agent:pause')" class="h-4 w-4 animate-spin" />
              {{ agent.agent.paused ? '恢复我的 Agent' : '暂停我的 Agent' }}
            </Button>
          </div>
          <p v-if="authError" class="text-[12px] text-destructive" role="alert">{{ authError }}</p>
        </div>
      </Panel>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ChevronDown, Loader2 } from 'lucide-vue-next';
import { agentStatusLabel, fmtAgentTime, isAgentRunning, useAgentStore, AUTONOMY_OPTIONS, type AutonomyLevel } from '~/stores/agent';
import { usePipelinesStore } from '~/stores/pipelines';

const props = defineProps<{ focusTaskId?: string }>();
const agent = useAgentStore();
const pipelines = usePipelinesStore();
const filter = ref('all');
const filterOptions = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '进行中' },
  { key: 'attention', label: '待处理' },
  { key: 'done', label: '已结束' },
];
const visibleTasks = computed(() => agent.tasks.filter((t: any) => {
  if (filter.value === 'running') return isAgentRunning(t.status);
  if (filter.value === 'attention') return Number(t.pending_confirmations) > 0 || /failed|awaiting/.test(t.status);
  if (filter.value === 'done') return ['completed', 'cancelled', 'failed', 'failed_final'].includes(t.status);
  return true;
}));
const expandedId = ref('');
async function toggle(t: any) {
  const id = String(t.id);
  expandedId.value = expandedId.value === id ? '' : id;
  if (expandedId.value) await agent.refreshTaskDetail(id).catch(() => null);
}
const sourceLabel = (s: string) => ({ schedule: '定时委托', event: '主动建议', goal: '目标缺口' } as any)[s] ?? s;

const templateOptions = [
  { key: 'daily_briefing', label: '每日简报' },
  { key: 'weekly_review', label: '每周复盘' },
  { key: 'scheduled_draft', label: '定时备稿' },
  { key: 'topic_watch', label: '选题盯守' },
];
const scheduleForm = reactive({
  template: 'daily_briefing', keyword: '', time: '08:30',
  budget_credits: '50', autonomy_level: 'semi_auto' as AutonomyLevel,
});
const creatingSchedule = ref(false);
const scheduleError = ref('');
const scheduleLabel = (s: any) => String(s.title || '').trim()
  || `${templateOptions.find((o) => o.key === s.template)?.label ?? s.template}${s.keyword ? ` · ${s.keyword}` : ''}`;
async function createSchedule() {
  creatingSchedule.value = true;
  scheduleError.value = '';
  try {
    await agent.createSchedule({
      template: scheduleForm.template,
      keyword: scheduleForm.keyword.trim(),
      time: scheduleForm.time.trim() || '08:30',
      budget_credits: Math.max(0, Math.floor(Number(scheduleForm.budget_credits) || 0)),
      autonomy_level: scheduleForm.autonomy_level,
      cadence: scheduleForm.template === 'weekly_review' ? 'weekly' : 'daily',
    });
    notify('定时委托已创建，到点自动备稿到待发布');
  } catch (e: any) { scheduleError.value = e?.message ?? '创建失败'; }
  finally { creatingSchedule.value = false; }
}
async function toggleSchedule(s: any, enabled: boolean) {
  try { await agent.updateSchedule(String(s.id), { enabled }); }
  catch (e: any) { scheduleError.value = e?.message ?? '操作失败'; }
}

const authForm = reactive({
  autonomy_level: 'semi_auto' as AutonomyLevel,
  budget_cap_credits: '100',
  daily_cap_credits: '300',
});
const savingAuth = ref(false);
const authError = ref('');
const activeAuthorizations = computed(() =>
  agent.authorizations.filter((a: any) => a.enabled !== false && a.enabled !== 0 && !a.revoked_at));
const authorizationLabel = (a: any) => {
  const action = ({ spend: '花钱', run_pipeline: '跑流水线', schedule: '定时委托', proactive: '主动建议' } as any)[a.action_type] ?? a.action_type;
  return `${action} · 单任务上限 ${a.budget_cap_credits ?? '—'} 分 · 单日 ${a.daily_cap_credits ?? '—'} 分`;
};
async function saveAuth() {
  savingAuth.value = true;
  authError.value = '';
  try {
    const existing = activeAuthorizations.value.find((a: any) => a.action_type === 'run_pipeline');
    await agent.saveAuthorizations({
      autonomy_level: authForm.autonomy_level,
      authorizations: [{
        ...(existing?.id ? { id: existing.id } : {}),
        action_type: 'run_pipeline',
        budget_cap_credits: Math.max(0, Math.floor(Number(authForm.budget_cap_credits) || 0)),
        daily_cap_credits: Math.max(0, Math.floor(Number(authForm.daily_cap_credits) || 0)),
        autonomy_level: authForm.autonomy_level,
        enabled: true,
      }],
    });
    agent.autonomy_level = authForm.autonomy_level;
    notify('授权已保存，后端按此封顶');
  } catch (e: any) { authError.value = e?.message ?? '保存失败'; }
  finally { savingAuth.value = false; }
}
async function revoke(a: any) {
  savingAuth.value = true;
  authError.value = '';
  try {
    await agent.saveAuthorizations({
      authorizations: [{ ...a, enabled: false, revoked: true }],
    });
    notify('授权已撤销');
  } catch (e: any) { authError.value = e?.message ?? '撤销失败'; }
  finally { savingAuth.value = false; }
}

onMounted(async () => {
  await Promise.allSettled([agent.refreshTasks(), agent.refreshSchedules(), agent.refreshAuthorizations()]);
  const existing = activeAuthorizations.value.find((a: any) => a.action_type === 'run_pipeline');
  if (existing) {
    authForm.budget_cap_credits = String(existing.budget_cap_credits ?? authForm.budget_cap_credits);
    authForm.daily_cap_credits = String(existing.daily_cap_credits ?? authForm.daily_cap_credits);
    if (existing.autonomy_level) authForm.autonomy_level = existing.autonomy_level;
  }
  if (agent.agent.autonomy_level) authForm.autonomy_level = agent.agent.autonomy_level;
  if (props.focusTaskId) {
    expandedId.value = props.focusTaskId;
    await agent.refreshTaskDetail(props.focusTaskId).catch(() => null);
  }
});
watch(() => props.focusTaskId, async (id) => {
  if (!id) return;
  expandedId.value = id;
  await agent.refreshTaskDetail(id).catch(() => null);
});
</script>
