/**
 * 统一计价层（组合型积分定价 · 前端购物车）。
 *
 * 每个功能只声明计价项，不写结算逻辑；行为差异用 kind 抽象：
 * - fixed     按次固定积分
 * - per_unit  按量（字数/张数/秒数/分钟 × 单价）
 * - percent   百分比加成（对 fixed/per_unit 小计）
 * - coefficient 系数（模型档位 ×2 / 自带 ×0，对小计整体）
 * - discount  会员折扣（负数行，仅展示或抵扣由 displayOnly 决定）
 * - quota     免费额度抵扣（负数行）
 * - free      免费项（入车展示，不计价）
 * 条件项用 visibleWhen 声明（如选数字人才出现真口型、关字幕移除字幕项），
 * dependencies 声明依赖的计价项 id（依赖不可见时本项自动隐藏）。
 *
 * 前端估算 + 后端权威：本地按声明估算即时反馈，防抖调后端 quote 校准；
 * 不一致以后端为准，mismatch 标记供 UI 提示。单价未知（技能定价在后台）
 * 时估算为 null，只展示后端报价，绝不前端写死价格。
 */
export type PricingKind = 'fixed' | 'per_unit' | 'percent' | 'coefficient' | 'discount' | 'quota' | 'free';

export interface PricingItem {
  id: string;
  label: string;
  kind: PricingKind;
  quantity?: number;
  unit?: string;
  /** 已知单价才填；未知留空，估算自动降级为后端报价 */
  unitPrice?: number | null;
  percent?: number;
  coefficient?: number;
  note?: string;
  visibleWhen?: boolean | (() => boolean);
  dependencies?: string[];
  displayOnly?: boolean;
}

export interface CartLine {
  id: string;
  label: string;
  kind: string;
  quantity: number;
  unit: string;
  credits: number | null;
  note?: string;
  displayOnly?: boolean;
}

export interface PricingCartOptions {
  /** 后端 quote 地址（返回 null 时不校准） */
  quoteUrl: () => string | null;
  /** quote 请求体（技能/增值/数量等购物车声明的后端镜像） */
  payload: () => Record<string, any>;
  debounceMs?: number;
}

export function usePricingCart(opts: PricingCartOptions) {
  const api = useApi();
  const registry = reactive(new Map<string, PricingItem>());
  const serverQuote = ref<any>(null);
  const loading = ref(false);
  const error = ref('');

  const register = (item: PricingItem) => { registry.set(item.id, item); schedule(); };
  const unregister = (id: string) => { registry.delete(id); schedule(); };
  /** 声明式同步：页面用 computed 声明整车，状态变化时 sync，增删行自动处理 */
  const sync = (items: PricingItem[]) => {
    const ids = new Set(items.map((i) => i.id));
    for (const id of [...registry.keys()]) if (!ids.has(id)) registry.delete(id);
    for (const i of items) registry.set(i.id, i);
    schedule();
  };

  const visibleItems = computed<PricingItem[]>(() => {
    const all = [...registry.values()];
    const visible = (i: PricingItem, seen = new Set<string>()): boolean => {
      const vw = typeof i.visibleWhen === 'function' ? i.visibleWhen() : i.visibleWhen;
      if (vw === false) return false;
      for (const dep of i.dependencies ?? []) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        const d = registry.get(dep);
        if (!d || !visible(d, seen)) return false;
      }
      return true;
    };
    return all.filter((i) => visible(i));
  });

  /** 本地估算行：任一计价项单价未知则该行 credits=null，总估算降级 */
  const estimateLines = computed<CartLine[]>(() => {
    const items = visibleItems.value;
    const baseSubtotal = items
      .filter((i) => (i.kind === 'fixed' || i.kind === 'per_unit') && !i.displayOnly)
      .reduce((s, i) => s + (i.unitPrice == null ? 0 : i.unitPrice * (i.quantity ?? 1)), 0);
    return items.map((i) => {
      const qty = i.quantity ?? 1;
      let credits: number | null = null;
      if (i.kind === 'free') credits = 0;
      else if (i.kind === 'fixed' || i.kind === 'per_unit') {
        credits = i.unitPrice == null ? null : i.unitPrice * qty;
      } else if (i.kind === 'percent') {
        credits = Math.round(baseSubtotal * (i.percent ?? 0) / 100);
      } else if (i.kind === 'coefficient') {
        credits = Math.round(baseSubtotal * ((i.coefficient ?? 1) - 1));
      } else if (i.kind === 'discount' || i.kind === 'quota') {
        credits = i.unitPrice == null ? null : -Math.abs(i.unitPrice);
      }
      return {
        id: i.id, label: i.label, kind: i.kind, quantity: qty,
        unit: i.unit ?? '次', credits, note: i.note, displayOnly: i.displayOnly,
      };
    });
  });

  const estimateTotal = computed<number | null>(() => {
    const lines = estimateLines.value.filter((l) => !l.displayOnly);
    if (lines.some((l) => l.credits === null)) return null;
    return Math.max(0, lines.reduce((s, l) => s + (l.credits ?? 0), 0));
  });

  /** 展示行：后端 line_items 优先（权威），其次 breakdown 兼容，最后本地估算 */
  const lines = computed<CartLine[]>(() => {
    const q = serverQuote.value;
    if (Array.isArray(q?.line_items) && q.line_items.length) {
      return q.line_items.map((l: any, idx: number) => ({
        id: l.key ?? String(idx), label: l.label, kind: l.type,
        quantity: l.quantity ?? 1, unit: l.unit ?? '',
        credits: l.credits, note: l.note, displayOnly: l.display_only,
      }));
    }
    if (Array.isArray(q?.breakdown) && q.breakdown.length) {
      return q.breakdown.map((l: any, idx: number) => ({
        id: String(idx), label: l.label, kind: 'base', quantity: 1,
        unit: '', credits: l.credits,
      }));
    }
    return estimateLines.value;
  });

  const total = computed<number | null>(() =>
    serverQuote.value?.credits ?? estimateTotal.value);
  const listTotal = computed<number | null>(() =>
    serverQuote.value?.list_credits ?? null);
  const discountCredits = computed(() => serverQuote.value?.discount_credits ?? 0);
  const quotaOffset = computed(() => serverQuote.value?.quota_offset ?? 0);
  /** 单次封顶（后端权威）：capped 时 line_items 含 cap 负数行 */
  const capped = computed(() => !!serverQuote.value?.capped);
  const capCredits = computed(() => serverQuote.value?.cap_credits ?? 0);
  const capOffset = computed(() => serverQuote.value?.cap_offset ?? 0);
  const freeLines = computed(() => lines.value.filter((l) => l.credits === 0));
  const itemCount = computed(() => visibleItems.value.length);
  /** 前端估算与后端权威不一致（以后端为准，UI 可提示价格已校准） */
  const mismatch = computed(() =>
    estimateTotal.value !== null
    && serverQuote.value?.credits != null
    && estimateTotal.value !== serverQuote.value.credits);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  async function refresh() {
    const url = opts.quoteUrl();
    if (!url) return;
    const my = ++seq;
    loading.value = true;
    try {
      const q = await api.post<any>(url, opts.payload());
      if (my === seq) { serverQuote.value = q; error.value = ''; }
    } catch (e: any) {
      if (my === seq) error.value = e?.message ?? '报价失败';
    } finally {
      if (my === seq) loading.value = false;
    }
  }
  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void refresh(); }, opts.debounceMs ?? 400);
  }
  onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

  return {
    register, unregister, sync, refresh, schedule,
    items: visibleItems, lines, estimateLines, estimateTotal,
    total, listTotal, discountCredits, quotaOffset, capped, capCredits, capOffset, freeLines,
    itemCount, mismatch, serverQuote, loading, error,
  };
}

export type PricingCart = ReturnType<typeof usePricingCart>;
