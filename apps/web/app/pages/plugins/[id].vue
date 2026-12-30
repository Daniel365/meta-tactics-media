<template>
  <div class="page-stack">
    <PageHeader eyebrow="插件中心" :title="view?.name ?? '插件详情'" :description="view?.description">
      <template #actions>
        <Button size="sm" @click="navigateTo('/plugins')">← 插件中心</Button>
        <Button v-if="view" size="sm" :disabled="loading || host.probing.value[view.id]" @click="reload">
          {{ host.probing.value[view.id] ? '检测中…' : '重新检测' }}
        </Button>
      </template>
    </PageHeader>

    <SkeletonRows v-if="loading && !view" :count="3" />
    <Panel v-else-if="!view" title="未找到该插件" description="插件目录里没有这个插件，或它尚未接入。">
      <Button size="sm" variant="primary" @click="navigateTo('/plugins')">回插件中心看全部插件</Button>
    </Panel>

    <!-- 知识连接器：五层由知识积木拼装（授权/范围/索引/回写都在详情单入口） -->
    <KnowledgeConnectCenter
      v-else-if="knowledgeProvider"
      :provider="knowledgeProvider"
      :plugin-id="view.id"
      :view="view"
      @changed="reload(false)"
    />

    <!-- 其他插件同构五层：本地桥 / 浏览器扩展 / 通用 -->
    <PluginDetailLayers
      v-else
      :name="view.name"
      :state="view.state"
      :status-message="view.statusMessage"
      :price-types="view.priceTypes"
      :pricing="view.pricing"
      :grant-source-label="view.grantSourceLabel"
      advanced-hint="接入参数，平时不用看"
    >
      <template #actions>
        <Button
          v-if="view.state === 'not_installed' && view.runtime === 'browser_extension'"
          size="sm"
          variant="primary"
          @click="host.guideOpen.value = true"
        >安装入口</Button>
        <Button
          v-else-if="view.plugin && !view.plugin.enabled"
          size="sm"
          variant="primary"
          :disabled="center.loading.value"
          @click="center.setEnabled(view.id, true)"
        >启用</Button>
        <Button
          v-else-if="view.plugin?.enabled"
          size="sm"
          :disabled="center.loading.value"
          @click="center.setEnabled(view.id, false)"
        >停用</Button>
        <Button
          v-if="view.nextActionLabel === '授权本站点'"
          size="sm"
          variant="primary"
          :disabled="host.trusting.value"
          @click="host.askTrust"
        >{{ host.trusting.value ? '等待弹窗确认…' : '授权本站点' }}</Button>
        <Button
          v-for="slot in slots"
          :key="`${slot.pluginId}:${slot.path}`"
          size="sm"
          :variant="view.state === 'ready' ? 'primary' : 'default'"
          :disabled="view.state !== 'ready'"
          @click="navigateTo(slot.path)"
        >{{ slot.label }}</Button>
        <span v-if="view.state !== 'ready'" class="text-[12px] text-muted-foreground">
          {{ view.nextActionLabel ? `下一步：${view.nextActionLabel}` : '就绪后功能入口可用。' }}
        </span>
        <span v-if="!view.reviewed && !view.builtin" class="rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">用户分享 · 未经审核</span>
        <Button v-if="view.isAuthor" size="sm" :disabled="sharing" @click="makeShare">{{ sharing ? '生成中…' : '分享链接' }}</Button>
        <Button
          v-if="view.plugin"
          size="sm"
          variant="ghost"
          class="ml-auto text-destructive"
          @click="uninstallOpen = true"
        >卸载…</Button>
      </template>

      <template #basic>
        <div class="grid gap-3.5">
          <div v-if="shareUrl" class="grid gap-1.5 rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-[12.5px]">
            <p><b>分享链接</b>（未经审核标识会展示给对方，安装前看权限清单）</p>
            <div class="flex gap-2"><Input :model-value="shareUrl" size="sm" readonly class="font-mono text-[11.5px]" /><Button size="sm" @click="copyShare">复制</Button></div>
          </div>
          <div v-if="gateNeeded" class="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-400/10 px-3 py-2 text-[12.5px]">
            <span>这个插件需要会员或积分才能安装使用。</span>
            <Button size="sm" variant="primary" @click="gateOpen = true">看开通 / 买断 / 试用</Button>
          </div>
          <div v-if="view.state !== 'ready'" class="grid gap-1.5">
            <p class="text-[12px] font-medium text-muted-foreground">安装步骤</p>
            <ol class="grid list-decimal gap-1 pl-5 text-[13px] leading-relaxed text-muted-foreground">
              <li v-for="(step, i) in view.installSteps" :key="i">{{ step }}</li>
            </ol>
          </div>

          <PluginPermissionGroup
            v-if="permissionItems.length"
            :items="permissionItems"
            :model-value="granted"
            :busy-key="permBusyKey"
            @toggle="onPermissionToggle"
          />

          <!-- 本地桥积木：引擎开关/同步/断开只在这里（模型页只展示+跳转） -->
          <PluginBridgeConfig
            v-if="view.runtime === 'local' && view.plugin"
            embedded
            :plugin="view.plugin"
            :probe="center.probes.value[view.id]"
            :events="center.events.value[view.id] ?? []"
            :probing="host.probing.value[view.id]"
            :saving="center.loading.value"
            @probe="() => host.detect(view!)"
            @toggle="(id, v) => center.setEnabled(id, v)"
          />

          <!-- 浏览器扩展积木：账号绑定/授权只在这里（发布页只展示+跳转） -->
          <div v-if="view.runtime === 'browser_extension'" class="grid gap-2">
            <p class="text-[12px] font-medium text-muted-foreground">发布账号绑定</p>
            <PublishAccountPanel />
          </div>

          <PluginConfigForm
            v-if="view.configSchema.length"
            :schema="view.configSchema"
            :model-value="configDraft"
            :saving="savingConfig"
            :server-errors="configErrors"
            @update:model-value="(v) => (configDraft = v)"
            @save="saveConfig"
          />
          <p v-else-if="view.runtime === 'host'" class="text-[12.5px] text-muted-foreground">
            这个插件没有需要填的配置，启用后即可使用。
          </p>
        </div>
      </template>

      <template #advanced>
        <div class="grid gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
          <p v-if="view.capabilityLabels.length">能做：{{ view.capabilityLabels.join('、') }}</p>
          <p>系统不代装、不代升级、不代卸载；管理端不管你的插件。停用保留配置，本机/浏览器里的本体不受影响。</p>
        </div>
      </template>

      <template #records>
        <p v-if="auditMessage" class="mb-2 text-[12px] text-amber-700 dark:text-amber-400">{{ auditMessage }}</p>
        <ul v-if="auditItems.length" class="mb-2 grid gap-1.5" data-plugin-audit>
          <li v-for="(it, i) in auditItems" :key="it.id ?? i" class="flex flex-wrap gap-x-2 text-[12px] text-muted-foreground">
            <span>{{ formatTime(it.created_at) }}</span><span>{{ it.action_label || it.action }}</span>
            <span v-if="it.result">{{ it.result }}</span><span v-if="it.detail" class="break-words">{{ it.detail }}</span>
          </li>
        </ul>
        <ul v-if="events.length" class="grid gap-1.5">
          <li v-for="(e, i) in events" :key="i" class="flex flex-wrap gap-x-2 text-[12px] leading-relaxed text-muted-foreground">
            <span>{{ formatTime(e.at) }}</span>
            <span>{{ eventLabel(e.kind) }}</span>
            <span v-if="e.detail" class="min-w-0 break-words">{{ e.detail }}</span>
          </li>
        </ul>
        <p v-else-if="!auditItems.length" class="text-[12.5px] text-muted-foreground">暂无记录。检测、启停、授权与调用后会在这里留下真实记录（不含凭证）。</p>
      </template>

      <template #footer>
        <p class="text-[11.5px] leading-relaxed text-muted-foreground">
          {{ view.name }} · 版本 {{ view.version }} · 作者 {{ view.providerLabel }} · 类型 {{ view.typeLabel }}
        </p>
      </template>
    </PluginDetailLayers>

    <PluginUninstallDialog
      v-if="view"
      v-model="uninstallOpen"
      :name="view.name"
      :can-delete="!!knowledgeProvider"
      :busy="uninstalling"
      @keep="confirmUninstall(false)"
      @purge="confirmUninstall(true)"
    />
    <PluginMemberGateDialog v-model="gateOpen" :view="view" :ctx="pricingCtx" @done="reload(false)" />
    <PublishExtensionGuideDialog v-model="host.guideOpen.value" />
  </div>
</template>

<script setup lang="ts">
/**
 * 插件详情（P0 五层重建，规范 §5）：状态一句话→主操作→常用配置→高级折叠→记录。
 * 知识/本地桥/浏览器扩展同构；分支按 type/runtime 派生，安装步骤数据驱动。
 */
import { settingDefaultValue, type PluginAuditItem, type PluginPricingContext } from '~/types/plugin';
import { needsMemberGate } from '~/components/plugin-core/model';

definePageMeta({ title: '插件详情' });

const route = useRoute();
const host = usePluginHost();
const center = host.center;
const loading = ref(true);
const uninstallOpen = ref(false);
const uninstalling = ref(false);
const savingConfig = ref(false);
const permBusyKey = ref('');
const configDraft = ref<Record<string, any>>({});
const configErrors = ref<Array<{ key: string; message: string }>>([]);
const gateOpen = ref(false);
const pricingCtx = ref<PluginPricingContext | null>(null);
const shareUrl = ref('');
const sharing = ref(false);
const auditItems = ref<PluginAuditItem[]>([]);
const auditMessage = ref('');
const gateNeeded = computed(() => !!view.value && (view.value.memberGate ? !view.value.memberGate.allowed : needsMemberGate(view.value, pricingCtx.value)));

const pluginId = computed(() => String(route.params.id ?? ''));
const view = computed(() => host.viewOf(pluginId.value));
const knowledgeProvider = computed(() => {
  const p = view.value?.knowledgeProvider;
  return p === 'ima' || p === 'obsidian' || p === 'feishu' ? p : null;
});
const slots = computed(() =>
  center.groupedSlots.value.flatMap((g) => g.slots).filter((s) => s.pluginId === pluginId.value),
);
const events = computed(() => center.events.value[pluginId.value] ?? []);
const permissionItems = computed(() =>
  (view.value?.permissions ?? []).map((p) => ({
    key: p.key,
    label: p.label || p.reason || '扩展权限',
    hint: p.label ? p.reason : p.hint,
  })),
);
const granted = computed<Record<string, boolean>>(() => {
  const out: Record<string, boolean> = { ...(view.value?.grantedPermissions ?? {}) };
  for (const p of view.value?.permissions ?? []) {
    if (out[p.key] === undefined && p.granted !== undefined) out[p.key] = p.granted;
  }
  return out;
});

const syncConfigDraft = () => {
  const v = view.value;
  if (!v?.plugin) return;
  const next: Record<string, any> = {};
  for (const s of v.configSchema) {
    const raw = v.plugin.config?.[s.key];
    next[s.key] = raw === undefined || raw === null ? settingDefaultValue(s) : raw;
  }
  configDraft.value = next;
};

const reload = async (detect = true) => {
  loading.value = true;
  try {
    await center.refresh(true);
    await center.loadMarket(true);
    if (!view.value) await center.fetchDetail(pluginId.value);
    syncConfigDraft();
    if (detect && view.value) await host.detect(view.value);
    await center.loadEvents(pluginId.value);
    const audit = await center.loadPluginAudit(pluginId.value);
    auditItems.value = audit.items;
    auditMessage.value = audit.message;
    pricingCtx.value = view.value?.memberGate
      ? { paid_enabled: !!view.value.memberGate.paid_enabled, member_tier: view.value.memberGate.current_tier, member_active: view.value.memberGate.current_tier !== 'none', member_gate: view.value.memberGate }
      : await center.loadPricingContext(pluginId.value);
    syncConfigDraft();
  } finally {
    loading.value = false;
  }
};

const saveConfig = async (values: Record<string, any>) => {
  if (!view.value || savingConfig.value) return;
  savingConfig.value = true;
  try {
    const result = await center.saveSettings(view.value.id, values);
    configErrors.value = result.errors ?? [];
    if (result.ok) {
      await center.refresh(true);
      syncConfigDraft();
    }
  } finally {
    savingConfig.value = false;
  }
};

const onPermissionToggle = async (key: string, value: boolean) => {
  if (!view.value || permBusyKey.value) return;
  permBusyKey.value = key;
  try {
    await center.savePermissions(view.value.id, { ...granted.value, [key]: value });
    await center.refresh(true);
  } finally {
    permBusyKey.value = '';
  }
};

const confirmUninstall = async (purge: boolean) => {
  if (!view.value || uninstalling.value) return;
  uninstalling.value = true;
  try {
    if (await host.uninstall(view.value, purge)) uninstallOpen.value = false;
  } finally {
    uninstalling.value = false;
  }
};

const makeShare = async () => {
  if (!view.value || sharing.value) return;
  sharing.value = true;
  try {
    const r = await center.sharePlugin(view.value.id);
    if (r.ok) shareUrl.value = r.share_url.startsWith('http') ? r.share_url : `${location.origin}${r.share_url}`;
  } finally { sharing.value = false; }
};
const copyShare = async () => {
  try { await navigator.clipboard.writeText(shareUrl.value); notify('分享链接已复制'); }
  catch { notify('复制失败，请手动选中链接复制'); }
};
const eventLabel = (kind: string) =>
  ({ scan: '扫描', toggle: '启停', settings: '保存配置', probe: '检测', engine: '引擎' })[kind] ?? '事件';
const formatTime = (raw: string) => String(raw).slice(0, 16).replace('T', ' ');

onMounted(() => void reload());
</script>
