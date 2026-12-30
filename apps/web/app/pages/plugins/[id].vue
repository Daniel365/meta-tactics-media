<template>
  <div class="page-stack">
    <PageHeader
      eyebrow="插件生态"
      :title="plugin?.name ?? '插件详情'"
      :description="plugin?.description ?? '系统只提供生态与安装入口、不代装；插件由你自行安装到本机/浏览器后回连。'"
    >
      <template #actions>
        <Button size="sm" @click="navigateTo('/plugins')">← 插件中心</Button>
        <Button size="sm" :disabled="loading" @click="reload">重新检测</Button>
      </template>
    </PageHeader>

    <SkeletonRows v-if="loading && !plugin" :count="3" />
    <Panel v-else-if="!plugin" title="未找到该插件" description="生态目录里没有这个 id，或它尚未接入。">
      <Button size="sm" variant="primary" @click="navigateTo('/plugins')">回插件中心看生态目录</Button>
    </Panel>

    <template v-else>
      <Panel title="插件信息" description="作者/提供方与能力声明来自 manifest，功能由插件自己赋予。">
        <dl class="grid gap-2 text-[13px] leading-relaxed sm:grid-cols-2">
          <div class="flex gap-2">
            <dt class="shrink-0 text-muted-foreground">作者/提供方</dt>
            <dd>{{ plugin.provider ?? plugin.author ?? '未知' }}<span v-if="plugin.author && plugin.provider">（署名 {{ plugin.author }}）</span></dd>
          </div>
          <div class="flex gap-2">
            <dt class="shrink-0 text-muted-foreground">版本 / id</dt>
            <dd class="font-mono text-[12px]">v{{ plugin.version }} · {{ plugin.id }}</dd>
          </div>
          <div class="flex gap-2">
            <dt class="shrink-0 text-muted-foreground">{{ isKnowledge ? '安装状态' : '接入开关' }}</dt>
            <dd v-if="isKnowledge">
              {{ plugin.knowledge?.installed ? (plugin.enabled ? '已安装 · 已开启' : '已安装 · 已停用（配置保留）') : '未安装（默认关闭）' }}
              · 内置知识连接器插件，管理端不管、看不见你的知识
            </dd>
            <dd v-else>{{ plugin.enabled ? '已开启' : '已关闭' }}（只管本系统接入，不安装/卸载插件本体）</dd>
          </div>
          <div class="flex gap-2">
            <dt class="shrink-0 text-muted-foreground">连接状态</dt>
            <dd>
              <Badge :tone="connected ? 'success' : 'muted'">{{ statusLabel }}</Badge>
              <span v-if="statusDetail" class="ml-2 text-muted-foreground">{{ statusDetail }}</span>
            </dd>
          </div>
        </dl>
        <div v-if="plugin.capabilities?.length" class="mt-3 flex flex-wrap gap-1">
          <Badge v-for="cap in plugin.capabilities" :key="cap" tone="outline" class="font-mono">{{ cap }}</Badge>
        </div>
        <p class="mt-3 text-[13px] leading-relaxed text-muted-foreground">
          <template v-if="isKnowledge">
            这是内置连接器插件：在本页完成安装、启停与配置维护（分级授权、范围/凭证、索引、回写规则、断开删除）。
            状态与配置单一真相在知识连接器；安装、配置、索引检索、引用写稿与回写规则全部只在本页维护与使用。停用保留配置，卸载时可选删除配置与索引。
          </template>
          <template v-else>
            开放安装，任何人可自行安装使用，不限会员。系统不代装、不代升级、不代卸载；管理端不管插件。
          </template>
        </p>
        <div v-if="isKnowledge && plugin.knowledge?.installed" class="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" class="text-destructive" @click="uninstallOpen = true">卸载…</Button>
          <span class="text-[12px] text-muted-foreground">个人索引 {{ plugin.knowledge.index_entry_count }} 条</span>
        </div>
      </Panel>

      <Panel v-if="!isKnowledge" title="自行安装与回连" description="按步骤装好插件本体后，回来重新检测；未连接时功能入口禁用。">
        <ol v-if="plugin.id === 'multipost-publisher'" class="grid list-decimal gap-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground">
          <li>点「安装入口」，在 Chrome / Edge 商店或离线包自行安装扩展到你的浏览器。</li>
          <li>刷新本页，点「重新检测」；首次使用在扩展弹窗里授权本站点。</li>
          <li>状态变为「扩展已连接」后，去发布页使用一键发布。</li>
        </ol>
        <ol v-else-if="plugin.id === 'local-agent-bridge'" class="grid list-decimal gap-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground">
          <li>在下方引擎清单里选引擎，点「去下载」或「复制命令」，自行安装到本机并完成引擎自己的登录。</li>
          <li>装好后点「重新检测」，真实探测本机引擎与桥接端口。</li>
          <li>状态变为「已连接」后，在成稿里选用本地引擎写作。</li>
        </ol>
        <ol v-else class="grid list-decimal gap-1.5 pl-5 text-[13px] leading-relaxed text-muted-foreground">
          <li>按该插件仓库/官网说明，自行下载安装插件本体到本机或浏览器。</li>
          <li>按接入规范回连（本地桥接端点或浏览器 postMessage 协议），回来重新检测连接状态。</li>
          <li>连接成功后，插件声明的功能入口才可用。</li>
        </ol>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button v-if="plugin.id === 'multipost-publisher'" size="sm" @click="guideOpen = true">安装入口</Button>
          <Button
            v-if="plugin.id === 'multipost-publisher' && mp.status.value === 'untrusted'"
            size="sm"
            variant="primary"
            :disabled="trusting"
            @click="askTrust"
          >
            {{ trusting ? '等待弹窗确认…' : '授权本站点' }}
          </Button>
          <Button
            size="sm"
            variant="primary"
            :disabled="!connected"
            @click="navigateTo(plugin.id === 'multipost-publisher' ? '/distribute' : '/writing')"
          >
            {{ plugin.id === 'multipost-publisher' ? '去一键发布' : '用本地引擎写作' }}
          </Button>
          <span v-if="!connected" class="text-[12px] text-muted-foreground">未连接：先自行安装并回连，功能入口暂不可用。</span>
        </div>
      </Panel>

      <!-- 知识连接器配置维护：复用连接中心组件（分级授权/范围/凭证/索引/回写规则/断开删除），不复制配置逻辑 -->
      <KnowledgeConnectCenter
        v-if="isKnowledge && knowledgeProvider"
        :provider="knowledgeProvider"
        @changed="reload"
      />

      <PluginBridgeConfig
        v-if="plugin.id === 'local-agent-bridge'"
        :plugin="plugin"
        :probe="probe"
        :events="center.events.value[plugin.id] ?? []"
        :probing="probing"
        :saving="center.loading.value"
        @probe="doProbe"
        @toggle="(id, v) => center.setEnabled(id, v)"
      />

      <Panel
        v-if="!isKnowledge && plugin.settings?.length"
        id="plugin-settings"
        title="接入配置"
        description="按 manifest.settings schema 渲染；这是你自己的接入配置，管理端不配置插件。"
      >
        <PluginCard
          :plugin="plugin"
          :busy="center.loading.value"
          hide-detail
          @toggle="(id, v) => center.setEnabled(id, v)"
          @save-settings="(id, s) => center.saveSettings(id, s)"
        />
      </Panel>
    </template>

    <Dialog
      v-model="uninstallOpen"
      :title="plugin ? `卸载 ${plugin.name}？` : ''"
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
 * 插件详情（用户端生态）：信息、自行安装引导、真实连接状态、接入配置。
 * 系统不代装；未连接明示未安装/未连接，功能入口禁用。
 */
definePageMeta({ title: '插件详情' });

const route = useRoute();
const center = usePluginCenter();
const knowledgeApi = useKnowledgeApi();
const mp = useMultiPostBridge();
const loading = ref(true);
const probing = ref(false);
const guideOpen = ref(false);
const trusting = ref(false);

const pluginId = computed(() => String(route.params.id ?? ''));
const plugin = computed(() => center.plugins.value.find((p) => p.id === pluginId.value) ?? null);
const knowledgeProvider = computed(() => knowledgeProviderOfPlugin(pluginId.value));
const isKnowledge = computed(() => !!knowledgeProvider.value || plugin.value?.category === 'knowledge');
const uninstallOpen = ref(false);
const uninstalling = ref(false);
const probe = computed(() => center.probes.value[pluginId.value]);

const connected = computed(() => {
  if (isKnowledge.value) return !!plugin.value?.enabled && plugin.value?.knowledge?.status === 'ready';
  if (!plugin.value?.enabled) return false;
  if (pluginId.value === 'multipost-publisher') return mp.status.value === 'connected';
  if (pluginId.value === 'local-agent-bridge') return !!(probe.value?.ok ?? probe.value?.online);
  return false;
});
const statusLabel = computed(() => {
  if (isKnowledge.value) {
    const ks = plugin.value?.knowledge;
    if (!ks?.installed) return '未安装';
    if (ks.status === 'error') return '异常';
    if (connected.value) return '已连接';
    return plugin.value?.enabled ? '已安装未连接' : '已安装未连接（已停用）';
  }
  if (!plugin.value?.enabled) return '接入已关闭';
  if (pluginId.value === 'multipost-publisher') {
    return (
      {
        unknown: '检测扩展中',
        checking: '检测扩展中',
        'not-installed': '未安装扩展',
        untrusted: '未授权本站点',
        connected: '扩展已连接',
        error: '扩展异常',
      } as Record<string, string>
    )[mp.status.value] ?? mp.status.value;
  }
  if (pluginId.value === 'local-agent-bridge') {
    if (!probe.value) return '未检测';
    return connected.value ? '已连接' : '未连接（未安装/未启动）';
  }
  return '未检测（无回连通道声明）';
});
const statusDetail = computed(() =>
  isKnowledge.value
    ? (plugin.value?.knowledge?.status_message ?? '')
    : pluginId.value === 'local-agent-bridge'
      ? (probe.value?.detail ?? '')
      : '',
);

const doProbe = async () => {
  if (probing.value) return;
  probing.value = true;
  try {
    await center.probe(pluginId.value);
  } finally {
    probing.value = false;
  }
};

const reload = async () => {
  loading.value = true;
  try {
    await center.refresh(true);
    if (!plugin.value) await center.fetchDetail(pluginId.value);
    if (pluginId.value === 'local-agent-bridge' || isKnowledge.value) await doProbe();
    if (isKnowledge.value) await center.refresh(true);
    if (pluginId.value === 'multipost-publisher') void mp.detect();
  } finally {
    loading.value = false;
  }
};

const confirmUninstall = async (deleteData: boolean) => {
  if (!knowledgeProvider.value || uninstalling.value) return;
  uninstalling.value = true;
  try {
    if (deleteData) {
      const result = await knowledgeApi.disconnect(knowledgeProvider.value);
      notify(result?.message ?? '已卸载：配置与索引已删除');
    } else {
      await center.setEnabled(pluginId.value, false);
      notify('已停用：配置与索引保留，重新开启即可恢复');
    }
    uninstallOpen.value = false;
    await reload();
  } catch (e: any) {
    notify(`卸载失败：${e?.message ?? '请稍后重试'}`);
  } finally {
    uninstalling.value = false;
  }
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

const scrollSettings = () => {
  document.getElementById('plugin-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

onMounted(async () => {
  await reload();
  if (route.hash === '#plugin-settings') nextTick(scrollSettings);
});
</script>
