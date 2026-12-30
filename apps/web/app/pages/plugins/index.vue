<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="插件生态"
      title="插件中心"
      description="列表只看状态和下一步，配置只在插件详情里改。一个插件、一处配置、一个状态。"
    >
      <template #actions>
        <NuxtLink to="/plugins/market"><Button size="sm">插件市场</Button></NuxtLink>
        <NuxtLink to="/plugins/author"><Button size="sm">作者工作台</Button></NuxtLink>
        <Button size="sm" variant="primary" @click="createOpen = true">自制插件</Button>
        <Button size="sm" :disabled="center.loading.value" @click="() => host.refreshAll(true)">重新检测</Button>
      </template>
    </PageHeader>

    <div
      v-if="center.error.value && !rows.length"
      class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive"
    >
      {{ center.error.value }}
      <button class="ml-2 underline" @click="() => host.refreshAll(true)">重试</button>
    </div>
    <!-- 冷启动骨架与表格同形同高；有缓存数据时永不进这里（返回列表不闪白） -->
    <Panel v-else-if="!center.loaded.value && !rows.length" title="全部插件" description="正在读取插件目录…">
      <div class="min-h-[280px]"><SkeletonTable :rows="5" :cols="5" /></div>
    </Panel>

    <Panel
      v-else
      title="全部插件"
      :description="`${rows.length} 个插件 · ${readyCount} 个就绪。点任意一行进详情配置；开关拨动即时生效。`"
    >
      <div
        v-if="center.marketError.value"
        class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-600"
      >
        插件目录读取异常：{{ center.marketError.value }}（已接入插件仍正常显示）
      </div>

      <PluginFilterBar
        class="mb-3"
        v-model:query="ui.query"
        v-model:category="ui.category"
        v-model:state="ui.state"
        v-model:price="ui.price"
        :categories="categories"
        :states="stateFilters"
        :prices="priceFilters"
        :total="rows.length"
        :shown="filteredRows.length"
        @clear="clearFilters"
      />

      <div v-if="!filteredRows.length" class="py-10 text-center text-[13px] text-muted-foreground">
        {{ rows.length ? '没有符合条件的插件，换个筛选试试。' : '暂无插件。' }}
      </div>

      <PluginTable
        v-else
        :rows="filteredRows"
        v-model:sort-key="ui.sort_key"
        v-model:sort-dir="ui.sort_dir"
        @row-click="openDetail"
        @mouseover="prefetchRow"
        @focusin="prefetchRow"
      >
        <template #icon="{ row }">
          <component :is="rowIcon(row)" class="size-4" />
        </template>
        <template #badges="{ row }">
          <span v-if="!row.reviewed && !row.builtin" class="shrink-0 rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">未经审核</span>
        </template>
        <template #actions="{ row }">
          <Button
            v-if="row.state === 'not_installed'"
            size="sm"
            variant="primary"
            @click="onInstall(row)"
          >
            <Download class="size-3.5" />{{ installLabel(row) }}
          </Button>
          <Button
            v-else-if="row.state === 'not_ready'"
            size="sm"
            variant="primary"
            @click="onNextAction(row)"
          >
            {{ row.nextActionLabel || '去配置' }}
          </Button>
          <Button
            v-else-if="row.state === 'not_enabled' && row.type === 'connector'"
            size="sm"
            variant="primary"
            @click="openDetail(row)"
          >
            去启用
          </Button>
          <Switch
            v-else
            :model-value="row.state === 'ready'"
            :disabled="center.loading.value"
            size="sm"
            :label="`${row.state === 'ready' ? '停用' : '启用'} ${row.name}`"
            @update:model-value="(v: boolean) => center.setEnabled(row.id, v)"
          />
        </template>
      </PluginTable>

      <template #footer>
        <details class="group">
          <summary class="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground">
            关于插件生态
          </summary>
          <div class="mt-2 grid gap-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
            <p>
              系统只提供生态、安装入口与接入规范，不代装、不代升级、不代卸载；插件本体由你自行安装到本机/浏览器后回连，状态真实检测。
              管理端不配置、不上下架、不管控你的插件，也看不到你的配置与内容。
            </p>
            <p>
              状态只有四种：未安装 / 未启用 / 未就绪 / 就绪。价格标识管怎么获得：免费 / 积分 / 会员，
              双通道插件同时展示会员与积分。配置只在插件详情一处改，其他页面只展示结果或跳转。
            </p>
            <p>目录来源：{{ center.marketSource.value === 'remote' ? '远端目录' : '本地目录' }}。</p>
          </div>
        </details>
      </template>
    </Panel>

    <PluginOwnedPanel />
    <PluginAuditPanel />
    <PluginCreateDialog v-model="createOpen" @created="onCreated" />
    <PluginMemberGateDialog v-model="gateOpen" :view="gateView" :ctx="pricingCtx" @done="() => host.refreshAll(true)" />
    <PublishExtensionGuideDialog v-model="host.guideOpen.value" />
  </div>
</template>

<script setup lang="ts">
/**
 * 插件中心列表（shadcn/ui 表格版）：搜索 + 分类 + 状态四态 + 价格类型筛选；
 * 列 = 插件 / 状态 / 价格 / 说明 / 操作，名称与状态可排序。
 * 筛选与排序存 useState：进详情再返回原样保留；数据缓存优先不全量刷新闪白。
 * 分支按 manifest type/runtime 派生（usePluginHost），不按插件 id 硬编码。
 */
import { BookOpen, Download, FileText, NotebookText, PlugZap, Puzzle, Radio, Send } from 'lucide-vue-next';
import type { PluginPriceType, PluginState } from '~/types/plugin';
import { PLUGIN_STATE_LABEL } from '~/types/plugin';
import type { PluginView } from '~/composables/usePluginHost';
import { needsMemberGate } from '~/components/plugin-core/model';
import type { PluginPricingContext } from '~/types/plugin';
import type { PluginSortKey } from '~/components/plugin-core/PluginTable.vue';

definePageMeta({ title: '插件中心' });

const host = usePluginHost();
const center = host.center;
const route = useRoute();
/** 筛选/排序跨详情往返保留（字段全下划线）；URL 带 category 时以 URL 为准。 */
const ui = useState('plugin-list-ui', () => ({
  query: '',
  category: 'all',
  state: 'all' as 'all' | PluginState,
  price: 'all' as 'all' | PluginPriceType,
  sort_key: '' as PluginSortKey,
  sort_dir: 1 as 1 | -1,
  scroll_top: 0,
}));
if (typeof route.query.category === 'string') ui.value.category = route.query.category;
/** 详情页「← 插件中心」据此走浏览器后退，恢复滚动位置。 */
useState('plugin-list-visited', () => false).value = true;
const createOpen = ref(false);
const gateOpen = ref(false);
const gateView = ref<PluginView | null>(null);
const pricingCtx = ref<PluginPricingContext | null>(null);

const rows = host.rows;
const readyCount = computed(() => rows.value.filter((r) => r.state === 'ready').length);

const categories = computed(() => {
  const counts = new Map<string, { key: string; label: string; count: number }>();
  for (const r of rows.value) {
    const key = r.category || 'other';
    const cur = counts.get(key) ?? { key, label: r.categoryLabel, count: 0 };
    cur.count += 1;
    counts.set(key, cur);
  }
  return [{ key: 'all', label: '全部', count: rows.value.length }, ...counts.values()];
});
const stateFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: rows.value.length },
  ...(Object.keys(PLUGIN_STATE_LABEL) as PluginState[]).map((key) => ({
    key,
    label: PLUGIN_STATE_LABEL[key],
    count: rows.value.filter((r) => r.state === key).length,
  })),
]);
const priceFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: rows.value.length },
  { key: 'free' as const, label: '免费', count: rows.value.filter((r) => r.priceTypes.includes('free')).length },
  { key: 'points' as const, label: '积分', count: rows.value.filter((r) => r.priceTypes.includes('points')).length },
  { key: 'member' as const, label: '会员', count: rows.value.filter((r) => r.priceTypes.includes('member')).length },
]);

const filteredRows = computed(() => {
  const q = ui.value.query.trim().toLowerCase();
  return rows.value.filter((r) => {
    if (ui.value.category !== 'all' && (r.category || 'other') !== ui.value.category) return false;
    if (ui.value.state !== 'all' && r.state !== ui.value.state) return false;
    if (ui.value.price !== 'all' && !r.priceTypes.includes(ui.value.price)) return false;
    if (!q) return true;
    return [r.name, r.providerLabel, r.description, r.typeLabel, ...r.capabilityLabels]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
});

const iconMap: Record<string, any> = {
  'book-open': BookOpen,
  notebook: NotebookText,
  'notebook-text': NotebookText,
  'file-text': FileText,
  plug: PlugZap,
  puzzle: Puzzle,
  radio: Radio,
  send: Send,
};
const typeIcon: Record<string, any> = {
  connector: BookOpen,
  extension_guide: Send,
  local_bridge: Radio,
  tool: PlugZap,
};
const rowIcon = (row: PluginView) =>
  iconMap[(row.icon || '').toLowerCase()] ?? typeIcon[row.type] ?? Puzzle;

const openDetail = (row: PluginView) => {
  ui.value.scroll_top = window.scrollY; // 返回时恢复（路由 savedPosition 之外再兜一层）
  return navigateTo(`/plugins/${encodeURIComponent(row.id)}`);
};
const onScroll = () => { ui.value.scroll_top = window.scrollY; };
onBeforeUnmount(() => window.removeEventListener('scroll', onScroll));
/** 悬停/聚焦某行即预取详情定价，点进去不后弹出门禁横幅。 */
const prefetchRow = (e: Event) => {
  const id = (e.target as HTMLElement).closest?.('[data-plugin-row]')?.getAttribute('data-plugin-row');
  if (id) host.prefetchDetail(id);
};

const onNextAction = (row: PluginView) => {
  if (row.nextActionLabel === '授权本站点') return host.askTrust();
  if (row.nextActionLabel === '安装入口') {
    host.guideOpen.value = true;
    return;
  }
  if (row.nextActionLabel === '重新检测') return host.detect(row);
  return openDetail(row);
};

const clearFilters = () => { ui.value.query = ''; ui.value.category = 'all'; ui.value.state = 'all'; ui.value.price = 'all'; };
const installLabel = (row: PluginView) =>
  row.priceTypes.includes('member') ? '会员免费装' : row.priceTypes.includes('points') ? '积分获得' : '安装';
const onInstall = async (row: PluginView) => {
  pricingCtx.value = row.memberGate
    ? { paid_enabled: !!row.memberGate.paid_enabled, member_tier: row.memberGate.current_tier, member_active: row.memberGate.current_tier !== 'none', member_gate: row.memberGate }
    : await center.loadPricingContext(row.id);
  if (row.memberGate ? !row.memberGate.allowed : needsMemberGate(row, pricingCtx.value)) {
    gateView.value = row;
    gateOpen.value = true;
    return;
  }
  openDetail(row);
};
const onCreated = (id: string) => {
  createOpen.value = false;
  void host.refreshAll(true).then(() => navigateTo(`/plugins/${encodeURIComponent(id)}`));
};
onMounted(async () => {
  window.addEventListener('scroll', onScroll, { passive: true });
  if (ui.value.scroll_top > 0) {
    await nextTick();
    requestAnimationFrame(() => window.scrollTo(0, ui.value.scroll_top));
  }
  await host.refreshAll(); // 缓存优先：从详情返回不全量刷新
  const shareCode = typeof route.query.share_code === 'string' ? route.query.share_code : '';
  if (shareCode) {
    const r = await center.importShare(shareCode);
    if (r.ok && r.plugin) navigateTo(`/plugins/${encodeURIComponent(r.plugin.id)}`);
  }
});
</script>
