/**
 * 个人知识索引 P1 · 纯逻辑层（无 Nest 依赖，可单测）。
 * 纪律：索引只存向量与元数据——词项以哈希落库（不存正文、不存明文词表），
 * 原文一律回源取（Obsidian 读文件 / ima·飞书读接口 / 已导入条目读 sources）。
 * 无向量上游时诚实降级关键词模式，置信度只由真实命中算，不合成语义分。
 */
import { createHash } from 'node:crypto';

export const termHash = (term: string) =>
  createHash('sha256').update(term, 'utf8').digest('hex').slice(0, 16);

/** 分词：拉丁词 + CJK 单字/双字。标题词单独标记权重（调用方拼 title 两遍）。 */
export function tokenize(text: string): string[] {
  const raw = String(text ?? '').toLowerCase();
  const out: string[] = [];
  for (const m of raw.matchAll(/[a-z0-9][a-z0-9_-]{1,30}/g)) out.push(m[0]);
  const cjk = raw.replace(/[^一-鿿]/g, ' ');
  for (const seg of cjk.split(/\s+/)) {
    if (!seg) continue;
    for (let i = 0; i < seg.length; i++) {
      out.push(seg[i]);
      if (i + 1 < seg.length) out.push(seg.slice(i, i + 2));
    }
  }
  return out;
}

/** 词频表（哈希键）：落库形态，不含明文词与正文 */
export function termFreq(title: string, body: string): Record<string, number> {
  const freq: Record<string, number> = {};
  const add = (text: string, weight: number) => {
    for (const t of tokenize(text)) {
      const h = termHash(t);
      freq[h] = Math.min(20, (freq[h] ?? 0) + weight);
    }
  };
  add(title, 3);
  add(body.slice(0, 60_000), 1);
  // 上限防单条爆表：保留高频词
  const entries = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 800);
  return Object.fromEntries(entries);
}

export interface IndexScore { score: number; confidence: number; matched_terms: number; total_terms: number }

/**
 * 查询分词与索引分词不同：CJK 段长 ≥2 时只用双字词，不用单字。
 * 单字（不/存/在/的…）几乎篇篇都有，拿来匹配会让不存在的词组也全库假阳性；
 * 双字词才是词组语义。单字查询（段长 1）仍用单字，拉丁词原样。
 */
export function queryTerms(query: string): string[] {
  const raw = String(query ?? '').toLowerCase();
  const out: string[] = [];
  for (const m of raw.matchAll(/[a-z0-9][a-z0-9_-]{1,30}/g)) out.push(m[0]);
  const cjk = raw.replace(/[^一-鿿]/g, ' ');
  for (const seg of cjk.split(/\s+/)) {
    if (!seg) continue;
    if (seg.length === 1) { out.push(seg); continue; }
    for (let i = 0; i + 1 < seg.length; i++) out.push(seg.slice(i, i + 2));
  }
  return [...new Set(out)];
}

/** 检索置信阈值：覆盖率低于此不算命中（不存在词组靠个别双字撞上也滤掉） */
export const MIN_SEARCH_CONFIDENCE = 0.34;

/** 关键词评分：查询词覆盖率为主、词频为辅；confidence 0~1 只报真实覆盖 */
export function scoreTerms(freq: Record<string, number>, query: string): IndexScore {
  const qTerms = queryTerms(query);
  if (!qTerms.length) return { score: 0, confidence: 0, matched_terms: 0, total_terms: 0 };
  let matched = 0;
  let tf = 0;
  for (const t of qTerms) {
    const f = freq[termHash(t)] ?? 0;
    if (f > 0) { matched++; tf += Math.min(f, 6); }
  }
  const coverage = matched / qTerms.length;
  const score = coverage * 100 + Math.min(tf, 30);
  return {
    score: Math.round(score * 10) / 10,
    confidence: Math.round(coverage * 100) / 100,
    matched_terms: matched,
    total_terms: qTerms.length,
  };
}

export function cosine(a: number[] | null, b: number[] | null): number | null {
  if (!a?.length || !b?.length || a.length !== b.length) return null;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return null;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 段落切分（引用定位用）：按空行/标题切，保留序号，段落级出处靠它 */
export function splitParagraphs(body: string): string[] {
  return String(body ?? '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 8)
    .slice(0, 200);
}

/** 在原文里找与查询最相关的段落（回源后定位，不靠索引存正文） */
export function bestParagraph(body: string, query: string): { paragraph_index: number; paragraph: string } {
  const paras = splitParagraphs(body);
  if (!paras.length) return { paragraph_index: 0, paragraph: String(body ?? '').slice(0, 400) };
  let best = 0; let bestScore = -1;
  paras.forEach((p, i) => {
    const s = scoreTerms(termFreq('', p), query).score;
    if (s > bestScore) { bestScore = s; best = i; }
  });
  return { paragraph_index: best, paragraph: paras[best].slice(0, 600) };
}

export interface CitationRef {
  provider: string;
  external_id: string;
  title: string;
  source_url: string | null;
  paragraph_index: number;
  excerpt: string;
  confidence: number;
}

/**
 * 引用写稿（零成本确定性组装）：每段引用原文段落并标 [n] 出处，
 * 不改写冒充 AI 生成；有 AI 上游时上层可再润色，但出处标注保留。
 */
export function buildCitedDraft(topic: string, citations: CitationRef[]): { title: string; body: string } {
  const title = topic.trim() || '引用我的资料写一篇';
  const lines: string[] = [`# ${title}`, ''];
  if (!citations.length) {
    lines.push('（索引里没有找到可引用的资料：先在插件中心对应知识连接器建索引，或换个说法再试。没有引用就不编造出处。）');
    return { title, body: lines.join('\n') };
  }
  lines.push('下面这篇只用你自己资料里的段落组装，每段都标了出处，点开引用可回原文核对。', '');
  citations.forEach((c, i) => {
    lines.push(c.excerpt.trim(), '', `> 出处 [${i + 1}] ${c.title}（${c.provider} · 第 ${c.paragraph_index + 1} 段）`, '');
  });
  lines.push('## 引用来源', '');
  citations.forEach((c, i) => {
    lines.push(`${i + 1}. [${c.title}](${c.source_url ?? ''}) — ${c.provider} / ${c.external_id} · 第 ${c.paragraph_index + 1} 段 · 置信度 ${c.confidence}`);
  });
  return { title, body: lines.join('\n') };
}

/** 热点×你有料能写：原推荐序为基线，有索引命中才加权并给理由；无命中不降级假装 */
export function crossRank<T extends { title: string; reason?: string }>(
  topics: T[],
  hitsByTitle: Map<string, CitationRef[]>,
): Array<T & { knowledge_hits: CitationRef[]; cross_reason: string | null; cross_score: number }> {
  return topics
    .map((t, i) => {
      const hits = hitsByTitle.get(t.title) ?? [];
      const boost = hits.reduce((n, h) => n + h.confidence, 0);
      return {
        ...t,
        knowledge_hits: hits,
        cross_reason: hits.length
          ? `你有料能写：索引里 ${hits.length} 条相关（${hits.map((h) => `《${h.title}》`).join('、')}），热点与你的沉淀交叉`
          : null,
        cross_score: Math.round(((topics.length - i) + boost * 2) * 100) / 100,
        _order: i,
      };
    })
    .sort((a, b) => b.cross_score - a.cross_score || a._order - b._order)
    .map(({ _order, ...rest }) => rest as any);
}
