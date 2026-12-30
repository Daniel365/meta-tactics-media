<template>
  <div class="page-stack">
    <PageHeader eyebrow="插件市场" :title="product?.name ?? '商品详情'" :description="product?.summary || product?.description">
      <template #actions>
        <NuxtLink to="/plugins/market"><Button size="sm">← 插件市场</Button></NuxtLink>
        <Button v-if="product" size="sm" variant="ghost" @click="openReport('report')">举报</Button>
        <Button v-if="product" size="sm" variant="ghost" @click="openReport('copyright')">侵权投诉</Button>
      </template>
    </PageHeader>

    <Panel v-if="loading && !product" title="商品详情" description="正在读取…">
      <div class="min-h-[240px]"><SkeletonTable :rows="5" :cols="3" /></div>
    </Panel>
    <Panel v-else-if="!product" title="未找到该商品" description="市场里没有这个插件，或它已下架。">
      <NuxtLink to="/plugins/market"><Button size="sm" variant="primary">回插件市场</Button></NuxtLink>
    </Panel>

    <template v-else>
      <!-- 价格与动作：金额只在价格区，按钮只写业务动作；市场不放配置控件 -->
      <Panel :title="product.name" :description="metaLine">
        <div class="grid gap-3">
          <p class="flex flex-wrap items-center gap-2 text-[14px]">
            <PluginPriceBadges :price-types="product.price_types ?? []" :pricing="product.pricing" />
            <span class="font-medium">{{ priceLine }}</span>
            <span v-if="product.trust_label" class="text-[12.5px] text-muted-foreground">{{ product.trust_label }}</span>
          </p>
          <p v-if="grantNote" class="rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12.5px] leading-relaxed text-muted-foreground">
            {{ grantNote }}
          </p>
          <p
            v-if="market.paidEnabled.value === false && needsPoints"
            class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-400"
            data-paid-disabled
          >
            付费生态尚未开启：现在不能积分购买，也不假装可买。会员/免费/试用通道不受影响，已买断授权继续有效。
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" :disabled="busy" @click="primaryAction">
              {{ busy ? '处理中…' : primaryLabel }}
            </Button>
            <Button v-if="showTrial" size="sm" :disabled="busy" @click="askConfirm('trial')">先免费试用</Button>
            <Button v-if="product.installed" size="sm" @click="goConfigure">去插件中心配置</Button>
            <span class="text-[12px] text-muted-foreground">安装完成跳插件中心详情授权配置，市场不出现配置控件。</span>
          </div>
        </div>
      </Panel>

      <div class="grid gap-4 lg:grid-cols-2">
        <Panel title="能力说明" description="它能帮你做什么，装之前先看清。">
          <div class="grid gap-2 text-[13px] leading-relaxed text-muted-foreground">
            <p v-for="(para, i) in detailParas" :key="i">{{ para }}</p>
            <p v-if="capabilityLabels.length" class="flex flex-wrap gap-1.5 pt-1">
              <span
                v-for="c in capabilityLabels"
                :key="c"
                class="rounded-full border border-border px-2 py-0.5 text-[12px]"
              >{{ c }}</span>
            </p>
          </div>
        </Panel>

        <Panel title="权限清单" description="逐项声明，超出声明的调用会被服务端拒绝；扩权必须复审并重新确认。">
          <ul v-if="permissions.length" class="grid gap-2 text-[13px] leading-relaxed">
            <li v-for="p in permissions" :key="p.key" class="grid gap-0.5">
              <span class="font-medium">{{ p.label || p.reason || '扩展权限' }}</span>
              <span v-if="p.label && p.reason" class="text-muted-foreground">{{ p.reason }}</span>
            </li>
          </ul>
          <p v-else class="text-[13px] text-muted-foreground">未声明额外权限。</p>
          <p v-if="sandboxLine" class="mt-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
            {{ sandboxLine }}
          </p>
        </Panel>

        <Panel title="配置预览" description="只读预览要填什么；真配置只在插件中心详情一处改。">
          <ul v-if="basicConfig.length" class="grid gap-2 text-[13px] leading-relaxed">
            <li v-for="s in basicConfig" :key="s.key" class="flex flex-wrap items-baseline gap-x-2">
              <span class="font-medium">{{ s.label }}</span>
              <span class="text-[12px] text-muted-foreground">
                {{ settingTypeLabel(s.type) }}{{ s.required ? ' · 必填' : ' · 可选' }}
              </span>
              <span v-if="s.help" class="w-full text-[12.5px] text-muted-foreground">{{ s.help }}</span>
            </li>
          </ul>
          <p v-else class="text-[13px] text-muted-foreground">这个插件没有需要你填写的配置，装好即可用。</p>
          <p v-if="advancedCount" class="mt-2 text-[12px] text-muted-foreground">
            另有 {{ advancedCount }} 项高级配置，安装后在插件中心详情折叠区查看。
          </p>
        </Panel>

        <Panel title="作者与版本" :description="authorLine">
          <div class="grid gap-3 text-[13px] leading-relaxed">
            <p class="text-muted-foreground">
              当前版本 v{{ product.latest_version ?? product.version }}
              <template v-if="product.installed_version"> · 已装 v{{ product.installed_version }}</template>
              <template v-if="product.update_scope"> · {{ product.update_scope }}</template>
            </p>
            <ul v-if="product.versions?.length" class="grid gap-2.5">
              <li v-for="v in product.versions" :key="v.version" class="grid gap-0.5 border-l-2 border-border pl-3">
                <span class="font-medium">
                  v{{ v.version }}
                  <span v-if="v.revoked" class="text-destructive">· 已吊销</span>
                  <span v-else-if="v.upgrade_points_price" class="text-muted-foreground">· 付费升级</span>
                  <span v-else class="text-muted-foreground">· 免费更新</span>
                  <span v-if="v.released_at" class="text-[12px] font-normal text-muted-foreground"> · {{ v.released_at.slice(0, 10) }}</span>
                </span>
                <span v-if="v.changelog" class="text-muted-foreground">{{ v.changelog }}</span>
                <span v-if="v.added_permissions?.length" class="text-[12.5px] text-amber-700 dark:text-amber-400">
                  新增权限：{{ v.added_permissions.map((p) => p.label || p.reason || '扩展权限').join('；') }}（更新前逐项确认）
                </span>
              </li>
            </ul>
            <p v-else class="text-muted-foreground">暂无版本记录；小版本更新默认免费，付费升级会明示，不强制升级。</p>
            <p class="text-[12px] text-muted-foreground">
              购买是使用授权，不含源码、转售与再分发权；分发包带溯源标记。装了不能用可在窗口内申请退款，规则以订单页为准。
            </p>
          </div>
        </Panel>
      </div>

      <Panel title="评价" :description="reviewSummary">
        <p v-if="reviewsMessage" class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ reviewsMessage }}
        </p>
        <div v-if="canReview" class="mb-4 grid gap-2 rounded-lg border border-border p-3">
          <p class="text-[13px] font-medium">{{ myReview ? '修改我的评价' : '写评价（限已安装）' }}</p>
          <div class="flex items-center gap-1" role="group" aria-label="评分">
            <button
              v-for="n in 5"
              :key="n"
              type="button"
              class="rounded-md p-1"
              :aria-label="`${n} 分`"
              @click="reviewForm.rating = n"
            >
              <Star class="size-5" :class="n <= reviewForm.rating ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground'" />
            </button>
          </div>
          <Textarea v-model="reviewForm.content" :rows="3" placeholder="说说实际用下来的感受，帮后来的人判断" />
          <div>
            <Button size="sm" variant="primary" :disabled="busy || !reviewForm.content.trim()" @click="submitReview">
              {{ busy ? '提交中…' : '提交评价' }}
            </Button>
          </div>
        </div>
        <p v-else class="mb-3 text-[12.5px] text-muted-foreground">评价只对已安装用户开放，防刷评；安装后可回来写。</p>
        <ul v-if="reviews.length" class="grid gap-3">
          <li v-for="r in reviews" :key="r.id" class="grid gap-1 border-b border-border pb-3 last:border-0 last:pb-0">
            <p class="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
              <span class="font-medium text-foreground">{{ r.author_label || '已安装用户' }}</span>
              <span class="inline-flex items-center gap-0.5">
                <Star class="size-3.5 fill-amber-400 text-amber-400" />{{ r.rating }}
              </span>
              <span>{{ r.created_at?.slice(0, 10) }}</span>
            </p>
            <p class="text-[13px] leading-relaxed">{{ r.content }}</p>
          </li>
        </ul>
        <p v-else class="py-4 text-center text-[13px] text-muted-foreground">还没有评价。</p>
      </Panel>
    </template>

    <PluginInstallConfirmDialog
      v-model="confirmOpen"
      :product="product"
      :mode="confirmMode"
      :paid-enabled="market.paidEnabled.value"
      :busy="busy"
      :error="confirmError"
      @confirm="doConfirm"
    />
    <PluginMemberGateDialog v-model="gateOpen" :view="gateView" :ctx="pricingCtx" @done="afterGate" />

    <Dialog
      v-model="reportOpen"
      class="sm:max-w-lg"
      :title="reportForm.reason_type === 'copyright' ? '侵权投诉' : '举报插件'"
      description="提交后平台先形式审查；侵权投诉成立会通知作者并临时下架，处理状态可见。"
    >
      <div class="grid gap-3">
        <Label :label="reportForm.reason_type === 'copyright' ? '权利证明与侵权定位 *' : '举报原因 *'">
          <Textarea v-model="reportForm.detail" :rows="4" placeholder="说清具体问题：哪项能力/素材侵权或违规，证据在哪" />
        </Label>
        <Label label="证明材料链接（可选）">
          <Input v-model="reportForm.proof_ref" size="sm" placeholder="https://…" />
        </Label>
        <p v-if="reportError" class="text-[12.5px] text-destructive">{{ reportError }}</p>
      </div>
      <template #footer>
        <Button size="sm" variant="ghost" :disabled="busy" @click="reportOpen = false">取消</Button>
        <Button size="sm" variant="primary" :disabled="busy || !reportForm.detail.trim()" @click="submitReport">
          {{ busy ? '提交中…' : '提交' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
/**
 * 市场商品详情（§11.6）：能力说明、权限清单、配置预览只读、评价（限已安装）、
 * 版本记录与更新范围、作者、价格模式。安装前权限一屏信任四问确认；
 * 会员未达标走三路并列引导（开通/买断/试用）；付费开关关明示不可买；
 * 安装完成跳插件中心详情配置，市场不出现配置控件。
 */
import { Star } from 'lucide-vue-next';
import { capabilityLabel, CATEGORY_LABEL, needsMemberGate, toPluginView, type PluginView } from '~/components/plugin-core/model';
import type { PluginConfirmMode } from '~/components/plugin-core/PluginInstallConfirmDialog.vue';
import type { PluginMarketProduct, PluginMarketReview, PluginPricingContext } from '~/types/plugin';

definePageMeta({ title: '商品详情' });

const route = useRoute();
const market = usePluginMarket();
const center = usePluginCenter();
const id = computed(() => String(route.params.id ?? ''));
const product = ref<PluginMarketProduct | null>(null);
const loading = ref(true);
const busy = ref(false);
const confirmOpen = ref(false);
const confirmMode = ref<PluginConfirmMode>('install');
const confirmError = ref('');
const gateOpen = ref(false);
const pricingCtx = ref<PluginPricingContext | null>(null);
const reviews = ref<PluginMarketReview[]>([]);
const reviewsMessage = ref('');
const canReview = ref(false);
const myReview = ref<PluginMarketReview | null>(null);
const ratingAvg = ref<number | null>(null);
const ratingCount = ref<number | null>(null);
const reviewForm = reactive({ rating: 5, content: '' });
const reportOpen = ref(false);
const reportError = ref('');
const reportForm = reactive({ reason_type: 'report' as 'report' | 'copyright', detail: '', proof_ref: '' });

const permissions = computed(
  () => product.value?.permissions_declared ?? product.value?.permissions ?? [],
);
const capabilityLabels = computed(() => [
  ...new Set((product.value?.capabilities ?? []).map(capabilityLabel)),
]);
const detailParas = computed(() => {
  const text = product.value?.detail || product.value?.description || '';
  return text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
});
const basicConfig = computed(() =>
  (product.value?.config_schema ?? []).filter((s) => (s.group ?? 'basic') === 'basic').slice(0, 5),
);
const advancedCount = computed(
  () => (product.value?.config_schema ?? []).filter((s) => s.group === 'advanced').length,
);
const settingTypeLabel = (type: string) =>
  ({
    string: '文本',
    text: '多行文本',
    number: '数字',
    boolean: '开关',
    select: '单选',
    multi_select: '多选',
    password: '密钥（加密保管）',
    secret: '密钥（加密保管）',
    path: '本机路径',
    file_path: '文件路径',
    folder_scope: '文件夹范围',
    url: '网址',
  })[type] ?? '配置项';
const metaLine = computed(() => {
  const p = product.value;
  if (!p) return '';
  const cat = CATEGORY_LABEL[p.category ?? ''] ?? p.category ?? '其他';
  const rating = ratingAvg.value ?? p.rating_avg;
  const installs = p.install_count;
  return `${cat} · 作者 ${p.author_name ?? p.author ?? p.provider ?? '未知作者'} · ${rating ? `评分 ${rating.toFixed(1)}` : '暂无评分'} · 安装 ${installs ?? '—'}`;
});
const authorLine = computed(() => {
  const p = product.value;
  if (!p) return '';
  return `作者 ${p.author_name ?? p.author ?? p.provider ?? '未知作者'}${p.author_verified ? ' · 已实名留痕' : ''} · 权利归作者，平台只做分发与审核`;
});
const tierLabel = computed(() => (product.value?.pricing?.member_tier === 'pro' ? 'Pro 会员' : '会员'));
const priceLine = computed(() => {
  const p = product.value;
  if (!p) return '';
  const pricing = p.pricing;
  const types = p.price_types ?? [];
  if (types.includes('member') && pricing?.points_price)
    return `${tierLabel.value}免费 · 非会员 ${pricing.points_price} 积分买断`;
  if (types.includes('member')) return `${tierLabel.value}免费 · 会员专享`;
  if (pricing?.per_use_points) return `按次 ${pricing.per_use_points} 积分 · 失败不扣费`;
  if (pricing?.points_price) return `${pricing.points_price} 积分买断 · ${p.update_scope ?? '含同主版本更新'}`;
  return '免费 · 基础能力永久免费';
});
const grantNote = computed(() => {
  const p = product.value;
  if (!p) return '';
  if (p.grant_source === 'buyout') return '已买断 · 长期有效，不受会员到期影响。配置去插件中心详情改。';
  if (p.grant_source === 'member') return '会员权益授权 · 会员到期停用、配置保留，续费恢复；也可积分买断长期有效。';
  if (p.grant_source === 'trial') return '试用中 · 到期停用保留配置，转会员或买断无缝恢复。';
  if (p.grant_source === 'per_use') return '按次使用积分 · 调用前明示单价与上限，失败不扣费，余额不足不调用。';
  if (p.owned && !p.installed) return '已购未装 · 安装后跳插件中心详情完成授权与配置。';
  return '';
});
const needsPoints = computed(
  () => !!product.value?.price_types?.includes('points') && !product.value?.owned,
);
const showTrial = computed(
  () => !!product.value?.pricing?.trial_days && !product.value?.owned && !product.value?.installed,
);
const primaryLabel = computed(() => {
  const p = product.value;
  if (!p) return '安装';
  if (p.upgradable && p.installed) return '查看更新';
  if (p.installed || p.owned) return '去配置';
  if (p.price_types?.includes('member')) return '安装';
  if (p.pricing?.mode === 'buyout' || p.pricing?.points_price) return '购买';
  return '免费安装';
});
const sandboxLine = computed(() => {
  const s = product.value?.sandbox_limits;
  if (!s) return '';
  const parts = ['沙箱限额'];
  parts.push(s.network_domains?.length ? `仅可访问 ${s.network_domains.join('、')}` : '默认无网络');
  if (s.timeout_ms) parts.push(`单次最长 ${Math.round(s.timeout_ms / 1000)} 秒`);
  if (s.memory_mb) parts.push(`内存上限 ${s.memory_mb} MB`);
  if (s.points_cap_per_call) parts.push(`单次积分上限 ${s.points_cap_per_call}`);
  return `${parts.join(' · ')}。脚本在服务端沙箱运行，原文不回传浏览器。`;
});
const reviewSummary = computed(() => {
  const avg = ratingAvg.value ?? product.value?.rating_avg;
  const count = ratingCount.value ?? product.value?.rating_count;
  return avg ? `平均 ${avg.toFixed(1)} 分 · ${count ?? 0} 条评价（后端统计）` : '暂无评分，评价由已安装用户填写';
});
const gateView = computed<PluginView | null>(() => {
  const p = product.value;
  if (!p) return null;
  const plugin = center.plugins.value.find((x) => x.id === p.id) ?? null;
  return toPluginView(plugin, p as any);
});

const goConfigure = () => navigateTo(`/plugins/${encodeURIComponent(id.value)}`);
const askConfirm = (mode: PluginConfirmMode) => {
  confirmMode.value = mode;
  confirmError.value = '';
  confirmOpen.value = true;
};

const primaryAction = async () => {
  const p = product.value;
  if (!p || busy.value) return;
  if (p.upgradable && p.installed) return askConfirm('update');
  if (p.installed || p.owned) return goConfigure();
  // 会员/积分未达标：三路并列引导（开通/买断/试用），不藏买断入口
  pricingCtx.value = await center.loadPricingContext(p.id);
  const view = gateView.value;
  if (view && needsMemberGate(view, pricingCtx.value) && p.price_types?.includes('member')) {
    gateOpen.value = true;
    return;
  }
  if (p.pricing?.mode === 'buyout' || (p.pricing?.points_price && !p.price_types?.includes('member')))
    return askConfirm('purchase');
  return askConfirm('install');
};

const doConfirm = async () => {
  const p = product.value;
  if (!p || busy.value) return;
  // 免费/内置且市场接口未就绪：走现有插件中心详情启用流程，不假装市场已安装
  if (confirmMode.value === 'install' && market.fallback.value && !p.price_types?.includes('points')) {
    confirmOpen.value = false;
    notify('去插件中心详情确认权限并启用，配置只在那里改');
    return goConfigure();
  }
  busy.value = true;
  confirmError.value = '';
  try {
    const r =
      confirmMode.value === 'purchase'
        ? await market.purchase(p.id)
        : confirmMode.value === 'trial'
          ? await market.trial(p.id)
          : confirmMode.value === 'update'
            ? await market.update(
                p.id,
                (p.versions ?? []).some((v) => (v.upgrade_points_price ?? 0) > 0),
              )
            : await market.install(p.id);
    if (r.ok) {
      confirmOpen.value = false;
      await load();
      if (confirmMode.value !== 'update') goConfigure();
    } else {
      confirmError.value = r.message;
    }
  } finally {
    busy.value = false;
  }
};

const afterGate = async () => {
  await load();
  goConfigure();
};

const submitReview = async () => {
  if (busy.value) return;
  busy.value = true;
  try {
    const r = await market.submitReview(id.value, reviewForm.rating, reviewForm.content.trim());
    if (r.ok) {
      notify('评价已提交');
      await loadReviews();
    }
  } finally {
    busy.value = false;
  }
};

const openReport = (type: 'report' | 'copyright') => {
  reportForm.reason_type = type;
  reportForm.detail = '';
  reportForm.proof_ref = '';
  reportError.value = '';
  reportOpen.value = true;
};
const submitReport = async () => {
  if (busy.value) return;
  busy.value = true;
  reportError.value = '';
  try {
    const r = await market.report(
      id.value,
      reportForm.reason_type,
      reportForm.detail.trim(),
      reportForm.proof_ref.trim(),
    );
    if (r.ok) reportOpen.value = false;
    else reportError.value = r.message;
  } finally {
    busy.value = false;
  }
};

const loadReviews = async () => {
  const r = await market.loadReviews(id.value);
  reviews.value = r.items;
  ratingAvg.value = r.rating_avg;
  ratingCount.value = r.rating_count;
  myReview.value = r.my_review;
  canReview.value = r.can_review || !!product.value?.installed;
  if (myReview.value) {
    reviewForm.rating = myReview.value.rating;
    reviewForm.content = myReview.value.content;
  }
  reviewsMessage.value = r.message;
};

const load = async () => {
  loading.value = true;
  try {
    product.value = await market.loadProduct(id.value);
    await market.loadPaidEnabled(id.value);
    await loadReviews();
  } finally {
    loading.value = false;
  }
};
onMounted(load);
</script>
