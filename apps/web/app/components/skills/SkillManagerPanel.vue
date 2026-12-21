<template>
  <div :class="cn('mx-auto w-full @container', embedded ? 'px-0 py-0' : 'px-4 py-6 sm:px-8', !embedded && 'max-w-[1600px]')">
    <!-- ===== 全页页头 ===== -->
    <PageHeader v-if="!embedded" class="mb-5" title="技能" description="按创作环节找到技能，管理启停与挂载。导入或安装的技能默认停用，由你决定用不用。">
      <template #actions>
        <Button size="sm" variant="secondary" @click="marketOpen = true">
          <Compass class="mr-1 h-3.5 w-3.5" />发现技能
        </Button>
        <Button size="sm" variant="primary" @click="importOpen = true">
          <Upload class="mr-1 h-3.5 w-3.5" />导入技能
        </Button>
      </template>
    </PageHeader>

    <!-- ===== 嵌入式顶部：计数 + 导入 ===== -->
    <div v-else-if="!detailSkill" class="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <p class="text-[11.5px] text-muted-foreground">按环节管理启停与挂载</p>
      <Button size="sm" variant="ghost" @click="importOpen = true">
        <Upload class="mr-1 h-3.5 w-3.5" />导入技能
      </Button>
    </div>

    <!-- ===== 摘要条（全页一行 chips，替代 4 张 Stat） ===== -->
    <div v-if="!embedded" class="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-border bg-card px-4 py-2.5 text-[12.5px] text-muted-foreground">
      <span>已安装 <strong class="ml-0.5 font-mono text-[13px] font-semibold text-foreground">{{ all.length }}</strong></span>
      <span class="text-border">·</span>
      <span>已启用 <strong class="ml-0.5 font-mono text-[13px] font-semibold text-foreground">{{ enabledCount }}</strong></span>
      <span class="text-border">·</span>
      <span>覆盖 <strong class="ml-0.5 font-mono text-[13px] font-semibold text-foreground">{{ mountedSurfaceCount }}</strong> 个环节</span>
      <span class="text-border">·</span>
      <span>本地导入 <strong class="ml-0.5 font-mono text-[13px] font-semibold text-foreground">{{ localCount }}</strong></span>
    </div>

    <!-- ===== 主体：左栏 + 内容 + 详情 ===== -->
    <div
      :class="
        cn(
          'grid min-w-0 gap-4',
          embedded
            ? '@min-[620px]:grid-cols-[176px_minmax(0,1fr)] gap-2.5'
            : 'min-[1024px]:grid-cols-[208px_minmax(0,1fr)] min-[1440px]:grid-cols-[224px_minmax(0,1fr)_340px]',
        )
      "
    >
      <!-- 左栏分类（单轴：全部 / 环节 / 全局；嵌入式：当前环节 / 全部 / 已启用） -->
      <aside v-if="!embedded || !detailSkill" :class="cn('h-fit', embedded ? 'hidden p-0 @min-[620px]:block' : 'rounded-xl border border-border bg-card p-2.5')">
        <p v-if="!embedded" class="px-2 pb-1.5 pt-1 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">按环节</p>
        <button
          v-for="node in leftNodes"
          :key="node.key"
          type="button"
          :class="
            cn(
              'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors',
              active.key === node.key
                ? 'border-l-2 border-accent bg-accent/10 pl-1.5 text-foreground'
                : 'border-l-2 border-transparent pl-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground',
            )
          "
          @click="active = node"
        >
          <span class="truncate">{{ node.label }}</span>
          <span class="ml-auto font-mono text-[10.5px] opacity-70">{{ countOf(node) }}</span>
        </button>
      </aside>

      <!-- 内容区：列表或详情 -->
      <section v-if="embedded && detailSkill" class="min-w-0 @min-[620px]:col-span-2">
        <SkillDetailInspector
          :skill="detailSkill"
          embedded
          @back="closeDetail"
          @toggle-enabled="toggleEnabled"
          @toggle-mount="toggleMount"
          @remove="remove"
        />
      </section>

      <section v-else class="min-w-0">
        <!-- 窄容器下拉分类 -->
        <div v-if="embedded" class="mb-2 @min-[620px]:hidden">
          <select
            :value="active.key"
            aria-label="技能分类"
            class="h-8 w-full rounded-md border border-border bg-background px-2 text-[12px] outline-none focus:border-accent"
            @change="onNarrowCategory"
          >
            <option v-for="node in leftNodes" :key="node.key" :value="node.key">{{ node.label }}（{{ countOf(node) }}）</option>
          </select>
        </div>

        <!-- 工具条：搜索 / 来源 / 状态 / 排序 / 清空 -->
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <div class="relative min-w-[140px] flex-1">
            <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              v-model="keyword"
              type="search"
              aria-label="按名称、描述或 ID 过滤技能"
              placeholder="搜索名称 / 描述 / ID"
              class="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2 text-[12px] outline-none focus:border-accent"
            />
          </div>
          <select v-model="source" aria-label="来源筛选" class="h-8 rounded-md border border-border bg-background px-2 text-[12px]">
            <option value="all">全部来源</option>
            <option value="builtin">内置</option>
            <option value="github">GitHub</option>
            <option value="local">本地导入</option>
          </select>
          <select v-model="status" aria-label="状态筛选" class="h-8 rounded-md border border-border bg-background px-2 text-[12px]">
            <option value="all">全部状态</option>
            <option value="enabled">已启用</option>
            <option value="disabled">已停用</option>
          </select>
          <select v-model="sort" aria-label="排序" class="h-8 rounded-md border border-border bg-background px-2 text-[12px]">
            <option value="name">按名称</option>
            <option value="recent">最近安装</option>
          </select>
          <Button v-if="hasFilter" size="sm" variant="ghost" @click="clearFilters">清空筛选</Button>
        </div>

        <!-- 当前视角标题 -->
        <div class="mb-2.5 flex items-center gap-1.5">
          <component :is="embedded ? 'h3' : 'h2'" class="text-[13.5px] font-semibold">{{ active.label }}</component>
          <Badge tone="outline" class="font-mono">{{ shown.length }}</Badge>
        </div>

        <!-- 加载骨架 -->
        <div v-if="loading && !all.length" :class="cn('grid gap-3', embedded ? '@xl:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3')">
          <div v-for="i in 6" :key="i" :class="cn('animate-pulse rounded-lg border border-border bg-secondary/40', embedded ? 'h-[150px]' : 'h-[164px]')" />
        </div>

        <!-- 空态 -->
        <Empty
          v-else-if="!shown.length"
          mark="技"
          :title="emptyTitle"
          :description="emptyDescription"
          :class="embedded && '!px-3 !py-6'"
        >
          <template v-if="hasFilter">
            <Button size="sm" variant="secondary" @click="clearFilters">清空筛选</Button>
          </template>
          <template v-else>
            <div class="flex flex-wrap justify-center gap-2">
              <Button size="sm" variant="primary" @click="importOpen = true">导入 SKILL.md</Button>
              <Button size="sm" variant="secondary" @click="marketOpen = true">发现技能</Button>
            </div>
          </template>
        </Empty>

        <!-- 卡片网格 -->
        <div v-else :class="cn('grid gap-3', embedded ? 'grid-cols-1' : 'sm:grid-cols-2 xl:grid-cols-3')">
          <div v-for="s in shown" :key="s.id" :class="cn('min-w-0 rounded-lg transition-shadow', detailId === s.id && 'ring-2 ring-accent')">
            <SkillCard
              :skill="s"
              :compact="embedded"
              @open="openDetail"
              @toggle-enabled="toggleEnabled"
            />
          </div>
        </div>
      </section>

      <!-- 全页详情：≥1440 常驻列，<1440 右侧浮出覆盖层 -->
      <template v-if="!embedded && detailSkill">
        <div class="fixed inset-0 z-[124] bg-black/30 min-[1440px]:hidden" @click="closeDetail" />
        <aside
          class="fixed right-0 top-0 z-[125] h-screen w-full max-w-[360px] overflow-hidden rounded-l-lg border border-border bg-popover p-3 shadow-2xl min-[1440px]:static min-[1440px]:z-auto min-[1440px]:h-fit min-[1440px]:w-auto min-[1440px]:max-w-none min-[1440px]:rounded-lg min-[1440px]:p-3 min-[1440px]:shadow-none"
        >
          <SkillDetailInspector
            :skill="detailSkill"
            @back="closeDetail"
            @toggle-enabled="toggleEnabled"
            @toggle-mount="toggleMount"
            @remove="remove"
          />
        </aside>
      </template>
    </div>

    <!-- ===== 嵌入式底部 sticky 操作栏 ===== -->
    <div v-if="embedded" class="sticky bottom-0 z-10 mt-3 flex items-center justify-between gap-2 border-t border-border bg-background/95 py-2.5 backdrop-blur">
      <span class="text-[11.5px] text-muted-foreground">已启用 {{ enabledCount }} / 共 {{ all.length }}</span>
      <div class="flex items-center gap-1.5">
        <Button size="sm" variant="secondary" @click="importOpen = true">
          <Upload class="mr-1 h-3.5 w-3.5" />导入技能
        </Button>
        <Button size="sm" variant="primary" @click="emit('done')">完成</Button>
      </div>
    </div>

    <SkillMarketDrawer v-model="marketOpen" @installed="onInstalled" />
    <SkillImportDialog v-model="importOpen" @imported="onImported" />
  </div>
</template>

<script setup lang="ts">
import { Compass, Search, Upload } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { isTopOverlay, pushOverlay, removeOverlay } from '~/composables/useOverlayStack';
import {
  SKILL_SURFACES,
  STAGE_SURFACES,
  SURFACE_LABEL,
  type SkillItem,
  type SkillSurface,
  type ImportCommitResult,
} from '~/composables/useSkills';

const props = withDefaults(defineProps<{ embedded?: boolean; focusSurface?: SkillSurface }>(), { embedded: false, focusSurface: undefined });
const emit = defineEmits<{ changed: []; done: [] }>();

const api = useSkills();
const loading = ref(false);
const all = ref<SkillItem[]>([]);
const keyword = ref('');
const source = ref<'all' | 'builtin' | 'github' | 'local'>('all');
const status = ref<'all' | 'enabled' | 'disabled'>('all');
const sort = ref<'name' | 'recent'>('name');
const marketOpen = ref(false);
const importOpen = ref(false);
const detailId = ref<string | null>(null);

type NodeKey = 'all' | 'enabled' | 'global' | `surface:${SkillSurface}` | 'current';
type Node = { key: NodeKey; label: string; surface?: SkillSurface };
const active = ref<Node>({ key: 'all', label: '全部技能' });

/** 嵌入式左栏：当前环节（如有）/ 全部技能 / 已启用；全页左栏：全部 / 8 环节 / 全局 */
const leftNodes = computed<Node[]>(() => {
  if (props.embedded) {
    const nodes: Node[] = [];
    if (props.focusSurface && STAGE_SURFACES.includes(props.focusSurface)) {
      nodes.push({ key: 'current', label: `当前环节 · ${SURFACE_LABEL[props.focusSurface]}`, surface: props.focusSurface });
    }
    nodes.push({ key: 'all', label: '全部技能' }, { key: 'enabled', label: '已启用' });
    return nodes;
  }
  return [
    { key: 'all', label: '全部技能' },
    ...STAGE_SURFACES.map((s) => ({ key: `surface:${s}` as NodeKey, label: SURFACE_LABEL[s], surface: s })),
    { key: 'global', label: '全局技能' },
  ];
});

// 抽屉入口指定聚焦环节 → 默认选中当前环节
watch(
  () => props.focusSurface,
  (surface) => {
    if (surface && STAGE_SURFACES.includes(surface)) {
      active.value = { key: 'current', label: `当前环节 · ${SURFACE_LABEL[surface]}`, surface };
    }
  },
  { immediate: true },
);

function onNarrowCategory(e: Event) {
  const key = (e.target as HTMLSelectElement).value as NodeKey;
  const node = leftNodes.value.find((n) => n.key === key);
  if (node) active.value = node;
}

/** 计数只受左栏视角影响，不受工具条搜索/筛选影响，保持稳定参照 */
const countOf = (node: Node) => {
  if (node.key === 'all') return all.value.length;
  if (node.key === 'enabled') return all.value.filter((s) => s.enabled).length;
  if (node.key === 'global') return all.value.filter((s) => s.mountedSurfaces?.includes('global')).length;
  const surface = node.surface;
  return all.value.filter((s) => s.mountedSurfaces?.includes(surface!)).length;
};

const hasFilter = computed(() => !!keyword.value.trim() || source.value !== 'all' || status.value !== 'all');

const shown = computed(() => {
  const node = active.value;
  const k = keyword.value.trim().toLowerCase();
  const list = all.value.filter((s) => {
    if (node.key === 'enabled' && !s.enabled) return false;
    if (node.key === 'global' && !s.mountedSurfaces?.includes('global')) return false;
    if (node.surface && !s.mountedSurfaces?.includes(node.surface)) return false;
    if (source.value !== 'all' && s.source !== source.value) return false;
    if (status.value === 'enabled' && !s.enabled) return false;
    if (status.value === 'disabled' && s.enabled) return false;
    if (!k) return true;
    return (
      s.name.toLowerCase().includes(k) ||
      s.description.toLowerCase().includes(k) ||
      s.id.toLowerCase().includes(k) ||
      `${s.owner ?? ''}/${s.repo ?? ''}`.toLowerCase().includes(k)
    );
  });
  if (sort.value === 'recent') return [...list].sort((a, b) => (b.installedAt || '').localeCompare(a.installedAt || ''));
  return [...list].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
});

const detailSkill = computed(() => all.value.find((s) => s.id === detailId.value) ?? null);
const enabledCount = computed(() => all.value.filter((s) => s.enabled).length);
const localCount = computed(() => all.value.filter((s) => s.source === 'local').length);
const mountedSurfaceCount = computed(() => {
  const set = new Set<string>();
  for (const s of all.value) for (const f of s.mountedSurfaces ?? []) set.add(f);
  return SKILL_SURFACES.filter((f) => set.has(f)).length;
});

const emptyTitle = computed(() => (hasFilter.value ? '没有匹配当前条件的技能' : all.value.length ? '这个分类下还没有技能' : '还没有技能'));
const emptyDescription = computed(() =>
  hasFilter.value ? '换个关键词，或清空筛选。' : all.value.length ? '换个环节看看，或导入一个。' : '导入一个 SKILL.md，或去市场挑一个。',
);

function clearFilters() {
  keyword.value = '';
  source.value = 'all';
  status.value = 'all';
}

function openDetail(s: SkillItem) {
  detailId.value = s.id;
}
function closeDetail() {
  detailId.value = null;
}

/** 嵌入式详情视图时，注册一个 overlay 让第一次 Esc 返回列表而不是关抽屉 */
const detailOverlayId = `skill-detail:${useId()}`;
watch(
  [() => props.embedded, detailId],
  ([emb, id]) => (emb && id ? pushOverlay(detailOverlayId) : removeOverlay(detailOverlayId)),
);
const onDetailKey = (e: KeyboardEvent) => {
  if (!props.embedded || !detailId.value || e.key !== 'Escape') return;
  if (!isTopOverlay(detailOverlayId)) return;
  e.stopPropagation();
  closeDetail();
};
onMounted(() => {
  window.addEventListener('keydown', onDetailKey);
  load();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onDetailKey);
  removeOverlay(detailOverlayId);
});

async function load(force = false) {
  if (loading.value && !force) return;
  loading.value = true;
  try {
    all.value = (await api.list()).skills ?? [];
    if (detailId.value && !all.value.some((s) => s.id === detailId.value)) detailId.value = null;
  } catch (e: any) {
    notify(`加载技能失败：${e?.message ?? '未知错误'}`);
  } finally {
    loading.value = false;
  }
}

async function toggleEnabled(skill: SkillItem) {
  const next = !skill.enabled;
  skill.enabled = next;
  try {
    const res = await api.setEnabled(skill.id, next);
    if (res.skill) Object.assign(skill, res.skill);
    emit('changed');
  } catch (e: any) {
    skill.enabled = !next;
    notify(`切换启用状态失败：${e?.message ?? '未知错误'}`);
  }
}

async function toggleMount(skill: SkillItem, surface: SkillSurface) {
  const on = !skill.mountedSurfaces.includes(surface);
  const backup = [...skill.mountedSurfaces];
  skill.mountedSurfaces = on ? [...backup, surface] : backup.filter((s) => s !== surface);
  try {
    const res = await api.setMount(skill.id, surface, on);
    if (res.skill) skill.mountedSurfaces = res.skill.mountedSurfaces;
    emit('changed');
  } catch (e: any) {
    skill.mountedSurfaces = backup;
    notify(`更新挂载失败：${e?.message ?? '未知错误'}`);
  }
}

async function remove(skill: SkillItem) {
  try {
    await api.uninstall(skill.id);
    all.value = all.value.filter((s) => s.id !== skill.id);
    if (detailId.value === skill.id) detailId.value = null;
    notify(`已卸载 ${skill.name}`);
    emit('changed');
  } catch (e: any) {
    notify(`卸载失败：${e?.message ?? '未知错误'}`);
  }
}

function onInstalled() {
  load(true);
  emit('changed');
}

function onImported(_results: ImportCommitResult[]) {
  load(true);
  emit('changed');
}
</script>
