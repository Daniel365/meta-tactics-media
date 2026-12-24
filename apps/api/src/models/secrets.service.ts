import { Injectable, Logger } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;

/**
 * 用户自备 API Key 的加解密。
 *
 * 设计取舍：
 * - 没有 SECRET_ENCRYPTION_KEY 时**拒绝写入**，不降级成明文落库。宁可让用户去配环境变量，
 *   也不接受「看起来能用但 key 是裸的」这种静默降级——那是最难发现的一类事故。
 * - 只回 hint（末四位）给前端，明文永不进入任何 GET 响应。
 */
@Injectable()
export class SecretsService {
  private readonly logger = new Logger(SecretsService.name);

  constructor(private readonly db: StorageService) {}

  /** 加密主密钥：优先环境变量，其次按机器派生（本机开发态可用，生产必须显式配）。 */
  private masterKey(): Buffer | null {
    const raw = (process.env.SECRET_ENCRYPTION_KEY ?? '').trim();
    if (raw) {
      // 允许直接给 64 位 hex，或任意口令经 sha256 派生
      if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
      const { createHash } = require('node:crypto') as typeof import('node:crypto');
      return createHash('sha256').update(raw, 'utf8').digest();
    }
    // 本机开发态：用库路径派生一把稳定密钥，避免每次重启后所有 key 失效
    if ((process.env.APP_ENV ?? 'dev') !== 'production') {
      const seed = `${process.env.DATABASE_PATH ?? 'app.db'}::metadream-local`;
      const { createHash } = require('node:crypto') as typeof import('node:crypto');
      return createHash('sha256').update(seed, 'utf8').digest();
    }
    return null;
  }

  get available(): boolean {
    return this.masterKey() !== null;
  }

  /** 存入一把明文 key，返回 secret id。密钥不可用时抛错，绝不明文落库。
   * owner 随行落库（user/admin 隔离）：删供应商级联销毁与审计按 owner 校验，防搬记录串户。 */
  put(rawKey: string, ownerType = '', ownerId = ''): string {
    const plain = String(rawKey ?? '').trim();
    if (!plain) throw new Error('API Key 不能为空');
    const key = this.masterKey();
    if (!key) {
      throw new Error('未配置 SECRET_ENCRYPTION_KEY，拒绝以明文存储 API Key');
    }
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv(ALGO, key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const id = `sec_${randomUUID().replace(/-/g, '')}`;
    try {
      this.db.run(
        'INSERT INTO llm_secrets (id,ciphertext,iv,tag,hint,created_at,owner_type,owner_id) VALUES (?,?,?,?,?,?,?,?)',
        id,
        enc.toString('base64'),
        iv.toString('base64'),
        tag.toString('base64'),
        plain.length > 4 ? plain.slice(-4) : '****',
        new Date().toISOString(),
        ownerType || '',
        ownerId || '',
      );
    } catch (e) {
      // 存量库尚未跑 owner 列迁移时回落旧列集（迁移在 storage 启动时补列，正常不会走到）
      if (!/owner_type|owner_id/.test((e as Error).message)) throw e;
      this.db.run(
        'INSERT INTO llm_secrets (id,ciphertext,iv,tag,hint,created_at) VALUES (?,?,?,?,?,?)',
        id, enc.toString('base64'), iv.toString('base64'), tag.toString('base64'),
        plain.length > 4 ? plain.slice(-4) : '****', new Date().toISOString(),
      );
    }
    return id;
  }

  /** 取出明文。失败返回 ''（解密失败不抛穿到调用方，让上层走降级）。 */
  get(id: string): string {
    if (!id) return '';
    const row = this.db.get<any>('SELECT * FROM llm_secrets WHERE id=?', id);
    if (!row) return '';
    const key = this.masterKey();
    if (!key) return '';
    try {
      const decipher = createDecipheriv(ALGO, key, Buffer.from(row.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(row.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
    } catch (e) {
      this.logger.warn(`secret 解密失败（${id}）：${(e as Error).message}`);
      return '';
    }
  }

  hint(id: string): string {
    if (!id) return '';
    const row = this.db.get<any>('SELECT hint FROM llm_secrets WHERE id=?', id);
    return row?.hint ?? '';
  }

  /** 删除密钥（模型/供应商被删时调用）。给了 owner 就只删本人的，防串户误删；
   * 存量无 owner 的行（owner_type=''）允许被其引用方清理。 */
  drop(id: string, ownerType = '', ownerId = '') {
    if (!id) return;
    if (ownerType && ownerId) {
      try {
        this.db.run(
          "DELETE FROM llm_secrets WHERE id=? AND (owner_type='' OR (owner_type=? AND owner_id=?))",
          id, ownerType, ownerId,
        );
        return;
      } catch { /* owner 列未迁移时回落按 id 删 */ }
    }
    this.db.run('DELETE FROM llm_secrets WHERE id=?', id);
  }
}
