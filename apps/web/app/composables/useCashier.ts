import {
  CONTRACT_VERSION,
  RECOVERY_STORAGE_KEY,
  parseCashierError,
  parseRecovery,
  serializeRecovery,
  type CashierAdapter,
  type CashierIntent,
  type CashierResult,
} from '@meta/payment-client';

/**
 * 元弈梦媒收银台适配器 + 全局单例入口（契约 1.2）。
 * 业务页只传 intent（product_sku / resume_order + entry_token），
 * 不传金额、不传 entry_source；定价与来源派生全在后端。
 */

export interface CashierHostState {
  open: boolean;
  intent: CashierIntent | null;
  seq: number;
}

export const useCashierHostState = () =>
  useState<CashierHostState>('cashier-host', () => ({
    open: false,
    intent: null,
    seq: 0,
  }));

let pendingResolve: ((result: CashierResult) => void) | null = null;
let pendingPromise: Promise<CashierResult> | null = null;
let pendingOnPaid: ((result: CashierResult) => void | Promise<void>) | null = null;

export const cashierAdapter = (): CashierAdapter => {
  const api = useApi();
  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw parseCashierError(e);
    }
  };
  return {
    quote: (intent, idempotency_key) =>
      call(() =>
        api.post('/billing/checkout/quote', {
          contract_version: CONTRACT_VERSION,
          intent,
          idempotency_key,
        }),
      ),
    confirm: (params) =>
      call(() =>
        api.post('/billing/checkout/confirm', {
          contract_version: CONTRACT_VERSION,
          ...params,
        }),
      ),
    get_order: (biz_order_no) =>
      call(() =>
        api.get(`/billing/checkout/orders/${encodeURIComponent(biz_order_no)}`),
      ),
    close_order: (biz_order_no, idempotency_key) =>
      call(() =>
        api.post(
          `/billing/checkout/orders/${encodeURIComponent(biz_order_no)}/close`,
          { contract_version: CONTRACT_VERSION, idempotency_key },
        ),
      ),
    mock_confirm: (biz_order_no, mock_confirm_token, idempotency_key) =>
      call(() =>
        api.post(
          `/billing/checkout/orders/${encodeURIComponent(biz_order_no)}/mock-confirm`,
          {
            contract_version: CONTRACT_VERSION,
            mock_confirm_token,
            idempotency_key,
          },
        ),
      ),
    ensure_login: async () => {
      const ok = await isAuthenticated();
      if (!ok) await navigateTo('/login');
      return ok;
    },
  };
};

/** 打开全局收银台（单例：已打开时复用同一 Promise，不叠弹窗） */
export const openCashier = async (
  intent: CashierIntent,
  opts: { on_paid?: (result: CashierResult) => void | Promise<void> } = {},
): Promise<CashierResult> => {
  const state = useCashierHostState();
  if (state.value.open && pendingPromise) return pendingPromise;
  const adapter = cashierAdapter();
  if (!(await adapter.ensure_login())) return { status: 'cancelled' };
  pendingOnPaid = opts.on_paid ?? null;
  pendingPromise = new Promise<CashierResult>((resolve) => {
    pendingResolve = resolve;
  });
  state.value = { open: true, intent, seq: state.value.seq + 1 };
  return pendingPromise;
};

/** CashierHost 在弹窗终态调用：resolve 并关闭 */
export const settleCashier = async (result: CashierResult) => {
  const state = useCashierHostState();
  state.value = { ...state.value, open: false, intent: null };
  const resolve = pendingResolve;
  const onPaid = pendingOnPaid;
  pendingResolve = null;
  pendingPromise = null;
  pendingOnPaid = null;
  if (result.status === 'paid') {
    clearCashierRecovery();
    if (result.channel) {
      try {
        localStorage.setItem('meta_cashier_last_channel', result.channel);
      } catch {
        /* 隐私模式忽略 */
      }
    }
    await onPaid?.(result);
  }
  resolve?.(result);
};

export const lastSuccessChannel = (): string | null => {
  try {
    return localStorage.getItem('meta_cashier_last_channel');
  } catch {
    return null;
  }
};

/** 恢复定位只存 sessionStorage：biz_order_no/app_code/intent_type/时间 */
export const saveCashierRecovery = (biz_order_no: string, intent_type: CashierIntent['intent_type']) => {
  try {
    sessionStorage.setItem(
      RECOVERY_STORAGE_KEY,
      serializeRecovery({
        biz_order_no,
        app_code: 'metadream',
        intent_type,
        saved_at: new Date().toISOString(),
      }),
    );
  } catch {
    /* 忽略 */
  }
};

export const readCashierRecovery = () => {
  try {
    return parseRecovery(sessionStorage.getItem(RECOVERY_STORAGE_KEY));
  } catch {
    return null;
  }
};

export const clearCashierRecovery = () => {
  try {
    sessionStorage.removeItem(RECOVERY_STORAGE_KEY);
  } catch {
    /* 忽略 */
  }
};
