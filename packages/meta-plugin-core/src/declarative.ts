import type { PluginManifestV1 } from './contract';
import { isPrivateHostname, validatePublicUrl } from './config';

/**
 * L1 声明式插件规范（§6.1/§6.2/§12.4，P1）。
 *
 * 声明式插件不执行用户代码：manifest 声明要用哪些系统能力、连哪些域名，
 * 宿主按能力清单逐项授权、服务端强制。包内只定义声明形态与校验规矩，
 * 能力清单本体（宿主开放什么）由各项目注册，校验时传入。
 */

/** 系统能力描述：宿主注册，插件声明引用。permission_key 为调用所需授权。 */
export interface SystemCapability {
  key: string;
  label: string;
  description: string;
  /** 调用前必须已授权的权限 key；null=无需额外授权（如纯提示词技能） */
  permission_key: string | null;
  /** 宿主是否已接通执行；false=可声明但调用时明示未接通，不假成功 */
  executable: boolean;
}

/** manifest.declarative 声明块（entry.kind='declarative' 时必填）。 */
export interface PluginDeclarative {
  /** 要用的系统能力 key 列表（必须在宿主能力清单内） */
  system_capabilities: string[];
  /** 可访问域名白名单（裸主机名，不含协议/路径；默认无网络） */
  network_domains?: string[];
  /** connector 型：外部 API 拼装声明 */
  connector?: {
    base_url: string;
    auth_type?: 'none' | 'bearer' | 'api_key_header';
    /** 鉴权凭证在 config_schema 里的字段 key（宿主注入，不回传界面） */
    auth_config_key?: string;
    auth_header?: string;
    /** 字段映射：外部字段 -> 系统字段（声明式，不执行表达式） */
    field_mapping?: Record<string, string>;
  };
  /** tool 型：串系统动作的步骤声明（每步引用一个已声明能力） */
  tool?: {
    steps: Array<{ capability: string; label?: string }>;
  };
  /** skill 型：提示词 + 挂载环节 */
  skill?: {
    prompt: string;
    surfaces?: string[];
  };
}

const CAPABILITY_KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const SKILL_SURFACES = ['global', 'sources', 'writing', 'production', 'cover', 'repurpose', 'publish'];

/**
 * 声明式校验（导入/分享/调用前共用）：
 * - entry.kind 必须 declarative 且声明块齐全；
 * - system_capabilities 必须在宿主清单内，且所需权限已在 manifest.permissions 声明；
 * - network_domains 只许公网裸主机名；connector.base_url 必须 https 公网且域名在白名单内；
 * - tool 步骤只能引用已声明能力；skill 提示词/环节合法。
 */
export function validateDeclarative(
  manifest: Partial<PluginManifestV1> & Record<string, any>,
  catalog: SystemCapability[],
): string[] {
  const errors: string[] = [];
  const d = manifest?.declarative as PluginDeclarative | undefined;
  if (manifest?.entry?.kind !== 'declarative') {
    errors.push('自制插件 entry.kind 必须为 declarative（L1 声明式，不执行用户代码）');
    return errors;
  }
  if (!d || typeof d !== 'object') {
    errors.push('manifest.declarative 声明块缺失');
    return errors;
  }
  const catalogByKey = new Map(catalog.map((c) => [c.key, c]));
  const caps = Array.isArray(d.system_capabilities) ? d.system_capabilities : [];
  if (!caps.length) errors.push('declarative.system_capabilities 至少声明一个系统能力');
  const declaredPerms = new Set((manifest.permissions ?? []).map((p: any) => p?.key));
  for (const key of caps) {
    if (!CAPABILITY_KEY.test(String(key))) {
      errors.push(`declarative.system_capabilities 含不合法 key：${String(key)}`);
      continue;
    }
    const cap = catalogByKey.get(key);
    if (!cap) {
      errors.push(`系统能力 ${key} 不在开放清单内（不能声明未开放的能力）`);
      continue;
    }
    if (cap.permission_key && !declaredPerms.has(cap.permission_key)) {
      errors.push(`能力 ${key} 需要权限 ${cap.permission_key}，请在 manifest.permissions 中声明并说明原因`);
    }
  }

  const domains = Array.isArray(d.network_domains) ? d.network_domains : [];
  for (const raw of domains) {
    const host = String(raw ?? '').trim().toLowerCase();
    if (!HOSTNAME.test(host) || host.includes('/') || host.includes(':')) {
      errors.push(`declarative.network_domains 含不合法域名：${String(raw)}（只填裸主机名，如 api.example.com）`);
    } else if (isPrivateHostname(host)) {
      errors.push(`declarative.network_domains 含内网/本机域名：${host}（已拒绝，防内网访问）`);
    }
  }
  const needsNetwork = declaredPerms.has('network.fetch') || !!d.connector;
  if (needsNetwork && !domains.length) {
    errors.push('声明了网络访问但 declarative.network_domains 为空（域名白名单必填，默认无网络）');
  }

  if (manifest.type === 'connector') {
    if (!d.connector?.base_url) {
      errors.push('connector 型声明式插件必须声明 declarative.connector.base_url');
    } else {
      const err = validatePublicUrl(d.connector.base_url);
      if (err) {
        errors.push(`declarative.connector.base_url ${err}`);
      } else {
        const url = new URL(d.connector.base_url);
        if (url.protocol !== 'https:') {
          errors.push('declarative.connector.base_url 必须为 https（凭证与数据不明文出网）');
        }
        if (!domains.map((x) => String(x).toLowerCase()).includes(url.hostname.toLowerCase())) {
          errors.push(`declarative.connector.base_url 域名 ${url.hostname} 不在 network_domains 白名单内`);
        }
      }
      const authType = d.connector.auth_type ?? 'none';
      if (!['none', 'bearer', 'api_key_header'].includes(authType)) {
        errors.push(`declarative.connector.auth_type 不合法：${String(authType)}`);
      }
      if (authType !== 'none') {
        const schemaKeys = new Set((manifest.config_schema ?? []).map((f: any) => f?.key));
        if (!d.connector.auth_config_key || !schemaKeys.has(d.connector.auth_config_key)) {
          errors.push('declarative.connector.auth_config_key 必须指向 config_schema 中的凭证字段');
        }
      }
      if (d.connector.field_mapping) {
        for (const [k, v] of Object.entries(d.connector.field_mapping)) {
          if (!/^[a-zA-Z0-9_.-]+$/.test(k) || !/^[a-z][a-z0-9_]*$/.test(String(v))) {
            errors.push(`declarative.connector.field_mapping 含不合法映射：${k} -> ${String(v)}`);
          }
        }
      }
    }
  }
  if (manifest.type === 'tool') {
    const steps = d.tool?.steps ?? [];
    if (!steps.length) errors.push('tool 型声明式插件必须声明 declarative.tool.steps（至少一步）');
    for (const s of steps) {
      if (!caps.includes(s?.capability)) {
        errors.push(`declarative.tool.steps 引用了未声明能力：${String(s?.capability)}`);
      }
    }
  }
  if (manifest.type === 'skill') {
    if (!d.skill?.prompt?.trim()) errors.push('skill 型声明式插件必须声明 declarative.skill.prompt');
    if ((d.skill?.prompt ?? '').length > 20000) errors.push('declarative.skill.prompt 过长（上限 20000 字）');
    for (const s of d.skill?.surfaces ?? []) {
      if (!SKILL_SURFACES.includes(s)) errors.push(`declarative.skill.surfaces 含不合法环节：${String(s)}`);
    }
  }
  return errors;
}

/** 自制模板（§6.4；技能与插件分开，不设技能模板）：复制改字段即可，id 命名空间换成自己的作者段。 */
export const PLUGIN_TEMPLATES: Array<{
  key: 'connector' | 'tool';
  label: string;
  description: string;
  manifest: PluginManifestV1 & { declarative: PluginDeclarative };
}> = [
  {
    key: 'connector',
    label: '连接器模板',
    description: '连接你自己的外部 API：填地址、鉴权方式与字段映射，系统按声明调用。',
    manifest: {
      manifest_version: 1,
      id: 'example.my-connector',
      name: '我的连接器',
      version: '1.0.0',
      description: '连接我自己的 API，把资料读进创作流程。',
      author: { name: '你的名字' },
      type: 'connector',
      category: 'knowledge',
      icon: 'plug',
      capabilities: ['knowledge.read'],
      permissions: [
        { key: 'network.fetch', reason: '只访问下面声明的域名，读取你自己的资料' },
        { key: 'data.read', reason: '把读到的资料提供给创作流程使用' },
      ],
      config_schema: [
        {
          key: 'api_key',
          label: 'API Key',
          type: 'secret',
          required: true,
          sensitive: true,
          group: 'basic',
          help: '加密保存、掩码回显，调用时由系统注入。',
        },
        {
          key: 'page_size',
          label: '每次读取条数',
          type: 'number',
          default: 20,
          min: 1,
          max: 100,
          integer: true,
          group: 'advanced',
        },
      ],
      pricing: { mode: 'free', member_tier: 'none', member_access: 'none' },
      entry: { kind: 'declarative' },
      lifecycle: { install: 'install', uninstall: 'keep_or_purge' },
      declarative: {
        system_capabilities: ['knowledge.read'],
        network_domains: ['api.example.com'],
        connector: {
          base_url: 'https://api.example.com/v1/items',
          auth_type: 'bearer',
          auth_config_key: 'api_key',
          field_mapping: { title: 'title', body: 'content', url: 'source_url' },
        },
      },
    },
  },
  {
    key: 'tool',
    label: '工具模板',
    description: '给助手/流水线加一个动作：串系统已有能力，不写代码。',
    manifest: {
      manifest_version: 1,
      id: 'example.my-tool',
      name: '我的工具',
      version: '1.0.0',
      description: '一键把素材整理成可用的选题摘要。',
      author: { name: '你的名字' },
      type: 'tool',
      category: 'other',
      icon: 'wrench',
      capabilities: ['material.read', 'text.generate'],
      permissions: [
        { key: 'data.read', reason: '只读你选中的素材' },
        { key: 'credits.spend', reason: '生成会消耗积分，调用前明示、失败不扣费' },
      ],
      config_schema: [
        {
          key: 'style',
          label: '整理风格',
          type: 'select',
          default: 'brief',
          group: 'basic',
          options: [
            { label: '简洁', value: 'brief' },
            { label: '详细', value: 'detailed' },
          ],
        },
      ],
      pricing: { mode: 'free', member_tier: 'none', member_access: 'none' },
      entry: { kind: 'declarative' },
      lifecycle: { install: 'install', uninstall: 'keep_or_purge' },
      declarative: {
        system_capabilities: ['material.read', 'text.generate'],
        tool: {
          steps: [
            { capability: 'material.read', label: '读取选中素材' },
            { capability: 'text.generate', label: '生成摘要' },
          ],
        },
      },
    },
  },
];
