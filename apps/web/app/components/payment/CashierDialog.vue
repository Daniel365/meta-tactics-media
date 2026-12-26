<template>
  <Dialog
    :model-value="true"
    title="收银台"
    class="sm:max-w-[420px]"
    @update:model-value="(v: boolean) => !v && closeDialog()"
  >
    <div class="grid gap-3.5 text-[14px]">
      <!-- 报价中 -->
      <p v-if="machine.state === 'quoting'" class="py-6 text-center text-[13px] text-muted">
        正在确认金额…
      </p>

      <!-- 报价错误 -->
      <template v-else-if="machine.state === 'error'">
        <p class="rounded-[10px] bg-selected/60 px-3 py-2.5 text-[13px] leading-relaxed">
          {{ machine.error_message || '报价失败，请稍后重试' }}
        </p>
      </template>

      <!-- 已拥有 -->
      <template v-else-if="quote?.already_owned && machine.state === 'ready'">
        <p class="rounded-[10px] bg-selected/60 px-3 py-2.5 text-[13px] leading-relaxed">
          你已拥有「{{ quote.subject }}」，无需重复购买。
        </p>
      </template>

      <!-- 选渠道 -->
      <template v-else-if="machine.state === 'ready' || machine.state === 'creating'">
        <div class="grid gap-1">
          <div class="flex items-baseline justify-between gap-3">
            <span class="font-semibold">{{ quote?.subject }}</span>
            <span class="font-serif text-[20px] font-bold tabular-nums">{{ formatFen(quote?.amount_fen ?? 0) }}</span>
          </div>
          <p v-if="quote?.description" class="text-[12.5px] leading-relaxed text-muted">{{ quote.description }}</p>
          <div v-if="quote && quote.lines.length > 1" class="grid gap-1 border-t border-border pt-2">
            <div v-for="line in quote.lines" :key="line.label" class="flex justify-between text-[12.5px]">
              <span class="text-muted">{{ line.label }}</span>
              <span class="tabular-nums">{{ formatFen(line.amount_fen) }}</span>
            </div>
          </div>
        </div>

        <div
          v-if="quote?.pending_order"
          class="grid gap-2 rounded-[10px] border border-accent/40 bg-selected/50 px-3 py-2.5 text-[12.5px] leading-relaxed"
        >
          <p>你有一笔待支付订单（{{ quote.pending_order.subject }}），请先继续支付，避免重复下单。</p>
          <Button size="sm" variant="primary" class="w-fit" @click="resumePending">继续支付该订单</Button>
        </div>

        <div class="grid gap-1.5">
          <span class="text-[12.5px] text-muted">支付方式</span>
          <button
            v-for="ch in quote?.channels ?? []"
            :key="ch.channel"
            type="button"
            :disabled="!ch.available || machine.state === 'creating'"
            class="flex items-center gap-2 rounded-[10px] border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55"
            :class="selectedChannel === ch.channel && ch.available ? 'border-accent bg-selected/50' : 'border-border'"
            @click="selectChannel(ch.channel)"
          >
            <span class="font-semibold">{{ ch.label }}</span>
            <span class="text-[12px] text-muted">{{ ch.checkout_label }}</span>
            <span v-if="ch.channel === 'mock'" class="text-[12px] text-accent">开发模拟，不产生真实扣款</span>
            <span v-if="!ch.available" class="ml-auto text-right text-[11.5px] leading-snug text-muted">
              {{ ch.unavailable_reason }}
            </span>
          </button>
          <p v-if="quote && !quote.channels.some((c) => c.available)" class="text-[12.5px] text-muted">
            当前没有可用的支付方式，请稍后再试或联系管理员。
          </p>
        </div>
        <p v-if="machine.error_message" class="text-[12.5px] leading-relaxed text-danger" role="alert">
          {{ machine.error_message }}
        </p>
      </template>

      <!-- 等待支付 -->
      <template v-else-if="machine.state === 'awaiting_payment' || machine.state === 'checking' || machine.state === 'unknown'">
        <div class="flex items-baseline justify-between gap-3">
          <span class="font-semibold">{{ confirm?.subject ?? quote?.subject }}</span>
          <span class="font-serif text-[20px] font-bold tabular-nums">{{ formatFen(confirm?.amount_fen ?? quote?.amount_fen ?? 0) }}</span>
        </div>
        <p class="font-mono text-[11.5px] text-muted">订单号 {{ confirm?.biz_order_no }}</p>

        <template v-if="presentation === 'qr_code'">
          <div class="grid place-items-center rounded-[10px] border border-border px-3 py-4">
            <QrCode
              v-if="codeUrl"
              :text="codeUrl"
              :size="200"
              :label="confirm?.channel === 'alipay' ? '请用支付宝扫一扫付款' : '请用微信扫一扫付款'"
            />
            <span v-else class="text-[12.5px] text-muted">付款码生成中，请稍候…</span>
          </div>
        </template>
        <template v-else-if="presentation === 'redirect'">
          <p class="rounded-[10px] bg-selected/60 px-3 py-2.5 text-[12.5px] leading-relaxed text-muted">
            已在新窗口打开支付页面，请在新窗口完成付款；若未打开，请点击下方按钮重新打开。
          </p>
          <Button variant="outline" size="sm" class="w-fit" @click="openRedirect">重新打开支付页面</Button>
        </template>
        <template v-else-if="presentation === 'mock'">
          <p class="rounded-[10px] border border-accent/40 bg-selected/50 px-3 py-2.5 text-[12.5px] leading-relaxed">
            模拟支付（开发模拟）：点击下方按钮即模拟付款成功、权益真开通，不产生真实扣款。
          </p>
        </template>

        <p v-if="machine.state === 'unknown'" class="text-[12.5px] leading-relaxed text-danger" role="alert">
          支付结果确认中，请勿重复支付；可点击「我已支付」再次查询，或稍后在订单页查看。
        </p>
        <p v-else-if="syncError" class="text-[12.5px] leading-relaxed text-muted">{{ syncError }}</p>
        <p v-else class="text-[12.5px] leading-relaxed text-muted">
          {{ machine.state === 'checking' ? '正在确认支付结果…' : '等待支付确认，关闭弹窗不会取消订单，可在订单页继续支付。' }}
        </p>
        <p v-if="machine.error_message && machine.state !== 'unknown'" class="text-[12.5px] text-danger" role="alert">
          {{ machine.error_message }}
        </p>
      </template>

      <!-- 已过期 -->
      <template v-else-if="machine.state === 'expired'">
        <p class="rounded-[10px] bg-selected/60 px-3 py-2.5 text-[13px] leading-relaxed">
          订单已过期，未扣款。可以重新下单购买。
        </p>
      </template>

      <!-- 已支付 -->
      <template v-else-if="machine.state === 'paid'">
        <p class="py-4 text-center text-[14px] font-semibold">支付成功，权益已到账</p>
      </template>
    </div>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2">
        <template v-if="machine.state === 'ready' || machine.state === 'creating'">
          <Button variant="outline" :disabled="machine.state === 'creating'" @click="closeDialog">取消</Button>
          <Button
            variant="primary"
            :disabled="!selectedChannel || machine.state === 'creating' || !!quote?.pending_order"
            @click="doConfirm"
          >
            {{ machine.state === 'creating' ? '下单中…' : '确认支付' }}
          </Button>
        </template>
        <template v-else-if="machine.state === 'awaiting_payment' || machine.state === 'checking' || machine.state === 'unknown'">
          <Button variant="ghost" :disabled="closing" @click="cancelOrder">取消订单</Button>
          <Button variant="outline" @click="closeDialog">关闭</Button>
          <Button v-if="presentation === 'mock'" variant="primary" :disabled="mockConfirming" @click="doMockConfirm">
            {{ mockConfirming ? '确认中…' : '确认模拟支付' }}
          </Button>
          <Button v-else variant="primary" :disabled="checking" @click="checkOrder(true)">
            {{ checking ? '查询中…' : '我已支付' }}
          </Button>
        </template>
        <template v-else-if="machine.state === 'error'">
          <Button variant="outline" @click="closeDialog">关闭</Button>
          <Button variant="primary" @click="loadQuote(currentIntent)">重新报价</Button>
        </template>
        <template v-else-if="machine.state === 'expired'">
          <Button variant="outline" @click="closeDialog">关闭</Button>
          <Button v-if="props.intent.intent_type === 'product_sku'" variant="primary" @click="loadQuote(props.intent)">
            重新下单
          </Button>
        </template>
        <template v-else>
          <Button variant="outline" @click="closeDialog">关闭</Button>
        </template>
      </div>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import {
  createIdempotencyKey,
  formatFen,
  initialCashierMachine,
  isAllowedRedirectUrl,
  parseCashierError,
  pickDefaultChannel,
  pollIntervalMs,
  transition,
  type CashierIntent,
  type CashierMachine,
  type CashierResult,
  type Channel,
} from '@meta/payment-client';
import { useRealtimeStore } from '~/stores/realtime';

/**
 * 统一收银台弹窗（宿主薄组件）：状态机/契约来自 @meta/payment-client，
 * 本组件只做梦媒 UI 呈现与轮询/socket 查单；paid 只认后端 get_order。
 */
const props = defineProps<{ intent: CashierIntent }>();
const emit = defineEmits<{ done: [CashierResult] }>();

const adapter = cashierAdapter();
const machine = ref<CashierMachine>({ ...initialCashierMachine });
const currentIntent = ref<CashierIntent>(props.intent);
const selectedChannel = ref<Channel | null>(null);
const checking = ref(false);
const closing = ref(false);
const mockConfirming = ref(false);
const syncError = ref<string | null>(null);

let quoteKey = createIdempotencyKey('quote');
let confirmKey = createIdempotencyKey('confirm');
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollStartedAt = 0;
let offEvents: Array<() => void> = [];
let finished = false;

const quote = computed(() => machine.value.quote);
const confirm = computed(() => machine.value.confirm);
const presentation = computed(
  () => machine.value.order?.presentation ?? confirm.value?.presentation ?? null,
);
const payParams = computed<any>(
  () => machine.value.order?.pay_params ?? confirm.value?.pay_params ?? null,
);
const codeUrl = computed(() => payParams.value?.code_url ?? '');
const bizOrderNo = computed(
  () => machine.value.order?.biz_order_no ?? confirm.value?.biz_order_no ?? '',
);

const dispatch = (event: Parameters<typeof transition>[1]) => {
  machine.value = transition(machine.value, event);
  if (machine.value.result && !finished) {
    // paid/expired/unknown 终态：稍作停留展示后 resolve
    const result = machine.value.result;
    if (result.status === 'paid') {
      finished = true;
      stopPolling();
      setTimeout(() => emit('done', result), 600);
    }
  }
};

const loadQuote = async (intent: CashierIntent) => {
  currentIntent.value = intent;
  quoteKey = createIdempotencyKey('quote');
  confirmKey = createIdempotencyKey('confirm');
  machine.value = { ...initialCashierMachine, state: 'quoting' };
  try {
    const q = await adapter.quote(intent, quoteKey);
    dispatch({ type: 'quote_ok', quote: q });
    selectedChannel.value = pickDefaultChannel(q.channels, lastSuccessChannel());
  } catch (e) {
    const err = parseCashierError(e);
    if (err.code === 'AUTH_REQUIRED') {
      await navigateTo('/login');
      emit('done', { status: 'cancelled' });
      return;
    }
    dispatch({ type: 'quote_error', message: err.message });
  }
};

const selectChannel = (channel: Channel) => {
  if (selectedChannel.value !== channel) {
    selectedChannel.value = channel;
    confirmKey = createIdempotencyKey('confirm');
  }
};

const resumePending = () => {
  const pending = quote.value?.pending_order;
  if (!pending) return;
  void loadQuote({ intent_type: 'resume_order', biz_order_no: pending.biz_order_no });
};

const doConfirm = async () => {
  if (!quote.value || !selectedChannel.value) return;
  dispatch({ type: 'confirm_start' });
  try {
    const params = quote.value.resume_order
      ? { biz_order_no: quote.value.resume_order.biz_order_no }
      : { quote_id: quote.value.quote_id };
    const result = await adapter.confirm({
      ...params,
      channel: selectedChannel.value,
      idempotency_key: confirmKey,
    });
    dispatch({ type: 'confirm_ok', confirm: result });
    saveCashierRecovery(result.biz_order_no, result.intent_type);
    if (result.presentation === 'redirect') openRedirect();
    if (result.status === 'paid') void checkOrder(false);
    else startPolling();
  } catch (e) {
    const err = parseCashierError(e);
    if (err.code === 'QUOTE_EXPIRED') {
      dispatch({ type: 'quote_error', message: '报价已过期，请重新确认金额' });
      return;
    }
    if (err.code === 'PENDING_ORDER_EXISTS') {
      const pending = (err.details as any)?.pending_order;
      if (pending?.biz_order_no) {
        void loadQuote({ intent_type: 'resume_order', biz_order_no: pending.biz_order_no });
        return;
      }
    }
    dispatch({ type: 'confirm_error', message: err.message });
  }
};

const openRedirect = () => {
  const url = payParams.value?.redirect_url;
  if (!url) return;
  if (!isAllowedRedirectUrl(url)) {
    notify('支付链接校验失败，已阻止跳转，请联系管理员');
    return;
  }
  if (!window.open(url, '_blank', 'noopener')) {
    notify('支付页面被浏览器拦截，请允许弹窗后点击「重新打开支付页面」');
  }
};

const doMockConfirm = async () => {
  const token = payParams.value?.mock_confirm_token;
  if (!bizOrderNo.value || !token || mockConfirming.value) return;
  mockConfirming.value = true;
  try {
    const order = await adapter.mock_confirm!(
      bizOrderNo.value,
      token,
      createIdempotencyKey('mock_confirm'),
    );
    dispatch({ type: 'order', order });
  } catch (e) {
    notify(parseCashierError(e).message);
    void checkOrder(false);
  } finally {
    mockConfirming.value = false;
  }
};

const checkOrder = async (manual = false) => {
  if (!bizOrderNo.value || checking.value) return;
  checking.value = true;
  try {
    const order = await adapter.get_order(bizOrderNo.value);
    syncError.value = order.channel_sync_error;
    dispatch({ type: 'order', order });
    if (manual && order.status === 'pending') {
      notify('暂未查到支付结果，请完成支付后稍候再试');
    }
  } catch (e) {
    const err = parseCashierError(e);
    if (manual) notify(err.message);
    // 轮询瞬时失败不进 unknown 刷屏；连续失败由轮询超时兜底提示
  } finally {
    checking.value = false;
  }
};

const startPolling = () => {
  stopPolling();
  pollStartedAt = Date.now();
  const tick = () => {
    if (document.visibilityState === 'visible') void checkOrder(false);
    pollTimer = setTimeout(tick, pollIntervalMs(Date.now() - pollStartedAt));
  };
  pollTimer = setTimeout(tick, pollIntervalMs(0));
  const realtime = useRealtimeStore();
  offEvents = [
    realtime.on('payment.order_updated', (p: any) => {
      if (p?.biz_order_no === bizOrderNo.value) void checkOrder(false);
    }),
    realtime.on('order:updated', (p: any) => {
      if (p?.orderNo === bizOrderNo.value) void checkOrder(false);
    }),
  ];
};

const stopPolling = () => {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  offEvents.forEach((off) => off());
  offEvents = [];
};

const onVisibility = () => {
  if (document.visibilityState === 'visible' && bizOrderNo.value) {
    void checkOrder(false);
  }
};

/** 关弹窗不关单：ready 零残留，awaiting 订单保留可继续支付 */
const closeDialog = () => {
  stopPolling();
  dispatch({ type: 'close_dialog' });
  const result = machine.value.result ?? { status: 'cancelled' as const };
  if (result.status === 'cancelled' && result.biz_order_no) {
    notify('订单已保留，可在「我的订单」继续支付');
  }
  emit('done', result);
};

/** 显式取消才关单 */
const cancelOrder = async () => {
  if (!bizOrderNo.value || closing.value) return;
  closing.value = true;
  try {
    await adapter.close_order(bizOrderNo.value, createIdempotencyKey('close'));
    stopPolling();
    clearCashierRecovery();
    dispatch({ type: 'order_closed' });
    notify('订单已取消');
    emit('done', machine.value.result ?? { status: 'cancelled' as const });
  } catch (e) {
    const err = parseCashierError(e);
    if (err.code === 'ORDER_ALREADY_PAID') {
      void checkOrder(false);
    } else {
      notify(err.message);
    }
  } finally {
    closing.value = false;
  }
};

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility);
  void loadQuote(props.intent);
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility);
  stopPolling();
});
</script>
