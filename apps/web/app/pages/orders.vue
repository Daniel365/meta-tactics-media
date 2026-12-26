<template>
  <div class="grid gap-5">
    <PageHeader title="我的订单" description="会员开通与积分充值的订单记录，支付状态与到账积分以本页为准。">
      <template #actions>
        <Button size="sm" @click="navigateTo('/billing')">← 返回会员与积分</Button>
        <Button size="sm" :disabled="busy" @click="load">{{ busy ? '刷新中…' : '刷新' }}</Button>
      </template>
    </PageHeader>

    <Panel title="订单记录" :description="`共 ${orders.length} 条订单 · 已支付 ${paidCount} 条 · 待支付 ${pendingCount} 条`">
      <div class="mb-3 flex flex-wrap items-end gap-3">
        <Label label="状态" class="w-full sm:w-44">
          <Select v-model="status" aria-label="按状态筛选订单">
            <option value="">全部状态</option>
            <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </Select>
        </Label>
        <span v-if="status" class="text-[11.5px] text-muted">筛选后 {{ filteredOrders.length }} 条</span>
      </div>

      <div class="overflow-x-auto">
        <table class="w-full min-w-[640px] text-[12.5px]">
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border">
              <th class="py-2">订单号</th><th>来源</th><th>金额</th><th>到账积分</th><th>状态</th><th>时间</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="showSkeleton"><td colspan="7" class="py-2"><SkeletonTable :rows="6" :cols="7" /></td></tr>
            <template v-else>
              <tr v-for="o in filteredOrders" :key="o.id ?? o.order_no" class="border-b border-border/60">
                <td class="py-2 font-mono text-[11.5px]">{{ o.order_no ?? '—' }}</td>
                <td>{{ sourceLabel(o.source) }}</td>
                <td>{{ yuan(o.amount ?? 0) }}</td>
                <td>{{ o.credits ?? '—' }}</td>
                <td>
                  <span class="flex items-center gap-1.5">
                    <Badge :tone="badgeTone(o.status)">{{ statusLabel(o.status) }}</Badge>
                    <Badge v-if="o.is_mock || o.channel === 'mock'" tone="outline">模拟</Badge>
                  </span>
                </td>
                <td class="whitespace-nowrap">{{ (o.created_at ?? '').slice(0, 16).replace('T', ' ') }}</td>
                <td>
                  <PayButton
                    v-if="o.status === 'pending'"
                    size="sm"
                    label="继续支付"
                    :intent="{ intent_type: 'resume_order', biz_order_no: o.biz_order_no ?? o.order_no }"
                    @paid="load"
                  />
                </td>
              </tr>
              <tr v-if="!filteredOrders.length">
                <td colspan="7" class="py-8">
                  <Empty
                    mark="单"
                    :title="needLogin ? '登录后查看订单' : status ? '当前筛选下没有订单' : '暂无订单'"
                    :description="needLogin ? '登录后可查看会员开通与积分充值的全部订单。' : status ? '换个状态筛选，或清空筛选查看全部订单。' : '开通会员或充值积分后，订单会显示在这里。'"
                  >
                    <Button v-if="needLogin" variant="primary" size="sm" @click="navigateTo('/login')">去登录</Button>
                    <Button v-else-if="status" size="sm" @click="status = ''">清空筛选</Button>
                    <Button v-else size="sm" @click="navigateTo('/billing')">去开通会员 / 充值</Button>
                  </Empty>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </Panel>
  </div>
</template>

<script setup lang="ts">
import { yuan, statusLabel, sourceLabel } from '~/utils/billing';

definePageMeta({ title: '我的订单' });

const api = useApi();
const orders = ref<any[]>([]);
const busy = ref(false);
const loading = ref(false);
const showSkeleton = useDeferredLoading(loading);
const needLogin = ref(false);
const status = ref('');

const statusOptions = [
  { value: 'pending', label: '待支付' },
  { value: 'paid', label: '已支付' },
  { value: 'closed', label: '已关闭' },
  { value: 'expired', label: '已过期' },
  { value: 'refunding', label: '退款中' },
  { value: 'partial_refunded', label: '部分退款' },
  { value: 'failed', label: '支付失败' },
  { value: 'refunded', label: '已退款' },
  { value: 'cancelled', label: '已取消' },
];

const paidCount = computed(() => orders.value.filter((o) => o.status === 'paid').length);
const pendingCount = computed(() => orders.value.filter((o) => o.status === 'pending').length);
const filteredOrders = computed(() => (status.value ? orders.value.filter((o) => o.status === status.value) : orders.value));

const badgeTone = (s: string) => (s === 'paid' ? 'success' : s === 'pending' ? 'accent' : 'muted');

const isNeedLogin = (e: any) =>
  e?.status === 401 || e?.statusCode === 401 || e?.response?.status === 401 || String(e?.data?.message ?? e?.message ?? '').includes('请先登录');

const load = async () => {
  busy.value = true;
  loading.value = true;
  try {
    const res = await api.get('/billing/orders');
    orders.value = Array.isArray(res?.orders) ? res.orders : [];
    needLogin.value = false;
  } catch (e: any) {
    orders.value = [];
    if (isNeedLogin(e)) needLogin.value = true;
    else notify(e.message ?? '订单加载失败');
  } finally {
    busy.value = false;
    loading.value = false;
  }
};

onMounted(load);
</script>
