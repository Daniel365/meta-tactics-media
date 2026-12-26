<template>
  <Button :variant="variant" :size="size" :disabled="disabled || busy" :class="$attrs.class" @click="onClick">
    <slot>{{ busy ? '打开中…' : label }}</slot>
  </Button>
</template>

<script setup lang="ts">
import type { CashierIntent, CashierResult } from '@meta/payment-client';

/**
 * 支付入口按钮（契约 1.2 薄组件）：只传 intent 打开统一收银台。
 * 按钮文案只写业务动作（如「立即开通会员」「继续支付」），
 * 不展示金额/积分——金额在收银台由后端报价展示。
 */
defineOptions({ inheritAttrs: false });
const props = withDefaults(
  defineProps<{
    intent: CashierIntent;
    label?: string;
    variant?: 'default' | 'primary' | 'secondary' | 'ghost' | 'outline' | 'dark' | 'destructive' | 'link';
    size?: 'default' | 'sm' | 'lg' | 'icon';
    disabled?: boolean;
  }>(),
  { label: '立即购买', variant: 'primary', size: 'default', disabled: false },
);
const emit = defineEmits<{
  paid: [CashierResult];
  result: [CashierResult];
}>();

const busy = ref(false);
const onClick = async () => {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await openCashier(props.intent, {
      on_paid: (r) => emit('paid', r),
    });
    emit('result', result);
  } finally {
    busy.value = false;
  }
};
</script>
