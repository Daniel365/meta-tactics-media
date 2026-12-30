<template>
  <div class="grid gap-3" data-library-browser>
    <!-- 定位文案：素材库是你挑中的素材，不是采集结果的另一个列表 -->
    <p class="text-[12.5px] leading-relaxed text-muted-foreground" data-library-intro>
      <b class="font-semibold text-foreground">素材库是你挑中的素材。</b>
      在选题池点「加入素材库」，或写稿、拆解时自动加入的，都会收在这里；移出只是不再收录，选题池里还在。
    </p>
    <!-- 吸顶结果条：条数 + 已选筛选 chips + 排序切换；滚动时筛选由左侧栏承接 -->
    <div ref="filterBarRef" class="sticky top-0 z-20 -mx-1 bg-background/95 px-1 py-1 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div class="grid gap-1.5">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <strong class="text-[13px] font-semibold">共 {{ total }} 条素材</strong>
          <span v-if="activeCount" class="text-[11.5px] text-muted-foreground">/ 已选 {{ activeCount }} 项筛选</span>
          <span class="text-[11.5px] text-muted-foreground">· 已选 {{ selectedIds.length }} 条</span>

          <!-- 窄屏：筛选控件折叠在这里，桌面常驻左侧栏 -->
          <Button
            size="sm"
            variant="ghost"
            class="h-8 border border-border px-2.5 text-[12px] lg:hidden"
            :aria-expanded="mobileFilterOpen"
            @click="mobileFilterOpen = !mobileFilterOpen"
          >
            <SlidersHorizontal class="mr-1 h-3.5 w-3.5" />筛选
            <span v-if="activeCount" class="ml-1 font-mono text-[10px]">{{ activeCount }}</span>
          </Button>

          <button
            v-if="activeCount"
            type="button"
            class="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            @click="resetFilters"
          >清除</button>

          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            <Segmented :model-value="view" :options="viewOptions" aria-label="素材视图" @update:model-value="setView" />
            <!-- 封面卡形态只在卡片视图下有意义 -->
            <Segmented
              v-if="view === 'cards'"
              :model-value="cardLayout"
              :options="layoutOptions"
              aria-label="封面卡形态"
              @update:model-value="setLayout"
            />
            <Button size="sm" variant="primary" @click="importOpen = true"><Plus class="h-3 w-3" />导入素材</Button>
          </div>
        </div>

        <!-- 已选条件 chips -->
        <div v-if="activeTags.length" class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="tag in activeTags"
            :key="tag.key"
            type="button"
            class="group inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] transition-colors hover:border-ring/60"
            :aria-label="`移除筛选 ${tag.label}`"
            @click="removeTag(tag)"
          >
            {{ tag.label }}<X class="h-3 w-3 text-muted-foreground transition-colors group-hover:text-foreground" />
          </button>
        </div>

        <!-- 窄屏展开的筛选控件 -->
        <div v-if="mobileFilterOpen" class="rounded-xl border border-border bg-card p-2.5 lg:hidden">
          <LibraryFilterControls
            v-model="filters"
            v-model:keyword="keyword"
            :total="total"
            :favorite-count="favoriteCount"
            :platform-groups="platformGroups"
            :type-groups="typeGroups"
          />
        </div>
      </div>
    </div>

    <div class="grid items-start gap-3 lg:grid-cols-[188px_minmax(0,1fr)]">
      <!-- 左侧常驻筛选栏（桌面）：与选题页同一套布局口径 -->
      <aside class="hidden lg:block" aria-label="筛选素材">
        <div :class="cn('sticky top-14 rounded-xl border border-border bg-card p-2.5', stuck && 'shadow-sm')">
          <div class="mb-2 flex items-center justify-between">
            <span class="inline-flex items-center gap-1.5 text-[12px] font-semibold">
              <SlidersHorizontal class="h-3.5 w-3.5 text-primary" />筛选素材
              <span
                v-if="activeCount"
                class="rounded-full bg-foreground px-1.5 py-0.5 font-mono text-[10px] leading-none text-background"
              >{{ activeCount }}</span>
            </span>
            <button
              v-if="activeCount"
              type="button"
              class="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              @click="resetFilters"
            >清空</button>
          </div>
          <LibraryFilterControls
            v-model="filters"
            v-model:keyword="keyword"
            :total="total"
            :favorite-count="favoriteCount"
            :platform-groups="platformGroups"
            :type-groups="typeGroups"
          />
        </div>
      </aside>

      <Panel padded>
        <template #header>
          <div class="flex items-center gap-2">
            <FolderOpen class="h-4 w-4 text-primary" />
            <span>素材资产</span>
          </div>
        </template>

        <div v-if="error" class="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
          {{ error }} <button type="button" class="underline" @click="reload">重试</button>
        </div>

        <template v-if="items.length">
          <!-- 批选条两视图共用：批量移出只改标记不删行，真删除只在单条更多菜单里 -->
          <div class="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <button
              type="button"
              class="rounded-md border border-border px-1.5 py-0.5 transition-colors hover:border-ring/60 hover:text-foreground"
              :disabled="!items.length"
              @click="togglePageSelection"
            >{{ pageAllSelected ? '取消本页全选' : '全选本页' }}</button>
            <Button v-if="selectedIds.length" size="sm" variant="outline" class="h-6 px-2 text-[11px]" :disabled="batchBusy" data-batch-remove-from-library @click="batchRemoveFromLibrary">{{ batchBusy ? '移出中…' : `批量移出素材库 ${selectedIds.length}` }}</Button>
          </div>
          <template v-if="view === 'cards'">
            <!-- 封面卡也走时间轴分组：分组头 + 组内卡片网格，和列表视图口径一致 -->
            <div class="grid gap-4">
              <section v-for="group in timelineGroups" :key="group.key" class="grid gap-1.5">
                <header class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <h3 class="text-[15px] font-semibold leading-snug">{{ group.label }}</h3>
                  <span v-if="group.sublabel" class="text-[11px] text-muted-foreground">{{ group.sublabel }}</span>
                  <span class="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">{{ group.items.length }} 条</span>
                </header>
                <!-- 上下形态：多列小网格；左右形态：少列宽卡，封面定宽在左 -->
                <div :class="cn('grid gap-2.5', cardLayout === 'horizontal' ? 'grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5')">
                  <LibraryAssetCard
                    v-for="item in group.items"
                    :key="item.id"
                    :item="item"
                    :layout="cardLayout"
                    :selected="selectedIds.includes(item.id)"
                    @update:selected="setSelected(item.id, $event)"
                    @toggle-favorite="toggleFavorite"
                    @remove-from-library="removeFromLibrary"
                    @remove="askDelete"
                    @open="openItem"
                    @enriched="onEnriched"
                  />
                </div>
              </section>
            </div>
          </template>
          <LibraryTimeline
            v-else
            :groups="timelineGroups"
            :selected-ids="selectedIds"
            @update:selected="setSelected"
            @toggle-favorite="toggleFavorite"
            @remove-from-library="removeFromLibrary"
            @remove="askDelete"
          />
        </template>
        <!-- 真空态（没挑过任何素材）与筛选空态分开：前者教去选题池挑，后者教清筛选 -->
        <Empty
          v-else-if="!busy && !total && !activeCount && !keyword.trim()"
          mark="材"
          title="素材库还是空的"
          description="素材库是你挑中的素材。去选题池点「加入素材库」，挑中的就会收在这里；写稿、拆解时也会自动加入。"
          data-library-empty
        >
          <div class="flex flex-wrap justify-center gap-2">
            <Button size="sm" variant="primary" @click="goSources">去选题池挑素材</Button>
            <Button size="sm" variant="outline" @click="importOpen = true">导入素材</Button>
          </div>
        </Empty>
        <Empty v-else-if="!busy" mark="材" title="没有符合条件的素材" description="素材库是你挑中的素材，这里是被当前筛选排除了。调整筛选条件，或去选题池再挑几条加入。">
          <div class="flex flex-wrap justify-center gap-2">
            <Button size="sm" variant="primary" @click="resetFilters">清除筛选</Button>
            <Button size="sm" variant="outline" @click="goSources">去选题池</Button>
          </div>
        </Empty>
        <div v-else class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          <div v-for="n in pageSize" :key="n" class="grid gap-1.5">
            <Skeleton variant="line" class="aspect-video h-auto w-full" />
            <Skeleton variant="text" class="h-3.5 w-full" />
            <Skeleton variant="text" class="h-3 w-3/4" />
          </div>
        </div>

        <template #footer>
          <div class="flex items-center justify-between">
            <span class="text-[11px] text-muted-foreground">第 {{ page }} / {{ totalPages }} 页</span>
            <div class="flex gap-1.5">
              <Button size="sm" :disabled="page <= 1 || busy" @click="goPage(page - 1)"><ChevronLeft class="h-3.5 w-3.5" />上一页</Button>
              <Button size="sm" :disabled="page >= totalPages || busy" @click="goPage(page + 1)">下一页<ChevronRight class="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        </template>
      </Panel>
    </div>

    <LibraryImportDrawer v-model="importOpen" @imported="reload" />

    <!--
      素材详情层：视频播放、图文看图集、公众号长文读正文。
      按 __preview_kind 分流，类型由 MediaPreview 内部再判（type + 详情正文）。
    -->
    <MediaPreview
      v-model:open="previewOpen"
      v-model:index="previewIndex"
      :items="previewItems"
      :workspace-id="workspace?.id"
      @saved-change="onPreviewSavedChange"
    />

    <!-- 真删除二次确认：与移出分开说清，删了选题池里也没了；被引用后端 409 原样 toast -->
    <Dialog
      :model-value="Boolean(deleteTarget)"
      title="删除这条素材？"
      :description="deleteTarget ? `「${deleteTarget.title || '未命名素材'}」删了选题池里也没了，无法恢复。只是不想收在素材库里，用「移出素材库」就好，选题池里还在。` : ''"
      @update:model-value="onDeleteDialogUpdate"
    >
      <template #footer>
        <Button size="sm" variant="ghost" :disabled="deleteBusy" @click="deleteTarget = null">取消</Button>
        <Button size="sm" variant="destructive" :disabled="deleteBusy" data-confirm-delete @click="confirmDelete">{{ deleteBusy ? '删除中…' : '删除素材' }}</Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight, FolderOpen, Plus, SlidersHorizontal, X } from 'lucide-vue-next';
import type { LibraryFilters, LibraryItem, SideTreeGroup } from '~/components/library/shared';
import { groupByTimeline, isLibraryFavorite, sourceLabel } from '~/components/library/shared';
import { useStickySentinel } from '~/composables/useStickySentinel';
import { useLibrarySave, type SavedChange } from '~/composables/useLibrarySave';
import { cn } from '~/lib/utils';

/** embedded = 选题页 tab 内嵌：空态去选题池切 tab，不整页跳；独立 /library 页跳 /sources */
const props = defineProps<{ embedded?: boolean }>();
const emit = defineEmits<{ 'go-sources': [] }>();
const goSources = () => {
  if (props.embedded) emit('go-sources');
  else navigateTo('/sources');
};

const VIEW_STORAGE_KEY = 'metadream-library-view';
const LAYOUT_STORAGE_KEY = 'metadream-library-card-layout';
const FACET_PAGE_SIZE = 200;

const api = useApi();
const { setSaved, batchSetSaved } = useLibrarySave();
const workspace = useWorkspace();
/** 库内行归一：精选认 library_favorite，saved 缺省按库内成员 true（列表只回 saved=1） */
const normalizeLibraryItem = (i: LibraryItem): LibraryItem => ({
  ...i,
  favorite: isLibraryFavorite(i),
  library_favorite: isLibraryFavorite(i),
  saved: i.saved ?? true,
});
const normalizeLibraryItems = (list: unknown): LibraryItem[] =>
  Array.isArray(list) ? list.map((i) => normalizeLibraryItem(i as LibraryItem)) : [];
/** 素材库接口一律带当前工作台：切换/重建工作台时旧请求必须作废 */
const wsId = computed(() => String(workspace.value?.id ?? ''));
const libBase = (wid: string) => `/workspaces/${encodeURIComponent(wid)}/library`;
const route = useRoute();
const keyword = ref(String(route.query.q ?? ''));
const filters = ref<LibraryFilters>({ sources: [], favorite: 'all', range: 'all', types: [] });
const view = ref<'cards' | 'timeline'>('cards');
const viewOptions = [
  { key: 'cards', label: '封面卡' },
  { key: 'timeline', label: '时间轴' },
];
/** 封面卡形态：默认上下，可切左右；选择持久化，下次进来沿用 */
const cardLayout = ref<'vertical' | 'horizontal'>('vertical');
const layoutOptions = [
  { key: 'vertical', label: '上下' },
  { key: 'horizontal', label: '左右' },
];
/** 窄屏筛选控件折叠开关 */
const mobileFilterOpen = ref(false);
/** 两个视图都按时间分组：cards 是组内网格，timeline 是组内行列表 */
const page = ref(1);
const pageSize = 24;
const items = ref<LibraryItem[]>([]);
const total = ref(0);
const selectedIds = ref<string[]>([]);
const importOpen = ref(false);
const busy = ref(false);
const error = ref('');

/** 吸顶结果条哨兵：滚出视野时左侧栏加投影，提示筛选已由左栏承接 */
const filterBarRef = ref<HTMLElement | null>(null);
const { stuck, observe } = useStickySentinel();
watch(filterBarRef, (el) => observe(el), { flush: 'post' });

/**
 * 预览层状态：素材点击进 MediaPreview。
 *
 * 分流判据改过一次，原因值得记下来：
 *   旧版是「有 source_id 且 video_ready → 走视频情报，否则只显示封面」。
 *   而 video_ready 本质是「这条是抖音视频」——小红书图文和公众号长文
 *   天生没有可播源，被一律压成封面，正文明明在 sources.fulltext 里却没人读。
 *   现在只有「真能播」的才走视频情报，其余交给 MediaPreview 按类型渲染，
 *   详情数据走 /library/:id/detail（正文 + 配图）。
 */
const previewOpen = ref(false);
const previewIndex = ref(0);
const previewItems = ref<any[]>([]);
const toPreviewItem = (i: LibraryItem) => (i.source_id && i.video_ready && i.form === 'short_video'
  ? { ...i, id: i.source_id, __preview_kind: 'source' }
  : { ...i, __preview_kind: 'media' });
/**
 * 打开预览：按「当前视图实际展示的顺序」建预览列表。
 * 封面卡视图按时间分组重新排过序，用 items 的原始下标会指到另一条素材，
 * 所以统一用当前展示的扁平顺序。
 */
const openItem = (item: LibraryItem) => {
  const shown = view.value === 'cards' ? timelineGroups.value.flatMap((g) => g.items) : items.value;
  previewItems.value = shown.map(toPreviewItem);
  previewIndex.value = Math.max(0, shown.findIndex((i) => i.id === item.id));
  previewOpen.value = true;
};

/** 分类树计数：从一份全量样本派生（后端分页，最多取 200 条），不写死 */
const facetItems = ref<LibraryItem[]>([]);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const timelineGroups = computed(() => groupByTimeline(items.value));
const pageAllSelected = computed(() => items.value.length > 0 && items.value.every((i) => selectedIds.value.includes(i.id)));

const countBy = (pick: (item: LibraryItem) => string | undefined): SideTreeGroup[] => {
  const map = new Map<string, number>();
  for (const item of facetItems.value) {
    const key = pick(item);
    if (!key) continue;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([value, count]) => ({ value, count, label: sourceLabel(value) }))
    .sort((a, b) => b.count - a.count);
};

const platformGroups = computed(() => countBy((i) => i.source || 'other'));
const typeGroups = computed<SideTreeGroup[]>(() => {
  const labelOf: Record<string, string> = {
    video: '视频', image: '图片', article: '图文', post: '动态', other: '其他',
    import: '导入', analysis: '分析', render: '成片',
  };
  return countBy((i) => i.type || 'other').map((g) => ({ ...g, label: labelOf[g.value] ?? g.value }));
});
const favoriteCount = computed(() => facetItems.value.filter((i) => isLibraryFavorite(i)).length);

const typeLabel = (value: string) => typeGroups.value.find((g) => g.value === value)?.label ?? value;

/** 已选条件：每一项都能单独移除，口径与选题页一致 */
const activeTags = computed(() => [
  ...filters.value.sources.map((value) => ({ key: `s-${value}`, label: sourceLabel(value), field: 'sources' as const, value })),
  ...filters.value.types.map((value) => ({ key: `t-${value}`, label: typeLabel(value), field: 'types' as const, value })),
  ...(filters.value.favorite === 'all' ? [] : [{ key: 'favorite', label: filters.value.favorite === 'true' ? '已精选' : '未精选', field: 'favorite' as const, value: 'all' }]),
  ...(filters.value.range === 'all' ? [] : [{ key: 'range', label: filters.value.range === '7d' ? '近 7 天' : '近 30 天', field: 'range' as const, value: 'all' }]),
  ...(keyword.value.trim() ? [{ key: 'keyword', label: `“${keyword.value.trim()}”`, field: 'keyword' as const, value: '' }] : []),
]);
const activeCount = computed(() => activeTags.value.length);

const removeTag = (tag: (typeof activeTags.value)[number]) => {
  if (tag.field === 'keyword') { keyword.value = ''; return; }
  if (tag.field === 'favorite' || tag.field === 'range') {
    filters.value = { ...filters.value, [tag.field]: tag.value };
    return;
  }
  filters.value = { ...filters.value, [tag.field]: filters.value[tag.field].filter((v) => v !== tag.value) };
};

const setView = (next: string) => {
  view.value = next === 'timeline' ? 'timeline' : 'cards';
  try { localStorage.setItem(VIEW_STORAGE_KEY, view.value); } catch { /* ignore storage failure */ }
};

const setLayout = (next: string) => {
  cardLayout.value = next === 'horizontal' ? 'horizontal' : 'vertical';
  try { localStorage.setItem(LAYOUT_STORAGE_KEY, cardLayout.value); } catch { /* ignore storage failure */ }
};

const setSelected = (id: string, checked: boolean) => {
  const next = new Set(selectedIds.value);
  if (checked) next.add(id); else next.delete(id);
  selectedIds.value = [...next];
};

const togglePageSelection = () => {
  const pageIds = items.value.map((i) => i.id);
  if (pageAllSelected.value) {
    selectedIds.value = selectedIds.value.filter((id) => !pageIds.includes(id));
    return;
  }
  selectedIds.value = [...new Set([...selectedIds.value, ...pageIds])];
};

let facetSeq = 0;
const loadFacets = async () => {
  const wid = wsId.value;
  const seq = ++facetSeq;
  if (!wid) { facetItems.value = []; return; }
  try {
    const res = await api.get<{ items: LibraryItem[]; total: number }>(`${libBase(wid)}?page=1&pageSize=${FACET_PAGE_SIZE}`);
    if (seq !== facetSeq || wid !== wsId.value) return;
    facetItems.value = normalizeLibraryItems(res?.items);
  } catch {
    if (seq !== facetSeq || wid !== wsId.value) return;
    facetItems.value = [];
  }
};

/**
 * 请求序号：筛选现在是实时的，连点几个 chip 会有多个请求在飞，
 * 只让最后一次的结果落地，避免旧响应盖掉新结果。
 */
let loadSeq = 0;

const load = async () => {
  const seq = ++loadSeq;
  const wid = wsId.value;
  if (!wid) {
    items.value = [];
    total.value = 0;
    busy.value = false;
    error.value = '';
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize),
      q: keyword.value.trim(),
    });
    if (filters.value.sources.length) params.set('source', filters.value.sources.join(','));
    if (filters.value.types.length) params.set('type', filters.value.types.join(','));
    if (filters.value.favorite !== 'all') params.set('favorite', filters.value.favorite);
    if (filters.value.range !== 'all') params.set('range', filters.value.range);

    const res = await api.get<{ items: LibraryItem[]; total: number }>(`${libBase(wid)}?${params}`);
    if (seq !== loadSeq || wid !== wsId.value) return;
    items.value = normalizeLibraryItems(res?.items);
    total.value = Number(res?.total ?? 0);
    selectedIds.value = selectedIds.value.filter((id) => items.value.some((i) => i.id === id));
  } catch (e: any) {
    if (seq !== loadSeq || wid !== wsId.value) return;
    error.value = e.message ?? '加载失败';
    items.value = [];
    total.value = 0;
  } finally {
    if (seq === loadSeq) busy.value = false;
  }
};

const reload = () => { page.value = 1; void load(); void loadFacets(); };
const goPage = (p: number) => { page.value = Math.max(1, p); void load(); };
/**
 * 清空筛选：有改动时交给 watch 触发；本来就全空时 watch 不会触发，
 * 这里兜底 reload，保证点「清空」总有反馈。
 */
const resetFilters = () => {
  const hadFilter = Boolean(keyword.value.trim()) || activeCount.value > 0;
  keyword.value = '';
  filters.value = { sources: [], favorite: 'all', range: 'all', types: [] };
  if (!hadFilter) reload();
};

/** 库内星标 = 精选（library_favorite），与加入素材库是两件事 */
const toggleFavorite = async (item: LibraryItem) => {
  const wid = wsId.value;
  if (!wid) return;
  try {
    const updated = await api.post(`${libBase(wid)}/${encodeURIComponent(item.id)}/favorite`, {});
    if (wid !== wsId.value) return;
    const next = Boolean(updated?.library_favorite ?? updated?.favorite);
    item.favorite = next;
    item.library_favorite = next;
    const facet = facetItems.value.find((i) => i.id === item.id);
    if (facet) { facet.favorite = next; facet.library_favorite = next; }
    notify(next ? '已设为精选' : '已取消精选');
  } catch (e: any) { notify(e.message ?? '操作失败'); }
};

/** 移出素材库：幂等设定 saved=false，只改标记不删行，选题池里还在 */
const removeFromLibrary = async (item: LibraryItem) => {
  const wid = wsId.value;
  if (!wid) return;
  try {
    await setSaved({ workspaceId: wid, id: String(item.source_id ?? item.id), saved: false, saved_from: 'detail', item });
    if (wid !== wsId.value) return;
    items.value = items.value.filter((i) => i.id !== item.id);
    facetItems.value = facetItems.value.filter((i) => i.id !== item.id);
    selectedIds.value = selectedIds.value.filter((id) => id !== item.id);
    total.value = Math.max(0, total.value - 1);
    notify('已移出素材库，选题池里还在');
  } catch (e: any) { notify(e.message ?? '移出失败'); }
};

const batchBusy = ref(false);
/** 批量移出：走 batch-save 幂等置 0，不逐条 toggle */
const batchRemoveFromLibrary = async () => {
  const wid = wsId.value;
  const ids = [...selectedIds.value];
  if (!wid || !ids.length || batchBusy.value) return;
  batchBusy.value = true;
  try {
    const updated = await batchSetSaved({ workspaceId: wid, ids, saved: false, saved_from: 'batch' });
    if (wid !== wsId.value) return;
    items.value = items.value.filter((i) => !ids.includes(i.id));
    facetItems.value = facetItems.value.filter((i) => !ids.includes(i.id));
    total.value = Math.max(0, total.value - ids.length);
    selectedIds.value = [];
    notify(`已移出素材库 ${updated || ids.length} 条，选题池里还在`);
  } catch (e: any) {
    notify(e.message ?? '批量移出失败');
  } finally {
    batchBusy.value = false;
  }
};

/** 真删除：先二次确认，确认后删行；被流水线/成稿引用后端 409，错误原样 toast */
const deleteTarget = ref<LibraryItem | null>(null);
const deleteBusy = ref(false);
const askDelete = (item: LibraryItem) => { deleteTarget.value = item; };
const onDeleteDialogUpdate = (open: boolean) => {
  if (!open && !deleteBusy.value) deleteTarget.value = null;
};
const confirmDelete = async () => {
  const wid = wsId.value;
  const target = deleteTarget.value;
  if (!wid || !target || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await api.del(`${libBase(wid)}/${encodeURIComponent(target.id)}`);
    if (wid !== wsId.value) return;
    deleteTarget.value = null;
    notify('已删除素材');
    await load();
    await loadFacets();
  } catch (e: any) {
    notify(e.message ?? '删除失败');
  } finally {
    deleteBusy.value = false;
  }
};

/** 详情里加入/移出后同步库列表：移出即从列表消失，重新加入则重拉对齐排序 */
const onPreviewSavedChange = (change: SavedChange) => {
  if (change.saved) {
    void load();
    void loadFacets();
    return;
  }
  const hit = (i: LibraryItem) => String(i.source_id ?? i.id) === change.id;
  if (items.value.some(hit)) total.value = Math.max(0, total.value - 1);
  items.value = items.value.filter((i) => !hit(i));
  facetItems.value = facetItems.value.filter((i) => !hit(i));
  selectedIds.value = selectedIds.value.filter((id) => id !== change.id);
};

/** 卡片手动补采结果合并回列表行，不整表刷新 */
const onEnriched = (res: any) => {
  const idx = items.value.findIndex((i) => String(i.source_id ?? i.id) === String(res?.id));
  if (idx < 0) return;
  items.value[idx] = normalizeLibraryItem({ ...items.value[idx], ...res });
};

onMounted(() => {
  try {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY);
    if (saved === 'timeline' || saved === 'cards' || saved === 'list') {
      view.value = saved === 'timeline' ? 'timeline' : 'cards';
    }
    if (localStorage.getItem(LAYOUT_STORAGE_KEY) === 'horizontal') cardLayout.value = 'horizontal';
  } catch { /* ignore storage failure */ }
  if (wsId.value) {
    void load();
    void loadFacets();
  }
});

/** 工作台切换（含会话/账号切换后 workspace 异步就绪）：清掉上一台的一切内存态并重拉 */
watch(wsId, (wid, prev) => {
  if (wid === prev) return;
  ++loadSeq;
  ++facetSeq;
  items.value = [];
  facetItems.value = [];
  total.value = 0;
  selectedIds.value = [];
  error.value = '';
  busy.value = false;
  page.value = 1;
  previewOpen.value = false;
  previewItems.value = [];
  if (wid) {
    void load();
    void loadFacets();
  }
});

/**
 * 筛选即时生效：控件一改就重新拉数据，回到第 1 页（换条件后停在第 3 页没有意义）。
 * 关键词走 300ms 防抖，避免每敲一个字发一次请求；chip 切换是离散操作，直接触发。
 */
let keywordTimer: ReturnType<typeof setTimeout> | undefined;
watch(keyword, () => {
  clearTimeout(keywordTimer);
  keywordTimer = setTimeout(() => { page.value = 1; void load(); }, 300);
});
watch(filters, () => { page.value = 1; void load(); }, { deep: true });
onBeforeUnmount(() => clearTimeout(keywordTimer));
</script>
