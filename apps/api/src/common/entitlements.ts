import { randomUUID } from 'node:crypto';
import { PRICES, MEMBER_PRICE, MEMBER_DIGITAL_HUMAN_PRICE, clamp, isMember, type Quote } from './pricing';

/**
 * 权益求值 / 动态报价 / 月额度 / 兑换码核心逻辑（无 Nest 依赖，可单测）。
 *
 * 设计定版（网关衔接批）：
 * - 功能扣分读 feature_prices 扣分表 + benefit_templates 权益求值
 *   （会员价 / discount 固定价·比例·立减 / 每日免费额度），后台改表即时生效；
 *   表里没有的行回落 pricing.ts 现价（种子默认值），报价与扣分同源、快照入账。
 * - 数字人 / 音色不扣积分、会员免费供给：feature_access 全库 + quota 月额度
 *   （数字人月生成分钟、TTS 月字数）；非会员仅基础库（gateway_assets.basic
 *   或 capabilities.tier='basic'）+ 较小的月额度。生成扣额度、失败退额度。
 * - 旗舰模型（网关 multiplier >= 2）功能扣分 × 档位系数（默认 2，
 *   gateway_scene_mappings.tier_coefficient 可后台覆盖），报价明示。
 */

export interface DbLike {
  get<T = any>(sql: string, ...params: any[]): T | undefined;
  all<T = any>(sql: string, ...params: any[]): T[];
  run(sql: string, ...params: any[]): any;
  tx?<T>(fn: () => T): T;
}

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
export const todayUtc = () => now().slice(0, 10);
export const quotaPeriod = (d = new Date()) => d.toISOString().slice(0, 7); // YYYY-MM (UTC)

export class EntitlementError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = 'ENTITLEMENT', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function parseJsonSafe<T = any>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw === 'object') return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function tx<T>(db: DbLike, fn: () => T): T {
  return db.tx ? db.tx(fn) : fn();
}

/* ------------------------------ 会员 / 权益 ------------------------------ */

export interface QuotaLimits {
  digital_human_minutes: number;
  tts_chars: number;
}

/** 月额度默认值：会员数字人 60 分钟 / TTS 5 万字；非会员基础库 5 分钟 / 5000 字。
 *  会员实际值优先取权益模板 quota 配置，其次动态配置（调用方传入），最后这里。 */
export const DEFAULT_MEMBER_QUOTA: QuotaLimits = { digital_human_minutes: 60, tts_chars: 50_000 };
export const DEFAULT_NONMEMBER_QUOTA: QuotaLimits = { digital_human_minutes: 5, tts_chars: 5_000 };

export function memberInfo(db: DbLike, userId: string) {
  const bal =
    db.get('SELECT * FROM balances WHERE user_id = ?', userId) ??
    { user_id: userId, credits: 0, member_sku: null, member_expires_at: null };
  return {
    balance: bal,
    is_member: isMember({ sku: bal.member_sku, expires_at: bal.member_expires_at }),
    member_sku: bal.member_sku ?? null,
    member_expires_at: bal.member_expires_at ?? null,
    credits: bal.credits ?? 0,
  };
}

export interface BenefitView {
  id: string;
  code: string;
  name: string;
  type: string;
  value_kind: string;
  config: Record<string, any>;
  enabled: boolean;
  sort_order: number;
}

export function presentBenefitRow(row: any): BenefitView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    value_kind: row.value_kind,
    config: parseJsonSafe(row.config_json, {}),
    enabled: row.enabled === 1 || row.enabled === true,
    sort_order: row.sort_order ?? 0,
  };
}

/** 当前生效权益模板：会员取其 sku 绑定 + 默认档每日额度（对所有人）。表未就绪回落空。 */
export function activeBenefits(db: DbLike, userId: string): BenefitView[] {
  const info = memberInfo(db, userId);
  let templates: any[] = [];
  try {
    templates =
      info.is_member && info.member_sku
        ? db.all(
            `SELECT t.* FROM benefit_templates t
             JOIN product_benefits pb ON pb.benefit_id = t.id AND pb.product_sku = ?
             WHERE t.enabled = 1 ORDER BY pb.sort_order, t.sort_order`,
            info.member_sku,
          )
        : [];
    const quota = db.get(
      "SELECT * FROM benefit_templates WHERE code = 'default_daily_quota' AND enabled = 1",
    );
    if (quota && !templates.some((t) => t.id === quota.id)) templates.push(quota);
  } catch {
    templates = [];
  }
  return templates.map(presentBenefitRow);
}

/* ------------------------------ 扣分表 / 有效价 ------------------------------ */

/** feature_key -> [非会员种子价, 会员种子价]，与 feature_prices 种子一致 */
export const SEED_FEATURE_PRICES: Record<string, [number, number]> = {
  writing: [PRICES.rewrite, MEMBER_PRICE],
  rewrite_variants: [PRICES.rewrite_variants, PRICES.rewrite_variants],
  video_cover: [PRICES.video_cover, PRICES.video_cover],
  digital_human: [PRICES.digital_human, MEMBER_DIGITAL_HUMAN_PRICE],
  ai_review: [PRICES.ai_review, PRICES.ai_review],
  transcription: [PRICES.transcription, PRICES.transcription],
  analysis: [PRICES.analysis, PRICES.analysis],
  knowledge_analysis: [PRICES.knowledge_analysis, PRICES.knowledge_analysis],
  collection: [0, 0],
  topic_daily: [0, 0],
  image: [PRICES.image, PRICES.image],
};

export interface FeaturePriceView {
  feature_key: string;
  base_price: number | null;
  member_price: number | null;
  effective_price: number | null;
  source: 'feature_prices' | 'seed';
  formula: Record<string, any>;
}

/**
 * 有效单价：先取 feature_prices（会员价/基础价），再被 discount 权益覆盖
 * （fixed 固定价 / percent_off 比例 / amount_off 立减，下限 0）。
 * 扣分表无此行或已停用时回落种子价——后台改表即时生效，不改代码。
 */
export function featurePrice(
  db: DbLike,
  userId: string,
  featureKey: string,
  benefits?: BenefitView[],
): FeaturePriceView {
  const info = memberInfo(db, userId);
  let row: any = null;
  try {
    row = db.get('SELECT * FROM feature_prices WHERE feature_key = ? AND enabled = 1', featureKey);
  } catch {
    row = null;
  }
  const seed = SEED_FEATURE_PRICES[featureKey];
  const base = row ? Number(row.base_price ?? 0) : seed ? seed[0] : null;
  const memberPrice = row
    ? row.member_price === null || row.member_price === undefined
      ? base
      : Number(row.member_price)
    : seed
      ? seed[1]
      : null;
  let effective = info.is_member ? memberPrice : base;
  for (const b of benefits ?? activeBenefits(db, userId)) {
    if (b.type !== 'discount' || b.config?.feature_key !== featureKey) continue;
    const cfg = b.config;
    if (cfg.mode === 'fixed' && Number.isFinite(Number(cfg.price))) {
      effective = Math.max(0, Math.floor(Number(cfg.price)));
    } else if (cfg.mode === 'percent_off' && base !== null) {
      effective = Math.max(0, Math.round(base * (1 - Number(cfg.percent ?? 0))));
    } else if (cfg.mode === 'amount_off' && base !== null) {
      effective = Math.max(0, base - Math.floor(Number(cfg.amount ?? 0)));
    }
  }
  return {
    feature_key: featureKey,
    base_price: base,
    member_price: memberPrice,
    effective_price: effective,
    source: row ? 'feature_prices' : 'seed',
    formula: row ? parseJsonSafe(row.formula_json, {}) : {},
  };
}

/* ------------------------------ 月额度 ------------------------------ */

export function ensureQuotaTables(db: DbLike) {
  db.run(
    `CREATE TABLE IF NOT EXISTS quota_usage (
       user_id TEXT, quota_key TEXT, period TEXT, used INTEGER DEFAULT 0, updated_at TEXT,
       PRIMARY KEY (user_id, quota_key, period))`,
  );
  db.run(
    `CREATE TABLE IF NOT EXISTS quota_reservations (
       reference TEXT, quota_key TEXT, user_id TEXT, period TEXT, amount INTEGER DEFAULT 0,
       status TEXT DEFAULT 'charged', label TEXT DEFAULT '', created_at TEXT, updated_at TEXT,
       PRIMARY KEY (reference, quota_key))`,
  );
}

export function quotaUsed(db: DbLike, userId: string, quotaKey: string, period = quotaPeriod()): number {
  try {
    ensureQuotaTables(db);
    const row = db.get(
      'SELECT used FROM quota_usage WHERE user_id=? AND quota_key=? AND period=?',
      userId, quotaKey, period,
    );
    return Number(row?.used ?? 0);
  } catch {
    return 0;
  }
}

export interface QuotaState {
  quota_key: string;
  period: string;
  limit: number;
  used: number;
  remaining: number;
  unit: string;
}

export function quotaState(
  db: DbLike,
  userId: string,
  quotaKey: 'digital_human_minutes' | 'tts_chars',
  limit: number,
): QuotaState {
  const period = quotaPeriod();
  const used = quotaUsed(db, userId, quotaKey, period);
  return {
    quota_key: quotaKey,
    period,
    limit,
    used,
    remaining: Math.max(0, limit - used),
    unit: quotaKey === 'digital_human_minutes' ? 'minutes' : 'chars',
  };
}

/**
 * 扣月额度（幂等：同一 reference+quota_key 重复调用不重复扣）。
 * 超额抛 EntitlementError(QUOTA_EXCEEDED, 402)，message 带剩余量供前端明示。
 */
export function consumeQuota(
  db: DbLike,
  input: { userId: string; quotaKey: string; amount: number; limit: number; reference: string; label?: string },
) {
  const amount = Math.max(0, Math.ceil(Number(input.amount) || 0));
  const period = quotaPeriod();
  if (amount <= 0) {
    return { ok: true, amount: 0, used: quotaUsed(db, input.userId, input.quotaKey, period), remaining: Math.max(0, input.limit - quotaUsed(db, input.userId, input.quotaKey, period)), already: false };
  }
  ensureQuotaTables(db);
  return tx(db, () => {
    const existing = db.get(
      'SELECT * FROM quota_reservations WHERE reference=? AND quota_key=?',
      input.reference, input.quotaKey,
    );
    const used = quotaUsed(db, input.userId, input.quotaKey, period);
    if (existing && existing.status === 'charged') {
      return { ok: true, amount: Number(existing.amount), used, remaining: Math.max(0, input.limit - used), already: true };
    }
    if (used + amount > input.limit) {
      const label = input.quotaKey === 'digital_human_minutes' ? '数字人月生成额度' : 'TTS 月字数额度';
      const unit = input.quotaKey === 'digital_human_minutes' ? '分钟' : '字';
      throw new EntitlementError(
        `${label}不足：本月上限 ${input.limit} ${unit}，已用 ${used}，剩余 ${Math.max(0, input.limit - used)}，本次需 ${amount}。开通/续费会员可提升额度，下月自动重置。`,
        'QUOTA_EXCEEDED',
        402,
      );
    }
    const next = used + amount;
    db.run(
      `INSERT INTO quota_usage (user_id,quota_key,period,used,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(user_id,quota_key,period) DO UPDATE SET used=excluded.used, updated_at=excluded.updated_at`,
      input.userId, input.quotaKey, period, next, now(),
    );
    db.run(
      `INSERT INTO quota_reservations (reference,quota_key,user_id,period,amount,status,label,created_at,updated_at)
       VALUES (?,?,?,?,?,'charged',?,?,?)
       ON CONFLICT(reference,quota_key) DO UPDATE SET
         user_id=excluded.user_id, period=excluded.period, amount=excluded.amount,
         status='charged', label=excluded.label, updated_at=excluded.updated_at`,
      input.reference, input.quotaKey, input.userId, period, amount, input.label ?? '', now(), now(),
    );
    return { ok: true, amount, used: next, remaining: Math.max(0, input.limit - next), already: false };
  });
}

/** 退额度（失败/取消/重启中断）：按 reference 退回全部已扣额度，幂等。 */
export function refundQuota(db: DbLike, reference: string) {
  if (!reference) return [];
  try {
    ensureQuotaTables(db);
  } catch {
    return [];
  }
  return tx(db, () => {
    const rows = db.all(
      "SELECT * FROM quota_reservations WHERE reference=? AND status='charged'",
      reference,
    );
    const refunded: Array<{ quota_key: string; amount: number }> = [];
    for (const r of rows) {
      const used = quotaUsed(db, r.user_id, r.quota_key, r.period);
      db.run(
        'UPDATE quota_usage SET used=?, updated_at=? WHERE user_id=? AND quota_key=? AND period=?',
        Math.max(0, used - Number(r.amount)), now(), r.user_id, r.quota_key, r.period,
      );
      db.run(
        "UPDATE quota_reservations SET status='refunded', updated_at=? WHERE reference=? AND quota_key=?",
        now(), reference, r.quota_key,
      );
      refunded.push({ quota_key: r.quota_key, amount: Number(r.amount) });
    }
    return refunded;
  });
}

/** 口播稿估算：数字人分钟按约 240 字/分钟（4 字/秒）向上取整，最少 1 分钟 */
export function estimateDigitalMinutes(script: string): number {
  const chars = String(script ?? '').replace(/\s/g, '').length;
  return Math.max(1, Math.ceil(chars / 240));
}
export function estimateTtsChars(script: string): number {
  return String(script ?? '').replace(/\s/g, '').length;
}

/* ------------------------------ 权益求值（完整） ------------------------------ */

export interface EvaluateOptions {
  memberQuota?: Partial<QuotaLimits>;
  nonmemberQuota?: Partial<QuotaLimits>;
}

export function evaluateBenefitsCore(db: DbLike, userId: string, opts: EvaluateOptions = {}) {
  const info = memberInfo(db, userId);
  const benefits = activeBenefits(db, userId);

  const prices: Record<string, FeaturePriceView> = {};
  const keys = new Set(Object.keys(SEED_FEATURE_PRICES));
  try {
    for (const r of db.all('SELECT feature_key FROM feature_prices WHERE enabled = 1')) {
      keys.add(r.feature_key);
    }
  } catch { /* 表未就绪只给种子键 */ }
  for (const k of keys) prices[k] = featurePrice(db, userId, k, benefits);

  const accessOf = (featureKey: string) =>
    benefits.some(
      (b) => b.type === 'feature_access' && b.config?.feature_key === featureKey && (b.config?.scope ?? 'all') === 'all',
    );
  // 会员默认全库供给（权益模板是可运营的记录/开关面）；非会员仅基础库
  const featureAccess = {
    digital_human_all: info.is_member || accessOf('digital_human'),
    voice_all: info.is_member || accessOf('voice'),
    custom_assets: info.is_member || accessOf('custom_assets'),
    basic_only: !info.is_member,
  };

  const quotaBenefitLimit = (quotaKey: string): number | null => {
    const b = benefits.find((x) => x.type === 'quota' && x.config?.quota_key === quotaKey);
    const v = Number(b?.config?.monthly_limit);
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
  };
  const memberLimits: QuotaLimits = { ...DEFAULT_MEMBER_QUOTA, ...(opts.memberQuota ?? {}) };
  const nonmemberLimits: QuotaLimits = { ...DEFAULT_NONMEMBER_QUOTA, ...(opts.nonmemberQuota ?? {}) };
  const limitOf = (quotaKey: keyof QuotaLimits) =>
    quotaBenefitLimit(quotaKey) ?? (info.is_member ? memberLimits[quotaKey] : nonmemberLimits[quotaKey]);
  const quotas = {
    digital_human_minutes: quotaState(db, userId, 'digital_human_minutes', limitOf('digital_human_minutes')),
    tts_chars: quotaState(db, userId, 'tts_chars', limitOf('tts_chars')),
  };

  const dailyBenefit = benefits.find(
    (b) => b.type === 'quota' && Number(b.config?.daily_free ?? 0) > 0,
  );
  const priorityBenefit = benefits.find((b) => b.type === 'priority');
  const grantBenefit = benefits.find((b) => b.type === 'credits_grant');
  return {
    user_id: userId,
    is_member: info.is_member,
    member_sku: info.member_sku,
    member_expires_at: info.member_expires_at,
    credits: info.credits,
    benefits,
    prices,
    feature_access: featureAccess,
    quotas,
    daily_quota: dailyBenefit
      ? {
          feature_key: dailyBenefit.config?.feature_key ?? 'writing',
          daily_free: Number(dailyBenefit.config?.daily_free ?? 0),
        }
      : null,
    priority_level: priorityBenefit ? Number(priorityBenefit.config?.level ?? 0) : 0,
    credits_grant: grantBenefit
      ? { credits: Number(grantBenefit.config?.credits ?? 0), cycle: grantBenefit.config?.cycle ?? 'once' }
      : null,
  };
}

/* ------------------------------ 模型档位系数 ------------------------------ */

export interface TierInfo {
  scene: string;
  asset_external_id: string | null;
  asset_name: string | null;
  multiplier: number;
  coefficient: number;
  flagship: boolean;
  source: 'mapping_override' | 'asset_multiplier' | 'default';
}

/**
 * 档位系数：gateway_scene_mappings.tier_coefficient 后台覆盖优先；
 * 未设时按所选模型资产 multiplier 推导（>=2 旗舰 → 2，否则 1）。
 * 资产未同步/未匹配时 coefficient=1（不误伤本地模型）。
 */
export function resolveTier(db: DbLike, scene: string, externalId?: string | null): TierInfo {
  let mapping: any = null;
  try {
    mapping = db.get('SELECT * FROM gateway_scene_mappings WHERE scene=?', scene);
  } catch { /* 表未就绪 */ }
  let assetId = String(externalId ?? '').trim() || mapping?.default_external_id || null;
  let asset: any = null;
  const findAsset = (id: string | null) => {
    if (!id) return null;
    try {
      return (
        db.get("SELECT * FROM gateway_assets WHERE kind='model' AND external_id=?", id) ??
        db.get('SELECT * FROM gateway_assets WHERE external_id=?', id) ??
        null
      );
    } catch {
      return null;
    }
  };
  asset = findAsset(assetId);
  // 所选模型 key 未同步到网关目录时，回落场景映射默认资产的倍率（后台可控）
  if (!asset && mapping?.default_external_id && mapping.default_external_id !== assetId) {
    asset = findAsset(mapping.default_external_id);
    if (asset) assetId = mapping.default_external_id;
  }
  const multiplier = Number(asset?.multiplier ?? (parseJsonSafe(asset?.capabilities_json, {}) as any)?.multiplier ?? 1) || 1;
  const override = Number(mapping?.tier_coefficient);
  if (Number.isFinite(override) && override > 0) {
    return {
      scene, asset_external_id: assetId, asset_name: asset?.name ?? null,
      multiplier, coefficient: override, flagship: multiplier >= 2 || override >= 2,
      source: 'mapping_override',
    };
  }
  const coefficient = multiplier >= 2 ? 2 : 1;
  return {
    scene, asset_external_id: assetId, asset_name: asset?.name ?? null,
    multiplier, coefficient, flagship: multiplier >= 2,
    source: asset ? 'asset_multiplier' : 'default',
  };
}

/** 资产可用性：会员/全库权益不限；非会员仅 basic。本地未同步资产（查不到）不拦截（过渡期本地目录）。 */
export function assetAccess(
  db: DbLike,
  kind: 'voice' | 'digital_human' | 'model',
  externalId: string,
  isMemberUser: boolean,
) {
  const id = String(externalId ?? '').trim();
  if (!id) return { found: false, basic: false, allowed: true, name: null as string | null };
  let row: any = null;
  try {
    row = db.get('SELECT * FROM gateway_assets WHERE kind=? AND external_id=?', kind, id);
  } catch { /* 表未就绪 */ }
  if (!row) return { found: false, basic: false, allowed: true, name: null };
  const caps = parseJsonSafe(row.capabilities_json, {});
  const basic = row.basic === 1 || row.basic === true || (caps as any)?.tier === 'basic' || (caps as any)?.basic === true;
  const stale = row.status === 'stale';
  return {
    found: true,
    basic,
    stale,
    allowed: !stale && (isMemberUser || basic),
    name: row.name ?? null,
  };
}

/* ------------------------------ 动态报价 ------------------------------ */

/** 购物车行项目：一次生成=一个购物车，每行独立定价（见《组合型积分定价设计》） */
export interface QuoteLineItem {
  type: 'base' | 'skill' | 'addon' | 'model' | 'discount' | 'quota' | 'cap';
  key: string;
  label: string;
  unit_price: number | null;
  quantity: number;
  unit: string;
  credits: number;
  mode?: string;
  note?: string;
  /** 仅展示行（如会员折扣对照），不参与合计（基础行已按会员价计） */
  display_only?: boolean;
}

export const ADDON_LABELS: Record<string, string> = {
  resolution_1080p: '1080P 高清',
  subtitles: '字幕',
  lip_sync: '真口型驱动',
  watermark_free: '去水印',
  priority_queue: '优先队列',
};

/**
 * 行项目标签前缀只拼一次：feature_prices.label 种子/后台维护值可能自带
 * 「增值 · 」（如存量库的「增值 · 字幕」），技能名也可能自带「技能 · 」，
 * 拼行标签前先剥掉已有前缀（可重复），避免「增值 · 增值 · 字幕」。
 */
export function stripLabelPrefix(label: string, prefix: string): string {
  let out = String(label ?? '').trim();
  const p = `${prefix} · `;
  while (out.startsWith(p)) out = out.slice(p.length).trim();
  return out || String(label ?? '').trim();
}

export interface QuoteSnapshot {
  feature_key: string;
  unit_price: number | null;
  base_price: number | null;
  member_price: number | null;
  price_source: string;
  is_member: boolean;
  tier_coefficient: number;
  multiplier: number;
  flagship: boolean;
  registry_multiplier: number;
  daily_free_applied: boolean;
  credits: number;
  breakdown: Array<{ label: string; credits: number }>;
  line_items: QuoteLineItem[];
  list_credits: number;
  discount_credits: number;
  quota_offset: number;
  /** 单次封顶值（credits.single_charge_cap，0=不封顶）与封顶抵扣额 */
  cap_credits: number;
  cap_offset: number;
  capped: boolean;
  quoted_at: string;
}

export interface DynamicQuote extends Quote {
  feature_key: string;
  unit_price: number | null;
  base_credits: number;
  tier: TierInfo | null;
  flagship: boolean;
  tier_coefficient: number;
  daily_free_applied: boolean;
  is_member: boolean;
  line_items: QuoteLineItem[];
  list_credits: number;
  discount_credits: number;
  quota_offset: number;
  cap_credits: number;
  cap_offset: number;
  capped: boolean;
  snapshot: QuoteSnapshot;
}

/** 单次封顶（积分）：读配置中心 credits.single_charge_cap，默认 50，0/负数=不封顶。后端权威，前端传值不采信。 */
export function singleChargeCap(db: DbLike): number {
  try {
    const row = db.get("SELECT value FROM system_configs WHERE key='credits.single_charge_cap'");
    if (!row) return 50;
    const n = Number(row.value);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 50;
  } catch {
    return 50;
  }
}

const KIND_FEATURE: Record<string, string> = {
  rewrite: 'writing', original: 'writing', continuation: 'writing', writing: 'writing',
  rewrite_variants: 'rewrite_variants', deep_article: 'writing',
  transcription: 'transcription', knowledge_analysis: 'knowledge_analysis',
  collection: 'collection', video_cover: 'video_cover', digital_human: 'digital_human',
  production: 'digital_human', ai_review: 'ai_review', analysis: 'analysis',
  topic_daily: 'topic_daily', image: 'image',
};

const LEDGER_KINDS: Record<string, string[]> = {
  writing: ['writing', 'rewrite', 'original', 'continuation'],
  rewrite_variants: ['writing_variants', 'rewrite_variants'],
  video_cover: ['video_cover'],
  digital_human: ['digital_human'],
};

/** 今日已用每日免费额度次数（0 积分入账快照标记 daily_free_applied） */
function dailyFreeUsed(db: DbLike, userId: string, featureKey: string): number {
  try {
    const row = db.get(
      `SELECT COUNT(*) AS n FROM ledger
       WHERE user_id=? AND substr(created_at,1,10)=?
         AND snapshot_json LIKE '%"daily_free_applied":true%'
         AND snapshot_json LIKE ?`,
      userId, todayUtc(), `%"feature_key":"${featureKey}"%`,
    );
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

/**
 * 报价（与扣分同源）：feature_prices 有效价 × 公式数量，再叠加
 * 旗舰档位系数 / 模型注册表倍率（取较大者，避免双重翻倍；byok/bridge 倍率 0 仍免费），
 * 每日免费额度内为 0。返回 snapshot 供扣分时入账留痕。
 */
export function quoteForUser(
  db: DbLike,
  userId: string,
  kind: string,
  params: Record<string, any> = {},
  opts: { scene?: string; modelExternalId?: string | null; registryMultiplier?: number } = {},
): DynamicQuote {
  const info = memberInfo(db, userId);
  const benefits = activeBenefits(db, userId);
  const featureKey = KIND_FEATURE[kind] ?? kind;
  const price = featurePrice(db, userId, featureKey, benefits);
  const unit = price.effective_price ?? 0;
  const num = (v: any, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  let breakdown: Array<{ label: string; credits: number }> = [];
  const memberTag = info.is_member ? '（会员价）' : '';
  switch (kind) {
    case 'rewrite': case 'original': case 'continuation': case 'writing':
      breakdown = [{ label: `单篇写稿${memberTag}`, credits: unit }];
      break;
    case 'rewrite_variants':
      breakdown = [{ label: '三版口播', credits: unit }];
      break;
    case 'deep_article': {
      const images = clamp(Math.floor(num(params.images)), 0, 6);
      const imgUnit = featurePrice(db, userId, 'image', benefits).effective_price ?? PRICES.image;
      breakdown = [
        { label: `长文正文${memberTag}`, credits: unit },
        { label: `动态配图 × ${images}`, credits: images * imgUnit },
      ];
      break;
    }
    case 'transcription': {
      const blockSeconds = Number(price.formula?.block_seconds) || 300;
      const blocks = Math.max(1, Math.ceil(num(params.seconds) / blockSeconds));
      breakdown = [{ label: `转写 ${blocks} × ${Math.round(blockSeconds / 60)} 分钟`, credits: blocks * unit }];
      break;
    }
    case 'knowledge_analysis': {
      const count = num(params.count);
      const min = Number(price.formula?.min ?? 5);
      const max = Number(price.formula?.max ?? 60);
      breakdown = [{ label: `知识库分析 × ${count} 条`, credits: clamp(count * unit, min, max) }];
      break;
    }
    case 'collection':
      // 采集免费（定版硬规则）：不读扣分表、不进购物车收费行；
      // 后台扣分表 collection 行同步置 0，这里再兜底防改表后误收费
      breakdown = [];
      break;
    case 'video_cover':
      breakdown = [{ label: '封面生图 × 1', credits: unit }];
      break;
    case 'digital_human':
      breakdown = [{ label: `数字人口播成片${memberTag} × 1`, credits: unit }];
      break;
    case 'production':
      breakdown = params.avatar
        ? params.quota_mode
          ? [{ label: '数字人口播成片（月额度供给，不扣积分）', credits: 0 }]
          : [{ label: `数字人口播成片${memberTag} × 1`, credits: unit }]
        : [{ label: '文稿画面本机合成，不扣积分', credits: 0 }];
      break;
    case 'ai_review':
      breakdown = [{ label: 'AI 复盘诊断', credits: unit }];
      break;
    case 'topic_daily':
      breakdown = [{ label: unit > 0 ? '每日选题推荐' : '每日选题推荐（免费）', credits: unit }];
      break;
    case 'analysis':
      breakdown = [{ label: '爆款拆解', credits: unit }];
      break;
    case 'image': {
      const count = clamp(Math.floor(num(params.count, 1)), 0, 6);
      breakdown = [{ label: `配图 × ${count}`, credits: count * unit }];
      break;
    }
    default:
      breakdown = unit > 0 ? [{ label: featureKey, credits: unit }] : [];
  }
  /* ---- 购物车组装：基础行 + 技能商品行 + 增值行 ---- */
  const baseSubtotal = breakdown.reduce((s, l) => s + l.credits, 0);
  const lineItems: QuoteLineItem[] = breakdown.map((l) => ({
    type: 'base' as const, key: featureKey, label: l.label,
    unit_price: unit, quantity: 1, unit: '次', credits: l.credits,
  }));
  // 会员折扣对照行（仅展示）：原价口径 = 基础价，差额让用户看见省了多少
  let discountCredits = 0;
  if (info.is_member && price.base_price !== null && price.effective_price !== null
      && price.base_price > price.effective_price && baseSubtotal > 0 && unit > 0) {
    discountCredits = Math.round(baseSubtotal * (price.base_price - price.effective_price) / unit);
    if (discountCredits > 0) {
      lineItems.push({
        type: 'discount', key: 'member_discount', label: '会员折扣',
        unit_price: null, quantity: 1, unit: '', credits: -discountCredits,
        note: `原价 ${baseSubtotal + discountCredits} 积分`, display_only: true,
      });
    }
  }
  // 技能商品：feature_prices 的 skill:<id> 行定价，无行/停用 = 免费（默认不改变现价）
  const skillIds: string[] = Array.isArray(params.skills)
    ? [...new Set(params.skills.map((s: any) => String(s).trim()).filter(Boolean))].slice(0, 10)
    : [];
  for (const sid of skillIds) {
    let name = sid;
    try {
      const r = db.get('SELECT name FROM skills WHERE id=?', sid);
      if (r?.name) name = String(r.name);
    } catch { /* 技能表未就绪用 id */ }
    const sp = featurePrice(db, userId, `skill:${sid}`, benefits);
    const mode = String(sp.formula?.mode ?? (sp.effective_price ? 'fixed' : 'free'));
    const qty = Math.max(1, Math.floor(num(params.skill_quantity, 1)) || 1);
    let creditsLine = 0;
    let note = '免费';
    if (mode === 'fixed') { creditsLine = sp.effective_price ?? 0; note = '固定积分'; }
    else if (mode === 'per_unit') { creditsLine = (sp.effective_price ?? 0) * qty; note = `按量 × ${qty}`; }
    else if (mode === 'percent') {
      const pct = Number(sp.formula?.percent ?? sp.base_price ?? 0);
      creditsLine = Math.round(baseSubtotal * pct / 100);
      note = `基础价 +${pct}%`;
    }
    lineItems.push({
      type: 'skill', key: `skill:${sid}`, label: `技能 · ${stripLabelPrefix(name, '技能')}`,
      unit_price: sp.effective_price, quantity: mode === 'per_unit' ? qty : 1,
      unit: '次', credits: creditsLine, mode, note,
    });
  }
  // 增值项：addon:<key> 行定价，无行 = 0（未开放收费）
  const addonReq: Array<{ key: string; qty?: number }> = Array.isArray(params.addons)
    ? params.addons.map((a: any) => typeof a === 'string' ? { key: a } : a).filter((a: any) => a?.key)
    : [];
  for (const a of addonReq.slice(0, 10)) {
    const ap = featurePrice(db, userId, `addon:${a.key}`, benefits);
    const qty = Math.max(1, Math.floor(num(a.qty, 1)) || 1);
    const perUnit = ap.formula?.mode === 'per_unit';
    const creditsLine = (ap.effective_price ?? 0) * (perUnit ? qty : 1);
    let label = ADDON_LABELS[a.key] ?? a.key;
    try {
      const r = db.get('SELECT label FROM feature_prices WHERE feature_key=?', `addon:${a.key}`);
      if (r?.label) label = String(r.label);
    } catch { /* ignore */ }
    lineItems.push({
      type: 'addon', key: `addon:${a.key}`, label: `增值 · ${stripLabelPrefix(label, '增值')}`,
      unit_price: ap.effective_price, quantity: perUnit ? qty : 1,
      unit: String(ap.formula?.unit ?? '次'), credits: creditsLine,
      mode: perUnit ? 'per_unit' : 'fixed', note: creditsLine > 0 ? undefined : '免费',
    });
  }
  let credits = lineItems.filter((l) => !l.display_only).reduce((s, l) => s + l.credits, 0);
  const baseCredits = baseSubtotal;
  const listCredits = credits + discountCredits;

  // 每日免费额度（如默认档写稿每日 5 次免费）：额度内整单 0 积分
  let dailyFreeApplied = false;
  const dailyBenefit = benefits.find(
    (b) => b.type === 'quota' && (b.config?.feature_key ?? 'writing') === featureKey && Number(b.config?.daily_free ?? 0) > 0,
  );
  let quotaOffset = 0;
  if (dailyBenefit && credits > 0 && ['writing'].includes(featureKey)) {
    const dailyFree = Number(dailyBenefit.config.daily_free);
    if (dailyFreeUsed(db, userId, featureKey) < dailyFree) {
      dailyFreeApplied = true;
      quotaOffset = credits;
      lineItems.push({
        type: 'quota', key: 'daily_free', label: '每日免费额度抵扣',
        unit_price: null, quantity: 1, unit: '', credits: -credits, note: '额度内整单免费',
      });
      credits = 0;
    }
  }

  // 旗舰档位系数 × 注册表倍率：取较大者；注册表 0 = byok/bridge 自带，不扣平台积分
  const tier = opts.scene ? resolveTier(db, opts.scene, opts.modelExternalId) : null;
  const tierCoefficient = tier?.coefficient ?? 1;
  const registryMultiplier = opts.registryMultiplier;
  let scale = tierCoefficient;
  if (registryMultiplier !== undefined) {
    scale = registryMultiplier === 0 ? 0 : Math.max(registryMultiplier, tierCoefficient);
  }
  if (credits > 0 && scale !== 1) {
    const scaled = Math.round(credits * scale);
    lineItems.push({
      type: 'model', key: 'model_tier',
      label: scale === 0 ? '自带模型（不扣积分）'
        : tier?.flagship && tierCoefficient >= (registryMultiplier ?? 0)
          ? `旗舰模型 ×${tierCoefficient}` : `模型系数 ×${scale}`,
      unit_price: null, quantity: 1, unit: '', credits: scaled - credits,
      note: scale === 0 ? 'BYOK/桥接整车免费' : '对基础+技能+增值小计整体放大',
    });
    credits = scaled;
  }
  // 单次封顶（结算最后一步）：超封顶时 cap 行负数抵扣到封顶价；
  // BYOK 整车免费（credits=0）与每日免费不受影响；0=不封顶
  const capCredits = singleChargeCap(db);
  let capOffset = 0;
  if (capCredits > 0 && credits > capCredits) {
    capOffset = credits - capCredits;
    lineItems.push({
      type: 'cap', key: 'single_charge_cap', label: `单次封顶 ${capCredits} 积分`,
      unit_price: null, quantity: 1, unit: '', credits: -capOffset,
      note: `已封顶，原价 ${credits} 积分`,
    });
    credits = capCredits;
  }
  const capped = capOffset > 0;
  // breakdown 兼容投影：非展示行逐行相加 = 总价
  breakdown = lineItems
    .filter((l) => !l.display_only)
    .map((l) => ({ label: l.note && l.type !== 'base' ? `${l.label}（${l.note}）` : l.label, credits: l.credits }));

  const snapshot: QuoteSnapshot = {
    feature_key: featureKey,
    unit_price: price.effective_price,
    base_price: price.base_price,
    member_price: price.member_price,
    price_source: price.source,
    is_member: info.is_member,
    tier_coefficient: tierCoefficient,
    multiplier: tier?.multiplier ?? 1,
    flagship: !!tier?.flagship,
    registry_multiplier: registryMultiplier ?? 1,
    daily_free_applied: dailyFreeApplied,
    credits,
    breakdown,
    line_items: lineItems,
    list_credits: listCredits,
    discount_credits: discountCredits,
    quota_offset: quotaOffset,
    cap_credits: capCredits,
    cap_offset: capOffset,
    capped,
    quoted_at: now(),
  };
  return {
    kind: kind === 'rewrite' || kind === 'original' || kind === 'continuation' ? 'writing' : kind,
    credits,
    breakdown,
    feature_key: featureKey,
    unit_price: price.effective_price,
    base_credits: baseCredits,
    tier,
    flagship: !!tier?.flagship,
    tier_coefficient: tierCoefficient,
    daily_free_applied: dailyFreeApplied,
    is_member: info.is_member,
    line_items: lineItems,
    list_credits: listCredits,
    discount_credits: discountCredits,
    quota_offset: quotaOffset,
    cap_credits: capCredits,
    cap_offset: capOffset,
    capped,
    snapshot,
  };
}

/**
 * 不信任前端：前端预估价仅核对，实际扣费永远后端重算。
 * 差异非零即抛 PRICE_CHANGED(409)，前端刷新报价让用户确认后再提交。
 */
export function assertPriceUnchanged(expected: unknown, actual: number) {
  if (expected === undefined || expected === null || expected === '') return;
  const exp = Number(expected);
  if (!Number.isFinite(exp)) return;
  if (Math.round(exp) !== actual) {
    throw new EntitlementError(
      `价格已变化：页面预估 ${Math.round(exp)} 积分，当前定价 ${actual} 积分，请刷新确认后再生成`,
      'PRICE_CHANGED', 409,
    );
  }
}

/* ------------------------------ 兑换码 ------------------------------ */

export interface RedeemOptions {
  /** 会员天数兑换时无现有套餐的默认 sku（权益绑定对象） */
  defaultMemberSku?: string;
}

/**
 * 用户侧兑换码兑换（核心，幂等）：
 * - 同一用户重复兑换同一码返回 already_redeemed，不重复发放；
 * - 已被他人使用 / 过期 / 批次禁用·未开始·已结束 明确报错；
 * - credits 发积分、membership/membership_days 延长会员天数，均写 ledger 快照。
 * 限频与开关在调用方（BillingService）做。
 */
export function redeemCouponCore(db: DbLike, userId: string, rawCode: string, opts: RedeemOptions = {}) {
  const code = String(rawCode ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) throw new EntitlementError('请输入兑换码', 'COUPON_EMPTY');
  return tx(db, () => {
    const coupon = db.get('SELECT * FROM coupons WHERE code=?', code);
    if (!coupon) throw new EntitlementError('兑换码不存在，请核对后重试', 'COUPON_NOT_FOUND', 404);
    const batch = db.get('SELECT * FROM coupon_batches WHERE id=?', coupon.batch_id);
    if (!batch) throw new EntitlementError('兑换码批次不存在', 'COUPON_BATCH_NOT_FOUND', 404);
    const type = String(batch.type ?? '');
    const value = Math.floor(Number(batch.value ?? 0));
    const balRow =
      db.get('SELECT * FROM balances WHERE user_id=?', userId) ??
      { user_id: userId, credits: 0, member_sku: null, member_expires_at: null, member_started_at: null };
    if (coupon.status === 'used') {
      if (coupon.user_id === userId) {
        return {
          ok: true, already_redeemed: true, type, value,
          credits: balRow.credits ?? 0,
          member_sku: balRow.member_sku ?? null,
          member_expires_at: balRow.member_expires_at ?? null,
          message: '该兑换码已由你兑换过，权益已到账，不会重复发放',
        };
      }
      throw new EntitlementError('该兑换码已被使用', 'COUPON_USED', 409);
    }
    if (coupon.status === 'disabled' || batch.status === 'disabled') {
      throw new EntitlementError('该兑换码已被禁用', 'COUPON_DISABLED', 410);
    }
    if (coupon.status !== 'unused') {
      throw new EntitlementError(`兑换码状态异常（${coupon.status}）`, 'COUPON_STATE', 409);
    }
    if (batch.status && batch.status !== 'active') {
      throw new EntitlementError('该兑换码批次未在兑换期内', 'COUPON_BATCH_INACTIVE', 410);
    }
    const ts = now();
    if (batch.valid_from && batch.valid_from > ts) {
      throw new EntitlementError('该兑换码尚未开始兑换', 'COUPON_NOT_STARTED', 410);
    }
    const expiresAt = coupon.expires_at ?? batch.valid_to ?? null;
    if (expiresAt && expiresAt <= ts) {
      throw new EntitlementError('该兑换码已过期', 'COUPON_EXPIRED', 410);
    }
    if (value <= 0) throw new EntitlementError('兑换码面值异常，请联系管理员', 'COUPON_VALUE');
    if (!['credits', 'membership', 'membership_days', 'member_days'].includes(type)) {
      throw new EntitlementError(
        type === 'discount'
          ? '折扣码需在下单时使用，不能在此直接兑换'
          : `不支持的兑换码类型（${type}）`,
        'COUPON_TYPE',
      );
    }
    // 条件更新防并发双兑
    const upd = db.run(
      "UPDATE coupons SET status='used', user_id=?, used_at=? WHERE id=? AND status='unused'",
      userId, ts, coupon.id,
    );
    if (!upd || Number(upd.changes ?? 0) < 1) {
      throw new EntitlementError('该兑换码已被使用', 'COUPON_USED', 409);
    }
    db.run('UPDATE coupon_batches SET used_count=COALESCE(used_count,0)+1 WHERE id=?', batch.id);
    if (!db.get('SELECT user_id FROM balances WHERE user_id=?', userId)) {
      db.run('INSERT INTO balances (user_id,credits) VALUES (?,0)', userId);
    }
    const bal = db.get('SELECT * FROM balances WHERE user_id=?', userId);
    const snapshot = { coupon_id: coupon.id, batch_id: batch.id, type, value, redeemed_at: ts };
    const insertLedger = (kind: string, label: string, delta: number, balanceAfter: number) => {
      try {
        db.run(
          'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at,snapshot_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
          uid(), userId, '', kind, coupon.id, label, delta, balanceAfter, ts, JSON.stringify(snapshot),
        );
      } catch {
        db.run(
          'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          uid(), userId, '', kind, coupon.id, label, delta, balanceAfter, ts,
        );
      }
    };
    if (type === 'credits') {
      const next = (bal.credits ?? 0) + value;
      db.run(
        'UPDATE balances SET credits=?, total_topup=COALESCE(total_topup,0)+? WHERE user_id=?',
        next, value, userId,
      );
      insertLedger('coupon_redeem', `兑换码到账 ${value} 积分`, value, next);
      return {
        ok: true, already_redeemed: false, type, value, credits_granted: value,
        credits: next, member_sku: bal.member_sku ?? null,
        member_expires_at: bal.member_expires_at ?? null,
        message: `兑换成功，${value} 积分已到账`,
      };
    }
    // 会员天数：顺延现有到期时间；无套餐时落默认 sku 以便权益绑定生效
    const sku = bal.member_sku || opts.defaultMemberSku || 'creator';
    const base =
      bal.member_expires_at && new Date(bal.member_expires_at).getTime() > Date.now()
        ? new Date(bal.member_expires_at)
        : new Date();
    const started =
      bal.member_expires_at && new Date(bal.member_expires_at).getTime() > Date.now()
        ? bal.member_started_at ?? ts
        : ts;
    base.setDate(base.getDate() + value);
    const exp = base.toISOString();
    db.run(
      'UPDATE balances SET member_sku=?, member_expires_at=?, member_started_at=? WHERE user_id=?',
      sku, exp, started, userId,
    );
    try {
      db.run(
        'INSERT INTO membership_history (id,user_id,sku,order_id,started_at,expires_at,source,created_at) VALUES (?,?,?,?,?,?,?,?)',
        uid(), userId, sku, coupon.id, ts, exp, 'coupon', ts,
      );
    } catch { /* 历史表未就绪不阻塞兑换 */ }
    insertLedger('coupon_redeem', `兑换码开通/续费会员 ${value} 天`, 0, bal.credits ?? 0);
    return {
      ok: true, already_redeemed: false, type, value, days_granted: value,
      credits: bal.credits ?? 0, member_sku: sku, member_expires_at: exp,
      message: `兑换成功，会员已延长 ${value} 天，到期 ${exp.slice(0, 10)}`,
    };
  });
}
