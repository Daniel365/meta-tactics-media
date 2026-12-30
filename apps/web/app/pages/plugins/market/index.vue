<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="插件生态"
      title="插件市场"
      description="发现归市场，配置归详情。基础能力免费，高级插件会员免费装或积分买断双通道；点任意商品看权限一屏。"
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

    <Panel v-else title="全部插件" :description="panelDescription">
      <p
        v-if="market.fallback.value"
        class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400"
      >
        市场统计接口尚未就绪（联调点）：以下为现有插件目录，评分与安装量暂缺时明示未知、不假零；免费安装与会员引导可正常走。
      </p>
      <p
        v-if="market.paidEnabled.value === false"
        class="mb-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground"
        data-paid-disabled
      >
        付费生态尚未开启：积分插件暂不能购买（不假装可买），免费与会员通道正常；已买断授权不受影响。
      </p>

      <!-- 筛选条：搜索 + 分类 + 价格类型 + 排行，全部换行不横滚 -->
      <div class="mb-3 grid gap-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <SearchBox
            v-model="ui.query"
            class="min-w-[200px] flex-1 sm:max-w-xs"
            placeholder="搜索插件、作者或能力"
            aria-label="搜索插件"
          />
          <span class="text-[12px] text-muted-foreground">排行</span>
          <div class="flex flex-wrap gap-1.5" role="group" aria-label="排行方式">
            <button
              v-for="s in sorts"
              :key="s.key"
              type="button"
              class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
              :class="ui.sort === s.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
              @click="ui.sort = s.key"
            >
              {{ s.label }}
            </button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="分类筛选">
            <span class="text-[12px] text-muted-foreground">分类</span>
            <button
              v-for="c in categories"
              :key="c.key"
              type="button"
              class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
              :class="ui.category === c.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
              @click="ui.category = c.key"
            >
              {{ c.label }} {{ c.count }}
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="价格类型筛选">
            <span class="text-[12px] text-muted-foreground">价格</span>
            <button
              v-for="p in priceFilters"
              :key="p.key"
              type="button"
              class="rounded-full border px-2.5 py-1 text-[12px] transition-colors"
              :class="ui.price === p.key ? 'border-primary bg-primary/10 font-medium text-primary' : 'border-border text-muted-foreground hover:bg-secondary'"
              @click="ui.price = p.key"
            >
              {{ p.label }} {{ p.count }}
            </button>
          </div>
        </div>
      </div>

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
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">
          市场只管买不买、装不装；安装完成跳插件中心详情授权配置，市场不出现配置控件。
          评价只对已安装用户开放，评分与安装量由后端统计。基础能力（知识连接等）永久免费。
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
const panelDescription = computed(
  () => `${filtered.value.length} / ${products.value.length} 个插件 · 标识管怎么获得：免费 / 积分 / 会员，双通道双标识。`,
);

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
