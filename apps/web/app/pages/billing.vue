<template>
  <div class="grid gap-5">
    <div v-if="needLogin" class="flex flex-wrap items-center justify-between gap-3 rounded-[13px] border border-accent/40 bg-selected/50 p-4">
      <p class="text-[13px]"><b>请先登录</b><span class="ml-2 text-muted">登录后才能查看积分余额、开通会员与充值。</span></p>
      <Button variant="primary" size="sm" @click="navigateTo('/login')">去登录</Button>
    </div>
    <header class="rounded-[16px] border border-border bg-gradient-to-br from-paper to-selected/50 p-5 sm:p-7">
      <span class="flex items-center gap-2"><span class="font-mono text-[10.5px] uppercase tracking-wider text-accent">ACCOUNT &amp; CREDITS · 会员与积分</span><ScopeBadge scope="account" /></span>
      <h1 class="mt-1.5 font-serif text-[24px] font-bold leading-tight sm:text-[30px]">把会员特权、积分充值与透明计费，收在同一处。</h1>
      <p class="mt-2 max-w-3xl text-[12.5px] leading-relaxed text-muted">
        基础兑换 <b class="text-ink">¥1 = 10 积分</b> · 会员写稿统一 <b class="text-ink">2 积分 / 篇</b> · {{ wechatLabel }}深度长文按
        <b class="text-ink">正文 + 实际动态配图张数</b> 计费 · 平台原因失败自动退分。
      </p>
      <div class="mt-4 flex flex-wrap gap-2">
        <Button size="sm" @click="navigateTo('/referral')">邀请好友享 20% 现金返佣 →</Button>
        <Button size="sm" :disabled="busy" @click="load">{{ busy ? '刷新中…' : '刷新余额' }}</Button>
      </div>

      <div class="mt-4 grid gap-2.5 sm:grid-cols-3">
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">可用积分余额</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">实时计费已开启</span></div>
          <strong class="mt-1 block font-serif text-[22px]">{{ data?.balance ?? '—' }}<span class="ml-1 text-[12px] font-normal text-muted">积分</span></strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">提交任务前弹窗确认积分，平台失败自动原路退回。</p>
        </div>
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">当前会员身份</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">{{ data?.member ? '有效期内' : '尚未开通' }}</span></div>
          <strong class="mt-1 block font-serif text-[22px]">{{ data?.member?.label ?? '普通用户' }}</strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">{{ data?.member ? `会员期内写稿统一 2 积分 / 篇${data.member.expires_at ? ` · 到期 ${String(data.member.expires_at).slice(0, 10)}` : ''}` : '开通会员立享到账积分 + 写稿 2 积分/篇特权' }}</p>
        </div>
        <div class="rounded-[12px] border border-border bg-paper p-3.5">
          <div class="flex items-center justify-between gap-2"><span class="text-[12px] text-muted">会员写稿与长文单价</span><span class="rounded-full bg-selected px-2 py-0.5 text-[10.5px] text-muted">会员 5 折</span></div>
          <strong class="mt-1 block font-serif text-[22px]">2<span class="ml-1 text-[12px] font-normal text-muted">积分 / 篇</span></strong>
          <p class="mt-1 text-[11px] leading-relaxed text-muted">会员改写、原创、开头续写、{{ wechatLabel }}长文正文统一 2 积分/篇（写一篇扣 2 分）。</p>
        </div>
      </div>
    </header>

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

    <Tabs v-model="tab" :tabs="tabs" />

    <template v-if="tab === 'products'">
      <Panel title="01 月度创作会员套餐（含大额积分 + 写稿 2 积分/篇 + 多任务优先排队）" :description="`开通即刻到账对应积分，会员有效期内写稿及${wechatLabel}长文正文仅需 2 积分/篇；多任务并行排队优先级：高频创作会员（最高优先） ＞ 日常创作会员（优先处理） ＞ 普通用户（无排队优先级）。`">
        <div class="grid gap-3 sm:grid-cols-2">
          <article v-for="p in memberProducts" :key="p.sku" class="grid gap-2.5 rounded-[13px] border p-4" :class="p.featured ? 'border-accent bg-selected/40 shadow-sm' : 'border-border'">
            <div class="flex items-start justify-between gap-2">
              <h3 class="font-serif text-[15px] font-bold">{{ p.label }}</h3>
              <Badge :tone="p.featured ? 'accent' : 'muted'">{{ p.tag }}</Badge>
            </div>
            <div class="flex items-baseline gap-1.5">
              <strong class="font-serif text-[26px] leading-none">{{ yuan(p.amount) }}</strong><span class="text-[11.5px] text-muted">/ {{ p.days }} 天</span>
            </div>
            <p class="text-[12px] text-muted">到账 {{ p.credits.toLocaleString() }} 积分 · 享会员 2 积分/篇写稿</p>
            <ul class="grid gap-1 text-[11.5px] leading-relaxed text-ink/80">
              <li v-for="perk in p.perks" :key="perk" class="flex gap-1.5"><span class="text-accent">·</span><span>{{ perk }}</span></li>
            </ul>
            <Button variant="primary" :disabled="buying === p.sku" class="mt-1" @click="ask(p)">{{ buying === p.sku ? '下单中…' : '立即开通会员' }}</Button>
          </article>
        </div>
      </Panel>

      <Panel title="02 单次积分充值包（随用随充 · 长期有效）" :description="`可与会员权益叠加使用，适合补充全网采集、音视频转写、${wechatLabel}/${xhsLabel}动态配图与可复用知识库分析额度`">
        <div class="grid gap-3 sm:grid-cols-3">
          <article v-for="p in creditProducts" :key="p.sku" class="grid gap-2.5 rounded-[13px] border p-4" :class="p.featured ? 'border-accent bg-selected/40 shadow-sm' : 'border-border'">
            <div class="flex items-start justify-between gap-2">
              <h3 class="font-serif text-[15px] font-bold">{{ p.label }}</h3>
              <Badge :tone="p.featured ? 'accent' : 'muted'">{{ p.tag }}</Badge>
            </div>
            <div class="flex items-baseline gap-1.5">
              <strong class="font-serif text-[26px] leading-none">{{ yuan(p.amount) }}</strong><span class="text-[11.5px] text-muted">单次充值</span>
            </div>
            <p class="text-[12px] text-muted">到账 {{ p.credits.toLocaleString() }} 积分</p>
            <ul class="grid gap-1 text-[11.5px] leading-relaxed text-ink/80">
              <li v-for="perk in p.perks" :key="perk" class="flex gap-1.5"><span class="text-accent">·</span><span>{{ perk }}</span></li>
            </ul>
            <Button variant="primary" class="mt-1" :disabled="buying === p.sku" @click="ask(p)">{{ buying === p.sku ? '下单中…' : '立即充值' }}</Button>
          </article>
        </div>
      </Panel>
    </template>

    <Panel v-else-if="tab === 'prices'" title="积分消耗标准（动态与固定计费全览）" description="每次任务提交前均会弹窗显示准确积分 · 平台原因失败自动退回 · 重新查看或下载同一结果免费">
      <div class="grid gap-3">
        <div class="rounded-[13px] border border-border bg-selected/30 p-4">
          <h3 class="font-serif text-[14px] font-bold">动态计费规则说明（用多少算多少，拒绝捆绑高价）</h3>
          <div class="mt-2.5 grid gap-2.5 sm:grid-cols-3">
            <article v-for="d in dynamicRules" :key="d.title" class="grid gap-1 rounded-[10px] bg-paper p-3">
              <Badge tone="muted" class="w-fit">{{ d.tag }}</Badge>
              <h4 class="mt-0.5 text-[12.5px] font-semibold">{{ d.title }}</h4>
              <p class="font-mono text-[11px] text-accent">{{ d.formula }}</p>
              <p class="text-[11px] leading-relaxed text-muted">{{ d.desc }}</p>
            </article>
          </div>
        </div>

        <section v-for="g in priceGroups" :key="g.title" class="grid gap-2 rounded-[13px] border border-border p-4">
          <h3 class="flex flex-wrap items-center gap-2 font-serif text-[14px] font-bold">
            <span class="font-mono text-[10.5px] text-accent">{{ g.index }}</span>{{ g.title }}
            <span class="rounded-full bg-selected px-2 py-0.5 font-sans text-[10.5px] font-normal text-muted">{{ g.note }}</span>
          </h3>
          <div v-for="item in g.items" :key="item.name" class="grid gap-0.5 border-b border-border/60 pb-2 last:border-0 last:pb-0">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-[12.5px] font-medium">{{ item.name }}</span>
              <span class="rounded-full px-2 py-0.5 text-[11.5px] font-semibold" :class="item.highlight ? 'bg-accent/12 text-accent' : 'bg-selected text-muted'">{{ item.cost }}</span>
            </div>
            <small class="text-[11px] leading-relaxed text-muted">{{ item.desc }}</small>
          </div>
        </section>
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

    <Panel title="我的订单" description="最近的会员开通与积分充值订单，支付状态以此为准。">
      <div class="overflow-x-auto">
        <table class="w-full min-w-[640px] text-[12.5px]">
          <thead class="text-left text-[11px] uppercase tracking-wider text-muted">
            <tr class="border-b border-border"><th class="py-2">订单号</th><th>来源</th><th>金额</th><th>到账积分</th><th>状态</th><th>时间</th></tr>
          </thead>
          <tbody>
            <tr v-for="o in orders" :key="o.id ?? o.order_no" class="border-b border-border/60">
              <td class="py-2 font-mono text-[11.5px]">{{ o.order_no ?? '—' }}</td>
              <td>{{ sourceLabel(o.source) }}</td>
              <td>{{ yuan(o.amount ?? 0) }}</td>
              <td>{{ o.credits ?? '—' }}</td>
              <td><Badge :tone="o.status === 'paid' ? 'success' : o.status === 'pending' ? 'accent' : 'muted'">{{ statusLabel(o.status) }}</Badge></td>
              <td class="whitespace-nowrap">{{ (o.created_at ?? '').slice(0, 16).replace('T', ' ') }}</td>
            </tr>
            <tr v-if="!orders.length"><td colspan="6" class="py-6 text-center text-muted">{{ needLogin ? '请先登录后查看订单。' : '暂无订单，开通会员或充值后会显示在这里。' }}</td></tr>
          </tbody>
        </table>
      </div>
    </Panel>
  </div>

  <Dialog :model-value="!!pending" :title="payStep === 'paying' ? '等待支付确认' : '确认支付'" @update:model-value="(v:boolean)=>!v && closeDialog()">
    <div v-if="pending && payStep === 'confirm'" class="grid gap-2 text-[13px]">
      <div class="flex items-center justify-between"><span class="text-muted">套餐</span><span class="font-semibold">{{ pending.label }}</span></div>
      <div class="flex items-center justify-between"><span class="text-muted">应付金额</span><span class="font-semibold">{{ yuan(pending.amount) }}</span></div>
      <div class="flex items-center justify-between"><span class="text-muted">到账积分</span><span class="font-semibold">{{ pending.credits.toLocaleString() }} 积分</span></div>
      <div class="grid gap-1.5">
        <span class="text-muted">支付方式</span>
        <template v-if="paymentChannels.length">
          <label v-for="ch in paymentChannels" :key="ch.channel" class="flex cursor-pointer items-center gap-2 rounded-[8px] border px-3 py-2" :class="selectedChannel === ch.channel ? 'border-accent bg-selected/50' : 'border-border'">
            <input v-model="selectedChannel" type="radio" name="payment-channel" :value="ch.channel" class="accent-current">
            <span class="font-semibold">{{ ch.label || channelLabel(ch.channel) }}</span>
            <span v-if="ch.channel === 'mock'" class="text-[11.5px] text-accent">开发模式·模拟支付，不产生真实扣款</span>
          </label>
        </template>
        <p v-else class="rounded-[8px] bg-selected/60 px-3 py-2 text-[12px] leading-relaxed text-muted">支付渠道尚未配置，请联系管理员</p>
      </div>
      <p class="rounded-[8px] bg-selected/60 px-3 py-2 text-[12px] leading-relaxed text-muted">支付成功后积分立即到账，长期有效；会员权益按 30 天计算，到期不自动续费。</p>
    </div>
    <div v-else-if="pending && payStep === 'paying'" class="grid gap-2.5 text-[13px]">
      <div class="flex items-center justify-between"><span class="text-muted">订单号</span><span class="font-mono text-[12px]">{{ payingOrder?.order_no ?? payInfo?.order_no ?? '—' }}</span></div>
      <div class="flex items-center justify-between"><span class="text-muted">应付金额</span><span class="font-semibold">{{ yuan(payInfo?.amount ?? payingOrder?.amount ?? pending.amount) }}</span></div>
      <template v-if="payInfo?.mode === 'qr'">
        <div class="grid place-items-center gap-1 rounded-[10px] border border-border px-3 py-4">
          <QrCode
            v-if="payInfo.code_url"
            :text="payInfo.code_url"
            :size="200"
            :label="selectedChannel === 'alipay' ? '请用支付宝扫一扫付款' : '请用微信扫一扫付款'"
          />
          <span v-else class="text-[12px] text-muted">付款链接生成中，请稍候…</span>
        </div>
        <p class="break-all rounded-[8px] bg-selected/60 px-3 py-2 font-mono text-[11px] leading-relaxed text-muted">{{ payInfo.code_url }}</p>
        <Button variant="outline" size="sm" class="w-fit" @click="copy(payInfo.code_url, '付款链接已复制')">复制付款链接</Button>
      </template>
      <template v-else-if="payInfo?.mode === 'redirect'">
        <p class="rounded-[8px] bg-selected/60 px-3 py-2 text-[12px] leading-relaxed text-muted">已在新窗口打开支付页面，请在新窗口完成付款；若未打开，请点击下方按钮重新打开。</p>
        <Button variant="outline" size="sm" class="w-fit" @click="openRedirect">重新打开支付页面</Button>
      </template>
      <p class="text-[12px] leading-relaxed text-muted">{{ pollTimedOut ? '自动确认已超时，可点击「我已支付」手动查询，或稍后在「我的订单」查看状态。' : '正在等待支付结果确认，每 2.5 秒自动查询一次…' }}</p>
      <p class="text-[11.5px] leading-relaxed text-muted">关闭弹窗不会取消订单，可在下方「我的订单」查看状态。</p>
    </div>
    <template #footer>
      <div v-if="payStep === 'paying'" class="flex justify-end gap-2">
        <Button variant="outline" @click="closeDialog">关闭</Button>
        <Button variant="primary" :disabled="checking" @click="checkOrder(true)">{{ checking ? '查询中…' : '我已支付' }}</Button>
      </div>
      <div v-else class="flex justify-end gap-2">
        <Button variant="outline" @click="closeDialog">取消</Button>
        <Button variant="primary" :disabled="!paymentChannels.length || !selectedChannel || !!buying" @click="buy">{{ buying ? '下单中…' : selectedChannel === 'mock' ? '确认模拟支付' : '确认支付' }}</Button>
      </div>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { platformLabel } from '~/constants/catalog';

const wechatLabel = platformLabel('wechat');
const xhsLabel = platformLabel('xiaohongshu');
const videoAccountLabel = platformLabel('wechat_channels');
const douyinLabel = platformLabel('douyin');

const api = useApi();
const workspace = useWorkspace();
const data = ref<any>(null);
const ledger = ref<any[]>([]);
const tab = ref('products');
const busy = ref(false);
const ledgerLoading = ref(false);
const ledgerError = ref('');
const showLedgerSkeleton = useDeferredLoading(ledgerLoading);
const buying = ref('');
const needLogin = ref(false);
const orders = ref<any[]>([]);
const redeemCode = ref('');
const redeeming = ref(false);
const redeemResult = ref('');
const redeemOk = ref(false);

const tabs = [
  { key: 'products', label: '套餐与充值' },
  { key: 'prices', label: '积分消耗标准' },
  { key: 'ledger', label: '积分变动明细' },
];

const yuan = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

const PERKS: Record<string, { tag: string; featured?: boolean; perks: string[] }> = {
  creator: {
    tag: '日常主力',
    perks: [
      '到账 1,100 积分（价值 ¥110，含赠送 210 积分）',
      '会员期内写稿统一 2 积分 / 篇（改写 / 原创 / 开头续写）',
      `${wechatLabel}深度长文正文仅 2 积分 / 篇，配图按需动态计费（4 积分/张）`,
      '后台多任务并行排队时，享有「优先排队」特权（优先于普通用户处理）',
      '积分通用于转写、拆解、知识库分析、配图与 AI 复盘',
    ],
  },
  team: {
    tag: '高频首选 · 推荐',
    featured: true,
    perks: [
      '到账 1,800 积分（价值 ¥180，含赠送 410 积分，单分成本最低）',
      '会员期内写稿统一 2 积分 / 篇（改写 / 原创 / 开头续写）',
      `${wechatLabel}深度长文正文仅 2 积分 / 篇，配图按需动态计费（4 积分/张）`,
      '后台多任务并行排队时，享有「最高优先级极速插队」特权（优先于日常会员与普通用户处理）',
      '大额积分充足覆盖高频全网采集、多篇长文动态配图与团队复盘',
    ],
  },
  credits100: {
    tag: '新手体验',
    perks: ['到账 100 积分（基础兑换 ¥1 = 10 积分）', '适合首次体验链接提取转写、爆款拆解与单篇改写', '积分长期有效，平台原因失败自动原路退回积分'],
  },
  credits500: {
    tag: '加赠 50 积分',
    perks: ['到账 500 积分（基础 450 积分 + 赠送 50 积分）', '折算约 ¥0.90 / 10 积分，适合日常补充配图与转写额度', '积分长期有效，可与会员权益叠加使用'],
  },
  credits1200: {
    tag: '加赠 210 积分 · 划算',
    featured: true,
    perks: ['到账 1,200 积分（基础 990 积分 + 赠送 210 积分）', '折算约 ¥0.82 / 10 积分，高频生图与全网采集补充首选', '积分长期有效，可与会员 2 积分/篇写稿特权叠加使用'],
  },
};

const decorate = (p: any) => ({ ...p, tag: PERKS[p.sku]?.tag ?? '', featured: !!PERKS[p.sku]?.featured, perks: PERKS[p.sku]?.perks ?? [] });
const memberProducts = computed(() => (data.value?.products ?? []).filter((p: any) => p.kind === 'membership').map(decorate));
const creditProducts = computed(() => (data.value?.products ?? []).filter((p: any) => p.kind !== 'membership').map(decorate));

const dynamicRules = [
  { tag: '按实际内容动态计算', title: `${wechatLabel}深度长文（动态计费）`, formula: '正文（会员 2/篇）+ 实际配图张数 × 4', desc: '不捆绑高价套餐、不固定死 3 张配图。长文正文按普通写稿计费（会员仅 2 积分/篇，非会员 4 积分/篇）；配图张数根据文章内容、章节结构与篇幅动态规划（1~6 张）。' },
  { tag: '按条数动态计费', title: '可复用知识库全面分析', formula: '参与分析的素材条数 × 2（5~60 积分）', desc: '根据实际纳入分析的爆款作品/文稿数量动态计算，提炼跨作品共性钩子、骨架模板与行动清单（最低 5 积分，单次上限 60 积分）。' },
  { tag: '按时长动态计费', title: '链接提取与音视频转写', formula: '每 5 分钟 5 积分（向上取整）', desc: `支持${douyinLabel}、${xhsLabel}、${videoAccountLabel}及本地音视频文件。图文直提免费；音视频转写按系统探测的真实媒体时长计费。` },
];

const priceGroups = [
  {
    index: '01', title: `写稿与${wechatLabel}长文`, note: '核心创作',
    items: [
      { name: '会员写稿（改写 / 原创 / 开头续写）', cost: '2 积分 / 篇', highlight: true, desc: '会员写一篇扣 2 积分，直接明了，无日包套路' },
      { name: `${wechatLabel}深度长文（正文）`, cost: '2 积分 / 篇', highlight: true, desc: '非会员 4 积分/篇；仅收文稿费，不强制捆绑配图包' },
      { name: `${wechatLabel}长文动态配图`, cost: '4 积分 / 张', desc: '按文章内容与章节动态规划 1~6 张，实际生成几张扣几张（本地图解 0 积分）' },
      { name: '非会员单篇改写', cost: '4 积分 / 篇', desc: '未开通会员时，按单篇标准口播改写计费' },
      { name: '非会员按主题原创 / 开头续写 / 选题成稿', cost: '4 积分 / 篇', desc: '未开通会员时，按主题原创、开头续写或热点/爆款选题生成完整稿（与普通写稿同价）' },
      { name: '一键生成三版口播', cost: '12 积分 / 组', desc: '同一原稿一次产出 3 个不同切口版本，单版失败按比例自动退分' },
    ],
  },
  {
    index: '02', title: '选题、提取与知识库', note: '选题与素材',
    items: [
      { name: '今日选题推荐', cost: '0 积分', desc: '每日 07:00 平台统一采集 AI 自媒体热点，自动同步、查看和刷新均为 0 积分' },
      { name: `${douyinLabel} / ${xhsLabel} / ${videoAccountLabel}提取转写`, cost: '5 积分 / 5 分钟', desc: '按实际音视频时长每 5 分钟 5 积分向上取整；纯图文提取不扣转写分' },
      { name: '爆款文案拆解 / 爆款衍生', cost: '5 积分 / 次', desc: '拆解原作品钩子、结构与证据链，并生成可迁移衍生选题' },
      { name: '可复用知识库全面分析（动态）', cost: '2 积分 / 份', desc: '按实际勾选分析的可复用知识素材数量动态计算（最低 5 分，上限 60 分）' },
      { name: '全网关键词主动采集', cost: '2 积分 / 次请求', desc: '按实际标准检索请求次数计费（如 5 个词 × 3 平台 = 15 次 = 30 积分），未达标请求自动退分' },
    ],
  },
  {
    index: '03', title: '多端视觉与复盘诊断', note: '分发与复盘',
    items: [
      { name: `${xhsLabel}图文卡片配图（动态）`, cost: '4 积分 / 张', desc: '按实际生成的图卡张数动态计费，需要几张算几张' },
      { name: '数字人成片', cost: '会员 15 / 非会员 18 积分 / 条', desc: '数字人口播成片按条计费，会员 15 积分/条、非会员 18 积分/条' },
      { name: '文稿画面成片', cost: '0 积分（免费）', desc: '文稿转画面成片免费生成，不扣积分' },
      { name: 'AI 账号复盘分析报告', cost: '8 积分 / 份', desc: '提炼高表现作品共性规律、问题诊断与下周测试计划' },
      { name: '视频封面排版 / 报表导入 / 趋势看板', cost: '0 积分（免费）', desc: '本地视频封面设计、作品数据报表导入与复盘看板均免费使用' },
    ],
  },
];

const kindLabel = (k: string) =>
  ({ invite_bonus: '邀请赠送', charge: '消耗', refund: '退还', topup: '充值', order: '订单', commission: '返佣' } as Record<string, string>)[k] ?? k;

const channelLabel = (c: string) =>
  ({ wechat: '微信支付', alipay: '支付宝', mock: '模拟支付' } as Record<string, string>)[c] ?? c;

const statusLabel = (s: string) =>
  ({ pending: '待支付', paid: '已支付', closed: '已关闭', failed: '支付失败', cancelled: '已取消', canceled: '已取消', expired: '已过期', refunded: '已退款', refunding: '退款中', partial_refunded: '部分退款' } as Record<string, string>)[s] ?? s ?? '—';

const sourceLabel = (s: string) => {
  const key = String(s ?? '');
  const map: Record<string, string> = {
    membership: '会员开通', member: '会员开通', credits: '积分充值', credit: '积分充值',
    topup: '积分充值', recharge: '积分充值', order: '套餐购买', purchase: '套餐购买',
    manual: '管理员开通', admin: '管理员开通', admin_grant: '后台赠送', redeem: '兑换', activity: '活动', credits_topup: '积分充值', referral: '邀请奖励', invite: '邀请奖励',
  };
  if (map[key]) return map[key];
  if (key.includes('member')) return '会员开通';
  if (key.includes('credit') || key.includes('topup') || key.includes('recharge')) return '积分充值';
  return key || '套餐购买';
};

// 未登录时接口 401 且 message 含「请先登录」，两种信号都认
const isNeedLogin = (e: any) =>
  e?.status === 401 || e?.statusCode === 401 || e?.response?.status === 401 || String(e?.data?.message ?? e?.message ?? '').includes('请先登录');

const copy = async (text: string, msg: string) => {
  if (!text) { notify('暂无可复制内容'); return; }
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
  ledgerError.value = '';
  try {
    // 积分余额全局共享，但流水按当前工作台隔离
    const wid = workspace.value?.id ? `?workspace_id=${encodeURIComponent(workspace.value.id)}` : '';
    data.value = await api.get(`/billing${wid}`);
    needLogin.value = false;
    ledger.value = data.value?.ledger ?? [];
    if (Array.isArray(data.value?.orders)) {
      orders.value = data.value.orders;
    } else {
      // 快照未带 orders 时单独拉最近订单，失败不影响余额展示
      try { orders.value = (await api.get('/billing/orders'))?.orders ?? []; } catch { /* 忽略 */ }
    }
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

// —— 收银台：确认弹窗选渠道 → 建单 → 调 pay → 轮询查单 ——
const pending = ref<any>(null);
const payStep = ref<'confirm' | 'paying'>('confirm');
const selectedChannel = ref('');
const payingOrder = ref<any>(null);
const payInfo = ref<any>(null);
const checking = ref(false);
const pollTimedOut = ref(false);
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollDeadline = 0;
// 弹窗会话号：关闭弹窗后递增，作废在途的建单/查单回调，避免关掉后又被弹开
let paySession = 0;

const paymentChannels = computed<any[]>(() => {
  const channels = data.value?.payment_channels;
  if (Array.isArray(channels) && channels.length) return channels;
  // 后端只给了 mock_payment 标记、未下发渠道列表时，兜底合成模拟渠道
  if (data.value?.mock_payment) return [{ channel: 'mock', label: '模拟支付' }];
  return Array.isArray(channels) ? channels : [];
});

const stopPolling = () => {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
};

const closeDialog = () => {
  paySession += 1;
  stopPolling();
  pending.value = null;
  payStep.value = 'confirm';
  payingOrder.value = null;
  payInfo.value = null;
  pollTimedOut.value = false;
  buying.value = '';
};

const ask = (p: any) => {
  if (needLogin.value) { navigateTo('/login'); return; }
  paySession += 1;
  stopPolling();
  pending.value = p;
  payStep.value = 'confirm';
  payingOrder.value = null;
  payInfo.value = null;
  pollTimedOut.value = false;
  if (!paymentChannels.value.some((ch: any) => ch.channel === selectedChannel.value)) {
    selectedChannel.value = paymentChannels.value[0]?.channel ?? '';
  }
};

const finishPaid = async (credits: number) => {
  stopPolling();
  closeDialog();
  await load();
  notify(`支付成功，已到账 ${credits} 积分`);
};

const checkOrder = async (manual = false) => {
  const orderId = payingOrder.value?.id;
  if (!orderId || checking.value) return;
  const session = paySession;
  checking.value = true;
  try {
    const order = await api.get(`/billing/orders/${orderId}`);
    if (session !== paySession) return;
    if (order?.status === 'paid') {
      await finishPaid(order.credits ?? payingOrder.value?.credits ?? pending.value?.credits ?? 0);
    } else if (['closed', 'failed', 'cancelled', 'canceled', 'expired'].includes(order?.status)) {
      stopPolling();
      notify(order.status === 'failed' ? '支付失败，请重新下单' : '订单已关闭，请重新下单');
      payStep.value = 'confirm';
      payingOrder.value = null;
      payInfo.value = null;
      pollTimedOut.value = false;
      void load();
    } else if (manual) {
      notify('暂未查到支付结果，请完成支付后稍候再试');
      if (!pollTimer) startPolling();
    }
  } catch (e: any) {
    if (session !== paySession) return;
    if (isNeedLogin(e)) { needLogin.value = true; closeDialog(); notify('请先登录'); }
    else if (manual) notify(e.message ?? '查单失败，请稍后重试');
    // 轮询中的瞬时失败不打断、不刷屏，下一个周期继续查
  } finally {
    checking.value = false;
  }
};

const startPolling = () => {
  stopPolling();
  pollTimedOut.value = false;
  pollDeadline = Date.now() + 5 * 60 * 1000;
  pollTimer = setInterval(() => {
    if (Date.now() > pollDeadline) {
      stopPolling();
      pollTimedOut.value = true;
      notify('支付确认超时，可点击「我已支付」手动查询');
      return;
    }
    void checkOrder(false);
  }, 2500);
};

const openRedirect = () => {
  const url = payInfo.value?.redirect_url;
  if (!url) return;
  if (!window.open(url, '_blank', 'noopener')) notify('支付页面被浏览器拦截，请允许弹窗后点击「重新打开支付页面」');
};

const buy = async () => {
  const p = pending.value;
  if (!p || buying.value) return;
  if (!paymentChannels.value.length || !selectedChannel.value) { notify('支付渠道尚未配置，请联系管理员'); return; }
  const session = paySession;
  buying.value = p.sku;
  try {
    const order = await api.post('/billing/orders', { sku: p.sku });
    if (session !== paySession) return;
    const pay = await api.post(`/billing/orders/${order.id}/pay`, { channel: selectedChannel.value });
    if (session !== paySession) return;
    payingOrder.value = order;
    payInfo.value = pay;
    if (pay?.mode === 'mock' && pay?.status !== 'pending') {
      await finishPaid(order.credits ?? p.credits);
      return;
    }
    if (pay?.status === 'paid') {
      await finishPaid(order.credits ?? p.credits);
      return;
    }
    payStep.value = 'paying';
    if (pay?.mode === 'redirect') openRedirect();
    startPolling();
  } catch (e: any) {
    if (session !== paySession) return;
    if (isNeedLogin(e)) { needLogin.value = true; closeDialog(); notify('请先登录'); }
    else notify(e.message ?? '下单失败');
  } finally {
    if (session === paySession) buying.value = '';
  }
};

watch(() => workspace.value?.id, (id) => { if (id) load(); });
onMounted(load);
onUnmounted(stopPolling);
</script>
