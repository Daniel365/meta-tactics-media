import { runtimeConfigValue } from '../config-center/runtime-config';

export const PRICES = {
  rewrite: 4,
  original: 4,
  continuation: 4,
  rewrite_variants: 12,
  topic_daily: 10,
  /** 采集免费（定版）：不扣积分，异常走网关风控报警+后台处罚 */
  collection: 0,
  analysis: 5,
  knowledge_analysis: 2,
  transcription: 5,
  image: 4,
  video_cover: 4,
  /** 数字人口播成片非会员价（定版：会员 15 / 非会员 18，见 MEMBER_DIGITAL_HUMAN_PRICE） */
  digital_human: 18,
  deep_article: 4,
  ai_review: 8,
} as const;

export type PriceKey = keyof typeof PRICES;

/**
 * 价格进配置中心后台可调（pricing.<key>），未配置回落代码默认值。
 * 后端定价唯一依据；前端/模型报价只核对。0 是合法价格（免费），不能用 >0 判断。
 */
export function priceOf(key: PriceKey): number {
  try {
    const v = runtimeConfigValue(`pricing.${key}`);
    if (v !== null && v !== undefined && v !== '') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  } catch { /* 配置未就绪回落默认 */ }
  return PRICES[key];
}
export function memberPriceOf(): number {
  try {
    const v = runtimeConfigValue('pricing.member_writing');
    if (v !== null && v !== undefined && v !== '') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  } catch { /* 回落 */ }
  return MEMBER_PRICE;
}
export function memberDigitalHumanPriceOf(): number {
  try {
    const v = runtimeConfigValue('pricing.member_digital_human');
    if (v !== null && v !== undefined && v !== '') {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  } catch { /* 回落 */ }
  return MEMBER_DIGITAL_HUMAN_PRICE;
}

export const MEMBER_PRICE = 2;

/** 数字人口播成片会员价（非会员价见 PRICES.digital_human=18） */
export const MEMBER_DIGITAL_HUMAN_PRICE = 15;

export const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));

export interface QuoteLine {
  label: string;
  credits: number;
}

export interface Quote {
  kind: string;
  credits: number;
  breakdown: QuoteLine[];
}

/**
 * 统一计价。member 为 true 时写稿类按会员价 2 积分/篇。
 * 与线上「透明计费」一致：长文 = 正文 + 实际配图张数 × 4。
 */
export function quote(
  kind: string,
  params: Record<string, any> = {},
  member = false,
): Quote {
  const num = (v: any, d = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  switch (kind) {
    case 'rewrite':
    case 'original':
    case 'continuation':
    case 'writing': {
      const credits = member ? memberPriceOf() : priceOf('rewrite');
      return {
        kind: 'writing',
        credits,
        breakdown: [{ label: member ? '会员写稿' : '单篇写稿', credits }],
      };
    }
    case 'rewrite_variants':
      return {
        kind,
        credits: priceOf('rewrite_variants'),
        breakdown: [{ label: '三版口播', credits: priceOf('rewrite_variants') }],
      };
    case 'deep_article': {
      const body = member ? memberPriceOf() : priceOf('deep_article');
      const images = clamp(num(params.images), 0, 6);
      const imgCredits = images * priceOf('image');
      return {
        kind,
        credits: body + imgCredits,
        breakdown: [
          { label: '长文正文', credits: body },
          { label: `动态配图 × ${images}`, credits: imgCredits },
        ],
      };
    }
    case 'transcription': {
      const seconds = num(params.seconds);
      const blocks = Math.max(1, Math.ceil(seconds / 300));
      return {
        kind,
        credits: blocks * priceOf('transcription'),
        breakdown: [
          { label: `转写 ${blocks} × 5 分钟`, credits: blocks * priceOf('transcription') },
        ],
      };
    }
    case 'knowledge_analysis': {
      const count = num(params.count);
      const credits = clamp(count * priceOf('knowledge_analysis'), 5, 60);
      return {
        kind,
        credits,
        breakdown: [{ label: `知识库分析 × ${count} 条`, credits }],
      };
    }
    case 'collection':
      // 采集免费：0 积分且不进价格购物车收费行（用量只记运维成本账）
      return { kind, credits: 0, breakdown: [] };
    case 'video_cover':
      return {
        kind,
        credits: priceOf('video_cover'),
        breakdown: [{ label: '封面生图 × 1', credits: priceOf('video_cover') }],
      };
    case 'digital_human': {
      const credits = member ? memberDigitalHumanPriceOf() : priceOf('digital_human');
      return {
        kind,
        credits,
        breakdown: [{ label: member ? '数字人口播成片（会员价）× 1' : '数字人口播成片 × 1', credits }],
      };
    }
    case 'production': {
      // 成片计价口径：数字人画面会员 15 / 非会员 18；文稿画面是本机合成，不扣积分。
      if (params.avatar) {
        const credits = member ? memberDigitalHumanPriceOf() : priceOf('digital_human');
        return {
          kind,
          credits,
          breakdown: [{ label: member ? '数字人口播成片（会员价）× 1' : '数字人口播成片 × 1', credits }],
        };
      }
      return { kind, credits: 0, breakdown: [{ label: '文稿画面本机合成，不扣积分', credits: 0 }] };
    }
    case 'ai_review':
      return {
        kind,
        credits: priceOf('ai_review'),
        breakdown: [{ label: 'AI 复盘诊断', credits: priceOf('ai_review') }],
      };
    case 'topic_daily':
      return { kind, credits: 0, breakdown: [{ label: '每日选题推荐', credits: 0 }] };
    case 'analysis':
      return {
        kind,
        credits: priceOf('analysis'),
        breakdown: [{ label: '爆款拆解', credits: priceOf('analysis') }],
      };
    default:
      return { kind, credits: 0, breakdown: [] };
  }
}

/**
 * 按模型倍率折算报价。
 *
 * 倍率来自所选模型（builtin 按 credit_multiplier；byok/bridge 为 0，见 ModelRegistry.multiplierFor）。
 * 明细行同步折算，前端弹窗里的每一项都对得上总额；0 积分时标注原因，避免用户以为算错了。
 */
export function scaleQuote(q: Quote, multiplier: number, reason = ''): Quote {
  const m = Number.isFinite(multiplier) && multiplier >= 0 ? multiplier : 1;
  if (m === 1) return q;
  const credits = Math.round(q.credits * m);
  const breakdown = q.breakdown.map((line) => ({
    label: m === 0 ? `${line.label}（${reason || '自带模型，不扣积分'}）` : `${line.label}（×${m}）`,
    credits: Math.round(line.credits * m),
  }));
  return { ...q, credits, breakdown };
}

export function isMember(member: { sku?: string; expires_at?: string } | null): boolean {
  if (!member || !member.sku) return false;
  if (!member.expires_at) return true;
  return new Date(member.expires_at).getTime() > Date.now();
}

export const yuan = (fen: number) => (fen / 100).toFixed(2);
