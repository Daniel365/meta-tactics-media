<template>
  <div class="grid gap-3">
    <!-- embedded：嵌进插件中心统一列表的本地 Agent 桥行内，不再自带面板头与状态条（行头已有） -->
    <Panel
      :title="embedded ? undefined : '本地桥接'"
      :description="embedded ? undefined : '真实检测本地 Agent 桥回连状态；引擎由你自行安装到本机（系统不代装），Host / Port 等接入参数在「接入配置」里维护。'"
      :padded="!embedded"
      :class="embedded ? 'border-0 bg-transparent' : undefined"
    >
      <template #actions>
        <Button size="sm" variant="default" :disabled="probing" @click="emit('probe', plugin.id)">
          <RefreshCw :class="cn('size-3.5', probing && 'animate-spin')" />{{ probing ? '探测中…' : '重新探测' }}
        </Button>
      </template>

      <div class="grid gap-3">
        <!-- 状态条：ok 与 online 同义；插件启停（桥接总开关）在这里，不再混进配置表单 -->
        <div
          v-if="!embedded"
          :class="
            cn(
              'flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border px-3 py-2 text-[12.5px]',
              online ? 'border-success/30 bg-success/10 text-success' : 'border-border bg-secondary/50 text-muted-foreground',
            )
          "
        >
          <span :class="cn('h-2 w-2 shrink-0 rounded-full', online ? 'bg-success' : 'bg-muted-foreground')" />
          <span class="font-medium">{{ online ? '已连接（桥接在线）' : probe ? '未连接（未安装或未启动）' : '未检测' }}</span>
          <span v-if="probe?.url" class="min-w-0 truncate font-mono text-[11px] opacity-80">{{ probe.url }}</span>
          <Badge v-if="typeof probe?.latencyMs === 'number'" tone="outline" class="font-mono">
            {{ probe.latencyMs }}ms
          </Badge>
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <span class="text-[11.5px]">{{ plugin.enabled ? '桥接已开启' : '桥接已关闭' }}</span>
            <Switch
              :model-value="plugin.enabled"
              :disabled="saving"
              size="sm"
              :label="plugin.enabled ? '停止桥接' : '启动桥接'"
              @update:model-value="toggleRunning"
            />
          </div>
        </div>

        <!-- 本地引擎：一排一行，收起只留 图标 + 名称/供应商 + 开关；点开看版本、路径、调用方式与安装引导 -->
        <div class="grid gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span class="text-[12px] font-medium text-muted-foreground">本地引擎</span>
              <span v-if="engines.length" class="text-[11px] text-muted-foreground/80">
                {{ installedCount }} 个已安装 · {{ enabledCount }} 个已启用
              </span>
            </div>
            <button
              type="button"
              class="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-60"
              :disabled="enginesLoading"
              @click="loadEngines(true)"
            >
              <RefreshCw :class="cn('size-3', enginesLoading && 'animate-spin')" />重新检测
            </button>
          </div>

          <div v-if="enginesError" class="rounded-[8px] bg-destructive/8 px-2.5 py-1.5 text-[11.5px] text-destructive">{{ enginesError }}</div>
          <!-- 单行约 50px + 6px 间距：8 行 ≈ 442px，超出在列表内滚动，不把抽屉整页拉长 -->
          <ul v-else class="grid max-h-[442px] auto-rows-max gap-1.5 overflow-y-auto overscroll-contain pr-1">
            <li
              v-for="e in engines"
              :key="e.id"
              :class="
                cn(
                  'overflow-hidden rounded-[10px] border border-border bg-background/40 transition-colors',
                  expanded.has(e.id) && 'bg-background/70',
                )
              "
            >
              <div class="flex items-center gap-1 pr-2.5">
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-2 pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                  :aria-expanded="expanded.has(e.id)"
                  :aria-controls="`engine-panel-${e.id}`"
                  @click="toggleExpand(e.id)"
                >
                  <span
                    :class="
                      cn(
                        'grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background',
                        e.installed && e.enabled === false && 'opacity-45 grayscale',
                      )
                    "
                  >
                    <Terminal v-if="failedLogos.has(e.id)" class="size-4 text-muted-foreground" />
                    <span
                      v-else-if="MONO_LOGOS.has(e.id)"
                      class="size-[18px] bg-foreground"
                      :style="logoStyle(e.id)"
                      aria-hidden="true"
                    />
                    <img
                      v-else
                      :src="logoUrl(e.id)"
                      :alt="`${e.label} 图标`"
                      class="size-[18px] object-contain"
                      loading="lazy"
                      @error="failedLogos.add(e.id)"
                    />
                  </span>
                  <span class="grid min-w-0 gap-0.5">
                    <span
                      class="truncate text-[13px] font-medium leading-tight"
                      :class="cn(e.installed && e.enabled === false && 'text-muted-foreground')"
                    >{{ e.label }}</span>
                    <span class="truncate text-[11px] leading-tight text-muted-foreground">{{ e.vendor }}<template v-if="e.models?.length"> · 模型展示 {{ shownModelCount(e) }}/{{ e.models.length }}</template></span>
                  </span>
                </button>

                <button
                  v-if="!e.installed"
                  type="button"
                  :class="
                    cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-wait disabled:opacity-70',
                      e.installKind === 'open'
                        ? 'border-border bg-background text-foreground hover:bg-secondary'
                        : 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15',
                    )
                  "
                  :aria-label="e.installKind === 'open' ? `去官网下载 ${e.label}` : `复制 ${e.label} 安装命令自行安装`"
                  @click="installEngine(e)"
                >
                  <Download class="size-3" />
                  {{ installButtonLabel(e) }}
                </button>
                <Switch
                  v-else
                  :model-value="e.enabled !== false"
                  :disabled="engineBusy.has(e.id)"
                  size="sm"
                  :label="`${e.enabled !== false ? '禁用' : '启用'} ${e.label}`"
                  @update:model-value="(v: boolean) => toggleEngine(e, v)"
                />
                <button
                  type="button"
                  class="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  :aria-label="expanded.has(e.id) ? `收起 ${e.label}` : `展开 ${e.label}`"
                  :aria-expanded="expanded.has(e.id)"
                  :aria-controls="`engine-panel-${e.id}`"
                  @click="toggleExpand(e.id)"
                >
                  <ChevronDown :class="cn('size-4 transition-transform duration-200', expanded.has(e.id) && 'rotate-180')" />
                </button>
              </div>

              <div v-show="expanded.has(e.id)" :id="`engine-panel-${e.id}`" class="border-t border-border/60 px-3 py-2.5">
                <div class="grid gap-2 text-[11.5px] leading-relaxed">
                  <dl class="grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 gap-y-1">
                    <dt class="text-muted-foreground">版本</dt>
                    <dd class="truncate font-mono text-[11px]">{{ e.installed ? e.version || '未报告版本号' : '—' }}</dd>
                    <template v-if="e.installed">
                      <dt class="text-muted-foreground">路径</dt>
                      <dd class="truncate font-mono text-[11px]" :title="e.path">{{ e.path || '—' }}</dd>
                      <dt class="text-muted-foreground">调用</dt>
                      <dd :class="cn(e.chat === false ? 'text-muted-foreground' : 'text-foreground/90')">
                        {{ e.chat === false ? '仅检测 · 暂未接入非交互调用' : '已接入非交互调用' }}
                      </dd>
                    </template>
                  </dl>

                  <p v-if="e.installed && e.enabled === false" class="flex items-start gap-1.5 text-muted-foreground">
                    <Info class="mt-[3px] size-3 shrink-0" />
                    <span>已禁用：不参与桥接探测与模型接入，本机程序保持原样；打开右上角开关即可恢复。</span>
                  </p>

                  <!-- 模型展示/隐藏：恢复原模型管理的开放开关，就在引擎行内展开配置，不另开一页。
                       关掉后该模型不出现在成稿/成片等模型选择里；已选中的被隐藏时那边保留标注或自动回落。 -->
                  <div v-if="e.installed && e.models?.length" class="grid gap-1.5">
                    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span class="text-[11.5px] font-medium text-foreground/90">模型展示</span>
                      <span class="text-[11px] text-muted-foreground">{{ shownModelCount(e) }}/{{ e.models.length }} 个展示中</span>
                      <span class="text-[11px] text-muted-foreground/80">关掉后不在成稿 / 成片等模型选择里出现</span>
                      <span class="flex-1" />
                      <button type="button" class="text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-60" :disabled="engineBusy.has(e.id)" @click="syncEngine(e)">同步目录</button>
                      <button type="button" class="text-[11px] font-medium text-destructive underline-offset-2 hover:underline disabled:opacity-60" :disabled="engineBusy.has(e.id)" @click="detachEngine(e)">断开连接</button>
                    </div>
                    <ul class="grid max-h-[264px] gap-0.5 overflow-y-auto overscroll-contain rounded-[8px] border border-border/60 bg-background/50 p-1">
                      <li
                        v-for="m in e.models"
                        :key="m.id"
                        class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary/60"
                      >
                        <span class="grid min-w-0 flex-1 gap-0">
                          <span
                            class="truncate text-[12px] leading-tight"
                            :class="m.enabled ? 'text-foreground/90' : 'text-muted-foreground'"
                            :title="m.label"
                          >{{ engineModelLabel(e, m) }}</span>
                          <span v-if="m.model_id && m.model_id !== engineModelLabel(e, m)" class="truncate font-mono text-[10px] leading-tight text-muted-foreground/70" :title="m.model_id">{{ m.model_id }}</span>
                        </span>
                        <span class="shrink-0 text-[10.5px]" :class="m.enabled ? 'text-primary' : 'text-muted-foreground'">
                          {{ m.enabled ? '已展示' : '已隐藏' }}
                        </span>
                        <Switch
                          :model-value="m.enabled"
                          :disabled="modelBusy.has(m.id)"
                          size="sm"
                          :label="`${m.enabled ? '隐藏' : '展示'} ${engineModelLabel(e, m)}`"
                          @update:model-value="(v: boolean) => toggleEngineModel(e, m, v)"
                        />
                      </li>
                    </ul>
                  </div>
                  <div v-else-if="e.installed && e.chat !== false" class="flex flex-wrap items-center gap-2">
                    <span class="text-muted-foreground">该引擎还没有接入模型分组。</span>
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-wait disabled:opacity-70"
                      :disabled="engineBusy.has(e.id)"
                      @click="attachEngine(e)"
                    >
                      {{ engineBusy.has(e.id) ? '接入中…' : '接入模型' }}
                    </button>
                  </div>
                  <div v-else-if="e.installed && e.id === 'workbuddy'" class="grid gap-1.5">
                    <p class="text-muted-foreground">
                      桌面应用本身没有非交互调用接口，模型接入走同账号的 WorkBuddy Code CLI（codebuddy）。本机还没装 CLI，执行下面命令装好后重新检测即可接入模型：
                    </p>
                    <code class="block select-all break-all rounded-md bg-secondary/70 px-2 py-1.5 font-mono text-[11px] text-foreground/90">{{ e.install }}</code>
                  </div>

                  <div v-if="!e.installed" class="grid gap-1.5">
                    <p class="text-muted-foreground">
                      {{
                        e.installKind === 'open'
                          ? '本机未检测到：点上方「去下载」打开官网，自行下载安装后回来重新检测；也可手动执行：'
                          : '本机未检测到：系统不代装，点上方「复制命令」后在本机终端自行执行安装，装好后回来重新检测：'
                      }}
                    </p>
                    <code class="block select-all break-all rounded-md bg-secondary/70 px-2 py-1.5 font-mono text-[11px] text-foreground/90">{{ e.install }}</code>
                    <div class="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        @click="copyInstall(e)"
                      >
                        <Check v-if="copied === e.id" class="size-3" />
                        <Copy v-else class="size-3" />
                        {{ copied === e.id ? '已复制' : '复制安装命令' }}
                      </button>
                      <a
                        :href="e.docs"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      ><ExternalLink class="size-3" />官网</a>
                    </div>
                  </div>
                </div>
              </div>
            </li>
          </ul>
          <p v-if="!enginesLoading && !engines.length && !enginesError" class="text-[11px] text-muted-foreground">没读到本地引擎清单。</p>
        </div>

        <!-- 「本机可用」说明与「日志摘要」并排在一个 tab 区里，不再各占一块 -->
        <div class="rounded-lg border border-border bg-background/50 px-3 pb-3 pt-1">
          <Tabs v-model="infoTab" :tabs="infoTabs" class="-mx-1" />
          <div v-if="infoTab === 'available'" class="grid gap-2 pt-3">
            <p v-if="probe?.detail" class="text-[11.5px] leading-relaxed text-muted-foreground">{{ probe.detail }}</p>
            <ul v-if="availableAgents.length" class="grid gap-1">
              <li v-for="a in availableAgents" :key="a.name" class="flex items-baseline gap-2 text-[11.5px]">
                <span class="shrink-0 font-medium text-foreground/90">{{ engineName(a.name) }}</span>
                <span class="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground" :title="a.path">{{ a.path }}</span>
              </li>
            </ul>
            <p v-else class="text-[11.5px] text-muted-foreground">尚未探测，或本机没有已启用且可用的引擎。</p>
            <p v-if="probe?.observedAt" class="text-[11px] text-muted-foreground/80">
              探测时间：{{ new Date(probe.observedAt).toLocaleString() }}
            </p>
            <p class="text-[11px] leading-relaxed text-muted-foreground/80">只列出已安装且已启用的引擎；被禁用的引擎不参与桥接。</p>
          </div>
          <div v-else class="grid gap-1.5 pt-3">
            <pre class="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-muted-foreground">{{ logSummary }}</pre>
            <p class="text-[11px] text-muted-foreground/80">来源：后端探测 / 扫描 / 保存事件，重启后清空。</p>
          </div>
        </div>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { Check, ChevronDown, Copy, Download, ExternalLink, Info, RefreshCw, Terminal } from 'lucide-vue-next';
import { cn } from '~/lib/utils';
import { notify } from '~/composables/useSession';
import type { PluginBridgeProbe, PluginEvent, PluginItem } from '~/types/plugin';
import type { EngineModelView, EngineView } from '~/composables/useModels';

const props = defineProps<{
  plugin: PluginItem;
  probe?: PluginBridgeProbe;
  /** 该插件最近事件（真实记录，没有就空态） */
  events?: PluginEvent[];
  probing?: boolean;
  saving?: boolean;
  /** 嵌进插件中心统一列表行内：隐藏面板头与状态条，只留引擎清单与本机可用/日志 */
  embedded?: boolean;
}>();
const emit = defineEmits<{
  'probe': [id: string];
  /** 插件总开关（桥接运行/停止） */
  'toggle': [id: string, enabled: boolean];
}>();

const online = computed(() => props.probe?.ok ?? props.probe?.online ?? false);

/* ---------------------- 本地引擎清单（插件中心 → 本地桥接） ---------------------- */

/** 这些供应商的图标是单色 currentColor，用 CSS mask 跟随主题色；其余是彩色 SVG 走 <img> */
const MONO_LOGOS = new Set(['grok', 'hermes', 'opencode']);

const api = useApi();
const engines = ref<EngineView[]>([]);
const enginesLoading = ref(false);
const enginesError = ref('');
const copied = ref('');
const expanded = reactive(new Set<string>());
const engineBusy = reactive(new Set<string>());
const modelBusy = reactive(new Set<string>());
const failedLogos = reactive(new Set<string>());

/**
 * 图标走 Vite 静态资源导入（app/assets/icons/engines/*.svg），不走 public/：
 * 生产构建会被打进产物带 hash，开发态新增文件也能即时生效，不依赖 dev server 启动时 public 目录已存在。
 */
const ENGINE_LOGO_MODULES = import.meta.glob('../assets/icons/engines/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;
const ENGINE_LOGOS: Record<string, string> = Object.fromEntries(
  Object.entries(ENGINE_LOGO_MODULES).map(([path, url]) => [path.split('/').pop()!.replace(/\.svg$/, ''), url]),
);
const logoUrl = (id: string) => ENGINE_LOGOS[id] ?? '';
/**
 * 单色图标用 CSS mask 着色（跟随主题色）。
 * mask url 必须带双引号：小图标会被 Vite 内联成含单引号的 data URI，裸 url(...) 会被浏览器判非法丢掉；
 * 样式对象放在脚本里返回，避免模板双引号属性里再嵌双引号。
 */
const logoStyle = (id: string) => {
  const mask = `url("${logoUrl(id)}")`;
  return {
    maskImage: mask,
    maskSize: 'contain',
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskImage: mask,
    WebkitMaskSize: 'contain',
    WebkitMaskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
  };
};

const installedCount = computed(() => engines.value.filter((e) => e.installed).length);
const enabledCount = computed(() => engines.value.filter((e) => e.installed && e.enabled !== false).length);
const engineName = (id: string) => engines.value.find((e) => e.id === id)?.label ?? id;

/** 「本机可用」= 探测结果里已安装且已启用的；本地开关一变立刻从列表里消失，不必等下次探测 */
const availableAgents = computed(() =>
  (props.probe?.agents ?? []).filter((a) => engines.value.find((e) => e.id === a.name)?.enabled !== false),
);

const toggleExpand = (id: string) => {
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
};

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

/** 已安装引擎的启用/禁用：禁用后不参与桥接探测与模型接入，本机程序不动 */
const toggleEngine = async (e: EngineView, enabled: boolean) => {
  if (engineBusy.has(e.id)) return;
  engineBusy.add(e.id);
  try {
    const res = await api.post<{ ok: boolean; enabled?: boolean; error?: string }>(
      `/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/toggle`,
      { enabled },
    );
    if (!res?.ok) {
      notify(res?.error || '引擎开关失败');
      return;
    }
    e.enabled = res.enabled ?? enabled;
    notify(`${e.label} 已${enabled ? '启用' : '禁用'}`);
    // 后端探测结果里的「本机可用」是快照，开关变了重新探测一次保持口径一致
    emit('probe', props.plugin.id);
  } catch (err: any) {
    notify(err?.message || '引擎开关失败');
  } finally {
    engineBusy.delete(e.id);
  }
};

/** 该引擎展示中的模型数（行副标题与展开区共用） */
const shownModelCount = (e: EngineView) => (e.models ?? []).filter((m) => m.enabled).length;

/** 模型展示名去掉「引擎名 · 」前缀，避免行内重复（与原模型管理同一口径） */
const engineModelLabel = (e: EngineView, m: EngineModelView) => {
  const prefix = `${e.label} · `;
  return m.label.startsWith(prefix) ? m.label.slice(prefix.length) : m.label;
};

/** 单个模型展示/隐藏：保存后模型选择弹窗只显示展示的（后端按 enabled 过滤） */
const toggleEngineModel = async (e: EngineView, m: EngineModelView, enabled: boolean) => {
  if (modelBusy.has(m.id)) return;
  modelBusy.add(m.id);
  try {
    const res = await api.post<{ ok: boolean; model?: { id: string; enabled: boolean }; error?: string }>(
      `/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/models/${encodeURIComponent(m.id)}/toggle`,
      { enabled },
    );
    if (!res?.ok) {
      notify(res?.error || '模型展示开关失败');
      return;
    }
    m.enabled = res.model?.enabled ?? enabled;
    notify(`「${engineModelLabel(e, m)}」已${enabled ? '展示' : '隐藏'}${enabled ? '' : '，不再出现在模型选择里'}`);
  } catch (err: any) {
    notify(err?.message || '模型展示开关失败');
  } finally {
    modelBusy.delete(m.id);
  }
};

/** 接入引擎模型分组：建组后重新拉引擎清单，行内直接出现模型展示开关 */
const attachEngine = async (e: EngineView) => {
  if (engineBusy.has(e.id)) return;
  engineBusy.add(e.id);
  try {
    const res = await api.post<any>(
      `/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/attach`,
      {},
    );
    const count = res?.models?.length ?? res?.model_count;
    notify(`${e.label} 模型已接入${typeof count === 'number' ? `（${count} 个）` : ''}`);
    await loadEngines(true);
    expanded.add(e.id);
  } catch (err: any) {
    notify(err?.message || '接入模型失败');
  } finally {
    engineBusy.delete(e.id);
  }
};

/** 同步目录：增量更新本人组 */
const syncEngine = async (e: EngineView) => {
  if (engineBusy.has(e.id)) return;
  engineBusy.add(e.id);
  try {
    const res = await api.post<any>(`/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/sync`, {});
    notify(`${e.label} 已同步：新增 ${res.added ?? 0}，移除 ${res.removed ?? 0}`);
    await loadEngines(true);
  } catch (err: any) {
    notify(err?.message || '同步失败');
  } finally {
    engineBusy.delete(e.id);
  }
};

/** 断开连接：整组级联删本人下级模型（停用开关不删组，两者分开） */
const detachEngine = async (e: EngineView) => {
  if (engineBusy.has(e.id)) return;
  const preview = await api.get<any>(`/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/detach-preview`).catch(() => null);
  const routes = preview?.affected_routes?.length ?? 0;
  if (!window.confirm(`断开「${e.label}」？将整组删除 ${preview?.model_count ?? e.models?.length ?? 0} 个下级模型、清理 ${routes} 条路由。只删这一组，不卸载本机 CLI，不影响其它引擎组。展示偏好保留，重新接入可恢复。`)) return;
  engineBusy.add(e.id);
  try {
    const res = await api.post<any>(`/plugins/${encodeURIComponent(props.plugin.id)}/engines/${encodeURIComponent(e.id)}/detach`, {});
    notify(`${e.label} 已断开，删除 ${res.removed_models ?? 0} 个模型`);
    await loadEngines(true);
  } catch (err: any) {
    notify(err?.message || '断开失败');
  } finally {
    engineBusy.delete(e.id);
  }
};

const installButtonLabel = (e: EngineView): string =>
  e.installKind === 'open' ? '去下载' : copied.value === e.id ? '已复制命令' : '复制命令';

/**
 * 自行安装引导（系统不代装）：open 类打开官网下载页；command 类复制安装命令，
 * 用户在本机终端执行。装好后点「重新检测」真实确认连接状态。
 */
const installEngine = async (e: EngineView): Promise<void> => {
  expanded.add(e.id);
  if (e.installKind === 'open') {
    try { window.open(e.docs, '_blank', 'noopener,noreferrer'); } catch { /* ignore */ }
    notify(`已打开 ${e.label} 官网，请自行下载安装后回来重新检测`);
    return;
  }
  await copyInstall(e);
  notify(`已复制 ${e.label} 安装命令，请在本机终端自行执行，装好后回来重新检测`);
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
watch(() => props.plugin.id, () => {
  expanded.clear();
  void loadEngines();
});

/* ---------------------- 本机可用 / 日志摘要 tab ---------------------- */

const infoTab = ref<'available' | 'logs'>('available');
const infoTabs = computed(() => [
  { key: 'available', label: '本机可用', ...(props.probe ? { hint: String(availableAgents.value.length) } : {}) },
  { key: 'logs', label: '日志摘要' },
]);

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

const toggleRunning = (enabled: boolean) => emit('toggle', props.plugin.id, enabled);
</script>
