<template>
  <div class="grid gap-4">
    <Panel v-if="showColdStart" title="3 分钟让它认识你" description="赛道、平台、受众、风格、节奏、预算偏好。可跳过，之后一次只问一个问题补齐。">
      <form class="grid gap-2 sm:grid-cols-2" @submit.prevent="saveColdStart">
        <Input v-model="cold.track" placeholder="赛道，例如：健身器材口播" aria-label="赛道" />
        <Input v-model="cold.platforms" placeholder="主平台，例如：小红书+公众号" aria-label="主平台" />
        <Input v-model="cold.audience" placeholder="受众，例如：25-35 岁上班族" aria-label="受众" />
        <Input v-model="cold.style" placeholder="风格，例如：口语、短句、先结论" aria-label="风格" />
        <Input v-model="cold.cadence" placeholder="节奏，例如：每周 3 条" aria-label="节奏" />
        <Input v-model="cold.budget" placeholder="预算偏好，例如：单条别超 50 分" aria-label="预算偏好" />
        <div class="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" :disabled="savingCold">
            <Loader2 v-if="savingCold" class="h-4 w-4 animate-spin" />{{ savingCold ? '保存中…' : '保存，让它记住' }}
          </Button>
          <Button variant="ghost" :disabled="savingCold" @click="skipColdStart">跳过</Button>
        </div>
      </form>
      <p v-if="coldError" class="mt-2 text-[12px] text-destructive" role="alert">{{ coldError }}</p>
    </Panel>

    <div class="grid gap-4 lg:grid-cols-2">
      <Panel title="目标" description="长期定位与可计数的周期目标">
        <form class="grid gap-2" @submit.prevent="createGoal">
          <Input v-model="goalForm.title" placeholder="目标，例如：每周 3 条小红书+1 条公众号" aria-label="目标" />
          <div class="grid gap-2 sm:grid-cols-3">
            <Input v-model="goalForm.target_count" type="number" min="0" placeholder="目标条数" aria-label="目标条数" />
            <Input v-model="goalForm.platform" placeholder="平台（可选）" aria-label="平台" />
            <Segmented v-model="goalForm.period" :options="periodOptions" aria-label="周期" />
          </div>
          <Button type="submit" variant="primary" class="justify-self-start" :disabled="creatingGoal || !goalForm.title.trim()">
            <Loader2 v-if="creatingGoal" class="h-4 w-4 animate-spin" />{{ creatingGoal ? '创建中…' : '添加目标' }}
          </Button>
        </form>
        <ul v-if="agent.goals.length" class="mt-3 grid gap-2">
          <li v-for="g in agent.goals" :key="g.id" class="rounded-lg border border-border px-3 py-2.5">
            <div class="flex flex-wrap items-baseline gap-2 text-[13px]">
              <strong class="min-w-0 flex-1 truncate">{{ g.title }}</strong>
              <span class="tabular-nums text-muted-foreground">
                {{ g.progress?.current_count ?? g.current_count ?? 0 }}/{{ g.target_count || '—' }}
                · {{ periodLabel(g.period) }}
              </span>
            </div>
            <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
              <div class="h-full rounded-full bg-primary" :style="{ width: `${goalPct(g)}%` }" />
            </div>
            <div class="mt-2 flex flex-wrap gap-1.5">
              <Button size="sm" variant="ghost" @click="bumpGoal(g, 1)">记一条完成</Button>
              <Button size="sm" variant="ghost" @click="archiveGoal(g)">归档</Button>
            </div>
          </li>
        </ul>
        <p v-else class="mt-3 text-[13px] text-muted-foreground">还没有目标。</p>
        <p v-if="goalError" class="mt-2 text-[12px] text-destructive" role="alert">{{ goalError }}</p>
      </Panel>

      <Panel title="资产" description="数字人、音色、技能、插件与模型，Agent 委托时会引用">
        <div class="grid gap-1.5">
          <button
            v-for="a in assets" :key="a.to" type="button"
            class="flex items-center gap-2 rounded-lg border border-border px-3 py-2.5 text-left transition-colors hover:bg-secondary/60"
            @click="navigateTo(a.to)"
          >
            <span class="min-w-0 flex-1">
              <strong class="block text-[13px]">{{ a.label }}</strong>
              <small class="text-[11.5px] text-muted-foreground">{{ a.hint }}</small>
            </span>
            <ArrowUpRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          </button>
        </div>
        <Button variant="outline" class="mt-3" :disabled="agent.isBusy('agent:review')" @click="reviewWriteback">
          <Loader2 v-if="agent.isBusy('agent:review')" class="h-4 w-4 animate-spin" />
          {{ agent.isBusy('agent:review') ? '复盘中…' : '复盘回写偏好与下周计划' }}
        </Button>
        <p class="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">复盘结论先成候选记忆，你确认后才生效，不偷学。</p>
      </Panel>
    </div>

    <Panel title="它记得的事" description="显式写入或你确认后才生效；可编辑、可删除，默认私有">
      <template #actions>
        <Button size="sm" variant="outline" @click="showAdd = !showAdd">{{ showAdd ? '收起' : '记一条' }}</Button>
      </template>
      <form v-if="showAdd" class="mb-3 grid gap-2 rounded-lg border border-border p-3" @submit.prevent="addMemory">
        <Segmented v-model="memoryForm.layer" :options="layerOptions" aria-label="记忆层" />
        <Input v-model="memoryForm.key" placeholder="名称，例如：标题偏好" aria-label="名称" />
        <Textarea v-model="memoryForm.value" rows="2" placeholder="内容，例如：标题先给结论，不用感叹号" aria-label="内容" />
        <Button type="submit" variant="primary" class="justify-self-start" :disabled="addingMemory || !memoryForm.value.trim()">
          <Loader2 v-if="addingMemory" class="h-4 w-4 animate-spin" />{{ addingMemory ? '保存中…' : '保存记忆' }}
        </Button>
      </form>

      <div v-if="agent.candidateMemories.length" class="mb-3 grid gap-2">
        <h3 class="text-[12.5px] font-semibold">候选记忆（确认后生效）</h3>
        <article v-for="m in agent.candidateMemories" :key="m.id" class="rounded-lg border border-amber-500/40 px-3 py-2.5">
          <p class="text-[13px]"><strong>{{ memoryTitle(m) }}</strong> · {{ memoryText(m) }}</p>
          <p class="mt-0.5 text-[11.5px] text-muted-foreground">{{ layerLabel(m.layer) }} · 来源 {{ m.source || '推测' }}</p>
          <div class="mt-2 flex gap-2">
            <Button size="sm" variant="primary" @click="confirmCandidate(m, true)">记住这条</Button>
            <Button size="sm" variant="ghost" @click="confirmCandidate(m, false)">不要</Button>
          </div>
        </article>
      </div>

      <div v-if="agent.activeMemories.length" class="grid gap-2">
        <article v-for="m in agent.activeMemories" :key="m.id" class="rounded-lg border border-border px-3 py-2.5">
          <template v-if="editingId === String(m.id)">
            <div class="grid gap-2">
              <Segmented v-model="editForm.layer" :options="layerOptions" aria-label="记忆层" />
              <Textarea v-model="editForm.value" rows="2" aria-label="记忆内容" />
              <div class="flex gap-2">
                <Button size="sm" variant="primary" :disabled="savingEdit" @click="saveEdit(m)">
                  <Loader2 v-if="savingEdit" class="h-3.5 w-3.5 animate-spin" />保存
                </Button>
                <Button size="sm" variant="ghost" :disabled="savingEdit" @click="editingId = ''">取消</Button>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="flex flex-wrap items-start gap-2">
              <div class="min-w-0 flex-1">
                <p class="text-[13px] leading-relaxed"><strong>{{ memoryTitle(m) }}</strong> · {{ memoryText(m) }}</p>
                <p class="mt-0.5 text-[11.5px] text-muted-foreground">
                  {{ layerLabel(m.layer) }} · {{ m.workspace_id ? '本工作台' : '跨工作台' }}
                  <span v-if="m.source"> · 来源 {{ m.source }}</span>
                </p>
              </div>
              <Button size="sm" variant="ghost" @click="startEdit(m)">编辑</Button>
              <Button size="sm" variant="ghost" class="text-destructive" @click="removeMemory(m)">删除</Button>
            </div>
          </template>
        </article>
      </div>
      <p v-else class="text-[13px] text-muted-foreground">还没有记忆。完成上方冷启动，或点「记一条」。</p>
      <p v-if="memoryError" class="mt-2 text-[12px] text-destructive" role="alert">{{ memoryError }}</p>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { ArrowUpRight, Loader2 } from 'lucide-vue-next';
import { useAgentStore } from '~/stores/agent';

const agent = useAgentStore();
const assets = [
  { label: '数字人', hint: '形象与出片授权', to: '/digital-humans' },
  { label: '音色', hint: '口播音色与默认音色', to: '/voices' },
  { label: '技能', hint: '挂载到创作环节的技能', to: '/skills' },
  { label: '插件', hint: '你自己安装的插件中心', to: '/plugins' },
  { label: '我的模型', hint: 'BYOK 供应商与本地桥', to: '/models' },
];
const layerOptions = [
  { key: 'identity', label: '身份' },
  { key: 'goal', label: '目标' },
  { key: 'preference', label: '偏好' },
  { key: 'fact', label: '事实' },
];
const layerLabel = (l: string) => layerOptions.find((o) => o.key === l)?.label ?? l;
const periodOptions = [
  { key: 'weekly', label: '每周' },
  { key: 'monthly', label: '每月' },
  { key: 'quarterly', label: '每季' },
];
const periodLabel = (p: string) => periodOptions.find((o) => o.key === p)?.label ?? p;
const goalPct = (g: any) => {
  const target = Number(g.target_count) || 0;
  if (!target) return 0;
  return Math.min(100, Math.round(((Number(g.progress?.current_count ?? g.current_count) || 0) / target) * 100));
};
const memoryTitle = (m: any) => String(m.key ?? m.title ?? '记忆');
const memoryText = (m: any) => {
  const v = m.value;
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    if (Array.isArray(v.recommendations)) return v.recommendations.join('；');
    return Object.entries(v).map(([k, val]) => `${k}：${typeof val === 'object' ? JSON.stringify(val) : val}`).join(' · ');
  }
  return String(v ?? '');
};

/* 冷启动 */
const COLD_KEY = 'metadream:agent-cold-start:v1';
const coldDone = ref(true);
const cold = reactive({ track: '', platforms: '', audience: '', style: '', cadence: '', budget: '' });
const savingCold = ref(false);
const coldError = ref('');
const showColdStart = computed(() => !coldDone.value && !agent.memories.some((m: any) => m.layer === 'identity'));
function skipColdStart() {
  coldDone.value = true;
  try { localStorage.setItem(COLD_KEY, 'skipped'); } catch { /* noop */ }
}
async function saveColdStart() {
  savingCold.value = true;
  coldError.value = '';
  try {
    const entries: Array<[string, string]> = [
      ['赛道', cold.track], ['主平台', cold.platforms], ['受众', cold.audience],
      ['风格', cold.style], ['节奏', cold.cadence], ['预算偏好', cold.budget],
    ];
    for (const [key, value] of entries) {
      if (!value.trim()) continue;
      await agent.createMemory({ layer: 'identity', scope: 'identity', key, value: value.trim(), source: 'cold_start' });
    }
    coldDone.value = true;
    try { localStorage.setItem(COLD_KEY, 'done'); } catch { /* noop */ }
    notify('已记住，之后的委托会带上这些');
  } catch (e: any) { coldError.value = e?.message ?? '保存失败'; }
  finally { savingCold.value = false; }
}

/* 目标 */
const goalForm = reactive({ title: '', target_count: '3', platform: '', period: 'weekly' });
const creatingGoal = ref(false);
const goalError = ref('');
async function createGoal() {
  creatingGoal.value = true;
  goalError.value = '';
  try {
    await agent.createGoal({
      title: goalForm.title.trim(),
      target_count: Math.max(0, Math.floor(Number(goalForm.target_count) || 0)),
      platform: goalForm.platform.trim(),
      period: goalForm.period,
    });
    goalForm.title = '';
  } catch (e: any) { goalError.value = e?.message ?? '创建失败'; }
  finally { creatingGoal.value = false; }
}
async function bumpGoal(g: any, delta: number) {
  try {
    await agent.updateGoal(String(g.id), {
      current_count: Math.max(0, (Number(g.current_count) || 0) + delta),
    });
  } catch (e: any) { goalError.value = e?.message ?? '操作失败'; }
}
async function archiveGoal(g: any) {
  try { await agent.updateGoal(String(g.id), { status: 'archived' }); }
  catch (e: any) { goalError.value = e?.message ?? '操作失败'; }
}

/* 记忆 CRUD：编辑中不被后台刷新覆盖（本地表单独立） */
const showAdd = ref(false);
const memoryForm = reactive({ layer: 'preference', key: '', value: '' });
const addingMemory = ref(false);
const memoryError = ref('');
async function addMemory() {
  addingMemory.value = true;
  memoryError.value = '';
  try {
    await agent.createMemory({
      layer: memoryForm.layer, scope: memoryForm.layer,
      key: memoryForm.key.trim() || '偏好', value: memoryForm.value.trim(), source: 'manual',
    });
    memoryForm.key = '';
    memoryForm.value = '';
    showAdd.value = false;
  } catch (e: any) { memoryError.value = e?.message ?? '保存失败'; }
  finally { addingMemory.value = false; }
}
const editingId = ref('');
const editForm = reactive({ layer: 'preference', value: '' });
const savingEdit = ref(false);
function startEdit(m: any) {
  editingId.value = String(m.id);
  editForm.layer = String(m.layer ?? 'preference');
  editForm.value = memoryText(m);
}
async function saveEdit(m: any) {
  savingEdit.value = true;
  memoryError.value = '';
  try {
    await agent.updateMemory(String(m.id), { layer: editForm.layer, value: editForm.value.trim(), status: 'active' });
    editingId.value = '';
  } catch (e: any) { memoryError.value = e?.message ?? '保存失败'; }
  finally { savingEdit.value = false; }
}
async function removeMemory(m: any) {
  memoryError.value = '';
  try { await agent.deleteMemory(String(m.id)); }
  catch (e: any) { memoryError.value = e?.message ?? '删除失败'; }
}
async function confirmCandidate(m: any, keep: boolean) {
  memoryError.value = '';
  try {
    if (keep) await agent.updateMemory(String(m.id), { status: 'active' });
    else await agent.deleteMemory(String(m.id));
  } catch (e: any) { memoryError.value = e?.message ?? '操作失败'; }
}
async function reviewWriteback() {
  memoryError.value = '';
  try {
    await agent.reviewWriteback();
    notify('复盘完成，候选记忆与下周建议在收件箱');
  } catch (e: any) { memoryError.value = e?.message ?? '复盘失败'; }
}

onMounted(async () => {
  try { coldDone.value = Boolean(localStorage.getItem(COLD_KEY)); } catch { coldDone.value = false; }
  await Promise.allSettled([agent.refreshMemories(), agent.refreshGoals()]);
});
</script>
