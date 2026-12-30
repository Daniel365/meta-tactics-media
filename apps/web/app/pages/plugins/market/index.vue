<template>
  <div class="page-stack">
    <PageHeader
      title="插件市场"
      description="点任意插件看权限与价格，安装后到插件中心配置。"
    >
      <template #actions>
        <NuxtLink to="/plugins/author"><Button size="sm">作者工作台</Button></NuxtLink>
        <NuxtLink to="/plugins"><Button size="sm" variant="primary">我的插件</Button></NuxtLink>
      </template>
    </PageHeader>

    <div
      v-if="market.error.value && !products.length"
      class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive"
    >
      {{ market.error.value }}
      <button class="ml-2 underline" @click="reload">重试</button>
    </div>

    <Panel v-else title="全部插件">
      <p
        v-if="market.fallback.value"
        class="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400"
      >
        市场统计接口尚未就绪（联调点）：以下为现有插件目录，评分与安装量暂缺时明示未知、不假零；免费安装与会员引导可正常走。
      </p>
      <p
        v-if="market.paidEnabled.value === false"
        class="mb-4 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground"
        data-paid-disabled
      >
        付费生态尚未开启：积分插件暂不能购买（不假装可买），免费与会员通道正常；已买断授权不受影响。
      </p>

      <!-- 筛选与插件中心同组件：搜索+排行一层，分类/价格一层 -->
      <PluginFilterBar
        class="mb-4"
        v-model:query="ui.query"
        search-placeholder="搜索插件、作者或能力"
        :groups="filterGroups"
        :sort="{ label: '排行', active: ui.sort, options: sorts }"
        :total="products.length"
        :shown="filtered.length"
        @update:group="onFilterGroup"
        @update:sort="ui.sort = $event as PluginMarketSort"
        @clear="clearFilters"
      />

      <SkeletonCards
        v-if="market.loading.value && !products.length"
        :count="6"
        cols-class="grid-cols-1 sm:grid-cols-2 xl:grid-cols-3"
      />
      <div v-else-if="!filtered.length" class="py-10 text-center text-[13px] text-muted-foreground">
        {{ products.length ? '没有符合条件的插件，换个筛选试试。' : '市场暂时没有插件。' }}
      </div>
      <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <PluginMarketCard
          v-for="p in filtered"
          :key="p.id"
          :product="p"
          :paid-enabled="market.paidEnabled.value"
          @view="openProduct"
          @action="openProduct"
        />
      </div>

      <template #footer>
        <p class="text-xs leading-relaxed text-muted-foreground">
          安装后到插件中心授权配置；评价只对已安装用户开放。
        </p>
      </template>
    </Panel>
  </div>
</template>

<script setup lang="ts">
/**
 * 插件市场页（§11.6/§13.6）：分类 + 搜索 + 排行（安装量/评分/新上架/推荐）+ 免费/积分/会员筛选。
 * 商品卡只露名称、一句话、作者、评分/安装量、价格标识与权限概要；点卡进商品详情看权限一屏。
 * 筛选状态存 useState，进商品页返回保留；无横向滚动条、亮暗窄窗自适应。
 */
import { CATEGORY_LABEL } from '~/components/plugin-core/model';
import type { PluginMarketProduct, PluginMarketSort, PluginPriceType } from '~/types/plugin';

definePageMeta({ title: '插件市场' });

const market = usePluginMarket();
const route = useRoute();
const ui = useState('plugin-market-ui', () => ({
  query: '',
  category: 'all',
  price: 'all' as 'all' | PluginPriceType,
  sort: 'recommended' as PluginMarketSort,
}));
if (typeof route.query.category === 'string') ui.value.category = route.query.category;

const products = market.products;
const sorts: Array<{ key: PluginMarketSort; label: string }> = [
  { key: 'recommended', label: '推荐' },
  { key: 'installs', label: '安装量' },
  { key: 'rating', label: '评分' },
  { key: 'newest', label: '新上架' },
];
const categories = computed(() => {
  const counts = new Map<string, { key: string; label: string; count: number }>();
  for (const p of products.value) {
    const key = p.category || 'other';
    const cur = counts.get(key) ?? { key, label: CATEGORY_LABEL[key] ?? key, count: 0 };
    cur.count += 1;
    counts.set(key, cur);
  }
  return [{ key: 'all', label: '全部', count: products.value.length }, ...counts.values()];
});
const priceFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: products.value.length },
  { key: 'free' as const, label: '免费', count: products.value.filter((p) => p.price_types?.includes('free')).length },
  { key: 'points' as const, label: '积分', count: products.value.filter((p) => p.price_types?.includes('points')).length },
  { key: 'member' as const, label: '会员', count: products.value.filter((p) => p.price_types?.includes('member')).length },
]);
const filterGroups = computed(() => [
  { key: 'category', label: '分类', active: ui.value.category, options: categories.value },
  { key: 'price', label: '价格', active: ui.value.price, options: priceFilters.value },
]);
const onFilterGroup = (key: string, value: string) => {
  if (key === 'category') ui.value.category = value;
  if (key === 'price') ui.value.price = value as 'all' | PluginPriceType;
};
const clearFilters = () => { ui.value.query = ''; ui.value.category = 'all'; ui.value.price = 'all'; };

const filtered = computed(() => {
  const q = ui.value.query.trim().toLowerCase();
  const rows = products.value.filter((p) => {
    if (ui.value.category !== 'all' && (p.category || 'other') !== ui.value.category) return false;
    if (ui.value.price !== 'all' && !p.price_types?.includes(ui.value.price)) return false;
    if (!q) return true;
    return [p.name, p.summary, p.description, p.author_name, p.author, p.provider, ...(p.capabilities ?? [])]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
  const byName = (a: PluginMarketProduct, b: PluginMarketProduct) => a.name.localeCompare(b.name, 'zh');
  switch (ui.value.sort) {
    case 'installs':
      return [...rows].sort((a, b) => (b.install_count ?? -1) - (a.install_count ?? -1) || byName(a, b));
    case 'rating':
      return [...rows].sort((a, b) => (b.rating_avg ?? -1) - (a.rating_avg ?? -1) || byName(a, b));
    case 'newest':
      return [...rows].sort(
        (a, b) =>
          String(b.listed_at ?? b.updated_at ?? '').localeCompare(String(a.listed_at ?? a.updated_at ?? '')) ||
          byName(a, b),
      );
    default:
      return [...rows].sort(
        (a, b) =>
          Number(!!b.recommended) - Number(!!a.recommended) ||
          (b.install_count ?? -1) - (a.install_count ?? -1) ||
          byName(a, b),
      );
  }
});

const openProduct = (p: PluginMarketProduct) =>
  navigateTo(`/plugins/market/${encodeURIComponent(p.id)}`);
const reload = () => market.loadProducts({ sort: ui.value.sort }, true);

onMounted(async () => {
  await market.loadProducts({ sort: ui.value.sort });
  await market.loadPaidEnabled();
});
</script>
