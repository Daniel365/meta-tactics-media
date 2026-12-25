<script setup lang="ts">
/**
 * 模型清单：有哪些模型（预置 / 手动添加 / 本地引擎分组），加、删、探测、启停。
 *
 * **环节路由不在这里**：哪个环节用哪个模型属于全局路由配置，见 ModelRouteMatrix.vue。
 * **本地引擎的检测/配置也不在这里**：那是「插件中心 → 本地桥接」的事（引擎装没装、版本、
 * 安装引导都在那边）。这里只做两件事：
 *   ① 手动加 内置 / 自带 Key 模型；
 *   ② 把插件中心已配置的本地引擎「接入」成一个分组 —— 一次把该引擎全部模型加进来；
 *      组头可「同步」（增量刷新目录）/「移除」（整组连同模型删除）。
 * 见 docs/LOCAL_AGENT_MODEL_GROUP_PLAN.md。
 */
import {
  RefreshCw, Plus, Trash2, Plug, ChevronDown, MoreHorizontal, ListChecks, Unplug, Sparkles, KeyRound, Pencil, Cloud,
} from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import {
  useModels, MODE_LABEL, KIND_LABEL, LOCAL_ENGINE_PLUGIN_ID,
  type ModelMode, type ModelKind, type ModelView, type ModelGroupView, type EngineView,
} from '~/composables/useModels';

const props = defineProps<{ workspaceId: string }>();

const {
  models, groups, load, batchApply, create, update, remove, discover, probe,
  engines, attachEngine, syncGroup, removeGroup,
} = useModels();

const formOpen = ref(false);
/** 非空表示正在编辑这个模型（存 id），此时 key 锁定不给改 */
const editing = ref('');
/** 正在编辑的是本地引擎分组里的模型（来源/端点/模型 id 锁定，同步不会覆盖用户改的字段） */
const editingGroupModel = ref(false);
const discovering = ref(false);
const candidates = ref<Array<{ modelId: string; label: string; contextWindow?: number }>>([]);
const candidateHint = ref('');
const probing = ref('');
/** 模型行「更多」下拉当前展开的模型 id；同一时刻只开一个 */
const menuId = ref('');
/** 正在切换开关的模型 id（模型清单与引擎卡片共用，防止连点重复提交） */
const togglingModel = ref('');
const form = reactive({
  key: '',
  label: '',
  mode: 'builtin' as ModelMode,
  /** 类别可多选：同一个模型可以既是文本、又能生图 */
  kinds: ['text'] as ModelKind[],
  provider: 'openai',
  endpoint: '',
  model_id: '',
  api_key: '',
  fallback: 'none' as 'none' | 'builtin',
});

/** 手动新增只收 内置 / 自带 Key；本地桥接模型一律由「接入本地引擎」分组产生 */
const MODES: ModelMode[] = ['builtin', 'byok'];
/** 编辑分组模型时来源锁定为「本机桥接」（下拉只有这一项，且禁用） */
const formModes = computed<ModelMode[]>(() => (editingGroupModel.value ? ['bridge'] : MODES));
const KINDS: ModelKind[] = ['text', 'image', 'video'];
const KIND_OPTIONS = KINDS.map((k) => ({ key: k, label: KIND_LABEL[k] }));

/* ------------------------------ 清单分区 ------------------------------ */

interface HubSection {
  key: string;
  label: string;
  kind: 'plain' | 'group';
  group?: ModelGroupView;
  models: ModelView[];
}

/**
 * 清单按分区展示：预置（未分组的 builtin-seed）→ 每个本地引擎分组 → 手动添加（未分组的其余模型）。
 * 兜底：group_key 指着一个不存在的分组（数据异常）时并进「其它」，不让模型从页面上消失。
 */
const sections = computed<HubSection[]>(() => {
  const out: HubSection[] = [];
  const groupKeys = new Set(groups.value.map((g) => g.key));
  const preset = models.value.filter((m) => !m.group_key && m.builtin);
  if (preset.length) out.push({ key: '__preset__', label: '预置', kind: 'plain', models: preset });
  for (const g of groups.value) {
    out.push({
      key: g.key,
      label: g.label,
      kind: 'group',
      group: g,
      models: models.value.filter((m) => m.group_key === g.key),
    });
  }
  const manual = models.value.filter((m) => !m.group_key && !m.builtin);
  if (manual.length) out.push({ key: '__manual__', label: '手动添加', kind: 'plain', models: manual });
  const orphan = models.value.filter((m) => m.group_key && !groupKeys.has(m.group_key));
  if (orphan.length) out.push({ key: '__orphan__', label: '其它', kind: 'plain', models: orphan });
  return out;
});

/* ------------------------------ 模型表单 ------------------------------ */

const resetForm = () => {
  Object.assign(form, {
    key: '', label: '', mode: 'builtin', kinds: ['text'] as ModelKind[], provider: 'openai',
    endpoint: '', model_id: '', api_key: '', fallback: 'none',
  });
  editing.value = '';
  editingGroupModel.value = false;
  candidates.value = [];
  candidateHint.value = '';
};

const openForm = () => { resetForm(); formOpen.value = true; };

/** 编辑：把现有值灌回表单。api_key 不回显（后端只给末四位），留空即保持不变 */
const openEdit = (m: ModelView) => {
  resetForm();
  editing.value = m.id;
  editingGroupModel.value = !!m.group_key;
  Object.assign(form, {
    key: m.key,
    label: m.label,
    mode: m.mode,
    kinds: Array.isArray(m.kinds) && m.kinds.length ? [...m.kinds] : ['text'],
    provider: m.provider,
    endpoint: m.endpoint,
    model_id: m.model_id,
    api_key: '',
    fallback: m.fallback ?? 'none',
  });
  formOpen.value = true;
};

/** 拉目录（仅 BYOK）：拉不到时候端返回空，这里如实提示手填，不假装能发现 */
const runDiscover = async () => {
  discovering.value = true;
  candidateHint.value = '';
  try {
    const res = await discover('byok', {
      provider: form.provider,
      endpoint: form.endpoint,
      ...(form.api_key ? { api_key: form.api_key } : {}),
    });
    candidates.value = res.models ?? [];
    if (res.error) candidateHint.value = res.error;
    else if (!candidates.value.length) {
      candidateHint.value = `没有发现可用模型（${form.provider} 可能不支持自动发现），请手动填写模型 id`;
    }
  } catch (e: any) {
    candidateHint.value = e?.message ?? '发现失败';
  } finally {
    discovering.value = false;
  }
};

const submit = async () => {
  if (!form.label.trim() || !form.kinds.length) return;
  const common = {
    label: form.label.trim(),
    mode: form.mode,
    kinds: [...form.kinds],
    provider: form.provider.trim() || form.mode,
    endpoint: form.endpoint.trim(),
    model_id: form.model_id.trim(),
    fallback: form.fallback,
    // 留空 = 不改动已存的 key；填了才覆盖（后端会顺手删掉旧的密文）
    ...(form.api_key.trim() ? { api_key: form.api_key.trim() } : {}),
  };
  try {
    if (editing.value) {
      await update(editing.value, common);
    } else {
      await create({
        ...(props.workspaceId ? { workspace_id: props.workspaceId } : {}),
        key: form.key.trim() || `custom:${Date.now().toString(36)}`,
        ...common,
      });
    }
    const wasEditing = !!editing.value;
    const savedLabel = form.label.trim();
    formOpen.value = false;
    resetForm(); // 会清空 candidateHint，所以提示要放在它后面写
    candidateHint.value = `「${savedLabel}」已${wasEditing ? '更新' : '添加'}`;
  } catch (e: any) {
    candidateHint.value = e?.message ?? '保存失败';
  }
};

/* ------------------------------ 行操作 ------------------------------ */

/** 启停：停用不删数据，路由会自动降级到上一级并标记 degraded */
const toggleEnabled = async (m: ModelView) => {
  if (togglingModel.value) return;
  togglingModel.value = m.id;
  try {
    await update(m.id, { enabled: !m.enabled });
    candidateHint.value = `「${m.label}」已${m.enabled ? '停用' : '启用'}`;
  } catch (e: any) {
    candidateHint.value = e?.message ?? '操作失败';
  } finally {
    togglingModel.value = '';
  }
};

const runProbe = async (id: string) => {
  probing.value = id;
  try {
    const { probe: r } = await probe(id);
    candidateHint.value = `${r.ok ? '✓' : '✗'} ${r.detail}`;
  } catch (e: any) {
    candidateHint.value = e?.message ?? '探测失败';
  } finally {
    probing.value = '';
  }
};

const drop = async (id: string, label: string) => {
  if (!confirm(`删除模型「${label}」？被环节引用的模型会拒绝删除。`)) return;
  try {
    await remove(id);
    candidateHint.value = `「${label}」已删除`;
  } catch (e: any) {
    // 被环节引用时后端回 409，原因要原样给用户看，不能只说「删除失败」
    candidateHint.value = e?.message ?? '删除失败';
  }
};

/**
 * 切换桥接失败策略。默认 `none`（不静默出境）；
 * 改成 `builtin` 等于允许把内容发到云端，用 confirm 挡住误触。
 */
const toggleFallback = async (m: ModelView) => {
  const next = m.fallback === 'builtin' ? 'none' : 'builtin';
  if (next === 'builtin' && !confirm(`开启后，「${m.label}」本机无响应时内容会发送到云端通道。确认开启？`)) return;
  try {
    await update(m.id, { fallback: next });
    candidateHint.value = `「${m.label}」已改为${next === 'builtin' ? '失败回落云端' : '失败不降级'}`;
  } catch (e: any) {
    candidateHint.value = e?.message ?? '操作失败';
  }
};

const fillAll = async (key: string) => {
  try {
    const res = await batchApply(props.workspaceId, key);
    const skipped = res?.skipped?.length ? `，跳过 ${res.skipped.map((s) => s.surface).join('/')}` : '';
    candidateHint.value = `已应用到 ${res?.applied?.length ?? 0} 个环节${skipped}`;
  } catch (e: any) {
    candidateHint.value = e?.message ?? '批量应用失败';
  }
};

/* ------------------------------ 本地引擎管理 ------------------------------ */

/**
 * 本地引擎管理：已安装的 agent（来自插件中心检测）→ 开放/关闭 agent → 该 agent 下开放哪些模型。
 * 不是一股脑全部导入：点「开放」先拉一次该引擎的模型目录（discover，不落库），勾选要开放的模型再接入；
 * 没勾的模型照样进组但默认停用，之后随时可以在下面按模型开关。
 */
const engineList = ref<EngineView[]>([]);
const enginesLoading = ref(false);
const enginesError = ref('');
/** 正在接入 / 同步 / 关闭的引擎 id */
const busyEngine = ref('');
/** 展开了模型开关列表的引擎 id */
const expandedEngines = ref<Record<string, boolean>>({});

/** 已安装的引擎（含暂未接入调用的桌面应用，如 Claude Desktop：只展示、不可开放） */
const installedEngines = computed(() => engineList.value.filter((e) => e.installed));
/** 已安装且支持非交互调用的引擎（= 可以「开放模型」的卡片） */
const openableEngines = computed(() => installedEngines.value.filter((e) => e.chat !== false));
/** 桥接模型里当前开放的数量（顶部汇总用） */
const enabledBridgeModels = computed(() => models.value.filter((m) => m.mode === 'bridge' && m.enabled).length);
/** 模型清单当前启用总数（顶部汇总用） */
const enabledModelCount = computed(() => models.value.filter((m) => m.enabled).length);

const loadEngines = async () => {
  enginesLoading.value = true;
  enginesError.value = '';
  try {
    const res = await engines();
    engineList.value = res.engines ?? [];
  } catch (e: any) {
    enginesError.value = e?.message ?? '读取引擎清单失败';
  } finally {
    enginesLoading.value = false;
  }
};

/** 引擎的分组（存在 = 已开放） */
const groupOfEngine = (engineId: string) => groups.value.find((g) => g.provider === engineId) ?? null;

/** 引擎分组里的模型（全量，含未开放的） */
const modelsOfEngine = (engineId: string) => {
  const g = groupOfEngine(engineId);
  return g ? models.value.filter((m) => m.group_key === g.key) : [];
};
const enabledCountOfEngine = (engineId: string) => modelsOfEngine(engineId).filter((m) => m.enabled).length;
/** 当前展开了模型开关面板的已开放引擎（面板统一渲染在卡片网格下方，卡片本身不挪位） */
const expandedEngineList = computed(() =>
  installedEngines.value.filter((e) => e.chat !== false && expandedEngines.value[e.id] && groupOfEngine(e.id)),
);
/** 卡片里已经写明引擎名，模型名去掉「引擎名 · 」前缀，避免重复占宽 */
const engineModelLabel = (label: string, engineLabel: string) => {
  const prefix = `${engineLabel} · `;
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
};

const toggleMenu = (id: string) => {
  menuId.value = menuId.value === id ? '' : id;
};
const closeMenu = () => {
  menuId.value = '';
};
const onWindowClick = () => closeMenu();

const toggleExpand = (engineId: string) => {
  expandedEngines.value = { ...expandedEngines.value, [engineId]: !expandedEngines.value[engineId] };
};

/* ---- 开放引擎前的模型勾选 ---- */
const pickerOpen = ref(false);
const pickingEngine = ref<EngineView | null>(null);
const pickModels = ref<Array<{ modelId: string; label?: string; contextWindow?: number }>>([]);
const pickSelected = ref<Record<string, boolean>>({});
const pickError = ref('');
const pickCount = computed(() => pickModels.value.filter((m) => pickSelected.value[m.modelId]).length);
const allPicked = computed(() => pickModels.value.length > 0 && pickCount.value === pickModels.value.length);

/** 点「开放」：先拉目录（不落库）→ 弹勾选抽屉；没有目录接口的引擎直接接入（生成一条默认模型） */
const startOpenEngine = async (e: EngineView) => {
  if (e.chat === false || groupOfEngine(e.id)) return;
  busyEngine.value = e.id;
  enginesError.value = '';
  pickError.value = '';
  try {
    const res = await discover('bridge', { provider: e.id, endpoint: e.id });
    if (res.error) throw new Error(res.error);
    const list = res.models ?? [];
    if (!list.length) {
      // 没有目录发现接口的引擎（claude / gemini / grok / mcode …）→ 直接接入，组里是一条「默认模型」
      await attachEngine(e.id);
      expandedEngines.value = { ...expandedEngines.value, [e.id]: true };
      candidateHint.value = `已开放「${e.label}」· 默认模型`;
      return;
    }
    pickingEngine.value = e;
    pickModels.value = list;
    pickSelected.value = Object.fromEntries(list.map((m) => [m.modelId, true]));
    pickerOpen.value = true;
  } catch (err: any) {
    candidateHint.value = err?.message ?? '拉取模型目录失败';
  } finally {
    busyEngine.value = '';
  }
};

const togglePickAll = () => {
  const next = !allPicked.value;
  const map: Record<string, boolean> = {};
  for (const m of pickModels.value) map[m.modelId] = next;
  pickSelected.value = map;
};

/** 确认开放：只勾选的模型 enabled=1，其余进组但停用 */
const confirmPick = async () => {
  const e = pickingEngine.value;
  if (!e) return;
  busyEngine.value = e.id;
  pickError.value = '';
  try {
    const ids = pickModels.value.filter((m) => pickSelected.value[m.modelId]).map((m) => m.modelId);
    const res = await attachEngine(e.id, ids);
    pickerOpen.value = false;
    expandedEngines.value = { ...expandedEngines.value, [e.id]: true };
    candidateHint.value =
      `已开放「${e.label}」：开放 ${ids.length} / ${pickModels.value.length} 个模型` +
      (res.removed ? `，移除 ${res.removed} 个` : '');
  } catch (err: any) {
    pickError.value = err?.message ?? '接入失败';
  } finally {
    busyEngine.value = '';
  }
};

/** 关闭引擎（移除分组 + 组内模型）：引用它们的路由会降级；key 稳定，重新开放可恢复 */
const closeEngine = async (e: EngineView) => {
  const g = groupOfEngine(e.id);
  if (!g) return;
  if (!confirm(`关闭「${e.label}」？它的分组和 ${g.model_count} 个模型会一起移除；引用它们的环节会标记「已降级」。`)) return;
  busyEngine.value = e.id;
  try {
    const res = await removeGroup(g.key);
    candidateHint.value =
      `「${e.label}」已关闭（移除 ${res.removed_models} 个模型）` +
      (res.affected_routes ? `；${res.affected_routes} 条路由已降级，重新开放即可恢复` : '');
  } catch (err: any) {
    candidateHint.value = err?.message ?? '关闭失败';
  } finally {
    busyEngine.value = '';
  }
};

/** 引擎级「同步」：重新拉目录做增量（新增补、消失删、已有行不动） */
const doSync = async (g: ModelGroupView) => {
  busyEngine.value = g.provider;
  try {
    const res = await syncGroup(g.key);
    candidateHint.value = `「${g.label}」已同步：新增 ${res.added}、移除 ${res.removed}`;
  } catch (err: any) {
    candidateHint.value = err?.message ?? '同步失败';
  } finally {
    busyEngine.value = '';
  }
};

/** 按模型开关（开放 / 未开放） */
const toggleEngineModel = async (m: ModelView) => {
  if (togglingModel.value) return;
  togglingModel.value = m.id;
  try {
    await update(m.id, { enabled: !m.enabled });
    candidateHint.value = `「${m.label}」已${m.enabled ? '停用' : '开放'}`;
  } catch (err: any) {
    candidateHint.value = err?.message ?? '操作失败';
  } finally {
    togglingModel.value = '';
  }
};

/** 模型清单里分组头的「移除」（与 closeEngine 等价，从分组视角调用） */
const dropGroup = async (g: ModelGroupView) => {
  if (!confirm(`移除「${g.label}」分组？组内 ${g.model_count} 个模型会一起移除；引用它们的环节会标记「已降级」。`)) return;
  try {
    const res = await removeGroup(g.key);
    candidateHint.value =
      `「${g.label}」已移除（${res.removed_models} 个模型）` +
      (res.affected_routes ? `；${res.affected_routes} 条路由已降级，重新接入即可恢复` : '');
  } catch (e: any) {
    candidateHint.value = e?.message ?? '移除失败';
  }
};

onMounted(() => {
  void load(props.workspaceId);
  void loadEngines();
  window.addEventListener('click', onWindowClick);
});
onBeforeUnmount(() => window.removeEventListener('click', onWindowClick));
watch(() => props.workspaceId, (id) => load(id));

</script>

<template>
  <div class="grid gap-4">
    <!-- 本地引擎管理：已安装的 agent → 开放哪些 agent → 该 agent 下开放哪些模型 -->
    <Panel
      title="本地引擎"
      description="引擎的安装与检测在「插件中心 → 本地桥接」。这里决定开放哪些引擎、以及每个引擎下开放哪些模型；没开放的不会出现在成片 / 封面 / 图卡的选择里。"
    >
      <template #actions>
        <Button size="sm" variant="ghost" :disabled="enginesLoading" title="重新读取引擎清单" @click="loadEngines">
          <RefreshCw :class="['mr-1 size-3.5', enginesLoading && 'animate-spin']" />刷新
        </Button>
      </template>

      <div v-if="enginesError" class="rounded-[8px] bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ enginesError }}</div>
      <div v-else-if="enginesLoading && !engineList.length" class="py-4 text-center text-[12px] text-muted-foreground">读取本机引擎…</div>
      <div
        v-else-if="!installedEngines.length"
        class="rounded-[10px] border border-dashed border-border px-3 py-5 text-center text-[12.5px] text-muted-foreground"
      >
        本机还没检测到已安装的本地引擎。去
        <NuxtLink :to="`/plugins/${LOCAL_ENGINE_PLUGIN_ID}`" class="text-accent underline">插件中心 → 本地桥接</NuxtLink>
        安装 / 检测。
      </div>
      <div v-else class="grid gap-2.5">
        <!-- 一眼看清：装了几个、几个能调用、实际开放了多少桥接模型 -->
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
          <span class="inline-flex items-center gap-1.5">
            <span class="size-1.5 rounded-full bg-success" />
            <span><strong class="font-semibold text-foreground">{{ installedEngines.length }}</strong> 个已安装</span>
          </span>
          <span class="text-border">/</span>
          <span><strong class="font-semibold text-foreground">{{ openableEngines.length }}</strong> 个可调用</span>
          <span class="text-border">/</span>
          <span><strong class="font-semibold text-foreground">{{ enabledBridgeModels }}</strong> 个桥接模型已开放</span>
        </div>

        <div class="grid items-start gap-2.5 md:grid-cols-2">
          <div
            v-for="e in installedEngines"
            :key="e.id"
            :class="
              cn(
                'rounded-xl border border-border bg-background transition-colors hover:border-primary/20',
                groupOfEngine(e.id) && expandedEngines[e.id] && 'border-primary/35 bg-background ring-1 ring-primary/10',
              )
            "
          >
            <!-- 引擎卡：品牌图标 + 名称 + 供应商/版本 + 状态 -->
            <div class="flex items-start gap-3 p-3">
              <EngineLogo
                :engine-id="e.id"
                :label="e.label"
                :muted="e.chat === false || !groupOfEngine(e.id)"
              />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="truncate text-[13px] font-semibold leading-5">{{ e.label }}</span>
                  <!-- 桌面应用等没有非交互调用方式：只展示，不能开放 -->
                  <span
                    v-if="e.chat === false"
                    class="rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground"
                    title="桌面应用没有可调用的非交互接口，暂不能作为模型引擎开放"
                  >仅检测</span>
                  <span
                    v-else-if="groupOfEngine(e.id)"
                    class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary"
                  >已开放 {{ enabledCountOfEngine(e.id) }}/{{ modelsOfEngine(e.id).length }}</span>
                  <span v-else class="rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground">未开放</span>
                </div>
                <div class="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-4 text-muted-foreground">
                  <span>{{ e.vendor }}</span>
                  <template v-if="e.version">
                    <span class="text-border">·</span>
                    <span class="truncate font-mono text-[10.5px]">{{ e.version }}</span>
                  </template>
                </div>
              </div>
            </div>

            <!-- 操作栏：已开放 → 管理模型 / 同步 / 关闭；未开放 → 开放模型 -->
            <div v-if="e.chat !== false" class="flex flex-wrap items-center gap-1 border-t border-border/70 px-2.5 py-1.5">
              <template v-if="groupOfEngine(e.id)">
                <Button
                  size="sm"
                  variant="ghost"
                  :disabled="busyEngine === e.id"
                  :aria-expanded="!!expandedEngines[e.id]"
                  @click="toggleExpand(e.id)"
                >
                  <ListChecks class="mr-1 size-3.5" />{{ expandedEngines[e.id] ? '收起模型' : '管理模型' }}
                  <ChevronDown :class="cn('ml-0.5 size-3 transition-transform', expandedEngines[e.id] && 'rotate-180')" />
                </Button>
                <div class="ml-auto flex items-center gap-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    :disabled="busyEngine === e.id"
                    title="重新拉取目录，增量刷新"
                    @click="doSync(groupOfEngine(e.id)!)"
                  >
                    <RefreshCw :class="cn('mr-1 size-3.5', busyEngine === e.id && 'animate-spin')" />{{ busyEngine === e.id ? '处理中…' : '同步' }}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    :disabled="busyEngine === e.id"
                    title="关闭引擎并移除分组"
                    @click="closeEngine(e)"
                  >
                    <Unplug class="mr-1 size-3.5" />关闭
                  </Button>
                </div>
              </template>
              <Button v-else size="sm" variant="primary" class="ml-auto" :disabled="busyEngine === e.id" @click="startOpenEngine(e)">
                <Plus class="mr-1 size-3.5" />{{ busyEngine === e.id ? '读取模型…' : '开放模型' }}
              </Button>
            </div>
          </div>
        </div>

        <!-- 展开的模型开关放在卡片网格下方：卡片原地不动，展开也不会把后面的卡片挤走 -->
        <div
          v-for="e in expandedEngineList"
          :key="`models-${e.id}`"
          class="rounded-xl border border-primary/25 bg-background p-3 shadow-sm"
        >
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/70 pb-2">
            <EngineLogo :engine-id="e.id" :label="e.label" size="sm" />
            <span class="text-[13px] font-semibold">{{ e.label }}</span>
            <span class="rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary">
              已开放 {{ enabledCountOfEngine(e.id) }} / {{ modelsOfEngine(e.id).length }}
            </span>
            <span class="text-[11px] text-muted-foreground">打开开关即开放调用；关掉只停用，模型仍留在分组里。</span>
            <Button size="sm" variant="ghost" class="ml-auto" @click="toggleExpand(e.id)">
              收起模型<ChevronDown class="ml-0.5 size-3 rotate-180" />
            </Button>
          </div>
          <ul class="mt-1.5 grid gap-x-3 gap-y-0.5 sm:grid-cols-2 xl:grid-cols-3">
            <li
              v-for="m in modelsOfEngine(e.id)"
              :key="m.id"
              class="flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-secondary/50"
            >
              <Switch
                :model-value="m.enabled"
                size="sm"
                :disabled="busyEngine === e.id || togglingModel === m.id"
                :label="`${m.enabled ? '停用' : '开放'} ${m.label}`"
                @update:model-value="toggleEngineModel(m)"
              />
              <span
                class="min-w-0 flex-1 truncate text-[12px]"
                :class="m.enabled ? 'text-foreground' : 'text-muted-foreground'"
              >{{ engineModelLabel(m.label, e.label) }}</span>
              <span class="shrink-0 text-[10.5px]" :class="m.enabled ? 'text-primary' : 'text-muted-foreground'">
                {{ m.enabled ? '已开放' : '未开放' }}
              </span>
            </li>
          </ul>
          <p v-if="!modelsOfEngine(e.id).length" class="text-[11.5px] text-muted-foreground">该引擎下还没有模型。</p>
        </div>

        <p class="text-[11px] text-muted-foreground">
          没装引擎？去
          <NuxtLink :to="`/plugins/${LOCAL_ENGINE_PLUGIN_ID}`" class="text-accent underline">插件中心 → 本地桥接</NuxtLink>
          看检测结果和安装命令。
        </p>
      </div>
    </Panel>

    <!-- 模型清单 -->
    <Panel
      title="模型清单"
      description="内置、自带 Key、本地引擎三种来源，同一张表管理。本地引擎在「插件中心 → 本地桥接」配置与检测；页面上方「本地引擎」里决定开放哪些引擎、哪些模型。"
    >
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span class="text-[12px] text-muted-foreground">
          共 {{ models.length }} 个模型<template v-if="models.length"> · {{ enabledModelCount }} 个已启用</template>
        </span>
        <div class="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" title="刷新清单" @click="load(workspaceId)"><RefreshCw class="mr-1 size-3.5" />刷新</Button>
          <Button size="sm" variant="outline" @click="openForm"><Plus class="mr-1 size-3.5" />新增模型</Button>
        </div>
      </div>

      <div v-if="!models.length" class="py-6 text-center text-[12px] text-muted-foreground">还没有模型。</div>
      <div v-else class="grid gap-5">
        <section v-for="sec in sections" :key="sec.key" class="grid gap-1.5">
          <!-- 组头：引擎分组有名称/状态/同步/移除；预置、手动添加只是分区标题 -->
          <header class="flex flex-wrap items-center gap-2">
            <template v-if="sec.kind === 'group' && sec.group">
              <EngineLogo :engine-id="sec.group.provider" :label="sec.label" size="sm" :muted="!sec.group.installed" />
              <span class="text-[13px] font-semibold">{{ sec.label }}</span>
              <span
                v-if="sec.group.installed"
                class="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10.5px] text-primary"
              >已安装{{ sec.group.version ? ` · ${sec.group.version}` : '' }}</span>
              <span v-else class="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] text-amber-600">未安装</span>
              <span class="text-[11.5px] text-muted-foreground">{{ sec.models.length }} 个模型</span>
              <div class="ml-auto flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  :disabled="busyEngine === sec.group.provider"
                  @click="doSync(sec.group)"
                >{{ busyEngine === sec.group.provider ? '同步中…' : '同步' }}</Button>
                <Button size="sm" variant="ghost" class="text-destructive" @click="dropGroup(sec.group)">移除</Button>
              </div>
            </template>
            <template v-else>
              <span
                class="grid size-6 shrink-0 place-items-center rounded-md border border-border/60 bg-muted/50"
                :class="sec.key === '__preset__' ? 'text-primary/80' : 'text-muted-foreground'"
              >
                <Sparkles v-if="sec.key === '__preset__'" class="size-3.5" />
                <KeyRound v-else-if="sec.key === '__manual__'" class="size-3.5" />
                <span v-else class="size-1.5 rounded-full bg-muted-foreground" />
              </span>
              <span class="text-[13px] font-semibold">{{ sec.label }}</span>
              <span class="text-[11.5px] text-muted-foreground">{{ sec.models.length }} 个</span>
            </template>
          </header>

          <p
            v-if="sec.kind === 'group' && sec.group && !sec.group.installed"
            class="text-[11.5px] leading-relaxed text-amber-600"
          >
            引擎未安装或不在 PATH 中，这些模型暂时不可用；请到
            <NuxtLink :to="`/plugins/${LOCAL_ENGINE_PLUGIN_ID}`" class="underline">插件中心 → 本地桥接</NuxtLink>
            配置。
          </p>

          <ul class="divide-y divide-border rounded-[10px] border border-border px-3">
            <li v-for="m in sec.models" :key="m.id" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                  <span class="truncate text-[13px] font-medium">{{ m.label }}</span>
                  <span class="rounded-full border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground">{{ MODE_LABEL[m.mode] }}</span>
                  <span
                    v-for="k in m.kinds"
                    :key="k"
                    class="rounded-full border border-border px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
                  >{{ KIND_LABEL[k] }}</span>
                  <span v-if="!m.enabled" class="rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10.5px] text-red-600">已停用</span>
                  <!--
                    m.builtin 是「来自内置种子清单，不可删除」，和 mode==='builtin'（谁付费）不是一回事。
                    对内置模型两者都为真，所以这里不能也写「内置」——会和左边的 mode 徽标重复。
                  -->
                  <span v-if="m.builtin" class="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10.5px] text-primary">预置</span>
                  <!-- 供应商 / 模型 id / 失败策略收进同一行，行高更紧凑 -->
                  <span class="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                    <span class="text-border">·</span>
                    <span class="min-w-0 truncate">
                      {{ m.provider }}<template v-if="m.model_id"> · {{ m.model_id }}</template>
                      <template v-if="m.secret_hint"> · key ****{{ m.secret_hint }}</template>
                    </span>
                    <template v-if="m.mode === 'bridge'">
                      <span class="text-border">·</span>
                      <span
                        :class="m.fallback === 'builtin' ? 'font-medium text-destructive' : ''"
                        :title="
                          m.fallback === 'builtin'
                            ? '本机失败时会把内容发到云端，可在「更多」里改为不降级'
                            : '本机失败时不降级；可在「更多」里允许回落云端'
                        "
                      >{{ m.fallback === 'builtin' ? '失败回落云端' : '失败不降级' }}</span>
                    </template>
                  </span>
                </div>
              </div>
              <!-- 主操作只有两个：启停开关、探测；其余收纳进「更多」 -->
              <div class="flex shrink-0 items-center gap-1">
                <Switch
                  :model-value="m.enabled"
                  size="sm"
                  :disabled="togglingModel === m.id"
                  :label="`${m.enabled ? '停用' : '启用'} ${m.label}`"
                  @update:model-value="toggleEnabled(m)"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  :disabled="probing === m.id"
                  :title="`探测 ${m.label}`"
                  @click="runProbe(m.id)"
                >
                  <Plug :class="cn('mr-1 size-3.5', probing === m.id && 'animate-pulse')" />{{ probing === m.id ? '探测中' : '探测' }}
                </Button>
                <div class="relative">
                  <button
                    type="button"
                    class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    :aria-label="`更多操作：${m.label}`"
                    aria-haspopup="menu"
                    :aria-expanded="menuId === m.id"
                    @click.stop="toggleMenu(m.id)"
                  >
                    <MoreHorizontal class="size-4" />
                  </button>
                  <div
                    v-if="menuId === m.id"
                    role="menu"
                    class="absolute right-0 top-8 z-20 grid w-48 gap-0.5 rounded-lg border border-border bg-popover p-1 shadow-lg"
                    @click.stop
                  >
                    <button
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary"
                      @click="closeMenu(); fillAll(m.key)"
                    >
                      <ListChecks class="size-3.5 text-muted-foreground" />铺满所有环节
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary"
                      @click="closeMenu(); openEdit(m)"
                    >
                      <Pencil class="size-3.5 text-muted-foreground" />编辑模型
                    </button>
                    <button
                      v-if="m.mode === 'bridge'"
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-foreground transition-colors hover:bg-secondary"
                      @click="closeMenu(); toggleFallback(m)"
                    >
                      <Cloud class="size-3.5 text-muted-foreground" />{{ m.fallback === 'builtin' ? '改为失败不降级' : '允许失败回落云端' }}
                    </button>
                    <!-- 分组模型不给单个删除：要删就移除整组（或停用单个） -->
                    <template v-if="!m.group_key">
                      <div class="my-0.5 border-t border-border/70" />
                      <button
                        type="button"
                        role="menuitem"
                        class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] text-destructive transition-colors hover:bg-destructive/10"
                        @click="closeMenu(); drop(m.id, m.label)"
                      >
                        <Trash2 class="size-3.5" />删除模型
                      </button>
                    </template>
                  </div>
                </div>
              </div>
            </li>
          </ul>
        </section>
      </div>
      <p v-if="candidateHint" class="mt-2 rounded-[8px] bg-muted/50 px-2.5 py-1.5 text-[11.5px] text-muted-foreground">{{ candidateHint }}</p>
    </Panel>

    <!-- 新增 / 编辑：一律走右侧抽屉（见 docs/UI_FORM_CONVENTION.md） -->
    <SideDrawer
      v-model="formOpen"
      size="md"
      :title="editing ? '编辑模型' : '新增模型'"
      :description="editing ? 'Key 不可改（可能被环节引用）；API Key 留空表示保持不变。' : '内置 / 自带 Key 二选一；本地桥接模型请用「接入本地引擎」。'"
    >
      <div class="grid gap-4">
        <!-- 基本 -->
        <div class="grid gap-4 sm:grid-cols-2">
          <Label label="来源">
            <Select v-model="form.mode" :disabled="editingGroupModel">
              <option v-for="m in formModes" :key="m" :value="m">{{ MODE_LABEL[m] }}</option>
            </Select>
          </Label>
          <Label label="展示名">
            <Input v-model="form.label" placeholder="我的 DeepSeek" />
          </Label>
          <!-- 类别可多选：同一个模型既出文本又能生图是存在的（带图像生成的多模态模型） -->
          <div class="grid gap-1.5 sm:col-span-2">
            <span class="text-[12px] font-medium text-muted-foreground">类别（可多选）</span>
            <ChipGroup v-model="form.kinds" multiple :options="KIND_OPTIONS" aria-label="模型类别" />
            <span v-if="!form.kinds.length" class="text-[11px] text-destructive">至少选一个类别</span>
          </div>
        </div>

        <p v-if="editingGroupModel" class="text-[11.5px] leading-relaxed text-muted-foreground">
          分组模型：来源 / 供应商 / 端点 / 模型 id 不可改；可改展示名、类别与失败策略（组内「同步」不会覆盖你改过的字段）。
        </p>

        <div class="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
          <Label label="供应商">
            <Input v-model="form.provider" placeholder="openai / deepseek" :disabled="editingGroupModel" />
          </Label>
          <Label :label="form.mode === 'builtin' ? '端点（留空用服务端 env）' : '端点 base_url'">
            <Input v-model="form.endpoint" placeholder="https://api.example.com/v1" :disabled="editingGroupModel" />
          </Label>
          <Label label="模型 id" class="sm:col-span-2">
            <Input v-model="form.model_id" placeholder="厂商侧的模型标识，如 deepseek-chat" :disabled="editingGroupModel" />
          </Label>
        </div>

        <!-- 凭据与降级：按来源显示 -->
        <div v-if="form.mode === 'byok' || editingGroupModel" class="grid gap-4 border-t border-border pt-4">
          <Label v-if="form.mode === 'byok'" label="API Key">
            <PasswordInput v-model="form.api_key" autocomplete="off" placeholder="sk-…（加密存储，只回末四位）" />
          </Label>
          <Label v-else label="桥接失败后">
            <Select v-model="form.fallback">
              <option value="none">不降级（推荐：数据不出本机）</option>
              <option value="builtin">回落内置通道（数据会发到云端）</option>
            </Select>
          </Label>

          <div v-if="form.mode === 'byok'" class="grid gap-2">
            <Button size="sm" variant="outline" class="w-fit" :disabled="discovering" @click="runDiscover">
              <ChevronDown class="mr-1 size-3.5" />{{ discovering ? '拉取中…' : '拉取可用模型' }}
            </Button>
            <select
              v-if="candidates.length"
              class="h-8 w-full min-w-0 rounded-[8px] border border-border bg-background px-2 text-[12px]"
              @change="form.model_id = ($event.target as HTMLSelectElement).value"
            >
              <option value="">从 {{ candidates.length }} 个候选中选择</option>
              <option v-for="c in candidates" :key="c.modelId" :value="c.modelId">
                {{ c.label || c.modelId }}{{ c.contextWindow ? ` · ${Math.round(c.contextWindow / 1000)}k` : '' }}
              </option>
            </select>
          </div>
        </div>
      </div>

      <template #footer>
        <Button variant="ghost" @click="formOpen = false; resetForm()">取消</Button>
        <Button variant="primary" :disabled="!form.label.trim() || !form.kinds.length" @click="submit">保存</Button>
      </template>
    </SideDrawer>

    <!-- 开放引擎前的模型勾选：只开放勾选的模型（不是一股脑全部导入） -->
    <SideDrawer
      v-model="pickerOpen"
      size="md"
      :title="`开放「${pickingEngine?.label ?? ''}」的模型`"
      description="勾选要开放的模型；没勾的也会记在分组里但默认停用，之后随时可以在「本地引擎」里开关。"
    >
      <div v-if="pickError" class="mb-2 rounded-[8px] bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ pickError }}</div>
      <div class="mb-2 flex items-center justify-between">
        <span class="text-[12px] text-muted-foreground">已选 {{ pickCount }} / {{ pickModels.length }} 个模型</span>
        <button type="button" class="text-[11.5px] text-accent hover:underline" @click="togglePickAll">
          {{ allPicked ? '全不选' : '全选' }}
        </button>
      </div>
      <ul class="grid max-h-[50vh] gap-1 overflow-y-auto rounded-[10px] border border-border p-2">
        <li v-for="m in pickModels" :key="m.modelId">
          <label class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-[12.5px] hover:bg-secondary/60">
            <input v-model="pickSelected[m.modelId]" type="checkbox" class="size-3.5 accent-[var(--accent)]" />
            <span class="min-w-0 flex-1 truncate">{{ m.label || m.modelId }}</span>
            <span v-if="m.contextWindow" class="shrink-0 font-mono text-[10.5px] text-muted-foreground">{{ Math.round(m.contextWindow / 1000) }}k</span>
          </label>
        </li>
      </ul>
      <template #footer>
        <Button variant="ghost" @click="pickerOpen = false">取消</Button>
        <Button
          variant="primary"
          :disabled="busyEngine === (pickingEngine?.id ?? '') || !pickCount"
          @click="confirmPick"
        >{{ busyEngine === pickingEngine?.id ? '接入中…' : `开放 ${pickCount} 个模型` }}</Button>
      </template>
    </SideDrawer>
  </div>
</template>
