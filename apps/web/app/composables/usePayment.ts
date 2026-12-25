/**
 * usePayment：发起支付的统一入口（逻辑参考神泉 usePayment：防重复点击、
 * on_before_pay 拦截、成功/失败回调、自动带 openid；字段一律下划线，不学驼峰）。
 *
 * 后端契约：POST /billing/orders/:id/pay { channel, payment_params: { openid } }
 * 返回下划线字段：{ ok, mode, channel, checkout_kind, code_url, redirect_url,
 * status, order_no, amount, expires_at }。金额与渠道形态由后端决定，前端不算价。
 */
export interface PaymentResult {
  ok: boolean;
  mode?: string;
  channel?: string;
  checkout_kind?: string;
  checkout_label?: string;
  code_url?: string | null;
  redirect_url?: string | null;
  status?: string;
  order_no?: string;
  amount?: number;
  expires_at?: string | null;
}

export interface InitiatePaymentParams {
  order_id: string;
  channel: string;
  payment_params?: { openid?: string };
}

export interface UsePaymentOptions {
  on_before_pay?: () => Promise<boolean | void> | boolean | void;
  on_success?: (result: PaymentResult) => void;
  on_error?: (error: any) => void;
}

export function usePayment(options?: UsePaymentOptions) {
  const api = useApi();
  const is_paying = ref(false);

  async function initiate_payment(params: InitiatePaymentParams): Promise<PaymentResult | false> {
    if (is_paying.value) return false;
    if (options?.on_before_pay) {
      const can_proceed = await options.on_before_pay();
      if (can_proceed === false) return false;
    }
    is_paying.value = true;
    try {
      const result = await api.post<PaymentResult>(`/billing/orders/${params.order_id}/pay`, {
        channel: params.channel,
        payment_params: { openid: params.payment_params?.openid ?? '' },
      });
      options?.on_success?.(result);
      return result;
    } catch (error) {
      options?.on_error?.(error);
      throw error;
    } finally {
      is_paying.value = false;
    }
  }

  return { initiate_payment, is_paying };
}
