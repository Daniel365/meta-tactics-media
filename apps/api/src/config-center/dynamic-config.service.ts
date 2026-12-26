import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import {
  BOOTSTRAP_ENV_ITEMS,
  CONFIG_COMPONENT_LABELS,
  CONFIG_SCHEMAS,
  CONFIG_SCHEMA_MAP,
  canonicalConfigSchemaKey,
  type ConfigSchemaItem,
} from './config-schemas';
import { registerRuntimeConfigProvider } from './runtime-config';

const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/* 敏感值加解密：AES-256-GCM，主密钥由 CONFIG_MASTER_KEY sha256 派生。   */
/* 存储格式 enc:v1:<iv_b64>:<tag_b64>:<cipher_b64>，自带版本前缀便于   */
/* 将来换算法时识别旧密文。导出供自测与迁移脚本复用。                    */
/* ------------------------------------------------------------------ */

const ENC_PREFIX = 'enc:v1:';

function deriveKey(masterKey: string): Buffer {
  return createHash('sha256').update(masterKey, 'utf8').digest();
}

function resolveMasterKey(masterKey?: string): string {
  const key = masterKey ?? process.env.CONFIG_MASTER_KEY ?? '';
  if (!key) throw new Error('CONFIG_MASTER_KEY 未配置，无法加解密敏感配置');
  return key;
}

/** 加密明文。无主密钥时抛错——明文落库的开发回落由 DynamicConfigService.set 决定，不在这里静默降级 */
export function encryptValue(plain: string, masterKey?: string): string {
  const key = deriveKey(resolveMasterKey(masterKey));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const cipherText = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${cipherText.toString('base64')}`;
}

/** 解密。非 enc:v1: 前缀视为开发期明文，原样返回；密文损坏 / 密钥不对时抛错 */
export function decryptValue(stored: string, masterKey?: string): string {
  const raw = String(stored ?? '');
  if (!raw.startsWith(ENC_PREFIX)) return raw;
  const parts = raw.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('敏感配置密文格式损坏');
  const [ivB64, tagB64, cipherB64] = parts;
  const key = deriveKey(resolveMasterKey(masterKey));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(cipherB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

/** 掩码：只露最后 4 位（与旧 ConfigService.mask 口径一致），后台与版本表共用 */
export function maskValue(value: string): string {
  const v = String(value ?? '');
  if (!v) return '';
  if (v.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, v.length - 4))}${v.slice(-4)}`;
}

export interface ConfigChangeEvent {
  key: string;
  /** 变更后的生效值（敏感项为明文，仅进程内订阅者可见，勿落日志） */
  value: unknown;
  oldValue: unknown;
  updatedBy: string;
  version: number;
}

interface ConfigRow {
  key: string;
  value: string;
  encrypted: number;
  type: string;
  component: string;
  description: string;
  version: number;
  updated_by: string;
  updated_at: string;
}

/**
 * 动态配置中心服务（新体系，与旧 api/system/config.service.ts 并存）。
 *
 * - 键为点分命名空间（支付通用项为全下划线 canonical，旧 payment.* 双读兼容），
 *   schema 注册表见 config-schemas.ts；读取优先级 canonical DB > 旧 DB > env > 默认，
 *   写入/展示/导出只出 canonical，写 canonical 时清掉旧键行防复活；
 * - 值存 system_configs，变更历史存 system_config_versions；
 * - 敏感项 AES-256-GCM 加密落库（主密钥 CONFIG_MASTER_KEY），
 *   缺主密钥时开发期明文存并 warn 一次，生产必须配主密钥；
 * - 读取走内存缓存，set / rollback 时失效并 emit 变更事件；
 * - db 未就绪（构造期 / 钩子顺序问题）时 get 返回默认值不抛错，
 *   与旧 ConfigService 的 dbReady 模式一致。
 */
@Injectable()
export class DynamicConfigService implements OnModuleInit {
  private readonly logger = new Logger(DynamicConfigService.name);
  private readonly cache = new Map<string, unknown>();
  private readonly listeners = new Set<(event: ConfigChangeEvent) => void>();
  private tableReady = false;
  private warnedPlaintextSecret = false;

  constructor(private readonly db: StorageService) {
    // 纯函数模块（security/net 等）经 runtime-config 桥现读本服务，热生效
    registerRuntimeConfigProvider(this);
  }

  onModuleInit() {
    if (!this.dbReady) {
      this.logger.warn('StorageService 尚未就绪，system_configs 表延后到首次访问时创建');
      return;
    }
    try {
      this.ensureTables();
    } catch (e) {
      this.logger.warn(`system_configs 初始化失败: ${(e as Error).message}`);
    }
  }

  /** db 是否已打开：构造期可能问配置，那时 StorageService 还没 init */
  private get dbReady() {
    try {
      return !!this.db?.db;
    } catch {
      return false;
    }
  }

  /** 惰性建表：钩子顺序不可控时，第一次读写前确保表存在 */
  private ensureTables() {
    if (this.tableReady || !this.dbReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS system_configs (
        key         TEXT PRIMARY KEY,
        value       TEXT,
        encrypted   INTEGER DEFAULT 0,
        type        TEXT,
        component   TEXT,
        description TEXT,
        version     INTEGER DEFAULT 0,
        updated_by  TEXT,
        updated_at  TEXT
      );
      CREATE TABLE IF NOT EXISTS system_config_versions (
        id          TEXT PRIMARY KEY,
        config_key  TEXT,
        version     INTEGER,
        old_value   TEXT,
        new_value   TEXT,
        encrypted   INTEGER DEFAULT 0,
        reason      TEXT,
        updated_by  TEXT,
        created_at  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_system_config_versions_key
        ON system_config_versions(config_key, version);
    `);
    this.tableReady = true;
    // 表刚建好，之前在 db 未就绪时算过的值没进缓存，这里清一次兜底
    this.cache.clear();
  }

  /* ------------------------------ 读取 ------------------------------ */

  private schemaOf(key: string): ConfigSchemaItem {
    const schema = CONFIG_SCHEMA_MAP.get(canonicalConfigSchemaKey(key));
    if (!schema) throw new BadRequestException(`未知配置项：${key}`);
    return schema;
  }

  /** 入站键归一到 canonical（旧 payment.* 通用键 → 全下划线 canonical） */
  canonicalKey(key: string): string {
    return this.schemaOf(key).key;
  }

  /** canonical 键在 DB 是否已有非空行（首次回填判定用；旧键行不算） */
  hasStoredValue(key: string): boolean {
    const schema = this.schemaOf(key);
    if (!this.dbReady) return false;
    this.ensureTables();
    const row = this.db.get<ConfigRow>('SELECT * FROM system_configs WHERE key = ?', schema.key);
    return !!row && (row.value ?? '') !== '';
  }

  /** 生产环境模拟支付护栏：NODE_ENV=production 时 mock 有效值恒关 */
  private mockForcedOff(schema: ConfigSchemaItem): boolean {
    return schema.key === 'payment_mock_enabled' && process.env.NODE_ENV === 'production';
  }

  /** 按 schema 类型解析落库字符串；解析失败回落默认值，不让坏数据打挂读取方 */
  private parseStored(schema: ConfigSchemaItem, raw: string): unknown {
    switch (schema.type) {
      case 'boolean': {
        const v = raw.trim().toLowerCase();
        if (['true', '1', 'on', 'yes'].includes(v)) return true;
        if (['false', '0', 'off', 'no'].includes(v)) return false;
        return schema.defaultValue;
      }
      case 'number': {
        const n = Number(raw);
        if (!Number.isFinite(n)) return schema.defaultValue;
        // 带范围的数值项（订单超时 5–1440）：存量越界读时钳制为整数，不让坏值生效
        if (schema.min !== undefined || schema.max !== undefined) {
          return Math.min(schema.max ?? n, Math.max(schema.min ?? n, Math.round(n)));
        }
        return n;
      }
      case 'json': {
        try {
          return JSON.parse(raw);
        } catch {
          return schema.defaultValue;
        }
      }
      default:
        return raw;
    }
  }

  /** 行内存储值 → 明文字符串（敏感且加密时解密；解密失败回落默认值并告警） */
  private rowPlainText(schema: ConfigSchemaItem, row: ConfigRow): string | null {
    const raw = row.value ?? '';
    if (!schema.secret) return raw;
    if (!row.encrypted && !raw.startsWith(ENC_PREFIX)) return raw; // 开发期明文
    try {
      return decryptValue(raw);
    } catch (e) {
      this.logger.error(`敏感配置 ${schema.key} 解密失败，回落默认值: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * env 回落值：schema.env 对应的环境变量（非空才算），按 schema 类型解析。
   * 无 env 映射 / 未设置 / 解析失败返回 undefined，调用方再落默认值。
   */
  private envValue(schema: ConfigSchemaItem): unknown {
    // 生产忽略 env PAYMENT_MOCK 回落：模拟支付在生产恒关
    if (this.mockForcedOff(schema)) return undefined;
    if (!schema.env) return undefined;
    const raw = process.env[schema.env];
    if (raw === undefined || raw === '') return undefined;
    const parsed = this.parseStored(schema, raw);
    // parseStored 解析失败回落默认值，与「env 未设置」无法区分时以默认值为准即可
    return parsed;
  }

  /**
   * 解析一项的生效值：canonical DB > 旧键 DB（legacyKey 双读）> env 回落 > 默认值。
   * DB 行存在但为空串视为未配置（后台清空即回落）；生产模拟支付有效值恒关，
   * rawValue 保留原始配置值供健康检查告警。rows 可传预读全表（listForAdmin 用）。
   */
  private resolveValue(
    schema: ConfigSchemaItem,
    rows?: Map<string, ConfigRow>,
  ): { value: unknown; rawValue: unknown; source: 'db' | 'env' | 'default'; row?: ConfigRow; warning: string | null } {
    let row: ConfigRow | undefined;
    let plain: string | null = null;
    if (this.dbReady) {
      this.ensureTables();
      const pick = (k: string) => rows ? rows.get(k)
        : this.db.get<ConfigRow>('SELECT * FROM system_configs WHERE key = ?', k);
      row = pick(schema.key);
      if (!row || (row.value ?? '') === '') {
        const legacyRow = schema.legacyKey ? pick(schema.legacyKey) : undefined;
        if (legacyRow && (legacyRow.value ?? '') !== '') row = legacyRow;
        else row = row && (row.value ?? '') !== '' ? row : undefined;
      }
      if (row) plain = this.rowPlainText(schema, row);
    }
    const fromEnv = plain === null ? this.envValue(schema) : undefined;
    const rawValue = plain !== null
      ? this.parseStored(schema, plain)
      : (fromEnv ?? schema.defaultValue);
    const source = plain !== null ? ('db' as const) : fromEnv !== undefined ? ('env' as const) : ('default' as const);
    // 生产护栏：DB/env 里模拟支付为开也强制关，并给出告警文案（健康检查/后台展示）
    let warning: string | null = null;
    let value = rawValue;
    if (this.mockForcedOff(schema)) {
      const envRaw = process.env.PAYMENT_MOCK;
      const envOn = envRaw !== undefined && ['true', '1', 'on', 'yes'].includes(envRaw.trim().toLowerCase());
      if (rawValue === true || envOn) {
        warning = '生产环境模拟支付已强制关闭：配置/环境变量中的开启已被忽略，请在后台关闭模拟支付并移除环境变量回落';
      }
      value = false;
    }
    return { value, rawValue, source, row, warning };
  }

  /**
   * 读一项生效值（旧键入参自动归一 canonical），优先级见 resolveValue。
   * db 未就绪（构造期）走 env > 默认值，不抛错。
   */
  get(key: string): any {
    const schema = this.schemaOf(key);
    if (!this.dbReady) {
      const value = this.envValue(schema) ?? schema.defaultValue;
      return this.mockForcedOff(schema) ? false : value;
    }
    if (this.cache.has(schema.key)) return this.cache.get(schema.key);
    const { value } = this.resolveValue(schema);
    this.cache.set(schema.key, value);
    return value;
  }

  getString(key: string, fallback?: string): string {
    const value = this.get(key);
    if (value === null || value === undefined) return fallback ?? '';
    return typeof value === 'string' ? value : String(value);
  }

  getNumber(key: string, fallback?: number): number {
    const n = Number(this.get(key));
    if (Number.isFinite(n)) return n;
    return fallback ?? Number(this.schemaOf(key).defaultValue) ?? 0;
  }

  getBool(key: string, fallback?: boolean): boolean {
    const value = this.get(key);
    if (typeof value === 'boolean') return value;
    if (value === null || value === undefined) return fallback ?? false;
    return ['true', '1', 'on', 'yes'].includes(String(value).trim().toLowerCase());
  }

  /**
   * 只校验并规范化入参（不写库）：助手配置提议 dry-run 用，
   * 类型不对抛 BadRequest，返回与 set() 落库一致的解析值。
   */
  parseValue(key: string, value: unknown): unknown {
    const schema = this.schemaOf(key);
    const parsed = this.serializeInput(schema, value).parsed;
    this.assertMockSaveAllowed(schema, parsed);
    return parsed;
  }

  /** 生产保存模拟支付=开直接拒绝并明示（不静默改值，避免误以为已开启） */
  private assertMockSaveAllowed(schema: ConfigSchemaItem, parsed: unknown) {
    if (this.mockForcedOff(schema) && parsed === true) {
      throw new BadRequestException(
        '生产环境禁止开启模拟支付（仅开发联调）：已拒绝保存，模拟支付保持关闭',
      );
    }
  }

  /**
   * 单项生效值快照（助手提议 diff / 执行回读用）：敏感项只回掩码，
   * 带来源与版本，口径与 listForAdmin 单项一致。
   */
  snapshot(key: string) {
    const schema = this.schemaOf(key);
    const { value, source, row, warning } = this.resolveValue(schema);
    return {
      key: schema.key,
      component: schema.component,
      label: schema.label,
      desc: schema.desc,
      type: schema.type,
      secret: !!schema.secret,
      restartRequired: !!schema.restartRequired,
      min: schema.min ?? null,
      max: schema.max ?? null,
      warning,
      value: schema.secret ? maskValue(String(value ?? '')) : value,
      defaultValue: schema.secret ? maskValue(String(schema.defaultValue ?? '')) : schema.defaultValue,
      configured: source !== 'default',
      source,
      version: row?.version ?? 0,
      updated_by: row?.updated_by ?? null,
      updated_at: row?.updated_at ?? null,
    };
  }

  /* ------------------------------ 写入 ------------------------------ */

  /** 校验入参类型并序列化为落库字符串；类型不对抛 BadRequest */
  private serializeInput(schema: ConfigSchemaItem, value: unknown): { plain: string; parsed: unknown } {
    switch (schema.type) {
      case 'boolean': {
        if (typeof value === 'boolean') return { plain: String(value), parsed: value };
        if (typeof value === 'string' && ['true', 'false', '1', '0'].includes(value.trim().toLowerCase())) {
          const parsed = ['true', '1'].includes(value.trim().toLowerCase());
          return { plain: String(parsed), parsed };
        }
        if (value === 1 || value === 0) return { plain: String(value === 1), parsed: value === 1 };
        throw new BadRequestException(`${schema.label}（${schema.key}）必须是布尔值`);
      }
      case 'number': {
        const n = typeof value === 'number' ? value : Number(value);
        if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
          throw new BadRequestException(`${schema.label}（${schema.key}）必须是数字`);
        }
        if (schema.min !== undefined || schema.max !== undefined) {
          if (!Number.isInteger(n) || n < (schema.min ?? n) || n > (schema.max ?? n)) {
            throw new BadRequestException(
              `${schema.label}须为 ${schema.min ?? ''}–${schema.max ?? ''} 的整数`,
            );
          }
        }
        return { plain: String(n), parsed: n };
      }
      case 'json': {
        if (typeof value === 'string') {
          try {
            const parsed = JSON.parse(value);
            return { plain: JSON.stringify(parsed), parsed };
          } catch {
            throw new BadRequestException(`${schema.label}（${schema.key}）必须是合法 JSON`);
          }
        }
        if (value !== null && typeof value === 'object') {
          return { plain: JSON.stringify(value), parsed: value };
        }
        throw new BadRequestException(`${schema.label}（${schema.key}）必须是 JSON 对象或数组`);
      }
      default: {
        if (value !== null && typeof value === 'object') {
          throw new BadRequestException(`${schema.label}（${schema.key}）必须是字符串`);
        }
        const plain = value === null || value === undefined ? '' : String(value);
        return { plain, parsed: plain };
      }
    }
  }

  /**
   * 写一项：校验 schema 与类型，敏感项加密落库，写版本历史，
   * 失效缓存并 emit 变更。版本表对敏感项只存掩码（明文不可从历史恢复）。
   */
  set(key: string, value: unknown, updatedBy = 'system', reason = '') {
    const schema = this.schemaOf(key);
    const { plain, parsed } = this.serializeInput(schema, value);
    this.assertMockSaveAllowed(schema, parsed);
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureTables();

    // 写入只写 canonical：旧键入参也落 canonical，并清掉旧键行防清空后复活
    const canonical = schema.key;
    const oldRow = this.db.get<ConfigRow>('SELECT * FROM system_configs WHERE key = ?', canonical);
    const oldValue = this.resolveValue(schema).rawValue;
    const oldPlain = oldRow ? this.rowPlainText(schema, oldRow) : null;
    const version = (oldRow?.version ?? 0) + 1;

    let stored = plain;
    let encrypted = 0;
    if (schema.secret && plain !== '') {
      if (process.env.CONFIG_MASTER_KEY) {
        stored = encryptValue(plain);
        encrypted = 1;
      } else if (!this.warnedPlaintextSecret) {
        this.warnedPlaintextSecret = true;
        this.logger.warn(
          'CONFIG_MASTER_KEY 未配置，敏感配置将以明文落库（仅限开发环境，生产必须配置主密钥）',
        );
      }
    }

    const ts = now();
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO system_configs (key,value,encrypted,type,component,description,version,updated_by,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(key) DO UPDATE SET
           value=excluded.value, encrypted=excluded.encrypted, type=excluded.type,
           component=excluded.component, description=excluded.description,
           version=excluded.version, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
        canonical, stored, encrypted, schema.type, schema.component, schema.desc, version, updatedBy, ts,
      );
      if (schema.legacyKey) {
        this.db.run('DELETE FROM system_configs WHERE key = ?', schema.legacyKey);
      }
      this.db.run(
        `INSERT INTO system_config_versions (id,config_key,version,old_value,new_value,encrypted,reason,updated_by,created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        randomUUID(), canonical, version,
        // 敏感项版本表只存掩码；encrypted 标记的是版本表文本本身是否加密（掩码/明文均为 0）
        schema.secret ? maskValue(oldPlain ?? '') : (oldPlain ?? ''),
        schema.secret ? maskValue(plain) : plain,
        0, reason ?? '', updatedBy, ts,
      );
    });

    this.cache.delete(canonical);
    if (schema.legacyKey) this.cache.delete(schema.legacyKey);
    this.emit({ key: canonical, value: parsed, oldValue, updatedBy, version });
    return {
      key: canonical,
      value: schema.secret ? maskValue(plain) : parsed,
      version,
      source: 'db' as const,
      configured: plain !== '',
      encrypted: encrypted === 1,
    };
  }

  /* --------------------------- 后台展示 --------------------------- */

  /** 全量配置（按组件分组），敏感项脱敏，标注 configured 与来源 db/default */
  listForAdmin() {
    const rows = new Map<string, ConfigRow>();
    if (this.dbReady) {
      this.ensureTables();
      for (const row of this.db.all<ConfigRow>('SELECT * FROM system_configs')) {
        rows.set(row.key, row);
      }
    }

    const groups = new Map<string, { component: string; label: string; items: unknown[] }>();
    for (const schema of CONFIG_SCHEMAS) {
      if (!groups.has(schema.component)) {
        groups.set(schema.component, {
          component: schema.component,
          label: CONFIG_COMPONENT_LABELS[schema.component] ?? schema.component,
          items: [],
        });
      }
      const { value: effective, source, row, warning } = this.resolveValue(schema, rows);
      groups.get(schema.component)!.items.push({
        key: schema.key,
        component: schema.component,
        label: schema.label,
        desc: schema.desc,
        type: schema.type,
        secret: !!schema.secret,
        required: !!schema.required,
        /** 敏感项永远只回掩码 */
        value: schema.secret ? maskValue(String(effective ?? '')) : effective,
        defaultValue: schema.secret ? maskValue(String(schema.defaultValue ?? '')) : schema.defaultValue,
        configured: source !== 'default',
        source,
        /** env 回落变量名（来源为 env 时后台明示，保存后 DB 覆盖） */
        env_name: schema.env ?? null,
        restart_required: !!schema.restartRequired,
        min: schema.min ?? null,
        max: schema.max ?? null,
        warning,
        encrypted: row ? row.encrypted === 1 : false,
        version: row?.version ?? 0,
        updated_by: row?.updated_by ?? null,
        updated_at: row?.updated_at ?? null,
      });
    }
    return {
      groups: [...groups.values()],
      /** 引导项只读明示：是否已配置，不回值、不可在后台编辑（只能改 .env 后重启） */
      bootstrap: BOOTSTRAP_ENV_ITEMS.map((item) => ({
        ...item,
        configured: !!(process.env[item.key] ?? '').trim(),
        source: 'env' as const,
        editable: false,
      })),
    };
  }

  /** 某项的变更历史（新→旧）。敏感项落库即掩码，这里再兜底脱敏一次 */
  versions(key: string) {
    const schema = this.schemaOf(key);
    if (!this.dbReady) return { key: schema.key, versions: [] };
    this.ensureTables();
    // canonical + 旧键历史合并展示（旧键历史只读，写入只产生 canonical 版本）
    const rows = this.db.all(
      `SELECT id,config_key,version,old_value,new_value,encrypted,reason,updated_by,created_at
       FROM system_config_versions WHERE config_key IN (?, ?) ORDER BY created_at DESC, version DESC`,
      schema.key, schema.legacyKey ?? schema.key,
    );
    const present = (v: unknown) => {
      const text = String(v ?? '');
      if (!schema.secret || !text || text.startsWith('*')) return text;
      return maskValue(text);
    };
    return {
      key: schema.key,
      versions: rows.map((row: any) => ({
        ...row,
        old_value: present(row.old_value),
        new_value: present(row.new_value),
      })),
    };
  }

  /**
   * 回滚到指定版本（以该版本的新值为准，生成一个新版本而非改历史）。
   * 敏感项版本表只存掩码、明文不可恢复，直接抛错要求重新填写。
   */
  rollback(key: string, version: number, updatedBy = 'system') {
    const schema = this.schemaOf(key);
    if (schema.secret) {
      throw new BadRequestException(
        `敏感配置「${schema.label}」的版本历史只保存掩码，无法回滚明文，请在后台重新填写`,
      );
    }
    const target = Number(version);
    if (!Number.isInteger(target) || target <= 0) {
      throw new BadRequestException('version 必须是正整数');
    }
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.ensureTables();
    const row = this.db.get(
      `SELECT new_value FROM system_config_versions
       WHERE config_key IN (?, ?) AND version = ? ORDER BY created_at DESC LIMIT 1`,
      schema.key, schema.legacyKey ?? schema.key, target,
    ) as { new_value: string } | undefined;
    if (!row) throw new BadRequestException(`配置 ${schema.label} 不存在版本 ${target}`);
    const value = this.parseStored(schema, row.new_value ?? '');
    return this.set(schema.key, value, updatedBy, `rollback to v${target}`);
  }

  /* --------------------------- 变更订阅 --------------------------- */

  /** 订阅配置变更，返回取消订阅函数。订阅者抛错不影响写入方 */
  onChange(cb: (event: ConfigChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(event: ConfigChangeEvent) {
    for (const cb of this.listeners) {
      try {
        cb(event);
      } catch (e) {
        this.logger.warn(`配置变更订阅者处理 ${event.key} 失败: ${(e as Error).message}`);
      }
    }
  }
}
