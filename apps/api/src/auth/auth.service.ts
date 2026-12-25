import {
  Injectable,
  Optional,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { StorageService, DEMO_USER_ID, DEMO_WORKSPACE_ID } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { DomainEventsService } from '../common/domain-events';
import {
  USER_COOKIE, USER_SESSION_TTL_MS, USER_SESSION_TTL_SEC,
  clearSessionCookies, normalizeSessionCandidates, sessionRenewal, writeSessionCookie,
  type SessionInput,
} from '../common/session-cookie';
import { randomBytes, scryptSync, timingSafeEqual, createHash, randomUUID } from 'node:crypto';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 会话有效期 30 天：TTL 与 cookie 名统一定义在 common/session-cookie */

/** scrypt 密码摘要：salt:hash(64B)，不引入额外依赖 */
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored?: string | null): boolean {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hex] = stored.split(':');
  const a = scryptSync(password, salt, 64);
  const b = Buffer.from(hex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: StorageService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly events?: DomainEventsService,
  ) {}

  /**
   * 开发演示回落开关：默认关闭，未登录不再回落演示账号（计费/邀请接口 401）。
   * 本地开发想免登录看演示数据时，启动 env 设 DEV_DEMO_FALLBACK=1，
   * 或后台配置 security.dev_demo_fallback=true。生产环境禁止开启。
   */
  devDemoFallback(): boolean {
    try {
      // DB（配置中心）> env DEV_DEMO_FALLBACK 回落 > 默认关，见 config-schemas
      return this.config?.getBool('security.dev_demo_fallback')
        ?? (process.env.DEV_DEMO_FALLBACK === '1' || process.env.DEV_DEMO_FALLBACK === 'true');
    } catch {
      return false;
    }
  }

  /** 真实登录用户 id，未登录返回空串（不回落演示账号）；后台禁用/软删（users.status='disabled'/'deleted'）视为未登录 */
  realUserId(sid?: SessionInput, res?: any): string {
    const userId = this.resolveSession(sid, res)?.userId ?? '';
    if (!userId) return '';
    try {
      const row = this.db.get(
        "SELECT id FROM users WHERE id = ? AND COALESCE(status,'active') NOT IN ('disabled','deleted')",
        userId,
      );
      return row ? userId : '';
    } catch {
      // 老库未补 status 列时回落旧判断，不阻塞登录
      return this.db.get('SELECT id FROM users WHERE id = ?', userId) ? userId : '';
    }
  }

  /** 计费/邀请等敏感接口用：未登录直接 401（开发回落开启时返回演示账号） */
  requireUserId(sid?: SessionInput, res?: any): string {
    const userId = this.realUserId(sid, res);
    if (userId) return userId;
    if (this.devDemoFallback()) return DEMO_USER_ID;
    throw new UnauthorizedException('请先登录');
  }

  /**
   * 当前登录态。preferredWs 来自 ?ws= 或 cookie wsid，
   * 只有确实属于该用户时才采用，否则回落到最早创建的工作台。
   */
  me(sid?: SessionInput, preferredWs?: string, res?: any) {
    const userId = this.sessionUser(sid, res);
    if (!userId) throw new UnauthorizedException('未登录');
    const user = this.db.get(
      'SELECT id,email,name,wechat_openid FROM users WHERE id = ?',
      userId,
    );
    if (!user) throw new UnauthorizedException('用户不存在');
    const pick = (id?: string) =>
      id
        ? this.db.get(
            'SELECT w.id,w.name,w.theme,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=? AND w.id=?',
            userId,
            id,
          )
        : undefined;
    const ws =
      pick(preferredWs) ??
      this.db.get(
        'SELECT w.id,w.name,w.theme,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.created_at LIMIT 1',
        userId,
      );
    const list = this.db.all(
      'SELECT w.id,w.name,w.theme,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=? ORDER BY w.created_at',
      userId,
    );
    return {
      user,
      // 收紧：无工作台不再冒充演示工作台（仅开发演示开关开启时回落），前端据 null 引导建工作台
      workspace: ws ?? (this.devDemoFallback() ? { id: DEMO_WORKSPACE_ID, name: 'AI自媒体工作台', role: 'owner', theme: 'plum' } : null),
      workspaces: list,
      csrf_token: this.csrfFor(userId),
    };
  }

  status(sid?: SessionInput, res?: any) {
    // 会话落库后仍然要和 users 行对得上才算数：账号被删/被清库时，
    // sessions 里可能还留着一条指向已不存在用户的记录，直接当未登录并清掉。
    // 候选新名 metadream_sid 优先、旧名 sid 仅 DB 有效才认，认了在 res 上补写新名。
    const session = this.resolveSession(sid, res);
    const userId = session?.userId ?? '';
    // 与通知/socket 的 resolveUserSession 同口径：禁用/删除账号视为未登录，
    // 避免页面假装已登录、通知接口却 401 的口径不一致
    const alive = userId
      ? Boolean(this.db.get(
          "SELECT id FROM users WHERE id = ? AND COALESCE(status,'active') NOT IN ('disabled','deleted')",
          userId,
        ))
      : false;
    if (session && userId && !alive) this.dropSession(session.sid);
    return {
      authenticated: alive,
      providers: { wechat: true, email: true },
      demo: !alive,
    };
  }

  /** 微信绑定信息：读取 users.wechat_openid */
  wechatStatus(sid?: SessionInput, res?: any) {
    const userId = this.sessionUser(sid, res);
    const user = this.db.get('SELECT id,name,wechat_openid FROM users WHERE id = ?', userId);
    return {
      bound: Boolean(user?.wechat_openid),
      nickname: user?.wechat_openid ? (user.name ?? '微信用户') : '',
      bound_at: user?.wechat_openid ? '已绑定当前账号' : '',
    };
  }

  /** 生成绑定二维码：返回一次性 token 与模拟二维码内容 */
  wechatBindQrcode(sid?: SessionInput, res?: any) {
    const userId = this.sessionUser(sid, res);
    const token = randomBytes(12).toString('hex');
    this.bindTokens.set(token, userId);
    return { token, qrcode: `WECHAT_BIND://${token}`, expires_in: 300 };
  }

  /** 确认绑定：演示环境将 token 换成当前用户的微信身份 */
  wechatBind(sid?: SessionInput, body?: { token?: string }, res?: any) {
    const userId = this.sessionUser(sid, res);
    const token = String(body?.token ?? '');
    if (!token || !this.bindTokens.has(token)) {
      return { ok: false, message: '二维码已失效，请重新获取' };
    }
    const tokenUser = this.bindTokens.get(token);
    this.bindTokens.delete(token);
    if (tokenUser !== userId) return { ok: false, message: '绑定令牌与当前账号不匹配' };
    const openid = `wechat.${randomBytes(10).toString('hex')}`;
    this.db.run('UPDATE users SET wechat_openid = ? WHERE id = ?', openid, userId);
    return { ok: true, nickname: '微信用户' };
  }

  /** 解绑：仅演示，真实环境需走微信开放平台 */
  wechatUnbind(sid?: SessionInput, res?: any) {
    const userId = this.sessionUser(sid, res);
    this.db.run('UPDATE users SET wechat_openid = NULL WHERE id = ?', userId);
    return { ok: true };
  }

  logout(sid?: SessionInput, res?: any) {
    const candidates = normalizeSessionCandidates(sid, 'user');
    const current = this.resolveSession(candidates);
    // 候选中凡在本仓 DB 有会话行的都注销（防旧名里另一条有效会话登出后复活）；
    // 网关的 sid 值查不到本仓会话，不受影响。
    for (const candidate of candidates) {
      if (!this.db.get('SELECT sid FROM sessions WHERE sid = ?', candidate.value)) continue;
      this.dropSession(candidate.value);
      // 撤销即断：实时层推 revoked 并主动断开该会话的 socket
      this.events?.emit('auth.session.revoked', { kind: 'user', sessionId: candidate.value, reason: 'logout' });
    }
    // 只清新名 cookie；旧名仅当其值等于当前会话才清（否则可能是网关登录态）
    clearSessionCookies(res, 'user', candidates, current?.sid);
    return { ok: true };
  }

  /**
   * 邮箱登录即注册：
   * - 邮箱不存在 → 自动建号 + 默认工作台，直接登录（is_new=true）
   * - 已存在且带密码 → 校验密码，错则 401
   * - 已存在但无密码（老微信账号）→ 首次用邮箱登录时补设密码，直接放行
   */
  emailLogin(body: { email?: string; password?: string; ref?: string }, res?: any) {
    const email = String(body?.email ?? '').trim().toLowerCase();
    const password = String(body?.password ?? '');
    if (!EMAIL_RE.test(email)) throw new BadRequestException('请输入有效的邮箱地址');
    if (password.length < 6) throw new BadRequestException('密码至少 6 位');

    let user = this.db.get<{ id: string; email: string; name: string; wechat_openid?: string; password_hash?: string; status?: string }>(
      'SELECT id,email,name,wechat_openid,password_hash,status FROM users WHERE email = ?',
      email,
    );
    if (user && ['disabled', 'deleted'].includes(user.status ?? 'active')) {
      throw new UnauthorizedException('账号已被禁用，请联系管理员');
    }
    let isNew = false;
    if (!user) {
      const id = `u_${randomBytes(10).toString('hex')}`;
      const name = email.split('@')[0] || '创作者';
      this.createPersonalWorkspace(id, name, email);
      this.db.run(
        'INSERT INTO users (id,email,password_hash,name,wechat_openid,created_at) VALUES (?,?,?,?,?,?)',
        id, email, hashPassword(password), name, null, new Date().toISOString(),
      );
      user = { id, email, name, wechat_openid: undefined, password_hash: undefined };
      isNew = true;
    } else if (user.password_hash) {
      if (!verifyPassword(password, user.password_hash)) throw new UnauthorizedException('邮箱或密码不正确');
    } else {
      // 老账号（如演示微信账号）首次用邮箱登录：补设密码，视为绑定完成
      this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), user.id);
    }

    const inviteBonus = isNew ? this.bindReferralOnRegister(user.id, body?.ref) : 0;
    const sid = this.newSession(user.id, res);
    return { sid, user_id: user.id, is_new: isNew, invite_bonus: inviteBonus, user: { id: user.id, email: user.email, name: user.name } };
  }

  /**
   * 微信模拟登录即注册：openid 基于传入的 wxCode（演示环境前端生成随机码）。
   * 相同 openid 复用账号；新 openid 自动建号 + 默认工作台。
   */
  wechatLogin(body: { code?: string; ref?: string }, res?: any) {
    const code = String(body?.code ?? '').trim();
    if (!code) throw new BadRequestException('微信登录凭证缺失');
    // 用 code 派生稳定 openid，保证同一浏览器重复扫码拿到同一账号
    const openid = `wechat.${createHash('sha256').update(code).digest('hex').slice(0, 24)}`;
    let user = this.db.get<{ id: string; email: string; name: string; wechat_openid?: string; status?: string }>(
      'SELECT id,email,name,wechat_openid,status FROM users WHERE wechat_openid = ?',
      openid,
    );
    if (user && ['disabled', 'deleted'].includes(user.status ?? 'active')) {
      throw new UnauthorizedException('账号已被禁用，请联系管理员');
    }
    let isNew = false;
    if (!user) {
      const id = `u_${randomBytes(10).toString('hex')}`;
      const name = '微信用户';
      const email = `${openid}@wechat.invalid`;
      this.createPersonalWorkspace(id, name, email);
      this.db.run(
        'INSERT INTO users (id,email,password_hash,name,wechat_openid,created_at) VALUES (?,?,?,?,?,?)',
        id, email, null, name, openid, new Date().toISOString(),
      );
      user = { id, email, name, wechat_openid: openid };
      isNew = true;
    }
    const inviteBonus = isNew ? this.bindReferralOnRegister(user.id, body?.ref) : 0;
    const sid = this.newSession(user.id, res);
    return { sid, user_id: user.id, is_new: isNew, invite_bonus: inviteBonus, user: { id: user.id, email: user.email, name: user.name } };
  }

  /**
   * 注册自动绑定邀请人（推广链接 ?ref=）：仅新用户、码有效、非自荐、未绑过时生效。
   * 绑定成功按配置发被邀奖励积分（referral.invite_bonus_credits，默认 300，可关）。
   * 任何异常都不阻塞注册，返回实际发放积分数。
   */
  private bindReferralOnRegister(userId: string, ref?: string): number {
    const code = String(ref ?? '').trim();
    if (!code) return 0;
    try {
      const row = this.db.get('SELECT user_id FROM referral_codes WHERE code = ?', code);
      if (!row || row.user_id === userId) return 0;
      if (this.db.get('SELECT id FROM referrals WHERE invitee_id = ?', userId)) return 0;
      const now = new Date().toISOString();
      let bonus = 0;
      this.db.tx(() => {
        this.db.run(
          'INSERT INTO referrals (id,inviter_id,invitee_id,bound_at) VALUES (?,?,?,?)',
          randomUUID().replace(/-/g, ''), row.user_id, userId, now,
        );
        const enabled = this.config?.getBool('referral.invite_bonus_enabled') ?? true;
        const amount = Math.max(0, Math.floor(this.config?.getNumber('referral.invite_bonus_credits') ?? 300));
        if (enabled && amount > 0) {
          const bal = this.db.get('SELECT credits FROM balances WHERE user_id = ?', userId);
          const next = (bal?.credits ?? 0) + amount;
          if (bal) this.db.run('UPDATE balances SET credits=? WHERE user_id=?', next, userId);
          else this.db.run('INSERT INTO balances (user_id,credits) VALUES (?,?)', userId, next);
          const ws = this.db.get('SELECT workspace_id FROM members WHERE user_id=? ORDER BY rowid LIMIT 1', userId);
          this.db.run(
            'INSERT INTO ledger (id,user_id,workspace_id,kind,reference,label,delta,balance_after,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
            randomUUID().replace(/-/g, ''), userId, ws?.workspace_id ?? '', 'invite_bonus',
            `invite_bonus:${userId}`, `邀请奖励 ${amount} 积分`, amount, next, now,
          );
          bonus = amount;
        }
      });
      return bonus;
    } catch {
      return 0;
    }
  }

  /** 为新用户建默认工作台：workspaces + members + profiles + settings + balances + referral */
  private createPersonalWorkspace(userId: string, name: string, email: string) {
    const now = new Date().toISOString();
    const wid = `w_${randomBytes(12).toString('hex')}`;
    this.db.run(
      'INSERT INTO workspaces (id,name,track,theme,owner_id,created_at) VALUES (?,?,?,?,?,?)',
      wid, `${name} 的工作台`, 'AI自媒体', 'plum', userId, now,
    );
    this.db.run(
      'INSERT INTO members (id,workspace_id,user_id,role) VALUES (?,?,?,?)',
      `m_${randomBytes(10).toString('hex')}`, wid, userId, 'owner',
    );
    this.db.run('INSERT INTO profiles (workspace_id) VALUES (?)', wid);
    this.db.run('INSERT INTO editorial_profiles (workspace_id) VALUES (?)', wid);
    this.db.run(
      'INSERT INTO workspace_settings (workspace_id,template,updated_at) VALUES (?,?,?)',
      wid, 'ai_media', now,
    );
    this.db.run(
      'INSERT INTO balances (user_id,credits,member_sku,member_expires_at) VALUES (?,?,?,?)',
      userId, 100, null, null,
    );
  }

  private newSession(userId: string, res?: any) {
    const sid = randomBytes(16).toString('hex');
    this.saveSession(sid, userId);
    // 写 httpOnly cookie，前端 fetch credentials:'include' 自动带上
    // express cookie maxAge 单位是毫秒：此前传秒数，浏览器约 43 分钟就过期（登录频掉线根因）
    res?.cookie?.(USER_COOKIE, sid, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: USER_SESSION_TTL_SEC * 1000 });
    return sid;
  }

  /** 供全局 WorkspaceGuard 按会话 cookie 解析真实用户（未登录返回 ''，仅开发演示开关开启时回落演示账号） */
  userIdForSid(sid?: SessionInput, res?: any): string {
    return this.sessionUser(sid, res);
  }

  private bindTokens = new Map<string, string>();

  /* ---------------- 会话读写：一律落库，进程重启不丢 ---------------- */

  private saveSession(sid: string, userId: string) {
    const now = new Date();
    const exp = new Date(now.getTime() + USER_SESSION_TTL_SEC * 1000);
    this.db.run(
      'INSERT OR REPLACE INTO sessions (sid,user_id,created_at,expires_at) VALUES (?,?,?,?)',
      sid, userId, now.toISOString(), exp.toISOString(),
    );
  }

  /**
   * 按候选顺序取会话：新名 metadream_sid 优先，旧名 sid 仅 DB 有效才认
   * （网关 sid 查不到本仓会话）。已过期顺手删掉并试下一个候选。
   * 滑动续期：剩余不足 30 天一半时延 DB expires_at，有 res 时补写新名
   * cookie（旧名迁移也靠这一步补写，不清旧名以免踢网关）。
   */
  private resolveSession(sid?: SessionInput, res?: any): { sid: string; userId: string; legacy: boolean; expiresAt: string } | null {
    for (const candidate of normalizeSessionCandidates(sid, 'user')) {
      const row = this.db.get<{ user_id: string; expires_at: string }>(
        'SELECT user_id,expires_at FROM sessions WHERE sid = ?', candidate.value,
      );
      if (!row) continue;
      if (row.expires_at && row.expires_at <= new Date().toISOString()) {
        this.dropSession(candidate.value);
        continue;
      }
      const renewal = sessionRenewal(row.expires_at, USER_SESSION_TTL_MS);
      if (renewal.renew) {
        this.db.run('UPDATE sessions SET expires_at = ? WHERE sid = ?', renewal.expiresAt, candidate.value);
      }
      if (res && (candidate.legacy || renewal.renew)) {
        writeSessionCookie(res, 'user', candidate.value, USER_SESSION_TTL_MS);
      }
      return { sid: candidate.value, userId: row.user_id, legacy: candidate.legacy, expiresAt: renewal.expiresAt };
    }
    return null;
  }

  /** 取会话用户 id（单 sid 入口）：无效返回空串 */
  private lookupSession(sid: string): string {
    return this.resolveSession(sid)?.userId ?? '';
  }

  private dropSession(sid: string) {
    this.db.run('DELETE FROM sessions WHERE sid = ?', sid);
  }

  /**
   * 邮箱登录（老调用方入口）。
   *
   * 必须把 res 传进来写 Cookie：原来这里只 saveSession 并返回 sid，
   * 浏览器拿不到 sid 就不会发它，结果「登录成功」但下一次请求又是未登录。
   * 有了 res 就走和 emailLogin 完全相同的落地路径，两条入口的登录态行为一致。
   */
  login(email: string, password = '', res?: any) {
    const e = String(email ?? '').trim().toLowerCase();
    const user = this.db.get<{ id: string; password_hash?: string }>('SELECT id,password_hash FROM users WHERE email = ?', e);
    if (!user) throw new UnauthorizedException('账号不存在');
    if (user.password_hash) {
      // 已有密码必须校验（此前此入口不校验，知道邮箱即可登录）
      if (!verifyPassword(String(password ?? ''), user.password_hash)) {
        throw new UnauthorizedException('邮箱或密码不正确');
      }
    } else if (String(password ?? '').length >= 6) {
      // 老演示账号没有密码：按 emailLogin 的规则补设
      this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(String(password)), user.id);
    } else {
      throw new UnauthorizedException('请输入密码');
    }
    const sid = this.newSession(user.id, res);
    return { sid, user_id: user.id, user: { id: user.id } };
  }

  private sessionUser(sid?: SessionInput, res?: any) {
    const real = this.resolveSession(sid, res)?.userId ?? '';
    if (real) return real;
    // 默认不回落演示账号；仅开发开关开启时回落（见 devDemoFallback）
    return this.devDemoFallback() ? DEMO_USER_ID : '';
  }

  private csrfFor(userId: string) {
    return randomBytes(16).toString('hex');
  }
}
