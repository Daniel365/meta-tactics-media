<template>
  <div class="page-stack">
    <PageHeader
      title="插件开发"
      description="自制插件都在这里：创建、编辑、分享导入、提交上架、收益与审核状态。已安装插件的配置在插件中心，发现安装在插件市场。"
    >
      <template #actions>
        <Button size="sm" @click="createOpen = true">新建 L1 声明式</Button>
        <Button size="sm" variant="primary" @click="openScript(null)">新建脚本插件</Button>
      </template>
    </PageHeader>

    <p v-if="message" class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-400">
      {{ message }}
    </p>

    <Panel title="我的自制插件" description="自用不审核；上市场要审核+签名，付费必须付费专项审核。改定价/扩权要复审。">
      <div v-if="loading && !mine.length" class="py-6 text-center text-[13px] text-muted-foreground">正在读取…</div>
      <div v-else-if="!mine.length" class="py-6 text-center text-[13px] text-muted-foreground">
        还没有自制插件。点右上新建 L1 声明式或脚本插件，右侧抽屉里完成。
      </div>
      <ul v-else class="divide-y divide-border">
        <li v-for="item in mine" :key="item.plugin_id" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
          <div class="grid min-w-0 flex-1 gap-0.5">
            <p class="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium">
              {{ item.name }}
              <span class="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {{ item.runtime_kind === 'script' ? 'L2 脚本' : 'L1 声明式' }}
              </span>
              <span
                class="rounded-md border px-1.5 py-0.5 text-[11px] font-medium"
                :class="reviewTone(item.review_status)"
              >{{ reviewLabel(item.review_status) }}</span>
              <PluginPriceBadges v-if="item.price_types?.length" :price-types="item.price_types" :pricing="item.pricing" />
            </p>
            <p class="text-[12px] leading-relaxed text-muted-foreground">
              v{{ item.version ?? '—' }}
              <template v-if="item.install_count !== null && item.install_count !== undefined"> · 安装 {{ item.install_count }}</template>
              <template v-if="item.rating_avg"> · 评分 {{ item.rating_avg.toFixed(1) }}</template>
              <template v-if="item.review_note"> · 审核意见：{{ item.review_note }}</template>
            </p>
          </div>
          <Button v-if="item.runtime_kind === 'script'" size="sm" @click="openScript(item)">编辑脚本</Button>
          <NuxtLink v-else :to="`/plugins/${encodeURIComponent(item.plugin_id)}`"><Button size="sm">配置</Button></NuxtLink>
          <Button size="sm" variant="primary" @click="openSubmit(item)">提交上架审核</Button>
        </li>
      </ul>
    </Panel>

    <SideDrawer
      v-model="scriptOpen"
      size="lg"
      storage-key="plugin-script-editor"
      :title="editing ? `编辑脚本插件 · ${editing.name}` : '新建脚本插件 · L2'"
      description="脚本在服务端沙箱运行：域名白名单、文件/数据范围、积分上限四维强制，越权即拒绝。保存后抽屉关闭、列表刷新。"
    >
      <PluginScriptEditor :editing="editing" @saved="onSaved" />
    </SideDrawer>
    <PluginCreateDialog v-model="createOpen" @created="onCreated" />

    <div class="grid gap-4 lg:grid-cols-2">
      <Panel title="作者收益" description="收益先以积分入账，可在系统内消费；积分转现金涉及合规与税务，后排明示、不承诺现金结算。">
        <p v-if="earnings.message" class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ earnings.message }}
        </p>
        <div class="grid grid-cols-3 gap-2 text-center">
          <div class="rounded-lg border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ earnings.summary?.points_earned_total ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">累计收益积分</p>
          </div>
          <div class="rounded-lg border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ earnings.summary?.points_pending ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">待结算</p>
          </div>
          <div class="rounded-lg border border-border px-2 py-3">
            <p class="text-[16px] font-semibold">{{ earnings.summary?.points_settled ?? '—' }}</p>
            <p class="text-[11.5px] text-muted-foreground">已入账</p>
          </div>
        </div>
        <p v-if="earnings.member_pool" class="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
          会员池分成（{{ earnings.member_pool.period ?? '本周期' }}）：池子 {{ earnings.member_pool.pool_points_total ?? '—' }} 积分，
          你的有效使用 {{ earnings.member_pool.my_effective_users ?? '—' }} 人 / {{ earnings.member_pool.my_calls ?? '—' }} 次调用，
          占比 {{ earnings.member_pool.my_share_percent ?? '—' }}%，入账 {{ earnings.member_pool.my_points ?? '—' }} 积分。
          同账号自买、关联账号与异常调用不计入。
        </p>
        <ul v-if="earnings.items?.length" class="mt-3 grid gap-2 text-[12.5px]">
          <li v-for="row in earnings.items" :key="row.id" class="flex flex-wrap items-baseline gap-x-2 border-b border-border pb-2 last:border-0">
            <span class="font-medium">{{ row.plugin_name || row.plugin_id || '插件收益' }}</span>
            <span class="text-muted-foreground">{{ row.kind_label || row.kind || '' }} · {{ row.created_at?.slice(0, 10) }}</span>
            <span class="ml-auto font-medium" :class="row.points < 0 ? 'text-destructive' : ''">
              {{ row.points > 0 ? '+' : '' }}{{ row.points }} 积分
            </span>
            <span v-if="row.note" class="w-full text-muted-foreground">{{ row.note }}</span>
          </li>
        </ul>
        <p v-else class="mt-3 text-[12.5px] text-muted-foreground">暂无收益记录。付费生态开启并有人购买/使用后，这里逐笔对账。</p>
      </Panel>

      <Panel title="投诉与申诉" description="针对你插件的侵权投诉、你提交的投诉与申诉状态；申诉期间收益冻结，结论与依据对双方明示。">
        <p v-if="complaintsMessage" class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-400">
          {{ complaintsMessage }}
        </p>
        <ul v-if="complaints.length" class="grid gap-3">
          <li v-for="c in complaints" :key="c.id" class="grid gap-1 border-b border-border pb-3 last:border-0 last:pb-0">
            <p class="flex flex-wrap items-center gap-2 text-[13px] font-medium">
              {{ c.plugin_name || c.plugin_id }}
              <span class="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {{ c.reason_type === 'copyright' ? '侵权投诉' : '举报' }}
              </span>
              <span class="rounded-md border border-amber-500/40 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                {{ c.status_label || c.status }}
              </span>
            </p>
            <p v-if="c.detail" class="text-[12.5px] leading-relaxed text-muted-foreground">{{ c.detail }}</p>
            <p v-if="c.resolution" class="text-[12.5px] leading-relaxed text-muted-foreground">处理结论：{{ c.resolution }}</p>
            <div>
              <Button size="sm" @click="openAppeal(c)">提交申诉</Button>
            </div>
          </li>
        </ul>
        <p v-else class="py-4 text-center text-[13px] text-muted-foreground">暂无投诉记录。市场商品页常驻侵权投诉入口。</p>
        <template #footer>
          <p class="text-[11.5px] leading-relaxed text-muted-foreground">
            上架协议要点：著作权归作者，平台只拿分发/展示/审核/签名打包的非独占授权；
            第三方素材责任在作者；重复侵权梯度处置（警告下架 → 暂停上架 → 封禁市场作者权限）。
          </p>
        </template>
      </Panel>
    </div>

    <PluginAuditPanel />

    <Dialog
      v-model="submitOpen"
      class="sm:max-w-lg"
      :title="submitItem ? `提交上架审核 · ${submitItem.name}` : '提交上架审核'"
      description="定价作者定、平台只设上下限与抽成；改价只影响新购。付费插件走付费专项审核。"
    >
      <div class="grid gap-3">
        <Label label="价格模式">
          <Select v-model="submitForm.mode">
            <option value="free">免费</option>
            <option value="buyout">积分买断</option>
            <option value="per_use">按次使用积分</option>
          </Select>
        </Label>
        <Label v-if="submitForm.mode === 'buyout'" label="买断价（积分）">
          <Input v-model="submitForm.points_price" size="sm" type="number" placeholder="如 600" />
        </Label>
        <Label v-if="submitForm.mode === 'per_use'" label="按次单价（积分）">
          <Input v-model="submitForm.per_use_points" size="sm" type="number" placeholder="如 20" />
        </Label>
        <div class="grid gap-3 sm:grid-cols-2">
          <Label label="会员门槛">
            <Select v-model="submitForm.member_tier">
              <option value="none">不挂会员</option>
              <option value="member">会员免费装</option>
              <option value="pro">Pro 会员免费装</option>
            </Select>
          </Label>
          <Label label="试用天数（0=无试用）">
            <Input v-model="submitForm.trial_days" size="sm" type="number" placeholder="7" />
          </Label>
        </div>
        <Label label="更新说明">
          <Textarea v-model="submitForm.changelog" :rows="3" placeholder="这个版本改了什么，新增权限要写清" />
        </Label>
        <p class="text-[12px] leading-relaxed text-muted-foreground">
          免费插件不得中途改挂会员/积分收回已装授权；已装用户保留、只对新装生效。
          付费生态未开启时付费定价可先声明审核，开通后才可购买。
        </p>
        <p v-if="submitError" class="text-[12.5px] text-destructive">{{ submitError }}</p>
      </div>
      <template #footer>
        <Button size="sm" variant="ghost" :disabled="busy" @click="submitOpen = false">取消</Button>
        <Button size="sm" variant="primary" :disabled="busy" @click="doSubmit">
          {{ busy ? '提交中…' : '提交审核' }}
        </Button>
      </template>
    </Dialog>

    <Dialog v-model="appealOpen" class="sm:max-w-lg" title="提交申诉" description="提交授权证明或修改说明；申诉期间收益冻结，平台结论会明示依据。">
      <div class="grid gap-3">
        <Label label="申诉说明 *">
          <Textarea v-model="appealForm.detail" :rows="4" placeholder="说明权利来源或已做的修改" />
        </Label>
        <Label label="证明材料链接（可选）">
          <Input v-model="appealForm.proof_ref" size="sm" placeholder="https://…" />
        </Label>
        <p v-if="appealError" class="text-[12.5px] text-destructive">{{ appealError }}</p>
      </div>
      <template #footer>
        <Button size="sm" variant="ghost" :disabled="busy" @click="appealOpen = false">取消</Button>
        <Button size="sm" variant="primary" :disabled="busy || !appealForm.detail.trim()" @click="doAppeal">
          {{ busy ? '提交中…' : '提交申诉' }}
        </Button>
      </template>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
/**
 * 作者工作台（§6/§11.4/§12.2/§13.4）：L2 脚本创建编辑、提交上架审核状态、
 * 作者收益（积分+会员池）与审计视图、侵权投诉入口状态与申诉。
 * 审计复用 PluginAuditPanel（作者/用户双视图）。
 */
import type {
  PluginAuthorEarnings,
  PluginAuthorPlugin,
  PluginReportItem,
} from '~/types/plugin';

definePageMeta({ title: '插件开发' });

const market = usePluginMarket();
const mine = ref<PluginAuthorPlugin[]>([]);
const message = ref('');
const loading = ref(true);
const editing = ref<PluginAuthorPlugin | null>(null);
const scriptOpen = ref(false);
const createOpen = ref(false);
const earnings = ref<PluginAuthorEarnings>({ items: [], member_pool: null });
const complaints = ref<PluginReportItem[]>([]);
const complaintsMessage = ref('');
const busy = ref(false);
const submitOpen = ref(false);
const submitItem = ref<PluginAuthorPlugin | null>(null);
const submitError = ref('');
const submitForm = reactive({
  mode: 'free',
  points_price: '',
  per_use_points: '',
  member_tier: 'none',
  trial_days: '0',
  changelog: '',
});
const appealOpen = ref(false);
const appealItem = ref<PluginReportItem | null>(null);
const appealError = ref('');
const appealForm = reactive({ detail: '', proof_ref: '' });

const reviewLabel = (status?: string) =>
  ({
    draft: '草稿 · 自用',
    pending: '审核中',
    approved: '已通过待上架',
    rejected: '已驳回',
    listed: '已上架',
    delisted: '已下架',
    revoked: '版本已吊销',
  })[status ?? 'draft'] ?? status ?? '草稿 · 自用';
const reviewTone = (status?: string) => {
  if (status === 'listed' || status === 'approved')
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
  if (status === 'rejected' || status === 'revoked' || status === 'delisted')
    return 'border-destructive/30 bg-destructive/10 text-destructive';
  if (status === 'pending')
    return 'border-amber-500/40 bg-amber-400/15 text-amber-700 dark:text-amber-300';
  return 'border-border text-muted-foreground';
};

const openScript = (item: PluginAuthorPlugin | null) => {
  editing.value = item;
  scriptOpen.value = true;
};
const onSaved = async () => {
  scriptOpen.value = false;
  editing.value = null;
  await loadMine();
};
const onCreated = async () => {
  createOpen.value = false;
  await loadMine();
};

const openSubmit = (item: PluginAuthorPlugin) => {
  submitItem.value = item;
  submitError.value = '';
  submitForm.mode = item.pricing?.mode ?? 'free';
  submitForm.points_price = item.pricing?.points_price ? String(item.pricing.points_price) : '';
  submitForm.per_use_points = item.pricing?.per_use_points ? String(item.pricing.per_use_points) : '';
  submitForm.member_tier = item.pricing?.member_tier ?? 'none';
  submitForm.trial_days = String(item.pricing?.trial_days ?? 0);
  submitForm.changelog = '';
  submitOpen.value = true;
};
const doSubmit = async () => {
  if (!submitItem.value || busy.value) return;
  const pricing: Record<string, any> = {
    mode: submitForm.mode,
    points_price: submitForm.mode === 'buyout' ? Number(submitForm.points_price) || null : null,
    per_use_points: submitForm.mode === 'per_use' ? Number(submitForm.per_use_points) || null : null,
    member_tier: submitForm.mode === 'free' ? 'none' : submitForm.member_tier,
    member_access: submitForm.member_tier === 'none' || submitForm.mode === 'free' ? 'none' : 'included',
    trial_days: Number(submitForm.trial_days) || 0,
  };
  if (pricing.mode === 'buyout' && !pricing.points_price && pricing.member_tier === 'none') {
    submitError.value = '积分买断要填买断价；会员单通道请选会员门槛。';
    return;
  }
  if (pricing.mode === 'per_use' && !pricing.per_use_points) {
    submitError.value = '按次使用积分要填单价，调用前明示、失败不扣费。';
    return;
  }
  busy.value = true;
  submitError.value = '';
  try {
    const r = await market.submitReviewForListing(
      submitItem.value.plugin_id,
      pricing,
      submitForm.changelog.trim(),
    );
    if (r.ok) {
      submitOpen.value = false;
      await loadMine();
    } else {
      submitError.value = r.message;
    }
  } finally {
    busy.value = false;
  }
};

const openAppeal = (item: PluginReportItem) => {
  appealItem.value = item;
  appealForm.detail = '';
  appealForm.proof_ref = '';
  appealError.value = '';
  appealOpen.value = true;
};
const doAppeal = async () => {
  if (!appealItem.value || busy.value) return;
  busy.value = true;
  appealError.value = '';
  try {
    const r = await market.appeal(appealItem.value.id, appealForm.detail.trim(), appealForm.proof_ref.trim());
    if (r.ok) {
      appealOpen.value = false;
      await loadComplaints();
    } else {
      appealError.value = r.message;
    }
  } finally {
    busy.value = false;
  }
};

const loadMine = async () => {
  const r = await market.loadAuthorMine();
  mine.value = r.items;
  message.value = r.message;
};
const loadComplaints = async () => {
  const [author, mineReports] = await Promise.all([market.loadAuthorComplaints(), market.loadMyReports()]);
  const byId = new Map<string, PluginReportItem>();
  for (const item of [...author.items, ...mineReports.items]) byId.set(item.id, item);
  complaints.value = [...byId.values()];
  complaintsMessage.value = author.message || mineReports.message;
};
onMounted(async () => {
  loading.value = true;
  try {
    await Promise.all([loadMine(), loadComplaints()]);
    earnings.value = await market.loadEarnings();
  } finally {
    loading.value = false;
  }
});
</script>
