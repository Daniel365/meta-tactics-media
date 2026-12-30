import type { PluginManifestV1 } from './contract';
import { isPrivateHostname } from './config';
import type { SystemCapability } from './declarative';

/**
 * L2 脚本插件规范（§6.1/§6.2/§12.4，P2）。
 *
 * 脚本只在宿主服务端沙箱执行：manifest 只声明边界（域名/文件范围键/
 * 数据类别/积分上限/资源限额），脚本原文不进 manifest、不下发前端，
 * 由宿主加密存储、只在沙箱内解密（§12.3 付费代码不下发前端）。
 * 包内只定义声明形态与校验规矩，沙箱执行属宿主层。
 */

/** manifest.script 声明块（entry.kind='script' 时必填）。字段全下划线。 */
export interface PluginScript {
  /** 要用的系统能力 key 列表（必须在宿主能力清单内，可为空=纯本地计算） */
  system_capabilities?: string[];
  /** 可访问域名白名单（裸主机名；默认无网络） */
  network_domains?: string[];
  /**
   * 文件范围声明：指向 config_schema 中 folder_scope/file_path 字段 key，
   * 实际目录由用户在详情勾选，脚本只能碰勾选范围（§6.2 文件维度）。
   */
  file_scope_keys?: string[];
  /** 可读系统数据类别：plugin_data（自有数据）/ topics / materials / knowledge */
  data_categories?: string[];
  /** 单次运行积分上限（宿主封顶再钳制；缺省走宿主默认） */
  credits_cap_per_run?: number;
  /** 每日积分上限 */
  credits_cap_per_day?: number;
  /** 运行时长上限毫秒（宿主钳制到平台上限内） */
  timeout_ms?: number;
  /** 内存上限 MB（宿主钳制） */
  memory_mb?: number;
}

export const PLUGIN_SCRIPT_DATA_CATEGORIES = ['plugin_data', 'topics', 'materials', 'knowledge'] as const;

/** 沙箱平台硬上限（宿主可调更低，不可调更高；manifest 声明超限按此钳制并明示） */
export const SCRIPT_SANDBOX_LIMITS = {
  timeout_ms_max: 30_000,
  timeout_ms_default: 5_000,
  memory_mb_max: 256,
  memory_mb_default: 64,
  credits_cap_per_run_max: 500,
  credits_cap_per_run_default: 50,
  source_bytes_max: 256 * 1024,
} as const;

const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const CAPABILITY_KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

/**
 * 脚本声明校验（导入/上架/审核共用）：权限声明一致性在此先查一遍，
 * 运行时沙箱再强制一遍（§12.4 双查）：
 * - entry.kind 必须 script 且声明块齐全；
 * - 声明域名必须同时声明 network.fetch 权限，反之亦然；
 * - file_scope_keys 必须指向 config_schema 的 folder_scope/file_path 字段，
 *   且声明 file.read_scoped 或 file.write_scoped；
 * - data_categories 只许开放类别，且声明 data.read（写自有数据需 data.write）；
 * - 积分上限声明必须同时声明 credits.spend；限额数值合法。
 */
export function validateScript(
  manifest: Partial<PluginManifestV1> & Record<string, any>,
  catalog: SystemCapability[],
): string[] {
  const errors: string[] = [];
  if (manifest?.entry?.kind !== 'script') {
    errors.push('脚本插件 entry.kind 必须为 script（L2 沙箱执行）');
    return errors;
  }
  const s = manifest?.script as PluginScript | undefined;
  if (!s || typeof s !== 'object') {
    errors.push('manifest.script 声明块缺失（脚本插件必须声明沙箱边界）');
    return errors;
  }
  // 脚本原文绝不进 manifest（会随列表/市场下发前端，违反 §12.3）
  if ((manifest as any).script_source != null || (s as any).source != null || (s as any).code != null) {
    errors.push('脚本原文不得写进 manifest（提交时用独立 script_source 字段，服务端加密存储）');
  }
  const declaredPerms = new Set((manifest.permissions ?? []).map((p: any) => p?.key));
  const catalogByKey = new Map(catalog.map((c) => [c.key, c]));

  for (const key of s.system_capabilities ?? []) {
    if (!CAPABILITY_KEY.test(String(key))) {
      errors.push(`script.system_capabilities 含不合法 key：${String(key)}`);
      continue;
    }
    const cap = catalogByKey.get(key);
    if (!cap) {
      errors.push(`系统能力 ${key} 不在开放清单内（不能声明未开放的能力）`);
    } else if (cap.permission_key && !declaredPerms.has(cap.permission_key)) {
      errors.push(`能力 ${key} 需要权限 ${cap.permission_key}，请在 manifest.permissions 中声明并说明原因`);
    }
  }

  const domains = Array.isArray(s.network_domains) ? s.network_domains : [];
  for (const raw of domains) {
    const host = String(raw ?? '').trim().toLowerCase();
    if (!HOSTNAME.test(host) || host.includes('/') || host.includes(':')) {
      errors.push(`script.network_domains 含不合法域名：${String(raw)}（只填裸主机名，如 api.example.com）`);
    } else if (isPrivateHostname(host)) {
      errors.push(`script.network_domains 含内网/本机域名：${host}（已拒绝，防内网访问）`);
    }
  }
  if (domains.length && !declaredPerms.has('network.fetch')) {
    errors.push('声明了网络域名但未声明 network.fetch 权限（权限与行为必须一致）');
  }
  if (declaredPerms.has('network.fetch') && !domains.length) {
    errors.push('声明了 network.fetch 权限但 script.network_domains 为空（域名白名单必填，默认无网络）');
  }

  const schemaByKey = new Map((manifest.config_schema ?? []).map((f: any) => [f?.key, f]));
  const scopeKeys = Array.isArray(s.file_scope_keys) ? s.file_scope_keys : [];
  for (const key of scopeKeys) {
    const field = schemaByKey.get(key);
    if (!field || !['folder_scope', 'file_path'].includes(field.type)) {
      errors.push(`script.file_scope_keys 的 ${String(key)} 必须指向 config_schema 中 folder_scope/file_path 字段（范围由用户勾选）`);
    }
  }
  if (scopeKeys.length && !declaredPerms.has('file.read_scoped') && !declaredPerms.has('file.write_scoped')) {
    errors.push('声明了文件范围但未声明 file.read_scoped/file.write_scoped 权限');
  }
  if ((declaredPerms.has('file.read_scoped') || declaredPerms.has('file.write_scoped')) && !scopeKeys.length) {
    errors.push('声明了文件权限但 script.file_scope_keys 为空（文件范围必须由用户勾选字段界定）');
  }

  const categories = Array.isArray(s.data_categories) ? s.data_categories : [];
  for (const c of categories) {
    if (!(PLUGIN_SCRIPT_DATA_CATEGORIES as readonly string[]).includes(String(c))) {
      errors.push(`script.data_categories 含未开放类别：${String(c)}（只允许 ${PLUGIN_SCRIPT_DATA_CATEGORIES.join('/')}）`);
    }
  }
  if (categories.length && !declaredPerms.has('data.read')) {
    errors.push('声明了数据类别但未声明 data.read 权限');
  }

  const posIntOrUndef = (v: unknown) => v == null || (Number.isInteger(v) && (v as number) > 0);
  if (!posIntOrUndef(s.credits_cap_per_run)) errors.push('script.credits_cap_per_run 必须为正整数');
  if (!posIntOrUndef(s.credits_cap_per_day)) errors.push('script.credits_cap_per_day 必须为正整数');
  if ((s.credits_cap_per_run != null || s.credits_cap_per_day != null) && !declaredPerms.has('credits.spend')) {
    errors.push('声明了积分上限但未声明 credits.spend 权限');
  }
  if (s.timeout_ms != null && !(Number.isInteger(s.timeout_ms) && s.timeout_ms >= 100)) {
    errors.push('script.timeout_ms 必须为不小于 100 的整数');
  }
  if (s.memory_mb != null && !(Number.isInteger(s.memory_mb) && s.memory_mb >= 16)) {
    errors.push('script.memory_mb 必须为不小于 16 的整数');
  }
  return errors;
}

/** 脚本模板（§6.4）：manifest + 示例脚本，复制改字段即可。 */
export const PLUGIN_SCRIPT_TEMPLATE = {
  key: 'script' as const,
  label: '脚本模板',
  description: '在服务端沙箱跑你的 JS：只能碰声明并授权的域名/文件/数据/积分。',
  manifest: {
    manifest_version: 1 as const,
    id: 'example.my-script',
    name: '我的脚本插件',
    version: '1.0.0',
    description: '把输入文本整理成摘要行，纯沙箱计算不联网。',
    author: { name: '你的名字' },
    type: 'tool' as const,
    category: 'other',
    icon: 'wrench',
    capabilities: ['tool.transform'],
    permissions: [
      { key: 'data.read', reason: '读取插件自己的数据（按你的账号隔离）' },
      { key: 'data.write', reason: '把处理结果存回插件自己的数据' },
    ],
    config_schema: [
      {
        key: 'prefix', label: '输出前缀', type: 'text' as const, default: '摘要：', group: 'basic' as const,
      },
    ],
    pricing: { mode: 'free' as const, member_tier: 'none', member_access: 'none' as const },
    entry: { kind: 'script' as const },
    lifecycle: { install: 'install' as const, uninstall: 'keep_or_purge' as const },
    script: {
      system_capabilities: [] as string[],
      network_domains: [] as string[],
      file_scope_keys: [] as string[],
      data_categories: ['plugin_data'],
    },
  },
  script_source: [
    '// 沙箱脚本：定义 async function run(ctx)，返回值即插件输出。',
    '// ctx.input 输入；ctx.config 配置；ctx.data 自有数据；ctx.fetch 白名单联网；',
    '// ctx.file 勾选范围文件；ctx.credits.spend 积分（上限强制）；ctx.log 日志。',
    'async function run(ctx) {',
    '  const text = String(ctx.input?.text ?? "");',
    '  const lines = text.split(/\\n+/).filter(Boolean).slice(0, 5);',
    '  await ctx.data.set("last_lines", lines);',
    '  return { summary: (ctx.config.prefix || "") + lines.join(" / "), count: lines.length };',
    '}',
  ].join('\n'),
};
