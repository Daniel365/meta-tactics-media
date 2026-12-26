<template>
  <CashierDialog
    v-if="state.open && state.intent"
    :key="state.seq"
    :intent="state.intent"
    @done="settleCashier"
  />
  <div
    v-else-if="recovery"
    class="fixed bottom-4 left-1/2 z-[110] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-3 rounded-[12px] border border-border bg-popover px-4 py-3 text-[13px] shadow-2xl"
    role="status"
  >
    <p class="min-w-0 flex-1 leading-relaxed">你有一笔未完成的订单，可继续支付。</p>
    <Button size="sm" variant="primary" @click="resumeRecovery">继续支付</Button>
    <Button size="sm" variant="ghost" @click="dismissRecovery">忽略</Button>
  </div>
</template>

<script setup lang="ts">
/**
 * 全局收银台宿主（app.vue 挂载一次）：单例弹窗 + 深链/恢复提示。
 * ?checkout=<biz_order_no> 直接打开继续支付；sessionStorage 恢复只提示不强弹。
 */
const state = useCashierHostState();
const route = useRoute();
const recovery = ref<ReturnType<typeof readCashierRecovery>>(null);

const resumeRecovery = () => {
  const saved = recovery.value;
  recovery.value = null;
  if (saved) {
    void openCashier({ intent_type: 'resume_order', biz_order_no: saved.biz_order_no });
  }
};

const dismissRecovery = () => {
  recovery.value = null;
  clearCashierRecovery();
};

onMounted(() => {
  const checkout = route.query.checkout;
  if (typeof checkout === 'string' && checkout) {
    void openCashier({ intent_type: 'resume_order', biz_order_no: checkout });
    return;
  }
  const saved = readCashierRecovery();
  if (saved && Date.now() - new Date(saved.saved_at).getTime() < 30 * 60_000) {
    recovery.value = saved;
  } else if (saved) {
    clearCashierRecovery();
  }
});
</script>
