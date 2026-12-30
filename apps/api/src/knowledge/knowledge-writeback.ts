/**
 * 回写规则 P0 · 纯逻辑层（§8.6）。规则=数据类型×目标连接器×已授权落点
 * ×触发（P0 只 manual，字段预留 on_complete/scheduled）×命名模板×冲突策略。
 * 默认另存副本；推荐三条默认关闭、不预授权。
 */
import { createHash } from 'node:crypto';
import type { KnowledgeProvider } from './knowledge-core';

export const WRITE_DATA_TYPES = [
  'finished_draft', 'repurpose_output', 'curated_material',
  'review_report', 'profile_doc', 'topic_brief',
] as const;
export type WriteDataType = typeof WRITE_DATA_TYPES[number];

export const WRITE_DATA_LABELS: Record<WriteDataType, string> = {
  finished_draft: '成稿',
  repurpose_output: '一稿多吃各平台版',
  curated_material: '素材库精选',
  review_report: '复盘沉淀',
  profile_doc: '画像正本',
  topic_brief: '选题简报',
};

export const CONFLICT_STRATEGIES = ['copy', 'skip', 'overwrite'] as const;
export type ConflictStrategy = typeof CONFLICT_STRATEGIES[number];

export interface WriteRuleInput {
  data_type: WriteDataType;
  provider: KnowledgeProvider;
  target: Record<string, any>;
  trigger_type: 'manual' | 'on_complete' | 'scheduled';
  name_template: string;
  conflict_strategy: ConflictStrategy;
  enabled: boolean;
}

export const RECOMMENDED_RULES: Array<Omit<WriteRuleInput, 'enabled'> & { label: string }> = [
  {
    label: '成稿 → Obsidian 元弈梦媒/成稿（手动）',
    data_type: 'finished_draft', provider: 'obsidian',
    target: { folder: '元弈梦媒/成稿' }, trigger_type: 'manual',
    name_template: '{{date}}_{{title}}', conflict_strategy: 'copy',
  },
  {
    label: '复盘沉淀 → Obsidian 元弈梦媒/复盘（手动）',
    data_type: 'review_report', provider: 'obsidian',
    target: { folder: '元弈梦媒/复盘' }, trigger_type: 'manual',
    name_template: '{{date}}_{{title}}', conflict_strategy: 'copy',
  },
  {
    label: '成稿 → 飞书文档（手动）',
    data_type: 'finished_draft', provider: 'feishu',
    target: {}, trigger_type: 'manual',
    name_template: '{{title}}', conflict_strategy: 'copy',
  },
];

export function normalizeWriteRule(body: any): WriteRuleInput {
  const dataType = String(body?.data_type ?? '') as WriteDataType;
  if (!WRITE_DATA_TYPES.includes(dataType)) {
    throw new Error(`不支持的数据类型：${dataType}（仅 ${WRITE_DATA_TYPES.join('/')}）`);
  }
  const provider = String(body?.provider ?? '') as KnowledgeProvider;
  if (!['obsidian', 'feishu', 'ima'].includes(provider)) {
    throw new Error(`不支持的目标连接器：${provider}`);
  }
  const trigger = String(body?.trigger_type ?? 'manual');
  if (trigger !== 'manual') {
    throw new Error('自动触发（on_complete/scheduled）是回写规则 P1/P2，本期只支持 manual 手动触发');
  }
  const conflict = String(body?.conflict_strategy ?? 'copy') as ConflictStrategy;
  if (!CONFLICT_STRATEGIES.includes(conflict)) throw new Error(`不支持的冲突策略：${conflict}`);
  const target = body?.target && typeof body.target === 'object' ? body.target : {};
  return {
    data_type: dataType,
    provider,
    target: {
      ...(target.folder ? { folder: String(target.folder).trim().slice(0, 300) } : {}),
      ...(target.folder_token ? { folder_token: String(target.folder_token).trim().slice(0, 200) } : {}),
      ...(target.knowledge_base_id ? { knowledge_base_id: String(target.knowledge_base_id).trim().slice(0, 200) } : {}),
    },
    trigger_type: 'manual',
    name_template: String(body?.name_template ?? '{{date}}_{{title}}').trim().slice(0, 120) || '{{title}}',
    conflict_strategy: conflict,
    enabled: body?.enabled === true,
  };
}

/** 命名模板变量：{{date}} {{title}} {{platform}} {{data_type}} */
export function renderNameTemplate(template: string, vars: {
  title: string; platform?: string; data_type: string; date?: string;
}): string {
  const date = vars.date ?? new Date().toISOString().slice(0, 10);
  return String(template || '{{title}}')
    .replaceAll('{{date}}', date)
    .replaceAll('{{title}}', vars.title)
    .replaceAll('{{platform}}', vars.platform ?? '')
    .replaceAll('{{data_type}}', WRITE_DATA_LABELS[vars.data_type as WriteDataType] ?? vars.data_type)
    .replace(/\s+/g, ' ').trim().slice(0, 120) || vars.title;
}

/** 幂等键：owner+rule+data_type+source_record+connector（§8.6.3） */
export function writeIdempotencyKey(ownerId: string, ruleId: string, dataType: string,
  sourceRecordId: string, provider: string): string {
  return createHash('sha256')
    .update([ownerId, ruleId, dataType, sourceRecordId, provider].join('|'), 'utf8')
    .digest('hex').slice(0, 32);
}

/** 飞书/ima 无 frontmatter：正文尾部来源段承载同一组溯源信息（全下划线） */
export function appendSourceSection(body: string, meta: Record<string, string>): string {
  const lines = Object.entries(meta).filter(([, v]) => v).map(([k, v]) => `- ${k}: ${v}`);
  return `${String(body ?? '').trim()}\n\n---\n来源（元弈梦媒回写）\n${lines.join('\n')}\n`;
}
