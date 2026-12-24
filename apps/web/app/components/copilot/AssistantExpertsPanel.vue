<template>
  <!-- 专家子 agent（P1）：主助手调度，专家只做本阶段结构化产出，不互相自由聊天 -->
  <section class="grid gap-2.5 rounded-xl border border-border bg-secondary/20 p-3 backdrop-blur-sm" aria-label="专家子 agent">
    <div class="flex items-center gap-2">
      <Users class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <h3 class="min-w-0 flex-1 text-[13px] font-semibold">专家子 agent</h3>
      <span v-if="experts.length" class="text-[11px] tabular-nums text-muted-foreground">{{ experts.length }} 位</span>
    </div>
    <p class="text-[11.5px] leading-relaxed text-muted-foreground">
      主助手统一调度计划、报价与确认；每位专家只负责一个阶段，步骤卡上的角色徽标就是当时在干活的专家。
    </p>

    <p v-if="loading" class="py-2 text-center text-[12px] text-muted-foreground">正在加载专家…</p>
    <p v-else-if="error" class="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-destructive" role="alert">
      {{ error }}专家名单未加载时不展示假卡片，步骤徽标仍按工具归属标注。
    </p>
    <p v-else-if="!experts.length" class="rounded-lg border border-dashed border-border px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">
      后端暂未返回专家名单。
    </p>
    <ul v-else class="grid gap-1.5 sm:grid-cols-2">
      <li
        v-for="x in experts"
        :key="x.id"
        class="grid content-start gap-1 rounded-lg border border-border bg-background/60 px-2.5 py-2"
        :class="experts.length % 2 === 1 ? 'last:sm:col-span-2' : ''"
      >
        <span class="flex items-center gap-1.5">
          <span class="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-primary/30 bg-primary/10 text-[11px] font-semibold text-primary">
            {{ x.name.slice(0, 1) }}
          </span>
          <strong class="min-w-0 flex-1 truncate text-[12.5px]" :title="x.name">{{ x.name }}</strong>
          <span v-if="x.stage" class="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground">{{ x.stage }}</span>
        </span>
        <span v-if="x.description" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ x.description }}</span>
        <span v-if="x.tools.length" class="flex flex-wrap gap-1">
          <span
            v-for="t in x.tools"
            :key="t"
            class="rounded bg-secondary/70 px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
          >{{ assistantToolLabel(t) }}</span>
        </span>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { Users } from 'lucide-vue-next';
import { ASSISTANT_EXPERT_LABELS, assistantToolLabel } from '~/composables/useAssistantRun';

/** 契约：GET /assistant/subagents（五专家）；字段防御解析，失败明示不造假卡 */
interface Expert { id: string; name: string; stage: string; description: string; tools: string[] }

const api = useApi();
const experts = ref<Expert[]>([]);
const loading = ref(false);
const error = ref('');

const STAGE_LABELS: Record<string, string> = {
  topic: '选题', topics: '选题', draft: '成稿', script: '成稿',
  production: '成片', cover: '封面', visual: '成片/封面',
  publish: '发布', distribution: '分发', repurpose: '一稿多吃', review: '复盘',
};

function normalize(raw: any): Expert[] {
  const list = Array.isArray(raw) ? raw
    : Array.isArray(raw?.subagents) ? raw.subagents
    : Array.isArray(raw?.items) ? raw.items
    : Array.isArray(raw?.agents) ? raw.agents
    : Array.isArray(raw?.data) ? raw.data : [];
  return list.map((x: any, i: number) => {
    const key = String(x?.id ?? x?.key ?? x?.name ?? `expert-${i}`);
    const rawName = String(x?.name ?? x?.title ?? x?.label ?? '').trim();
    const stageRaw = String(x?.stage ?? x?.phase ?? '');
    return {
      id: key,
      name: ASSISTANT_EXPERT_LABELS[rawName] ?? ASSISTANT_EXPERT_LABELS[key] ?? ASSISTANT_EXPERT_LABELS[key.toLowerCase()] ?? rawName ?? key,
      stage: STAGE_LABELS[stageRaw] ?? stageRaw,
      description: String(x?.description ?? x?.desc ?? x?.responsibility ?? x?.role ?? '').trim(),
      tools: (Array.isArray(x?.tools) ? x.tools : Array.isArray(x?.toolNames) ? x.toolNames : [])
        .map((t: any) => String(typeof t === 'string' ? t : t?.name ?? t?.tool ?? '')).filter(Boolean),
    };
  }).filter((x: Expert) => x.name);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    experts.value = normalize(await api.get('/assistant/subagents'));
  } catch (e: any) {
    experts.value = [];
    error.value = `专家名单加载失败${e?.status ? `（${e.status}）` : ''}：${e?.message ?? '未知错误'}。`;
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void load(); });
</script>
