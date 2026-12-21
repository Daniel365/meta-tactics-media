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
        >插件入口、已安装插件、插件市场与本地桥接，集中管理。新增插件只在这里分组收纳，不再撑爆侧栏。</span>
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
            暂无插件入口声明。可在「插件市场」启用插件或重新扫描目录。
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
            暂无已安装插件，前往「插件市场」启用一个吧。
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

        <!-- 插件市场（P0：registry 目录，与本地已安装解耦） -->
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
            带 repo 的插件可从 GitHub 在线安装 / 升级 / 卸载；内置插件随发行版提供。
          </div>
          <div v-if="center.marketError.value" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-600">
            {{ center.marketError.value }}
          </div>

          <!-- 手动按 owner/repo 安装（registry 之外的插件） -->
          <div class="grid gap-2 rounded-lg border border-dashed border-border p-3">
            <p class="text-[12px] font-medium">按 GitHub 仓库安装</p>
            <div class="flex flex-wrap items-center gap-2">
              <input
                v-model="manualRepo"
                type="text"
                placeholder="owner/repo"
                class="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-[12px] outline-none placeholder:text-muted-foreground focus:border-primary"
              />
              <input
                v-model="manualRef"
                type="text"
                placeholder="ref（可选，默认 main）"
                class="w-36 rounded-lg border border-border bg-background px-3 py-2 font-mono text-[11.5px] outline-none placeholder:text-muted-foreground focus:border-primary"
              />
              <Button size="sm" variant="primary" :disabled="installing || !manualRepo.trim()" @click="doManualInstall">
                {{ installing ? '安装中…' : '安装' }}
              </Button>
            </div>
            <p class="text-[10.5px] text-muted-foreground">仓库内需有 manifest.json（可在子目录，填到下方路径）。仅接受 github.com / raw.githubusercontent.com。</p>
            <input
              v-model="manualPath"
              type="text"
              placeholder="仓库内插件目录（可选，如 plugins/my-plugin）"
              class="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-[11.5px] outline-none placeholder:text-muted-foreground focus:border-primary"
            />
          </div>

          <div v-if="center.marketLoading.value && !center.market.value.length" class="grid gap-2">
            <SkeletonRows :count="3" />
          </div>
          <div v-else-if="!center.market.value.length" class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground">
            市场暂无插件。可通过上方仓库地址安装，或配置 PLUGIN_REGISTRY_URL 指向远端清单。
          </div>
          <PluginMarketCard
            v-for="item in center.market.value"
            :key="item.id"
            :item="item"
            :busy="installing"
            @install="onInstall"
            @upgrade="onUpgrade"
            @uninstall="onUninstall"
            @open-detail="gotoDetail"
          />
        </section>

        <!-- 本地桥接：按插件分组，每个声明桥接能力的插件独立分组，互不覆盖探测状态 -->
        <section v-else class="grid gap-3">
          <div
            v-if="!center.bridgeGroups.value.length"
            class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-[12.5px] text-muted-foreground"
          >
            尚未发现桥接插件。启用一个声明了 <span class="font-mono">local.agent</span> / <span class="font-mono">offline</span> 能力的插件后回到这里。
          </div>
          <div
            v-for="group in center.bridgeGroups.value"
            :key="group.plugin.id"
            class="grid gap-2.5 rounded-xl border border-border bg-card/40 p-3"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[13px] font-semibold">{{ group.plugin.name || group.plugin.id }}</span>
              <Badge :tone="group.plugin.enabled ? 'success' : 'muted'">
                {{ group.plugin.enabled ? '运行中' : '已停止' }}
              </Badge>
              <Badge v-if="group.probe" :tone="probeOk(group) ? 'accent' : 'danger'" class="font-mono">
                {{ probeOk(group) ? '在线' : '离线' }}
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
const manualRepo = ref('');
const manualRef = ref('');
const manualPath = ref('');

const doMarketSearch = () => void center.loadMarket(true, marketQuery.value);

const onInstall = async (item: PluginMarketItem) => {
  if (!item.repo) return;
  installing.value = true;
  try {
    await center.installGithub({ repo: item.repo, ref: item.ref, path: item.path, sha256: item.sha256 });
  } finally {
    installing.value = false;
  }
};
const onUpgrade = async (item: PluginMarketItem) => {
  installing.value = true;
  try {
    await center.upgradePlugin(item.id, item.sha256);
  } finally {
    installing.value = false;
  }
};
const onUninstall = async (item: PluginMarketItem) => {
  installing.value = true;
  try {
    await center.uninstallPlugin(item.id);
  } finally {
    installing.value = false;
  }
};
const doManualInstall = async () => {
  if (!manualRepo.value.trim()) return;
  installing.value = true;
  try {
    const ok = await center.installGithub({
      repo: manualRepo.value.trim(),
      ref: manualRef.value.trim() || undefined,
      path: manualPath.value.trim() || undefined,
    });
    if (ok.ok) {
      manualRepo.value = '';
      manualRef.value = '';
      manualPath.value = '';
    }
  } finally {
    installing.value = false;
  }
};

const tabs = computed(() => [
  {
    key: 'entries',
    label: '插件入口',
    hint: String(center.groupedSlots.value.reduce((n, g) => n + g.slots.length, 0)),
  },
  { key: 'installed', label: '已安装', hint: String(center.installed.value.length) },
  { key: 'market', label: '插件市场', hint: String(center.market.value.length) },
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
