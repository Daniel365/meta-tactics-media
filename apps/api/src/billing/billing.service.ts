import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { StorageService, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '../storage/storage.service';
import { PRICES, MEMBER_PRICE, MEMBER_DIGITAL_HUMAN_PRICE, isMember } from '../common/pricing';
import {
  EntitlementError, consumeQuota, evaluateBenefitsCore, quoteForUser,
  parseJsonSafe, redeemCouponCore, refundQuota,
} from '../common/entitlements';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { ReferralService } from '../referral/referral.service';
import { PaymentService } from '../payment/payment.service';
import { CheckoutEntryService } from '../payment/checkout-entry.service';
import { buildLedgerEntry } from 'meta-payment-core';
import { DomainEventsService } from '../common/domain-events';
import { randomUUID, randomBytes } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const DEFAULT_CREDIT_PERKS = [
  '积分长期有效，不过期',
  '可与会员权益叠加使用',
  '平台原因失败自动退回积分',
];
const DEFAULT_DISPLAY_RULES = [
  '会员写稿 2 积分/篇，非会员 4 积分/篇',
  '公众号深度长文正文 2 积分/篇，配图按张计费',
  '实际动态配图张数计费，平台原因失败自动退分',
];

export type OrderStatus =
  | 'pending'
  | 'paid'
  | 'refunding'
  | 'refunded'
  | 'partial_refunded'
  | 'closed'
  | 'expired'
  | 'failed';

/**
 * 积分/订单组件。
 *
 * - 全部按真实登录用户计费（controller 用 AuthService.requireUserId 解析），
 *   不再硬编码演示账号；内部 charge/refund 按工作台 owner 归属扣分，
 *   旧调用方（成稿/封面/成片）无需改签名。
 * - 订单是支付事实源：建单快照商品与邀请人，支付成功履约事务内
 *   加积分/开通会员/计佣，重复回调与查单补单幂等。
 * - 渠道下单走支付组件适配器；无商户参数时渠道不可用，
 *   模拟支付（payment_mock_enabled，仅开发联调、生产恒关）不要求真实总开关，
 *   mock 履约不计邀请分佣；真实新单须 payment_enabled 总开关开启。
 */
@Injectable()
export class BillingService implements OnModuleInit {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly referral?: ReferralService,
    @Optional() private readonly payment?: PaymentService,
    @Optional() private readonly events?: DomainEventsService,
    @Optional() private readonly checkoutEntry?: CheckoutEntryService,
  ) {}

  onModuleInit() {
    // 支付回调验签通过后发 order.paid，这里订阅做履约（与查单补单共用幂等入口）
    this.events?.on('order.paid', (p) => {
      try {
        this.fulfillByOrderNo(String(p.orderNo ?? ''), Number(p.paidFen ?? 0), String(p.channel ?? ''), p.tradeNo);
      } catch (e) {
        this.logger.error(`order.paid fulfill failed: ${(e as Error).message}`);
        throw e;
      }
    });
  }

  /* ---------------- 账户 ---------------- */

  balance(userId: string = '') {
    return (
      this.db.get('SELECT * FROM balances WHERE user_id = ?', userId) ?? {
        user_id: userId,
        credits: 0,
        member_sku: null,
        member_expires_at: null,
      }
    );
  }

  private ensureBalance(userId: string) {
    const bal = this.balance(userId);
    if (!this.db.get('SELECT user_id FROM balances WHERE user_id = ?', userId)) {
      this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,0)', userId);
    }
    return bal;
  }

  isMemberUser(userId: string): boolean {
    const bal = this.balance(userId);
    return isMember({ sku: bal.member_sku, expires_at: bal.member_expires_at });
  }

  /** 开发演示回落开关（与 AuthService.devDemoFallback 同口径，默认关） */
  private devDemoFallback(): boolean {
    try {
      // DB（配置中心）> env DEV_DEMO_FALLBACK 回落 > 默认关，见 config-schemas
      return this.config?.getBool('security.dev_demo_fallback')
        ?? (process.env.DEV_DEMO_FALLBACK === '1' || process.env.DEV_DEMO_FALLBACK === 'true');
    } catch {
      return false;
    }
  }

  /**
   * 工作台 owner（内部扣分归属）。
   * 收紧（2026-12-23）：解析不到 owner 不再回落演示账号——空 workspace / 演示工作台
   * 仅在开发演示开关开启时归演示账号，否则返回 ''，由 charge/refund 明确报错不扣费，
   * 避免真实用户的扣分/退款静默记到演示账号头上。
   */
  ownerOfWorkspace(workspaceId?: string): string {
    if (!workspaceId || workspaceId === DEMO_WORKSPACE_ID) {
      return this.devDemoFallback() ? DEMO_USER_ID : '';
    }
    const row =
      this.db.get(
        "SELECT user_id FROM members WHERE workspace_id=? AND role='owner' ORDER BY rowid LIMIT 1",
        workspaceId,
      ) ?? this.db.get('SELECT owner_id AS user_id FROM workspaces WHERE id=?', workspaceId);
    return row?.user_id ?? '';
  }

  balanceForWorkspace(workspaceId?: string) {
    const owner = this.ownerOfWorkspace(workspaceId);
    // 解析不到 owner 回零余额视图，不冒充演示账号余额
    return owner
      ? this.balance(owner)
      : { user_id: '', credits: 0, member_sku: null, member_expires_at: null };
  }

  /** charge/refund 共用：owner 解析不到明确报错，绝不回落演示账号扣/退分 */
  private requireOwner(userId: string | undefined, workspaceId: string): string {
    const owner = userId || this.ownerOfWorkspace(workspaceId);
    if (!owner) {
      throw new BadRequestException(
        '无法解析工作台 owner（workspace 不存在或无 owner），未扣费；请确认 workspace_id 或先登录',
      );
    }
    return owner;
  }

  /** 模拟支付有效值：开关开且非生产（生产忽略 DB/env PAYMENT_MOCK 开启） */
  mockPaymentEnabled(): boolean {
    if (process.env.NODE_ENV === 'production') return false;
    try {
      // canonical DB > 旧 DB > env PAYMENT_MOCK 回落 > 默认关（配置中心双读）
      return this.config?.getBool('payment_mock_enabled') ?? process.env.PAYMENT_MOCK === '1';
    } catch {
      return false;
    }
  }

  /** 真实支付总开关：关时真实渠道不可新下单，履约/退款执行不受影响 */
  realPaymentEnabled(): boolean {
    try {
      return this.payment?.realPaymentEnabled()
        ?? this.config?.getBool('payment_enabled')
        ?? false;
    } catch {
      return false;
    }
  }

  /** 退款需审核：开时用户申请进待审，关时直执行（管理员直退不受限制） */
  refundRequiresReview(): boolean {
    try {
      return this.config?.getBool('payment_refund_requires_review') ?? true;
    } catch {
      return true;
    }
  }

  private orderTimeoutMinutes(): number {
    const n = this.config?.getNumber('payment_order_timeout_minutes') ?? 30;
    return Number.isFinite(n) ? Math.min(1440, Math.max(5, Math.round(n))) : 30;
  }

  /* ---------------- 快照 / 报价 ---------------- */

  /** GET /api/billing */
  snapshot(userId: string, workspaceId?: string) {
    this.expireStaleOrders(userId);
    const bal = this.ensureBalance(userId);
    const memberActive = isMember({ sku: bal.member_sku, expires_at: bal.member_expires_at });
    const memberProduct = bal.member_sku
      ? this.db.get('SELECT label FROM products WHERE sku = ?', bal.member_sku)
      : null;
    const member = bal.member_sku
      ? { sku: bal.member_sku, label: memberProduct?.label ?? bal.member_sku, expires_at: bal.member_expires_at, active: memberActive }
      : null;
    const creditPerks = this.configStringArray('billing.credit_perks', DEFAULT_CREDIT_PERKS);
    const displayRules = this.configStringArray('billing.display_rules', DEFAULT_DISPLAY_RULES);
    const products = this.db
      .all('SELECT * FROM products WHERE enabled = 1 ORDER BY sort_order')
      .map((p) => ({
        sku: p.sku,
        kind: p.kind,
        label: p.label,
        amount: p.amount_fen,
        credits: p.credits,
        days: p.days,
        enabled: !!p.enabled,
        sort_order: p.sort_order,
        badge: p.badge,
        highlight: !!p.highlight,
        benefits: this.productBenefits(p.sku),
        description: p.description || '',
        original_amount: p.original_amount_fen || null,
        credit_perks: p.kind === 'credits' ? creditPerks : [],
        // 契约 1.2：服务端在渲染可购买目录时签发 entry_token，
        // 前端只透传令牌，entry_source 由后端 quote 时派生（伪造记 unknown 不阻断）
        checkout_entry: this.checkoutEntry?.issue({
          entry_source: p.kind === 'membership' ? 'billing_membership' : 'billing_points',
          intent_type: 'product_sku',
          subject_type: 'sku',
          subject_id: p.sku,
          user_id: userId,
        }) ?? null,
      }));
    const ledger = this.ledger(userId, undefined, workspaceId).slice(0, 50);
    const channels = this.payment?.availableChannels() ?? (this.mockPaymentEnabled() ? [{ channel: 'mock', label: '模拟支付（开发模拟）' }] : []);
    const today = new Date().toISOString().slice(0, 10);
    const benefits = this.benefitState(userId);
    const dynamicPrices: Record<string, number> = { ...PRICES };
    for (const [k, v] of Object.entries(benefits.prices)) {
      if (v.base_price !== null) dynamicPrices[k] = v.base_price;
    }
    return {
      enabled: true,
      mode: channels.some((c: any) => c.channel === 'wechat') ? 'wechat' : channels[0]?.channel ?? 'none',
      balance: bal.credits,
      member,
      is_member: memberActive,
      daily: { date: today, used: 0, limit: 5, active: true, eligible: true },
      products,
      catalog_revision: 1,
      // 价格读扣分表（后台改价即时生效），无行回落种子价
      prices: dynamicPrices,
      member_prices: {
        writing: benefits.prices.writing?.member_price ?? MEMBER_PRICE,
        digital_human: benefits.prices.digital_human?.member_price ?? MEMBER_DIGITAL_HUMAN_PRICE,
      },
      feature_prices: benefits.prices,
      feature_price_rows: this.featurePriceRows(),
      display_rules: displayRules,
      feature_access: benefits.feature_access,
      quotas: benefits.quotas,
      daily_quota: benefits.daily_quota,
      redeem_enabled: this.redeemEnabled(),
      digital_human_billing_mode: this.digitalBillingMode(),
      ledger,
      orders: this.listOrders(userId).slice(0, 20),
      pending: [] as any[],
      trial: null,
      payment_channels: channels,
      payment_enabled: this.realPaymentEnabled(),
      mock_payment: this.mockPaymentEnabled(),
      cashier_enabled: this.payment?.cashierEnabled() ?? true,
      payment_ready: channels.length > 0,
    };
  }

  /** 报价与扣分同源：扣分表 + 权益求值 + 旗舰档位系数（params.scene/model_external_id 可选） */
  quote(userId: string, body: { kind: string; params?: any }) {
    const params = body.params ?? {};
    return quoteForUser(this.db, userId, body.kind, params, {
      scene: params.scene ? String(params.scene) : undefined,
      modelExternalId: params.model_external_id ?? params.model ?? null,
    });
  }

  /* ---------------- 权益 / 额度 / 兑换码 ---------------- */

  /** 商品权益展示：product_benefits JOIN benefit_templates，按绑定顺序生成中文文案 */
  private productBenefits(productSku: string): Array<{
    code: string;
    name: string;
    type: string;
    value_kind: string;
    display_text: string;
    sort_order: number;
  }> {
    try {
      const rows = this.db.all<any>(
        `SELECT t.code, t.name, t.type, t.value_kind, t.config_json, pb.sort_order
         FROM product_benefits pb
         JOIN benefit_templates t ON t.id = pb.benefit_id
         WHERE pb.product_sku = ? AND t.enabled = 1
         ORDER BY pb.sort_order, t.sort_order`,
        productSku,
      );
      if (!rows?.length) return [];
      const featurePrices = this.displayFeaturePrices();
      return rows.map((row) => ({
        code: row.code,
        name: row.name,
        type: row.type,
        value_kind: row.value_kind,
        display_text: this.benefitDisplayText(
          row.name,
          row.type,
          row.value_kind,
          parseJsonSafe<Record<string, any>>(row.config_json, {}),
          featurePrices,
        ),
        sort_order: row.sort_order ?? 0,
      }));
    } catch {
      return [];
    }
  }

  /** 展示用 feature_prices 标签与单位（与权益求值互不干扰） */
  private displayFeaturePrices(): Record<string, { label: string; unit: string }> {
    const out: Record<string, { label: string; unit: string }> = {};
    try {
      for (const row of this.db.all<any>('SELECT feature_key, label, unit FROM feature_prices WHERE enabled = 1')) {
        out[row.feature_key] = { label: row.label ?? row.feature_key, unit: row.unit ?? '' };
      }
    } catch { /* 表未就绪时按原值兜底 */ }
    return out;
  }

  /** 计费标准表格用：扣分表全量行（含标签/单位/排序/是否展示），后台改价即时生效 */
  private featurePriceRows(): Array<{
    feature_key: string;
    label: string;
    base_price: number;
    member_price: number;
    unit: string;
    show_in_table: boolean;
    sort_order: number;
    enabled: boolean;
  }> {
    try {
      const rows = this.db.all<any>('SELECT * FROM feature_prices ORDER BY sort_order, feature_key');
      return (rows ?? []).map((r) => ({
        feature_key: r.feature_key,
        label: r.label ?? r.feature_key,
        base_price: r.base_price ?? 0,
        member_price: r.member_price ?? r.base_price ?? 0,
        unit: r.unit ?? '次',
        show_in_table: r.show_in_table !== 0,
        sort_order: r.sort_order ?? 0,
        enabled: r.enabled !== 0,
      }));
    } catch {
      return [];
    }
  }

  /** 权益 config → 人读文案；未知类型回落到模板名 */
  private benefitDisplayText(
    name: string,
    type: string,
    value_kind: string,
    config: Record<string, any>,
    featurePrices: Record<string, { label?: string; unit?: string }>,
  ): string {
    void type;
    const cfg = config ?? {};
    switch (value_kind) {
      case 'fixed_price': {
        const key = String(cfg.feature_key ?? '');
        const price = Number(cfg.price ?? 0);
        const label = featurePrices[key]?.label || key || name;
        const unit = featurePrices[key]?.unit ?? '';
        return `${label} ${Number.isFinite(price) ? price : 0} 积分${unit ? `/${unit}` : ''}`;
      }
      case 'level':
        return `优先排队（等级 ${cfg.level ?? 1}）`;
      case 'full_library': {
        const key = String(cfg.feature_key ?? '');
        const labels: Record<string, string> = {
          digital_human: '数字人',
          voice: '音色',
          custom_assets: '自加数字人/音色资产',
        };
        return `${labels[key] || key || name}全库可用`;
      }
      case 'monthly_quota': {
        const key = String(cfg.quota_key ?? '');
        const quotaLabels: Record<string, string> = {
          digital_human_minutes: '数字人生成',
          tts_chars: 'TTS 字数',
        };
        const unitLabels: Record<string, string> = { minutes: '分钟', chars: '字' };
        const unit = String(cfg.unit ?? '');
        return `${quotaLabels[key] || key || name} 每月 ${cfg.monthly_limit ?? 0} ${unitLabels[unit] || unit}`.trim();
      }
      default:
        return name;
    }
  }

  /** 读 JSON string[] 动态配置；未配置或配置异常时回落默认值 */
  private configStringArray(key: string, fallback: string[]): string[] {
    try {
      const value = this.config?.get(key);
      if (Array.isArray(value)) {
        return value.filter((v): v is string => typeof v === 'string');
      }
    } catch { /* 配置未就绪用默认 */ }
    return [...fallback];
  }

  private configNumber(key: string, fallback: number): number {
    try {
      const n = this.config?.getNumber(key);
      return Number.isFinite(n) && (n as number) >= 0 ? (n as number) : fallback;
    } catch {
      return fallback;
    }
  }

  /** 权益求值（扣分表有效价 + feature_access 全库 + 月额度剩余），配置额度作会员/非会员兜底 */
  benefitState(userId: string) {
    return evaluateBenefitsCore(this.db, userId, {
      memberQuota: {
        digital_human_minutes: this.configNumber('membership.digital_human_monthly_minutes', 60),
        tts_chars: this.configNumber('membership.tts_monthly_chars', 50_000),
      },
      nonmemberQuota: {
        digital_human_minutes: this.configNumber('membership.nonmember_digital_human_monthly_minutes', 5),
        tts_chars: this.configNumber('membership.nonmember_tts_monthly_chars', 5_000),
      },
    });
  }

  /** quota（默认，月额度制）/ credits（切回 15/18 积分制，读扣分表） */
  digitalBillingMode(): 'quota' | 'credits' {
    try {
      return this.config?.getString('feature.digital_human_billing_mode') === 'credits'
        ? 'credits'
        : 'quota';
    } catch {
      return 'quota';
    }
  }

  redeemEnabled(): boolean {
    try {
      return this.config?.getBool('feature.redeem_enabled') ?? true;
    } catch {
      return true;
    }
  }

  /**
   * 扣数字人/TTS 月额度（同一 reference 幂等）。先校验两项都够再扣，
   * 第二项失败时退回第一项，避免半扣。超额抛 402 带剩余量。
   */
  consumeProductionQuota(userId: string, reference: string, minutes: number, ttsChars: number) {
    const state = this.benefitState(userId);
    const charged: string[] = [];
    try {
      const dh = consumeQuota(this.db, {
        userId, quotaKey: 'digital_human_minutes', amount: minutes,
        limit: state.quotas.digital_human_minutes.limit, reference, label: '数字人口播成片',
      });
      if (minutes > 0) charged.push('digital_human_minutes');
      const tts = consumeQuota(this.db, {
        userId, quotaKey: 'tts_chars', amount: ttsChars,
        limit: state.quotas.tts_chars.limit, reference, label: '数字人口播配音',
      });
      return { digital_human_minutes: dh, tts_chars: tts, quotas: this.benefitState(userId).quotas };
    } catch (e) {
      if (charged.length) refundQuota(this.db, reference);
      if (e instanceof EntitlementError) {
        const err: any = new BadRequestException(e.message);
        err.status = e.status;
        err.response = { statusCode: e.status, code: e.code, message: e.message };
        throw err;
      }
      throw e;
    }
  }

  /** 失败/取消退额度（幂等，reference = 成片任务 id） */
  refundProductionQuota(reference: string) {
    return refundQuota(this.db, reference);
  }

  private redeemAttempts = new Map<string, number[]>();

  /** 兑换码限频：单用户 10 分钟内尝试上限（配置 security.coupon_redeem_max_attempts，默认 10） */
  private assertRedeemRate(userId: string) {
    const max = Math.max(1, Math.floor(this.configNumber('security.coupon_redeem_max_attempts', 10)));
    const cutoff = Date.now() - 10 * 60_000;
    const list = (this.redeemAttempts.get(userId) ?? []).filter((t) => t > cutoff);
    if (list.length >= max) {
      const err: any = new BadRequestException('兑换尝试过于频繁，请 10 分钟后再试');
      err.status = 429;
      err.response = { statusCode: 429, code: 'COUPON_RATE_LIMITED', message: '兑换尝试过于频繁，请 10 分钟后再试' };
      throw err;
    }
    list.push(Date.now());
    this.redeemAttempts.set(userId, list);
  }

  /**
   * 用户侧兑换码兑换：鉴权在 controller，幂等/状态校验/入账在 redeemCouponCore。
   * 发积分或会员天数 + ledger 快照；同码同人重复兑换不重复发放。
   */
  redeemCoupon(userId: string, body: { code?: string }) {
    if (!this.redeemEnabled()) throw new BadRequestException('兑换码功能暂未开启');
    this.assertRedeemRate(userId);
    let defaultSku = 'creator';
    try {
      defaultSku = this.config?.getString('membership.coupon_default_sku') || 'creator';
    } catch { /* 配置未就绪用默认 */ }
    try {
      const result = redeemCouponCore(this.db, userId, String(body?.code ?? ''), {
        defaultMemberSku: defaultSku,
      });
      return { ...result, quotas: this.benefitState(userId).quotas };
    } catch (e) {
      if (e instanceof EntitlementError) {
        const err: any = new BadRequestException(e.message);
        err.status = e.status;
        err.response = { statusCode: e.status, code: e.code, message: e.message };
        throw err;
      }
      throw e;
    }
  }

  /* ---------------- 订单 ---------------- */

  private newOrderNo(): string {
    const d = new Date();
    const stamp =
      `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}` +
      `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    return `MD${stamp}${randomBytes(4).toString('hex').toUpperCase()}`;
  }

  createOrder(userId: string, body: { sku: string; workspace_id?: string; catalog_revision?: number; expected_amount_fen?: number; idempotency_key?: string }) {
    const product = this.db.get('SELECT * FROM products WHERE sku = ? AND enabled = 1', body?.sku);
    if (!product) throw new NotFoundException('套餐不存在');
    // 不信任前端金额：只核对，实际金额永远取套餐表并锁定快照
    if (body?.expected_amount_fen !== undefined && body?.expected_amount_fen !== null
        && Math.round(Number(body.expected_amount_fen)) !== product.amount_fen) {
      const err: any = new BadRequestException(
        `价格已变化：页面显示 ${Math.round(Number(body.expected_amount_fen))} 分，当前定价 ${product.amount_fen} 分，请刷新确认后再下单`,
      );
      err.status = 409;
      err.response = { statusCode: 409, code: 'PRICE_CHANGED', message: err.message };
      throw err;
    }
    // 下单幂等：同幂等键返回既有订单，不重复建单
    const idem = String(body?.idempotency_key ?? '').trim().slice(0, 80);
    if (idem) {
      const existing = this.db.get(
        "SELECT * FROM orders WHERE user_id=? AND snapshot_json LIKE ? ORDER BY created_at DESC LIMIT 1",
        userId, `%"idempotency_key":"${idem}"%`,
      );
      if (existing) {
        return {
          id: existing.id, order_no: existing.order_no ?? existing.id, sku: existing.sku,
          source: existing.source, amount: existing.amount_fen, credits: existing.credits,
          status: existing.status, expires_at: existing.expires_at,
          payment_channels: this.payment?.availableChannels() ?? [],
          payment_enabled: this.realPaymentEnabled(), mock_payment: this.mockPaymentEnabled(), idempotent_replay: true,
        };
      }
    }
    this.expireStaleOrders(userId);
    const id = uid();
    const orderNo = this.newOrderNo();
    const source = product.kind === 'membership' ? 'membership' : 'credits_topup';
    const rel = this.db.get('SELECT inviter_id FROM referrals WHERE invitee_id = ?', userId);
    const expiresAt = new Date(Date.now() + this.orderTimeoutMinutes() * 60_000).toISOString();
    const snapshot = {
      sku: product.sku,
      kind: product.kind,
      label: product.label,
      amount_fen: product.amount_fen,
      credits: product.credits,
      days: product.days,
      idempotency_key: idem || undefined,
      // 契约 1.2 快照（snapshot_version=2，全下划线）；checkout confirm 时补 entry_source
      snapshot_version: 2,
      app_code: 'metadream',
      intent_type: 'product_sku',
      entry_source: 'unknown',
      acquisition_source: 'unknown',
    };
    this.db.run(
      `INSERT INTO orders
        (id,user_id,sku,amount_fen,credits,status,created_at,order_no,source,type,payable_fen,discount_fen,refund_fen,inviter_id,snapshot_json,workspace_id,expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      userId,
      product.sku,
      product.amount_fen,
      product.credits,
      'pending',
      now(),
      orderNo,
      source,
      'normal',
      product.amount_fen,
      0,
      0,
      rel?.inviter_id ?? null,
      JSON.stringify(snapshot),
      body?.workspace_id ?? null,
      expiresAt,
    );
    return {
      id,
      order_no: orderNo,
      sku: product.sku,
      source,
      amount: product.amount_fen,
      credits: product.credits,
      status: 'pending' as OrderStatus,
      expires_at: expiresAt,
      payment_channels: this.payment?.availableChannels() ?? [],
      payment_enabled: this.realPaymentEnabled(),
      mock_payment: this.mockPaymentEnabled(),
    };
  }

  private serializeOrder(o: any) {
    return {
      id: o.id,
      order_no: o.order_no ?? o.id,
      sku: o.sku,
      source: o.source ?? (o.sku ? 'credits_topup' : null),
      type: o.type ?? 'normal',
      amount: o.amount_fen,
      payable_fen: o.payable_fen ?? o.amount_fen,
      paid_fen: o.paid_fen ?? null,
      refund_fen: o.refund_fen ?? 0,
      credits: o.credits,
      status: o.status as OrderStatus,
      channel: o.channel ?? null,
      channel_trade_no: o.channel_trade_no ?? null,
      biz_order_no: o.order_no ?? o.id,
      intent_type: o.intent_type ?? 'product_sku',
      entry_source: o.entry_source ?? 'unknown',
      acquisition_source: o.acquisition_source ?? 'unknown',
      checkout_kind: o.checkout_kind ?? null,
      presentation: o.presentation ?? null,
      payment_no: o.payment_no ?? null,
      is_mock: o.channel === 'mock',
      fulfilled_at: o.fulfilled_at ?? null,
      created_at: o.created_at,
      paid_at: o.paid_at,
      closed_at: o.closed_at ?? null,
      expires_at: o.expires_at ?? null,
      refund_request: (() => {
        const pending = o.status === 'refunding' ? this.pendingRefundRequest(o.id) : null;
        return pending
          ? { id: pending.id, amount_fen: pending.amount_fen, status: 'pending', requested_at: pending.requested_at }
          : null;
      })(),
    };
  }

  listOrders(userId: string) {
    this.expireStaleOrders(userId);
    return this.db
      .all('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', userId)
      .map((o) => this.serializeOrder(o));
  }

  /** 超时关单（惰性执行：读订单/建单时扫，另可由定时任务调 expireStaleOrders() 全量） */
  expireStaleOrders(userId?: string) {
    try {
      // 契约 1.2：超时未付是 expired（未扣款可重新下单），与显式取消 closed 区分
      const sql = userId
        ? "UPDATE orders SET status='expired', closed_at=? WHERE user_id=? AND status='pending' AND expires_at IS NOT NULL AND expires_at <= ?"
        : "UPDATE orders SET status='expired', closed_at=? WHERE status='pending' AND expires_at IS NOT NULL AND expires_at <= ?";
      if (userId) this.db.run(sql, now(), userId, now());
      else this.db.run(sql, now(), now());
    } catch {
      /* 老库未补列时不阻塞主流程 */
    }
  }

  private ownedOrder(userId: string, id: string) {
    const order = this.db.get('SELECT * FROM orders WHERE id = ? OR order_no = ?', id, id);
    if (!order) throw new NotFoundException('订单不存在');
    if (order.user_id !== userId) throw new ForbiddenException('无权访问该订单');
    return order;
  }

  /**
   * 查单：归属校验 + 惰性关单；pending 且已选渠道时向渠道查单补单
   * （回调丢失兜底），渠道确认已付则走同一履约入口。
   */
  async orderStatus(userId: string, id: string) {
    this.expireStaleOrders(userId);
    let order = this.ownedOrder(userId, id);
    let channelSyncError: string | null = null;
    if (order.status === 'pending' && order.channel && order.channel !== 'mock' && this.payment) {
      try {
        // 契约 1.2：渠道商户订单号是 payment_no；存量订单无支付尝试时回落业务订单号
        const attempt = this.latestPaymentAttempt(order.order_no ?? order.id);
        const q = await this.payment.adapterFor(order.channel)
          .queryPayment(attempt?.payment_no ?? order.payment_no ?? order.order_no ?? order.id);
        if (q.status === 'paid') {
          this.fulfillPaidOrder(order, q.paidFen ?? order.payable_fen ?? order.amount_fen, order.channel, q.tradeNo);
          order = this.ownedOrder(userId, id);
        } else if (q.status === 'closed' || q.status === 'failed') {
          this.db.run('UPDATE orders SET status=?, closed_at=? WHERE id=?', q.status, now(), order.id);
          order = this.ownedOrder(userId, id);
        }
      } catch (e) {
        channelSyncError = '渠道状态同步失败，请稍后刷新（请勿重复支付）';
        this.logger.warn(`query channel order failed: ${(e as Error).message}`);
      }
    }
    return { ...this.serializeOrder(order), channel_sync_error: channelSyncError };
  }

  private tableExists(name: string): boolean {
    try {
      return !!this.db.get(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?", name,
      );
    } catch {
      return false;
    }
  }

  private latestPaymentAttempt(bizOrderNo: string): any | null {
    if (!this.tableExists('pay_payments')) return null;
    try {
      return this.db.get(
        `SELECT * FROM pay_payments WHERE app_code='metadream' AND biz_order_no=?
          ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        bizOrderNo,
      ) ?? null;
    } catch {
      return null;
    }
  }

  /** 支付尝试落账：履约成功后把 pending 尝试置 paid 并写流水（mock 不计收入） */
  private syncPaymentAttemptPaid(order: any, paidFen: number, channel: string, tradeNo?: string) {
    const bizNo = order.order_no ?? order.id;
    const attempt = this.latestPaymentAttempt(bizNo);
    if (!attempt) return;
    const ts = now();
    try {
      if (attempt.status === 'pending') {
        this.db.run(
          `UPDATE pay_payments SET status='paid', paid_amount_fen=?, channel_trade_no=?,
             paid_at=?, updated_at=? WHERE payment_no=?`,
          paidFen, tradeNo ?? attempt.channel_trade_no ?? null, ts, ts, attempt.payment_no,
        );
      }
      if (this.tableExists('orders')) {
        try {
          this.db.run('UPDATE orders SET payment_no=? WHERE id=?', attempt.payment_no, order.id);
        } catch { /* 老库无 payment_no 列时跳过 */ }
      }
      if (this.tableExists('pay_ledger_entries')) {
        const entry = buildLedgerEntry({
          ledger_entry_id: `LE${uid().slice(0, 24).toUpperCase()}`,
          app_code: 'metadream',
          biz_order_no: bizNo,
          payment_no: attempt.payment_no,
          entry_type: 'payment_paid',
          amount_fen: paidFen,
          channel: (attempt.channel ?? channel) as any,
          checkout_kind: attempt.checkout_kind ?? '',
          presentation: attempt.presentation ?? '',
          channel_trade_no: tradeNo ?? null,
          status_before: 'pending',
          status_after: 'paid',
          source: channel === 'mock' ? 'mock' : 'callback',
          remark: channel === 'mock' ? '模拟支付履约（不计收入、不分佣）' : null,
        });
        this.db.run(
          `INSERT INTO pay_ledger_entries
             (ledger_entry_id,app_code,biz_order_no,payment_no,refund_no,entry_type,direction,
              amount_fen,fee_amount_fen,currency,channel,checkout_kind,presentation,
              channel_trade_no,status_before,status_after,source,request_id,operator,
              occurred_at,recorded_at,remark,reversal_of)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          entry.ledger_entry_id, entry.app_code, entry.biz_order_no, entry.payment_no,
          entry.refund_no, entry.entry_type, entry.direction, entry.amount_fen,
          entry.fee_amount_fen, entry.currency, entry.channel, entry.checkout_kind,
          entry.presentation, entry.channel_trade_no, entry.status_before,
          entry.status_after, entry.source, entry.request_id, entry.operator,
          entry.occurred_at, entry.recorded_at, entry.remark, entry.reversal_of,
        );
      }
    } catch (e) {
      // 流水唯一约束挡重复入账属预期；落账失败不回滚已完成的履约
      this.logger.warn(`[payment] 支付尝试落账跳过：${(e as Error).message}`);
    }
  }

  /**
   * 收银台下单：选渠道 → 适配器下单返回二维码/跳转参数。
   * mock 渠道仅模拟支付有效时可用（开发模拟，不产生真实扣款、不计分佣）；
   * 真实渠道须总开关开启等 gate 全过（见 PaymentService.realChannelBlockReason）。
   */
  async payOrder(
    userId: string,
    id: string,
    body: { channel?: string; payment_params?: { openid?: string } } = {},
    // 仅服务端内部传入（checkout 适配器）：渠道商户订单号用 payment_no，
    // 绝不接受前端 body 里的渠道订单号
    internal: { channel_order_no?: string } = {},
  ) {
    this.expireStaleOrders(userId);
    const order = this.ownedOrder(userId, id);
    if (order.status === 'paid') return { ok: true, already: true, status: 'paid', order_no: order.order_no ?? order.id };
    if (order.status !== 'pending') throw new BadRequestException(`订单状态为 ${order.status}，不能支付`);
    const channel = String(body?.channel ?? '').trim() || (this.mockPaymentEnabled() ? 'mock' : '');
    if (!channel) throw new BadRequestException('支付渠道尚未配置，请联系管理员');
    const snapshot = this.parseSnapshot(order);

    if (channel === 'mock') {
      // mock 不要求真实总开关；生产恒关
      if (!this.mockPaymentEnabled()) {
        throw new BadRequestException(
          process.env.NODE_ENV === 'production'
            ? '生产环境禁止模拟支付（仅开发联调）'
            : '模拟支付未开启（仅开发联调，请联系管理员开启）',
        );
      }
      this.db.run('UPDATE orders SET channel=? WHERE id=?', 'mock', order.id);
      const fresh = this.ownedOrder(userId, id);
      this.fulfillPaidOrder(fresh, fresh.payable_fen ?? fresh.amount_fen, 'mock', `mock_${fresh.order_no ?? fresh.id}`);
      return { ok: true, mode: 'mock', status: 'paid', order_no: order.order_no ?? order.id, amount: order.amount_fen };
    }

    if (!this.payment) throw new BadRequestException('支付组件未就绪');
    // 真实新单 gate：总开关 + 渠道启用 + 必填齐全 + 结算接通，关闭时明示不假下单
    const block = this.payment.realChannelBlockReason(channel);
    if (block) throw new BadRequestException(block);
    const checkout = this.payment.checkoutInfo(channel);
    this.db.run('UPDATE orders SET channel=? WHERE id=?', channel, order.id);
    // 按后台配置的结算方式分发（扫码二维码/跳转收银台），不信任前端形态。
    // 渠道错误（如微信 NO_AUTH 产品未开通）透传人话并回 502，不再裸抛 500。
    let result;
    try {
      const channelOrderNo = internal.channel_order_no ?? order.order_no ?? order.id;
      result = await this.payment.createPayment(channel, {
        orderNo: channelOrderNo,
        amountFen: order.payable_fen ?? order.amount_fen,
        subject: snapshot.label ?? order.sku,
        // 透传只放 payment_no（适配器 attach/passback_params 同口径）
        description: channelOrderNo,
      });
    } catch (e) {
      const message = (e as Error).message || '渠道下单失败';
      this.logger.warn(`pay order ${order.order_no ?? order.id} via ${channel} failed: ${message}`);
      throw new BadGatewayException(message.replace(/^\[(wechat|alipay|payment)\]\s*/, ''));
    }
    return {
      ok: true,
      mode: result.mode,
      channel,
      checkout_kind: checkout.checkout_kind,
      checkout_label: checkout.checkout_label,
      code_url: result.codeUrl ?? null,
      redirect_url: result.redirectUrl ?? null,
      status: 'pending',
      order_no: order.order_no ?? order.id,
      amount: order.amount_fen,
      expires_at: order.expires_at ?? null,
    };
  }

  private parseSnapshot(order: any): any {
    try {
      return JSON.parse(order.snapshot_json || '{}');
    } catch {
      return {};
    }
  }

  /** 回调/查单入口：按订单号履约（金额核对在 fulfillPaidOrder 内） */
  fulfillByOrderNo(orderNo: string, paidFen: number, channel: string, tradeNo?: string) {
    let order = this.db.get('SELECT * FROM orders WHERE order_no = ? OR id = ?', orderNo, orderNo);
    if (!order && this.tableExists('pay_payments')) {
      // 契约 1.2：回调/查单带回的是 payment_no，反查业务订单履约
      const attempt = this.db.get(
        "SELECT biz_order_no FROM pay_payments WHERE app_code='metadream' AND payment_no=?",
        orderNo,
      );
      if (attempt) {
        order = this.db.get(
          'SELECT * FROM orders WHERE order_no = ? OR id = ?',
          attempt.biz_order_no, attempt.biz_order_no,
        );
      }
    }
    if (!order) throw new NotFoundException('订单不存在');
    return this.fulfillPaidOrder(order, paidFen, channel, tradeNo);
  }

  /**
   * 支付成功履约（幂等，单事务）：
   * 订单置 paid + 加积分 + 会员顺延/开通 + 账本 + 邀请计佣。
   * 已履约订单重复调用直接返回，不重复入账。
   */
  fulfillPaidOrder(order: any, paidFen: number, channel: string, tradeNo?: string) {
    if (order.status === 'paid' && order.fulfilled_at) return { ok: true, already: true };
    if (order.status === 'closed' || order.status === 'expired' || order.status === 'failed') {
      throw new BadRequestException(`订单已${order.status === 'closed' ? '关单' : order.status === 'expired' ? '过期' : '失败'}，不能履约`);
    }
    const payable = order.payable_fen ?? order.amount_fen;
    if (paidFen < payable) {
      throw new BadRequestException(`支付金额不符：应付 ${payable} 分，实付 ${paidFen} 分`);
    }
    const snapshot = this.parseSnapshot(order);
    const product = this.db.get('SELECT * FROM products WHERE sku = ?', order.sku);
    const kind = snapshot.kind ?? product?.kind;
    const days = snapshot.days ?? product?.days ?? 0;
    const label = snapshot.label ?? product?.label ?? order.sku;
    const userId = order.user_id;
    const ts = now();
    this.db.tx(() => {
      // 事务内复核状态，防并发回调双入账
      const fresh = this.db.get('SELECT * FROM orders WHERE id = ?', order.id);
      if (fresh.status === 'paid' && fresh.fulfilled_at) return;
      this.ensureBalance(userId);
      const bal = this.balance(userId);
      const next = bal.credits + order.credits;
      let sku = bal.member_sku;
      let exp = bal.member_expires_at;
      let started = bal.member_started_at ?? null;
      if (kind === 'membership' && days > 0) {
        const base = exp && new Date(exp).getTime() > Date.now() ? new Date(exp) : new Date();
        if (!exp || new Date(exp).getTime() <= Date.now()) started = ts;
        base.setDate(base.getDate() + days);
        sku = order.sku;
        exp = base.toISOString();
        this.db.run(
          'INSERT INTO membership_history (id,user_id,sku,order_id,started_at,expires_at,source,created_at) VALUES (?,?,?,?,?,?,?,?)',
          uid(), userId, order.sku, order.id, ts, exp, order.source ?? 'membership', ts,
        );
      }
      this.db.run(
        'UPDATE balances SET credits=?, member_sku=?, member_expires_at=?, member_started_at=?, total_topup=COALESCE(total_topup,0)+? WHERE user_id=?',
        next, sku, exp, started, order.credits, userId,
      );
      this.db.run(
        'UPDATE orders SET status=?, paid_at=?, paid_fen=?, channel=?, channel_trade_no=?, fulfilled_at=? WHERE id=?',
        'paid', ts, paidFen, channel || fresh.channel, tradeNo ?? fresh.channel_trade_no, ts, order.id,
      );
      this.db.run(
        'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        uid(),
        userId,
        order.workspace_id ?? '',
        kind === 'membership' ? 'membership' : 'topup',
        order.order_no ?? order.sku,
        channel === 'mock' ? `开发模拟：${label} 到账 ${order.credits} 积分` : `${label} 到账 ${order.credits} 积分`,
        order.credits,
        next,
        ts,
      );
      // 邀请计佣（同事务，accrue 内部按订单幂等）；mock 开发模拟履约不计分佣并留审计日志
      if (channel === 'mock') {
        this.logger.warn(
          `[payment] mock 开发模拟履约 order=${order.order_no ?? order.id} user=${userId}，已排除邀请分佣`,
        );
      } else {
        try {
          this.referral?.accrue(userId, order.id, paidFen);
        } catch (e) {
          this.logger.error(`referral accrue failed order=${order.id}: ${(e as Error).message}`);
          throw e;
        }
      }
    });
    this.syncPaymentAttemptPaid(order, paidFen, channel, tradeNo);
    this.events?.emit('order.fulfilled', { orderId: order.id, orderNo: order.order_no, userId, channel, mock: channel === 'mock' });
    return { ok: true, credits: this.balance(userId).credits };
  }

  /* ---------------- 退款（含审核待审队列） ---------------- */

  /** 退款申请表（惰性建表）：用户申请待审/管理员审核执行或驳回，refund_no 预生成保渠道幂等 */
  private ensureRefundRequestTable() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS payment_refund_requests (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        order_no TEXT,
        user_id TEXT NOT NULL,
        amount_fen INTEGER NOT NULL,
        reason TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        prev_order_status TEXT,
        refund_no TEXT,
        requested_at TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        review_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_refund_requests_order
        ON payment_refund_requests(order_id, status);
      CREATE INDEX IF NOT EXISTS idx_refund_requests_status
        ON payment_refund_requests(status, requested_at);
    `);
  }

  private pendingRefundRequest(orderId: string): any | null {
    try {
      this.ensureRefundRequestTable();
      return this.db.get(
        "SELECT * FROM payment_refund_requests WHERE order_id=? AND status='pending' ORDER BY requested_at DESC LIMIT 1",
        orderId,
      ) ?? null;
    } catch {
      return null;
    }
  }

  private refundAmountFen(order: any, body: { amount_fen?: number }): number {
    const paidFen = order.paid_fen ?? order.amount_fen;
    const alreadyRefunded = order.refund_fen ?? 0;
    const refundFen = Math.min(
      Math.max(0, Math.floor(body?.amount_fen ?? paidFen - alreadyRefunded)),
      paidFen - alreadyRefunded,
    );
    if (refundFen <= 0) throw new BadRequestException('无可退金额');
    return refundFen;
  }

  /**
   * 用户退款：退款需审核开时进待审（订单置 refunding、不直退，重复申请返回
   * 同一待审单幂等）；关时直接执行。真实总开关不挡退款执行。
   */
  async refundOrder(userId: string, id: string, body: { amount_fen?: number; reason?: string } = {}) {
    const order = this.ownedOrder(userId, id);
    if (!this.refundRequiresReview()) {
      return this.refundOrderInternal(order, body);
    }
    const existing = this.pendingRefundRequest(order.id);
    if (existing) {
      return {
        ok: true, status: 'pending_review', refund_request_id: existing.id,
        refund_fen: existing.amount_fen, order_no: order.order_no ?? order.id,
        message: '退款申请已提交，等待管理员审核',
      };
    }
    if (!['paid', 'partial_refunded'].includes(order.status)) {
      throw new BadRequestException(`订单状态为 ${order.status}，不能退款`);
    }
    const refundFen = this.refundAmountFen(order, body);
    const requestId = uid();
    const refundNo = `RF${order.order_no ?? order.id}${randomBytes(2).toString('hex').toUpperCase()}`;
    this.db.tx(() => {
      this.ensureRefundRequestTable();
      this.db.run(
        `INSERT INTO payment_refund_requests
           (id,order_id,order_no,user_id,amount_fen,reason,status,prev_order_status,refund_no,requested_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        requestId, order.id, order.order_no ?? order.id, userId, refundFen,
        String(body?.reason ?? ''), 'pending', order.status, refundNo, now(),
      );
      this.db.run("UPDATE orders SET status='refunding' WHERE id=? AND status IN ('paid','partial_refunded')", order.id);
    });
    this.events?.emit('order.refund_requested', {
      orderId: order.id, orderNo: order.order_no, refundRequestId: requestId, refundFen, userId,
    });
    return {
      ok: true, status: 'pending_review', refund_request_id: requestId,
      refund_fen: refundFen, order_no: order.order_no ?? order.id,
      message: '退款申请已提交，等待管理员审核',
    };
  }

  /**
   * 管理员退款（后台 orders:refund 权限 + 审计在调用方）：有待审申请时按
   * 申请金额审核执行（金额不一致拒绝，先驳回再直退）；无待审时管理员直退，
   * 不受退款需审核开关限制。与用户退款同一套渠道退款/回收逻辑，绕过归属校验。
   */
  async adminRefundOrder(
    id: string,
    body: { amount_fen?: number; reason?: string } = {},
    reviewedBy = '',
  ) {
    const order = this.db.get('SELECT * FROM orders WHERE id = ? OR order_no = ?', id, id);
    if (!order) throw new NotFoundException('订单不存在');
    const pending = this.pendingRefundRequest(order.id);
    if (!pending) {
      const result = await this.refundOrderInternal(order, body);
      return { ...result, refund_request_id: null, direct: true };
    }
    if (body?.amount_fen !== undefined && body?.amount_fen !== null
      && Math.floor(Number(body.amount_fen)) !== pending.amount_fen) {
      throw new BadRequestException(
        `该订单有待审退款申请 ${pending.amount_fen} 分，审核执行须按申请金额；如需改金额请先驳回申请再直退`,
      );
    }
    const result = await this.refundOrderInternal(
      order,
      { amount_fen: pending.amount_fen, reason: body?.reason || pending.reason || '' },
      { allowRefunding: true, refundNo: pending.refund_no },
    );
    this.db.run(
      `UPDATE payment_refund_requests
       SET status='executed', reviewed_by=?, reviewed_at=?, review_reason=?
       WHERE id=? AND status='pending'`,
      reviewedBy, now(), String(body?.reason ?? ''), pending.id,
    );
    return { ...result, refund_request_id: pending.id, direct: false };
  }

  /** 管理员驳回待审退款：申请置 rejected，订单恢复申请前状态（审计在调用方） */
  adminRejectRefund(id: string, body: { reason?: string } = {}, reviewedBy = '') {
    const order = this.db.get('SELECT * FROM orders WHERE id = ? OR order_no = ?', id, id);
    if (!order) throw new NotFoundException('订单不存在');
    const pending = this.pendingRefundRequest(order.id);
    if (!pending) throw new BadRequestException('该订单没有待审退款申请');
    const restore = ['paid', 'partial_refunded'].includes(pending.prev_order_status)
      ? pending.prev_order_status
      : (order.refund_fen ?? 0) > 0 ? 'partial_refunded' : 'paid';
    this.db.tx(() => {
      this.db.run(
        `UPDATE payment_refund_requests
         SET status='rejected', reviewed_by=?, reviewed_at=?, review_reason=?
         WHERE id=? AND status='pending'`,
        reviewedBy, now(), String(body?.reason ?? ''), pending.id,
      );
      this.db.run("UPDATE orders SET status=? WHERE id=? AND status='refunding'", restore, order.id);
    });
    this.events?.emit('order.refund_rejected', {
      orderId: order.id, orderNo: order.order_no, refundRequestId: pending.id,
    });
    return {
      ok: true, status: restore, refund_request_id: pending.id,
      refund_fen: pending.amount_fen, order_no: order.order_no ?? order.id,
    };
  }

  /** 退款流水落账：refund_succeeded 只追加，mock 退款同样不计收入口径 */
  private syncRefundLedger(order: any, refundNo: string, refundFen: number, full: boolean) {
    const bizNo = order.order_no ?? order.id;
    const attempt = this.latestPaymentAttempt(bizNo);
    if (!attempt || !this.tableExists('pay_ledger_entries')) return;
    try {
      if (full) {
        this.db.run(
          "UPDATE pay_payments SET status='refunded', updated_at=? WHERE payment_no=?",
          now(), attempt.payment_no,
        );
      }
      const entry = buildLedgerEntry({
        ledger_entry_id: `LE${uid().slice(0, 24).toUpperCase()}`,
        app_code: 'metadream',
        biz_order_no: bizNo,
        payment_no: attempt.payment_no,
        refund_no: refundNo,
        entry_type: 'refund_succeeded',
        amount_fen: refundFen,
        channel: attempt.channel as any,
        checkout_kind: attempt.checkout_kind ?? '',
        presentation: attempt.presentation ?? '',
        channel_trade_no: attempt.channel_trade_no ?? null,
        status_before: 'paid',
        status_after: full ? 'refunded' : 'partially_refunded',
        source: attempt.channel === 'mock' ? 'mock' : 'operator',
        remark: attempt.channel === 'mock' ? '模拟支付退款（只回收权益/账本）' : null,
      });
      this.db.run(
        `INSERT INTO pay_ledger_entries
           (ledger_entry_id,app_code,biz_order_no,payment_no,refund_no,entry_type,direction,
            amount_fen,fee_amount_fen,currency,channel,checkout_kind,presentation,
            channel_trade_no,status_before,status_after,source,request_id,operator,
            occurred_at,recorded_at,remark,reversal_of)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        entry.ledger_entry_id, entry.app_code, entry.biz_order_no, entry.payment_no,
        entry.refund_no, entry.entry_type, entry.direction, entry.amount_fen,
        entry.fee_amount_fen, entry.currency, entry.channel, entry.checkout_kind,
        entry.presentation, entry.channel_trade_no, entry.status_before,
        entry.status_after, entry.source, entry.request_id, entry.operator,
        entry.occurred_at, entry.recorded_at, entry.remark, entry.reversal_of,
      );
    } catch (e) {
      this.logger.warn(`[payment] 退款流水落账跳过：${(e as Error).message}`);
    }
  }

  /**
   * 退款执行：渠道原路退回（mock 直接成功）→ 订单状态/退款金额 →
   * 积分按比例回收（不扣成负数）→ 会员天数按比例缩短 → 佣金冲回。
   * amountFen 缺省全额退剩余可退金额；待审执行传 allowRefunding + 预生成
   * refundNo，渠道重试同号幂等。真实总开关/mock 开关均不挡已支付订单退款执行。
   */
  private async refundOrderInternal(
    order: any,
    body: { amount_fen?: number; reason?: string } = {},
    opts: { allowRefunding?: boolean; refundNo?: string } = {},
  ) {
    const allowed = opts.allowRefunding
      ? ['paid', 'partial_refunded', 'refunding']
      : ['paid', 'partial_refunded'];
    if (!allowed.includes(order.status)) {
      throw new BadRequestException(`订单状态为 ${order.status}，不能退款`);
    }
    const paidFen = order.paid_fen ?? order.amount_fen;
    const alreadyRefunded = order.refund_fen ?? 0;
    const refundFen = this.refundAmountFen(order, body);
    const refundNo = opts.refundNo
      || `RF${order.order_no ?? order.id}${randomBytes(2).toString('hex').toUpperCase()}`;
    if (order.channel && order.channel !== 'mock') {
      if (!this.payment) throw new BadRequestException('支付组件未就绪');
      const attempt = this.latestPaymentAttempt(order.order_no ?? order.id);
      await this.payment.adapterFor(order.channel as 'wechat' | 'alipay').refund({
        orderNo: attempt?.payment_no ?? order.payment_no ?? order.order_no ?? order.id,
        refundNo,
        amountFen: refundFen,
        totalFen: paidFen,
        reason: body?.reason,
      });
    } else {
      // mock 订单无真实资金，退款执行不要求 mock 开关开启（关开关后仍可清账）
      this.logger.warn(
        `[payment] mock 开发模拟订单退款执行 order=${order.order_no ?? order.id} refund_no=${refundNo}`,
      );
    }
    const snapshot = this.parseSnapshot(order);
    const totalRefunded = alreadyRefunded + refundFen;
    const full = totalRefunded >= paidFen;
    this.db.tx(() => {
      const fresh = this.db.get('SELECT * FROM orders WHERE id = ?', order.id);
      if (!allowed.includes(fresh.status)) return;
      // 防重复执行：已退金额已被其他路径推进时不再重复回收
      if ((fresh.refund_fen ?? 0) !== alreadyRefunded) return;
      this.db.run(
        'UPDATE orders SET status=?, refund_fen=? WHERE id=?',
        full ? 'refunded' : 'partial_refunded',
        totalRefunded,
        order.id,
      );
      // 积分回收：按本次退款占实付比例回收到账积分，余额不扣成负数
      const reclaim = Math.floor((order.credits * refundFen) / paidFen);
      if (reclaim > 0) {
        const bal = this.balance(order.user_id);
        const next = Math.max(0, bal.credits - reclaim);
        this.db.run('UPDATE balances SET credits=? WHERE user_id=?', next, order.user_id);
        this.db.run(
          'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          uid(), order.user_id, order.workspace_id ?? '', 'refund', refundNo,
          `订单退款回收 ${reclaim} 积分`, -(bal.credits - next), next, now(),
        );
      }
      // 会员天数回收：全额退且当前会员来自本单时缩短对应天数
      if (snapshot.kind === 'membership' && snapshot.days > 0) {
        const bal = this.balance(order.user_id);
        if (bal.member_sku === order.sku && bal.member_expires_at) {
          const cutDays = Math.floor((snapshot.days * refundFen) / paidFen);
          if (cutDays > 0) {
            const exp = new Date(bal.member_expires_at);
            exp.setDate(exp.getDate() - cutDays);
            this.db.run('UPDATE balances SET member_expires_at=? WHERE user_id=?', exp.toISOString(), order.user_id);
          }
        }
      }
      this.referral?.clawback(order.id, refundFen, paidFen);
    });
    this.syncRefundLedger(order, refundNo, refundFen, full);
    this.events?.emit('order.refunded', { orderId: order.id, orderNo: order.order_no, refundFen, userId: order.user_id });
    return { ok: true, refund_no: refundNo, refund_fen: refundFen, status: full ? 'refunded' : 'partial_refunded' };
  }

  /* ---------------- 扣分 / 退分 / 发放 ---------------- */

  /**
   * 扣分：返回新余额；不足抛 402。
   * userId 缺省时按 workspaceId 的 owner 归属（旧调用方兼容），
   * 都解析不到时回落演示账号（仅本地演示工作台）。
   */
  /**
   * 扣分并把报价快照入账（ledger.snapshot_json：单价/会员/档位系数/明细），
   * 事后改扣分表不影响存量账目核对。0 积分但带快照时仍写 0 变动流水，
   * 供每日免费额度计数与「为什么没扣分」核对。
   */
  /** 幂等核对：同用户+同 kind+同 reference 已扣过则返回 true（防重复提交/重放）。
   * 旧逻辑只按 reference：同一素材转写扣过后，分析/拆解（同 sourceId、不同 kind）
   * 会被误判已扣而免费；不同用户同 reference 也会串扰。 */
  alreadyCharged(reference: string, workspaceId = '', kind = '', userId = '') {
    if (!reference) return false;
    try {
      return !!this.db.get(
        "SELECT id FROM ledger WHERE reference=? AND delta<=0 AND (?='' OR kind=?) AND (?='' OR user_id=?) LIMIT 1",
        reference, kind, kind, userId, userId,
      );
    } catch { return false; }
  }

  charge(kind: string, label: string, credits: number, reference = '', workspaceId = '', userId?: string, snapshot?: unknown) {
    if (credits <= 0 && !snapshot) return 0;
    const owner = this.requireOwner(userId, workspaceId);
    // 幂等：带 reference 的扣费重放不重复扣（reference 由服务端任务 id 或幂等键构成）
    if (reference && credits > 0 && this.alreadyCharged(reference, workspaceId, kind, owner)) {
      return this.balance(owner).credits;
    }
    this.ensureBalance(owner);
    let next = 0;
    this.db.tx(() => {
      const bal = this.balance(owner);
      if (bal.credits < credits) {
        const err: any = new BadRequestException('积分不足');
        err.status = 402;
        err.response = { statusCode: 402, code: 'INSUFFICIENT_CREDITS', message: '积分不足，请先充值' };
        throw err;
      }
      next = bal.credits - credits;
      if (credits > 0) {
        this.db.run(
          'UPDATE balances SET credits=?, total_spent=COALESCE(total_spent,0)+? WHERE user_id=?',
          next, credits, owner,
        );
      }
      try {
        this.db.run(
          'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at,snapshot_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
          uid(), owner, workspaceId, kind, reference, label, -credits, next, now(),
          JSON.stringify(snapshot ?? {}),
        );
      } catch {
        this.db.run(
          'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          uid(), owner, workspaceId, kind, reference, label, -credits, next, now(),
        );
      }
    });
    return next;
  }

  refund(kind: string, label: string, credits: number, reference = '', workspaceId = '', userId?: string) {
    if (credits <= 0) return 0;
    const owner = this.requireOwner(userId, workspaceId);
    this.ensureBalance(owner);
    let next = 0;
    this.db.tx(() => {
      const bal = this.balance(owner);
      next = bal.credits + credits;
      this.db.run('UPDATE balances SET credits=? WHERE user_id=?', next, owner);
      this.db.run(
        'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        uid(), owner, workspaceId, 'refund', reference, label, credits, next, now(),
      );
    });
    return next;
  }

  /** 后台/活动发放积分（记账本，reference 幂等可选） */
  grant(userId: string, credits: number, kind: string, label: string, reference = '', workspaceId = '') {
    if (credits === 0) return this.balance(userId).credits;
    this.ensureBalance(userId);
    let next = 0;
    this.db.tx(() => {
      if (reference && this.db.get('SELECT id FROM ledger WHERE user_id=? AND kind=? AND reference=?', userId, kind, reference)) {
        next = this.balance(userId).credits;
        return;
      }
      const bal = this.balance(userId);
      next = Math.max(0, bal.credits + credits);
      this.db.run('UPDATE balances SET credits=? WHERE user_id=?', next, userId);
      this.db.run(
        'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        uid(), userId, workspaceId, kind, reference, label, next - bal.credits, next, now(),
      );
    });
    return next;
  }

  ledger(userId: string, kind?: string, workspaceId?: string) {
    const clauses = ['user_id=?'];
    const params: any[] = [userId];
    if (workspaceId) {
      clauses.push('(workspace_id=? OR workspace_id IS NULL OR workspace_id=\'\')');
      params.push(workspaceId);
    }
    if (kind) {
      clauses.push('kind=?');
      params.push(kind);
    }
    const rows = this.db.all(
      `SELECT * FROM ledger WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 100`,
      ...params,
    );
    return rows.map((l) => ({
      kind: l.kind,
      reference: l.reference,
      label: l.label,
      delta: l.delta,
      balance_after: l.balance_after,
      created_at: l.created_at,
    }));
  }
}
