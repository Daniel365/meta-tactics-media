<template>
  <div class="grid gap-5">
    <div v-if="needLogin" class="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-accent/40 bg-selected/50 p-4">
      <p class="text-[13px]"><b>请先登录</b><span class="ml-2 text-muted">登录后才能查看推广链接、返佣账本与绑定邀请人。</span></p>
      <Button variant="primary" size="sm" @click="navigateTo('/login')">去登录</Button>
    </div>
    <header class="rounded-[16px] border border-border bg-gradient-to-br from-paper to-selected/50 p-5 sm:p-7">
      <span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">PARTNER REWARDS · 邀请奖励</span>
      <h1 class="mt-1.5 font-serif text-[24px] font-bold leading-tight sm:text-[30px]">邀请同行好友使用{{ brandName }}，享首单 20% + 复购 10% 现金返佣。</h1>
      <p class="mt-2 max-w-3xl text-[12.5px] leading-relaxed text-muted">单级直推透明分佣：好友通过你的专属链接或推广码注册下单，按实际支付金额计算现金佣金，满 15 天自动解冻进入可结算余额。<template v-if="(data?.invite_bonus_credits ?? 0) > 0">好友绑定邀请人得 <b class="text-ink">{{ data.invite_bonus_credits }} 积分</b>。</template></p>
      <div class="mt-4"><Button size="sm" :disabled="busy" @click="load">{{ busy ? '刷新中…' : '刷新返佣数据' }}</Button></div>

      <div class="mt-4 grid gap-2.5 rounded-[12px] border border-border bg-paper p-3.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <label class="grid gap-1">
          <span class="text-[12px] text-muted">我的专属推广链接</span>
          <Input :model-value="data?.url ?? ''" readonly aria-label="我的专属推广链接" />
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="primary" @click="copy(data?.url, '推广链接已复制')">复制推广链接</Button>
          <Button @click="copy(data?.code, '推广码已复制')">复制推广码：{{ data?.code ?? '—' }}</Button>
          <span class="text-[11.5px] text-muted">已成功邀请 <b class="text-ink">{{ data?.invited_count ?? 0 }}</b> 人</span>
        </div>
      </div>

      <div class="mt-2.5 grid gap-2.5 sm:grid-cols-3">
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">好友首单现金返佣</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">首笔实付</span></div>
          <strong class="mt-1 block font-serif text-[22px]">20%</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">好友首次开通 ¥89 会员返 ¥17.80 · 开通 ¥139 会员返 ¥27.80</p>
        </div>
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">90 天内复购返佣</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">持续收益</span></div>
          <strong class="mt-1 block font-serif text-[22px]">10%</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">首单后 90 天内续费或充值享 10% 返佣（续费 ¥139 返 ¥13.90）</p>
        </div>
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">解冻与结算周期</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">月度打款</span></div>
          <strong class="mt-1 block font-serif text-[17px]">满 15 天解冻月结</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">支付满 15 天未退款自动转为可结算余额，按自然月统一打款结算</p>
        </div>
      </div>
    </header>

    <Panel title="我的返佣收益账本" :description="`推广码：${data?.code ?? '—'} · 累计邀请 ${data?.invited_count ?? 0} 位创作者`">
      <div class="grid gap-2.5 sm:grid-cols-3">
        <div class="rounded-[12px] border border-border p-3.5">
          <span class="text-[12px] text-muted">冻结中佣金（未满 15 天）</span>
          <strong class="mt-1 block font-serif text-[22px]">{{ yuan(data?.frozen_fen ?? 0) }}</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">订单支付满 15 天无退款后自动转入可结算余额</p>
        </div>
        <div class="rounded-[12px] border border-border p-3.5">
          <span class="text-[12px] text-muted">可结算现金余额</span>
          <strong class="mt-1 block font-serif text-[22px]">{{ yuan(data?.available_fen ?? 0) }}</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">已过 15 天观察期，将在月度结算时线下打款并登记回执</p>
        </div>
        <div class="rounded-[12px] border border-border p-3.5">
          <span class="text-[12px] text-muted">累计已结算金额</span>
          <strong class="mt-1 block font-serif text-[22px]">{{ yuan(data?.settled_fen ?? 0) }}</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">历史已完成打款结算的返佣总额</p>
        </div>
      </div>
    </Panel>

    <Panel title="套餐返佣金额测算与透明规则" description="仅设直接推荐人一级返佣，合规透明；所有会员与充值套餐均参与返佣">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[560px] text-[12.5px]">
          <caption class="pb-2 text-left text-[11px] text-muted">各套餐返佣金额对照表（按无优惠券全额实付测算）</caption>
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">好友购买套餐</th><th>套餐售价</th><th>首单返佣（20%）</th><th>90 天内复购返佣（10%）</th></tr>
          </thead>
          <tbody>
            <tr v-for="row in commissionRows" :key="row.name" class="border-b border-border/60">
              <td class="py-2">{{ row.name }}</td><td>{{ yuan(row.fen) }}</td><td class="font-semibold text-accent">{{ yuan(row.first) }}</td><td>{{ yuan(row.repeat) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="mt-3 grid gap-2.5 sm:grid-cols-3">
        <article v-for="r in rules" :key="r.title" class="grid gap-1 rounded-[10px] bg-selected/40 p-3">
          <h4 class="text-[12.5px] font-semibold">{{ r.title }}</h4>
          <p class="text-[11px] leading-relaxed text-muted">{{ r.desc }}</p>
        </article>
      </div>
    </Panel>

    <Panel title="推广返佣明细" description="每一笔受邀好友订单与解冻状态">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[600px] text-[12.5px]">
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">下单日期</th><th>返佣金额与比例</th><th>已结算</th><th>当前状态</th><th>解冻时间</th></tr>
          </thead>
          <tbody>
            <tr v-if="showLedgerSkeleton"><td colspan="5" class="py-2"><SkeletonTable :rows="5" :cols="5" /></td></tr>
            <template v-else>
              <tr v-for="c in data?.commissions ?? []" :key="c.id" class="border-b border-border/60">
                <td class="py-2">{{ (c.created_at ?? '').slice(0, 10) }}</td>
                <td>{{ yuan(c.amount_fen) }} · {{ Math.round(c.rate * 100) }}%</td>
                <td>{{ yuan(c.settled_fen ?? 0) }}</td>
                <td><Badge :tone="c.status === 'frozen' ? 'muted' : 'success'">{{ c.status === 'frozen' ? '冻结中' : '可结算' }}</Badge></td>
                <td>{{ (c.unfreeze_at ?? '').slice(0, 10) }}</td>
              </tr>
              <tr v-if="!(data?.commissions ?? []).length"><td colspan="5" class="py-6 text-center text-muted">暂无返佣记录，复制上方专属推广链接分享给好友即可开始赚取现金返佣。</td></tr>
            </template>
          </tbody>
        </table>
      </div>

      <details class="mt-4 rounded-[10px] border border-border px-3.5 py-2.5">
        <summary class="cursor-pointer text-[12.5px] font-semibold">{{ data?.bound_inviter ? '已绑定邀请人' : '我有好友的推广码（绑定我的邀请人）' }}</summary>
        <template v-if="data?.bound_inviter">
          <p class="mt-1.5 text-[11.5px] text-muted">已绑定邀请人，绑定后不可更换，也不可再绑定其他推广码。</p>
        </template>
        <template v-else>
          <p class="mt-1.5 text-[11.5px] text-muted">仅限账号首次支付前绑定一次，绑定后不可更换，不能绑定自己。<template v-if="(data?.invite_bonus_credits ?? 0) > 0">绑定得 <b class="text-ink">{{ data.invite_bonus_credits }} 积分</b>。</template></p>
          <form class="mt-2 flex flex-wrap items-end gap-2" @submit.prevent="bindCode">
            <Label label="邀请人的推广码" class="w-full sm:w-64"><Input v-model="bindInput" placeholder="请输入推广码" /></Label>
            <Button type="submit" :disabled="!bindInput || binding">{{ binding ? '绑定中…' : '确认绑定' }}</Button>
          </form>
        </template>
      </details>
    </Panel>
  </div>
</template>

<script setup lang="ts">
const brandName = useAppConfig().brand.name;
const api = useApi();
const workspace = useWorkspace();
const data = ref<any>(null);
const busy = ref(false);
const ledgerLoading = ref(false);
const showLedgerSkeleton = useDeferredLoading(ledgerLoading);
const binding = ref(false);
const bindInput = ref('');
const needLogin = ref(false);

// 未登录时接口 401 且 message 含「请先登录」，两种信号都认
const isNeedLogin = (e: any) =>
  e?.status === 401 || e?.statusCode === 401 || e?.response?.status === 401 || String(e?.data?.message ?? e?.message ?? '').includes('请先登录');

const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

const commissionRows = [
  { name: '日常创作会员（30 天 · 1,100 积分）', fen: 8900, first: 1780, repeat: 890 },
  { name: '高频创作会员（30 天 · 1,800 积分）', fen: 13900, first: 2780, repeat: 1390 },
  { name: '体验充值（100 积分）', fen: 1000, first: 200, repeat: 100 },
  { name: '创作充值（500 积分）', fen: 4500, first: 900, repeat: 450 },
  { name: '常用充值（1,200 积分）', fen: 9900, first: 1980, repeat: 990 },
];

const rules = [
  { title: '① 关系绑定规则', desc: '好友通过你的推广链接注册，或在首次付费前手动填写你的推广码即可绑定；首次付款后不可补绑或更换，不可自我推荐。' },
  { title: '② 有效实付基数', desc: '返佣基数 = 微信支付实际付款金额 − 退款金额。0 元订单或纯赠分不消耗首单 20% 资格，好友第一笔真实付款才计为首单。' },
  { title: '③ 退款与冲回机制', desc: '15 天冻结期内若发生全额或部分退款，系统按原比例自动扣减未结算佣金；已结算订单发生退款则记为负数冲抵后续返佣。' },
];

const copy = async (text: string, msg: string) => {
  // 推广链接直接用后端返回的 url（已是配置域名），前端不拼域名
  if (!text) { notify(needLogin.value ? '请先登录' : '暂无可复制内容，请刷新后重试'); return; }
  try {
    await navigator.clipboard.writeText(text);
    notify(msg);
  } catch {
    notify('复制失败，请手动选择文本');
  }
};

const load = async () => {
  busy.value = true;
  ledgerLoading.value = true;
  try {
    data.value = await api.get('/billing/referral');
    needLogin.value = false;
  } catch (e: any) {
    if (isNeedLogin(e)) needLogin.value = true;
    else notify(e.message ?? '加载失败');
  } finally { busy.value = false; ledgerLoading.value = false; }
};

const bindCode = async () => {
  if (data.value?.bound_inviter) { notify('已绑定邀请人，不可再绑'); return; }
  if (needLogin.value) { notify('请先登录'); return; }
  binding.value = true;
  try {
    const res = await api.post('/billing/referral/bind', { code: bindInput.value.trim() });
    const inviteBonus = Number(res?.invite_bonus ?? 0);
    notify(inviteBonus > 0 ? `已绑定邀请人，获赠 ${inviteBonus} 积分` : '已绑定邀请人');
    bindInput.value = '';
    await load();
  } catch (e: any) {
    if (isNeedLogin(e)) { needLogin.value = true; notify('请先登录'); }
    else notify(e.message ?? '绑定失败');
  } finally {
    binding.value = false;
  }
};

watch(() => workspace.value?.id, (id) => { if (id) load(); });
onMounted(load);
</script>
