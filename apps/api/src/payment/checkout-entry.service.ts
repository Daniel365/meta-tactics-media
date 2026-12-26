import { Injectable, Logger } from '@nestjs/common';
import {
  deriveEntrySource,
  generateEntryToken,
  hashEntryToken,
  type DeriveEntrySourceResult,
  type EntryContextRecord,
} from 'meta-payment-core';
import { StorageService } from '../storage/storage.service';

/**
 * entry_token 签发与派生（契约 1.2 §2.1，参考微信支付信任边界）。
 *
 * - 只能由服务端在渲染可购买页面/商品响应时签发（账单目录、付费墙等），
 *   不提供「前端报 entry_source 换 token」的接口；
 * - 令牌随机不透明（≥128 bit 熵），服务端只存 SHA-256 哈希；
 * - quote 校验后派生 entry_source 并快照进订单；校验失败记 unknown，
 *   归因永不阻断支付，伪造类写安全审计日志（不泄露校验细节给前端）。
 */
@Injectable()
export class CheckoutEntryService {
  private readonly logger = new Logger(CheckoutEntryService.name);
  private tableReady = false;

  constructor(private readonly storage: StorageService) {}

  private ensureTable(): boolean {
    if (this.tableReady) return true;
    try {
      if (!this.storage?.db) return false;
      this.storage.exec(`
        CREATE TABLE IF NOT EXISTS checkout_entry_contexts (
          token_hash TEXT PRIMARY KEY,
          app_code TEXT NOT NULL,
          entry_source TEXT NOT NULL,
          intent_type TEXT NOT NULL,
          subject_type TEXT NOT NULL,
          subject_id TEXT NOT NULL,
          user_id TEXT,
          guest_id TEXT,
          session_id_hash TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_checkout_entry_expires
          ON checkout_entry_contexts (expires_at);
      `);
      this.tableReady = true;
      return true;
    } catch (e) {
      this.logger.warn(`[checkout] entry 上下文表建表失败：${(e as Error).message}`);
      return false;
    }
  }

  /**
   * 签发入口上下文。签发点必须是服务端知道自己在渲染哪个功能面的响应；
   * 返回给前端的只有不透明令牌与过期时间，前端不构造、不解析。
   */
  issue(input: {
    entry_source: string;
    intent_type: string;
    subject_type: string;
    subject_id: string;
    user_id?: string | null;
    guest_id?: string | null;
    session_id?: string | null;
    ttl_minutes?: number;
  }): { entry_token: string; expires_at: string } | null {
    if (!this.ensureTable()) return null;
    const entryToken = generateEntryToken();
    const ttl = Math.min(120, Math.max(5, input.ttl_minutes ?? 30));
    const expiresAt = new Date(Date.now() + ttl * 60_000).toISOString();
    try {
      // 顺手清理过期上下文，避免表无限增长
      this.storage.run(
        'DELETE FROM checkout_entry_contexts WHERE expires_at <= ?',
        new Date().toISOString(),
      );
      this.storage.run(
        `INSERT INTO checkout_entry_contexts
           (token_hash,app_code,entry_source,intent_type,subject_type,subject_id,
            user_id,guest_id,session_id_hash,expires_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        hashEntryToken(entryToken),
        'metadream',
        input.entry_source,
        input.intent_type,
        input.subject_type,
        String(input.subject_id),
        input.user_id ?? null,
        input.guest_id ?? null,
        input.session_id ? hashEntryToken(input.session_id) : null,
        expiresAt,
        new Date().toISOString(),
      );
    } catch (e) {
      this.logger.warn(`[checkout] entry_token 签发失败：${(e as Error).message}`);
      return null;
    }
    return { entry_token: entryToken, expires_at: expiresAt };
  }

  /** quote 时派生 entry_source；失败一律 unknown 不阻断，伪造类记审计 */
  derive(
    entryToken: string | null | undefined,
    input: {
      intent_type: string;
      subject_type: string;
      subject_id: string;
      user_id?: string | null;
    },
  ): DeriveEntrySourceResult {
    const token = String(entryToken ?? '').trim();
    if (!token || !this.ensureTable()) {
      return { entry_source: 'unknown', audit_reason: null };
    }
    let record: EntryContextRecord | undefined;
    try {
      record = this.storage.get(
        'SELECT * FROM checkout_entry_contexts WHERE token_hash = ?',
        hashEntryToken(token),
      );
    } catch {
      record = undefined;
    }
    const result = deriveEntrySource(record ?? null, {
      app_code: 'metadream',
      intent_type: input.intent_type,
      subject_type: input.subject_type,
      subject_id: input.subject_id,
      user_id: input.user_id,
    });
    if (result.audit_reason) {
      this.logger.warn(
        `[checkout] entry_token 校验未过（${result.audit_reason}），来源记 unknown，支付不受影响`,
      );
    }
    return result;
  }
}
