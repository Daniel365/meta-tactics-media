import { CONFIG_SCHEMA_MAP } from './config-schemas';

/**
 * 运行时配置读取桥：给无法走 Nest DI 的纯函数模块（security/keys、common/net、
 * python-runtime 等）一个统一入口，口径与 DynamicConfigService 一致：
 * DB（后台配置中心）> env 回落（schema.env）> schema 默认值。
 *
 * DynamicConfigService 构造时把自己注册进来；注册前（构造期）直接按
 * env > 默认值现算，不抛错。后台改配置后 DynamicConfigService 失效缓存，
 * 这里每次现读，因此热生效。
 */
interface RuntimeConfigProvider {
  get(key: string): unknown;
}

let provider: RuntimeConfigProvider | null = null;

export function registerRuntimeConfigProvider(p: RuntimeConfigProvider): void {
  provider = p;
}

function parseEnvValue(type: string, raw: string): unknown {
  if (type === 'boolean') {
    const v = raw.trim().toLowerCase();
    if (['true', '1', 'on', 'yes'].includes(v)) return true;
    if (['false', '0', 'off', 'no'].includes(v)) return false;
    return undefined;
  }
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }
  if (type === 'json') {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return raw;
}

export function runtimeConfigValue(key: string): unknown {
  if (provider) {
    try {
      return provider.get(key);
    } catch {
      /* 落到 env/默认值兜底，不让配置读取打挂业务 */
    }
  }
  const schema = CONFIG_SCHEMA_MAP.get(key);
  if (!schema) return undefined;
  if (schema.env) {
    const raw = process.env[schema.env];
    if (raw !== undefined && raw !== '') {
      const parsed = parseEnvValue(schema.type, raw);
      if (parsed !== undefined) return parsed;
    }
  }
  return schema.defaultValue;
}

export function runtimeConfigString(key: string, fallback = ''): string {
  const value = runtimeConfigValue(key);
  if (value === null || value === undefined) return fallback;
  const text = typeof value === 'string' ? value : String(value);
  return text === '' ? fallback : text;
}

export function runtimeConfigNumber(key: string, fallback: number): number {
  const n = Number(runtimeConfigValue(key));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function runtimeConfigBool(key: string, fallback = false): boolean {
  const value = runtimeConfigValue(key);
  if (typeof value === 'boolean') return value;
  if (value === null || value === undefined) return fallback;
  return ['true', '1', 'on', 'yes'].includes(String(value).trim().toLowerCase());
}
