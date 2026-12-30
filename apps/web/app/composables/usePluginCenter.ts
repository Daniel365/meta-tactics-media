/**
 * 插件中心（用户端生态）：插件列表 / 接入开关 / 配置 / 连接探测 / 授权即时保存。
 * 系统只提供生态与接入规范、不代装：插件由用户自行安装到本机/浏览器后回连，
 * 功能由插件赋予；管理端不管插件。
 * 全局单例，供 AppSidebar 与 /plugins 页共用。所有请求走 useApi（只有 get/post/put/del，
 * 没有 patch），错误在本 composable 内消化并 notify，不向 UI 抛异常。
 *
 * 类型收敛到 ~/types/plugin；统一 view 派生在 plugin-core/model.ts，
 * 宿主适配在 usePluginHost.ts。本文件只管接口与共享状态。
 */
import { loadPluginSlots, usePluginSlots } from '~/composables/usePlugins';
import { notify } from '~/composables/useSession';
import type {
  PluginAuditItem,
  PluginAuthorStats,
  PluginBridgeProbe,
  PluginCapabilityDecl,
  PluginManifestDraft,
  PluginPricingContext,
  PluginEvent,
  PluginItem,
  PluginMarketItem,
  PluginSlot,
} from '~/types/plugin';

const encodeId = (id: string) => encodeURIComponent(id);

/** 缓存新鲜度：列表↔详情来回切时不全量 refetch 闪白，手动「重新检测」才强制。 */
export const PLUGIN_CACHE_TTL_MS = 60_000;
let refreshInflight: Promise<PluginItem[]> | null = null;
let marketInflight: Promise<PluginMarketItem[]> | null = null;

export interface PluginSettingsSaveResult {
  ok: boolean;
  plugin: PluginItem | null;
  errors: Array<{ key: string; message: string }>;
}

export const usePluginCenter = () => {
  const api = useApi();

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
  const loadedAt = useState<number>('plugin-center-loaded-at', () => 0);
  const marketLoadedAt = useState<number>('plugin-center-market-loaded-at', () => 0);
  const auditCache = useState<Record<string, { items: PluginAuditItem[]; stats?: PluginAuthorStats[]; message: string; at: number }>>(
    'plugin-center-audit-cache', () => ({}));
  const pricingCache = useState<Record<string, PluginPricingContext | null>>('plugin-center-pricing-cache', () => ({}));
  const isFresh = () =>
    loaded.value && marketLoaded.value && Date.now() - Math.min(loadedAt.value, marketLoadedAt.value) < PLUGIN_CACHE_TTL_MS;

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

  const fail = (e: any, fallback: string) => {
    const msg = e?.data?.message ?? e?.message ?? fallback;
    error.value = msg;
    notify(msg);
  };

  const refresh = async (force = false): Promise<PluginItem[]> => {
    if (!force && loaded.value) return plugins.value;
    if (refreshInflight) return refreshInflight; // 并发去重：列表与详情同时挂载只发一次
    refreshInflight = (async () => {
      // 有旧数据时后台刷新不置 loading，避免骨架/空态闪现盖掉现列表
      if (!plugins.value.length) loading.value = true;
      error.value = '';
      try {
        const data = await api.get<{ plugins: PluginItem[] }>('/plugins?include_skills=0'); // 技能与插件分开：插件中心只管插件
        plugins.value = data?.plugins ?? [];
        loaded.value = true;
        loadedAt.value = Date.now();
      } catch (e: any) {
        fail(e, '插件列表加载失败'); // 失败保留旧数据，不闪空
      } finally {
        loading.value = false;
        refreshInflight = null;
      }
      return plugins.value;
    })();
    return refreshInflight;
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

  /** P0 真市场：拉 registry 目录（本地 registry.json / 远端 PLUGIN_REGISTRY_URL）。 */
  const loadMarket = async (force = false, q = '', tag = ''): Promise<PluginMarketItem[]> => {
    if (!force && marketLoaded.value) return market.value;
    if (!q && !tag && marketInflight) return marketInflight;
    const run = (async (): Promise<PluginMarketItem[]> => {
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
      marketLoadedAt.value = Date.now();
    } catch (e: any) {
      fail(e, '插件市场加载失败');
      // 失败保留旧目录：清空会让市场插件行整排消失再回来（闪烁根源之一）
    } finally {
      marketLoading.value = false;
      if (!q && !tag) marketInflight = null;
    }
    return market.value;
    })();
    if (!q && !tag) marketInflight = run;
    return run;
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

  /**
   * 授权即时生效（规范 §4.4）：PUT /plugins/:id/permissions { permissions }。
   * 拨开关即落库；失败返回 false 由调用方回滚开关并已 toast 原因，不假成功。
   */
  const savePermissions = async (
    id: string,
    permissions: Record<string, boolean>,
    opts: { silent?: boolean } = {},
  ): Promise<boolean> => {
    try {
      const data = await api.put<{ plugin?: PluginItem | null; permissions?: Record<string, boolean> }>(
        `/plugins/${encodeId(id)}/permissions`,
        { permissions },
      );
      if (data?.plugin) {
        plugins.value = plugins.value.map((p) => (p.id === id ? data.plugin! : p));
      }
      if (!opts.silent) notify('授权已生效');
      return true;
    } catch (e: any) {
      if (!opts.silent) fail(e, '授权保存失败，开关已恢复');
      else error.value = e?.data?.message ?? e?.message ?? '授权保存失败';
      return false;
    }
  };

  /* ── P1 契约（与后端 plugin.controller 对齐，全下划线）──
   * GET  /plugins?include_skills=0        插件中心只管插件，技能分开
   * GET  /plugins/system-capabilities     -> { capabilities }
   * POST /plugins/validate { manifest }   -> { ok, errors:string[], warnings }
   * POST /plugins/import   { manifest }   -> { ok, plugin }
   * POST /plugins/:id/share               -> { share:{ share_code, review_status } }
   * POST /plugins/shares/import { share_code }
   * GET  /plugins/:id/member-gate         -> { member_gate, price_types, pricing }
   * GET  /plugins/audit-logs?view=user|author&plugin_id=  -> { logs }
   * 购买/试用无端点（付费开关关）：明示不假装可买
   */
  const p1Fail = (e: any, fallback: string) => {
    const msg = e?.data?.message ?? e?.message ?? fallback;
    const notReady = e?.status === 404 || e?.statusCode === 404;
    return { ok: false as const, message: notReady ? `${fallback}：接口尚未就绪（联调点），没有假装成功。` : msg };
  };
  const loadCapabilities = async (): Promise<PluginCapabilityDecl[] | null> => {
    try {
      const data = await api.get<{ capabilities: PluginCapabilityDecl[] }>('/plugins/system-capabilities');
      return data?.capabilities ?? [];
    } catch { return null; }
  };
  const validateDeclarative = async (manifest: PluginManifestDraft) => {
    try {
      const data = await api.post<{ ok: boolean; errors?: string[]; warnings?: string[] }>(
        '/plugins/validate', { manifest });
      return { ok: !!data?.ok, errors: (data?.errors ?? []).map((message) => ({ field: '', message })), warnings: data?.warnings ?? [], message: '' };
    } catch (e: any) { return { ...p1Fail(e, '校验失败'), errors: [] as Array<{ field: string; message: string }>, warnings: [] as string[] }; }
  };
  const createDeclarative = async (manifest: PluginManifestDraft, imported = false) => {
    try {
      const data = await api.post<{ plugin: PluginItem | null }>(
        '/plugins/import', { manifest });
      if (data?.plugin) plugins.value = [...plugins.value.filter((x) => x.id !== data.plugin!.id), data.plugin];
      notify(`插件「${manifest.name}」已创建，只对你自己可见`);
      return { ok: true as const, plugin: data?.plugin ?? null, message: '' };
    } catch (e: any) { const r = p1Fail(e, '创建失败'); notify(r.message); return { ...r, plugin: null }; }
  };
  /** 制作抽屉统一保存：声明配置与脚本同单；id 为空创建、非空更新（脚本原文省略=保留旧版） */
  const saveCustom = async (id: string | null, manifest: PluginManifestDraft, scriptSource?: string) => {
    try {
      const body: Record<string, any> = { manifest };
      if (scriptSource) body.script_source = scriptSource;
      const data = id
        ? await api.put<{ plugin: PluginItem | null }>(`/plugins/custom/${encodeId(id)}`, body)
        : await api.post<{ plugin: PluginItem | null }>('/plugins/custom', body);
      if (data?.plugin) plugins.value = [...plugins.value.filter((x) => x.id !== data.plugin!.id), data.plugin];
      notify(id ? `插件「${manifest.name}」已保存` : `插件「${manifest.name}」已创建，只对你自己可见`);
      return { ok: true as const, plugin: data?.plugin ?? null, message: '' };
    } catch (e: any) { const r = p1Fail(e, '保存失败'); notify(r.message); return { ...r, plugin: null }; }
  };
  const sharePlugin = async (id: string) => {
    try {
      const data = await api.post<{ share?: { share_code: string; review_status?: string } }>(
        `/plugins/${encodeId(id)}/share`, {});
      const code = data?.share?.share_code ?? '';
      return { ok: true as const, share_url: code ? `/plugins?share_code=${encodeURIComponent(code)}` : '', share_code: code, reviewed: false, message: '' };
    } catch (e: any) { const r = p1Fail(e, '生成分享链接失败'); notify(r.message); return { ...r, share_url: '', share_code: '', reviewed: false }; }
  };
  const loadPricingContext = async (id?: string): Promise<PluginPricingContext | null> => {
    if (!id) return null;
    if (id in pricingCache.value) return pricingCache.value[id]; // 缓存命中：详情门禁横幅不再后弹出
    try {
      const data = await api.get<{ member_gate?: any }>(`/plugins/${encodeId(id)}/member-gate`);
      const g = data?.member_gate;
      if (!g) return null;
      const ctx = {
        paid_enabled: !!g.paid_enabled,
        member_tier: g.current_tier,
        member_active: g.current_tier && g.current_tier !== 'none',
        member_gate: g,
      } as PluginPricingContext;
      pricingCache.value = { ...pricingCache.value, [id]: ctx };
      return ctx;
    } catch { return null; }
  };
  const cachedPricingContext = (id: string) => pricingCache.value[id] ?? null;
  /* P2 购买/试用（与 usePluginMarket 同契约）：不传价格、后端重算；
   * 付费开关关或接口未就绪时后端拒绝，前端明示不假装可买。 */
  const purchasePlugin = async (id: string) => {
    try {
      await api.post(`/plugins/market/${encodeId(id)}/purchase`, {
        idempotency_key: `plugin-buy-${id}-${Date.now()}`,
      });
      await refresh(true);
      notify('购买成功，授权已生效');
      return { ok: true as const, message: '' };
    } catch (e: any) {
      const message =
        e?.status === 404 || e?.status === 410
          ? '积分付费通道尚未开通，暂不能买断（已买断授权不受影响）。'
          : (e?.data?.error?.message ?? e?.data?.message ?? e?.message ?? '购买失败');
      notify(message);
      return { ok: false as const, message };
    }
  };
  const startTrial = async (id: string) => {
    try {
      await api.post(`/plugins/market/${encodeId(id)}/trial`, {});
      await refresh(true);
      notify('试用已开通，到期停用、配置保留');
      return { ok: true as const, message: '' };
    } catch (e: any) {
      const message =
        e?.status === 404 || e?.status === 410
          ? '试用通道尚未开通，暂不能开始试用。'
          : (e?.data?.error?.message ?? e?.data?.message ?? e?.message ?? '试用开通失败');
      notify(message);
      return { ok: false as const, message };
    }
  };
  const mapAudit = (logs: any[] | undefined): PluginAuditItem[] => (logs ?? []).map((r) => ({
    id: String(r.id ?? ''), plugin_id: r.plugin_id, action: r.action,
    result: r.ok === undefined ? undefined : r.ok ? '成功' : '失败',
    detail: typeof r.detail === 'string' ? r.detail : r.capability ?? undefined,
    created_at: r.created_at,
  }));
  const authorStats = (items: PluginAuditItem[]): PluginAuthorStats[] => {
    const by = new Map<string, PluginAuthorStats>();
    for (const it of items) {
      const cur = by.get(it.plugin_id) ?? { plugin_id: it.plugin_id, install_count: 0, call_count: 0, success_count: 0, failure_count: 0 };
      if (it.action === 'install' || it.action === 'import' || it.action === 'share_import') cur.install_count = (cur.install_count ?? 0) + 1;
      if (it.action === 'invoke' || it.action === 'call') {
        cur.call_count = (cur.call_count ?? 0) + 1;
        if (it.result === '成功') cur.success_count = (cur.success_count ?? 0) + 1;
        else if (it.result === '失败') cur.failure_count = (cur.failure_count ?? 0) + 1;
      }
      by.set(it.plugin_id, cur);
    }
    return [...by.values()];
  };
  /** 审计缓存：返回列表/详情先渲染上次结果，后台再更新，不闪骨架与空态。 */
  const cachedAudit = (key: string) => auditCache.value[key] ?? null;
  const loadAuditMine = async (force = false): Promise<{ items: PluginAuditItem[]; message: string }> => {
    const hit = cachedAudit('mine');
    if (!force && hit && Date.now() - hit.at < PLUGIN_CACHE_TTL_MS) return hit;
    try {
      const data = await api.get<{ logs: any[] }>('/plugins/audit-logs?view=user');
      const r = { items: mapAudit(data?.logs), message: '', at: Date.now() };
      auditCache.value = { ...auditCache.value, mine: r };
      return r;
    } catch (e: any) { return hit ?? { items: [], message: p1Fail(e, '授权记录读取失败').message }; }
  };
  const loadAuditAuthor = async (force = false): Promise<{ items: PluginAuditItem[]; stats: PluginAuthorStats[]; message: string }> => {
    const hit = cachedAudit('author');
    if (!force && hit && Date.now() - hit.at < PLUGIN_CACHE_TTL_MS) return { items: hit.items, stats: hit.stats ?? [], message: hit.message };
    try {
      const data = await api.get<{ logs: any[] }>('/plugins/audit-logs?view=author');
      const items = mapAudit(data?.logs);
      const r = { items, stats: authorStats(items), message: '', at: Date.now() };
      auditCache.value = { ...auditCache.value, author: r };
      return r;
    } catch (e: any) { return hit ? { items: hit.items, stats: hit.stats ?? [], message: hit.message } : { items: [], stats: [], message: p1Fail(e, '作者统计读取失败').message }; }
  };
  const loadPluginAudit = async (id: string, force = false): Promise<{ items: PluginAuditItem[]; message: string }> => {
    const hit = cachedAudit(`plugin:${id}`);
    if (!force && hit && Date.now() - hit.at < PLUGIN_CACHE_TTL_MS) return hit;
    try {
      const data = await api.get<{ logs: any[] }>(`/plugins/audit-logs?view=user&plugin_id=${encodeURIComponent(id)}`);
      const r = { items: mapAudit(data?.logs), message: '', at: Date.now() };
      auditCache.value = { ...auditCache.value, [`plugin:${id}`]: r };
      return r;
    } catch (e: any) { return hit ?? { items: [], message: p1Fail(e, '插件记录读取失败').message }; }
  };

  const importShare = async (shareCode: string) => {
    try {
      const data = await api.post<{ plugin: PluginItem | null }>('/plugins/shares/import', { share_code: shareCode });
      if (data?.plugin) plugins.value = [...plugins.value.filter((x) => x.id !== data.plugin!.id), data.plugin];
      notify('分享插件已导入（未经审核，默认未启用，请逐项授权）');
      return { ok: true as const, plugin: data?.plugin ?? null, message: '' };
    } catch (e: any) { const r = p1Fail(e, '导入分享失败'); notify(r.message); return { ...r, plugin: null }; }
  };

  return {
    plugins,
    probes,
    events,
    loading,
    error,
    loaded,
    groupedSlots,
    market,
    marketSource,
    marketError,
    marketLoading,
    marketLoaded,
    isFresh,
    cachedAudit,
    cachedPricingContext,
    refresh,
    loadMarket,
    fetchDetail,
    probe,
    loadEvents,
    setEnabled,
    saveConfig,
    saveSettings,
    savePermissions,
    loadCapabilities,
    validateDeclarative,
    createDeclarative,
    saveCustom,
    sharePlugin,
    loadPricingContext,
    purchasePlugin,
    startTrial,
    loadAuditMine,
    loadAuditAuthor,
    loadPluginAudit,
    importShare,
  };
};
