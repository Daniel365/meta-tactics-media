/**
 * 插件中心：统一插件列表 / 启停 / 安装卸载 / 配置 / 桥接探测 / Drawer 开关。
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
      notify(`${data?.plugin?.name ?? id} 已${enabled ? '启用' : '停用'}`);
      return true;
    } catch (e: any) {
      fail(e, '启停操作失败');
      return false;
    }
  };

  /** P1 无 install/uninstall API：安装即启用 manifest 插件，卸载即停用（彻底移除需删目录后 rescan）。 */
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

  /** P0 真安装：从 GitHub raw 拉 manifest.json，sha256 校验后落盘。成功后刷新本地列表 + slot + 市场状态。 */
  const installGithub = async (
    dto: { repo: string; ref?: string; path?: string; sha256?: string },
  ): Promise<InstallPluginResult> => {
    try {
      const data = await api.post<InstallPluginResult>('/plugins/install-github', dto);
      if (!data?.ok) {
        notify(data?.message ?? '安装失败');
        return data ?? { ok: false, message: '安装失败' };
      }
      loaded.value = false;
      await refresh(true);
      marketLoaded.value = false;
      await loadMarket(true);
      notify(`已安装 ${data?.plugin?.name ?? dto.repo}`);
      return data;
    } catch (e: any) {
      fail(e, '安装失败');
      return { ok: false, message: e?.data?.message ?? e?.message ?? '安装失败' };
    }
  };

  /** P0 在线升级：仅 GitHub 来源插件，远端版本更高才覆盖 manifest，config 保留。 */
  const upgradePlugin = async (id: string, sha256?: string): Promise<InstallPluginResult> => {
    try {
      const data = await api.post<InstallPluginResult>(`/plugins/${encodeId(id)}/upgrade`, sha256 ? { sha256 } : {});
      if (!data?.ok) notify(data?.message ?? '升级失败');
      if (data?.ok) {
        loaded.value = false;
        await refresh(true);
        marketLoaded.value = false;
        await loadMarket(true);
      }
      return data ?? { ok: false, message: '升级失败' };
    } catch (e: any) {
      fail(e, '升级失败');
      return { ok: false, message: e?.data?.message ?? e?.message ?? '升级失败' };
    }
  };

  /** P0 真卸载：删外部插件目录 + sqlite 行，内置插件拒绝。 */
  const uninstallPlugin = async (id: string): Promise<boolean> => {
    try {
      const data = await api.post<{ ok: boolean; message?: string }>(
        `/plugins/${encodeId(id)}/uninstall`,
        {},
      );
      if (!data?.ok) {
        notify(data?.message ?? '卸载失败');
        return false;
      }
      loaded.value = false;
      await refresh(true);
      await loadPluginSlots(true);
      marketLoaded.value = false;
      await loadMarket(true);
      notify(data?.message ?? '已卸载');
      return true;
    } catch (e: any) {
      fail(e, '卸载失败');
      return false;
    }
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

  const rescan = async (): Promise<boolean> => {
    loading.value = true;
    error.value = '';
    try {
      const data = await api.post<{ plugins: PluginItem[] }>('/plugins/rescan');
      plugins.value = data?.plugins ?? [];
      loaded.value = true;
      await loadPluginSlots(true);
      notify('已重新扫描插件目录');
      return true;
    } catch (e: any) {
      fail(e, '插件扫描失败');
      return false;
    } finally {
      loading.value = false;
    }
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
