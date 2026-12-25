/**
 * 元弈梦媒专属会话 cookie（登录态互顶修复，2026-12-25）。
 *
 * 根因：cookie 不分端口，同为 127.0.0.1 时梦媒旧名 sid / admin_sid 与
 * 元弈网关 3300 / 3302 同名，浏览器里互相覆盖，登录一端就踢掉另一端。
 * 故梦媒改专属名 metadream_sid / metadream_admin_sid。
 *
 * 兼容迁移：读取时新名优先；旧名仅当其值在本仓 DB 会话表有效时才接受
 * （网关的 sid 值查不到本仓会话，自然不认），接受后在有 res 的响应上
 * 补写新名 cookie。绝不主动清除旧名——清掉会踢掉网关登录态；登出时
 * 也只清新名，仅当旧名的值恰等于当前会话时才一并清旧名。
 *
 * 滑动续期：会话剩余有效期不足 TTL 一半时，把 DB expires_at 延到
 * now+TTL；有 res 的鉴权/status/me 路径同时补写 cookie（maxAge=TTL），
 * 无 res 路径（Socket 握手等）至少延 DB，避免挂页面过期。
 */

export const USER_COOKIE = 'metadream_sid';
export const LEGACY_USER_COOKIE = 'sid';
export const ADMIN_COOKIE = 'metadream_admin_sid';
export const LEGACY_ADMIN_COOKIE = 'admin_sid';

/** 用户会话 TTL：30 天（与 cookie maxAge 一致） */
export const USER_SESSION_TTL_SEC = 30 * 86400;
export const USER_SESSION_TTL_MS = USER_SESSION_TTL_SEC * 1000;
/** 管理员会话 TTL 兜底（小时）：实际读配置 security.admin_session_hours */
export const DEFAULT_ADMIN_SESSION_HOURS = 12;

export type SessionKind = 'user' | 'admin';

export interface SessionCandidate {
  value: string;
  cookieName: string;
  /** true=来自旧名 cookie（sid/admin_sid），接受后需补写新名迁移 */
  legacy: boolean;
}

/** 服务层入参：原始 sid 字符串、字符串数组或候选列表都可 */
export type SessionInput = string | string[] | SessionCandidate[] | undefined | null;

export function sessionCookieNames(kind: SessionKind): { current: string; legacy: string } {
  return kind === 'user'
    ? { current: USER_COOKIE, legacy: LEGACY_USER_COOKIE }
    : { current: ADMIN_COOKIE, legacy: LEGACY_ADMIN_COOKIE };
}

export function parseCookieHeader(header: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (!name) continue;
    const raw = rest.join('=');
    try { out[name] = decodeURIComponent(raw); } catch { out[name] = raw; }
  }
  return out;
}

/**
 * 从 req（cookies 对象 + 原始 Cookie 头兜底）或原始 Cookie 头字符串
 * 取会话候选：新名在前、旧名在后，同值去重（保留新名）。
 */
export function sessionCandidates(source: any, kind: SessionKind): SessionCandidate[] {
  const names = sessionCookieNames(kind);
  const fromObj = (source && typeof source === 'object' ? source.cookies : undefined) ?? {};
  const header = typeof source === 'string' ? source : source?.headers?.cookie;
  const fromHeader = parseCookieHeader(header);
  const pick = (name: string): string | undefined => {
    const v = fromObj?.[name] ?? fromHeader[name];
    return typeof v === 'string' && v ? v : undefined;
  };
  const out: SessionCandidate[] = [];
  const current = pick(names.current);
  if (current) out.push({ value: current, cookieName: names.current, legacy: false });
  const legacy = pick(names.legacy);
  if (legacy && legacy !== current) out.push({ value: legacy, cookieName: names.legacy, legacy: true });
  return out;
}

/**
 * 归一化服务层入参为候选列表。裸字符串/字符串数组视为已解析的会话 id
 * （legacy=false）：不据此清旧名 cookie，避免误删网关的 sid。
 */
export function normalizeSessionCandidates(input: SessionInput, kind: SessionKind): SessionCandidate[] {
  if (!input) return [];
  const names = sessionCookieNames(kind);
  const list: SessionCandidate[] = typeof input === 'string'
    ? (input ? [{ value: input, cookieName: names.current, legacy: false }] : [])
    : input.map((item) => typeof item === 'string'
      ? { value: item, cookieName: names.current, legacy: false }
      : item);
  const seen = new Set<string>();
  return list.filter((c) => {
    if (!c?.value || seen.has(c.value)) return false;
    seen.add(c.value);
    return true;
  });
}

/** 写新名会话 cookie（同一 res 内同会话只写一次，守卫+控制器重复调用不叠加） */
export function writeSessionCookie(res: any, kind: SessionKind, sid: string, ttlMs: number): void {
  if (!res?.cookie || !sid) return;
  const key = `${kind}:${sid}`;
  const written: Set<string> = (res.__metadreamSessionCookieWritten ??= new Set<string>());
  if (written.has(key)) return;
  written.add(key);
  try {
    res.cookie(sessionCookieNames(kind).current, sid, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: ttlMs,
    });
  } catch { /* 响应已发送等异常不拖垮鉴权 */ }
}

/**
 * 登出清 cookie：只清新名；旧名仅当其值恰等于当前会话时才清
 * （旧名里装的可能是网关会话，清掉会踢网关）。
 */
export function clearSessionCookies(
  res: any,
  kind: SessionKind,
  candidates: SessionCandidate[],
  currentSid?: string,
): void {
  if (!res?.clearCookie) return;
  const names = sessionCookieNames(kind);
  try { res.clearCookie(names.current, { path: '/' }); } catch { /* 同上 */ }
  const legacy = candidates.find((c) => c.legacy);
  if (currentSid && legacy && legacy.value === currentSid) {
    try { res.clearCookie(names.legacy, { path: '/' }); } catch { /* 同上 */ }
  }
}

/**
 * 滑动续期判定：剩余不足 TTL 一半（或 expires_at 缺失/不可解析）时续到 now+TTL。
 * 调用方须先确认会话未过期（剩余 <=0 的已过期会话不应被续活）。
 */
export function sessionRenewal(
  expiresAt: string | null | undefined,
  ttlMs: number,
  nowMs: number = Date.now(),
): { renew: boolean; expiresAt: string } {
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isFinite(expMs) && expMs - nowMs >= ttlMs / 2) {
    return { renew: false, expiresAt: expiresAt as string };
  }
  return { renew: true, expiresAt: new Date(nowMs + ttlMs).toISOString() };
}
