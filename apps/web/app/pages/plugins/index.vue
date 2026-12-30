<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="插件生态"
      title="插件中心"
      description="列表只看状态和下一步，配置只在插件详情里改。一个插件、一处配置、一个状态。"
    >
      <template #actions>
        <Button size="sm" variant="primary" @click="createOpen = true">自制插件</Button>
        <Button size="sm" :disabled="center.loading.value" @click="host.refreshAll">重新检测</Button>
      </template>
    </PageHeader>

    <div
      v-if="center.error.value && !rows.length"
      class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive"
    >
      {{ center.error.value }}
      <button class="ml-2 underline" @click="host.refreshAll">重试</button>
    </div>
    <SkeletonRows v-else-if="center.loading.value && !rows.length" :count="3" />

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
        v-model:query="query"
        v-model:category="category"
        v-model:state="stateFilter"
        v-model:price="priceFilter"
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

      <ul v-else class="grid gap-1.5">
        <li
          v-for="row in filteredRows"
          :key="row.id"
          :data-plugin-row="row.id"
          class="overflow-hidden rounded-[10px] border border-border bg-background/40 transition-colors hover:bg-background/70"
        >
          <div class="flex items-center gap-2 pr-2.5">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-2 pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
              :aria-label="`查看 ${row.name} 详情`"
              @click="navigateTo(`/plugins/${encodeURIComponent(row.id)}`)"
            >
              <span :class="cn('grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-muted-foreground', row.state === 'not_enabled' && 'opacity-45 grayscale')">
                <component :is="rowIcon(row)" class="size-4" />
              </span>
              <span class="grid min-w-0 gap-0.5">
                <span class="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span class="truncate text-[13px] font-medium leading-tight">{{ row.name }}</span>
                  <PluginStatusBadge :state="row.state" />
                  <PluginPriceBadges :price-types="row.priceTypes" :pricing="row.pricing" />
                  <span v-if="!row.reviewed && !row.builtin" class="rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">未经审核</span>
                </span>
                <span class="truncate text-[11px] leading-tight text-muted-foreground">
                  {{ row.statusMessage || row.description }}
                </span>
              </span>
            </button>

            <Button
              v-if="row.state === 'not_installed'"
              size="sm"
              variant="primary"
              class="shrink-0"
              @click="onInstall(row)"
            >
              <Download class="size-3.5" />{{ installLabel(row) }}
            </Button>
            <Button
              v-else-if="row.state === 'not_ready'"
              size="sm"
              variant="primary"
              class="shrink-0"
              @click="onNextAction(row)"
            >
              {{ row.nextActionLabel || '去配置' }}
            </Button>
            <Button
              v-else-if="row.state === 'not_enabled' && row.type === 'connector'"
              size="sm"
              variant="primary"
              class="shrink-0"
              @click="navigateTo(`/plugins/${encodeURIComponent(row.id)}`)"
            >
              去启用
            </Button>
            <Switch
              v-else
              :model-value="row.state === 'ready'"
              :disabled="center.loading.value"
              size="sm"
              class="shrink-0"
              :label="`${row.state === 'ready' ? '停用' : '启用'} ${row.name}`"
              @update:model-value="(v: boolean) => center.setEnabled(row.id, v)"
            />
          </div>
        </li>
      </ul>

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

    <PluginAuditPanel />
    <PluginCreateDialog v-model="createOpen" @created="onCreated" />
    <PluginMemberGateDialog v-model="gateOpen" :view="gateView" :ctx="pricingCtx" @done="host.refreshAll" />
    <PublishExtensionGuideDialog v-model="host.guideOpen.value" />
  </div>
</template>

<script setup lang="ts">
/**
 * 插件中心列表（P0 重建，规范 §5）：搜索 + 分类 + 状态四态 + 价格类型筛选；
 * 行只露状态徽标 + 价格标识 + 主操作，默认收起、不内嵌配置，第一屏 ≤6 行；
 * 分支按 manifest type/runtime 派生（usePluginHost），不按插件 id 硬编码。
 */
import { BookOpen, Download, FileText, NotebookText, PlugZap, Puzzle, Radio, Send } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { PluginPriceType, PluginState } from '~/types/plugin';
import { PLUGIN_STATE_LABEL } from '~/types/plugin';
import type { PluginView } from '~/composables/usePluginHost';
import { needsMemberGate } from '~/components/plugin-core/model';
import type { PluginPricingContext } from '~/types/plugin';

definePageMeta({ title: '插件中心' });

const host = usePluginHost();
const center = host.center;
const route = useRoute();
const query = ref('');
const category = ref<string>(typeof route.query.category === 'string' ? route.query.category : 'all');
const stateFilter = ref<'all' | PluginState>('all');
const priceFilter = ref<'all' | PluginPriceType>('all');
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
  const q = query.value.trim().toLowerCase();
  return rows.value.filter((r) => {
    if (category.value !== 'all' && (r.category || 'other') !== category.value) return false;
    if (stateFilter.value !== 'all' && r.state !== stateFilter.value) return false;
    if (priceFilter.value !== 'all' && !r.priceTypes.includes(priceFilter.value)) return false;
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

const onNextAction = (row: PluginView) => {
  if (row.nextActionLabel === '授权本站点') return host.askTrust();
  if (row.nextActionLabel === '安装入口') {
    host.guideOpen.value = true;
    return;
  }
  if (row.nextActionLabel === '重新检测') return host.detect(row);
  return navigateTo(`/plugins/${encodeURIComponent(row.id)}`);
};

const clearFilters = () => { query.value = ''; category.value = 'all'; stateFilter.value = 'all'; priceFilter.value = 'all'; };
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
  navigateTo(`/plugins/${encodeURIComponent(row.id)}`);
};
const onCreated = (id: string) => {
  createOpen.value = false;
  void host.refreshAll().then(() => navigateTo(`/plugins/${encodeURIComponent(id)}`));
};
onMounted(async () => {
  await host.refreshAll();
  const shareCode = typeof route.query.share_code === 'string' ? route.query.share_code : '';
  if (shareCode) {
    const r = await center.importShare(shareCode);
    if (r.ok && r.plugin) navigateTo(`/plugins/${encodeURIComponent(r.plugin.id)}`);
  }
});
</script>
