import { defaultCompanionPlan, pricePlan } from '../assistant/assistant-policy';

/**
 * AI 助手 P2 纯策略层（无 Nest 依赖，可单测）：
 * 插件工具 manifest 校验、批量量产后端报价与封顶、定时选题到期判定、
 * 语音/图像理解上游判定、trace seq 完整性。
 * 后端定流程/价格/权限：前端/模型给的价格与工具声明只核对，不作依据。
 */
export type P2Risk = 'read' | 'low' | 'medium' | 'high';

const PLUGIN_PERMISSIONS = new Set([
  'user.context:read', 'user.assets:read', 'user.quote:read', 'user.review:read',
  'user.propose:write', 'admin.inspect:read', 'admin.propose:write',
]);
const BUILTIN_HANDLERS = new Set(['user.context', 'user.assets', 'user.quote', 'user.review']);

export interface PluginToolManifest {
  id: string;
  name: string;
  description: string;
  surface: 'user' | 'admin';
  permissions: string[];
  risk: P2Risk;
  costCredits: number;
  audit: boolean;
  handler: string;
}

/** manifest 只收声明：拒绝代码/脚本/外部调用字段，不执行任意代码 */
export function validatePluginToolManifest(
  raw: any,
): { ok: true; manifest: PluginToolManifest } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!raw || typeof raw !== 'object') return bad('manifest 必须是对象');
  for (const k of ['code', 'script', 'exec', 'command', 'url', 'endpoint', 'webhook']) {
    if (raw[k] !== undefined) return bad(`manifest 不允许字段 ${k}：插件工具只收声明，不执行任意代码/外部调用`);
  }
  const id = String(raw.id ?? '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(id)) return bad('manifest.id 需为 3-64 位小写字母/数字/._-');
  const name = String(raw.name ?? '').trim();
  if (!name || name.length > 80) return bad('manifest.name 必填且不超过 80 字');
  const surface = raw.surface === 'admin' ? 'admin' : 'user';
  const permissions = Array.isArray(raw.permissions) ? raw.permissions.map(String) : [];
  if (!permissions.length) return bad('manifest.permissions 必填（声明权限）');
  for (const p of permissions) {
    if (!PLUGIN_PERMISSIONS.has(p)) return bad(`未声明的权限不允许：${p}`);
    if (!p.startsWith(`${surface}.`)) return bad(`权限 ${p} 与 surface=${surface} 不匹配（隔离）`);
  }
  const risk = String(raw.risk ?? 'read') as P2Risk;
  if (!['read', 'low', 'medium', 'high'].includes(risk)) return bad('manifest.risk 必须是 read/low/medium/high');
  if (risk !== 'read' && !permissions.includes(`${surface}.propose:write`)) {
    return bad(`非只读插件工具必须声明 ${surface}.propose:write（只生成提议，不直写）`);
  }
  const costCredits = Math.max(0, Math.floor(Number(raw.costCredits ?? raw.cost_credits ?? 0) || 0));
  if (costCredits > 1000) return bad('manifest.costCredits 超出上限');
  const handler = String(raw.handler ?? '').trim();
  if (handler && !BUILTIN_HANDLERS.has(handler)) {
    return bad(`handler 只能指向内置只读工具（${[...BUILTIN_HANDLERS].join(' / ')}），不执行任意代码`);
  }
  if (risk === 'read' && surface === 'user' && !handler) return bad('用户端只读插件工具必须声明内置 handler');
  return {
    ok: true,
    manifest: {
      id, name, description: String(raw.description ?? '').slice(0, 500),
      surface, permissions, risk, costCredits, audit: raw.audit !== false, handler,
    },
  };
}

export interface BatchItemQuote {
  title: string;
  credits: number;
  steps: { tool: string; credits: number }[];
}

/**
 * 批量量产整单报价：每条按陪跑计划后端重算（忽略前端价格），
 * 整单封顶与预算闸门都在后端；超封顶/超预算不创建任何 run。
 */
export function quoteBatch(input: {
  titles: string[];
  member?: boolean;
  budgetCredits?: number | null;
  capCredits: number;
  maxItems: number;
}) {
  const titles = [...new Set(input.titles.map((t) => String(t ?? '').trim()).filter(Boolean))];
  if (!titles.length) return { ok: false as const, error: '至少提供一个选题标题' };
  if (titles.length > input.maxItems) {
    return { ok: false as const, error: `批量条数 ${titles.length} 超过上限 ${input.maxItems}` };
  }
  const items: BatchItemQuote[] = [];
  for (const title of titles) {
    const priced = pricePlan('user', defaultCompanionPlan(title), input.member === true);
    if (!priced.ok) return { ok: false as const, error: priced.error };
    items.push({
      title,
      credits: priced.totalCredits,
      steps: priced.steps.map((s) => ({ tool: s.tool, credits: s.credits })),
    });
  }
  const totalCredits = items.reduce((s, x) => s + x.credits, 0);
  const budget = input.budgetCredits === undefined || input.budgetCredits === null
    ? null : Math.max(0, Math.floor(Number(input.budgetCredits) || 0));
  const overCap = totalCredits > input.capCredits;
  const overBudget = budget === null || totalCredits > budget;
  return {
    ok: true as const,
    items,
    totalCredits,
    capCredits: input.capCredits,
    budgetCredits: budget,
    /** allowed=false 时只落 awaiting_approval 批次，不创建 run、不扣费 */
    allowed: !overCap && !overBudget,
    reason: overCap ? 'batch_cap_exceeded' : overBudget ? 'awaiting_budget_approval' : 'within_budget',
  };
}

/** 定时选题到期：本地时间 HH:MM、今日未跑、已启用才到期（只读采集不自动发布） */
export function topicScheduleDue(input: {
  enabled: boolean;
  time: string;
  lastRunDate: string;
  now: Date;
}): { due: boolean; reason: string; today: string } {
  const p = (n: number) => String(n).padStart(2, '0');
  const today = `${input.now.getFullYear()}-${p(input.now.getMonth() + 1)}-${p(input.now.getDate())}`;
  if (!input.enabled) return { due: false, reason: 'disabled', today };
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(input.time ?? '').trim());
  if (!m) return { due: false, reason: 'invalid_time', today };
  if (input.lastRunDate === today) return { due: false, reason: 'already_ran_today', today };
  const hhmm = `${p(input.now.getHours())}:${p(input.now.getMinutes())}`;
  if (hhmm < m[0]) return { due: false, reason: 'not_due', today };
  return { due: true, reason: 'due', today };
}

/**
 * 语音/图像理解上游判定：有真实上游才真调，未配明示不假成功。
 * voice 复用 intake 转写记录（已有真路径）；image 需已启用的视觉模型行。
 */
export function mediaUnderstandingDecision(input: {
  kind: string;
  intakeStatus?: string | null;
  visionModelConfigured: boolean;
}): { action: 'return_transcript' | 'await_transcript' | 'call_vision' | 'not_configured'; message: string } {
  if (input.kind === 'voice') {
    if (input.intakeStatus === 'success' || input.intakeStatus === 'partial') {
      return { action: 'return_transcript', message: '返回已有转写结果（intake 真路径）' };
    }
    if (input.intakeStatus === 'pending' || input.intakeStatus === 'running') {
      return { action: 'await_transcript', message: '转写进行中，未完成不假成功' };
    }
    return {
      action: 'not_configured',
      message: '语音理解需先经素材导入（intake）上传音视频转写；未提供有效转写记录，不假成功',
    };
  }
  if (input.kind === 'image') {
    if (!input.visionModelConfigured) {
      return { action: 'not_configured', message: '未配置可用的视觉理解模型上游，图像理解不可用（不假成功）' };
    }
    return { action: 'call_vision', message: '已配置视觉模型，可真调上游' };
  }
  return { action: 'not_configured', message: `不支持的理解类型：${input.kind}` };
}

/** trace 事件 seq 完整性（断线补拉对账） */
export function seqIntegrity(seqs: number[]) {
  const sorted = [...seqs].sort((a, b) => a - b);
  return {
    count: sorted.length,
    lastSeq: sorted.length ? sorted[sorted.length - 1] : 0,
    contiguous: sorted.every((s, i) => s === i + 1),
  };
}
