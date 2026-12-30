/**
 * 插件市场宿主层（用户端，规范 §11.6/§12/§13）：发现归市场、配置归插件中心详情。
 * 本文件只管接口与兜底派生，不渲染；市场页不出现配置控件（单入口 §4.1）。
 *
 * P2 API 对接点（全下划线，后端并行实现；404/410 时明示未就绪、绝不假成功）：
 *   GET  /plugins/market?category=&price_type=&q=&sort=recommended|installs|rating|newest
 *        -> { items: PluginMarketProduct[], total, paid_enabled }
 *        兜底：现有 GET /plugins/market/search（registry 目录，统计字段为 null 明示未知）
 *   GET  /plugins/market/:id            -> { product, paid_enabled }
 *        兜底：目录条目 + 已接入插件派生
 *   POST /plugins/market/:id/install    { permissions_ack: true } -> { ok, plugin, grant }
 *   POST /plugins/market/:id/purchase   { idempotency_key }      -> { ok, order, grant, points_balance }
 *        价格/抽成后端重算，前端不传价格（硬原则）；按钮不展示金额，金额只在商品卡与订单摘要
 *   POST /plugins/market/:id/trial      {}                       -> { ok, grant, trial_expires_at }
 *   POST /plugins/market/:id/update     { permissions_ack, accept_paid_upgrade }
 *        -> { ok, plugin }（新增权限/付费升级须用户确认后才调；旧 /:id/upgrade 已停用 410）
 *   GET  /plugins/market/:id/reviews    -> { items, rating_avg, rating_count, can_review, my_review }
 *   POST /plugins/market/:id/reviews    { rating, content }（限已安装，后端校验）
 *   POST /plugins/market/:id/report     { reason_type: 'report'|'copyright', detail, proof_ref? }
 *   GET  /plugins/market/my/reports     -> { items: PluginReportItem[] }
 *   GET  /plugins/market/library/mine   -> { items: PluginOwnedItem[] }
 *        兜底：已接入插件 grant_source + 目录 upgradable 派生
 *   GET  /plugins/author/mine           -> { items: PluginAuthorPlugin[] }
 *   POST /plugins/author/script         { manifest, script: { language, code, entry } }
 *   PUT  /plugins/author/script/:id     { manifest, script }
 *   POST /plugins/author/script/:id/debug { input } -> { ok, logs: string[], result?, message? }
 *   POST /plugins/:id/submit-review     { pricing, changelog } -> { ok, review_status }
 *   GET  /plugins/author/earnings       -> PluginAuthorEarnings
 *   GET  /plugins/author/complaints     -> { items }（针对我插件的投诉与我的申诉状态）
 *   POST /plugins/market/complaints/:id/appeal { detail, proof_ref? }
 */
import { notify } from '~/composables/useSession';
import { derivePriceTypes } from '~/components/plugin-core/model';
import type {
  PluginAuthorEarnings,
  PluginAuthorPlugin,
  PluginMarketProduct,
  PluginMarketReview,
  PluginMarketSort,
  PluginOwnedItem,
  PluginPriceType,
  PluginReportItem,
} from '~/types/plugin';

const encodeId = (id: string) => encodeURIComponent(id);
const isNotReady = (e: any) => [404, 410, 501].includes(e?.status ?? e?.statusCode);
const errText = (e: any, fallback: string) =>
  isNotReady(e)
    ? `${fallback}：市场接口尚未就绪（联调点），没有假装成功。`
    : (e?.data?.error?.message ?? e?.data?.message ?? e?.message ?? fallback);

export interface MarketQuery {
  q?: string;
  category?: string;
  price_type?: 'all' | PluginPriceType;
  sort?: PluginMarketSort;
}

export const usePluginMarket = () => {
  const api = useApi();
  const center = usePluginCenter();

  const products = useState<PluginMarketProduct[]>('plugin-market-products', () => []);
  const paidEnabled = useState<boolean | null>('plugin-market-paid-enabled', () => null);
  const loading = useState<boolean>('plugin-market-loading', () => false);
  const loaded = useState<boolean>('plugin-market-loaded', () => false);
  const error = useState<string>('plugin-market-error', () => '');
  /** true=走了旧 registry 目录兜底（统计/评价等 P2 字段后端未给，界面明示） */
  const fallback = useState<boolean>('plugin-market-fallback', () => false);

  /** 目录条目 -> 商品（兜底派生：统计缺失为 null，不假零；已装/已购从已接入插件派生） */
  const toProduct = (raw: any): PluginMarketProduct => {
    const plugin: any = center.plugins.value.find((p) => p.id === raw.id) ?? null;
    const pricing = raw.pricing ?? plugin?.pricing;
    return {
      ...raw,
      summary: raw.summary ?? (raw.description ? String(raw.description).split(/[。\n]/)[0] : ''),
      author_name: raw.author_name ?? raw.author ?? raw.provider,
      install_count: raw.install_count ?? null,
      rating_avg: raw.rating_avg ?? null,
      rating_count: raw.rating_count ?? null,
      price_types: derivePriceTypes(raw.price_types ?? plugin?.price_types, pricing),
      pricing,
      installed: raw.installed ?? !!plugin,
      installed_version: raw.installed_version ?? raw.installedVersion ?? plugin?.version ?? null,
      owned: raw.owned ?? !!plugin?.grant_source,
      grant_source: raw.grant_source ?? plugin?.grant_source ?? null,
      upgradable: raw.upgradable ?? false,
      latest_version: raw.latest_version ?? raw.version ?? null,
      reviewed: raw.reviewed ?? !!(raw.builtin ?? plugin?.builtin),
      trust_label:
        raw.trust_label ??
        ((raw.reviewed ?? raw.builtin)
          ? derivePriceTypes(raw.price_types, pricing).includes('points')
            ? '已审核 · 付费'
            : '已审核'
          : undefined),
    };
  };

  const loadProducts = async (query: MarketQuery = {}, force = false) => {
    if (!force && loaded.value && !query.q && !query.category) return products.value;
    if (!products.value.length) loading.value = true;
    error.value = '';
    try {
      const params = new URLSearchParams();
      if (query.q?.trim()) params.set('q', query.q.trim());
      if (query.category && query.category !== 'all') params.set('category', query.category);
      if (query.price_type && query.price_type !== 'all') params.set('price_type', query.price_type);
      if (query.sort) params.set('sort', query.sort);
      const qs = params.toString();
      const data = await api.get<{ items: any[]; paid_enabled?: boolean }>(
        `/plugins/market${qs ? `?${qs}` : ''}`,
      );
      products.value = (data?.items ?? []).map(toProduct);
      if (typeof data?.paid_enabled === 'boolean') paidEnabled.value = data.paid_enabled;
      fallback.value = false;
    } catch (e: any) {
      if (!isNotReady(e)) {
        error.value = errText(e, '插件市场加载失败');
        return products.value; // 失败保留旧目录，不闪空
      }
      // P2 市场接口未上线：用现有 registry 目录兜底，页面可先行验收
      try {
        await Promise.all([center.refresh(), center.loadMarket(force, query.q ?? '')]);
        products.value = center.market.value
          .filter((m: any) => m.type !== 'skill')
          .map(toProduct);
        fallback.value = true;
      } catch {
        error.value = '插件市场加载失败';
      }
    } finally {
      loading.value = false;
      loaded.value = true;
    }
    return products.value;
  };

  const loadProduct = async (id: string): Promise<PluginMarketProduct | null> => {
    try {
      const data = await api.get<{ product: any; paid_enabled?: boolean }>(
        `/plugins/market/${encodeId(id)}`,
      );
      if (typeof data?.paid_enabled === 'boolean') paidEnabled.value = data.paid_enabled;
      if (data?.product) {
        const p = toProduct(data.product);
        products.value = products.value.some((x) => x.id === p.id)
          ? products.value.map((x) => (x.id === p.id ? p : x))
          : [...products.value, p];
        return p;
      }
      return null;
    } catch (e: any) {
      if (!isNotReady(e)) {
        error.value = errText(e, '商品详情加载失败');
        return products.value.find((x) => x.id === id) ?? null;
      }
      await loadProducts();
      await center.refresh();
      const hit = products.value.find((x) => x.id === id);
      if (hit) return toProduct(hit);
      const plugin: any = center.plugins.value.find((p) => p.id === id);
      return plugin ? toProduct({ ...plugin, installed: true }) : null;
    }
  };

  /** 付费开关：优先市场接口，兜底会员门禁接口（paid_enabled 同源配置） */
  const loadPaidEnabled = async (sampleId?: string): Promise<boolean | null> => {
    if (paidEnabled.value !== null) return paidEnabled.value;
    if (!sampleId && !products.value.length && !center.plugins.value.length) await center.refresh();
    const id = sampleId ?? products.value[0]?.id ?? center.plugins.value[0]?.id;
    if (id) {
      const ctx = await center.loadPricingContext(id);
      if (ctx) paidEnabled.value = ctx.paid_enabled;
    }
    return paidEnabled.value;
  };

  const act = async (label: string, fn: () => Promise<any>) => {
    try {
      const data = await fn();
      return { ok: true as const, data, message: '' };
    } catch (e: any) {
      const message = errText(e, label);
      notify(message);
      return { ok: false as const, data: null, message };
    }
  };

  /** 安装（权限一屏确认后调用）；成功后由页面跳插件中心详情配置 */
  const install = (id: string) =>
    act('安装失败', async () => {
      const data = await api.post(`/plugins/market/${encodeId(id)}/install`, {
        permissions_ack: true,
      });
      await Promise.all([center.refresh(true), loadProducts({}, true)]);
      notify('已安装，去插件中心详情完成授权与配置');
      return data;
    });

  /** 积分买断：不传价格，后端重算；幂等键防重复扣分 */
  const purchase = (id: string) =>
    act('购买失败', async () => {
      const data = await api.post(`/plugins/market/${encodeId(id)}/purchase`, {
        idempotency_key: `plugin-buy-${id}-${Date.now()}`,
      });
      await Promise.all([center.refresh(true), loadProducts({}, true)]);
      notify('购买成功，授权已生效');
      return data;
    });

  const trial = (id: string) =>
    act('试用开通失败', async () => {
      const data = await api.post(`/plugins/market/${encodeId(id)}/trial`, {});
      await Promise.all([center.refresh(true), loadProducts({}, true)]);
      notify('试用已开通，到期停用、配置保留');
      return data;
    });

  /** 更新：新增权限与付费升级都已在确认弹窗明示，用户确认后才调用 */
  const update = (id: string, acceptPaidUpgrade: boolean) =>
    act('更新失败', async () => {
      const data = await api.post(`/plugins/market/${encodeId(id)}/update`, {
        permissions_ack: true,
        accept_paid_upgrade: acceptPaidUpgrade,
      });
      await Promise.all([center.refresh(true), loadProducts({}, true)]);
      notify('已更新到最新版');
      return data;
    });

  const loadReviews = async (id: string) => {
    try {
      const data = await api.get<{
        items: PluginMarketReview[];
        rating_avg?: number | null;
        rating_count?: number | null;
        can_review?: boolean;
        my_review?: PluginMarketReview | null;
      }>(`/plugins/market/${encodeId(id)}/reviews`);
      return {
        items: data?.items ?? [],
        rating_avg: data?.rating_avg ?? null,
        rating_count: data?.rating_count ?? null,
        can_review: !!data?.can_review,
        my_review: data?.my_review ?? null,
        message: '',
      };
    } catch (e: any) {
      return {
        items: [] as PluginMarketReview[],
        rating_avg: null,
        rating_count: null,
        can_review: false,
        my_review: null,
        message: errText(e, '评价读取失败'),
      };
    }
  };

  const submitReview = (id: string, rating: number, content: string) =>
    act('评价提交失败', () =>
      api.post(`/plugins/market/${encodeId(id)}/reviews`, { rating, content }),
    );

  /** 举报 / 侵权投诉常驻入口（§11.4/§12.2） */
  const report = (id: string, reasonType: 'report' | 'copyright', detail: string, proofRef = '') =>
    act('提交失败', async () => {
      const data = await api.post(`/plugins/market/${encodeId(id)}/report`, {
        reason_type: reasonType,
        detail,
        proof_ref: proofRef || undefined,
      });
      notify(reasonType === 'copyright' ? '侵权投诉已提交，处理状态可在插件开发查看' : '举报已提交，我们会核查');
      return data;
    });

  const loadMyReports = async (): Promise<{ items: PluginReportItem[]; message: string }> => {
    try {
      const data = await api.get<{ items: PluginReportItem[] }>('/plugins/market/my/reports');
      return { items: data?.items ?? [], message: '' };
    } catch (e: any) {
      return { items: [], message: errText(e, '投诉记录读取失败') };
    }
  };

  /** 已购库：授权记录为准；接口未就绪时从已接入插件派生并明示 */
  const loadLibrary = async (): Promise<{ items: PluginOwnedItem[]; message: string; derived: boolean }> => {
    try {
      const data = await api.get<{ items: PluginOwnedItem[] }>('/plugins/market/library/mine');
      return { items: data?.items ?? [], message: '', derived: false };
    } catch (e: any) {
      if (!isNotReady(e)) return { items: [], message: errText(e, '已购库读取失败'), derived: false };
      await Promise.all([center.refresh(), center.loadMarket()]);
      const marketById = new Map(center.market.value.map((m: any) => [m.id, m]));
      const items: PluginOwnedItem[] = center.plugins.value
        .filter((p: any) => p.grant_source || p.pricing?.mode === 'per_use')
        .map((p: any) => {
          const m: any = marketById.get(p.id);
          return {
            plugin_id: p.id,
            name: p.name,
            version: p.version,
            latest_version: m?.version ?? p.version,
            grant_source: p.grant_source ?? null,
            installed: true,
            per_use_points: p.pricing?.per_use_points ?? null,
            upgradable: !!m?.upgradable,
            price_types: derivePriceTypes(p.price_types, p.pricing),
            pricing: p.pricing,
          };
        });
      return { items, message: '已购授权接口尚未就绪，以下按已接入插件派生（联调点）。', derived: true };
    }
  };

  /* ── 作者 L2 ── */
  const loadAuthorMine = async (): Promise<{ items: PluginAuthorPlugin[]; message: string }> => {
    try {
      const data = await api.get<{ items: PluginAuthorPlugin[] }>('/plugins/author/mine');
      return { items: data?.items ?? [], message: '' };
    } catch (e: any) {
      if (!isNotReady(e)) return { items: [], message: errText(e, '我的插件读取失败') };
      await center.refresh();
      const items = center.plugins.value
        .filter((p: any) => p.is_custom || p.is_author)
        .map((p: any) => ({
          plugin_id: p.id,
          name: p.name,
          version: p.version,
          runtime_kind: p.runtime_kind ?? (p.entry?.kind === 'script' ? 'script' : 'declarative'),
          review_status: p.review_status ?? 'draft',
          pricing: p.pricing,
          price_types: derivePriceTypes(p.price_types, p.pricing),
          manifest: p.manifest,
          updated_at: p.updated_at,
        }));
      return { items, message: '作者接口尚未就绪，以下按自制插件派生（联调点）。' };
    }
  };

  const saveScript = (id: string | null, manifest: Record<string, any>, script: { language: string; code: string; entry: string }) =>
    act('脚本插件保存失败', async () => {
      const data = id
        ? await api.put(`/plugins/author/script/${encodeId(id)}`, { manifest, script })
        : await api.post('/plugins/author/script', { manifest, script });
      notify('脚本插件已保存，只对你自己可见（自用不审核）');
      return data;
    });

  const debugScript = async (id: string, input: string) => {
    try {
      const data = await api.post<{ ok?: boolean; logs?: string[]; result?: any; message?: string }>(
        `/plugins/author/script/${encodeId(id)}/debug`,
        { input },
      );
      return {
        ok: data?.ok !== false,
        logs: data?.logs ?? [],
        result: data?.result,
        message: data?.message ?? '',
      };
    } catch (e: any) {
      return { ok: false, logs: [] as string[], result: undefined, message: errText(e, '沙箱调试失败') };
    }
  };

  const submitReviewForListing = (id: string, pricing: Record<string, any>, changelog: string) =>
    act('提交上架审核失败', async () => {
      const data = await api.post(`/plugins/${encodeId(id)}/submit-review`, { pricing, changelog });
      notify('已提交上架审核，付费插件走付费专项审核');
      return data;
    });

  const loadEarnings = async (): Promise<PluginAuthorEarnings> => {
    try {
      return await api.get<PluginAuthorEarnings>('/plugins/author/earnings');
    } catch (e: any) {
      return { items: [], member_pool: null, message: errText(e, '作者收益读取失败') };
    }
  };

  const loadAuthorComplaints = async (): Promise<{ items: PluginReportItem[]; message: string }> => {
    try {
      const data = await api.get<{ items: PluginReportItem[] }>('/plugins/author/complaints');
      return { items: data?.items ?? [], message: '' };
    } catch (e: any) {
      return { items: [], message: errText(e, '投诉记录读取失败') };
    }
  };

  const appeal = (complaintId: string, detail: string, proofRef = '') =>
    act('申诉提交失败', async () => {
      const data = await api.post(`/plugins/market/complaints/${encodeId(complaintId)}/appeal`, {
        detail,
        proof_ref: proofRef || undefined,
      });
      notify('申诉已提交，申诉期间收益冻结、处理状态可见');
      return data;
    });

  return {
    products,
    paidEnabled,
    loading,
    loaded,
    error,
    fallback,
    toProduct,
    loadProducts,
    loadProduct,
    loadPaidEnabled,
    install,
    purchase,
    trial,
    update,
    loadReviews,
    submitReview,
    report,
    loadMyReports,
    loadLibrary,
    loadAuthorMine,
    saveScript,
    debugScript,
    submitReviewForListing,
    loadEarnings,
    loadAuthorComplaints,
    appeal,
  };
};
