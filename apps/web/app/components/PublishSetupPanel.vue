<template>
  <Panel title="发布准备" description="扩展与账号绑定在插件详情里维护，这里只展示状态；发布时选目标平台不受影响。">
    <template #actions>
      <Badge :tone="ready ? 'success' : 'muted'" data-setup-ready>{{ ready ? '可以发布' : '待准备' }}</Badge>
    </template>

    <div class="grid gap-2 md:grid-cols-3" data-setup-panel>
      <!-- 1. 安装扩展 -->
      <div class="grid content-start gap-2 rounded-[12px] border border-border bg-card p-3" data-setup-step="extension">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span class="flex items-center gap-1.5 text-[13px] font-semibold">
            <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-bold text-white">1</span>
            安装 MultiPost 扩展
          </span>
          <Badge :tone="bridgeTone" data-setup-bridge>{{ bridgeLabel }}</Badge>
        </div>
        <p class="text-[11.5px] leading-relaxed text-muted">{{ bridgeDesc }}</p>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" :variant="bridgeStatus === 'connected' ? 'default' : 'primary'" data-setup-install @click="navigateTo(pluginPath)">
            {{ bridgeStatus === 'untrusted' ? '去插件详情授权' : bridgeStatus === 'connected' ? '插件详情' : '去插件详情安装' }}
          </Button>
          <Button size="sm" variant="ghost" :disabled="bridgeStatus === 'checking'" @click="redetect">重新检测</Button>
        </div>
      </div>

      <!-- 2. 绑定账号 -->
      <div class="grid content-start gap-2 rounded-[12px] border border-border bg-card p-3" data-setup-step="accounts">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span class="flex items-center gap-1.5 text-[13px] font-semibold">
            <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-bold text-white">2</span>
            绑定发布账号
          </span>
          <Badge :tone="boundCount ? 'success' : 'muted'" data-setup-bound>已绑定 {{ boundCount }} / {{ platforms.length || 8 }}</Badge>
        </div>
        <p class="text-[11.5px] leading-relaxed text-muted">
          只记录昵称 / 账号 ID 用于发布前比对，不保存密码与 cookie。绑定与检测在插件详情里做，这里只看结果。
        </p>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" :variant="platforms.length && boundCount >= platforms.length ? 'default' : 'primary'" data-setup-bind @click="navigateTo(pluginPath)">
            去插件详情绑定
          </Button>
        </div>
      </div>

      <!-- 3. 指纹浏览器 -->
      <div class="grid content-start gap-2 rounded-[12px] border border-border bg-card p-3" data-setup-step="browser">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span class="flex items-center gap-1.5 text-[13px] font-semibold">
            <span class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[11px] font-bold text-white">3</span>
            指纹浏览器隔离
          </span>
          <Badge tone="outline">已接 3 家本地 API</Badge>
        </div>
        <p class="text-[11.5px] leading-relaxed text-muted">
          多账号矩阵发布时每个账号一个指纹浏览器环境；已接入 AdsPower / 比特浏览器 / MoreLogin 本地 API，弹窗里可切换品牌、查看并打开本机环境。
        </p>
        <div class="flex flex-wrap gap-1.5">
          <Button size="sm" data-setup-fingerprint @click="fpOpen = true">环境管理 / 指引</Button>
        </div>
      </div>
    </div>

    <PublishFingerprintBrowserDialog v-model="fpOpen" />
  </Panel>
</template>

<script setup lang="ts">
/**
 * 发布准备面板（配置单入口，规范 §4.1）：
 * 扩展安装/授权与账号绑定只在插件详情维护，本面板只展示状态并跳转；
 * 发布时的临时选择（目标平台等）在发布抽屉里，不算配置、保留。
 */
import type { PublishAccount, PublishPlatformMeta } from '~/composables/usePublish';

const emit = defineEmits<{ changed: [] }>();

const workspace = useWorkspace();
const publishApi = usePublish();
const bridge = useMultiPostBridge();
const { status: bridgeStatus } = bridge;

const meta = ref<{ platforms: PublishPlatformMeta[] } | null>(null);
const accounts = ref<PublishAccount[]>([]);
const fpOpen = ref(false);

const pluginCenter = usePluginCenter();
const pluginPath = computed(() => {
  const hit = pluginCenter.plugins.value.find(
    (p: any) => p.type === 'extension_guide' || p.runtime === 'browser_extension'
      || (p.capabilities ?? []).some((c: string) => c.startsWith('publish.browser-extension')),
  );
  return hit ? `/plugins/${encodeURIComponent(hit.id)}` : '/plugins';
});
const platforms = computed<PublishPlatformMeta[]>(() => meta.value?.platforms ?? []);
const boundCount = computed(() => platforms.value.filter((p) => accounts.value.some((a) => a.platform === p.key)).length);
const ready = computed(() => bridgeStatus.value === 'connected' && boundCount.value > 0);

const bridgeLabel = computed(() => ({
  unknown: '检测扩展中',
  checking: '检测扩展中',
  'not-installed': '未安装扩展',
  untrusted: '未授权本站点',
  connected: '扩展已连接',
  error: '扩展异常',
} as Record<string, string>)[bridgeStatus.value] ?? bridgeStatus.value);

const bridgeTone = computed<'accent' | 'muted' | 'success' | 'danger' | 'outline'>(() => ({
  connected: 'success',
  untrusted: 'accent',
  'not-installed': 'muted',
  error: 'danger',
  checking: 'muted',
  unknown: 'muted',
} as Record<string, 'accent' | 'muted' | 'success' | 'danger' | 'outline'>)[bridgeStatus.value] ?? 'muted');

const bridgeDesc = computed(() => {
  switch (bridgeStatus.value) {
    case 'connected': return `扩展${bridge.version.value ? ` v${bridge.version.value}` : ''} 已连接，可读取浏览器账号并打开平台发布页。`;
    case 'untrusted': return '扩展已安装，还没有授权本站点；去插件详情点「授权本站点」。';
    case 'not-installed': return '一键发布需要在 Chrome / Edge 里安装 MultiPost 扩展，去插件详情看安装入口。';
    case 'error': return bridge.message.value || '扩展未就绪，请刷新重试。';
    default: return '正在检测 MultiPost 扩展…';
  }
});

const loadAccounts = async (id: string) => {
  try { accounts.value = await publishApi.listAccounts(id); } catch { accounts.value = []; }
};

const load = async () => {
  const id = workspace.value?.id ?? (await ensureWorkspace())?.id;
  if (!id) return;
  try { meta.value = (await publishApi.loadMeta(id)) ?? meta.value; } catch { /* 保持空列表 */ }
  await loadAccounts(id);
  if (bridgeStatus.value === 'unknown' || bridgeStatus.value === 'error') bridge.detect();
};

const redetect = async () => {
  await bridge.detect();
};

watch(() => workspace.value?.id, (id, old) => {
  if (id && id !== old) load();
});
onMounted(() => { void load(); void pluginCenter.refresh(); });
</script>
