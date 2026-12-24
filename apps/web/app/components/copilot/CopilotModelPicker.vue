<template>
  <!--
    副驾输入区的模型选择。
    数据源与「资源 › 模型管理」「设置 › 模型路由」同一个接口（GET /models?kind=text），
    不在前端另立一份模型清单——加/停用/接本地引擎都在模型管理里做，这里只消费。

    语义：选中的 key 只对**这一轮规划**生效（请求里带 modelKey），不改工作台的路由配置；
    「跟随路由」= 不传 modelKey，用「智能体规划」那一格（默认继承全局）。
  -->
  <div class="relative shrink-0">
    <button
      type="button"
      class="flex max-w-[150px] items-center gap-1 rounded-full border border-border bg-background/60 px-2 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
      :title="currentHint"
      :aria-label="`副驾规划模型：${currentLabel}，点击切换`"
      @click.stop="open = !open"
    >
      <Cpu class="h-3 w-3 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ currentLabel }}</span>
      <ChevronDown class="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
    </button>

    <div
      v-if="open"
      class="absolute bottom-full left-0 z-30 mb-1.5 max-h-[280px] w-[260px] overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
      role="listbox"
      aria-label="选择副驾规划模型"
      @click.stop
    >
      <button
        type="button"
        class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11.5px] transition-colors hover:bg-secondary"
        :class="!modelKey ? 'text-foreground' : 'text-muted-foreground'"
        @click="pick('')"
      >
        <Check class="h-3 w-3 shrink-0" :class="modelKey ? 'opacity-0' : ''" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">跟随路由（智能体规划）</span>
      </button>

      <p v-if="error" class="px-2 py-1.5 text-[11px] text-amber-600">{{ error }}</p>
      <p v-else-if="!models.length" class="px-2 py-1.5 text-[11px] text-muted-foreground">加载中…</p>

      <template v-for="grp in groups" :key="grp.label">
        <p class="px-2 pb-0.5 pt-1.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-muted-foreground/70">
          {{ grp.label }}
        </p>
        <button
          v-for="m in grp.models"
          :key="m.key"
          type="button"
          class="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11.5px] transition-colors hover:bg-secondary"
          :class="[
            modelKey === m.key ? 'text-foreground' : 'text-muted-foreground',
            m.enabled ? '' : 'opacity-60',
          ]"
          :title="m.enabled ? m.model_id : '该模型在模型管理里已停用，选中会失败'"
          @click="pick(m.key)"
        >
          <Check class="h-3 w-3 shrink-0" :class="modelKey === m.key ? '' : 'opacity-0'" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{ m.label }}</span>
          <span v-if="!m.enabled" class="shrink-0 text-[9.5px] text-amber-600">已停用</span>
          <span v-else class="shrink-0 text-[9.5px] text-muted-foreground/70">{{ MODE_LABEL[m.mode] }}</span>
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Check, ChevronDown, Cpu } from 'lucide-vue-next';
import { useAgenticCopilot } from '~/composables/useAgenticCopilot';
import { MODE_LABEL, type ModelView } from '~/composables/useModels';

const copilot = useAgenticCopilot();
const api = useApi();

const open = ref(false);
const models = ref<ModelView[]>([]);
/** group_key → 引擎展示名（engine:codex → Codex CLI）；模型行只带 key，标签要另取 */
const groupLabels = ref<Record<string, string>>({});
const error = ref('');
const loaded = ref(false);

const modelKey = copilot.modelKey;

/** 模型清单按需加载一次：面板打开时才拉，不给副驾首屏加一次请求 */
async function load() {
  if (loaded.value) return;
  loaded.value = true;
  try {
    const [m, g] = await Promise.all([
      api.get<{ models: ModelView[] }>('/models?kind=text'),
      // 分组只是展示名；拉不到也不影响选择，回落显示原始 group_key
      api.get<{ groups: Array<{ key: string; label: string }> }>('/models/groups').catch(() => ({ groups: [] })),
    ]);
    models.value = m.models ?? [];
    groupLabels.value = Object.fromEntries((g.groups ?? []).map((x) => [x.key, x.label]));
  } catch (e: any) {
    error.value = e?.message ?? '模型清单加载失败';
  }
}

/**
 * 分组顺序：本地引擎分组（Codex CLI / OpenCode …）在前，其次 env 兜底与预置，最后手动添加的。
 * 在插件中心被隐藏（enabled=false）的模型不列；唯当前已选中的保留并标「已停用」，不报错、不丢选择。
 */
const groups = computed(() => {
  const buckets = new Map<string, ModelView[]>();
  for (const m of models.value) {
    if ((!m.enabled || m.engine_enabled === false) && m.key !== modelKey.value) continue;
    const g = m.group_key || (m.mode === 'byok' ? '自带 Key' : m.mode === 'bridge' ? '本机桥接' : '预置');
    const list = buckets.get(g) ?? [];
    list.push(m);
    buckets.set(g, list);
  }
  return [...buckets.entries()].map(([key, list]) => ({
    // 引擎分组显示「Codex CLI」这类展示名，未注册的分组回落原始 key
    label: groupLabels.value[key] ?? key,
    models: list.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.label.localeCompare(b.label)),
  }));
});

const currentLabel = computed(() => {
  if (!modelKey.value) return '跟随路由';
  return models.value.find((m) => m.key === modelKey.value)?.label ?? modelKey.value;
});

const currentHint = computed(() =>
  modelKey.value
    ? `本轮用「${currentLabel.value}」规划；改动只影响这一轮`
    : '跟随「设置 › 模型路由 › 智能体规划」',
);

function pick(key: string) {
  copilot.setModel(key);
  open.value = false;
}

watch(open, (v) => { if (v) load(); });

/** 点外部关闭：挂载期监听，卸载时摘掉 */
function onDocClick() { open.value = false; }
onMounted(() => document.addEventListener('click', onDocClick));
onBeforeUnmount(() => document.removeEventListener('click', onDocClick));
</script>
