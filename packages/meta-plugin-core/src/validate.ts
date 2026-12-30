import {
  BUILTIN_PLUGIN_IDS,
  PLUGIN_CONFIG_FIELD_TYPES,
  PLUGIN_TYPES,
  RESERVED_PLUGIN_NAMESPACES,
  type PluginManifestV1,
  type PluginPricing,
} from './contract';

export interface ManifestValidation {
  ok: boolean;
  /** 人话错误清单，逐项可定位到字段；空数组=通过 */
  errors: string[];
}

export interface ValidateManifestOptions {
  /** 宿主的内置 id 保留表（缺省用包内 BUILTIN_PLUGIN_IDS） */
  builtinIds?: string[];
  /** true=允许缺 manifest_version/type 等 v1 字段的旧 manifest（双读一版，只查 id 安全） */
  allowLegacy?: boolean;
}

const ID_SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
const PERMISSION_KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const CONFIG_KEY = /^[a-z][a-z0-9_]*$/;

/** basic 组字段上限（§4.2）：超过的 manifest 审核不通过，逼作者做减法。 */
export const MAX_BASIC_CONFIG_FIELDS = 5;

/**
 * pricing 校验（§13.2 服务端强制口径，包内同一份）：
 * - free 必须不挂会员（member_tier/member_access 均为 none、无积分价）；
 * - buyout 必须有正整数积分价，或会员单通道（included + 等级非 none + 无积分价）；
 * - per_use 必须有正整数按次单价；
 * - discount 必须给会员价且低于原价；included/discount 必须声明等级。
 */
export function validatePricing(pricing: PluginPricing | undefined): string[] {
  const errors: string[] = [];
  if (!pricing) return errors; // 缺省=免费，宿主补 FREE_PRICING 并明示
  const mode = pricing.mode;
  if (!['free', 'buyout', 'per_use'].includes(mode)) {
    errors.push(`pricing.mode 不合法：${String(mode)}（只允许 free/buyout/per_use，不开通订阅）`);
    return errors;
  }
  const tier = pricing.member_tier ?? 'none';
  const access = pricing.member_access ?? 'none';
  if (!['none', 'included', 'discount'].includes(access)) {
    errors.push(`pricing.member_access 不合法：${String(access)}`);
  }
  const posInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0;

  if (mode === 'free') {
    if (tier !== 'none' || access !== 'none') {
      errors.push('pricing.mode=free 时不得挂会员门槛（member_tier/member_access 必须为 none）');
    }
    if (pricing.points_price != null || pricing.per_use_points != null || pricing.member_points_price != null) {
      errors.push('pricing.mode=free 时不得声明积分价格');
    }
  }
  if (mode === 'buyout') {
    const memberOnly = access === 'included' && tier !== 'none' && pricing.points_price == null;
    if (!memberOnly && !posInt(pricing.points_price)) {
      errors.push('pricing.mode=buyout 时 points_price 必须为正整数（会员单通道除外）');
    }
    if (pricing.per_use_points != null) errors.push('pricing.mode=buyout 时不得声明 per_use_points');
  }
  if (mode === 'per_use') {
    if (!posInt(pricing.per_use_points)) {
      errors.push('pricing.mode=per_use 时 per_use_points 必须为正整数');
    }
    if (pricing.points_price != null) errors.push('pricing.mode=per_use 时不得声明 points_price');
  }
  if (access !== 'none' && tier === 'none') {
    errors.push('pricing.member_access 非 none 时必须声明 member_tier 等级');
  }
  if (access === 'discount') {
    if (!posInt(pricing.member_points_price)) {
      errors.push('pricing.member_access=discount 时 member_points_price 必须为正整数');
    } else if (posInt(pricing.points_price) && (pricing.member_points_price as number) >= (pricing.points_price as number)) {
      errors.push('pricing.member_points_price 必须低于 points_price（会员折扣价不得虚高）');
    }
  }
  if (pricing.trial_days != null && !(Number.isInteger(pricing.trial_days) && pricing.trial_days >= 0)) {
    errors.push('pricing.trial_days 必须为非负整数');
  }
  return errors;
}

/**
 * manifest v1 校验：id 命名空间与内置名保留、五类型、permissions、
 * config_schema（字段类型收口/basic≤5/key 唯一）、pricing、entry/lifecycle。
 * 宿主扫描/安装/上架共用同一份；校验不通过的内置 manifest 视为发布事故。
 */
export function validateManifest(input: unknown, options: ValidateManifestOptions = {}): ManifestValidation {
  const errors: string[] = [];
  const m = (input ?? {}) as Partial<PluginManifestV1> & Record<string, any>;
  const builtinIds = options.builtinIds ?? BUILTIN_PLUGIN_IDS;

  // ── id：命名空间 + 内置名保留（§2.1/§12.5） ──
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!id) {
    errors.push('manifest.id 缺失');
  } else {
    const segments = id.split('.');
    if (!segments.every((s) => ID_SEGMENT.test(s))) {
      errors.push(`manifest.id 不合法：${id}（只允许小写字母/数字/连字符，命名空间用 . 分隔）`);
    }
    const isBuiltinId = builtinIds.includes(id);
    if (isBuiltinId && m.builtin !== true) {
      errors.push(`manifest.id ${id} 是内置插件保留名，非内置插件不得冒名使用`);
    }
    // 双读一版：存量旧 manifest 的裸名（如管理员插件）不拦截、不刷警告；冒名/保留命名空间仍拦
    const legacyDualRead = options.allowLegacy && m.manifest_version == null;
    if (!isBuiltinId && segments.length < 2 && m.builtin !== true && !legacyDualRead) {
      errors.push(`manifest.id ${id} 缺作者命名空间（自制插件须用 <author>.<name>，裸名只给内置）`);
    }
    if (m.builtin !== true && segments.length >= 2 && RESERVED_PLUGIN_NAMESPACES.includes(segments[0])) {
      errors.push(`manifest.id ${id} 使用了保留命名空间 ${segments[0]}，不得冒充官方`);
    }
  }

  if (!m.name || typeof m.name !== 'string') errors.push('manifest.name 缺失');
  if (!m.version || typeof m.version !== 'string') errors.push('manifest.version 缺失');

  if (options.allowLegacy && m.manifest_version == null) {
    // 双读一版：旧 manifest 只查 id 安全与基本字段，v1 字段缺失不拦截
    return { ok: errors.length === 0, errors };
  }

  if (m.manifest_version !== 1) {
    errors.push(`manifest.manifest_version 必须为 1（当前 ${String(m.manifest_version ?? '缺失')}）`);
  }
  if (!PLUGIN_TYPES.includes(m.type as any)) {
    errors.push(`manifest.type 不合法：${String(m.type ?? '缺失')}（只允许 ${PLUGIN_TYPES.join('/')}）`);
  }
  if (!m.category || typeof m.category !== 'string') errors.push('manifest.category 缺失');
  if (!m.description || typeof m.description !== 'string') errors.push('manifest.description 缺失');

  // ── permissions ──
  if (m.permissions != null) {
    if (!Array.isArray(m.permissions)) {
      errors.push('manifest.permissions 必须为数组');
    } else {
      const seen = new Set<string>();
      for (const p of m.permissions) {
        if (!p?.key || !PERMISSION_KEY.test(String(p.key))) {
          errors.push(`manifest.permissions 含不合法 key：${String(p?.key ?? '缺失')}`);
        } else if (seen.has(p.key)) {
          errors.push(`manifest.permissions key 重复：${p.key}`);
        } else {
          seen.add(p.key);
        }
        if (!p?.reason || typeof p.reason !== 'string') {
          errors.push(`manifest.permissions[${String(p?.key ?? '?')}] 缺 reason（一句人话说清为什么要）`);
        }
      }
    }
  }

  // ── config_schema ──
  if (m.config_schema != null) {
    if (!Array.isArray(m.config_schema)) {
      errors.push('manifest.config_schema 必须为数组');
    } else {
      const seen = new Set<string>();
      let basic = 0;
      for (const f of m.config_schema) {
        if (!f?.key || !CONFIG_KEY.test(String(f.key))) {
          errors.push(`config_schema 含不合法 key：${String(f?.key ?? '缺失')}（全下划线小写）`);
          continue;
        }
        if (seen.has(f.key)) errors.push(`config_schema key 重复：${f.key}`);
        seen.add(f.key);
        if (!PLUGIN_CONFIG_FIELD_TYPES.includes(f.type)) {
          errors.push(`config_schema[${f.key}].type 不合法：${String(f.type)}（新类型先加进规范）`);
        }
        const group = f.group ?? 'basic';
        if (group !== 'basic' && group !== 'advanced') {
          errors.push(`config_schema[${f.key}].group 不合法：${String(f.group)}（只允许 basic/advanced）`);
        }
        if (group === 'basic') basic += 1;
        if (f.type === 'select' && !f.options?.length && !f.options_from) {
          errors.push(`config_schema[${f.key}] 是 select 但缺 options/options_from`);
        }
      }
      if (basic > MAX_BASIC_CONFIG_FIELDS) {
        errors.push(`config_schema basic 组 ${basic} 个字段超过上限 ${MAX_BASIC_CONFIG_FIELDS}（常用配置做减法，其余进 advanced）`);
      }
    }
  }

  // ── pricing / entry / lifecycle ──
  errors.push(...validatePricing(m.pricing));
  if (m.entry != null && !['builtin', 'declarative', 'script', 'external'].includes(m.entry.kind)) {
    errors.push(`manifest.entry.kind 不合法：${String(m.entry.kind)}`);
  }
  if (m.lifecycle != null) {
    if (!['enable_only', 'install'].includes(m.lifecycle.install)) {
      errors.push(`manifest.lifecycle.install 不合法：${String(m.lifecycle.install)}`);
    }
    if (!['keep_or_purge', 'disable_only'].includes(m.lifecycle.uninstall)) {
      errors.push(`manifest.lifecycle.uninstall 不合法：${String(m.lifecycle.uninstall)}`);
    }
  }

  return { ok: errors.length === 0, errors };
}
