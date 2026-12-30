import type { PluginConfigField, PluginConfigFieldType } from './contract';

/**
 * 旧 settings → config_schema 双读映射（过渡一版，下一主版本删旧字段）。
 * 旧形态：type string/text/number/boolean/select/password/path/url，
 * group 为自由字符串（如 'bridge'），optionsFrom 动态选项，sensitive 标记。
 * 新形态：type 收口五类+、group 只 basic/advanced、options_from 全下划线。
 */
export interface LegacyPluginSetting {
  key: string;
  label: string;
  type: string;
  default?: string | number | boolean;
  options?: Array<string | { label: string; value: string }>;
  optionsFrom?: string;
  help?: string;
  placeholder?: string;
  required?: boolean;
  group?: string;
  min?: number;
  max?: number;
  sensitive?: boolean;
}

const TYPE_MAP: Record<string, PluginConfigFieldType> = {
  string: 'text',
  text: 'text',
  password: 'secret',
  path: 'file_path',
  number: 'number',
  boolean: 'boolean',
  select: 'select',
  url: 'url',
};

export function legacySettingsToConfigSchema(
  settings: LegacyPluginSetting[] | undefined,
): PluginConfigField[] {
  return (settings ?? []).map((s) => {
    const type = TYPE_MAP[String(s.type)] ?? 'text';
    return {
      key: s.key,
      label: s.label,
      type,
      required: s.required,
      default: s.default,
      help: s.help,
      placeholder: s.placeholder,
      sensitive: s.sensitive === true || type === 'secret',
      // 旧 group 自由字符串：只有显式 advanced 才折叠，其余按 basic（宿主再按 ≤5 校验）
      group: s.group === 'advanced' ? 'advanced' : 'basic',
      options: (s.options ?? []).map((o) =>
        typeof o === 'string' ? { label: o, value: o } : o,
      ),
      options_from: s.optionsFrom,
      min: s.min,
      max: s.max,
    } satisfies PluginConfigField;
  });
}

/**
 * config_schema → 旧 settings 双写映射：旧前端一版内仍能渲染表单。
 * secret→password、file_path→path、folder_scope/multi_select 降级 text/select，
 * options_from→optionsFrom。双写只为过渡，真相是 config_schema。
 */
export function configSchemaToLegacySettings(
  schema: PluginConfigField[] | undefined,
): LegacyPluginSetting[] {
  const reverse: Record<string, string> = {
    text: 'string',
    secret: 'password',
    file_path: 'path',
    folder_scope: 'string',
    multi_select: 'select',
    number: 'number',
    boolean: 'boolean',
    select: 'select',
    url: 'url',
  };
  return (schema ?? []).map((f) => ({
    key: f.key,
    label: f.label,
    type: reverse[f.type] ?? 'string',
    default: Array.isArray(f.default) ? f.default.join(',') : f.default,
    options: f.options,
    optionsFrom: f.options_from,
    help: f.help,
    placeholder: f.placeholder,
    required: f.required,
    group: f.group ?? 'basic',
    min: f.min,
    max: f.max,
    sensitive: f.sensitive === true || f.type === 'secret',
  }));
}
