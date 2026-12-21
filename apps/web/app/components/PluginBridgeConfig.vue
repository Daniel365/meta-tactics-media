<template>
  <div class="grid gap-3">
    <Panel
      title="本地桥接"
      description="探测插件声明的本地 Agent 桥接是否在线；Host / Port 作为插件配置保存，供后端探测读取。"
    >
      <template #actions>
        <Button size="sm" variant="default" :disabled="probing" @click="emit('probe', plugin.id)">
          {{ probing ? '探测中…' : '重新探测' }}
        </Button>
      </template>

      <div class="grid gap-3">
        <!-- 状态条：ok 与 online 同义 -->
        <div
          :class="
            cn(
              'flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-[12.5px]',
              online ? 'border-success/30 bg-success/10 text-success' : 'border-border bg-secondary/50 text-muted-foreground',
            )
          "
        >
          <span :class="cn('h-2 w-2 rounded-full', online ? 'bg-success' : 'bg-muted-foreground')" />
          <span class="font-medium">{{ online ? '桥接在线' : '桥接离线 / 未探测' }}</span>
          <span v-if="probe?.url" class="truncate font-mono text-[11px] opacity-80">{{ probe.url }}</span>
          <Badge v-if="typeof probe?.latencyMs === 'number'" tone="outline" class="ml-auto font-mono">
            {{ probe.latencyMs }}ms
          </Badge>
        </div>
        <p v-if="probe?.detail" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ probe.detail }}</p>
        <p v-if="probe?.agents?.length" class="font-mono text-[11px] leading-relaxed text-muted-foreground">
          本机可用：<span v-for="(a, i) in probe.agents" :key="a.name">{{ i ? ' · ' : '' }}{{ a.name }} → {{ a.path }}</span>
        </p>
        <p v-if="probe?.observedAt" class="text-[11px] text-muted-foreground/80">
          探测时间：{{ new Date(probe.observedAt).toLocaleString() }}
        </p>

        <!-- 本地引擎清单：检测/安装引导归插件中心（模型管理只消费这份清单，不再自己扫 PATH） -->
        <div class="grid gap-2">
          <div class="flex items-center justify-between">
            <span class="text-[12px] font-medium text-muted-foreground">本地引擎</span>
            <button
              type="button"
              class="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              :disabled="enginesLoading"
              @click="loadEngines(true)"
            >
              <RefreshCw :class="cn('size-3', enginesLoading && 'animate-spin')" />重新检测
            </button>
          </div>
          <div v-if="enginesError" class="rounded-[8px] bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ enginesError }}</div>
          <div v-else class="grid gap-1.5 sm:grid-cols-2">
            <div
              v-for="e in engines"
              :key="e.id"
              class="rounded-[10px] border border-border px-2.5 py-2 text-[12px]"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="flex min-w-0 items-center gap-1.5">
                  <Terminal class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="truncate font-medium">{{ e.label }}</span>
                </span>
                <span
                  v-if="e.installed"
                  class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
                ><Check class="size-2.5" />已安装</span>
                <span v-else class="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">未安装</span>
              </div>
              <p v-if="e.installed" class="mt-1 truncate text-[10.5px] text-muted-foreground">
                {{ e.vendor }}{{ e.version ? ` · ${e.version}` : '' }}{{ e.chat === false ? ' · 暂未接入调用' : '' }}
              </p>
              <div v-else class="mt-1 grid gap-1">
                <code
                  class="block truncate rounded bg-primary/10 px-1.5 py-1 font-mono text-[10.5px] text-primary"
                  :title="e.install"
                >{{ e.install }}</code>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    class="w-fit text-[10.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                    @click="copyInstall(e)"
                  >{{ copied === e.id ? '已复制' : '复制安装命令' }}</button>
                  <a
                    :href="e.docs"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="text-[10.5px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >官网</a>
                </div>
              </div>
            </div>
          </div>
          <p
            v-if="!enginesLoading && !engines.length && !enginesError"
            class="text-[11px] text-muted-foreground"
          >没读到本地引擎清单。</p>
        </div>

        <!-- 配置单一来源：host/port 等端点字段已在 manifest.settings 声明，与插件其它配置共用同一表单 -->
        <div v-if="(plugin.settings?.length ?? 0) > 0" class="grid gap-2 rounded-lg border border-border bg-background/40 p-3">
          <p class="text-[12px] font-medium">插件配置</p>
          <PluginSettingsForm
            v-model="settingsDraft"
            :schema="(plugin.settings ?? []) as PluginSetting[]"
            :disabled="saving"
            layout="grid"
            @validity="(v: boolean) => (settingsDraftError = v)"
          />
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="secondary" :disabled="saving" @click="toggleRunning">
              {{ plugin.enabled ? '停止桥接' : '启动桥接' }}
            </Button>
            <Button size="sm" variant="primary" :disabled="saving || settingsDraftError" @click="doSaveSettings">
              保存配置
            </Button>
          </div>
          <span class="text-[11px] text-muted-foreground">Host / Port 来自 manifest.settings 默认值，用户改写存 sqlite；启动 / 停止对应插件启用状态，探测由后端发起。</span>
        </div>

        <div class="grid gap-1 rounded-lg border border-border bg-background/50 p-3">
          <span class="text-[12px] font-medium">日志摘要</span>
          <pre class="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-muted-foreground">{{ logSummary }}</pre>
          <p class="text-[11px] text-muted-foreground/80">来源：后端探测 / 扫描 / 保存事件，重启后清空。</p>
        </div>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { Check, RefreshCw, Terminal } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import type { PluginBridgeProbe, PluginEvent, PluginItem, PluginSetting } from '~/types/plugin';
import type { EngineView } from '~/composables/useModels';

const props = defineProps<{
  plugin: PluginItem;
  probe?: PluginBridgeProbe;
  /** 该插件最近事件（真实记录，没有就空态） */
  events?: PluginEvent[];
  probing?: boolean;
  saving?: boolean;
}>();
const emit = defineEmits<{
  'probe': [id: string];
  'save-settings': [id: string, settings: Record<string, any>];
  'toggle': [id: string, enabled: boolean];
}>();

const settingsDraftError = ref(false);
const settingsDraft = ref<Record<string, any>>({});

/** 单一来源：host/port 等端点已在 manifest.settings 声明，统一走 settingsDraft，保存走 saveSettings。 */
const sync = () => {
  const next: Record<string, any> = {};
  for (const s of props.plugin.settings ?? []) {
    const raw = props.plugin.config?.[s.key];
    next[s.key] = raw === undefined || raw === null ? (s.default ?? '') : raw;
  }
  settingsDraft.value = next;
};
watch(() => [props.plugin.id, props.plugin.config] as const, sync, { immediate: true, deep: true });

const online = computed(() => props.probe?.ok ?? props.probe?.online ?? false);

/* ---------------------- 本地引擎清单（插件中心 → 本地桥接） ---------------------- */

const api = useApi();
const engines = ref<EngineView[]>([]);
const enginesLoading = ref(false);
const enginesError = ref('');
const copied = ref('');

/**
 * 读引擎清单：GET /plugins/:id/engines（唯一一份检测实现，见 plugins/local-engines.ts）。
 * 点「重新检测」走 force=true → `?refresh=1`，让后端跳过 15s 探测缓存重新扫 PATH/版本，
 * 否则刚装完引擎点重新检测可能还是「未安装」。
 */
const loadEngines = async (force = false) => {
  enginesLoading.value = true;
  enginesError.value = '';
  try {
    const before = engines.value.map((e) => `${e.id}:${e.installed}`).join(',');
    const res = await api.get<{ engines: EngineView[] }>(
      `/plugins/${props.plugin.id}/engines${force ? '?refresh=1' : ''}`,
    );
    engines.value = res.engines ?? [];
    // 装没装变了 → 插件设置里「首选本地引擎」的动态选项（optionsFrom: installed-engines）也跟着变，
    // 拉一次最新插件详情让 schema 的 options 同步刷新（没变就不拉，避免冲掉正在编辑的表单）
    const after = engines.value.map((e) => `${e.id}:${e.installed}`).join(',');
    if (force && after !== before) {
      await usePluginCenter().fetchDetail(props.plugin.id).catch(() => null);
    }
  } catch (e: any) {
    enginesError.value = e?.message ?? '读取引擎清单失败';
  } finally {
    enginesLoading.value = false;
  }
};

/** 复制安装命令：没装的引擎的引导动作 */
const copyInstall = async (e: EngineView) => {
  try {
    await navigator.clipboard.writeText(e.install);
    copied.value = e.id;
    setTimeout(() => { if (copied.value === e.id) copied.value = ''; }, 1800);
  } catch {
    /* 剪贴板不可用（非安全上下文）时忽略，命令在页面上可见可手抄 */
  }
};

onMounted(loadEngines);
watch(() => props.plugin.id, () => void loadEngines());

const logSummary = computed(() => {
  const lines: string[] = [];
  const p = props.probe;
  if (p) {
    lines.push(`[${p.observedAt ?? '未知时间'}] ${online.value ? 'ONLINE' : 'OFFLINE'}${typeof p.latencyMs === 'number' ? ` ${p.latencyMs}ms` : ''}`);
    if (p.url) lines.push(`endpoint: ${p.url}`);
    if (p.detail) lines.push(p.detail);
    if (p.agents?.length) lines.push(`agents: ${p.agents.map((a) => a.name).join(', ')}`);
  }
  for (const e of (props.events ?? []).slice(0, 6)) {
    lines.push(`[${e.at}] ${e.kind}${e.ok === false ? ' FAIL' : ''}${e.detail ? ` · ${e.detail}` : ''}`);
  }
  return lines.length ? lines.join('\n') : '尚未探测，也没有事件记录。点击「重新探测」获取状态。';
});

const doSaveSettings = () => emit('save-settings', props.plugin.id, { ...settingsDraft.value });
const toggleRunning = () => emit('toggle', props.plugin.id, !props.plugin.enabled);
</script>
