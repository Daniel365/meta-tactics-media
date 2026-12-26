<template>
  <div class="grid gap-5">
    <div v-if="needLogin" class="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-accent/40 bg-selected/50 p-4">
      <p class="text-[13px]"><b>请先登录</b><span class="ml-2 text-muted">登录后才能查看积分余额、开通会员与充值。</span></p>
      <Button variant="primary" size="sm" @click="navigateTo('/login')">去登录</Button>
    </div>
    <header class="rounded-[16px] border border-border bg-gradient-to-br from-paper to-selected/50 p-5 sm:p-7">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="grid gap-1.5">
          <div class="flex items-center gap-2">
            <h1 class="font-serif text-[24px] font-bold leading-tight sm:text-[30px]">会员与积分</h1>
            <ScopeBadge scope="account" />
          </div>
          <p class="max-w-3xl text-[12.5px] leading-relaxed text-muted">
            会员写稿 <b class="text-ink">{{ memberWritePrice }} 积分/篇</b> · 基础兑换 <b class="text-ink">¥1 = 10 积分</b> · {{ wechatLabel }}深度长文按正文 + 实际动态配图张数计费 · 平台原因失败自动退分。
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" @click="navigateTo('/orders')">我的订单 →</Button>
          <Button size="sm" @click="navigateTo('/referral')">邀请好友返佣</Button>
          <Button size="sm" :disabled="busy" @click="load">{{ busy ? '刷新中…' : '刷新' }}</Button>
        </div>
      </div>

      <div class="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-border pt-4 text-[12px]">
        <span class="text-muted">可用积分 <b class="ml-1 font-serif text-[17px] font-bold text-ink">{{ data?.balance ?? '—' }}</b></span>
        <span class="text-muted">当前身份 <b class="ml-1 text-ink">{{ data?.member?.label ?? '普通用户' }}</b></span>
        <span v-if="data?.member?.expires_at" class="text-muted">到期 <b class="ml-1 text-ink">{{ String(data.member.expires_at).slice(0, 10) }}</b></span>
        <span class="text-muted">写稿 <b class="ml-1 text-ink">{{ memberWritePrice }} 积分/篇</b></span>
        <span class="ml-auto text-[11px] text-muted">实时计费 · 平台失败自动退分</span>
      </div>
    </header>

    <Tabs v-model="tab" :tabs="tabs" />

    <template v-if="tab === 'members'">
      <section>
        <header class="mb-4 grid gap-1">
          <h2 class="font-serif text-[16px] font-bold leading-snug sm:text-[17px]">月度创作会员套餐</h2>
          <p class="text-[12.5px] leading-relaxed text-muted">开通即刻到账积分，会员有效期内写作与生成按会员价计费；多任务并行按会员等级优先排队。</p>
        </header>
        <div v-if="memberProducts.length" class="grid gap-3.5 sm:grid-cols-2">
          <article v-for="p in memberProducts" :key="p.sku" class="relative flex flex-col gap-4 rounded-[14px] border p-5" :class="p.highlight ? 'border-primary bg-selected/30' : 'border-border bg-paper'">
            <div class="flex items-start justify-between gap-3">
              <div class="grid gap-0.5">
                <h3 class="font-serif text-[17px] font-bold leading-tight">{{ p.label }}</h3>
                <p v-if="p.description" class="text-[11.5px] leading-relaxed text-muted">{{ p.description }}</p>
              </div>
              <Badge v-if="p.badge" :tone="p.highlight ? 'accent' : 'outline'">{{ p.badge }}</Badge>
            </div>
            <div class="flex items-end justify-between gap-3 border-b border-border pb-4">
              <div class="flex items-baseline gap-1.5">
                <strong class="font-serif text-[30px] font-bold leading-none tabular-nums">{{ yuan(p.amount) }}</strong>
                <span class="text-[11.5px] text-muted">/ {{ p.days }} 天</span>
              </div>
              <s v-if="p.original_amount" class="text-[12px] text-muted">{{ yuan(p.original_amount) }}</s>
            </div>
            <p class="text-[12px] text-muted">到账 <b class="font-serif text-[16px] font-bold text-ink tabular-nums">{{ p.credits.toLocaleString() }}</b> 积分 · 有效期 {{ p.days }} 天</p>
            <ul v-if="p.benefits?.length" class="grid gap-2.5">
              <li v-for="b in p.benefits" :key="b.code" class="flex gap-2 text-[12px] leading-relaxed text-ink/85">
                <Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" :stroke-width="2.25" />
                <span>{{ b.display_text }}</span>
              </li>
            </ul>
            <PayButton :variant="p.highlight ? 'primary' : 'outline'" class="mt-auto" label="立即开通会员" :intent="{ intent_type: 'product_sku', sku: p.sku, entry_token: p.checkout_entry?.entry_token }" @paid="onPaid" />
          </article>
        </div>
        <Empty v-else title="暂无在售会员套餐" description="后台上架套餐后，这里会展示档位与权益。" />
      </section>
    </template>

    <template v-else-if="tab === 'credits'">
      <Panel title="兑换码" description="输入兑换码兑换积分或会员天数，到账即时生效；同一兑换码重复提交不会重复发放。">
        <div class="flex flex-wrap items-end gap-3">
          <Label label="兑换码" class="w-full sm:w-80">
            <Input v-model="redeemCode" placeholder="如 MD-XXXX-XXXX-XXXX" :disabled="redeeming" @keyup.enter="redeem" />
          </Label>
          <Button variant="primary" :disabled="redeeming || !redeemCode.trim()" @click="redeem">
            {{ redeeming ? '兑换中…' : '立即兑换' }}
          </Button>
          <p v-if="data?.quotas" class="text-[11.5px] leading-relaxed text-muted">
            本月数字人额度剩余 {{ data.quotas.digital_human_minutes?.remaining ?? '—' }}/{{ data.quotas.digital_human_minutes?.limit ?? '—' }} 分钟 ·
            配音字数剩余 {{ data.quotas.tts_chars?.remaining ?? '—' }}/{{ data.quotas.tts_chars?.limit ?? '—' }} 字
            <template v-if="!data?.is_member">（非会员仅基础库数字人/音色）</template>
          </p>
        </div>
        <p v-if="redeemResult" class="mt-2 text-[12px] leading-relaxed" :class="redeemOk ? 'text-success' : 'text-danger'" role="status">{{ redeemResult }}</p>
      </Panel>

      <section>
        <header class="mb-4 grid gap-1">
          <h2 class="font-serif text-[16px] font-bold leading-snug sm:text-[17px]">单次积分充值包</h2>
          <p class="text-[12.5px] leading-relaxed text-muted">一次性购买 · 积分长期有效 · 可与会员写稿单价叠加，不延长会员期限、不含排队优先级。</p>
        </header>
        <div v-if="creditProducts.length" class="grid gap-3.5 sm:grid-cols-3">
          <article v-for="p in creditProducts" :key="p.sku" class="relative flex flex-col gap-4 rounded-[14px] border p-5" :class="p.highlight ? 'border-primary bg-selected/30' : 'border-border bg-paper'">
            <div class="flex items-start justify-between gap-3">
              <h3 class="font-serif text-[17px] font-bold leading-tight">{{ p.label }}</h3>
              <Badge v-if="p.badge" :tone="p.highlight ? 'accent' : 'outline'">{{ p.badge }}</Badge>
            </div>
            <div class="flex items-end justify-between gap-3 border-b border-border pb-4">
              <strong class="font-serif text-[30px] font-bold leading-none tabular-nums">{{ yuan(p.amount) }}</strong>
              <s v-if="p.original_amount" class="text-[12px] text-muted">{{ yuan(p.original_amount) }}</s>
            </div>
            <div class="grid gap-1">
              <p class="text-[12px] text-muted">到账 <b class="font-serif text-[16px] font-bold text-ink tabular-nums">{{ p.credits.toLocaleString() }}</b> 积分</p>
              <p class="font-mono text-[11px] text-muted">≈ ¥{{ unitPrice(p) }} / 10 积分</p>
            </div>
            <ul v-if="p.credit_perks?.length" class="grid gap-2.5">
              <li v-for="perk in p.credit_perks" :key="perk" class="flex gap-2 text-[12px] leading-relaxed text-ink/85">
                <Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" :stroke-width="2.25" />
                <span>{{ perk }}</span>
              </li>
            </ul>
            <PayButton variant="outline" class="mt-auto" label="立即充值" :intent="{ intent_type: 'product_sku', sku: p.sku, entry_token: p.checkout_entry?.entry_token }" @paid="onPaid" />
          </article>
        </div>
        <Empty v-else title="暂无在售充值包" description="后台上架充值包后，这里会展示档位与到账积分。" />
      </section>
    </template>

    <Panel v-else-if="tab === 'prices'" title="积分消耗标准" description="每次任务提交前均会弹窗显示准确积分 · 平台原因失败自动退回 · 重新查看或下载同一结果免费">
      <div class="grid gap-3">
        <div v-if="displayRules.length" class="rounded-[13px] border border-border bg-selected/30 p-4">
          <h3 class="font-serif text-[14px] font-bold">计费规则</h3>
          <ul class="mt-3 grid gap-2.5 sm:grid-cols-2">
            <li v-for="(rule, i) in displayRules" :key="i" class="flex gap-2 text-[12px] leading-relaxed text-ink/85">
              <Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" :stroke-width="2.25" />
              <span>{{ rule }}</span>
            </li>
          </ul>
        </div>

        <div class="overflow-x-auto rounded-[13px] border border-border">
          <table class="w-full min-w-[520px] text-[12.5px]">
            <caption class="border-b border-border px-4 py-3 text-left font-serif text-[14px] font-bold">功能单价（后台扣分表实时生效）</caption>
            <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
              <tr class="border-b border-border">
                <th class="px-4 py-2.5">项目</th><th class="px-4 py-2.5">非会员</th><th class="px-4 py-2.5">会员</th><th class="px-4 py-2.5">单位</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="f in featurePriceRows" :key="f.feature_key" class="border-b border-border/60 last:border-0">
                <td class="px-4 py-2.5 font-medium">{{ f.label }}</td>
                <td class="px-4 py-2.5 tabular-nums">{{ f.base_price }} 积分</td>
                <td class="px-4 py-2.5 font-semibold tabular-nums" :class="f.member_differs ? 'text-primary' : 'text-muted'">{{ f.member_price }} 积分</td>
                <td class="px-4 py-2.5 text-muted">{{ f.unit }}</td>
              </tr>
              <tr v-if="!featurePriceRows.length"><td colspan="4" class="px-4 py-8 text-center text-muted">暂无计费标准数据。</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </Panel>

    <Panel v-else title="积分变动明细" description="每一次扣分与退分都会留痕，可核对来源与余额。">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[600px] text-[12.5px]">
          <caption class="flex items-center gap-2 pb-2 text-left text-[11px] text-muted">最近 {{ ledger.length }} 条积分变动 <ScopeBadge /></caption>
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">时间</th><th>类型</th><th>说明</th><th>变动</th><th>余额</th></tr>
          </thead>
          <tbody>
            <tr v-if="showLedgerSkeleton"><td colspan="5" class="py-2"><SkeletonTable :rows="6" :cols="5" /></td></tr>
            <template v-else>
              <tr v-for="row in ledger" :key="row.created_at" class="border-b border-border/60">
                <td class="py-2 whitespace-nowrap">{{ (row.created_at ?? '').slice(0, 16).replace('T', ' ') }}</td>
                <td>{{ kindLabel(row.kind) }}</td>
                <td class="max-w-[280px] truncate">{{ row.label }}</td>
                <td class="font-semibold" :class="row.delta > 0 ? 'text-success' : 'text-danger'">{{ row.delta > 0 ? '+' : '' }}{{ row.delta }}</td>
                <td>{{ row.balance_after }}</td>
              </tr>
              <tr v-if="!ledger.length"><td colspan="5" class="py-6 text-center text-muted">暂无积分变动记录。</td></tr>
            </template>
          </tbody>
        </table>
      </div>
    </Panel>

  </div>

</template>

<script setup lang="ts">
import { platformLabel } from '~/constants/catalog';
import { yuan } from '~/utils/billing';
import { Check } from 'lucide-vue-next';

const wechatLabel = platformLabel('wechat');

const api = useApi();
const workspace = useWorkspace();
const data = ref<any>(null);
const ledger = ref<any[]>([]);
const tab = ref('members');
const busy = ref(false);
const ledgerLoading = ref(false);
const ledgerError = ref('');
const showLedgerSkeleton = useDeferredLoading(ledgerLoading);
const needLogin = ref(false);
const redeemCode = ref('');
const redeeming = ref(false);
const redeemResult = ref('');
const redeemOk = ref(false);

const tabs = [
  { key: 'members', label: '会员套餐' },
  { key: 'credits', label: '积分充值' },
  { key: 'prices', label: '计费标准' },
  { key: 'ledger', label: '积分明细' },
];

// 展示数据全部来自后端快照（products[].benefits / credit_perks、display_rules、feature_prices）。
// 这里只保留计算与兜底，不再维护任何权益/价格文案常量。
const memberWritePrice = computed(() => data.value?.member_prices?.writing ?? 2);
const displayRules = computed<string[]>(() => Array.isArray(data.value?.display_rules) ? data.value.display_rules : []);

const featurePriceRows = computed(() =>
  (Array.isArray(data.value?.feature_price_rows) ? data.value.feature_price_rows : [])
    .filter((f: any) => f?.show_in_table !== false && f?.enabled !== false)
    .slice()
    .sort((a: any, b: any) => (a?.sort_order ?? 0) - (b?.sort_order ?? 0))
    .map((f: any) => ({
      feature_key: f.feature_key,
      label: f.label || f.feature_key,
      base_price: f.base_price ?? 0,
      member_price: f.member_price ?? f.base_price ?? 0,
      member_differs: f.member_price != null && f.member_price !== f.base_price,
      unit: f.unit || '次',
    })),
);

const unitPrice = (p: any) => {
  if (!p?.credits || !p?.amount) return '—';
  // amount 单位为分，换成元后按「每 10 积分」折算展示
  return ((p.amount / 100 / p.credits) * 10).toFixed(2);
};

const memberProducts = computed(() => (data.value?.products ?? []).filter((p: any) => p.kind === 'membership'));
const creditProducts = computed(() => (data.value?.products ?? []).filter((p: any) => p.kind !== 'membership'));

const kindLabel = (k: string) =>
  ({ invite_bonus: '邀请赠送', charge: '消耗', refund: '退还', topup: '充值', order: '订单', commission: '返佣' } as Record<string, string>)[k] ?? k;

// 未登录时接口 401 且 message 含「请先登录」，两种信号都认
const isNeedLogin = (e: any) =>
  e?.status === 401 || e?.statusCode === 401 || e?.response?.status === 401 || String(e?.data?.message ?? e?.message ?? '').includes('请先登录');

const load = async () => {
  busy.value = true;
  ledgerLoading.value = true;
  ledgerError.value = '';
  try {
    // 积分余额全局共享，但流水按当前工作台隔离
    const wid = workspace.value?.id ? `?workspace_id=${encodeURIComponent(workspace.value.id)}` : '';
    data.value = await api.get(`/billing${wid}`);
    needLogin.value = false;
    ledger.value = data.value?.ledger ?? [];
  } catch (e: any) {
    ledgerError.value = e.message ?? '加载失败';
    if (isNeedLogin(e)) needLogin.value = true;
    else notify(ledgerError.value);
  } finally {
    busy.value = false;
    ledgerLoading.value = false;
  }
};

const redeem = async () => {
  const code = redeemCode.value.trim();
  if (!code || redeeming.value) return;
  if (needLogin.value) { navigateTo('/login'); return; }
  redeeming.value = true;
  redeemResult.value = '';
  try {
    const res = await api.post('/billing/coupons/redeem', { code });
    redeemOk.value = true;
    redeemResult.value = res?.message ?? '兑换成功，权益已到账';
    redeemCode.value = '';
    notify(redeemResult.value);
    await load();
  } catch (e: any) {
    redeemOk.value = false;
    redeemResult.value = e?.data?.message ?? e?.message ?? '兑换失败，请核对兑换码后重试';
    if (isNeedLogin(e)) needLogin.value = true;
  } finally {
    redeeming.value = false;
  }
};

// —— 统一收银台（契约 1.2）：按钮只传 intent，金额/渠道/来源全由后端报价 ——
const onPaid = async () => {
  await load();
  notify('支付成功，权益已到账');
};

watch(() => workspace.value?.id, (id) => { if (id) load(); });
onMounted(load);
</script>
