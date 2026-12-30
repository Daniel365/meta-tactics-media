<template>
  <Dialog
    :model-value="modelValue"
    class="sm:max-w-lg"
    :title="product ? `${product.name} · ${titleSuffix}` : titleSuffix"
    description="安装前一屏说清：读什么、存哪、谁能看、怎么删。确认后才继续，任何一步都能停下。"
    @update:model-value="(v: boolean) => emit('update:modelValue', v)"
  >
    <div v-if="product" class="grid gap-3" data-install-confirm>
      <p class="flex flex-wrap items-center gap-1.5 text-[13px]">
        <PluginPriceBadges :price-types="product.price_types ?? []" :pricing="product.pricing" />
        <span class="text-muted-foreground">{{ authorLine }}</span>
      </p>

      <dl class="grid gap-2.5 text-[13px] leading-relaxed">
        <div v-for="item in trustItems" :key="item.label" class="grid gap-0.5">
          <dt class="font-medium">{{ item.label }}</dt>
          <dd class="text-muted-foreground">{{ item.text }}</dd>
        </div>
      </dl>

      <div class="grid gap-1.5 rounded-lg border border-border bg-secondary/50 px-3 py-2.5">
        <p class="text-[12px] font-medium text-muted-foreground">
          {{ mode === 'update' ? '本次更新新增权限（逐项确认，不静默扩权）' : '它要的权限（逐项）' }}
        </p>
        <p v-if="!permissions.length" class="text-[12.5px] text-muted-foreground">
          未声明额外权限；超出声明的调用会被服务端拒绝并记违规。
        </p>
        <p v-for="p in permissions" :key="p.key" class="text-[12.5px] leading-relaxed">
          {{ p.label || p.reason || '扩展权限' }}
          <span v-if="p.label && p.reason" class="text-muted-foreground">· {{ p.reason }}</span>
        </p>
        <p v-if="sandboxLine" class="text-[12px] leading-relaxed text-muted-foreground">{{ sandboxLine }}</p>
      </div>

      <!-- 订单摘要：金额只出现在这里与商品卡，按钮只写业务动作 -->
      <div v-if="summaryLines.length" class="grid gap-1 rounded-lg border border-border px-3 py-2.5 text-[12.5px] leading-relaxed">
        <p class="font-medium">订单摘要</p>
        <p v-for="line in summaryLines" :key="line" class="text-muted-foreground">{{ line }}</p>
        <p class="text-muted-foreground">价格以后端报价为准，前端不传价格；购买是使用授权，不含源码与转售权。</p>
      </div>

      <p
        v-if="paidBlocked"
        class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-400"
        data-paid-disabled
      >
        付费生态尚未开启：现在不能积分购买，也不假装可买。已买断授权继续有效；会员/免费/试用通道不受影响。
      </p>
      <p v-if="error" class="text-[12.5px] text-destructive">{{ error }}</p>
    </div>
    <template #footer>
      <Button size="sm" variant="ghost" :disabled="busy" @click="emit('update:modelValue', false)">再想想</Button>
      <Button size="sm" variant="primary" :disabled="busy || paidBlocked" @click="emit('confirm')">
        {{ busy ? '处理中…' : confirmLabel }}
      </Button>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
/**
 * plugin-core 规范层：安装/购买/试用/更新前确认一屏（§11.6 信任四问+权限逐项）。
 * 市场不放配置控件：确认成功后由宿主跳插件中心详情授权配置。
 */
import type { PluginMarketProduct, PluginPermissionDecl } from '~/types/plugin';

export type PluginConfirmMode = 'install' | 'purchase' | 'trial' | 'update';

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    product: PluginMarketProduct | null;
    mode?: PluginConfirmMode;
    paidEnabled?: boolean | null;
    busy?: boolean;
    error?: string;
  }>(),
  { mode: 'install', paidEnabled: null, busy: false, error: '' },
);
const emit = defineEmits<{ 'update:modelValue': [boolean]; confirm: [] }>();

const titleSuffix = computed(
  () =>
    ({ install: '安装前确认', purchase: '购买前确认', trial: '试用前确认', update: '更新前确认' })[
      props.mode
    ],
);
const confirmLabel = computed(
  () =>
    ({
      install: '我清楚了，安装',
      purchase: '确认购买',
      trial: '开始试用',
      update: '我清楚了，更新',
    })[props.mode],
);
const authorLine = computed(() => {
  const p = props.product;
  if (!p) return '';
  const author = p.author_name ?? p.author ?? p.provider ?? '未知作者';
  return `作者 ${author}${p.trust_label ? ` · ${p.trust_label}` : ''} · v${p.latest_version ?? p.version}`;
});
const permissions = computed<PluginPermissionDecl[]>(() => {
  const p = props.product;
  if (!p) return [];
  if (props.mode === 'update') {
    const upd = (p.versions ?? []).find((v) => v.version === (p.latest_version ?? p.version));
    if (upd?.added_permissions?.length) return upd.added_permissions;
  }
  return p.permissions_declared ?? p.permissions ?? [];
});
const trustItems = computed(() => {
  const p = props.product;
  if (!p) return [];
  if (p.trust_answers?.length) return p.trust_answers;
  const perms = permissions.value;
  const readText = perms.length
    ? perms.map((x) => x.label || x.reason || '扩展权限').join('；')
    : '不读取你的资料，只按声明的能力运行。';
  return [
    { label: '读什么', text: readText },
    { label: '存哪', text: '配置与数据存在你自己的账号下；插件作者拿不到你的配置与内容，凭证由系统加密保管、不回传作者。' },
    { label: '谁能看', text: '只有你本人。插件只能在你逐项授权的范围内处理，调用全程留痕，你可在插件中心查看记录。' },
    { label: '怎么删', text: '随时可在插件中心停用或卸载；停用保留配置，卸载时可选删除配置与数据。会员到期只停用、不删配置。' },
  ];
});
const sandboxLine = computed(() => {
  const s = props.product?.sandbox_limits;
  if (!s) return '';
  const parts: string[] = ['沙箱限额'];
  if (s.network_domains?.length) parts.push(`仅可访问 ${s.network_domains.join('、')}`);
  else parts.push('默认无网络');
  if (s.timeout_ms) parts.push(`单次最长 ${Math.round(s.timeout_ms / 1000)} 秒`);
  if (s.memory_mb) parts.push(`内存上限 ${s.memory_mb} MB`);
  if (s.points_cap_per_call) parts.push(`单次积分上限 ${s.points_cap_per_call}`);
  return `${parts.join(' · ')}。越权调用会被服务端拒绝。`;
});
const summaryLines = computed(() => {
  const p = props.product;
  if (!p) return [];
  const pricing = p.pricing;
  const lines: string[] = [];
  if (props.mode === 'purchase' && pricing?.points_price)
    lines.push(`${p.name} 积分买断：${pricing.points_price} 积分，购买即授权、${p.update_scope ?? '含同主版本更新'}。`);
  if (props.mode === 'install' && pricing?.per_use_points)
    lines.push(`按次使用积分：每次 ${pricing.per_use_points} 积分，调用前明示、失败不扣费、余额不足不调用。`);
  if (props.mode === 'trial' && pricing?.trial_days)
    lines.push(`免费试用 ${pricing.trial_days} 天，完整功能、每账号一次；到期停用保留配置。`);
  if (props.mode === 'update') {
    const upd = (p.versions ?? []).find((v) => v.version === (p.latest_version ?? p.version));
    if (upd?.upgrade_points_price)
      lines.push(`付费升级到 v${upd.version}：${upd.upgrade_points_price} 积分；不升级可继续用旧版，平台不强制升级。`);
    else lines.push(`更新到 v${p.latest_version ?? p.version}：免费更新（买断含同主版本更新）。`);
    if (upd?.changelog) lines.push(`变更：${upd.changelog}`);
  }
  if (props.mode === 'install' && (p.price_types ?? []).includes('member'))
    lines.push('会员权益安装：会员期内可装可用，到期停用保留配置，续费恢复。');
  return lines;
});
const paidBlocked = computed(
  () =>
    props.paidEnabled === false &&
    (props.mode === 'purchase' ||
      (props.mode === 'update' &&
        (props.product?.versions ?? []).some((v) => (v.upgrade_points_price ?? 0) > 0))),
);
</script>
