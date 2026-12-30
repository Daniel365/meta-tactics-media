<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="插件生态"
      title="插件中心"
      description="全部插件归总在一个列表里：系统只提供生态、安装入口与接入规范，不代装；插件功能由插件自己赋予，你自行安装到本机/浏览器后回连，状态真实检测。ima、Obsidian、飞书三个内置知识连接器也在此安装、启停与配置维护（默认关闭，自己填自己授权）。开放安装，任何人可装，不限会员。"
    >
      <template #actions>
        <Button size="sm" :disabled="center.loading.value" @click="reloadAll">重新检测连接</Button>
      </template>
    </PageHeader>

    <div v-if="center.error.value && !rows.length" class="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-3 text-[13px] text-destructive">
      {{ center.error.value }}
      <button class="ml-2 underline" @click="reloadAll">重试</button>
    </div>
    <SkeletonRows v-else-if="center.loading.value && !rows.length" :count="3" />

    <!-- 唯一列表：提供方插件 / 生态目录 / 已接入 / 功能入口全部按插件归总成一行，
         表现方式与本地桥接的引擎清单一致：图标 + 名称/提供方 + 状态 + 开关/安装入口 + 展开看详情 -->
    <Panel
      v-else
      title="全部插件"
      :description="`${rows.length} 个插件 · ${connectedCount} 个已连接。点开任意一行看安装步骤、功能入口与配置；开关管的是你的接入，插件本体由你自行安装、升级、卸载。`"
    >
      <div v-if="center.marketError.value" class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-600">
        生态目录读取异常：{{ center.marketError.value }}（已接入插件仍正常显示）
      </div>

      <!-- 搜索 + 状态筛选 -->
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <div class="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            v-model="query"
            type="search"
            placeholder="搜索插件名称、提供方、能力…"
            class="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-[12.5px] outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-primary/40"
          />
        </div>
        <div class="flex flex-wrap items-center gap-1">
          <button
            v-for="f in filters"
            :key="f.key"
            type="button"
            :class="cn(
              'rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
              filter === f.key
                ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground',
            )"
            @click="filter = f.key"
          >
            {{ f.label }} {{ f.count }}
          </button>
        </div>
        <span class="ml-auto hidden text-[11px] text-muted-foreground/80 sm:block">
          目录来源：{{ center.marketSource.value === 'remote' ? '远端 registry' : '本地 registry.json' }}
        </span>
      </div>

      <div v-if="!filteredRows.length" class="py-10 text-center text-[13px] text-muted-foreground">
        {{ rows.length ? '没有符合筛选的插件。' : '暂无插件。' }}
      </div>

      <ul v-else class="grid gap-1.5">
        <li
          v-for="row in filteredRows"
          :key="row.id"
          :class="cn(
            'overflow-hidden rounded-[10px] border border-border bg-background/40 transition-colors',
            expanded.has(row.id) && 'bg-background/70',
          )"
        >
          <!-- 行头：与本地桥接引擎行同形态 -->
          <div class="flex items-center gap-1 pr-2.5">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-2 pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
              :aria-expanded="expanded.has(row.id)"
              :aria-controls="`plugin-panel-${row.id}`"
              @click="toggleExpand(row.id)"
            >
              <span
                :class="cn(
                  'grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-muted-foreground',
                  row.plugin && !row.plugin.enabled && 'opacity-45 grayscale',
                )"
              >
                <component :is="rowIcon(row)" class="size-4" />
              </span>
              <span class="grid min-w-0 gap-0.5">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span
                    class="truncate text-[13px] font-medium leading-tight"
                    :class="cn(row.plugin && !row.plugin.enabled && 'text-muted-foreground')"
                  >{{ row.name }}</span>
                  <Badge v-if="row.category === 'knowledge'" tone="outline" class="shrink-0">内置 · 知识连接</Badge>
                  <Badge v-else-if="row.market?.builtin || row.builtin" tone="outline" class="shrink-0">提供方</Badge>
                  <span class="hidden shrink-0 font-mono text-[10.5px] text-muted-foreground/70 sm:inline">v{{ row.version }}</span>
                </span>
                <span class="truncate text-[11px] leading-tight text-muted-foreground">
                  {{ row.providerLabel }}<template v-if="row.description"> · {{ row.description }}</template>
                </span>
              </span>
            </button>

            <Badge :tone="row.statusTone" class="hidden shrink-0 sm:inline-flex">{{ row.statusLabel }}</Badge>

            <button
              v-if="row.category === 'knowledge' && !row.knowledgeInstalled"
              type="button"
              class="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              :aria-label="`安装 ${row.name}`"
              @click="navigateTo(`/plugins/${encodeURIComponent(row.id)}`)"
            >
              <Download class="size-3" />安装
            </button>
            <button
              v-else-if="!row.plugin"
              type="button"
              class="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              :aria-label="`查看 ${row.name} 自行安装入口`"
              @click="onInstallGuide(row)"
            >
              <Download class="size-3" />安装入口
            </button>
            <Switch
              v-else
              :model-value="row.plugin.enabled"
              :disabled="center.loading.value"
              size="sm"
              :label="`${row.plugin.enabled ? '关闭' : '开启'} ${row.name} 接入`"
              @update:model-value="(v: boolean) => center.setEnabled(row.id, v)"
            />
            <button
              type="button"
              class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              :aria-label="expanded.has(row.id) ? `收起 ${row.name}` : `展开 ${row.name}`"
              :aria-expanded="expanded.has(row.id)"
              :aria-controls="`plugin-panel-${row.id}`"
              @click="toggleExpand(row.id)"
            >
              <ChevronDown :class="cn('size-4 transition-transform duration-200', expanded.has(row.id) && 'rotate-180')" />
            </button>
          </div>

          <!-- 展开：该插件的全部信息都在这一行里，不再散到别的区块 -->
          <div v-show="expanded.has(row.id)" :id="`plugin-panel-${row.id}`" class="border-t border-border/60 px-3 py-3">
            <div class="grid gap-3 text-[12.5px] leading-relaxed">
              <!-- 状态条：与本地桥接一致 -->
              <div
                :class="cn(
                  'flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border px-3 py-2 text-[12.5px]',
                  row.connected
                    ? 'border-success/30 bg-success/10 text-success'
                    : 'border-border bg-secondary/50 text-muted-foreground',
                )"
              >
                <span :class="cn('h-2 w-2 shrink-0 rounded-full', row.connected ? 'bg-success' : 'bg-muted-foreground')" />
                <span class="font-medium">{{ row.statusLabel }}</span>
                <span class="min-w-0 text-[11.5px] opacity-90">{{ row.statusDetail }}</span>
                <span class="ml-auto shrink-0 text-[11px] opacity-80">
                  {{ row.category === 'knowledge'
                    ? (row.knowledgeInstalled ? (row.plugin?.enabled ? '已安装 · 已开启' : '已安装 · 已停用') : '未安装（默认关闭）')
                    : row.plugin ? (row.plugin.enabled ? '接入已开启' : '接入已关闭') : '尚未接入' }}
                </span>
              </div>

              <p v-if="row.description" class="text-muted-foreground">{{ row.description }}</p>

              <dl class="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11.5px]">
                <dt class="text-muted-foreground">提供方</dt>
                <dd>{{ row.providerLabel }}<span v-if="row.market?.builtin || row.builtin" class="text-muted-foreground"> · George / 元弈创造，开放任何人安装</span></dd>
                <template v-if="row.category === 'knowledge'">
                  <dt class="text-muted-foreground">分类</dt>
                  <dd>知识连接 · 内置连接器插件（自己装、自己填、默认关闭；管理端不管、看不见你的知识）</dd>
                </template>
                <dt class="text-muted-foreground">版本</dt>
                <dd class="font-mono text-[11px]">v{{ row.version }}<span v-if="row.market?.upgradable" class="ml-1.5 text-amber-600">目录有新版，自行升级本体</span></dd>
                <template v-if="row.capabilities.length">
                  <dt class="text-muted-foreground">能力</dt>
                  <dd class="flex flex-wrap gap-1">
                    <Badge v-for="cap in row.capabilities" :key="cap" tone="outline" class="font-mono">{{ cap }}</Badge>
                  </dd>
                </template>
              </dl>

              <!-- 安装步骤 -->
              <div class="grid gap-1.5">
                <p class="text-[12px] font-medium text-muted-foreground">{{ row.category === 'knowledge' ? '安装与配置（内置插件）' : '自行安装（系统不代装）' }}</p>
                <ol class="grid list-decimal gap-1 pl-5 text-muted-foreground">
                  <li v-for="(step, i) in row.installSteps" :key="i">{{ step }}</li>
                </ol>
              </div>

              <!-- 本地 Agent 桥：引擎清单就嵌在这一行里 -->
              <PluginBridgeConfig
                v-if="row.id === 'local-agent-bridge' && row.plugin"
                embedded
                :plugin="row.plugin"
                :probe="bridgeProbe"
                :events="center.events.value[row.id] ?? []"
                :probing="probingBridge"
                :saving="center.loading.value"
                @probe="probeBridge"
                @toggle="(id, v) => center.setEnabled(id, v)"
              />

              <!-- 配置（manifest schema 渲染，与原卡片同一实现） -->
              <div
                v-if="row.plugin && (row.plugin.settings?.length ?? 0) > 0"
                class="grid gap-2.5 rounded-lg border border-border/70 bg-background/40 p-3"
              >
                <p class="text-[12px] font-medium text-muted-foreground">配置</p>
                <PluginSettingsForm
                  :model-value="drafts[row.id] ?? {}"
                  :schema="(row.plugin.settings ?? []) as PluginSetting[]"
                  :disabled="center.loading.value"
                  layout="stack"
                  @update:model-value="(v) => (drafts[row.id] = v)"
                  @validity="(v) => (draftErrors[row.id] = v)"
                />
                <div class="flex items-center justify-end gap-2">
                  <span v-if="!draftErrors[row.id]" class="text-[11.5px] text-muted-foreground">保存后立即生效</span>
                  <Button
                    size="sm"
                    variant="primary"
                    :disabled="center.loading.value || draftErrors[row.id]"
                    @click="center.saveSettings(row.id, { ...(drafts[row.id] ?? {}) })"
                  >
                    保存配置
                  </Button>
                </div>
              </div>

              <!-- 操作 + 功能入口 -->
              <div class="flex flex-wrap items-center gap-2">
                <Button
                  v-if="row.id === 'local-agent-bridge'"
                  size="sm"
                  variant="primary"
                  :disabled="!bridgeConnected"
                  @click="navigateTo('/writing')"
                >
                  用本地引擎写作
                </Button>
                <Button
                  v-if="row.id === 'multipost-publisher'"
                  size="sm"
                  variant="primary"
                  :disabled="mpStatus !== 'connected'"
                  @click="navigateTo('/distribute')"
                >
                  去一键发布
                </Button>
                <Button
                  v-for="slot in row.slots"
                  :key="`${slot.pluginId}:${slot.path}`"
                  size="sm"
                  @click="navigateTo(slot.path)"
                >
                  {{ slot.label }}<Badge v-if="slot.badge" tone="outline" class="ml-1">{{ slot.badge }}</Badge>
                </Button>
                <Button v-if="row.id === 'multipost-publisher'" size="sm" @click="guideOpen = true">安装入口</Button>
                <Button
                  v-if="row.id === 'multipost-publisher' && mpStatus === 'untrusted'"
                  size="sm"
                  variant="primary"
                  :disabled="trusting"
                  @click="askTrust"
                >
                  {{ trusting ? '等待弹窗确认…' : '授权本站点' }}
                </Button>
                <Button
                  v-if="row.category === 'knowledge'"
                  size="sm"
                  variant="primary"
                  @click="navigateTo(`/plugins/${encodeURIComponent(row.id)}`)"
                >
                  {{ row.knowledgeInstalled ? '配置维护' : '安装并配置' }}
                </Button>
                <Button
                  v-if="row.category === 'knowledge' && row.knowledgeInstalled"
                  size="sm"
                  variant="ghost"
                  class="text-destructive"
                  @click="askUninstall(row)"
                >
                  卸载…
                </Button>
                <Button v-if="!row.plugin" size="sm" @click="onInstallGuide(row)">安装入口</Button>
                <Button size="sm" variant="ghost" :disabled="row.detecting" @click="detectRow(row)">
                  <RefreshCw :class="cn('size-3.5', row.detecting && 'animate-spin')" />重新检测
                </Button>
                <Button
                  v-if="row.plugin && row.category !== 'knowledge'"
                  size="sm"
                  variant="ghost"
                  @click="navigateTo(`/plugins/${encodeURIComponent(row.id)}`)"
                >
                  详情与配置 →
                </Button>
                <span v-if="!row.connected" class="text-[11.5px] text-muted-foreground">
                  {{ row.category === 'knowledge' ? '未连接：进配置维护完成授权与配置后，搜索、导入与回写才可用。' : '未连接：先按上面步骤自行安装，功能入口连接后才可用。' }}
                </span>
              </div>
            </div>
          </div>
        </li>
      </ul>

      <!-- 边界与接入规范收成一行脚注，不再单独占区块 -->
      <template #footer>
        <details class="group">
          <summary class="cursor-pointer text-[12px] text-muted-foreground transition-colors hover:text-foreground">
            边界与接入规范：系统提供生态/安装入口/规范，不代装、不代升级、不代卸载；管理端不配置、不上下架、不管控插件。展开看最小规范
          </summary>
          <div class="mt-2 grid gap-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
            <p>知识连接器：ima / Obsidian / 飞书是内置插件，安装=启用入口、卸载=停用并可选删除配置与索引；状态与配置单一真相在知识连接器，插件中心只做维护面、不另存一份，管理端看不见。manifest：插件以 <code class="font-mono">plugins/&lt;id&gt;/manifest.json</code> 接入（id / name / version / description / author / provider / capabilities / uiSlots / settings）；capabilities 只是能力声明，当前尚无权限沙箱；uiSlots 与 settings 由 manifest 声明、宿主按 schema 渲染。</p>
            <p>registry：生态目录来自 <code class="font-mono">plugins/registry.json</code>（或远端清单），条目 id 必须与 manifest.id 一致；「已接入」指 manifest 已接入生态，不代表本体已装到你的设备。</p>
            <p>回连：本地 Agent 桥走桥接 HTTP 端点（默认 127.0.0.1:18472 的 <code class="font-mono">/v1/models</code>）或本机引擎检测；浏览器扩展走 <code class="font-mono">window.postMessage</code> 协议（<code class="font-mono">MULTIPOST_EXTENSION_*</code>），无响应=未安装，403=已装未授权。完整说明见仓库 docs/PLUGIN_ECOSYSTEM.md。</p>
          </div>
        </details>
      </template>
    </Panel>

    <!-- 知识连接器卸载：停用保留配置，或停用并删除配置与索引（断开即删） -->
    <Dialog
      v-model="uninstallOpen"
      :title="uninstallTarget ? `卸载 ${uninstallTarget.name}？` : ''"
      description="卸载就是停用这个内置连接器。可以只停用、保留配置与索引（随时重新开启），也可以一并删除配置、凭证与个人索引（对方库里的原文不动，素材库已加入条目保留）。"
    >
      <template #footer>
        <Button size="sm" :disabled="uninstalling" @click="uninstallOpen = false">取消</Button>
        <Button size="sm" :disabled="uninstalling" @click="confirmUninstall(false)">
          {{ uninstalling ? '处理中…' : '仅停用，保留配置' }}
        </Button>
        <Button size="sm" variant="destructive" :disabled="uninstalling" @click="confirmUninstall(true)">
          停用并删除配置与索引
        </Button>
      </template>
    </Dialog>

    <PublishExtensionGuideDialog v-model="guideOpen" />
  </div>
</template>

<script setup lang="ts">
/**
 * 插件中心（用户端生态）：全部插件归总成一个列表。
 * 提供方插件、生态目录、已接入、功能入口不再各占一块——按 id 合并成一行，
 * 表现方式与本地桥接引擎清单一致（图标 + 名称/提供方 + 状态 + 开关/安装入口 + 展开详情）。
 * 系统不代装；连接状态真实检测：桥接走后端 probe，扩展走 postMessage 探测。
 */
import { BookOpen, ChevronDown, Download, FileText, NotebookText, PlugZap, Puzzle, Radio, RefreshCw, Search, Send } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { PluginItem, PluginMarketItem, PluginSetting, PluginSlot } from '~/types/plugin';

definePageMeta({ title: '插件中心' });

const center = usePluginCenter();
const knowledgeApi = useKnowledgeApi();
const route = useRoute();
const mp = useMultiPostBridge();
const guideOpen = ref(false);
const trusting = ref(false);
const probingBridge = ref(false);
const query = ref('');
const filter = ref<'all' | 'knowledge' | 'connected' | 'disconnected'>(
  route.query.category === 'knowledge' ? 'knowledge' : 'all',
);
/** 默认展开本地 Agent 桥（引擎清单在行内），其余收起保持列表干净 */
const expanded = reactive(new Set<string>(['local-agent-bridge']));
const drafts = reactive<Record<string, Record<string, any>>>({});
const draftErrors = reactive<Record<string, boolean>>({});

const bridgePlugin = computed(() => center.plugins.value.find((p) => p.id === 'local-agent-bridge') ?? null);
const bridgeProbe = computed(() =>
  bridgePlugin.value ? center.probes.value[bridgePlugin.value.id] : undefined,
);
const bridgeConnected = computed(
  () => !!bridgePlugin.value?.enabled && !!(bridgeProbe.value?.ok ?? bridgeProbe.value?.online),
);
const mpStatus = computed(() => mp.status.value);
const mpLabel = computed(
  () =>
    ({
      unknown: '检测扩展中',
      checking: '检测扩展中',
      'not-installed': '未安装扩展',
      untrusted: '未授权本站点',
      connected: '扩展已连接',
      error: '扩展异常',
    })[mpStatus.value] ?? mpStatus.value,
);
const mpDesc = computed(() => {
  switch (mpStatus.value) {
    case 'connected':
      return `扩展${mp.version.value ? ` v${mp.version.value}` : ''} 已连接，可读取浏览器账号并打开平台发布页。`;
    case 'untrusted':
      return '扩展已安装，还没有授权本站点；点「授权本站点」后在扩展弹窗里点信任。';
    case 'not-installed':
      return '还没有检测到扩展：请自行安装到浏览器后刷新本页再检测，系统不会替你装好。';
    case 'error':
      return mp.message.value || '扩展未就绪，请刷新重试。';
    default:
      return '正在真实检测浏览器扩展连接状态…';
  }
});

interface PluginRow {
  id: string;
  category: string;
  builtin: boolean;
  knowledgeProvider: string;
  knowledgeInstalled: boolean;
  name: string;
  description: string;
  providerLabel: string;
  version: string;
  icon?: string;
  capabilities: string[];
  plugin: PluginItem | null;
  market: PluginMarketItem | null;
  slots: PluginSlot[];
  connected: boolean;
  statusLabel: string;
  statusDetail: string;
  statusTone: 'success' | 'muted' | 'accent' | 'danger';
  installSteps: string[];
  detecting: boolean;
}

const installStepsFor = (id: string): string[] => {
  if (id.startsWith('knowledge-')) {
    return [
      '点「安装并配置」进插件详情，先看清读什么、存哪、谁能看、怎么删，确认后才启用（默认关闭）。',
      '在详情里完成分级授权与配置：ima 填你自己的凭证，Obsidian 勾选可读范围，飞书用你本机已登录的身份。',
      '状态变为「已连接」后即可搜索、导入与回写；停用保留配置，卸载时可选删除配置与索引。',
    ];
  }
  if (id === 'local-agent-bridge') {
    return [
      '在下方引擎清单里选一个引擎，点「去下载」或「复制命令」，自行安装到本机并完成该引擎自己的登录。',
      '装好后点「重新检测」；检测到本机引擎或桥接端口在线，状态变为「已连接」。',
      '连接后即可在成稿里选用本地引擎写作；未连接时该功能不可用。',
    ];
  }
  if (id === 'multipost-publisher') {
    return [
      '点「安装入口」打开引导，在 Chrome / Edge 商店或离线包自行安装扩展到你的浏览器。',
      '刷新本页后点「重新检测」；首次使用还要在扩展弹窗里授权本站点。',
      '状态变为「扩展已连接」后，一键发布功能才可用；未连接时入口禁用。',
    ];
  }
  return [
    '按该插件的仓库/官网说明，自行下载安装到你的本机或浏览器（系统不代装）。',
    '装好后回到本页点「重新检测」，按插件声明的回连方式确认连接状态。',
    '连接成功后对应功能入口才可用。',
  ];
};

/** 生态目录 + 已接入按 id 合并成一行；提供方插件排最前，其余已接入优先、再按名称 */
const rows = computed<PluginRow[]>(() => {
  const byId = new Map<string, { plugin: PluginItem | null; market: PluginMarketItem | null }>();
  for (const m of center.market.value) byId.set(m.id, { plugin: null, market: m });
  for (const p of center.plugins.value) {
    const cur = byId.get(p.id) ?? { plugin: null, market: null };
    cur.plugin = p;
    byId.set(p.id, cur);
  }
  const slotMap = new Map<string, PluginSlot[]>();
  for (const group of center.groupedSlots.value) {
    for (const slot of group.slots) {
      const list = slotMap.get(slot.pluginId) ?? [];
      list.push(slot);
      slotMap.set(slot.pluginId, list);
    }
  }

  const list: PluginRow[] = [...byId.entries()].map(([id, { plugin, market }]) => {
    const name = plugin?.name ?? market?.name ?? id;
    const provider = plugin?.provider ?? market?.provider;
    const author = plugin?.author ?? market?.author;
    const category = plugin?.category ?? market?.category ?? '';
    const knowledgeState = plugin?.knowledge ?? null;
    let connected = false;
    let statusLabel = '未接入';
    let statusDetail = 'manifest 尚未接入生态，先看安装入口自行安装本体。';
    let statusTone: PluginRow['statusTone'] = 'muted';
    if (category === 'knowledge') {
      // 真实状态派生自知识连接器：未安装 / 已安装未连接 / 已连接 / 异常，不假装已连接
      connected = !!plugin?.enabled && knowledgeState?.status === 'ready';
      statusLabel = !knowledgeState?.installed
        ? '未安装'
        : knowledgeState.status === 'error'
          ? '异常'
          : connected
            ? '已连接'
            : plugin?.enabled
              ? '已安装未连接'
              : '已安装未连接（已停用）';
      statusDetail = `${knowledgeState?.status_message ?? '未安装：默认关闭，安装后按分级授权连接'} · 个人索引 ${knowledgeState?.index_entry_count ?? 0} 条`;
      statusTone = connected ? 'success' : knowledgeState?.status === 'error' ? 'danger' : knowledgeState?.installed ? 'accent' : 'muted';
    } else if (id === 'local-agent-bridge') {
      connected = bridgeConnected.value;
      statusLabel = !plugin
        ? '未接入'
        : !plugin.enabled
          ? '接入已关闭'
          : !bridgeProbe.value
            ? '未检测'
            : connected
              ? '已连接'
              : '未连接（未安装/未启动）';
      statusDetail = bridgeProbe.value?.detail
        ?? '尚未检测：点「重新检测」真实探测本机引擎与桥接端口。';
      statusTone = connected ? 'success' : 'muted';
    } else if (id === 'multipost-publisher') {
      connected = mpStatus.value === 'connected' && !!plugin?.enabled;
      statusLabel = plugin && !plugin.enabled ? '接入已关闭' : mpLabel.value;
      statusDetail = mpDesc.value;
      statusTone = connected
        ? 'success'
        : mpStatus.value === 'untrusted'
          ? 'accent'
          : mpStatus.value === 'error'
            ? 'danger'
            : 'muted';
    } else if (plugin) {
      connected = plugin.enabled;
      statusLabel = plugin.enabled ? '已接入' : '接入已关闭';
      statusDetail = plugin.enabled
        ? '接入已开启；插件本体在你的本机/浏览器运行，功能由插件自己赋予。'
        : '接入已关闭，打开右上角开关恢复；本机/浏览器里的插件本体不受影响。';
      statusTone = plugin.enabled ? 'success' : 'muted';
    }
    return {
      id,
      category,
      builtin: !!(plugin?.builtin ?? market?.builtin),
      knowledgeProvider: plugin?.knowledge_provider ?? market?.knowledge_provider ?? '',
      knowledgeInstalled: !!knowledgeState?.installed,
      name,
      description: plugin?.description ?? market?.description ?? '',
      providerLabel: provider ?? author ?? '未知提供方',
      version: plugin?.version ?? market?.version ?? '0.0.0',
      icon: plugin?.icon ?? market?.icon,
      capabilities: plugin?.capabilities ?? market?.capabilities ?? [],
      plugin,
      market,
      slots: slotMap.get(id) ?? [],
      connected,
      statusLabel,
      statusDetail,
      statusTone,
      installSteps: installStepsFor(id),
      detecting: id === 'local-agent-bridge' ? probingBridge.value : id === 'multipost-publisher' && mpStatus.value === 'checking',
    };
  });

  const rank = (r: PluginRow) =>
    r.id === 'local-agent-bridge' ? 0 : r.id === 'multipost-publisher' ? 1 : r.category === 'knowledge' ? 2 : r.plugin ? 3 : 4;
  const knowledgeOrder: Record<string, number> = { ima: 0, obsidian: 1, feishu: 2 };
  return list.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (knowledgeOrder[a.knowledgeProvider] ?? 9) - (knowledgeOrder[b.knowledgeProvider] ?? 9) ||
      a.name.localeCompare(b.name, 'zh'),
  );
});

const connectedCount = computed(() => rows.value.filter((r) => r.connected).length);
const filters = computed(() => [
  { key: 'all' as const, label: '全部', count: rows.value.length },
  { key: 'knowledge' as const, label: '知识连接', count: rows.value.filter((r) => r.category === 'knowledge').length },
  { key: 'connected' as const, label: '已连接', count: connectedCount.value },
  { key: 'disconnected' as const, label: '未连接', count: rows.value.length - connectedCount.value },
]);
const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase();
  return rows.value.filter((r) => {
    if (filter.value === 'knowledge' && r.category !== 'knowledge') return false;
    if (filter.value === 'connected' && !r.connected) return false;
    if (filter.value === 'disconnected' && r.connected) return false;
    if (!q) return true;
    return [r.name, r.id, r.providerLabel, r.description, ...r.capabilities]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
});

const iconMap: Record<string, any> = {
  'local-agent-bridge': Radio,
  'multipost-publisher': Send,
  'knowledge-ima': BookOpen,
  'knowledge-obsidian': NotebookText,
  'knowledge-feishu': FileText,
  'book-open': BookOpen,
  'notebook-text': NotebookText,
  'file-text': FileText,
  plug: PlugZap,
  puzzle: Puzzle,
};
const rowIcon = (row: PluginRow) => {
  const key = (row.icon || row.id).toLowerCase().replace(/[^a-z-]/g, '');
  return iconMap[key] ?? iconMap[row.id] ?? Puzzle;
};

const toggleExpand = (id: string) => {
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
};

/** 配置草稿与插件 config 同步（与原 PluginCard 同口径） */
watch(
  () => center.plugins.value,
  (plugins) => {
    for (const p of plugins) {
      if (!(p.settings?.length ?? 0)) continue;
      const next: Record<string, any> = {};
      for (const s of p.settings ?? []) {
        const raw = p.config?.[s.key];
        next[s.key] = raw === undefined || raw === null ? (s.default ?? '') : raw;
      }
      drafts[p.id] = next;
    }
  },
  { immediate: true, deep: true },
);

const probeBridge = async () => {
  if (!bridgePlugin.value || probingBridge.value) return;
  probingBridge.value = true;
  try {
    await center.probe(bridgePlugin.value.id);
  } finally {
    probingBridge.value = false;
  }
};

const detectRow = async (row: PluginRow) => {
  if (row.category === 'knowledge') {
    await center.probe(row.id);
    await center.refresh(true);
    return;
  }
  if (row.id === 'local-agent-bridge') return probeBridge();
  if (row.id === 'multipost-publisher') return mp.detect();
  await center.refresh(true);
};

const reloadAll = async () => {
  await center.refresh(true);
  await center.loadMarket(true);
  await probeBridge();
  void mp.detect();
};

const askTrust = async () => {
  if (trusting.value) return;
  trusting.value = true;
  try {
    const res = await mp.requestTrust();
    if (res.trusted) notify('已授权本站点，扩展已连接');
    else if (res.timeout) notify('还没有在扩展弹窗里确认授权');
    else notify('未授权本站点');
  } finally {
    trusting.value = false;
  }
};

/* ---------- 知识连接器卸载：停用保留，或停用并删除配置与索引 ---------- */
const uninstallOpen = ref(false);
const uninstallTarget = ref<PluginRow | null>(null);
const uninstalling = ref(false);
const askUninstall = (row: PluginRow) => {
  uninstallTarget.value = row;
  uninstallOpen.value = true;
};
const confirmUninstall = async (deleteData: boolean) => {
  const row = uninstallTarget.value;
  if (!row || uninstalling.value) return;
  uninstalling.value = true;
  try {
    if (deleteData) {
      const result = await knowledgeApi.disconnect(row.knowledgeProvider as any);
      notify(result?.message ?? `已卸载 ${row.name}：配置与索引已删除`);
    } else {
      await center.setEnabled(row.id, false);
      notify(`已停用 ${row.name}：配置与索引保留，重新开启即可恢复`);
    }
    uninstallOpen.value = false;
    await center.refresh(true);
  } catch (e: any) {
    notify(`卸载失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    uninstalling.value = false;
  }
};

/** 自行安装引导：不代装，按插件类型给入口。 */
const onInstallGuide = (row: PluginRow) => {
  expanded.add(row.id);
  if (row.category === 'knowledge') {
    navigateTo(`/plugins/${encodeURIComponent(row.id)}`);
    return;
  }
  if (row.id === 'multipost-publisher') {
    guideOpen.value = true;
    return;
  }
  if (row.id === 'local-agent-bridge') {
    notify('请在本行下方引擎清单里选引擎，自行下载安装到本机后重新检测连接');
    return;
  }
  notify('系统不代装插件：请按该插件的仓库/官网说明自行下载安装，装好后回连检测');
  if (row.market?.repo) {
    try {
      window.open(`https://github.com/${row.market.repo}`, '_blank', 'noopener,noreferrer');
    } catch { /* ignore */ }
  }
};

onMounted(reloadAll);
</script>
