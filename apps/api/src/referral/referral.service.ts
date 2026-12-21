import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

/**
 * 邀请组件：推广码 / 绑定 / 计佣 / 解冻。
 * 规则全部读动态配置（referral.*），代码常量仅作配置缺失时兜底，
 * 与配置 schema 默认值保持一致：首单 20%、90 天内复购 10%、冻结 15 天。
 */
@Injectable()
export class ReferralService {
  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
  ) {}

  private rules() {
    return {
      firstRate: this.config?.getNumber('referral.first_rate') ?? 0.2,
      repeatRate: this.config?.getNumber('referral.repeat_rate') ?? 0.1,
      freezeDays: Math.max(0, Math.floor(this.config?.getNumber('referral.freeze_days') ?? 15)),
      windowDays: Math.max(0, Math.floor(this.config?.getNumber('referral.repeat_window_days') ?? 90)),
      bonusEnabled: this.config?.getBool('referral.invite_bonus_enabled') ?? true,
      bonusCredits: Math.max(0, Math.floor(this.config?.getNumber('referral.invite_bonus_credits') ?? 300)),
    };
  }

  code(userId: string): string {
    let row = this.db.get('SELECT code FROM referral_codes WHERE user_id = ?', userId);
    if (!row) {
      const code =
        'ct' +
        Math.random().toString(36).slice(2, 10).replace(/[^a-zA-Z0-9]/g, '') +
        '_' +
        Math.random().toString(36).slice(2, 4);
      this.db.run('INSERT INTO referral_codes (code,user_id,created_at) VALUES (?,?,?)', code, userId, now());
      row = { code };
    }
    return row.code;
  }

  /** 推广链接域名走配置 site.domain，不再写死旧站域名 */
  private inviteUrl(code: string): string {
    const domain = (this.config?.getString('site.domain') || 'http://127.0.0.1:3100').replace(/\/+$/, '');
    return `${domain}/login?ref=${code}`;
  }

  /** 冻结到期转可结算（惰性执行：读账本/结算前调用，无需独立定时进程也能正确） */
  unfreezeDue() {
    try {
      this.db.run(
        "UPDATE commissions SET status='available' WHERE status='frozen' AND frozen_until IS NOT NULL AND frozen_until <= ? AND amount_fen > 0",
        now(),
      );
    } catch {
      /* 老库无 commissions 表等异常不阻塞读接口 */
    }
  }

  /** GET /api/billing/referral */
  snapshot(userId: string) {
    this.unfreezeDue();
    const code = this.code(userId);
    const r = this.rules();
    const commissions = this.db
      .all('SELECT * FROM commissions WHERE inviter_id = ? ORDER BY created_at DESC', userId)
      .map((c) => ({
        id: c.id,
        order_id: c.order_id,
        amount_fen: c.amount_fen,
        rate: c.rate,
        status: c.status,
        frozen_until: c.frozen_until,
        settled_at: c.settled_at,
        created_at: c.created_at,
      }));
    const sum = (f: (c: any) => boolean) => commissions.filter(f).reduce((a, c) => a + c.amount_fen, 0);
    const invited = this.db.get('SELECT COUNT(*) AS n FROM referrals WHERE inviter_id = ?', userId);
    const bound = this.db.get('SELECT id FROM referrals WHERE invitee_id = ?', userId);
    return {
      code,
      url: this.inviteUrl(code),
      invited_count: invited?.n ?? 0,
      bound_inviter: !!bound,
      invite_bonus_credits: r.bonusEnabled ? r.bonusCredits : 0,
      commissions,
      frozen_fen: sum((c) => c.status === 'frozen'),
      available_fen: sum((c) => c.status === 'available'),
      settled_fen: sum((c) => c.status === 'settled'),
      adjustment_fen: sum((c) => c.amount_fen < 0),
      rules: `单级直推：首笔实付${Math.round(r.firstRate * 100)}%，首笔后${r.windowDays}天内复购${Math.round(r.repeatRate * 100)}%；${r.freezeDays}天冻结，按月结算；退款按原比例冲回。`,
      rate: { first: r.firstRate, repeat: r.repeatRate, freeze_days: r.freezeDays, window_days: r.windowDays },
    };
  }

  /**
   * 绑定邀请人：一次性、不能绑自己、首次付费后不可补绑。
   * 绑定成功发被邀奖励积分（配置可调可关，ledger 幂等防重复发）。
   */
  bind(inviteeId: string, code: string) {
    const clean = String(code ?? '').trim();
    const row = this.db.get('SELECT * FROM referral_codes WHERE code = ?', clean);
    if (!row) throw new BadRequestException('推广码不存在');
    if (row.user_id === inviteeId) throw new BadRequestException('不能绑定自己');
    const existing = this.db.get('SELECT * FROM referrals WHERE invitee_id = ?', inviteeId);
    if (existing) throw new BadRequestException('已绑定邀请关系，不可更换');
    const paid = this.db.get(
      "SELECT id FROM orders WHERE user_id = ? AND status IN ('paid','refunding','refunded','partial_refunded') AND COALESCE(paid_fen, amount_fen, 0) > 0 LIMIT 1",
      inviteeId,
    );
    if (paid) throw new BadRequestException('已完成首次付费，不能再绑定邀请人');
    const r = this.rules();
    let bonus = 0;
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO referrals (id,inviter_id,invitee_id,bound_at) VALUES (?,?,?,?)',
        uid(),
        row.user_id,
        inviteeId,
        now(),
      );
      bonus = this.grantInviteBonus(inviteeId, r);
    });
    return { ok: true, inviter: row.user_id, invite_bonus: bonus };
  }

  /** 被邀奖励发放：ledger reference 幂等，同一用户只发一次 */
  private grantInviteBonus(userId: string, r = this.rules()): number {
    if (!r.bonusEnabled || r.bonusCredits <= 0) return 0;
    const ref = `invite_bonus:${userId}`;
    if (this.db.get('SELECT id FROM ledger WHERE user_id=? AND kind=? AND reference=?', userId, 'invite_bonus', ref)) {
      return 0;
    }
    const bal = this.db.get('SELECT credits FROM balances WHERE user_id = ?', userId);
    const next = (bal?.credits ?? 0) + r.bonusCredits;
    if (bal) this.db.run('UPDATE balances SET credits=? WHERE user_id=?', next, userId);
    else this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,?)', userId, next);
    const ws = this.db.get('SELECT workspace_id FROM members WHERE user_id=? ORDER BY rowid LIMIT 1', userId);
    this.db.run(
      'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      uid(),
      userId,
      ws?.workspace_id ?? '',
      'invite_bonus',
      ref,
      `邀请奖励 ${r.bonusCredits} 积分`,
      r.bonusCredits,
      next,
      now(),
    );
    return r.bonusCredits;
  }

  /**
   * 订单支付成功时计算返佣。幂等：同一订单只计一次（回调重复/查单补单安全）。
   * 规则按订单发生时配置快照落库，事后改比例不影响已产生佣金。
   * 调用方应在订单履约事务内调用；本方法自身不另开事务（db.tx 可重入）。
   */
  accrue(inviteeId: string, orderId: string, amountFen: number) {
    if (amountFen <= 0) return null;
    const existing = this.db.get(
      "SELECT id FROM commissions WHERE order_id = ? AND amount_fen > 0 LIMIT 1",
      orderId,
    );
    if (existing) return null;
    const rel = this.db.get('SELECT * FROM referrals WHERE invitee_id = ?', inviteeId);
    if (!rel) return null;
    const r = this.rules();
    const first = !rel.first_paid_at;
    let rate = 0;
    if (first) {
      rate = r.firstRate;
      const expires = new Date(Date.now() + r.windowDays * 864e5).toISOString();
      this.db.run('UPDATE referrals SET first_paid_at=?, expires_at=? WHERE id=?', now(), expires, rel.id);
    } else {
      const within = rel.expires_at && new Date(rel.expires_at).getTime() > Date.now();
      if (!within) return null;
      rate = r.repeatRate;
    }
    if (rate <= 0) return null;
    const amount = Math.round(amountFen * rate);
    if (amount <= 0) return null;
    const frozenUntil = new Date(Date.now() + r.freezeDays * 864e5).toISOString();
    this.db.run(
      `INSERT INTO commissions
        (id,referral_id,order_id,inviter_id,amount_fen,rate,status,frozen_until,created_at,rule_snapshot_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      uid(),
      rel.id,
      orderId,
      rel.inviter_id,
      amount,
      rate,
      'frozen',
      frozenUntil,
      now(),
      JSON.stringify({ first, first_rate: r.firstRate, repeat_rate: r.repeatRate, freeze_days: r.freezeDays, window_days: r.windowDays, base_fen: amountFen }),
    );
    return { amount_fen: amount, rate, inviter_id: rel.inviter_id };
  }

  /**
   * 退款冲回：冻结/可结算佣金按退款比例扣减；已结算生成负数佣金冲抵后续。
   * refundFen 为本次退款金额，totalFen 为订单实付总额。
   */
  clawback(orderId: string, refundFen: number, totalFen: number) {
    if (refundFen <= 0 || totalFen <= 0) return null;
    const rows = this.db.all(
      'SELECT * FROM commissions WHERE order_id = ? AND amount_fen > 0',
      orderId,
    );
    let adjusted = 0;
    for (const c of rows) {
      const cut = Math.min(c.amount_fen, Math.round((c.amount_fen * refundFen) / totalFen));
      if (cut <= 0) continue;
      adjusted += cut;
      if (c.status === 'settled') {
        this.db.run(
          `INSERT INTO commissions
            (id,referral_id,order_id,inviter_id,amount_fen,rate,status,frozen_until,created_at,reversed_by,rule_snapshot_json)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
          uid(), c.referral_id, orderId, c.inviter_id, -cut, c.rate, 'available', null, now(), c.id,
          JSON.stringify({ clawback_of: c.id, refund_fen: refundFen, total_fen: totalFen }),
        );
      } else {
        const next = c.amount_fen - cut;
        this.db.run(
          'UPDATE commissions SET amount_fen=?, status=? WHERE id=?',
          next,
          next <= 0 ? 'reversed' : c.status,
          c.id,
        );
      }
    }
    return adjusted ? { adjusted_fen: adjusted } : null;
  }
}
