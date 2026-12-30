/**
 * 用户授权分析工作流 · 纯逻辑层（无 Nest 依赖，可单测）。
 * 规则蒸馏/交叉/简报/报价/定时判定都在这里以普通函数实现；
 * 服务层（analysis.service.ts）只做鉴权、owner 隔离、落库、计费与审计。
 * 纪律：无 AI 时规则模式明示，不假装智能；缺失指标 null 不假零；
 * 每条画像附出处与置信度，中置信待确认；否定清单永不被蒸馏加回。
 */
import { createHash } from 'node:crypto';

export const sha256 = (s: string) => createHash('sha256').update(String(s ?? ''), 'utf8').digest('hex');

export type ProfileCategory =
  | 'knowledge_structure' | 'viewpoint' | 'style' | 'projects' | 'preferences' | 'review';
export const PROFILE_CATEGORIES: Array<{ key: ProfileCategory; label: string }> = [
  { key: 'knowledge_structure', label: '知识结构' },
  { key: 'viewpoint', label: '观点与立场' },
  { key: 'style', label: '风格与语气' },
  { key: 'projects', label: '在推项目' },
  { key: 'preferences', label: '素材偏好与否定方向' },
  { key: 'review', label: '发布复盘' },
];
export const categoryLabel = (k: string) =>
  PROFILE_CATEGORIES.find((c) => c.key === k)?.label ?? k;

/** 一条进入分析的数据（服务层从授权范围采集后统一成这个形状） */
export interface AnalysisItem {
  item_key: string;            // 全局唯一（leaf + 外部 id），增量哈希键
  leaf_id: string;
  source_kind: 'knowledge' | 'library' | 'topic' | 'publish' | 'benchmark' | 'hotspot';
  source_label: string;        // 人话出处，如「Obsidian · AutoCut」
  provider?: string;           // obsidian/ima/feishu/平台
  title: string;
  body: string;
  form?: string | null;        // image_card/long_form/short_video...
  platform?: string | null;
  updated_at?: string | null;
  metrics?: { likes?: number | null; reads?: number | null; plays?: number | null; collects?: number | null };
  adopted?: boolean | null;    // 选题采纳/忽略
  author?: string | null;
}

export interface Evidence {
  source_label: string;
  title: string;
  excerpt: string;
  leaf_id: string;
  updated_at: string | null;
}

export interface ProfileDraft {
  category: ProfileCategory;
  content: string;
  evidence: Evidence[];
  confidence: number;                    // 0..1
  confidence_level: 'high' | 'medium' | 'low';
  status: 'active' | 'pending';          // 中置信待确认，不自动生效
  dedupe_key: string;
  source_hashes: string[];
}

const STOP = new Set([
  '的', '了', '是', '在', '和', '与', '或', '一个', '我们', '你', '我', '他', '她', '它',
  '这', '那', '就', '都', '也', '还', '有', '没有', '可以', '需要', '进行', '通过', '使用',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'will', 'can',
  '内容', '视频', '文章', '笔记', '方法', '方式', '问题', '时候', '已经', '如果', '因为',
  '所以', '但是', '然后', '这样', '什么', '怎么', '一个', '一些', '很多', '自己', '大家',
]);

/** 词项提取：中文二元组 + 英文词；标题权重 ×3。规则模式的主题近似，明示非语义。 */
export function termFreq(title: string, body: string): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (text: string, w: number) => {
    const clean = String(text ?? '').toLowerCase();
    for (const m of clean.matchAll(/[a-z][a-z0-9_-]{1,30}/g)) {
      if (!STOP.has(m[0])) out[m[0]] = (out[m[0]] ?? 0) + w;
    }
    const han = clean.replace(/[^一-鿿]/g, ' ');
    for (const seg of han.split(/\s+/)) {
      for (let i = 0; i + 2 <= seg.length; i++) {
        const g = seg.slice(i, i + 2);
        if (!STOP.has(g)) out[g] = (out[g] ?? 0) + w;
      }
      // 三字词更像主题词，额外计一次
      for (let i = 0; i + 3 <= seg.length; i++) {
        const g = seg.slice(i, i + 3);
        if (!STOP.has(g)) out[g] = (out[g] ?? 0) + w * 0.6;
      }
    }
  };
  add(title, 3);
  add(String(body ?? '').slice(0, 6000), 1);
  return out;
}

export interface ThemeCluster {
  theme: string;
  item_count: number;
  share: number;                 // 占参与条目比例 0..1
  providers: string[];           // 跨连接器合并证据
  item_keys: string[];
  latest_at: string | null;
}

/** 主题聚类（关键词模式）：词项文档频次排序，合并包含关系的近义二元组。 */
export function themeClusters(items: AnalysisItem[], top = 12): ThemeCluster[] {
  if (!items.length) return [];
  const df = new Map<string, Set<string>>();
  const perItem = items.map((it) => {
    const tf = termFreq(it.title, it.body);
    const keys = new Set(Object.keys(tf).filter((k) => tf[k] >= 2 || it.title.includes(k)));
    for (const k of keys) {
      if (!df.has(k)) df.set(k, new Set());
      df.get(k)!.add(it.item_key);
    }
    return keys;
  });
  void perItem;
  const ranked = [...df.entries()]
    .filter(([, s]) => s.size >= Math.min(2, items.length))
    .sort((a, b) => b[1].size - a[1].size || b[0].length - a[0].length);
  const picked: ThemeCluster[] = [];
  const usedItems = new Set<string>();
  for (const [term, set] of ranked) {
    if (picked.length >= top) break;
    // 与已选主题高度重叠（条目集合交集过半）视为同一主题合并，不重复出
    const overlap = picked.some((p) => {
      const inter = p.item_keys.filter((k) => set.has(k)).length;
      return inter >= Math.min(p.item_keys.length, set.size) * 0.7
        || p.theme.includes(term) || term.includes(p.theme);
    });
    if (overlap) continue;
    const members = items.filter((it) => set.has(it.item_key));
    members.forEach((m) => usedItems.add(m.item_key));
    picked.push({
      theme: term,
      item_count: set.size,
      share: items.length ? set.size / items.length : 0,
      providers: [...new Set(members.map((m) => m.provider || m.source_kind))],
      item_keys: [...set],
      latest_at: members.map((m) => m.updated_at).filter(Boolean).sort().slice(-1)[0] ?? null,
    });
  }
  return picked;
}

const excerpt = (text: string, len = 160) =>
  String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, len);
const evidenceOf = (it: AnalysisItem, text?: string): Evidence => ({
  source_label: it.source_label,
  title: it.title.slice(0, 120),
  excerpt: excerpt(text ?? it.body ?? it.title),
  leaf_id: it.leaf_id,
  updated_at: it.updated_at ?? null,
});
const levelOf = (c: number): 'high' | 'medium' | 'low' => (c >= 0.75 ? 'high' : c >= 0.45 ? 'medium' : 'low');
const draft = (
  category: ProfileCategory, content: string, evidence: Evidence[],
  confidence: number, items: AnalysisItem[],
): ProfileDraft => ({
  category,
  content,
  evidence: evidence.slice(0, 5),
  confidence: Math.round(confidence * 100) / 100,
  confidence_level: levelOf(confidence),
  status: levelOf(confidence) === 'high' ? 'active' : 'pending',
  dedupe_key: sha256(`${category}\n${content.replace(/\d+/g, '#')}`).slice(0, 32),
  source_hashes: items.slice(0, 20).map((it) => sha256(`${it.title}\n${it.body}`).slice(0, 16)),
});

const STANCE_RE = /(不要|不做|反对|主张|必须|应该|优先|宁可|拒绝|避免|坚持|不建议|别用|不用|只做|先做)/;

/** 六类画像规则蒸馏。negatedKeys 内的条目绝不产出（用户删过的不能悄悄加回）。 */
export function distillProfile(
  items: AnalysisItem[],
  opts: { negated_keys?: Set<string>; now?: Date } = {},
): { drafts: ProfileDraft[]; themes: ThemeCluster[] } {
  const now = opts.now ?? new Date();
  const negated = opts.negated_keys ?? new Set<string>();
  const own = items.filter((i) => ['knowledge', 'library', 'publish'].includes(i.source_kind));
  const knowledge = items.filter((i) => i.source_kind === 'knowledge');
  const library = items.filter((i) => i.source_kind === 'library');
  const topics = items.filter((i) => i.source_kind === 'topic');
  const published = items.filter((i) => i.source_kind === 'publish');
  const themes = themeClusters(own.length ? own : items);
  const drafts: ProfileDraft[] = [];
  const push = (d: ProfileDraft) => { if (!negated.has(d.dedupe_key)) drafts.push(d); };

  // 1 知识结构：主题分布统计，高置信
  if (themes.length && own.length >= 2) {
    const top3 = themes.slice(0, 3);
    const span = own.map((i) => i.updated_at).filter(Boolean).sort();
    push(draft(
      'knowledge_structure',
      `资料最厚的主题是「${top3.map((t) => t.theme).join('」「')}」，其中「${top3[0].theme}」覆盖 ${top3[0].item_count}/${own.length} 条（${Math.round(top3[0].share * 100)}%）${span.length ? `，资料时间跨度 ${String(span[0]).slice(0, 10)} 至 ${String(span[span.length - 1]).slice(0, 10)}` : ''}。`,
      own.filter((i) => top3[0].item_keys.includes(i.item_key)).slice(0, 3).map((i) => evidenceOf(i)),
      own.length >= 5 ? 0.9 : 0.7,
      own,
    ));
    for (const t of themes.slice(0, 4)) {
      if (t.providers.length >= 2) {
        push(draft(
          'knowledge_structure',
          `主题「${t.theme}」跨 ${t.providers.length} 个来源沉淀（${t.providers.join('、')}），共 ${t.item_count} 条，适合做成体系内容。`,
          own.filter((i) => t.item_keys.includes(i.item_key)).slice(0, 3).map((i) => evidenceOf(i)),
          0.8,
          own.filter((i) => t.item_keys.includes(i.item_key)),
        ));
      }
    }
  }

  // 2 观点与立场：立场句必须附原文出处，中置信待确认
  const stanceSeen = new Set<string>();
  for (const it of [...knowledge, ...library]) {
    const sentences = String(it.body ?? '').split(/[。！？\n]/).map((s) => s.trim()).filter((s) => s.length >= 8 && s.length <= 120);
    for (const s of sentences) {
      if (!STANCE_RE.test(s)) continue;
      const key = s.slice(0, 40);
      if (stanceSeen.has(key)) continue;
      stanceSeen.add(key);
      push(draft('viewpoint', `立场：${s}。`, [evidenceOf(it, s)], 0.6, [it]));
      if (stanceSeen.size >= 6) break;
    }
    if (stanceSeen.size >= 6) break;
  }

  // 3 风格与语气：自写样本统计（成稿/笔记），给样本对照
  const styleSamples = [...published, ...knowledge].filter((i) => (i.body ?? '').length >= 80);
  if (styleSamples.length >= 2) {
    const text = styleSamples.map((i) => i.body).join('\n');
    const sentences = text.split(/[。！？\n]/).map((s) => s.trim()).filter((s) => s.length >= 4);
    const avgLen = sentences.length
      ? Math.round(sentences.reduce((n, s) => n + s.length, 0) / sentences.length) : null;
    const shortRatio = sentences.length
      ? Math.round((sentences.filter((s) => s.length <= 20).length / sentences.length) * 100) : null;
    const firstPerson = (text.match(/我/g) ?? []).length;
    const perK = text.length ? Math.round((firstPerson / text.length) * 1000 * 10) / 10 : null;
    if (avgLen !== null) {
      push(draft(
        'style',
        `句长平均 ${avgLen} 字，短句（≤20 字）占 ${shortRatio}%${avgLen <= 24 ? '，偏短句直接' : '，偏长句展开'}；第一人称每千字约 ${perK} 次${(perK ?? 0) >= 4 ? '，个人口吻明显' : '，口吻偏克制'}。样本 ${styleSamples.length} 篇，可指定以哪几篇为准。`,
        styleSamples.slice(0, 3).map((i) => evidenceOf(i)),
        styleSamples.length >= 4 ? 0.85 : 0.65,
        styleSamples,
      ));
    }
  }

  // 4 在推项目：近 30 天更新密集的主题，带时间戳
  const cutoff = new Date(now.getTime() - 30 * 86400_000).toISOString();
  const recent = own.filter((i) => i.updated_at && i.updated_at >= cutoff);
  if (recent.length >= 2) {
    const rt = themeClusters(recent, 3);
    if (rt.length) {
      push(draft(
        'projects',
        `近 30 天更新最密集的是「${rt.map((t) => t.theme).join('」「')}」（${recent.length} 条新近资料，最近更新 ${String(rt[0].latest_at ?? '').slice(0, 10) || '时间未知'}），判断为在推方向，过期自动降权。`,
        recent.slice(0, 3).map((i) => evidenceOf(i)),
        recent.length >= 4 ? 0.85 : 0.65,
        recent,
      ));
    }
  }

  // 5 素材偏好与否定：采纳/忽略行为证据 + 明说否定
  const adopted = topics.filter((t) => t.adopted === true);
  const ignored = topics.filter((t) => t.adopted === false);
  if (adopted.length || ignored.length) {
    const at = themeClusters(adopted, 3).map((t) => t.theme);
    const ig = themeClusters(ignored, 3).map((t) => t.theme);
    push(draft(
      'preferences',
      `${at.length ? `偏好采纳「${at.join('」「')}」类选题（采纳 ${adopted.length} 条）` : `已采纳选题 ${adopted.length} 条`}${ig.length ? `；常忽略「${ig.join('」「')}」类（忽略 ${ignored.length} 条），推荐时降权` : ''}。`,
      [...adopted.slice(0, 2), ...ignored.slice(0, 2)].map((i) => evidenceOf(i, i.title)),
      adopted.length + ignored.length >= 10 ? 0.8 : 0.6,
      [...adopted, ...ignored],
    ));
  }
  if (library.length >= 3) {
    const forms = countBy(library.map((i) => i.form || '未标注形态'));
    const top = Object.entries(forms).sort((a, b) => b[1] - a[1])[0];
    push(draft(
      'preferences',
      `素材库以${formLabel(top[0])}为主（${top[1]}/${library.length} 条），选题推荐优先给这种形态的料。`,
      library.slice(0, 3).map((i) => evidenceOf(i, i.title)),
      0.8,
      library,
    ));
  }

  // 6 发布复盘：数据直出，缺失指标不假零
  if (published.length) {
    const withLikes = published.filter((p) => p.metrics?.likes != null);
    const byForm = new Map<string, { n: number; likes: number[] }>();
    for (const p of published) {
      const f = p.form || '未标注形态';
      if (!byForm.has(f)) byForm.set(f, { n: 0, likes: [] });
      const g = byForm.get(f)!;
      g.n++;
      if (p.metrics?.likes != null) g.likes.push(p.metrics.likes);
    }
    const ranked = [...byForm.entries()]
      .map(([f, g]) => ({ f, n: g.n, median: g.likes.length ? median(g.likes) : null }))
      .sort((a, b) => (b.median ?? -1) - (a.median ?? -1));
    const best = ranked.find((r) => r.median !== null);
    push(draft(
      'review',
      best
        ? `已发布 ${published.length} 条，${formLabel(best.f)}点赞中位数最高（${best.median}，样本 ${best.n} 条）；${published.length - withLikes.length} 条缺互动指标，未计入不假零。`
        : `已发布 ${published.length} 条，但互动指标全部缺失（上游未回传），无法判断哪种形态更好，不编造结论。`,
      published.slice(0, 3).map((i) => evidenceOf(i, i.title)),
      best ? 0.9 : 0.55,
      published,
    ));
  }

  return { drafts, themes };
}

export function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}
export function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
export function formLabel(form: string | null | undefined): string {
  return ({
    image_card: '图卡笔记', long_form: '富文本长文', short_video: '短视频',
    video: '短视频', note: '图卡笔记', article: '富文本长文', card_note: '图卡笔记', rich_article: '富文本长文',
  } as Record<string, string>)[String(form ?? '')] ?? (form || '未标注形态');
}

/* ---------------- 交叉：机会 / 缺口 / 风险 ---------------- */

export interface CrossPoint {
  kind: 'opportunity' | 'gap_rich_unpublished' | 'gap_hot_no_material' | 'risk';
  theme: string;
  title: string;
  reason: string;
  evidence: Evidence[];
  gap_score: number | null;          // 量化缺口 0..100，缺数据 null
  benchmark_multiple: number | null; // 爆款倍数，缺数据 null 不假零
  suggested_form: string;
}

export function crossAnalysis(input: {
  themes: ThemeCluster[];
  own_items: AnalysisItem[];
  hotspots: AnalysisItem[];      // 热点/选题池高互动
  benchmark: AnalysisItem[];     // 对标作品
  negated_themes?: string[];
  now?: Date;
}): CrossPoint[] {
  const now = input.now ?? new Date();
  const points: CrossPoint[] = [];
  const publishedTitles = input.own_items.filter((i) => i.source_kind === 'publish')
    .map((i) => `${i.title} ${i.body.slice(0, 200)}`);
  const hotThemes = themeClusters(input.hotspots, 10)
    .filter((h) => /[一-鿿]/.test(h.theme) || h.theme.length >= 4);
  const benchByTheme = (theme: string) => input.benchmark.filter(
    (b) => b.title.includes(theme) || b.body.slice(0, 500).includes(theme));
  const benchMedianLikes = median(
    input.benchmark.map((b) => b.metrics?.likes).filter((v): v is number => v != null),
  ) || null;

  for (const t of input.themes.slice(0, 8)) {
    const hot = hotThemes.find((h) => h.theme === t.theme || h.theme.includes(t.theme) || t.theme.includes(h.theme));
    const bench = benchByTheme(t.theme);
    const benchBest = bench.map((b) => b.metrics?.likes).filter((v): v is number => v != null);
    const multiple = benchBest.length && benchMedianLikes
      ? Math.round((Math.max(...benchBest) / Math.max(1, benchMedianLikes)) * 10) / 10 : null;
    const publishedCount = publishedTitles.filter((p) => p.includes(t.theme)).length;
    const ownEvidence = input.own_items.filter((i) => t.item_keys.includes(i.item_key))
      .slice(0, 2).map((i) => evidenceOf(i));
    if (hot) {
      points.push({
        kind: 'opportunity', theme: t.theme,
        title: `「${t.theme}」热点在涨且你有料`,
        reason: `你的资料 ${t.item_count} 条覆盖该主题，热点池 ${hot.item_count} 条同题${multiple ? `，对标同类最高点赞是对标中位数的 ${multiple} 倍` : ''}。`,
        evidence: ownEvidence,
        gap_score: Math.min(100, Math.round(t.share * 60 + hot.share * 40)),
        benchmark_multiple: multiple,
        suggested_form: 'image_card',
      });
    } else if (t.item_count >= 3 && publishedCount === 0) {
      const staleDays = t.latest_at
        ? Math.max(0, Math.round((now.getTime() - Date.parse(t.latest_at)) / 86400_000)) : null;
      points.push({
        kind: 'gap_rich_unpublished', theme: t.theme,
        title: `「${t.theme}」有料没写过`,
        reason: `资料 ${t.item_count} 条成体系，但已发布作品里没有同题${staleDays !== null ? `，资料最近更新在 ${staleDays} 天前` : ''}，是现成的选题缺口。`,
        evidence: ownEvidence,
        gap_score: Math.min(100, 40 + t.item_count * 8),
        benchmark_multiple: multiple,
        suggested_form: 'long_form',
      });
    }
  }
  for (const h of hotThemes.slice(0, 6)) {
    const covered = input.themes.some((t) => t.theme === h.theme || t.theme.includes(h.theme) || h.theme.includes(t.theme));
    if (covered) continue;
    const negated = (input.negated_themes ?? []).some((n) => n.includes(h.theme) || h.theme.includes(n));
    points.push({
      kind: negated ? 'risk' : 'gap_hot_no_material', theme: h.theme,
      title: negated ? `「${h.theme}」与你已否定方向冲突，不推荐` : `「${h.theme}」热点在聊但你没料`,
      reason: negated
        ? '该热点命中你的否定清单，已标风险不进主推。'
        : `热点池 ${h.item_count} 条同题，但你的授权资料里没有沉淀；要写需先补资料（代价：至少半天调研），或放弃等你有料的热点。`,
      evidence: input.hotspots.filter((i) => h.item_keys.includes(i.item_key)).slice(0, 2)
        .map((i) => evidenceOf(i, i.title)),
      gap_score: Math.min(100, Math.round(h.share * 100)),
      benchmark_multiple: null,
      suggested_form: 'short_video',
    });
  }
  const order = { opportunity: 0, gap_rich_unpublished: 1, gap_hot_no_material: 2, risk: 3 };
  return points.sort((a, b) => order[a.kind] - order[b.kind] || (b.gap_score ?? 0) - (a.gap_score ?? 0));
}

/* ---------------- 简报 / 选题 / 风格 ---------------- */

export interface BriefTopic {
  topic_key: string;
  title: string;
  reason: string;
  suggested_form: string;
  form_label: string;
  evidence: Evidence[];
  benchmark_multiple: number | null;
  gap_score: number | null;
  status: 'suggested' | 'joined_library' | 'ignored';
  source_id: string | null;
  predicted_likes: number | null;   // 预测口径明示，效果对账用；无数据 null
}

export function buildTopics(cross: CrossPoint[], themes: ThemeCluster[], items: AnalysisItem[] = []): BriefTopic[] {
  const usable = cross.filter((c) => c.kind !== 'risk');
  const usedAnchors = new Set<string>();
  const topics: BriefTopic[] = usable.slice(0, 8).map((c, idx) => ({
    topic_key: sha256(`${c.theme}\n${c.kind}`).slice(0, 16),
    title: (() => {
      const anchor = c.evidence[0]?.title?.trim();
      if (c.kind === 'gap_hot_no_material') return `${c.theme}值不值得跟：先补料再决定`;
      if (anchor && usedAnchors.has(anchor)) {
        return `${c.theme}：换个角度再拆一遍（与主推同源不同题）`;
      }
      if (anchor) usedAnchors.add(anchor);
      return anchor && anchor.length >= 6
        ? `把《${anchor.slice(0, 36)}》写成一篇能落地的拆解`
        : c.kind === 'opportunity' ? `${c.theme}：把你的资料写成一篇能落地的拆解`
          : `${c.theme}全拆解：资料成体系还没发过`;
    })(),
    reason: c.reason,
    suggested_form: c.suggested_form,
    form_label: formLabel(c.suggested_form),
    evidence: c.evidence,
    benchmark_multiple: c.benchmark_multiple,
    gap_score: c.gap_score,
    status: 'suggested',
    source_id: null,
    predicted_likes: c.benchmark_multiple ? Math.round(c.benchmark_multiple * 100) : null,
    ...(idx < 0 ? {} : {}),
  }));
  // 交叉不足时用厚主题补位，保证 3 主推有料可写（理由明示来源）
  for (const t of themes) {
    if (topics.length >= 3) break;
    if (topics.some((x) => x.title.includes(t.theme))) continue;
    topics.push({
      topic_key: sha256(`theme\n${t.theme}`).slice(0, 16),
      title: `${t.theme}：从你的 ${t.item_count} 条资料里提炼一篇`,
      reason: `这是你资料最厚的主题之一（${t.item_count} 条），先写你最有料的。`,
      suggested_form: 'image_card', form_label: formLabel('image_card'),
      evidence: [], benchmark_multiple: null, gap_score: null,
      status: 'suggested', source_id: null, predicted_likes: null,
    });
  }
  // 主题仍不足 3 时用真实条目补位（带出处，不编造）
  for (const item of items) {
    if (topics.length >= 3) break;
    if (!item.title || topics.some((x) => x.title.includes(item.title.slice(0, 12)))) continue;
    topics.push({
      topic_key: sha256(`item\n${item.item_key}`).slice(0, 16),
      title: `拆解「${item.title.slice(0, 36)}」：你已收藏，值得写成自己的版本`,
      reason: '来自你授权范围内的真实条目，先写你已经挑中的料。',
      suggested_form: item.form || 'image_card',
      form_label: formLabel(item.form || 'image_card'),
      evidence: [evidenceOf(item)], benchmark_multiple: null, gap_score: null,
      status: 'suggested', source_id: null, predicted_likes: null,
    });
  }
  return topics.slice(0, 8);
}

export function buildConclusion(topics: BriefTopic[], cross: CrossPoint[], itemCount: number): string {
  if (!topics.length) {
    return itemCount
      ? '本轮资料还不足以形成可靠选题判断，先补充授权范围或资料再跑，不要硬凑结论。'
      : '授权范围内没有可用数据，本轮不下结论；勾选范围或连接数据源后再分析。';
  }
  const top = topics[0];
  const opp = cross.filter((c) => c.kind === 'opportunity').length;
  const gaps = cross.filter((c) => c.kind.startsWith('gap')).length;
  return `今天发这条：「${top.title}」。${top.reason}${opp ? `共 ${opp} 个机会点` : ''}${gaps ? `、${gaps} 个缺口` : ''}，备选按稳妥/蹭热点/长尾分工在下面，别发的也标了理由。`;
}

export interface StyleReport {
  // 自媒体人版：砍分数，只留偏离点（分数无动作，偏离点才有用）
  sample_count: number;
  deviations: string[];
  note: string;
}

export function styleReport(samples: AnalysisItem[], recentDrafts: AnalysisItem[]): StyleReport {
  const base = samples.filter((i) => (i.body ?? '').length >= 80);
  if (base.length < 2 || !recentDrafts.length) {
    return {
      sample_count: base.length, deviations: [],
      note: '风格样本不足（需至少 2 篇自写样本 + 近期成稿），不编造偏离结论。',
    };
  }
  const stats = (items: AnalysisItem[]) => {
    const text = items.map((i) => i.body).join('\n');
    const sentences = text.split(/[。！？\n]/).map((s) => s.trim()).filter((s) => s.length >= 4);
    return {
      avg: sentences.length ? sentences.reduce((n, s) => n + s.length, 0) / sentences.length : 0,
      first: text.length ? ((text.match(/我/g) ?? []).length / text.length) * 1000 : 0,
      exclaim: text.length ? ((text.match(/[！!]/g) ?? []).length / text.length) * 1000 : 0,
    };
  };
  const a = stats(base);
  const b = stats(recentDrafts);
  const deviations: string[] = [];
  if (Math.abs(b.avg - a.avg) > 8) {
    deviations.push(`句长偏离：样本平均 ${Math.round(a.avg)} 字，近期 ${Math.round(b.avg)} 字`);
  }
  if (Math.abs(b.first - a.first) > 2) {
    deviations.push(`第一人称密度偏离：样本每千字 ${a.first.toFixed(1)} 次，近期 ${b.first.toFixed(1)} 次`);
  }
  if (Math.abs(b.exclaim - a.exclaim) > 1.5) {
    deviations.push('感叹号密度与样本不一致，语气可能过冲或过平');
  }
  const hook = recentDrafts.some((d) => /^(你|为什么|如何|别|不要|\d)/.test(d.body.trim()));
  if (!hook) deviations.push('近期成稿开头钩子偏弱，样本多以问题/数字开头');
  return {
    sample_count: base.length,
    deviations,
    note: '只提示偏离点，不擅自改稿；可让助手按样本重写。',
  };
}

/* ---------------- 观点演化 / 跨连接器合并（P2 关键词降级版） ---------------- */

export function evolutionTimeline(items: AnalysisItem[]) {
  const byMonth = new Map<string, AnalysisItem[]>();
  for (const it of items) {
    if (!it.updated_at) continue;
    const month = String(it.updated_at).slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push(it);
  }
  return [...byMonth.entries()].sort().map(([month, list]) => ({
    month,
    item_count: list.length,
    top_themes: themeClusters(list, 3).map((t) => ({ theme: t.theme, item_count: t.item_count })),
    stance_excerpts: list.flatMap((i) =>
      String(i.body ?? '').split(/[。\n]/).map((s) => s.trim())
        .filter((s) => s.length >= 8 && s.length <= 80 && STANCE_RE.test(s)).slice(0, 1),
    ).slice(0, 3),
  }));
}

export function mergedThemes(items: AnalysisItem[]) {
  return themeClusters(items, 12)
    .filter((t) => t.providers.length >= 2)
    .map((t) => ({
      theme: t.theme, item_count: t.item_count, providers: t.providers,
      note: `同主题在 ${t.providers.join('、')} 都有沉淀，已合并看待（关键词合并，非向量语义）`,
    }));
}


/* ---------------- 自媒体人决策简报（今日作战简报） ----------------
 * 画像是后台燃料，前台只给决策：今天发什么、为什么、怎么做、别发什么，
 * 账号哪病了、对标能不能复用、变现意图配比、上周对账与库存。
 * 纪律：真实数据诚实缺项，缺失 null/明示，不假造漏斗/归因/水位。 */

export type TopicRole = 'main' | 'steady' | 'hot' | 'long_tail';
export type MonetizationIntent = 'traffic' | 'professional' | 'conversion' | 'search_long_tail';

export interface DecisionTopic extends BriefTopic {
  role: TopicRole;
  role_label: string;
  why_fire: string;
  material_note: string;
  how_to: string;
  cost_minutes: number;
  cost_note: string;
  publish_time: string;
  publish_time_basis: string;
  search_terms: string[];
  monetization_intent: MonetizationIntent;
  monetization_label: string;
  intent_reason: string;
  validation: { search: string; audience: string; differentiation: string; monetization: string };
}

const ROLE_LABEL: Record<TopicRole, string> = {
  main: '今天发这条', steady: '备选 · 稳妥', hot: '备选 · 蹭热点', long_tail: '备选 · 长尾搜索',
};
const INTENT_LABEL: Record<MonetizationIntent, string> = {
  traffic: '引流', professional: '立专业', conversion: '直接转化', search_long_tail: '搜索长尾',
};

function intentOf(t: BriefTopic): { intent: MonetizationIntent; reason: string } {
  const text = `${t.title} ${t.reason}`;
  if (/(赚钱|变现|带货|课程|咨询|成交|私域|获客)/.test(text)) {
    return { intent: 'conversion', reason: '选题直指付费/咨询场景，这条按转化设计承接' };
  }
  if (/(避坑|清单|教程|入门|怎么|如何|指南|实操)/.test(text)) {
    return { intent: 'search_long_tail', reason: '清单/避坑类会被反复搜到，吃搜索长尾并涨精准粉' };
  }
  if (/(热点|在涨|爆款|倍)/.test(text) || (t.benchmark_multiple ?? 0) >= 3) {
    return { intent: 'traffic', reason: '借热点/对标验证窗口引流，不指望它直接成交' };
  }
  return { intent: 'professional', reason: '用你的厚料立专业，涨的是精准粉不是泛流量' };
}

function searchTermsOf(t: BriefTopic): string[] {
  const head = t.title.split(/[：:]/)[0].replace(/[「」《》]/g, '').trim();
  const terms = [head];
  for (const seg of t.title.split(/[《》\s·\-—：:，,]/)) {
    const clean = seg.trim();
    if (clean.length >= 3 && clean.length <= 8 && /[一-鿿]/.test(clean)) terms.push(clean);
  }
  if (/(避坑|坑)/.test(t.title)) terms.push('新手避坑');
  if (/(清单|入门)/.test(t.title)) terms.push('入门清单');
  if (/(工作流|自动化)/.test(t.title)) terms.push('工作流');
  if (/(拆解|全拆解)/.test(t.title)) terms.push('实操拆解');
  return [...new Set(terms.filter((x) => x && x.length <= 24))].slice(0, 3);
}

function enrichTopic(t: BriefTopic, role: TopicRole): DecisionTopic {
  const { intent, reason: intentReason } = intentOf(t);
  const baseCost = t.suggested_form === 'long_form' ? 90
    : t.suggested_form === 'short_video' ? 120 : 40;
  const hasMaterial = t.evidence.length > 0;
  const cost = Math.max(20, baseCost + (hasMaterial ? -10 : 30));
  const publishTime = t.suggested_form === 'long_form' ? '21:00'
    : t.suggested_form === 'short_video' ? '19:30' : '20:00';
  return {
    ...t,
    role, role_label: ROLE_LABEL[role],
    why_fire: `${t.reason}${t.benchmark_multiple ? `对标同类相对表现约 ${t.benchmark_multiple} 倍。` : '暂无对标倍数证据，按你的料厚程度排序，不假装验证过。'}`,
    material_note: hasMaterial
      ? `你有料：${t.evidence.map((e) => `${e.source_label}《${e.title}》`).join('；')}`
      : '你暂时没现成料：先补资料再开工，补料代价已计入制作成本',
    how_to: t.suggested_form === 'long_form'
      ? '富文本长文：结论先行，结构拆解 + 可照做步骤，封面大字结论'
      : t.suggested_form === 'short_video'
        ? '短视频：前 3 秒给结论钩子，中段清单推进，结尾给收藏/关注理由'
        : '图卡笔记清单式：封面大字结论，每页一个要点，末页给行动清单',
    cost_minutes: cost,
    cost_note: hasMaterial ? '预计制作时间（已有料，估算）' : '预计制作时间（含补料，估算）',
    publish_time: publishTime,
    publish_time_basis: '经验建议时段；本人发布时段复盘数据未接通，待回流后校准',
    search_terms: searchTermsOf(t),
    monetization_intent: intent,
    monetization_label: INTENT_LABEL[intent],
    intent_reason: intentReason,
    validation: {
      search: `标题埋「${searchTermsOf(t)[0] ?? t.title.slice(0, 12)}」，吃搜索流量`,
      audience: hasMaterial ? '与你已沉淀资料同题，受众已验证过兴趣' : '受众未验证，先小成本试',
      differentiation: hasMaterial ? '差异化在你的出处与实操，不搬运对标文案' : '差异化未建立，补料时先定唯一角度',
      monetization: `${INTENT_LABEL[intent]}：${intentReason}`,
    },
  };
}

export interface PreviousTopicOutcome {
  title: string;
  status: string;
  published: boolean;
  predicted_likes: number | null;
  actual_likes: number | null;
}

export function buildDecisionBrief(input: {
  topics: BriefTopic[];
  cross: CrossPoint[];
  items: AnalysisItem[];
  previous_topics?: PreviousTopicOutcome[];
  inventory?: { library_count: number | null; ready_count: number | null; published_count: number | null };
  style_deviations?: string[];
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const usable = input.topics.filter((t) => t.status !== 'ignored');
  const mainRaw = usable[0] ?? null;
  const rest = usable.slice(1);
  // 备选三分工：稳妥=有料，蹭热点=倍数/机会，长尾=搜索意图/长文；互不重复，缺位按序补
  const picked = new Map<TopicRole, BriefTopic>();
  const take = (role: TopicRole, pred: (t: BriefTopic) => boolean) => {
    const hit = rest.find((t) => pred(t) && ![...picked.values()].includes(t));
    if (hit) picked.set(role, hit);
  };
  take('steady', (t) => t.evidence.length > 0);
  take('hot', (t) => (t.benchmark_multiple ?? 0) >= 2 || /热点|在涨/.test(t.reason));
  take('long_tail', (t) => intentOf(t).intent === 'search_long_tail' || t.suggested_form === 'long_form');
  for (const role of ['steady', 'hot', 'long_tail'] as TopicRole[]) {
    if (!picked.has(role)) take(role, () => true);
  }
  const mainTopic = mainRaw ? enrichTopic(mainRaw, 'main') : null;
  const backups = (['steady', 'hot', 'long_tail'] as TopicRole[])
    .filter((r) => picked.has(r)).map((r) => enrichTopic(picked.get(r)!, r));

  const avoidList = input.cross
    .filter((c) => c.kind === 'risk' || c.kind === 'gap_hot_no_material')
    .slice(0, 3)
    .map((c) => ({
      theme: c.theme, title: c.title, reason: c.reason,
      verdict: c.kind === 'risk' ? '别发' : '先别发',
      cost_note: c.kind === 'risk' ? '与已否定方向冲突，放弃不补料' : '补料代价至少半天调研，或放弃等你有料的热点',
    }));

  /* ---- 账号诊断 ---- */
  const published = input.items.filter((i) => i.source_kind === 'publish');
  const benchmark = input.items.filter((i) => i.source_kind === 'benchmark');
  const ownLikes = published.map((p) => p.metrics?.likes).filter((v): v is number => v != null);
  const ownMedian = ownLikes.length ? median(ownLikes) : null;
  const benchLikes = benchmark.map((b) => b.metrics?.likes).filter((v): v is number => v != null);
  const benchMedian = benchLikes.length ? median(benchLikes) : null;
  const exposures = published
    .map((p) => p.metrics?.plays ?? p.metrics?.reads).filter((v): v is number => v != null);
  const interactions = published
    .map((p) => (p.metrics?.likes ?? 0) + (p.metrics?.collects ?? 0))
    .filter((_, idx) => published[idx].metrics?.likes != null);
  const interactionRate = exposures.length && interactions.length
    ? Math.round((median(interactions) / Math.max(1, median(exposures))) * 1000) / 10 : null;
  const missing: string[] = [];
  if (!published.length) missing.push('发布复盘（已发布作品）未纳入范围或暂无数据');
  if (published.length && !exposures.length) missing.push('曝光/播放/阅读指标未回传');
  missing.push('点击率、完播率、涨粉、转化归因未接通');
  if (benchmark.length < 8) missing.push(`对标样本 ${benchmark.length} 条（满 8 条水位参照才正式）`);
  const funnel = [
    { stage: '曝光', status: exposures.length ? 'known' : 'unknown',
      note: exposures.length ? `已发布中位曝光/阅读 ${median(exposures)}` : '指标未回传，不判断权重' },
    { stage: '点击', status: 'unknown', note: '点击率未接通，封面标题问题暂不能定性' },
    { stage: '消费/完播', status: 'unknown', note: '完播数据未接通，前 3 秒问题暂不能定性' },
    { stage: '互动', status: interactionRate !== null ? (interactionRate < 2 ? 'leak' : 'known') : 'unknown',
      note: interactionRate !== null ? `互动/曝光中位约 ${interactionRate}%` : '互动指标不足' },
    { stage: '关注', status: 'unknown', note: '涨粉数据未接通' },
    { stage: '转化', status: 'unknown', note: '成交/咨询归因未接通' },
  ];
  const anomalies = ownMedian
    ? published.filter((p) => p.metrics?.likes != null)
      .map((p) => ({
        title: p.title, likes: p.metrics!.likes as number,
        multiple: Math.round(((p.metrics!.likes as number) / Math.max(1, ownMedian)) * 10) / 10,
      }))
      .filter((a) => a.multiple >= 2 || a.multiple <= 0.5)
      .sort((a, b) => b.multiple - a.multiple).slice(0, 5)
    : [];
  const diagnosisHeadline = !published.length
    ? '账号诊断数据不够：先把发布复盘纳入分析范围，才能判断漏斗漏在哪一环；现在不假装全知。'
    : interactionRate !== null && interactionRate < 2
      ? '漏斗主要漏在互动：曝光有了但没人点赞收藏，先改选题价值感与结尾互动设计，别急着换赛道。'
      : anomalies.some((a) => a.multiple >= 2)
        ? `有 ${anomalies.filter((a) => a.multiple >= 2).length} 条明显跑赢你自己的中位，优先复用这类选题结构；塌掉的少发。`
        : '暂未发现单环明显塌陷；点击/完播/涨粉数据未接通，诊断只到互动层，补数据后才能定性封面与前 3 秒。';
  const accountDiagnosis = {
    headline: diagnosisHeadline,
    funnel,
    longitudinal_anomalies: anomalies,
    own_median_likes: ownMedian,
    published_count: published.length,
    peer_water_level: {
      own_median_likes: ownMedian,
      benchmark_median_likes: benchMedian,
      benchmark_sample_count: benchmark.length,
      ratio: ownMedian !== null && benchMedian
        ? Math.round((ownMedian / Math.max(1, benchMedian)) * 100) / 100 : null,
      note: ownMedian !== null && benchMedian
        ? `你的已发布点赞中位 ${ownMedian}，对标作品中位 ${benchMedian}（样本 ${benchmark.length} 条${benchmark.length < 8 ? '，样本不足仅供参考' : ''}）；相对位置看倍数，不拿绝对数制造焦虑`
        : '同类水位参照数据不够：需要本人已发布指标 + 对标样本，不编造分位',
    },
    missing,
  };

  /* ---- 对标复用评估 ---- */
  const ownText = input.items
    .filter((i) => ['knowledge', 'library'].includes(i.source_kind))
    .map((i) => `${i.title} ${i.body.slice(0, 300)}`).join('\n');
  const byAuthor = new Map<string, AnalysisItem[]>();
  for (const b of benchmark) {
    const key = b.author || '未标注账号';
    byAuthor.set(key, [...(byAuthor.get(key) ?? []), b]);
  }
  const reuseItems = benchmark
    .filter((b) => b.metrics?.likes != null)
    .map((b) => {
      const authorItems = (byAuthor.get(b.author || '未标注账号') ?? [])
        .map((x) => x.metrics?.likes).filter((v): v is number => v != null);
      const formal = authorItems.length >= 8;
      const base = authorItems.length >= 3 ? median(authorItems) : benchMedian;
      const multiple = base ? Math.round(((b.metrics!.likes as number) / Math.max(1, base)) * 10) / 10 : null;
      const ageDays = b.updated_at
        ? Math.max(0, Math.round((now.getTime() - Date.parse(b.updated_at)) / 86400_000)) : null;
      const titleTerms = [...new Set((b.title.match(/[一-鿿]{2,4}/g) ?? []))].slice(0, 6);
      const hasMaterial = titleTerms.some((t) => ownText.includes(t));
      const collectRatio = b.metrics?.collects != null && b.metrics.likes
        ? Math.round((b.metrics.collects / Math.max(1, b.metrics.likes)) * 100) / 100 : null;
      const checks = [
        { key: 'material', label: '素材', pass: hasMaterial,
          note: hasMaterial ? '你的资料里有同题料' : '你的资料里没找到同题料，需补' },
        { key: 'shooting', label: '拍摄难度', pass: b.form !== 'short_video' || hasMaterial,
          note: b.form === 'short_video' ? '短视频需拍摄/剪辑' : '图文形态不用拍摄' },
        { key: 'expertise', label: '专业知识', pass: hasMaterial,
          note: hasMaterial ? '同题沉淀可支撑观点' : '专业支撑不足，硬抄易翻车' },
        { key: 'time', label: '时间成本', pass: b.form !== 'short_video',
          note: b.form === 'short_video' ? '预计 2 小时级' : '预计 1 小时内' },
      ];
      const fails = checks.filter((c) => !c.pass).length;
      return {
        title: b.title, author: b.author ?? null, platform: b.platform ?? null,
        form_label: formLabel(b.form), likes: b.metrics!.likes as number,
        relative_multiple: multiple,
        multiple_basis: formal ? '该账号自身中位（满 8 条正式）'
          : authorItems.length >= 3 ? `该账号自身中位（样本 ${authorItems.length} 条，未满 8 仅供参考）`
            : '对标整体中位（该账号样本不足）',
        structure: {
          hook: /[？?]|为什么|如何|怎么/.test(b.title) ? '提问钩子'
            : /\d/.test(b.title) ? '数字清单钩子'
              : /(别|不要|避坑|坑)/.test(b.title) ? '冲突/避坑钩子' : '结论钩子',
          interaction: collectRatio === null ? '收藏数据缺失，互动结构未知'
            : collectRatio >= 0.5 ? `收藏/点赞 ${collectRatio}，有用型（收藏驱动）`
              : `收藏/点赞 ${collectRatio}，点赞驱动；评论数据未接通`,
          transferable: '抄结构不抄文案：钩子类型、清单推进、结尾收藏/关注理由可迁移',
        },
        replicability: {
          checks, fail_count: fails,
          verdict: fails >= 2 ? '放弃' : fails === 1 ? '谨慎复用' : '可复用',
        },
        lifecycle: ageDays === null ? '发布时间缺失，窗口未知'
          : ageDays <= 2 ? `发布 ${ageDays} 天，窗口正热，现在跟来得及`
            : ageDays <= 7 ? `发布 ${ageDays} 天，还来得及但别拖`
              : ageDays <= 30 ? `发布 ${ageDays} 天，烟花型已过窗口，长尾题材才值得跟`
                : `发布 ${ageDays} 天，按长尾/常青题材评估，不追时效`,
        age_days: ageDays,
      };
    })
    .sort((a, b) => (b.relative_multiple ?? 0) - (a.relative_multiple ?? 0))
    .slice(0, 3);
  const authorDynamics = [...byAuthor.entries()].map(([author, list]) => {
    const dates = list.map((x) => x.updated_at).filter(Boolean).sort() as string[];
    const latest = dates[dates.length - 1] ?? null;
    const recent7 = list.filter((x) => x.updated_at
      && now.getTime() - Date.parse(x.updated_at) <= 7 * 86400_000).length;
    const idleDays = latest
      ? Math.max(0, Math.round((now.getTime() - Date.parse(latest)) / 86400_000)) : null;
    return { author, work_count: list.length, recent_7d_count: recent7, idle_days: idleDays,
      note: recent7 >= 3 ? '近 7 天连发，疑似在测方向，值得盯'
        : idleDays !== null && idleDays >= 14 ? `已 ${idleDays} 天没新作，空位可占`
          : '节奏正常' };
  }).filter((d) => d.note !== '节奏正常').slice(0, 5);

  /* ---- 变现意图 ---- */
  const decisionTopics = [mainTopic, ...backups].filter(Boolean) as DecisionTopic[];
  const intentMix = (Object.keys(INTENT_LABEL) as MonetizationIntent[]).map((k) => ({
    intent: k, label: INTENT_LABEL[k],
    count: decisionTopics.filter((t) => t.monetization_intent === k).length,
  }));
  const classMap = new Map<string, { n: number; likes: number[] }>();
  for (const it of [...published, ...input.items.filter((i) => i.source_kind === 'library')]) {
    const key = formLabel(it.form);
    const g = classMap.get(key) ?? { n: 0, likes: [] };
    g.n++;
    if (it.metrics?.likes != null) g.likes.push(it.metrics.likes);
    classMap.set(key, g);
  }
  const monetization = {
    attribution_status: 'not_connected',
    attribution_note: '真归因（咨询/成交/私域添加）未接通：下面只有选题意图标注与流量侧，不假装知道哪条赚钱',
    intent_mix: intentMix,
    mix_gap: intentMix.find((m) => m.intent === 'conversion')?.count === 0
      ? '本周推荐缺一条直接转化内容：排期时补一条带承接（咨询/产品/私域）的内容'
      : '引流/立专业/转化配比齐全，按节奏发即可',
    content_classes: [...classMap.entries()].map(([label, g]) => ({
      content_class: label, item_count: g.n,
      traffic_median_likes: g.likes.length ? median(g.likes) : null,
      intent_note: label === '富文本长文' ? '偏立专业/搜索长尾'
        : label === '短视频' ? '偏引流' : '偏收藏/搜索长尾',
      attribution: null,
    })),
  };

  /* ---- 对账与库存 ---- */
  const prev = input.previous_topics ?? [];
  const reconciliation = {
    previous_recommended: prev.length,
    joined_library: prev.filter((t) => t.status === 'joined_library').length,
    published: prev.filter((t) => t.published).length,
    rows: prev.slice(0, 5).map((t) => ({
      title: t.title, status: t.status, published: t.published,
      predicted_likes: t.predicted_likes, actual_likes: t.actual_likes,
      note: !t.published ? '还没发，对账等发布回流'
        : t.actual_likes === null ? '已发但实际指标未回流，不假零'
          : `预测 ${t.predicted_likes ?? '无'} vs 实际点赞 ${t.actual_likes}`,
    })),
    note: prev.length ? '信任来自对账：上轮推荐发了没、表现如何，逐条列明'
      : '还没有上轮推荐可对账；从今天这条开始记账',
  };
  const inv = input.inventory ?? { library_count: null, ready_count: null, published_count: null };
  const inventory = {
    ready_count: inv.ready_count,
    material_count: inv.library_count,
    published_count: inv.published_count,
    inventory_days: inv.ready_count,
    warning: inv.ready_count === null
      ? '库存数据不在本轮授权范围，断更预警未知，不编造天数'
      : inv.ready_count === 0
        ? (inv.library_count ? '断更预警：有素材但没有已排期可发库存，今天先把主推推进流水线' : '断更预警：可发库存为 0，今天必须立项一条')
        : inv.ready_count <= 2 ? `库存偏紧：可发 ${inv.ready_count} 条（按日更约 ${inv.ready_count} 天），本周补深度`
          : `可发库存 ${inv.ready_count} 条（按日更约 ${inv.ready_count} 天），节奏健康`,
    basis: '可发库存=已加入素材库的推荐选题中尚未发布的；素材数=授权范围内素材库条目',
  };

  return {
    headline: mainTopic
      ? `今天发这条：「${mainTopic.title}」——${mainTopic.why_fire}`
      : '今天先不硬凑选题：授权范围内依据不足，补范围或资料后再生成简报。',
    main_topic: mainTopic,
    backup_topics: backups,
    avoid_list: avoidList,
    account_diagnosis: accountDiagnosis,
    benchmark_reuse: { items: reuseItems, author_dynamics: authorDynamics,
      note: benchmark.length ? '相对倍数优先：低粉爆款比大号绝对数更有参考价值'
        : '对标监控未纳入本轮范围或暂无作品，复用评估缺项明示' },
    monetization,
    reconciliation,
    inventory,
    style_deviations: input.style_deviations ?? [],
  };
}

/** 范围树父级计数：只算已连接可选叶，未连接/镜像叶不计入；无可计叶 null 不假零。 */
export function scopeParentCount(children: ScopeNode[]): { item_count: number | null; count_note: string | null } {
  const leaves = collectLeaves(children);
  const countable = leaves.filter(
    (l) => !l.is_disabled && l.item_count !== null && l.counts_toward_total !== false);
  const hasUnknown = leaves.some((l) => !l.is_disabled && l.item_count === null);
  const hasMirror = leaves.some(
    (l) => !l.is_disabled && l.item_count !== null && l.counts_toward_total === false);
  return {
    item_count: countable.length
      ? countable.reduce((n, c) => n + (c.item_count ?? 0), 0)
      : hasMirror ? 0 : null,
    count_note: hasUnknown && countable.length ? '含条数未知项，未计入'
      : hasMirror ? '含同批镜像叶，不重复计入' : null,
  };
}

/* ---------------- 范围树校验 ---------------- */

export interface ScopeNode {
  node_id: string;
  node_level: 'source' | 'group' | 'content_type';
  display_name: string;
  item_count: number | null;      // 缺失 null 不假零
  updated_at: string | null;
  is_sensitive: boolean;
  is_disabled: boolean;
  disabled_reason: string | null;
  /** 与另一叶同一批数据（如作品/指标、素材/采纳记录）：展示条数但不重复计入父级与已选总数 */
  counts_toward_total?: boolean;
  count_note?: string | null;
  children: ScopeNode[];
}

export function collectLeaves(nodes: ScopeNode[]): ScopeNode[] {
  return nodes.flatMap((n) => (n.children.length ? collectLeaves(n.children) : [n]));
}

/** 超范围整单拒绝：未知/已禁用叶 id 任一出现即整单失败，不静默裁剪。 */
export function validateSelectedLeaves(tree: ScopeNode[], selected: string[]) {
  const leaves = new Map(collectLeaves(tree).map((l) => [l.node_id, l]));
  const unknown: string[] = [];
  const disabled: string[] = [];
  const sensitive: string[] = [];
  const ok: string[] = [];
  for (const id of [...new Set(selected.map(String))]) {
    const leaf = leaves.get(id);
    if (!leaf) unknown.push(id);
    else if (leaf.is_disabled) disabled.push(id);
    else {
      ok.push(id);
      if (leaf.is_sensitive) sensitive.push(id);
    }
  }
  return { ok, unknown, disabled, sensitive, valid: !unknown.length && !disabled.length };
}

export const SENSITIVE_RE = /(私密|日记|密码|财务|客户|合同|身份证|private|diary|secret|password|finance)/i;
export const isSensitiveName = (name: string) => SENSITIVE_RE.test(String(name ?? ''));

/* ---------------- 计费报价（后端重算，前端报价不作依据） ---------------- */

export type AnalysisMode = 'basic' | 'deep' | 'weekly';
export type PriceChannel = 'free' | 'points' | 'member';

export interface AnalysisQuote {
  mode: AnalysisMode;
  credits: number;
  channel: PriceChannel;
  channel_label: string;          // 免费 / 积分 / 会员，统一筛选展示口径
  reason: string;
  cap_credits: number;
  free_remaining: number | null;
  is_member: boolean;
}

export const MONTHLY_FREE_BASIC = 4;
export const SINGLE_CHARGE_CAP = 50;

export function quoteAnalysis(input: {
  mode: AnalysisMode;
  item_count: number;
  is_member: boolean;
  is_first: boolean;
  monthly_free_used: number;
}): AnalysisQuote {
  const items = Math.max(0, Math.floor(input.item_count));
  const freeRemaining = Math.max(0, MONTHLY_FREE_BASIC - input.monthly_free_used);
  const base = {
    mode: input.mode, cap_credits: SINGLE_CHARGE_CAP,
    free_remaining: freeRemaining, is_member: input.is_member,
  };
  if (input.mode === 'basic') {
    if (input.is_first) {
      return { ...base, credits: 0, channel: 'free', channel_label: '免费', reason: '首次分析免费' };
    }
    if (freeRemaining > 0) {
      return {
        ...base, credits: 0, channel: 'free', channel_label: '免费',
        reason: `每月基础分析免费 ${MONTHLY_FREE_BASIC} 次，本月还剩 ${freeRemaining} 次`,
      };
    }
    const credits = Math.min(20, Math.max(4, Math.ceil(items / 25)));
    return {
      ...base, credits, channel: 'points', channel_label: '积分',
      reason: `本月免费次数已用完，按数据量 ${items} 条后端重算，封顶 20 积分`,
    };
  }
  // 深度 / 定时周报：会员包含，非会员积分双通道
  if (input.is_member) {
    return {
      ...base, credits: 0, channel: 'member', channel_label: '会员',
      reason: input.mode === 'weekly' ? '定时周报会员包含' : '深度蒸馏会员包含',
    };
  }
  const credits = input.mode === 'weekly'
    ? Math.min(30, Math.max(8, Math.ceil(items / 15)))
    : Math.min(SINGLE_CHARGE_CAP, Math.max(12, Math.ceil(items / 10)));
  return {
    ...base, credits, channel: 'points', channel_label: '积分',
    reason: `${input.mode === 'weekly' ? '定时周报' : '深度蒸馏'}按数据量 ${items} 条后端重算，封顶 ${input.mode === 'weekly' ? 30 : SINGLE_CHARGE_CAP} 积分；开通会员可包含`,
  };
}

/** 统一价格标识（免费/积分/会员），列表筛选与页面展示共用 */
export const PRICE_CHANNELS: Array<{ key: PriceChannel; label: string }> = [
  { key: 'free', label: '免费' },
  { key: 'points', label: '积分' },
  { key: 'member', label: '会员' },
];

/* ---------------- 定时周报判定 ---------------- */

/** 下一次周报时间（本地时区口径：day 1=周一..7=周日，time HH:MM） */
export function nextWeeklyRun(day: number, time: string, from = new Date()): Date {
  const [hh, mm] = String(time || '08:00').split(':').map((v) => Math.max(0, Math.min(59, Number(v) || 0)));
  const target = Math.max(1, Math.min(7, Math.floor(day) || 1));
  const d = new Date(from);
  d.setHours(hh, mm, 0, 0);
  const curDay = ((from.getDay() + 6) % 7) + 1; // 周一=1
  let add = (target - curDay + 7) % 7;
  if (add === 0 && d.getTime() <= from.getTime()) add = 7;
  d.setDate(d.getDate() + add);
  return d;
}

export function inQuietHours(now: Date, quietStart: string, quietEnd: string): boolean {
  const toMin = (t: string) => {
    const [h, m] = String(t || '').split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const cur = now.getHours() * 60 + now.getMinutes();
  const s = toMin(quietStart);
  const e = toMin(quietEnd);
  if (s === e) return false;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

/** 增量内容哈希：条目集合哈希不变则定时轮跳过 0 成本 */
export function itemsContentHash(items: Array<{ item_key: string; title: string; body: string }>): string {
  const parts = items.map((i) => `${i.item_key}:${sha256(`${i.title}\n${i.body}`).slice(0, 12)}`).sort();
  return sha256(parts.join('|'));
}

/* ---------------- 导出 ---------------- */

export function exportProfileMarkdown(input: {
  profile: Array<{ category: string; content: string; confidence_level: string; status: string; evidence: Evidence[]; updated_at: string | null }>;
  brief?: { conclusion: string; topics: BriefTopic[]; created_at: string } | null;
  exported_at: string;
}): string {
  const lines: string[] = [
    '# 我的画像（元弈梦媒导出）',
    '',
    `> 导出时间：${input.exported_at} · 来源：用户授权分析工作流 · 每条附出处，带来源水印防冒充`,
    '',
  ];
  for (const cat of PROFILE_CATEGORIES) {
    const rows = input.profile.filter((p) => p.category === cat.key);
    if (!rows.length) continue;
    lines.push(`## ${cat.label}`, '');
    for (const r of rows) {
      lines.push(`- ${r.content}（${r.confidence_level === 'high' ? '高置信' : r.confidence_level === 'medium' ? '中置信' : '低置信'}${r.status === 'pending' ? ' · 待确认' : ''}）`);
      for (const e of r.evidence) lines.push(`  - 出处：${e.source_label}《${e.title}》${e.excerpt ? `「${e.excerpt}」` : ''}`);
    }
    lines.push('');
  }
  if (input.brief) {
    lines.push('## 今日作战简报', '', input.brief.conclusion, '');
    input.brief.topics.forEach((t, i) => {
      lines.push(`${i + 1}. **${t.title}**（${t.form_label}）— ${t.reason}`);
    });
    lines.push('');
  }
  return lines.join('\n');
}
