import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { CONFIG_GROUPS, CONFIG_ITEMS, CONFIG_MAP, type ConfigItem } from './config.registry';
import { decryptValue, encryptValue } from '../config-center/dynamic-config.service';

const now = () => new Date().toISOString();

/**
 * 运行时配置层。
 *
 * 优先级：页面设置（DB） > 环境变量（process.env） > 代码默认值。
 *
 * 只把「用户在页面改过的项」写进 DB；没改过的项现算，避免 DB 里留一份
 * 和 env 不一致的副本。读取方一律走 get()，不再直接读 process.env。
 */
@Injectable()
export class ConfigService implements OnModuleInit {
  private readonly logger = new Logger(ConfigService.name);

  constructor(private readonly db: StorageService) {}

  onModuleInit() {
    // StorageService.onModuleInit 才打开 db。Nest 的钩子顺序不保证跨模块先跑，
    // 所以这里不能假定 db 已就绪——拿不到就交给 ensureTable() 在首次访问时补建。
    if (!this.dbReady) {
      this.logger.warn('StorageService 尚未就绪，system_settings 表延后到首次访问时创建');
      return;
    }
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS system_settings (
          key        TEXT PRIMARY KEY,
          value      TEXT NOT NULL DEFAULT '',
          is_secret  INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT
        );
      `);
    } catch (e) {
      this.logger.warn(`system_settings 初始化失败: ${(e as Error).message}`);
    }
  }

  /** 惰性建表：钩子顺序不可控时，第一次读写前确保表存在 */
  private tableReady = false;
  /** 公开给 ScheduleService：它直接读写 system_settings 里的调度元数据 */
  ensureTable() {
    if (this.tableReady || !this.dbReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL DEFAULT '',
        is_secret  INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
      );
    `);
    this.tableReady = true;
    // 表刚建好，之前（构造期）算过的投影可能是在 db 未就绪时算的，丢掉重算
    this.invalidate();
  }

  /** db 是否已打开：VideoIntelService 在构造时就问通道状态，那时 StorageService 可能还没 init */
  private get dbReady() {
    try { return !!this.db?.db; } catch { return false; }
  }

  /** 敏感项落库加密（与配置中心同一主密钥/格式）；存量明文行兼容直读，下次保存自动加密 */
  private storedPlain(item: ConfigItem | undefined, raw: string): string {
    if (!item?.secret || !raw.startsWith('enc:v1:')) return raw;
    try {
      return decryptValue(raw);
    } catch (e) {
      this.logger.error(`敏感配置 ${item.key} 解密失败，回落 env/默认值: ${(e as Error).message}`);
      return '';
    }
  }

  /** 读单值：DB 优先，其次 env，最后默认值 */
  get(key: string, fallbackOverride?: string): string {
    // 构造期（db 未就绪）直接走 env，不能抛错——否则整个应用起不来
    if (this.dbReady) {
      this.ensureTable();
      const row = this.db.db.prepare('SELECT value FROM system_settings WHERE key=?').get(key) as { value: string } | undefined;
      if (row) {
        const plain = this.storedPlain(CONFIG_MAP.get(key), row.value);
        if (plain !== '' || !CONFIG_MAP.get(key)?.secret) return plain;
      }
    }
    const fromEnv = process.env[key];
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
    return fallbackOverride ?? CONFIG_MAP.get(key)?.fallback ?? '';
  }

  /** 数字型读取，非法值回落到默认 */
  getNumber(key: string, fallback: number): number {
    const raw = this.get(key);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  getBool(key: string, fallback: boolean): boolean {
    const raw = String(this.get(key)).toLowerCase();
    if (['on', '1', 'true', 'yes'].includes(raw)) return true;
    if (['off', '0', 'false', 'no'].includes(raw)) return false;
    return fallback;
  }

  /** 该项当前值来自哪里 */
  sourceOf(key: string): 'db' | 'env' | 'default' {
    if (this.dbReady) {
      this.ensureTable();
      const row = this.db.db.prepare('SELECT key FROM system_settings WHERE key=?').get(key);
      if (row) return 'db';
    }
    const fromEnv = process.env[key];
    if (fromEnv !== undefined && fromEnv !== '') return 'env';
    return 'default';
  }

  /** 是否已配置（空串视为未配置） */
  isConfigured(key: string): boolean {
    return !!this.get(key).trim();
  }

  /** 掩码：只露最后 4 位，供页面展示 */
  private mask(value: string): string {
    if (!value) return '';
    if (value.length <= 4) return '****';
    return `${'*'.repeat(Math.min(8, value.length - 4))}${value.slice(-4)}`;
  }

  private present(item: ConfigItem) {
    const value = this.get(item.key);
    const source = this.sourceOf(item.key);
    return {
      key: item.key,
      group: item.group,
      label: item.label,
      desc: item.desc,
      type: item.type ?? 'text',
      options: item.options ?? null,
      secret: !!item.secret,
      restart_required: !!item.restartRequired,
      bootstrap: !!item.bootstrap,
      configured: !!value.trim(),
      source,
      /** 敏感项永远只回掩码；明文只在「显示」时单独请求 */
      value: item.secret ? this.mask(value) : value,
      default: item.fallback ?? '',
    };
  }

  /**
   * effective() 的缓存。
   *
   * 每次 present() 要跑 2 次查询（get + sourceOf），4 组 30 项就是 60 次 SQLite 往返。
   * 这里只缓存 CONFIG_ITEMS 的投影结果——调度元数据（schedule_last_* 等）不经过 present()，
   * 由 ScheduleService.status() 直读，所以缓存它不影响调度状态的新鲜度。
   *
   * 失效点：set() / reset() / setMany()。ScheduleService 绕过 set() 直接写表，
   * 但它写的是 schedule_* 元数据而不是 CONFIG_ITEMS 里的项，所以不会留下脏缓存。
   */
  private cache: { groups: ReturnType<ConfigService['buildGroups']> } | null = null;

  private buildGroups() {
    return CONFIG_GROUPS.map((g) => ({
      ...g,
      items: CONFIG_ITEMS.filter((i) => i.group === g.key).map((i) => this.present(i)),
    }));
  }

  /** 缓存作废：写配置后调用，下次 effective() 重新现算 */
  private invalidate() {
    this.cache = null;
  }

  /** 全量生效配置（分好组），给系统配置页与服务连接 tab 共用 */
  effective() {
    if (!this.cache) this.cache = { groups: this.buildGroups() };
    return { groups: this.cache.groups };
  }

  /**
   * 敏感项明文：只有显式点「显示」才取，且不落日志。
   * 不做鉴权以外的额外限制——系统配置页本身是管理面。
   */
  reveal(key: string): string {
    const item = CONFIG_MAP.get(key);
    if (!item) throw new Error('配置项不存在');
    return this.get(key);
  }

  /** 写一项；value 为空串表示「删除覆盖，回落到 env」 */
  set(key: string, value: string) {
    const item = CONFIG_MAP.get(key);
    if (!item) throw new Error(`未知配置项：${key}`);
    if (item.bootstrap) throw new Error(`${item.label} 是引导项，只能在 .env 修改后重启`);
    if (item.type === 'number' && value !== '') {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`${item.label} 必须是正数`);
    }
    const v = String(value ?? '');
    this.ensureTable();
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    if (v === '') {
      this.db.db.prepare('DELETE FROM system_settings WHERE key=?').run(key);
      this.invalidate();
      return { key, value: '', source: this.sourceOf(key) };
    }
    let stored = v;
    if (item.secret && v !== '') {
      if (process.env.CONFIG_MASTER_KEY) {
        stored = encryptValue(v);
      } else {
        this.logger.warn('CONFIG_MASTER_KEY 未配置，敏感配置将以明文落库（仅限开发环境，生产必须配置主密钥）');
      }
    }
    this.db.db.prepare(
      `INSERT INTO system_settings (key,value,is_secret,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    ).run(key, stored, item.secret ? 1 : 0, now());
    this.invalidate();
    return { key, value: item.secret ? this.mask(v) : v, source: 'db' as const };
  }

  /** 批量保存（页面一次提交） */
  setMany(patch: Record<string, string>) {
    const out: any[] = [];
    for (const [k, v] of Object.entries(patch ?? {})) {
      try { out.push(this.set(k, v)); } catch (e) { out.push({ key: k, error: (e as Error).message }); }
    }
    return { updated: out };
  }

  reset(key: string) {
    this.ensureTable();
    if (!this.dbReady) throw new Error('数据库尚未就绪，稍后再试');
    this.db.db.prepare('DELETE FROM system_settings WHERE key=?').run(key);
    this.invalidate();
    return { key, source: this.sourceOf(key) };
  }
}
