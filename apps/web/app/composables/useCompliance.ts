/** 违禁词检测（前台只读）：检测 / 统计 / 词库规模。规则库维护在后台，前台无规则清单与编辑入口。检测不消耗积分。 */
export interface ComplianceHit {
  ruleId: string;
  category: string;
  label: string;
  level: 'block' | 'warn' | 'info';
  word: string;
  index: number;
  length: number;
  suggestion: string;
  platforms: string[];
}

export interface ComplianceReport {
  textLength: number;
  hits: ComplianceHit[];
  summary: { block: number; warn: number; info: number; total: number };
  byPlatform: Array<{ platform: string; label: string; block: number; warn: number; info: number }>;
  verdict: 'pass' | 'review' | 'blocked';
}

export interface ComplianceRuleItem {
  id: string;
  category: string;
  label: string;
  level: 'block' | 'warn' | 'info';
  count: number;
  regex: string;
  suggestion: string;
  platforms: string[];
}

export const LEVEL_LABEL: Record<string, string> = { block: '必拦', warn: '建议改', info: '仅标注' };

/** 后端语境降级会把 suggestion 改成「…原建议：xxx」，替换时取“例如/改成/改为”后的明确词。 */
export function suggestionReplacement(suggestion: string): string {
  if (!suggestion) return '';
  const matches = [...suggestion.matchAll(/(?:例如|改成|改为|替换为|建议改为|替换为|使用)\s*[“"'「]?([^”"'」，,。（）()；;\n]{1,40})/g)]
    .map((m) => m[1]?.trim())
    .filter((v): v is string => Boolean(v));
  return matches.at(-1) ?? '';
}

/** 正文高亮分段：严格使用 hits 的 index/length 反查原文，跳过越界与重叠。 */
export function highlightSegments(text: string, hits: ComplianceHit[] = []): Array<{ text: string; hit?: ComplianceHit }> {
  const valid = hits
    .filter((h) => Number.isInteger(h.index) && Number.isInteger(h.length) && h.index >= 0 && h.length > 0 && h.index + h.length <= text.length)
    .sort((a, b) => a.index - b.index || a.length - b.length);
  const segments: Array<{ text: string; hit?: ComplianceHit }> = [];
  let cursor = 0;
  for (const hit of valid) {
    if (hit.index < cursor) continue;
    if (hit.index > cursor) segments.push({ text: text.slice(cursor, hit.index) });
    segments.push({ text: text.slice(hit.index, hit.index + hit.length), hit });
    cursor = hit.index + hit.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}

/** jobId 持久化 key 含 workspace 与 content id，避免跨工作区/文章串台。 */
export function complianceJobKey(workspaceId: string, contentId: string): string {
  return `metadream:compliance:job:${workspaceId || 'none'}:${contentId || 'none'}`;
}

export function readComplianceJob(workspaceId: string, contentId: string): string | null {
  if (import.meta.server || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(complianceJobKey(workspaceId, contentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { jobId?: string; createdAt?: number };
    return parsed?.jobId && Date.now() - (parsed.createdAt ?? Date.now()) < 24 * 3600 * 1000 ? parsed.jobId : null;
  } catch {
    return null;
  }
}

export function saveComplianceJob(workspaceId: string, contentId: string, jobId: string): void {
  if (import.meta.server || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(complianceJobKey(workspaceId, contentId), JSON.stringify({ jobId, createdAt: Date.now() }));
  } catch {
    /* storage disabled */
  }
}

export function clearComplianceJob(workspaceId: string, contentId: string): void {
  if (import.meta.server || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(complianceJobKey(workspaceId, contentId));
  } catch {
    /* storage disabled */
  }
}

export const useCompliance = () => {
  const api = useApi();

  const meta = () => api.get<{ platforms: { key: string; label: string }[]; rules: number; words: number }>('/compliance/meta');
  /** platforms 为空 = 全平台取并集 */
  const check = (workspaceId: string, text: string, platforms: string[] = [], contentId?: string) =>
    api.post<ComplianceReport>(`/workspaces/${workspaceId}/compliance/check`, {
      text,
      platforms: platforms.join(','),
      content_id: contentId,
    });

  const checkContent = (workspaceId: string, contentId: string, platforms: string[] = []) =>
    api.post<ComplianceReport>(`/workspaces/${workspaceId}/compliance/check-content/${contentId}`, {
      platforms: platforms.join(','),
    });

  const stats = (workspaceId: string) =>
    api.get<{
      checks: number;
      wordCount: number;
      ruleCount: number;
      byLevel: { block: number; warn: number; info: number };
      byCategory: { category: string; count: number }[];
    }>(`/workspaces/${workspaceId}/compliance/stats`);

  return { meta, check, checkContent, stats };
};
