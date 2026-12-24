import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { DynamicConfigService } from '../config-center/dynamic-config.service';
import { AdminService } from '../admin/admin.service';
import { MailService } from './mail.service';
import { DomainEventsService } from '../common/domain-events';

/**
 * 忘记密码 · 邮箱链接找回（用户端 3100 与后台 3102 共用一套令牌体系）。
 *
 * 选链接不选验证码：现有体系没有邮箱验证码基础设施（无发送/校验/尝试次数
 * 状态机），链接令牌是 32 字节加密随机、DB 只存 SHA-256 哈希、单次使用，
 * 与现有 setup/login 页面形态直接契合，也不需要为 6 位码再做防爆破尝试上限。
 *
 * 防枚举：申请接口无论邮箱存在与否、管理员是否绑定邮箱，恒定状态码与文案；
 * 发信异步进行（不 await SMTP），响应再垫到最短时长，时序不泄露账号存在性。
 * 邮件未配置是系统状态、对所有邮箱一致明示 503，不泄露账号信息，也不假装已发。
 *
 * 限流：同邮箱冷却（默认 60s）+ 同邮箱日上限（默认 5）+ 同 IP 日上限（默认 20，
 * 用户/管理员合并计数），均可在配置中心 mail.reset_* 调整；重置提交另有 IP 时限。
 *
 * 重置成功：更新密码哈希、清 must_change_password（管理员）、失效该账号全部
 * 未用令牌、踢掉该账号全部会话。审计落 password_reset_audit_logs（管理员事件
 * 另镜像一份到 admin_audit_logs 供后台审计页查看），绝不记录令牌/密码明文。
 */

export type ResetAccountType = 'user' | 'admin';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nowIso = () => new Date().toISOString();
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** scrypt 密码摘要：salt:hash(64B)，与 auth.service / admin.service 同格式 */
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

interface AccountRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  status: string | null;
  username?: string;
}

interface TokenRow {
  id: string;
  account_type: ResetAccountType;
  account_id: string;
  expires_at: string;
  used_at: string | null;
  invalidated_at: string | null;
}

@Injectable()
export class PasswordResetService implements OnModuleInit {
  private readonly logger = new Logger(PasswordResetService.name);
  private tableReady = false;

  constructor(
    private readonly db: StorageService,
    private readonly mail: MailService,
    @Optional() private readonly config?: DynamicConfigService,
    @Optional() private readonly adminService?: AdminService,
    @Optional() private readonly events?: DomainEventsService,
  ) {}

  onModuleInit() {
    try {
      this.ensureReady();
    } catch (e) {
      this.logger.warn(`password_reset_* 初始化失败: ${(e as Error).message}`);
    }
  }

  private get dbReady() {
    try {
      return !!this.db?.db;
    } catch {
      return false;
    }
  }

  /** 惰性建表（幂等）：令牌只存哈希；尝试表支撑限流；审计表不记明文 */
  private ensureReady() {
    if (this.tableReady || !this.dbReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id             TEXT PRIMARY KEY,
        account_type   TEXT NOT NULL,
        account_id     TEXT NOT NULL,
        token_hash     TEXT NOT NULL UNIQUE,
        email_hash     TEXT NOT NULL,
        request_ip     TEXT,
        created_at     TEXT NOT NULL,
        expires_at     TEXT NOT NULL,
        used_at        TEXT,
        invalidated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_prt_account
        ON password_reset_tokens(account_type, account_id, used_at, invalidated_at);
      CREATE TABLE IF NOT EXISTS password_reset_attempts (
        id           TEXT PRIMARY KEY,
        kind         TEXT NOT NULL,
        account_type TEXT NOT NULL,
        email_hash   TEXT,
        ip           TEXT,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pra_email
        ON password_reset_attempts(kind, account_type, email_hash, created_at);
      CREATE INDEX IF NOT EXISTS idx_pra_ip
        ON password_reset_attempts(kind, ip, created_at);
      CREATE TABLE IF NOT EXISTS password_reset_audit_logs (
        id           TEXT PRIMARY KEY,
        account_type TEXT NOT NULL,
        account_id   TEXT,
        email_hash   TEXT,
        action       TEXT NOT NULL,
        ip           TEXT,
        detail       TEXT DEFAULT '',
        created_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pral_created
        ON password_reset_audit_logs(created_at DESC);
    `);
    // 存量库 admin_users 可能尚无 email 列（迁移在 AdminService.ensureReady）：
    // 这里同口径幂等补列，避免找回查询因缺列报错
    try {
      const cols = this.db.all<{ name: string }>('PRAGMA table_info(admin_users)');
      if (cols.length && !cols.some((c) => c.name === 'email')) {
        this.db.db.exec('ALTER TABLE admin_users ADD COLUMN email TEXT');
      }
    } catch {
      /* admin_users 尚不存在时跳过，AdminService 建表时自带 email 列 */
    }
    this.tableReady = true;
  }

  /* ------------------------------ 配置读取 ------------------------------ */

  private cfgNumber(key: string, fallback: number): number {
    try {
      const n = this.config?.getNumber(key, fallback) ?? fallback;
      return Number.isFinite(n) ? n : fallback;
    } catch {
      return fallback;
    }
  }

  private ttlMinutes(): number {
    const n = Math.floor(this.cfgNumber('mail.reset_token_ttl_minutes', 30));
    return Math.min(24 * 60, Math.max(5, n || 30));
  }

  /** 找回页状态：页面据此明示「邮件未配置」；不含任何账号信息 */
  status(accountType: ResetAccountType) {
    const configured = this.mail.isConfigured();
    return {
      ok: true,
      account_type: accountType,
      mail_configured: configured,
      token_ttl_minutes: this.ttlMinutes(),
      message: configured
        ? '填写账号邮箱，我们会发送重置链接。'
        : accountType === 'admin'
          ? '邮件服务尚未配置，暂时无法通过邮箱找回管理员密码。请联系超级管理员，或在本机运行管理员密码重置脚本。'
          : '邮件服务尚未配置，暂时无法通过邮箱找回密码，请联系管理员处理。',
    };
  }

  /* ------------------------------ 申请找回 ------------------------------ */

  async forgot(accountType: ResetAccountType, rawEmail: unknown, ip: string) {
    const started = Date.now();
    const email = String(rawEmail ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254) {
      throw new BadRequestException('请输入有效的邮箱地址');
    }
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureReady();
    const emailHash = sha256(email);

    this.assertForgotRateLimit(accountType, emailHash, ip);

    if (!this.mail.isConfigured()) {
      this.audit(accountType, null, emailHash, 'password_reset:request_mail_not_configured', ip, '');
      await this.padTiming(started);
      throw new HttpException(
        {
          message:
            accountType === 'admin'
              ? '邮件服务尚未配置，暂时无法通过邮箱找回管理员密码。请联系超级管理员，或在本机运行管理员密码重置脚本。'
              : '邮件服务尚未配置，暂时无法通过邮箱找回密码，请联系管理员处理。',
          code: 'MAIL_NOT_CONFIGURED',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const account = this.findAccount(accountType, email);
    if (account && (account.status ?? 'active') === 'active') {
      const token = randomBytes(32).toString('base64url');
      const ttl = this.ttlMinutes();
      const expiresAt = new Date(Date.now() + ttl * 60 * 1000).toISOString();
      const tokenId = randomUUID();
      this.db.tx(() => {
        // 新申请使旧链接失效：同一时刻至多一条可用链接
        this.db.run(
          `UPDATE password_reset_tokens SET invalidated_at = ?
           WHERE account_type = ? AND account_id = ? AND used_at IS NULL AND invalidated_at IS NULL`,
          nowIso(), accountType, account.id,
        );
        this.db.run(
          `INSERT INTO password_reset_tokens
             (id,account_type,account_id,token_hash,email_hash,request_ip,created_at,expires_at)
           VALUES (?,?,?,?,?,?,?,?)`,
          tokenId, accountType, account.id, sha256(token), emailHash, ip, nowIso(), expiresAt,
        );
      });
      this.audit(accountType, account.id, emailHash, 'password_reset:request_accepted', ip, '');
      // 异步发信：不让 SMTP 时延泄露账号是否存在；失败则失效令牌并记审计，
      // 用户冷却后可重新申请（响应文案已提示查收，未收到可重试）
      const link = `${this.baseUrl(accountType)}/reset-password?token=${encodeURIComponent(token)}`;
      void this.mail
        .send({
          to: email,
          subject:
            accountType === 'admin'
              ? '【元弈梦媒后台】重置管理员密码'
              : '【元弈梦媒】重置你的登录密码',
          text: this.mailText(accountType, link, ttl),
          html: this.mailHtml(accountType, link, ttl),
        })
        .catch((e: Error) => {
          try {
            this.db.run(
              'UPDATE password_reset_tokens SET invalidated_at = ? WHERE id = ? AND used_at IS NULL',
              nowIso(), tokenId,
            );
          } catch {
            /* noop */
          }
          this.audit(
            accountType, account.id, emailHash, 'password_reset:mail_failed', ip,
            String(e?.message ?? 'send failed').slice(0, 300),
          );
          this.logger.warn(`找回邮件发送失败（${accountType}）：${String(e?.message ?? '').slice(0, 200)}`);
        });
    } else {
      // 账号不存在 / 已停用 / 管理员未绑定该邮箱：做等量哈希工作，恒定响应
      sha256(randomBytes(32).toString('base64url'));
      this.audit(
        accountType, account?.id ?? null, emailHash, 'password_reset:request_accepted', ip,
        account ? 'account_inactive' : 'no_account',
      );
    }

    await this.padTiming(started);
    const ttl = this.ttlMinutes();
    return {
      ok: true,
      message:
        accountType === 'admin'
          ? `如果该邮箱已绑定管理员账号，我们已发送重置链接，请查收邮箱（含垃圾箱）。未绑定邮箱的管理员无法通过邮件找回，请联系超级管理员或在本机运行重置脚本。链接 ${ttl} 分钟内有效。`
          : `如果该邮箱已注册，我们已发送重置链接，请查收邮箱（含垃圾箱）。链接 ${ttl} 分钟内有效，未收到请稍后重试。`,
      expires_in_minutes: ttl,
    };
  }

  /* ------------------------------ 提交重置 ------------------------------ */

  reset(
    accountType: ResetAccountType,
    body: { token?: string; new_password?: string; confirm_password?: string; password?: string },
    ip: string,
  ) {
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureReady();
    const token = String(body?.token ?? '').trim();
    const newPassword = String(body?.new_password ?? body?.password ?? '');
    const confirm = body?.confirm_password;

    this.assertResetRateLimit(accountType, ip);

    const fail = (reason: string, accountId: string | null = null): never => {
      this.audit(accountType, accountId, null, 'password_reset:reset_failed', ip, reason);
      throw new HttpException(
        { message: '重置链接无效或已过期，请重新申请找回。', code: 'RESET_TOKEN_INVALID' },
        HttpStatus.BAD_REQUEST,
      );
    };

    if (!token || token.length < 20 || token.length > 200) fail('malformed_token');
    if (confirm !== undefined && String(confirm) !== newPassword) {
      throw new BadRequestException('两次输入的密码不一致');
    }

    const row = this.db.get<TokenRow>(
      'SELECT * FROM password_reset_tokens WHERE token_hash = ? AND account_type = ?',
      sha256(token), accountType,
    );
    if (!row) fail('unknown_token');
    if (row!.used_at) fail('token_used', row!.account_id);
    if (row!.invalidated_at) fail('token_invalidated', row!.account_id);
    if (row!.expires_at <= nowIso()) fail('token_expired', row!.account_id);

    const account = this.findAccountById(accountType, row!.account_id);
    if (!account || (account.status ?? 'active') !== 'active') {
      fail('account_inactive', row!.account_id);
    }

    // 密码强度与现有规则一致：用户端邮箱登录 >=6；管理员初始化 >=10 且不能与
    // 用户名/邮箱相同（改密页 >=8，找回属自设新密码，按初始化的更严口径）
    if (accountType === 'user') {
      if (newPassword.length < 6) throw new BadRequestException('密码至少 6 位');
      if (account!.email && newPassword.toLowerCase() === account!.email.toLowerCase()) {
        throw new BadRequestException('密码不能与邮箱相同');
      }
    } else {
      if (newPassword.length < 10) throw new BadRequestException('管理员密码至少 10 位');
      if (account!.username && newPassword.toLowerCase() === account!.username.toLowerCase()) {
        throw new BadRequestException('密码不能与用户名相同');
      }
      if (account!.email && newPassword.toLowerCase() === account!.email.toLowerCase()) {
        throw new BadRequestException('密码不能与邮箱相同');
      }
    }
    if (account!.password_hash && verifyPassword(newPassword, account!.password_hash)) {
      throw new BadRequestException('新密码不能与当前密码相同');
    }

    const passwordHash = hashPassword(newPassword);
    this.db.tx(() => {
      // 单次使用：条件更新抢占令牌，并发重复提交只有一个能成功
      const claimed: any = this.db.run(
        `UPDATE password_reset_tokens SET used_at = ?
         WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL AND expires_at > ?`,
        nowIso(), row!.id, nowIso(),
      );
      if (!claimed || Number(claimed.changes ?? 0) !== 1) {
        throw new HttpException(
          { message: '重置链接无效或已过期，请重新申请找回。', code: 'RESET_TOKEN_INVALID' },
          HttpStatus.BAD_REQUEST,
        );
      }
      if (accountType === 'user') {
        this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, account!.id);
        this.db.run('DELETE FROM sessions WHERE user_id = ?', account!.id);
      } else {
        this.db.run(
          'UPDATE admin_users SET password_hash = ?, must_change_password = 0 WHERE id = ?',
          passwordHash, account!.id,
        );
        this.db.run('DELETE FROM admin_sessions WHERE admin_id = ?', account!.id);
      }
      // 重置即撤销全部会话：实时层推 revoked 并断开所有在线连接
      this.events?.emit('auth.session.revoked', {
        kind: accountType === 'user' ? 'user' : 'admin', principalId: account!.id, reason: 'password_reset',
      });
      // 失效该账号全部未用令牌（本次已 used，其余一并作废）
      this.db.run(
        `UPDATE password_reset_tokens SET invalidated_at = ?
         WHERE account_type = ? AND account_id = ? AND used_at IS NULL AND invalidated_at IS NULL`,
        nowIso(), accountType, account!.id,
      );
    });
    this.audit(accountType, account!.id, null, 'password_reset:reset_success', ip, '');
    return { ok: true, message: '密码已重置，请使用新密码登录。', next: '/login' };
  }

  /* ------------------------------ 内部实现 ------------------------------ */

  private findAccount(accountType: ResetAccountType, email: string): AccountRow | undefined {
    if (accountType === 'user') {
      return this.db.get<AccountRow>(
        'SELECT id,email,password_hash,status FROM users WHERE email = ? COLLATE NOCASE LIMIT 1',
        email,
      );
    }
    // 管理员仅认已绑定邮箱（email 列非空且匹配），用户名不能用来找回
    return this.db.get<AccountRow>(
      `SELECT id,username,email,password_hash,status FROM admin_users
       WHERE email IS NOT NULL AND email != '' AND email = ? COLLATE NOCASE
         AND COALESCE(status,'active') != 'deleted'
       LIMIT 1`,
      email,
    );
  }

  private findAccountById(accountType: ResetAccountType, id: string): AccountRow | undefined {
    if (accountType === 'user') {
      return this.db.get<AccountRow>(
        'SELECT id,email,password_hash,status FROM users WHERE id = ?', id,
      );
    }
    return this.db.get<AccountRow>(
      'SELECT id,username,email,password_hash,status FROM admin_users WHERE id = ?', id,
    );
  }

  private baseUrl(accountType: ResetAccountType): string {
    const key = accountType === 'admin' ? 'site.admin_domain' : 'site.domain';
    const fallback = accountType === 'admin' ? 'http://127.0.0.1:3102' : 'http://127.0.0.1:3100';
    let value = fallback;
    try {
      value = this.config?.getString(key, fallback)?.trim() || fallback;
    } catch {
      value = fallback;
    }
    if (!/^https?:\/\/[^\s/]+/i.test(value)) value = fallback;
    return value.replace(/\/+$/, '');
  }

  private mailText(accountType: ResetAccountType, link: string, ttl: number): string {
    const who = accountType === 'admin' ? '元弈梦媒后台管理员' : '元弈梦媒';
    return [
      `你正在重置${who}账号的登录密码。`,
      '',
      `请在 ${ttl} 分钟内打开下面的链接设置新密码（链接只能使用一次）：`,
      link,
      '',
      '重置成功后，该账号在所有设备上的登录会话都会失效，需要用新密码重新登录。',
      '如果不是你本人申请，请忽略这封邮件，你的密码不会被修改。',
    ].join('\n');
  }

  private mailHtml(accountType: ResetAccountType, link: string, ttl: number): string {
    const who = accountType === 'admin' ? '元弈梦媒后台管理员' : '元弈梦媒';
    const safe = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return [
      '<div style="font-family:-apple-system,\'PingFang SC\',sans-serif;font-size:14px;line-height:1.8;color:#1d1d20">',
      `<p>你正在重置${who}账号的登录密码。</p>`,
      `<p>请在 ${ttl} 分钟内点击下面的链接设置新密码（链接只能使用一次）：</p>`,
      `<p><a href="${safe}" style="color:#2f6df6">${safe}</a></p>`,
      '<p>重置成功后，该账号在所有设备上的登录会话都会失效，需要用新密码重新登录。</p>',
      '<p style="color:#6b6b73">如果不是你本人申请，请忽略这封邮件，你的密码不会被修改。</p>',
      '</div>',
    ].join('');
  }

  /** 申请限流：先计数再记录本次尝试，超限抛 429（文案不涉及账号存在性） */
  private assertForgotRateLimit(accountType: ResetAccountType, emailHash: string, ip: string) {
    const cooldownSec = Math.max(0, Math.floor(this.cfgNumber('mail.reset_cooldown_seconds', 60)));
    const emailDaily = Math.max(1, Math.floor(this.cfgNumber('mail.reset_daily_limit_per_email', 5)));
    const ipDaily = Math.max(1, Math.floor(this.cfgNumber('mail.reset_daily_limit_per_ip', 20)));
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    const last = this.db.get<{ created_at: string }>(
      `SELECT created_at FROM password_reset_attempts
       WHERE kind = 'forgot' AND account_type = ? AND email_hash = ?
       ORDER BY created_at DESC LIMIT 1`,
      accountType, emailHash,
    );
    const emailCount =
      this.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM password_reset_attempts
         WHERE kind = 'forgot' AND account_type = ? AND email_hash = ? AND created_at > ?`,
        accountType, emailHash, dayAgo,
      )?.n ?? 0;
    const ipCount = ip
      ? this.db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM password_reset_attempts
           WHERE kind = 'forgot' AND ip = ? AND created_at > ?`,
          ip, dayAgo,
        )?.n ?? 0
      : 0;

    let retryAfter = 0;
    if (last && cooldownSec > 0) {
      const elapsed = (Date.now() - new Date(last.created_at).getTime()) / 1000;
      if (elapsed < cooldownSec) retryAfter = Math.ceil(cooldownSec - elapsed);
    }
    const dailyHit = emailCount >= emailDaily || ipCount >= ipDaily;

    // 无论放行与否都记录尝试：被限流的请求同样计入日上限，防持续刷
    this.db.run(
      'INSERT INTO password_reset_attempts (id,kind,account_type,email_hash,ip,created_at) VALUES (?,?,?,?,?,?)',
      randomUUID(), 'forgot', accountType, emailHash, ip || null, nowIso(),
    );

    if (retryAfter > 0 || dailyHit) {
      this.audit(
        accountType, null, emailHash, 'password_reset:request_rate_limited', ip,
        dailyHit ? 'daily_limit' : 'cooldown',
      );
      throw new HttpException(
        {
          message: dailyHit
            ? '找回申请次数已达今日上限，请明天再试，或联系管理员处理。'
            : '申请过于频繁，请稍后再试，并留意已发送的邮件（含垃圾箱）。',
          code: 'RATE_LIMITED',
          retry_after_seconds: dailyHit ? 3600 : retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** 重置提交限流：同 IP 每小时上限，防令牌爆破与接口刷量 */
  private assertResetRateLimit(accountType: ResetAccountType, ip: string) {
    if (!ip) return;
    const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
    const count =
      this.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM password_reset_attempts
         WHERE kind = 'reset' AND ip = ? AND created_at > ?`,
        ip, hourAgo,
      )?.n ?? 0;
    this.db.run(
      'INSERT INTO password_reset_attempts (id,kind,account_type,email_hash,ip,created_at) VALUES (?,?,?,?,?,?)',
      randomUUID(), 'reset', accountType, null, ip, nowIso(),
    );
    if (count >= 30) {
      this.audit(accountType, null, null, 'password_reset:reset_rate_limited', ip, '');
      throw new HttpException(
        { message: '尝试次数过多，请稍后再试。', code: 'RATE_LIMITED', retry_after_seconds: 3600 },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** 审计：自有表全量记录；管理员且账号已知时镜像 admin_audit_logs。detail 永不含令牌/密码 */
  private audit(
    accountType: ResetAccountType,
    accountId: string | null,
    emailHash: string | null,
    action: string,
    ip: string,
    detail: string,
  ) {
    try {
      this.db.run(
        `INSERT INTO password_reset_audit_logs
           (id,account_type,account_id,email_hash,action,ip,detail,created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        randomUUID(), accountType, accountId, emailHash, action, ip || null,
        String(detail ?? '').slice(0, 500), nowIso(),
      );
    } catch (e) {
      this.logger.warn(`找回审计写入失败 ${action}: ${(e as Error).message}`);
    }
    if (accountType === 'admin' && accountId && this.adminService) {
      this.adminService.audit(accountId, action, 'password-reset', { ip, detail });
    }
  }

  /** 响应时序垫平：申请接口最短 250ms，抹平查库/建令牌的细微差异 */
  private async padTiming(started: number) {
    const wait = 250 - (Date.now() - started);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** 请求 IP：默认 socket 地址；仅配置 risk.trust_forwarded_for 开启时信 XFF 首段 */
export function requestIp(req: any, config?: DynamicConfigService): string {
  let trust = false;
  try {
    trust = config?.getBool('risk.trust_forwarded_for', false) ?? false;
  } catch {
    trust = false;
  }
  if (trust) {
    const forwarded = String(req?.headers?.['x-forwarded-for'] ?? '')
      .split(',')[0]
      ?.trim();
    if (forwarded) return forwarded.replace(/^::ffff:/i, '');
  }
  return String(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress ?? req?.ip ?? '')
    .replace(/^::ffff:/i, '');
}
