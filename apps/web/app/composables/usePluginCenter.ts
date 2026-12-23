/**
 * 插件中心（用户端生态）：插件列表 / 接入开关 / 配置 / 连接探测 / Drawer 开关。
 * 系统只提供生态与接入规范、不代装：插件由用户自行安装到本机/浏览器后回连，
 * 功能由插件赋予；管理端不管插件。
 * 全局单例，供 AppSidebar 与 /plugins 页共用。所有请求走 useApi（只有 get/post/put/del，
 * 没有 patch），错误在本 composable 内消化并 notify，不向 UI 抛异常。
 *
 * P2：类型全部收敛到 ~/types/plugin（单一配置来源），本文件不再重复导出类型，
 * 调用点统一 `import type { ... } from '~/types/plugin'`（避免 Nuxt 自动导入出现同名重复）。
 * 新增 saveSettings（POST /:id/settings，后端按 manifest schema 校验）、
 * probe（POST /:id/probe，返回 ok/latencyMs/detail）、events（GET /:id/events）与
 * bridgeGroups（按插件分组的桥接配置，多插件不再互相覆盖状态）。
 */
import { loadPluginSlots, usePluginSlots } from '~/composables/usePlugins';
import { notify } from '~/composables/useSession';
import type {
  InstallPluginResult,
  PluginBridgeProbe,
  PluginCenterTab,
  PluginEvent,
  PluginItem,
  PluginMarketItem,
  PluginSlot,
} from '~/types/plugin';
import { pluginNeedsBridge } from '~/types/plugin';

const encodeId = (id: string) => encodeURIComponent(id);

export interface PluginSettingsSaveResult {
  ok: boolean;
  plugin: PluginItem | null;
  errors: Array<{ key: string; message: string }>;
}

export const usePluginCenter = () => {
  const api = useApi();

  const open = useState<boolean>('plugin-center-open', () => false);
  const selectedId = useState<string | null>('plugin-center-selected-id', () => null);
  const activeTab = useState<PluginCenterTab>('plugin-center-active-tab', () => 'entries');
  const plugins = useState<PluginItem[]>('plugin-center-plugins', () => []);
  /** P0 真市场：来自 registry 的目录，与本地 plugins 解耦 */
  const market = useState<PluginMarketItem[]>('plugin-center-market', () => []);
  const marketSource = useState<'local' | 'remote'>('plugin-center-market-source', () => 'local');
  const marketError = useState<string>('plugin-center-market-error', () => '');
  const marketLoading = useState<boolean>('plugin-center-market-loading', () => false);
  const marketLoaded = useState<boolean>('plugin-center-market-loaded', () => false);
  const probes = useState<Record<string, PluginBridgeProbe>>('plugin-center-probes', () => ({}));
  const events = useState<Record<string, PluginEvent[]>>('plugin-center-events', () => ({}));
  const loading = useState<boolean>('plugin-center-loading', () => false);
  const error = useState<string>('plugin-center-error', () => '');
  const loaded = useState<boolean>('plugin-center-loaded', () => false);

  /** manifest uiSlots 不再生成顶级菜单，只作为插件中心内的分组语义；新增插件不会撑爆侧栏。 */
  const slots = usePluginSlots();
  const slotSectionOrder: PluginSlot['section'][] = ['resources', 'studio', 'flow'];
  const slotSectionLabel: Record<PluginSlot['section'], string> = {
    resources: '资源',
    studio: '工作室',
    flow: '创作流程',
  };
  const groupedSlots = computed(() =>
    slotSectionOrder
      .map((section) => ({
        section,
        label: slotSectionLabel[section],
        slots: (slots.value ?? []).filter((s) => s.section === section),
      }))
      .filter((g) => g.slots.length > 0),
  );

  const selected = computed<PluginItem | null>(() => plugins.value.find((p) => p.id === selectedId.value) ?? null);
  const installed = computed(() => plugins.value);
  /** 桥接默认目标：显式选中优先，其次声明了桥接能力的插件，最后取第一个。 */
  const bridgeTarget = computed<PluginItem | null>(() => {
    if (selected.value) return selected.value;
    return (
      plugins.value.find((p) => pluginNeedsBridge(p) || (p.settings?.length ?? 0) > 0) ??
      plugins.value[0] ??
      null
    );
  });

  /**
   * 桥接分组：每个声明了桥接能力的插件一组，互不覆盖。
   * 没有插件声明桥接能力时退化为「全部插件」分组，保证 bridge tab 不空转。
   */
  const bridgeGroups = computed(() => {
    const need = plugins.value.filter((p) => pluginNeedsBridge(p));
    const list = need.length ? need : plugins.value;
    return list.map((plugin) => ({
      plugin,
      probe: probes.value[plugin.id],
      steps: events.value[plugin.id] ?? [],
    }));
  });

  const fail = (e: any, fallback: string) => {
    const msg = e?.data?.message ?? e?.message ?? fallback;
    error.value = msg;
    notify(msg);
  };

  const refresh = async (force = false): Promise<PluginItem[]> => {
    if (!force && loaded.value) return plugins.value;
    loading.value = true;
    error.value = '';
    try {
      const data = await api.get<{ plugins: PluginItem[] }>('/plugins');
      plugins.value = data?.plugins ?? [];
      loaded.value = true;
      if (selectedId.value && !plugins.value.some((p) => p.id === selectedId.value)) selectedId.value = null;
    } catch (e: any) {
      fail(e, '插件列表加载失败');
    } finally {
      loading.value = false;
    }
    return plugins.value;
  };

  /** 单插件详情（GET /plugins/:id），用于详情页冷启动与外部直达 */
  const fetchDetail = async (id: string): Promise<PluginItem | null> => {
    try {
      const data = await api.get<{ plugin: PluginItem | null }>(`/plugins/${encodeId(id)}`);
      const p = data?.plugin ?? null;
      if (p) {
        plugins.value = plugins.value.some((x) => x.id === p.id)
          ? plugins.value.map((x) => (x.id === p.id ? p : x))
          : [...plugins.value, p];
      }
      return p;
    } catch (e: any) {
      fail(e, '插件详情加载失败');
      return null;
    }
  };

  /** 探测：POST /plugins/:id/probe → { ok, latencyMs, detail, url?, agents? }，失败也返回兜底对象 */
  const probe = async (id: string): Promise<PluginBridgeProbe> => {
    try {
      const data = await api.post<{ probe: PluginBridgeProbe | null }>(`/plugins/${encodeId(id)}/probe`, {});
      const raw = data?.probe ?? null;
      const result: PluginBridgeProbe = {
        ok: raw?.ok ?? raw?.online ?? false,
        online: raw?.ok ?? raw?.online ?? false,
        url: raw?.url,
        latencyMs: raw?.latencyMs,
        detail: raw?.detail ?? (raw ? '' : '无探测结果'),
        agents: raw?.agents,
        observedAt: raw?.observedAt ?? new Date().toISOString(),
      };
      probes.value = { ...probes.value, [id]: result };
      await loadEvents(id);
      return result;
    } catch (e: any) {
      const result: PluginBridgeProbe = {
        ok: false,
        online: false,
        detail: e?.data?.message ?? e?.message ?? '探测失败',
        observedAt: new Date().toISOString(),
      };
      probes.value = { ...probes.value, [id]: result };
      return result;
    }
  };

  /** 最近事件：真实记录，后端重启后为空（空态交给 UI，不造假） */
  const loadEvents = async (id: string): Promise<PluginEvent[]> => {
    try {
      const data = await api.get<{ events: PluginEvent[] }>(`/plugins/${encodeId(id)}/events`);
      const list = data?.events ?? [];
      events.value = { ...events.value, [id]: list };
      return list;
    } catch {
      events.value = { ...events.value, [id]: [] };
      return [];
    }
  };

  const setEnabled = async (id: string, enabled: boolean): Promise<boolean> => {
    try {
      const data = await api.post<{ plugin: PluginItem | null }>(
        `/plugins/${encodeId(id)}/toggle`,
        { enabled },
      );
      plugins.value = plugins.value.map((p) =>
        p.id === id ? data?.plugin ?? { ...p, enabled } : p,
      );
      await loadPluginSlots(true);
      notify(`${data?.plugin?.name ?? id} 已${enabled ? '开启接入' : '关闭接入'}`);
      return true;
    } catch (e: any) {
      fail(e, '启停操作失败');
      return false;
    }
  };

  /** 接入开关：开启/关闭该插件在本系统的接入，不安装/卸载插件本体（本体由用户自行安装）。 */
  const install = (id: string) => setEnabled(id, true);
  const uninstall = (id: string) => setEnabled(id, false);

  /** P0 真市场：拉 registry 目录（本地 registry.json / 远端 PLUGIN_REGISTRY_URL）。 */
  const loadMarket = async (force = false, q = '', tag = ''): Promise<PluginMarketItem[]> => {
    if (!force && marketLoaded.value) return market.value;
    marketLoading.value = true;
    marketError.value = '';
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (tag.trim()) params.set('tag', tag.trim());
      const qs = params.toString();
      const data = await api.get<{
        items: PluginMarketItem[];
        source: 'local' | 'remote';
        error?: string;
        total: number;
      }>(`/plugins/market/search${qs ? `?${qs}` : ''}`);
      market.value = data?.items ?? [];
      marketSource.value = data?.source ?? 'local';
      marketError.value = data?.error ?? '';
      marketLoaded.value = true;
    } catch (e: any) {
      fail(e, '插件市场加载失败');
      market.value = [];
    } finally {
      marketLoading.value = false;
    }
    return market.value;
  };

  /** 系统不代装：安装入口只给引导，用户自行下载安装插件本体后回连检测。 */
  const installGithub = async (
    _dto: { repo: string; ref?: string; path?: string; sha256?: string },
  ): Promise<InstallPluginResult> => {
    const message = '系统不代装插件：请按安装入口自行下载安装到本机/浏览器，装好后回连检测连接状态';
    notify(message);
    return { ok: false, message };
  };

  /** 系统不代升级：用户自行下载新版插件本体后重新检测连接。 */
  const upgradePlugin = async (_id: string, _sha256?: string): Promise<InstallPluginResult> => {
    const message = '系统不代升级插件：请自行下载新版安装后重新检测连接状态';
    notify(message);
    return { ok: false, message };
  };

  /** 系统不代卸载：用户在本机/浏览器移除插件本体即可，系统不删用户数据。 */
  const uninstallPlugin = async (_id: string): Promise<boolean> => {
    notify('系统不代卸载插件：请在本机/浏览器移除插件本体，连接状态会自动变为未连接');
    return false;
  };

  /** 原样保存整份 config（桥接 host/port 等非 schema 字段也走这里） */
  const saveConfig = async (id: string, config: Record<string, any>): Promise<boolean> => {
    try {
      const data = await api.post<{ plugin: PluginItem | null }>(
        `/plugins/${encodeId(id)}/config`,
        { config },
      );
      plugins.value = plugins.value.map((p) =>
        p.id === id ? data?.plugin ?? { ...p, config } : p,
      );
      notify('配置已保存');
      await loadEvents(id);
      return true;
    } catch (e: any) {
      fail(e, '配置保存失败');
      return false;
    }
  };

  /**
   * 按 manifest schema 保存 settings（POST /:id/settings）。
   * 后端返回 { plugin, errors }；errors 非空时不提示成功，交给调用方内联展示。
   */
  const saveSettings = async (
    id: string,
    settings: Record<string, any>,
  ): Promise<PluginSettingsSaveResult> => {
    try {
      const data = await api.post<{ plugin: PluginItem | null; errors?: Array<{ key: string; message: string }> }>(
        `/plugins/${encodeId(id)}/settings`,
        { settings },
      );
      const errors = data?.errors ?? [];
      const plugin = data?.plugin ?? null;
      if (plugin) {
        plugins.value = plugins.value.map((p) => (p.id === id ? plugin : p));
      }
      await loadEvents(id);
      if (errors.length) {
        notify(errors.map((e) => e.message).join('；'));
        return { ok: false, plugin, errors };
      }
      notify('配置已保存');
      return { ok: true, plugin, errors: [] };
    } catch (e: any) {
      fail(e, '配置保存失败');
      return { ok: false, plugin: null, errors: [{ key: '*', message: '配置保存失败' }] };
    }
  };

  /** 已停用：重新扫描服务端目录属于代装/管控，插件由用户自行安装回连。 */
  const rescan = async (): Promise<boolean> => {
    notify('系统不代装插件：请自行安装后用「重新检测」确认连接状态');
    return false;
  };

  const select = (id: string | null) => {
    selectedId.value = id;
  };

  /**
   * 桥接 tab 首次打开时补探测：只探测声明了桥接能力、且还没有探测结果的插件，
   * 避免一进来看到「未探测」而分组标题写着「运行中」两套口径打架，也不在每次切换时重复请求。
   */
  const probeMissingBridges = () => {
    for (const p of plugins.value) {
      if (pluginNeedsBridge(p) && !probes.value[p.id]) void probe(p.id);
    }
  };

  /** 打开 Drawer 时顺手拉一次事件，保证 bridge tab 的「最近事件」有真数据 */
  const openDrawer = async (id?: string | null, tab?: PluginCenterTab) => {
    if (id) selectedId.value = id;
    if (tab) activeTab.value = tab;
    open.value = true;
    void loadPluginSlots();
    await refresh();
    if (tab === 'market') void loadMarket(true);
    if (activeTab.value === 'bridge') probeMissingBridges();
    const targetId = id ?? bridgeTarget.value?.id;
    if (targetId) void loadEvents(targetId);
  };

  const closeDrawer = () => {
    open.value = false;
  };

  return {
    open,
    selectedId,
    activeTab,
    plugins,
    probes,
    events,
    loading,
    error,
    loaded,
    groupedSlots,
    selected,
    bridgeTarget,
    bridgeGroups,
    installed,
    market,
    marketSource,
    marketError,
    marketLoading,
    refresh,
    loadMarket,
    fetchDetail,
    probe,
    probeMissingBridges,
    loadEvents,
    setEnabled,
    install,
    uninstall,
    installGithub,
    upgradePlugin,
    uninstallPlugin,
    saveConfig,
    saveSettings,
    rescan,
    select,
    openDrawer,
    closeDrawer,
  };
};
