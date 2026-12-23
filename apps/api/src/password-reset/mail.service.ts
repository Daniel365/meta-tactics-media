import { Injectable, Logger, Optional } from '@nestjs/common';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { DynamicConfigService } from '../config-center/dynamic-config.service';

/**
 * 邮件发送（忘记密码找回用）：配置全部走动态配置中心 mail.*（DB > env > 默认，
 * 见 config-schemas.ts），不引入 nodemailer 依赖，用 node:net / node:tls 实现
 * 极简 SMTP 客户端：EHLO →（STARTTLS）→ AUTH LOGIN/PLAIN → MAIL/RCPT/DATA。
 * 与本仓「scrypt 不引入额外依赖」的取向一致；只发纯文本 + HTML 双格式找回邮件。
 *
 * 未配置判定（isConfigured）：mail.enabled 开 + host 非空 + port 合法 +
 * from 能解析出邮箱；user/pass 要么都填、要么都不填（本机无鉴权中继）。
 * 未配置时上层必须明示「邮件未配置」，绝不假装已发送。
 */

export interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  /** true = 465 隐式 TLS；false = 明文连接后按服务器能力 STARTTLS 升级 */
  secure: boolean;
  user: string;
  pass: string;
  /** 发件人原文，可为 addr 或「显示名 <addr>」 */
  from: string;
  fromAddress: string;
  fromName: string;
  allowInsecureTls: boolean;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** 解析 from：「显示名 <addr>」或裸 addr；解析不出合法邮箱返回空地址 */
export function parseFrom(raw: string): { address: string; name: string } {
  const value = String(raw ?? '').trim();
  const m = value.match(/^(.*?)<\s*([^<>]+?)\s*>$/);
  if (m) {
    const address = m[2].trim().toLowerCase();
    return { address: EMAIL_RE.test(address) ? address : '', name: m[1].trim().replace(/^"|"$/g, '') };
  }
  const address = value.toLowerCase();
  return { address: EMAIL_RE.test(address) ? address : '', name: '' };
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(@Optional() private readonly config?: DynamicConfigService) {}

  settings(): SmtpSettings {
    const get = (key: string, fallback = '') => {
      try {
        return this.config?.getString(key, fallback) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const getBool = (key: string, fallback = false) => {
      try {
        return this.config?.getBool(key, fallback) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const getNum = (key: string, fallback: number) => {
      try {
        return this.config?.getNumber(key, fallback) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const from = get('mail.smtp_from');
    const parsed = parseFrom(from);
    return {
      enabled: getBool('mail.enabled', false),
      host: get('mail.smtp_host').trim(),
      port: Math.floor(getNum('mail.smtp_port', 587)),
      secure: getBool('mail.smtp_secure', false),
      user: get('mail.smtp_user').trim(),
      pass: get('mail.smtp_pass'),
      from,
      fromAddress: parsed.address,
      fromName: parsed.name,
      allowInsecureTls: getBool('mail.smtp_allow_insecure_tls', false),
    };
  }

  /** 配置是否足以真发邮件（不联网验证，只看配置完整性） */
  isConfigured(s: SmtpSettings = this.settings()): boolean {
    if (!s.enabled || !s.host || !s.fromAddress) return false;
    if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return false;
    // user/pass 成对：只填一半视为配置不完整，避免运行时才 AUTH 失败
    if (Boolean(s.user) !== Boolean(s.pass)) return false;
    return true;
  }

  /** 发一封邮件；失败抛错（上层记审计并失效令牌），成功 resolve。永不把 pass 写进日志。 */
  async send(msg: MailMessage): Promise<void> {
    const s = this.settings();
    if (!this.isConfigured(s)) throw new Error('邮件服务未配置');
    const to = String(msg.to ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(to)) throw new Error('收件邮箱格式不正确');
    const raw = buildMime(s, to, msg);
    await smtpDeliver(s, to, raw);
    this.logger.log(`找回邮件已投递 SMTP（to 域名 ${to.split('@')[1] ?? ''}）`);
  }
}

/** RFC2047 编码非 ASCII 头（主题 / 显示名） */
function encodeHeader(value: string): string {
  const v = String(value ?? '');
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  return `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

function buildMime(s: SmtpSettings, to: string, msg: MailMessage): string {
  const boundary = `md_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const fromHeader = s.fromName
    ? `${encodeHeader(s.fromName)} <${s.fromAddress}>`
    : s.fromAddress;
  const lines = [
    `From: ${fromHeader}`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(msg.text, 'utf8').toString('base64')),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(msg.html, 'utf8').toString('base64')),
    `--${boundary}--`,
    '',
  ];
  return lines.join('\r\n');
}

function wrapBase64(b64: string): string {
  return b64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '');
}

/* --------------------------- 极简 SMTP 客户端 --------------------------- */

interface SmtpReply {
  code: number;
  text: string;
}

class SmtpSession {
  private buffer = '';
  private waiters: Array<{ resolve: (r: SmtpReply) => void; reject: (e: Error) => void }> = [];
  private lines: string[] = [];

  constructor(private socket: net.Socket | tls.TLSSocket) {
    this.attach(socket);
  }

  private attach(socket: net.Socket | tls.TLSSocket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\r\n')) >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        this.lines.push(line);
        // 多行回复以「NNN-」续行、「NNN 」收尾
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const text = this.lines.join('\n');
          this.lines = [];
          const waiter = this.waiters.shift();
          waiter?.resolve({ code: Number(line.slice(0, 3)), text });
        }
      }
    });
    socket.on('error', (e) => {
      const waiter = this.waiters.shift();
      waiter?.reject(e instanceof Error ? e : new Error(String(e)));
    });
  }

  /** STARTTLS 升级后换 socket，旧监听随旧 socket 一起弃用 */
  upgrade(socket: tls.TLSSocket) {
    this.socket = socket;
    this.buffer = '';
    this.lines = [];
    this.attach(socket);
  }

  read(): Promise<SmtpReply> {
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async cmd(line: string, expect: number[]): Promise<SmtpReply> {
    this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    if (!expect.includes(reply.code)) {
      // 回复文本不含我方口令（口令只以 base64 发出），可安全进错误信息截断展示
      throw new Error(`SMTP ${line.split(' ')[0]} 失败（${reply.code}）：${reply.text.slice(0, 200)}`);
    }
    return reply;
  }

  writeRaw(data: string) {
    this.socket.write(data);
  }

  close() {
    try {
      this.socket.end();
    } catch {
      /* noop */
    }
    try {
      this.socket.destroy();
    } catch {
      /* noop */
    }
  }
}

function connectPlain(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => resolve(socket));
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('SMTP 连接超时'));
    });
    socket.once('error', reject);
  });
}

function connectTls(
  s: SmtpSettings,
  existing: net.Socket | null,
  timeoutMs: number,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: s.host,
      port: s.port,
      socket: existing ?? undefined,
      servername: net.isIP(s.host) ? undefined : s.host,
      rejectUnauthorized: !s.allowInsecureTls,
    });
    socket.setTimeout(timeoutMs);
    socket.once('secureConnect', () => resolve(socket));
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('SMTP TLS 连接超时'));
    });
    socket.once('error', reject);
  });
}

async function smtpDeliver(s: SmtpSettings, to: string, rawMessage: string): Promise<void> {
  const timeoutMs = 15000;
  const heloName = s.fromAddress.split('@')[1] || 'localhost';
  let session: SmtpSession | null = null;
  try {
    if (s.secure) {
      session = new SmtpSession(await connectTls(s, null, timeoutMs));
    } else {
      session = new SmtpSession(await connectPlain(s.host, s.port, timeoutMs));
    }
    const greeting = await session.read();
    if (greeting.code !== 220) throw new Error(`SMTP 握手失败（${greeting.code}）`);

    let ehlo = await session.cmd(`EHLO ${heloName}`, [250]);
    if (!s.secure && /STARTTLS/i.test(ehlo.text)) {
      await session.cmd('STARTTLS', [220]);
      // 升级前必须摘掉明文 socket 的 data 监听，否则 TLS 字节会被当文本解析
      const plain = (session as any).socket as net.Socket;
      plain.removeAllListeners('data');
      plain.removeAllListeners('error');
      const secureSocket = await connectTls(s, plain, timeoutMs);
      session.upgrade(secureSocket);
      ehlo = await session.cmd(`EHLO ${heloName}`, [250]);
    }

    if (s.user && s.pass) {
      if (/AUTH[^\n]*\bLOGIN\b/i.test(ehlo.text) || !/AUTH/i.test(ehlo.text)) {
        await session.cmd('AUTH LOGIN', [334]);
        await session.cmd(Buffer.from(s.user, 'utf8').toString('base64'), [334]);
        await session.cmd(Buffer.from(s.pass, 'utf8').toString('base64'), [235]);
      } else if (/AUTH[^\n]*\bPLAIN\b/i.test(ehlo.text)) {
        const token = Buffer.from(`\0${s.user}\0${s.pass}`, 'utf8').toString('base64');
        await session.cmd(`AUTH PLAIN ${token}`, [235]);
      } else {
        throw new Error('SMTP 服务器不支持 AUTH LOGIN/PLAIN');
      }
    }

    await session.cmd(`MAIL FROM:<${s.fromAddress}>`, [250]);
    await session.cmd(`RCPT TO:<${to}>`, [250, 251]);
    await session.cmd('DATA', [354]);
    // dot-stuffing：行首的 . 再补一个 .，结束符独占一行
    const stuffed = rawMessage.replace(/\r\n\./g, '\r\n..').replace(/^\./, '..');
    session.writeRaw(`${stuffed.endsWith('\r\n') ? stuffed : `${stuffed}\r\n`}.\r\n`);
    const done = await session.read();
    if (done.code !== 250) throw new Error(`SMTP DATA 投递失败（${done.code}）：${done.text.slice(0, 200)}`);
    try {
      await session.cmd('QUIT', [221]);
    } catch {
      /* 已投递成功，QUIT 失败不算失败 */
    }
  } finally {
    session?.close();
  }
}
