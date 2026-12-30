<template>
  <Panel
    title="已购与更新"
    description="已购未装 / 已装 / 按次单价一处看清；更新带变更与新增权限确认，付费升级明示，不静默扩权。"
  >
    <p v-if="message" class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
      {{ message }}
    </p>
    <div v-if="loading && !items.length" class="py-6 text-center text-[13px] text-muted-foreground">正在读取已购授权…</div>
    <div v-else-if="!items.length" class="py-6 text-center text-[13px] text-muted-foreground">
      还没有已购插件。去
      <NuxtLink to="/plugins/market" class="text-primary underline">插件市场</NuxtLink>
      发现免费、会员与积分插件。
    </div>
    <ul v-else class="divide-y divide-border">
      <li v-for="item in items" :key="item.plugin_id" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <div class="grid min-w-0 flex-1 gap-0.5">
          <p class="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium">
            {{ item.name }}
            <PluginPriceBadges v-if="item.price_types?.length" :price-types="item.price_types" :pricing="item.pricing" />
            <span class="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {{ item.installed ? '已装' : '已购未装' }}
            </span>
            <span
              v-if="item.upgradable"
              class="rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
            >有更新 v{{ item.latest_version }}</span>
          </p>
          <p class="text-[12px] leading-relaxed text-muted-foreground">
            {{ grantLine(item) }}
            <template v-if="item.update?.changelog"> · 变更：{{ item.update.changelog }}</template>
            <template v-if="item.update?.added_permissions?.length">
              · 新增权限 {{ item.update.added_permissions.length }} 项，更新前逐项确认
            </template>
            <template v-if="item.update?.upgrade_points_price">
              · 付费升级（金额见确认弹窗订单摘要），不升级可继续用旧版
            </template>
          </p>
        </div>
        <Button v-if="item.upgradable && item.installed" size="sm" variant="primary" @click="askUpdate(item)">
          查看更新
        </Button>
        <Button size="sm" @click="goConfigure(item)">{{ item.installed ? '去配置' : '安装并配置' }}</Button>
      </li>
    </ul>

    <PluginInstallConfirmDialog
      v-model="confirmOpen"
      :product="confirmProduct"
      mode="update"
      :paid-enabled="market.paidEnabled.value"
      :busy="busy"
      :error="confirmError"
      @confirm="doUpdate"
    />
  </Panel>
</template>

<script setup lang="ts">
/**
 * 已购库与更新提示（§11.6）：插件中心列表派生已购状态。
 * 配置仍只在插件中心详情；更新确认复用安装确认一屏（新增权限/付费升级明示）。
 */
import type { PluginMarketProduct, PluginOwnedItem } from '~/types/plugin';

const market = usePluginMarket();
const items = ref<PluginOwnedItem[]>([]);
const message = ref('');
const loading = ref(true);
const confirmOpen = ref(false);
const confirmProduct = ref<PluginMarketProduct | null>(null);
const confirmItem = ref<PluginOwnedItem | null>(null);
const confirmError = ref('');
const busy = ref(false);

const grantLine = (item: PluginOwnedItem) => {
  switch (item.grant_source) {
    case 'buyout':
      return `已买断 · 长期有效${item.version ? ` · 当前 v${item.version}` : ''}`;
    case 'member':
      return '会员权益 · 到期停用、配置保留，续费恢复';
    case 'trial':
      return `试用中${item.trial_expires_at ? ` · 到期 ${item.trial_expires_at.slice(0, 10)}` : ''}，到期停用保留配置`;
    case 'per_use':
      return `按次使用积分${item.per_use_points ? ` · 每次 ${item.per_use_points} 积分` : ''}，失败不扣费`;
    case 'free':
      return '免费授权 · 长期有效';
    default:
      return item.installed ? '已接入' : '已购授权，安装后去详情配置';
  }
};

const goConfigure = (item: PluginOwnedItem) =>
  navigateTo(item.installed ? `/plugins/${encodeURIComponent(item.plugin_id)}` : `/plugins/market/${encodeURIComponent(item.plugin_id)}`);

const askUpdate = async (item: PluginOwnedItem) => {
  confirmItem.value = item;
  confirmError.value = '';
  await market.loadProducts();
  const product =
    market.products.value.find((p) => p.id === item.plugin_id) ??
    (await market.loadProduct(item.plugin_id));
  confirmProduct.value = product
    ? {
        ...product,
        latest_version: item.latest_version ?? product.latest_version,
        versions: item.update ? [item.update, ...(product.versions ?? [])] : product.versions,
      }
    : null;
  if (confirmProduct.value) confirmOpen.value = true;
};

const doUpdate = async () => {
  if (!confirmItem.value || busy.value) return;
  busy.value = true;
  confirmError.value = '';
  try {
    const acceptPaid = (confirmItem.value.update?.upgrade_points_price ?? 0) > 0;
    const r = await market.update(confirmItem.value.plugin_id, acceptPaid);
    if (r.ok) {
      confirmOpen.value = false;
      await load();
    } else {
      confirmError.value = r.message;
    }
  } finally {
    busy.value = false;
  }
};

const load = async () => {
  loading.value = true;
  try {
    const [lib] = await Promise.all([market.loadLibrary(), market.loadPaidEnabled()]);
    items.value = lib.items;
    message.value = lib.message;
  } finally {
    loading.value = false;
  }
};
onMounted(load);
</script>
