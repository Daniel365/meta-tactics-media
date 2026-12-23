/**
 * 双鉴权安全模块统一出口。
 * 纯函数（可脱离 NestJS 单测） + 一层薄 NestJS 封装（供 controller 注入）。
 */
import { Injectable, Module } from '@nestjs/common';

import {
  computeSignature,
  signRequest,
  verifyRequest,
  type SignRequestOptions,
  type SignedHeaders,
  type VerifyRequestOptions,
  type VerifyRequestResult,
} from './backend-signer';
import {
  signUserTicket,
  verifyUserTicket,
  DEFAULT_TICKET_TTL_SECONDS,
  type VerifyUserTicketOptions,
  type VerifyUserTicketResult,
} from './user-ticket';
import {
  loadBackendKeys,
  loadTicketSecrets,
  getPrimaryBackendKey,
  getPrimaryTicketSecret,
  reloadKeys,
  PRIMARY_BACKEND_KID,
} from './keys';
import { NonceStore, globalNonceStore, nonceKey } from './nonce-store';
import {
  checkAllowlist,
  clientIpOf,
  parseAllowlist,
  type ParsedRule,
} from './ip-allowlist';
import { checkScope, parseScopeMap, type ScopeGrant } from './scope';
import { runtimeConfigString } from '../config-center/runtime-config';

export {
  computeSignature,
  signRequest,
  verifyRequest,
  signUserTicket,
  verifyUserTicket,
  loadBackendKeys,
  loadTicketSecrets,
  getPrimaryBackendKey,
  getPrimaryTicketSecret,
  reloadKeys,
  PRIMARY_BACKEND_KID,
  DEFAULT_TICKET_TTL_SECONDS,
  NonceStore,
  globalNonceStore,
  nonceKey,
  checkAllowlist,
  clientIpOf,
  parseAllowlist,
  checkScope,
  parseScopeMap,
};
export type { ParsedRule, ScopeGrant };
export type {
  SignRequestOptions,
  SignedHeaders,
  VerifyRequestOptions,
  VerifyRequestResult,
  VerifyUserTicketOptions,
  VerifyUserTicketResult,
};

/** 兼容 Node req.headers（小写）与原始 X- 头名；数组取第一项。 */
function header(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()] ?? headers[`x-${name.toLowerCase().replace(/^x-/, '')}`];
  const value = Array.isArray(direct) ? direct[0] : direct;
  return typeof value === 'string' ? value : undefined;
}

/** controller 可直接注入的服务：内部从 env 读取密钥，封装两个纯函数。 */
@Injectable()
export class SecurityService {
  verifyRequest(
    headers: Record<string, string | string[] | undefined>,
    method: string,
    path: string,
    body?: Buffer,
    windowSeconds?: number,
  ): VerifyRequestResult {
    return verifyRequest({
      keys: loadBackendKeys(),
      method,
      path,
      timestamp: header(headers, 'X-Timestamp'),
      nonce: header(headers, 'X-Nonce'),
      signature: header(headers, 'X-Signature'),
      kid: header(headers, 'X-Kid'),
      body,
      windowSeconds,
    });
  }

  /**
   * 专用通道的完整校验：IP 白名单 → 签名 → nonce 防重放 → scope 权限。
   *
   * 为什么要四层而不是一层签名：公网部署下 secret 迟早会泄露。
   *   IP 白名单   —— 位置限制，攻击者得先能从这个 IP 发请求
   *   签名        —— 证明请求是持密钥方发的
   *   nonce 去重  —— 证明这个请求是第一次发（堵住重放）
   *   scope       —— 证明这个调用方有权做这件事（堵住横向越权）
   *
   * 任一层不过都拒绝，错误信息只给原因不给细节（避免探测）。
   */
  verifyInternalRequest(opts: {
    headers: Record<string, string | string[] | undefined>;
    method: string;
    path: string;
    body?: Buffer;
    /** 请求对象，用于取真实客户端 IP */
    req?: { headers?: Record<string, string | string[] | undefined>; ip?: string; socket?: { remoteAddress?: string } };
    /** 需要校验的能力（可选）：平台 + 场景 */
    platform?: string;
    scene?: string;
    windowSeconds?: number;
  }): VerifyRequestResult {
    const { headers, method, path, body, req, platform, scene, windowSeconds } = opts;

    // ① IP 白名单
    const allowRules = parseAllowlist(runtimeConfigString('security.internal_ip_allowlist') || undefined);
    const ip = clientIpOf(req ?? { headers });
    const ipCheck = checkAllowlist(ip, allowRules);
    if (!ipCheck.allowed) {
      return { ok: false, reason: ipCheck.reason, statusCode: 403 };
    }

    // ② 签名（含时间窗口）
    const sig = this.verifyRequest(headers, method, path, body, windowSeconds);
    if (!sig.ok) return sig;

    // ③ nonce 防重放
    const kid = header(headers, 'X-Kid') ?? '';
    const nonce = header(headers, 'X-Nonce') ?? '';
    if (!globalNonceStore.claim(nonceKey(kid, nonce))) {
      return { ok: false, reason: '请求重放（nonce 已使用）', statusCode: 401 };
    }

    // ④ scope 权限
    if (platform && scene) {
      const scopeMap: Map<string, ScopeGrant[]> = parseScopeMap(runtimeConfigString('security.internal_scope_map') || undefined);
      const scopeCheck = checkScope(kid, platform, scene, scopeMap);
      if (!scopeCheck.allowed) {
        return { ok: false, reason: scopeCheck.reason, statusCode: 403 };
      }
    }

    return { ok: true, reason: '', statusCode: 200 };
  }

  verifyUserTicket(authHeaderOrTicket: string | null | undefined): VerifyUserTicketResult {
    const raw = (authHeaderOrTicket ?? '').trim().replace(/^Bearer\s+/i, '');
    return verifyUserTicket(raw, loadTicketSecrets());
  }

  signRequest(options: Omit<SignRequestOptions, 'secret'> & { secret?: string }): SignedHeaders {
    return signRequest({ ...options, secret: options.secret ?? getPrimaryBackendKey() });
  }

  signUserTicket(userUuid: string, ttlSeconds: number = DEFAULT_TICKET_TTL_SECONDS): string {
    return signUserTicket(userUuid, getPrimaryTicketSecret(), ttlSeconds);
  }
}

@Module({
  providers: [SecurityService],
  exports: [SecurityService],
})
export class SecurityModule {}
