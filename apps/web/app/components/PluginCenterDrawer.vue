<template>
  <SideDrawer
    :model-value="open"
    title="插件中心"
    size="lg"
    storage-key="plugin-center"
    @update:model-value="handleOpenChange"
  >
    <!-- 说明文字很长，放头部会把标题挤成两行；挂到 header-extra 里做悬浮说明 -->
    <template #header-extra>
      <span class="group/info relative mt-0.5 shrink-0">
        <Info class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        <span
          role="tooltip"
          class="pointer-events-none absolute right-0 top-full z-10 mt-1.5 w-[260px] rounded-lg border border-border bg-popover px-3 py-2 text-left text-[11.5px] leading-relaxed text-muted-foreground opacity-0 shadow-xl transition-opacity group-hover/info:opacity-100"
        >插件生态：系统提供目录、安装入口与接入规范，不代装；插件由你自行安装到本机/浏览器后回连，功能由插件赋予。开放安装，任何人可装。</span>
      </span>
    </template>
    <div class="grid min-w-0 gap-3">
      <Tabs v-model="tabProxy" :tabs="tabs" />

      <div v-if="center.loading.value && !center.plugins.value.length" class="grid gap-2">
        <SkeletonRows :count="3" />
      </div>

      <div v-else-if="center.error.value && !center.plugins.value.length" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[12.5px] text-destructive">
        {{ center.error.value }}
        <button class="ml-2 underline" @click="center.refresh(true)">重试</button>
      </div>

      <template v-else>
        <!-- 插件入口：manifest uiSlots 的新语义——Drawer 内分组，不再生成侧栏顶级菜单 -->
        <section v-if="center.activeTab.value === 'entries'" class="grid gap-2.5">
          <div class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
            插件入口按 manifest 声明的归属分组收纳在下方。后续新增插件默认只进这里，侧栏菜单保持恒定。
          </div>
          <div
            v-if="!center.groupedSlots.value.length"
            class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground"
          >
            暂无插件入口声明。可在「插件生态」查看目录并自行安装插件。
          </div>
          <div v-for="group in center.groupedSlots.value" :key="group.section" class="grid gap-1.5">
            <p class="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{{ group.label }}</p>
            <button
              v-for="slot in group.slots"
              :key="`${slot.pluginId}:${slot.path}`"
              type="button"
              class="flex w-full items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-secondary"
              @click="center.closeDrawer(); navigateTo(slot.path)"
            >
              <PlugZap class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate text-[13px]">{{ slot.label }}</span>
              <Badge v-if="slot.badge" tone="outline" class="font-mono">{{ slot.badge }}</Badge>
              <span class="text-[12px] text-muted-foreground">打开 →</span>
            </button>
          </div>
        </section>

        <!-- 已安装插件 -->
        <section v-else-if="center.activeTab.value === 'installed'" class="grid min-w-0 gap-2.5">
          <div v-if="!center.installed.value.length" class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground">
            暂无已接入插件，前往「插件生态」查看目录并自行安装。
          </div>
          <PluginCard
            v-for="p in center.installed.value"
            :key="p.id"
            :plugin="p"
            :busy="center.loading.value"
            @toggle="(id, v) => center.setEnabled(id, v)"
            @uninstall="(id) => center.uninstall(id)"
            @save-settings="(id, s) => center.saveSettings(id, s)"
            @open-detail="gotoDetail"
          />
        </section>

        <!-- 插件生态（registry 目录；已接入指 manifest 接入生态，本体由用户自行安装回连） -->
        <section v-else-if="center.activeTab.value === 'market'" class="grid min-w-0 gap-2.5">
          <div class="flex flex-wrap items-center gap-2">
            <input
              v-model="marketQuery"
              type="search"
              placeholder="搜索市场插件…"
              class="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-[12.5px] outline-none placeholder:text-muted-foreground focus:border-primary"
              @keyup.enter="doMarketSearch"
            />
            <Button size="sm" variant="secondary" :disabled="center.marketLoading.value" @click="doMarketSearch">
              <Search class="h-3.5 w-3.5" /> 搜索
            </Button>
            <Button size="sm" variant="ghost" :disabled="center.marketLoading.value" @click="center.loadMarket(true)">
              <RefreshCw class="h-3.5 w-3.5" /> 刷新
            </Button>
          </div>
          <div class="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[11.5px] leading-relaxed text-muted-foreground">
            目录来源：{{ center.marketSource.value === 'remote' ? '远端 registry' : '本地 registry.json' }}（共 {{ center.market.value.length }} 项）。
            系统不代装/代升级/代卸载：带 repo 的插件请自行下载安装本体；提供方插件（George / 元弈）同样需自行安装，开放任何人使用。
          </div>
          <div v-if="center.marketError.value" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-600">
            {{ center.marketError.value }}
          </div>

          <div class="rounded-lg border border-dashed border-border p-3 text-[12px] leading-relaxed text-muted-foreground">
            安装入口只给引导：点插件卡上的「自行安装引导」，按说明把插件本体装到你的本机/浏览器，
            装好后回连并重新检测连接状态。系统不会替你装好。
          </div>

          <div v-if="center.marketLoading.value && !center.market.value.length" class="grid gap-2">
            <SkeletonRows :count="3" />
          </div>
          <div v-else-if="!center.market.value.length" class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground">
            生态目录暂无插件。可配置 PLUGIN_REGISTRY_URL 指向远端清单。
          </div>
          <PluginMarketCard
            v-for="item in center.market.value"
            :key="item.id"
            :item="item"
            :busy="installing"
            @install="onInstall"
            @open-detail="gotoDetail"
          />
        </section>

        <!-- 本地桥接：按插件分组，每个声明桥接能力的插件独立分组，互不覆盖探测状态 -->
        <section v-else class="grid gap-3">
          <div
            v-if="!center.bridgeGroups.value.length"
            class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground"
          >
            尚未发现桥接插件。开启接入一个声明了 <span class="font-mono">local.agent</span> / <span class="font-mono">offline</span> 能力的插件后回到这里。
          </div>
          <div
            v-for="group in center.bridgeGroups.value"
            :key="group.plugin.id"
            class="grid gap-2.5 rounded-xl border border-border bg-card/40 p-3"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[13px] font-semibold">{{ group.plugin.name || group.plugin.id }}</span>
              <Badge :tone="group.plugin.enabled ? 'success' : 'muted'">
                {{ group.plugin.enabled ? '接入已开启' : '接入已关闭' }}
              </Badge>
              <Badge v-if="group.probe" :tone="probeOk(group) ? 'accent' : 'danger'" class="font-mono">
                {{ probeOk(group) ? '已连接' : '未连接' }}
              </Badge>
              <span v-if="typeof group.probe?.latencyMs === 'number'" class="font-mono text-[11px] text-muted-foreground">
                {{ group.probe?.latencyMs }}ms
              </span>
              <Button
                size="sm"
                variant="ghost"
                class="ml-auto"
                :disabled="!!probing[group.plugin.id]"
                @click="doProbe(group.plugin.id)"
              >
                <RefreshCw class="h-3.5 w-3.5" />
                {{ probing[group.plugin.id] ? '探测中…' : '探测' }}
              </Button>
            </div>
            <PluginBridgeConfig
              :plugin="group.plugin"
              :probe="group.probe"
              :events="group.steps"
              :probing="!!probing[group.plugin.id]"
              :saving="center.loading.value"
              @probe="doProbe"
              @toggle="(id, v) => center.setEnabled(id, v)"
              @configure="(id) => gotoDetail(id, 'plugin-settings')"
            />
          </div>
        </section>
      </template>
    </div>
  </SideDrawer>
</template>

<script setup lang="ts">
import { Info, PlugZap, RefreshCw, Search } from 'lucide-vue-next';
import type { PluginCenterTab, PluginMarketItem } from '~/types/plugin';

const center = usePluginCenter();
const open = computed(() => center.open.value);
/** 按插件 id 记录探测中状态，多插件分组时不会互相覆盖 */
const probing = reactive<Record<string, boolean>>({});

/** 市场搜索与手动安装 */
const marketQuery = ref('');
const installing = ref(false);

const doMarketSearch = () => void center.loadMarket(true, marketQuery.value);

const onInstall = async (item: PluginMarketItem) => {
  // 系统不代装：只给自行安装引导（详情页有分步说明）
  notify('系统不代装插件：请按详情页引导自行下载安装到本机/浏览器，装好后回连检测');
  await gotoDetail(item.id);
};
const tabs = computed(() => [
  {
    key: 'entries',
    label: '插件入口',
    hint: String(center.groupedSlots.value.reduce((n, g) => n + g.slots.length, 0)),
  },
  { key: 'installed', label: '已接入', hint: String(center.installed.value.length) },
  { key: 'market', label: '插件生态', hint: String(center.market.value.length) },
  {
    key: 'bridge',
    label: '本地桥接',
    hint: String(center.bridgeGroups.value.length || 0),
  },
]);

const probeOk = (g: { probe?: { ok?: boolean; online?: boolean } }) => g.probe?.ok ?? g.probe?.online ?? false;

/** Sheet emits plain boolean; write straight into the singleton so AppSidebar and /plugins share state. */
const handleOpenChange = (v: boolean) => {
  if (v) center.openDrawer(undefined, undefined);
  else center.closeDrawer();
};

const tabProxy = computed<string>({
  get: () => center.activeTab.value,
  set: (v) => {
    center.activeTab.value = v as PluginCenterTab;
    // 从侧栏打开时 openDrawer 没带 tab=market，手动点过来必须自己拉一次，
    // 否则市场永远停在上一次的空状态（loadMarket 内部按 marketLoaded 去重，重复点不重复请求）。
    if (v === 'market') void center.loadMarket();
    // 本地桥接同理：首次点进来补探测一次，卡片里的「桥接在线/离线」不再是「未探测」
    if (v === 'bridge') center.probeMissingBridges();
  },
});

const doProbe = async (id: string) => {
  probing[id] = true;
  try {
    await center.probe(id);
  } finally {
    probing[id] = false;
  }
};

const gotoDetail = async (id: string, hash?: string) => {
  center.closeDrawer();
  const path = `/plugins/${encodeURIComponent(id)}`;
  // 已经停在详情页时组件不会重挂载：带同 hash 再点 router 也不会变，带新 hash 时 watch 又可能早于抽屉滚动锁释放，
  // 所以同路径一律在这里等抽屉关掉后手动滚一次；跨页由详情页的 onMounted / hash watch 负责。
  const samePathHere = window.location.pathname === path;
  await navigateTo(`${path}${hash ? `#${hash}` : ''}`);
  if (samePathHere && hash) {
    // 等抽屉的滚动锁（body overflow:hidden）释放后再滚，否则同页跳转会被静默吞掉
    let tries = 0;
    const run = () => {
      const el = document.getElementById(hash);
      if (!el) return;
      if (document.body.style.overflow === 'hidden' && tries++ < 40) {
        requestAnimationFrame(run);
        return;
      }
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    requestAnimationFrame(run);
  }
};
</script>
