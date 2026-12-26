/**
 * 收银台前端状态机（契约 §5.3）。
 * paid 只由后端查单/验签事件确认；关弹窗不关单；
 * unknown 明示请勿重复支付；error 明确失败后换新幂等键才可重新下单。
 */
import type {
  BizOrderStatus,
  CashierResult,
  ConfirmResponse,
  FulfillmentStatus,
  OrderResponse,
  QuoteResponse,
} from './contract';
import { normalizeOrderStatus } from './contract';

export type CashierState =
  | 'idle'
  | 'quoting'
  | 'ready'
  | 'creating'
  | 'awaiting_payment'
  | 'checking'
  | 'paid'
  | 'expired'
  | 'unknown'
  | 'error'
  | 'closed';

export type CashierEvent =
  | { type: 'open' }
  | { type: 'quote_ok'; quote: QuoteResponse }
  | { type: 'quote_error'; message: string }
  | { type: 'confirm_start' }
  | { type: 'confirm_ok'; confirm: ConfirmResponse }
  | { type: 'confirm_error'; message: string }
  | { type: 'check_start' }
  | { type: 'order'; order: OrderResponse }
  | { type: 'check_error'; message: string }
  | { type: 'close_dialog' }
  | { type: 'order_closed' }
  | { type: 'reset' };

export interface CashierMachine {
  state: CashierState;
  quote: QuoteResponse | null;
  confirm: ConfirmResponse | null;
  order: OrderResponse | null;
  error_message: string | null;
  /** 关弹窗/终态时 resolve 的结果；null 表示收银台仍打开 */
  result: CashierResult | null;
}

export const initialCashierMachine: CashierMachine = {
  state: 'idle',
  quote: null,
  confirm: null,
  order: null,
  error_message: null,
  result: null,
};

function resultFromOrder(
  status: CashierResult['status'],
  order: OrderResponse | null,
  confirm: ConfirmResponse | null,
): CashierResult {
  return {
    status,
    biz_order_no: order?.biz_order_no ?? confirm?.biz_order_no,
    payment_no: order?.payment_no ?? confirm?.payment_no ?? null,
    intent_type: order?.intent_type ?? confirm?.intent_type,
    entry_source: order?.entry_source ?? confirm?.entry_source,
    acquisition_source: order?.acquisition_source,
    channel: order?.channel ?? confirm?.channel ?? null,
    amount_fen: order?.amount_fen ?? confirm?.amount_fen,
  };
}

/** 订单状态 → 收银台状态；paid 须履约完成才算成功 resolve */
export function stateFromOrder(
  status: BizOrderStatus | 'unknown',
  fulfillment_status: FulfillmentStatus,
): CashierState {
  switch (status) {
    case 'paid':
      return fulfillment_status === 'fulfilled' ? 'paid' : 'checking';
    case 'expired':
      return 'expired';
    case 'closed':
      return 'closed';
    case 'pending':
      return 'awaiting_payment';
    case 'refunding':
    case 'refunded':
    case 'partially_refunded':
      return 'closed';
    default:
      return 'unknown';
  }
}

export function transition(
  machine: CashierMachine,
  event: CashierEvent,
): CashierMachine {
  switch (event.type) {
    case 'reset':
      return { ...initialCashierMachine };
    case 'open':
      // 全局单例：已打开时重复 open 不叠弹窗，保持现状态
      if (machine.state !== 'idle' && machine.state !== 'closed') return machine;
      return { ...initialCashierMachine, state: 'quoting' };
    case 'quote_ok':
      if (machine.state !== 'quoting' && machine.state !== 'error') return machine;
      return {
        ...machine,
        state: 'ready',
        quote: event.quote,
        error_message: null,
        result: null,
      };
    case 'quote_error':
      return { ...machine, state: 'error', error_message: event.message };
    case 'confirm_start':
      if (machine.state !== 'ready' && machine.state !== 'awaiting_payment') {
        return machine;
      }
      return { ...machine, state: 'creating', error_message: null };
    case 'confirm_ok': {
      const next: CashierMachine = {
        ...machine,
        confirm: event.confirm,
        error_message: null,
      };
      if (event.confirm.status === 'paid') {
        return { ...next, state: 'checking' };
      }
      if (event.confirm.status === 'expired') {
        return {
          ...next,
          state: 'expired',
          result: resultFromOrder('expired', null, event.confirm),
        };
      }
      return { ...next, state: 'awaiting_payment' };
    }
    case 'confirm_error':
      // 已建单后渠道失败仍可继续支付：回到 awaiting；未建单回 ready 重选渠道
      return {
        ...machine,
        state: machine.confirm ? 'awaiting_payment' : 'ready',
        error_message: event.message,
      };
    case 'check_start':
      if (machine.state !== 'awaiting_payment' && machine.state !== 'unknown') {
        return machine;
      }
      return { ...machine, state: 'checking' };
    case 'order': {
      const status = normalizeOrderStatus(event.order.status);
      const state = stateFromOrder(status, event.order.fulfillment_status);
      const next: CashierMachine = {
        ...machine,
        order: event.order,
        state,
        error_message:
          status === 'paid' && event.order.fulfillment_status === 'failed'
            ? '支付成功，开通处理异常，请稍后在订单页查看或联系客服，请勿重复付款'
            : machine.error_message,
      };
      if (state === 'paid') {
        next.result = resultFromOrder('paid', event.order, machine.confirm);
      } else if (state === 'expired') {
        next.result = resultFromOrder('expired', event.order, machine.confirm);
      } else if (state === 'unknown') {
        next.result = resultFromOrder('unknown', event.order, machine.confirm);
      }
      return next;
    }
    case 'check_error':
      // 连续查单失败进 unknown，不报支付失败、不引导重复付款
      return {
        ...machine,
        state: 'unknown',
        error_message: event.message,
        result: resultFromOrder('unknown', machine.order, machine.confirm),
      };
    case 'close_dialog': {
      if (machine.state === 'ready' || machine.state === 'quoting') {
        // ready 关闭零残留（quote 不建单）
        return {
          ...initialCashierMachine,
          state: 'closed',
          result: { status: 'cancelled' },
        };
      }
      if (
        machine.state === 'awaiting_payment' ||
        machine.state === 'checking' ||
        machine.state === 'unknown' ||
        machine.state === 'creating'
      ) {
        // awaiting 关闭不关单，订单保留到超时，可继续支付恢复
        return {
          ...machine,
          state: 'closed',
          result: resultFromOrder('cancelled', machine.order, machine.confirm),
        };
      }
      return { ...machine, state: 'closed' };
    }
    case 'order_closed':
      return {
        ...machine,
        state: 'closed',
        result: resultFromOrder('cancelled', machine.order, machine.confirm),
      };
    default:
      return machine;
  }
}
