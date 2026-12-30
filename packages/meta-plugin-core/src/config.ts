import {
  PLUGIN_CONFIG_FIELD_TYPES,
  type PluginConfigField,
} from './contract';

/**
 * config_schema 全量校验（规范 §4.2，P1）。
 *
 * 两层校验共用同一份：
 * 1. validateConfigSchemaDefinition —— manifest 入库/导入时查 schema 本身
 *    （字段类型收口、basic≤5、key 唯一、options/default/visible_when 自洽）；
 * 2. validateConfigValues —— 保存配置时服务端强制（必填/默认值/类型/范围/
 *    visible_when 联动），不信前端。敏感字段只做形态校验，明文加密与脱敏
 *    由宿主负责，本模块不接触存储。
 */

export const MAX_BASIC_CONFIG_FIELDS = 5;

export interface ConfigFieldError {
  key: string;
  message: string;
}

const CONFIG_KEY = /^[a-z][a-z0-9_]*$/;

/** 私网/回环/链路本地主机判定（声明式地址与 url 字段防内网，§12.4）。
 *  覆盖域名形态与 IP 字面量（含十进制/十六进制整数 IP、IPv6 回环/ULA/链路本地）。
 *  DNS 解析结果校验（防 rebinding）由宿主在真正发请求前做，本函数只看字面量。 */
export function isPrivateHostname(rawHost: string): boolean {
  let host = String(rawHost ?? '').trim().toLowerCase();
  if (!host) return true;
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  host = host.replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.intranet') ||
    host.endsWith('.home') ||
    host.endsWith('.lan') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  // IPv6 字面量
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    if (/^fe[89ab]/.test(host)) return true; // fe80::/10 链路本地
    if (/^f[cd]/.test(host)) return true; // fc00::/7 ULA
    if (host.startsWith('::ffff:')) return isPrivateHostname(host.slice(7));
    return false;
  }
  // 整数 IP（十进制/十六进制/八进制单段形态，如 2130706433 / 0x7f000001）
  if (/^(0x[0-9a-f]+|\d+)$/.test(host)) {
    const n = host.startsWith('0x') ? parseInt(host, 16) : Number(host);
    if (Number.isFinite(n) && n >= 0 && n <= 0xffffffff) {
      const a = Math.floor(n / 0x1000000) % 256;
      const b = Math.floor(n / 0x10000) % 256;
      return isPrivateIpv4(a, b);
    }
    return true;
  }
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|\d+)$/.test(p))) {
    const nums = parts.map((p) =>
      p.startsWith('0x') ? parseInt(p, 16) : p.length > 1 && p.startsWith('0') ? parseInt(p, 8) : Number(p),
    );
    if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    return isPrivateIpv4(nums[0], nums[1]);
  }
  // 无点主机名（intranet 短名）一律按内网处理
  if (!host.includes('.')) return true;
  return false;
}

function isPrivateIpv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // 链路本地/云元数据
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // 组播/保留
  return false;
}

/** 公网 URL 字面量校验：只许 http/https、必须有公网主机名、禁止内嵌凭证。 */
export function validatePublicUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return '请输入合法的 http:// 或 https:// 地址';
  }
  if (!['http:', 'https:'].includes(url.protocol)) return '只允许 http/https 地址';
  if (url.username || url.password) return '地址中不得内嵌账号密码';
  if (isPrivateHostname(url.hostname)) return '地址指向内网/本机，已拒绝（防内网访问）';
  return null;
}

/** schema 本身校验：manifest 校验与导入校验共用。返回人话错误清单。 */
export function validateConfigSchemaDefinition(schema: unknown): string[] {
  const errors: string[] = [];
  if (schema == null) return errors;
  if (!Array.isArray(schema)) return ['manifest.config_schema 必须为数组'];
  const seen = new Set<string>();
  let basic = 0;
  for (const f of schema as PluginConfigField[]) {
    if (!f?.key || !CONFIG_KEY.test(String(f.key))) {
      errors.push(`config_schema 含不合法 key：${String(f?.key ?? '缺失')}（全下划线小写）`);
      continue;
    }
    if (seen.has(f.key)) errors.push(`config_schema key 重复：${f.key}`);
    seen.add(f.key);
    if (!f.label || typeof f.label !== 'string') {
      errors.push(`config_schema[${f.key}] 缺 label（一句人话，不写字段名）`);
    }
    if (!PLUGIN_CONFIG_FIELD_TYPES.includes(f.type)) {
      errors.push(`config_schema[${f.key}].type 不合法：${String(f.type)}（新类型先加进规范）`);
      continue;
    }
    const group = f.group ?? 'basic';
    if (group !== 'basic' && group !== 'advanced') {
      errors.push(`config_schema[${f.key}].group 不合法：${String(f.group)}（只允许 basic/advanced）`);
    }
    if (group === 'basic') basic += 1;
    if ((f.type === 'select' || f.type === 'multi_select') && !f.options?.length && !f.options_from) {
      errors.push(`config_schema[${f.key}] 是 ${f.type} 但缺 options/options_from`);
    }
    if (f.options?.length) {
      const vals = new Set<string>();
      for (const o of f.options) {
        if (!o || typeof o.value !== 'string' || typeof o.label !== 'string') {
          errors.push(`config_schema[${f.key}].options 每项须为 {label, value} 字符串`);
          break;
        }
        if (vals.has(o.value)) errors.push(`config_schema[${f.key}].options value 重复：${o.value}`);
        vals.add(o.value);
      }
    }
    if (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max) {
      errors.push(`config_schema[${f.key}] min 大于 max`);
    }
    if (f.pattern) {
      try {
        new RegExp(f.pattern);
      } catch {
        errors.push(`config_schema[${f.key}].pattern 不是合法正则`);
      }
      if (f.pattern.length > 200) errors.push(`config_schema[${f.key}].pattern 过长（防正则滥用）`);
    }
    if (f.visible_when) {
      if (!f.visible_when.key || f.visible_when.key === f.key) {
        errors.push(`config_schema[${f.key}].visible_when.key 不合法（不能指向自己）`);
      }
    }
    if (f.default !== undefined) {
      const dv = validateSingleValue(f, f.default, { forDefault: true });
      if (dv.error) errors.push(`config_schema[${f.key}].default 不合法：${dv.error}`);
    }
    if (f.sensitive === true && !['text', 'secret', 'url'].includes(f.type)) {
      errors.push(`config_schema[${f.key}] sensitive 只适用于 text/secret/url 字段`);
    }
  }
  // visible_when 引用的 key 必须存在（第二遍，允许前向引用）
  for (const f of schema as PluginConfigField[]) {
    if (f?.visible_when?.key && !seen.has(f.visible_when.key)) {
      errors.push(`config_schema[${f.key}].visible_when 引用了不存在的字段 ${f.visible_when.key}`);
    }
  }
  if (basic > MAX_BASIC_CONFIG_FIELDS) {
    errors.push(
      `config_schema basic 组 ${basic} 个字段超过上限 ${MAX_BASIC_CONFIG_FIELDS}（常用配置做减法，其余进 advanced）`,
    );
  }
  return errors;
}

/** visible_when 联动：被依赖字段当前值（缺省取其 default）等于 equals 才可见。 */
export function isConfigFieldVisible(
  field: PluginConfigField,
  values: Record<string, any>,
  schema: PluginConfigField[] = [],
): boolean {
  if (!field.visible_when) return true;
  const dep = schema.find((f) => f.key === field.visible_when!.key);
  const cur = values?.[field.visible_when.key] ?? dep?.default;
  return cur === field.visible_when.equals || String(cur ?? '') === String(field.visible_when.equals);
}

function isEmptyValue(raw: any): boolean {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '') ||
    (Array.isArray(raw) && raw.length === 0);
}

function validateSingleValue(
  f: PluginConfigField,
  raw: any,
  opts: { forDefault?: boolean; allowedOptions?: string[] } = {},
): { value?: any; error?: string } {
  const label = f.label || f.key;
  switch (f.type) {
    case 'boolean': {
      if (typeof raw === 'boolean') return { value: raw };
      if (raw === 'true' || raw === 1 || raw === '1') return { value: true };
      if (raw === 'false' || raw === 0 || raw === '0') return { value: false };
      return { error: `${label} 必须是开关值（true/false）` };
    }
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) return { error: `${label} 请填写数字` };
      if (f.integer && !Number.isInteger(n)) return { error: `${label} 必须是整数` };
      if (typeof f.min === 'number' && n < f.min) return { error: `${label} 不能小于 ${f.min}` };
      if (typeof f.max === 'number' && n > f.max) return { error: `${label} 不能大于 ${f.max}` };
      return { value: n };
    }
    case 'select': {
      const val = String(raw);
      const allowed = opts.allowedOptions ?? (f.options ?? []).map((o) => o.value);
      if (allowed.length && !allowed.includes(val)) return { error: `${label} 请选择有效选项` };
      return { value: val };
    }
    case 'multi_select': {
      const vals = (Array.isArray(raw) ? raw : String(raw).split(','))
        .map((x: any) => String(x).trim())
        .filter(Boolean);
      const allowed = opts.allowedOptions ?? (f.options ?? []).map((o) => o.value);
      if (allowed.length && vals.some((v) => !allowed.includes(v))) {
        return { error: `${label} 含无效选项` };
      }
      return { value: [...new Set(vals)].slice(0, 50) };
    }
    case 'folder_scope': {
      const vals = (Array.isArray(raw) ? raw : String(raw).split(','))
        .map((x: any) => String(x).trim())
        .filter(Boolean);
      for (const v of vals) {
        if (v.includes('\0') || v.split(/[\\/]/).includes('..')) {
          return { error: `${label} 含非法路径片段（.. 已拒绝）` };
        }
      }
      return { value: [...new Set(vals)].slice(0, 50) };
    }
    case 'file_path': {
      const val = String(raw).trim();
      if (!val || val.includes('\0') || /[\r\n]/.test(val)) return { error: `${label} 路径不合法` };
      if (val.split(/[\\/]/).includes('..')) return { error: `${label} 不得含 .. 路径片段` };
      return { value: val };
    }
    case 'url': {
      const val = String(raw).trim();
      if (f.allow_private_url) {
        try {
          const u = new URL(val);
          if (!['http:', 'https:'].includes(u.protocol)) return { error: `${label} 只允许 http/https 地址` };
        } catch {
          return { error: `${label} 请输入合法的 http:// 或 https:// 地址` };
        }
        return { value: val };
      }
      const err = validatePublicUrl(val);
      if (err) return { error: `${label} ${err}` };
      return { value: val };
    }
    case 'secret':
    case 'text':
    default: {
      const val = String(raw);
      const maxLen = f.max_length ?? (f.type === 'secret' ? 4096 : 2000);
      if (val.length > maxLen) return { error: `${label} 过长（上限 ${maxLen} 字）` };
      if (typeof f.min_length === 'number' && val.trim().length < f.min_length) {
        return { error: `${label} 至少 ${f.min_length} 字` };
      }
      if (f.pattern && !new RegExp(f.pattern).test(val)) {
        return { error: `${label} 格式不正确` };
      }
      return { value: f.type === 'secret' ? val : val.trim() === '' && !opts.forDefault ? val : val };
    }
  }
}

export interface ValidateConfigValuesOptions {
  /** 上次保存值：未提交字段保留、敏感掩码视为不修改、必填可用旧值满足 */
  prev?: Record<string, any>;
  /** 动态选项（options_from）宿主解析结果，key -> 合法 value 列表 */
  dynamicOptions?: Record<string, string[]>;
  /** 判断敏感掩码回显（宿主口径）；返回 true 时该字段保持旧值 */
  isMaskedSecret?: (value: any) => boolean;
}

export interface ValidateConfigValuesResult {
  ok: boolean;
  errors: ConfigFieldError[];
  /** 归一化后的完整配置（默认值已补、隐藏字段保留旧值不更新、未知键已剔除） */
  values: Record<string, any>;
  /** 当前联动下可见的字段 key（前端渲染与服务端判定同一份） */
  visible_keys: string[];
  /** 提交了但 schema 未声明的键（已剔除，宿主可记警告不落库） */
  unknown_keys: string[];
}

/**
 * 保存配置服务端强制校验：
 * - 必填只对可见字段生效（visible_when 隐藏时不卡保存，旧值保留不更新）；
 * - 默认值补齐；类型/范围/选项/正则逐项校验；
 * - 未知键剔除并明示；敏感字段掩码/空提交视为不修改。
 */
export function validateConfigValues(
  schema: PluginConfigField[],
  input: Record<string, any>,
  options: ValidateConfigValuesOptions = {},
): ValidateConfigValuesResult {
  const prev = options.prev ?? {};
  const incoming = input ?? {};
  const errors: ConfigFieldError[] = [];
  const values: Record<string, any> = {};
  const schemaKeys = new Set(schema.map((f) => f.key));
  const unknownKeys = Object.keys(incoming).filter((k) => !schemaKeys.has(k));

  // 联动判定用「提交值优先、旧值兜底、默认值最后」的合并视图
  const mergedForVisibility: Record<string, any> = {};
  for (const f of schema) {
    mergedForVisibility[f.key] =
      incoming[f.key] !== undefined ? incoming[f.key] : prev[f.key] ?? f.default;
  }
  const visibleKeys: string[] = [];

  for (const f of schema) {
    const visible = isConfigFieldVisible(f, mergedForVisibility, schema);
    if (visible) visibleKeys.push(f.key);
    const sensitive = f.sensitive === true || f.type === 'secret';
    const raw = incoming[f.key];
    const hasPrev = prev[f.key] !== undefined && prev[f.key] !== null && prev[f.key] !== '';

    if (!visible) {
      // 隐藏字段：不接受新值（防绕过联动塞值），保留旧值/默认值
      if (hasPrev) values[f.key] = prev[f.key];
      else if (f.default !== undefined) values[f.key] = f.default;
      continue;
    }
    if (sensitive && raw !== undefined && options.isMaskedSecret?.(raw)) {
      if (hasPrev) values[f.key] = prev[f.key];
      continue;
    }
    if (isEmptyValue(raw)) {
      if (raw === undefined && hasPrev) {
        values[f.key] = prev[f.key];
        continue;
      }
      if (sensitive && hasPrev) {
        values[f.key] = prev[f.key];
        continue;
      }
      if (f.default !== undefined && f.default !== '') {
        values[f.key] = f.default;
        continue;
      }
      if (f.required && f.type !== 'boolean') {
        errors.push({ key: f.key, message: `${f.label || f.key} 为必填项` });
      } else if (f.type === 'boolean' && f.default !== undefined) {
        values[f.key] = f.default;
      }
      // 非必填空值：不落键（清除语义），与旧口径一致
      continue;
    }
    const allowedOptions = options.dynamicOptions?.[f.key];
    const r = validateSingleValue(f, raw, { allowedOptions });
    if (r.error) {
      // 动态选项下旧值暂时不在候选里（引擎卸载）时保留旧值不卡整表
      if (f.options_from && hasPrev && String(raw) === String(prev[f.key])) {
        values[f.key] = prev[f.key];
        continue;
      }
      errors.push({ key: f.key, message: r.error });
      if (hasPrev) values[f.key] = prev[f.key];
      continue;
    }
    values[f.key] = r.value;
  }

  return { ok: errors.length === 0, errors, values, visible_keys: visibleKeys, unknown_keys: unknownKeys };
}
