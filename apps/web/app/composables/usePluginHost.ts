/**
 * 插件宿主适配层（梦媒自留，不进 meta-plugin-core 包）。
 *
 * 职责：把后端 decorate 数据 + 运行时探测信号（本地桥 probe / 浏览器扩展检测）
 * 统一成 plugin-core 的 PluginView；提供列表/详情共用的动作。
 * 规范层（components/plugin-core/）只消费 view 与回调，不碰 API。
 * 分支只按 manifest type/runtime 派生，不按插件 id 硬编码。
 */
import { toPluginView, type PluginView } from '~/components/plugin-core/model';

export type { PluginView };

export const usePluginHost = () => {
  const center = usePluginCenter();
  const knowledgeApi = useKnowledgeApi();
  const mp = useMultiPostBridge();
  const probing = ref<Record<string, boolean>>({});
  const trusting = ref(false);
  const guideOpen = ref(false);

  const signalFor = (plugin: any, market: any) => {
    const type = plugin?.type ?? market?.type;
    const caps: string[] = plugin?.capabilities ?? market?.capabilities ?? [];
    const runtime =
      plugin?.runtime ??
      market?.runtime ??
      (type === 'extension_guide' || caps.some((c) => c.startsWith('publish.browser-extension'))
        ? 'browser_extension'
        : type === 'local_bridge' || caps.some((c) => c === 'local.agent' || c === 'offline')
          ? 'local'
          : 'host');
    if (runtime === 'browser_extension') {
      return {
        extensionStatus: mp.status.value,
        extensionDetail:
          mp.status.value === 'connected'
            ? `扩展${mp.version.value ? ` v${mp.version.value}` : ''} 已连接，可以使用。`
            : mp.message.value || undefined,
      };
    }
    if (runtime === 'local' && plugin) {
      const probe = center.probes.value[plugin.id];
      return {
        probeOnline: probe ? !!(probe.ok ?? probe.online) : undefined,
        probeDetail: probe?.detail || undefined,
        probeAt: probe?.observedAt,
      };
    }
    return {};
  };

  /** market 目录 + 已接入按 id 合并成统一 view 列表。 */
  const rows = computed<PluginView[]>(() => {
    const byId = new Map<string, { plugin: any; market: any }>();
    for (const m of center.market.value) byId.set(m.id, { plugin: null, market: m });
    for (const p of center.plugins.value) {
      const cur = byId.get(p.id) ?? { plugin: null, market: null };
      cur.plugin = p;
      byId.set(p.id, cur);
    }
    const list = [...byId.values()].map(({ plugin, market }) =>
      toPluginView(plugin, market, signalFor(plugin, market)),
    );
    // 稳定顺序（分类→名称）：旧版按状态排序，探测/刷新回来状态一变整列重排，
    // 表现为列表闪烁跳动；想按状态看用表头排序。
    return list.filter((v) => v.type !== 'skill').sort(
      (a, b) =>
        a.categoryLabel.localeCompare(b.categoryLabel, 'zh') ||
        a.name.localeCompare(b.name, 'zh'),
    );
  });

  const viewOf = (id: string): PluginView | null =>
    rows.value.find((r) => r.id === id) ?? null;

  const detect = async (view: PluginView) => {
    if (probing.value[view.id]) return;
    probing.value = { ...probing.value, [view.id]: true };
    try {
      if (view.runtime === 'browser_extension') {
        await mp.detect();
      } else if (view.runtime === 'local' || view.knowledgeProvider) {
        await center.probe(view.id);
        await center.refresh(true);
      } else {
        await center.refresh(true);
      }
    } finally {
      probing.value = { ...probing.value, [view.id]: false };
    }
  };

  /**
   * 列表/详情挂载走缓存优先：新鲜期内不发请求、不重探测，返回列表不闪白。
   * force=true 只给「重新检测」按钮。冷启动时 plugins 与 market 并行拉，
   * 不再先后到达导致行数一截一截长出来。
   */
  const refreshAll = async (force = false) => {
    if (!force && center.isFresh()) return;
    await Promise.all([center.refresh(force), center.loadMarket(force)]);
    for (const row of rows.value) {
      if (row.runtime === 'local' && row.plugin && (force || !center.probes.value[row.id])) void detect(row);
      if (row.runtime === 'browser_extension' && (force || mp.status.value === 'unknown')) void mp.detect();
    }
  };

  /** 行悬停/聚焦预取详情定价，点进去门禁横幅不后弹出。 */
  const prefetchDetail = (id: string) => { void center.loadPricingContext(id); };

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

  /** 卸载二选一：keep=仅停用保留；purge=停用并删除（知识连接器删配置与索引）。 */
  const uninstall = async (view: PluginView, purge: boolean): Promise<boolean> => {
    try {
      if (purge && view.knowledgeProvider) {
        const result = await knowledgeApi.disconnect(view.knowledgeProvider as any);
        notify(result?.message ?? `已卸载 ${view.name}：配置与索引已删除`);
      } else if (purge) {
        // 非知识插件暂无服务端删数据接口：明示只停用，不假装已删
        await center.setEnabled(view.id, false);
        notify(`已停用 ${view.name}；该插件没有可删除的服务端数据，本机/浏览器本体请自行移除`);
      } else {
        await center.setEnabled(view.id, false);
        notify(`已停用 ${view.name}：配置与数据保留，重新开启即可恢复`);
      }
      await center.refresh(true);
      return true;
    } catch (e: any) {
      notify(`卸载失败：${e?.message ?? '请稍后重试'}`);
      return false;
    }
  };

  return {
    center,
    mp,
    rows,
    viewOf,
    probing,
    trusting,
    guideOpen,
    detect,
    refreshAll,
    prefetchDetail,
    askTrust,
    uninstall,
  };
};
