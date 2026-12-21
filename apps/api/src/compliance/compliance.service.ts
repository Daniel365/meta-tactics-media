import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { StorageService } from '../storage/storage.service';
import { ContentRepository } from '../content/content.repository';
import {
  BUILTIN_RULES,
  COMPLIANCE_PLATFORMS,
  ComplianceHit,
  ComplianceLevel,
  ComplianceReport,
  ComplianceRule,
  PLATFORM_LABEL,
  dedupeRules,
  rulesForPlatform,
} from './compliance.rules';
import { NormalizedText, gapPattern, normalize, toOriginalSpan } from './compliance.normalize';

/**
 * 多模式词表匹配：Trie + 失败指针（Aho-Corasick 的简化实现，只做「找出所有出现位置」，
 * 不需要输出转移）。一次扫描过完整篇正文，复杂度 O(文本长度 + 命中数)，
 * 比逐词 indexOf 快一到两个数量级 —— 词表上千条时差别很明显。
 */
interface TrieNode {
  next: Map<string, TrieNode>;
  fail?: TrieNode;
  /** 落到本节点结束的词条 */
  out: Array<{ word: string; ruleId: string }>;
}

function buildTrie(words: Array<{ word: string; ruleId: string }>): TrieNode {
  const root: TrieNode = { next: new Map(), out: [] };
  for (const w of words) {
    if (!w.word) continue;
    let node = root;
    for (const ch of w.word) {
      let nx = node.next.get(ch);
      if (!nx) {
        nx = { next: new Map(), out: [] };
        node.next.set(ch, nx);
      }
      node = nx;
    }
    node.out.push(w);
  }

  // BFS 建失败指针。root 的 fail 指向自己，循环条件必须排除 root，否则会自旋。
  root.fail = root;
  const queue: TrieNode[] = [];
  for (const child of root.next.values()) {
    child.fail = root;
    queue.push(child);
  }
  while (queue.length) {
    const cur = queue.shift()!;
    for (const [ch, child] of cur.next) {
      let f = cur.fail ?? root;
      while (f !== root && !f.next.has(ch)) f = f.fail ?? root;
      const cand = f.next.get(ch);
      child.fail = cand && cand !== child ? cand : root;
      if (child.fail.out.length) child.out = child.out.concat(child.fail.out);
      queue.push(child);
    }
  }
  return root;
}

interface TrieBundle {
  root: TrieNode;
  byKey: Map<string, { ruleId: string; rule: ComplianceRule }>;
  /** 词条里含中文的那些，用于抗干扰二次匹配（纯英文/数字词不参与，避免误伤） */
  looseWords: Array<{ word: string; ruleId: string; rule: ComplianceRule }>;
}

@Injectable()
export class ComplianceService {
  private readonly logger = new Logger(ComplianceService.name);

  /**
   * 实例级 Trie 缓存。
   * 为什么必须有：check() 要跑 1 次全平台 + 7 次分平台汇总，建树在 match() 里的话
   * 每次请求白建 8 棵树。561 词时是 4.8ms/请求，扩到 6 万词直接 2.7s —— 不可用。
   * key 用规则指纹，运营改自定义规则时自然失效。
   */
  private readonly trieCache = new Map<string, TrieBundle>();

  constructor(
    private readonly db: StorageService,
    private readonly content: ContentRepository,
  ) {}

  /**
   * 内置规则（后台覆盖生效）+ 运营自定义规则（DB 里 enabled=1 的行）。
   * 内置覆盖表 compliance_builtin_overrides 由后台合规规则库维护：
   * enabled=0 停用该内置规则，level 非空覆盖命中动作。表不存在（老库/未开过后台）按无覆盖。
   */
  rules(workspaceId?: string): ComplianceRule[] {
    const custom = this.customRules(workspaceId);
    let builtin: ComplianceRule[] = BUILTIN_RULES;
    try {
      const overrides = new Map(
        this.db
          .all<any>('SELECT * FROM compliance_builtin_overrides')
          .map((r) => [r.rule_id, r]),
      );
      if (overrides.size) {
        builtin = BUILTIN_RULES.filter((r) => overrides.get(r.id)?.enabled !== 0).map((r) => {
          const level = overrides.get(r.id)?.level;
          return level && ['block', 'warn', 'info'].includes(level)
            ? { ...r, level: level as ComplianceLevel }
            : r;
        });
      }
    } catch {
      /* 覆盖表未建：内置规则原样生效 */
    }
    return [...builtin, ...custom];
  }

  private customRules(workspaceId?: string): ComplianceRule[] {
    try {
      const rows = this.db.all<any>(
        `SELECT * FROM compliance_rules WHERE enabled=1 AND (workspace_id IS NULL OR workspace_id='' OR workspace_id=?)`,
        workspaceId ?? '',
      );
      return rows.map((r) => ({
        id: r.id,
        category: r.category ?? 'custom',
        // 后台维护的规则带 label（中文名）；历史行无 label 列值时回退 category
        label: r.label || r.category || '自定义规则',
        level: (r.action ?? r.level ?? 'warn') as ComplianceLevel,
        words: r.is_regex
          ? undefined
          : String(r.pattern ?? '')
              .split(/[,，\n]/)
              .map((s: string) => s.trim())
              .filter(Boolean),
        regex: r.is_regex ? String(r.pattern ?? '') : undefined,
        flags: r.flags ?? 'g',
        suggestion: r.suggestion ?? '',
        platforms: r.platforms ? String(r.platforms).split(',').filter(Boolean) : [],
      }));
    } catch {
      return [];
    }
  }

  /**
   * 检测入口。
   * @param text 待检测正文
   * @param opts.platforms 目标平台（空 = 不区分平台，按最严格算）
   * @param opts.contentId 关联稿件，命中记录落库便于复盘
   */
  check(
    workspaceId: string,
    text: string,
    opts: { platforms?: string[]; contentId?: string; persist?: boolean } = {},
  ): ComplianceReport {
    const body = String(text ?? '');
    const platforms = (opts.platforms?.length ? opts.platforms : []).filter((p) =>
      (COMPLIANCE_PLATFORMS as readonly string[]).includes(p),
    );
    const allRules = this.rules(workspaceId);
    // 多平台时取并集：任一平台拦下的都要报出来
    const effective = platforms.length
      ? dedupeRules(platforms.flatMap((p) => rulesForPlatform(allRules, p)))
      : allRules;

    // 归一化只做一次，8 次匹配共用（map 用于把命中位置还原回原文）
    const norm = normalize(body);

    const hits = this.match(norm, effective, body);
    const summary = {
      block: hits.filter((h) => h.level === 'block').length,
      warn: hits.filter((h) => h.level === 'warn').length,
      info: hits.filter((h) => h.level === 'info').length,
      total: hits.length,
    };

    const platformList = platforms.length ? platforms : [...COMPLIANCE_PLATFORMS];
    const byPlatform = platformList.map((p) => {
      const perPlatform = this.match(norm, rulesForPlatform(allRules, p), body);
      return {
        platform: p,
        label: PLATFORM_LABEL[p] ?? p,
        block: perPlatform.filter((h) => h.level === 'block').length,
        warn: perPlatform.filter((h) => h.level === 'warn').length,
        info: perPlatform.filter((h) => h.level === 'info').length,
      };
    });

    const verdict: ComplianceReport['verdict'] = summary.block ? 'blocked' : summary.warn ? 'review' : 'pass';

    const report: ComplianceReport = {
      textLength: body.length,
      hits,
      summary,
      byPlatform,
      verdict,
    };

    if (opts.persist !== false && body.length) {
      try {
        this.db.run(
          'INSERT INTO compliance_checks (id,workspace_id,content_id,text_len,hit_count,block_count,warn_count,platforms,result,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
          `cc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          workspaceId,
          opts.contentId ?? null,
          body.length,
          summary.total,
          summary.block,
          summary.warn,
          platforms.join(','),
          // top 只留前 30 条给 UI 复盘；分类统计必须按全量算，
          // 否则一篇 200 个命中的稿子只会被算进前 30 个的分类，运营看分布是偏的。
          JSON.stringify({ verdict, summary, cats: this.countByCategory(hits), top: hits.slice(0, 30) }),
          new Date().toISOString(),
        );
      } catch (e) {
        this.logger.warn(`检测记录落库失败：${(e as Error).message}`);
      }
    }

    return report;
  }

  /** 规则集指纹：id + 词数 + 等级 + 正则，任一项变化就重建树 */
  /**
   * 词库指纹：只要词内容变了就必须换缓存键。
   * 旧实现只用「词数 + 正则长度」，把「苹果」改成「菠萝」词数不变 → 命中旧 Trie，
   * 一直拦苹果、放过菠萝，直到进程重启。改词这种事在运营后台是日常操作，不能靠重启。
   */
  private fingerprint(rules: ComplianceRule[]): string {
    return rules
      .map(
        (r) =>
          `${r.id}:${r.level}:${createHash('sha1')
            .update(JSON.stringify([r.words ?? [], r.regex ?? '', r.context ?? '']))
            .digest('hex')
            .slice(0, 12)}`,
      )
      .join('|');
  }

  private getTrie(rules: ComplianceRule[]): TrieBundle {
    const key = this.fingerprint(rules);
    const cached = this.trieCache.get(key);
    if (cached) return cached;

    const entries: Array<{ word: string; ruleId: string; rule: ComplianceRule }> = [];
    for (const r of rules) {
      for (const w of r.words ?? []) {
        if (w) entries.push({ word: w, ruleId: r.id, rule: r });
      }
    }
    const byKey = new Map<string, { ruleId: string; rule: ComplianceRule }>();
    for (const e of entries) byKey.set(`${e.ruleId}\u0000${e.word}`, { ruleId: e.ruleId, rule: e.rule });
    const bundle: TrieBundle = {
      root: buildTrie(entries.map((e) => ({ word: e.word, ruleId: e.ruleId }))),
      byKey,
      looseWords: entries.filter((e) => /[\u4e00-\u9fa5]/.test(e.word)),
    };

    if (this.trieCache.size > 32) this.trieCache.clear(); // 简单上界，运营改词不会无限增长
    this.trieCache.set(key, bundle);
    return bundle;
  }

  /**
   * 单次扫描：词表走 Trie，形态规则走正则，最后用抗干扰正则兜住「最1好」这类变体。
   * 入参是归一化后的文本，输出的 index/length 已映射回原文坐标。
   */
  /**
   * 引用语境降级：口播稿里「有商家宣传『保证有效』，其实这违反广告法」是常见句式，
   * 引号内引用他人违规表述不该按自己违规拦。规则很保守：
   * 命中必须整段落在中文/英文引号内，且引号外 40 字内出现「宣传/声称/所谓/号称/宣称/吹/广告法/违规/不信/别信/别学」这类提示词。
   * 商家自己写「保证有效」不会加引号，所以不会误降。
   */
  private isQuotedCitation(original: string, start: number, end: number): boolean {
    const before = original.slice(Math.max(0, start - 40), start);
    const after = original.slice(end, Math.min(original.length, end + 40));
    const quoted = /[「『“"'][^「』」“”"']{0,60}$/.test(before) && /^[^「』」“”"']{0,60}[」』”"']/.test(after);
    if (!quoted) return false;
    const ctx = `${before}${after}`;
    return /(宣传|声称|所谓|号称|宣称|吹|广告法|违规|违法|不信|别信|别学|辟谣|打假|套路|话术)/.test(ctx);
  }

  /**
   * 法条 / 规范列举语境：稿件在讲「广告法禁止使用国家级、最高级、最佳等用语」时，
   * 这些词是被引用的禁止清单，不是作者自己在用。
   * 判据：命中项前后 60 字内有法规/禁止类词，且命中项处于「、」「，」分隔的并列列举中。
   */
  private isNormativeCitation(original: string, hits: ComplianceHit[], idx: number): boolean {
    const h = hits[idx];
    const win = original.slice(Math.max(0, h.index - 60), Math.min(original.length, h.index + h.length + 60));
    if (!/(广告法|法条|法律|法规|条例|规章|规定|不得|禁止|违法|违规|查处|处罚|用语)/.test(win)) return false;
    // 列举项判据：命中项左或右 4 字内出现顿号/斜杠分隔，或右侧 8 字内出现「等」收尾。
    // 不看相邻命中项的间隔 —— 「最高级、最佳」里「最高」是「最高级」的子串，
    // 用命中项间隔会把「级、」当成非分隔符而漏判。
    const left = original.slice(Math.max(0, h.index - 4), h.index);
    const right = original.slice(h.index + h.length, Math.min(original.length, h.index + h.length + 8));
    return /[、／/]/.test(left) || /[、／/]/.test(right) || /^[^。！？\n]{0,6}等/.test(right);
  }

  private match(norm: NormalizedText, rules: ComplianceRule[], original: string): ComplianceHit[] {
    const hits: ComplianceHit[] = [];
    const text = norm.text;
    if (!text) return hits;

    const { root, byKey, looseWords } = this.getTrie(rules);
    const push = (rule: ComplianceRule, start: number, end: number, raw: string) => {
      const [s, e] = toOriginalSpan(norm.map, start, end);
      hits.push({
        ruleId: rule.id,
        category: rule.category,
        label: rule.label,
        level: rule.level,
        word: raw,
        index: s,
        length: Math.max(1, e - s),
        suggestion: rule.suggestion,
        platforms: rule.platforms ?? [],
      });
    };

    /* ---- L1：Aho-Corasick 精确词表 ---- */
    if (byKey.size) {
      let node = root;
      // 记录每个词已命中的区间，L1.5 只跳过「和精确命中重叠」的变体。
      // 旧实现用 hitWords 整体跳过 —— 同篇里既有「最好」又有「最1好」时，
      // 变体那一处不会被高亮，用户以为只剩一个地方要改。
      const exactSpans = new Map<string, Array<[number, number]>>();
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        while (node !== root && !node.next.has(ch)) node = node.fail ?? root;
        node = node.next.get(ch) ?? root;
        if (!node.out.length) continue;
        for (const o of node.out) {
          const meta = byKey.get(`${o.ruleId}\u0000${o.word}`);
          if (!meta) continue;
          const start = i - o.word.length + 1;
          const key = `${o.ruleId}\u0000${o.word}`;
          const arr = exactSpans.get(key) ?? [];
          arr.push([start, i + 1]);
          exactSpans.set(key, arr);
          push(meta.rule, start, i + 1, o.word);
        }
      }

      /* ---- L1.5：抗干扰二次匹配（词内插了数字/字母，归一化抹不掉的） ---- */
      for (const e of looseWords) {
        const k = `${e.ruleId}\u0000${e.word}`;
        const spans = exactSpans.get(k);
        // 首字都没出现就不用试了，这一层只为兜住少数变体，不该拖慢主路径
        if (!text.includes(e.word[0])) continue;
        const re = gapPattern(e.word, 2);
        if (!re) continue;
        let m: RegExpExecArray | null;
        let guard = 0;
        while ((m = re.exec(text)) !== null && guard < 20) {
          guard += 1;
          if (!m[0]) {
            re.lastIndex += 1;
            continue;
          }
          // 与精确命中重叠的跳过（同一处不重复报），不重叠的照报
          const ov = spans?.some(([a, b]) => m!.index < b && m!.index + m![0].length > a);
          if (ov) continue;
          push(e.rule, m.index, m.index + m[0].length, m[0]);
        }
      }
    }

    /* ---- L2：形态规则 ---- */
    for (const r of rules) {
      if (!r.regex) continue;
      let re: RegExp;
      try {
        re = new RegExp(r.regex, r.flags?.includes('g') ? r.flags : `${r.flags ?? ''}g`);
      } catch {
        this.logger.warn(`规则 ${r.id} 正则非法，已跳过`);
        continue;
      }
      let m: RegExpExecArray | null;
      let guard = 0;
      while ((m = re.exec(text)) !== null && guard < 200) {
        guard += 1;
        if (!m[0]) {
          re.lastIndex += 1;
          continue;
        }
        push(r, m.index, m.index + m[0].length, m[0]);
      }
    }

    // 去重：先按「位置+长度」合并，再按起点合并。
    // 第二道是必要的 —— 「微 信 号 abc123」会同时命中「微信号abc123」和「微信号」，
    // 起点相同、长度不同，只按位置+长度去重会两条都留下，UI 上看着像重复报。
    const order: Record<ComplianceLevel, number> = { block: 3, warn: 2, info: 1 };
    const best = new Map<string, ComplianceHit>();
    for (const h of hits) {
      const k = `${h.index}:${h.length}`;
      const cur = best.get(k);
      if (!cur || order[h.level] > order[cur.level]) best.set(k, h);
    }
    const byStart = new Map<number, ComplianceHit>();
    for (const h of best.values()) {
      const cur = byStart.get(h.index);
      if (!cur) {
        byStart.set(h.index, h);
        continue;
      }
      const better = order[h.level] > order[cur.level] || (order[h.level] === order[cur.level] && h.length > cur.length);
      if (better) byStart.set(h.index, h);
    }
    const result = Array.from(byStart.values()).sort((a, b) => a.index - b.index || b.length - a.length);

    // 语境限定：命中词本身多义（冠军/抗生素/挖矿/晒娃…），要看周围有没有商业信号。
    // 判据是 rule.context —— 前后 30 字内出现「这款/本店/下单/效果」这类词才算违规，
    // 否则降 info：仍然列出来给人看，但不进「必拦」，不卡定稿。
    const byRuleId = new Map<string, ComplianceRule>();
    for (const r of rules) byRuleId.set(r.id, r);
    for (const h of result) {
      const rule = byRuleId.get(h.ruleId);
      if (!rule?.context) continue;
      const ctx = original.slice(Math.max(0, h.index - 30), Math.min(original.length, h.index + h.length + 30));
      let re: RegExp;
      try {
        re = new RegExp(rule.context);
      } catch {
        continue;
      }
      if (re.test(ctx)) continue;
      h.level = 'info';
      h.suggestion = `「${h.word}」本身是中性词，只有出现在推销语境里才算违规。这里没检测到商品/购买指向，先标为提示。原建议：${h.suggestion}`;
    }

    // 引用 / 法条列举语境：不是作者自己在承诺，block 降为 warn（仍提示，但不卡定稿）
    for (let i = 0; i < result.length; i += 1) {
      const h = result[i];
      if (h.level !== 'block') continue;
      if (this.isQuotedCitation(original, h.index, h.index + h.length)) {
        // 引号内 + 明确批评/打假词 → 作者立场是反对，降到 info 只做标注；
        // 引号内 + 中性转述词（宣传/声称）→ 保持 warn，提醒别把别人的话当成自己的。
        const ctx = original.slice(Math.max(0, h.index - 40), Math.min(original.length, h.index + h.length + 40));
        const critical = /(违反|违法|违规|不信|别信|别学|辟谣|打假|套路|话术|处罚|查处)/.test(ctx);
        h.level = critical ? 'info' : 'warn';
        h.suggestion = critical
          ? `这是你在批评/辟谣他人表述，已降为仅标注。原建议：${h.suggestion}`
          : `这是引用他人的表述，不是你自己在承诺。确认是「批评/科普」语境可保留，否则改成转述。原建议：${h.suggestion}`;
      } else if (this.isNormativeCitation(original, result, i)) {
        h.level = 'warn';
        h.suggestion = `这是法条/规范里的禁止用语清单，你在转述规定而不是自己使用。确认是「普法/科普」语境可保留。原建议：${h.suggestion}`;
      }
    }
    return result;
  }

  /** 对已保存稿件检测：正文从 content_threads 读，找不到再退回调用方传入的 text */
  checkContent(workspaceId: string, contentId: string, platforms: string[] = [], fallbackText = '') {
    let text = fallbackText;
    const row = this.content.getContent(workspaceId, contentId);
    if (row?.body) text = String(row.body);
    return this.check(workspaceId, text, { platforms, contentId });
  }

  /**
   * @deprecated 规则维护已迁后台（AdminBoundaryService，AdminGuard+RBAC+审计），
   * 前台控制器不再暴露写接口。保留方法仅防未知内部调用方，勿再挂路由。
   * 运营追加自定义规则：words 用逗号/换行分隔，is_regex=true 时 pattern 当正则
   */
  addCustomRule(workspaceId: string, body: any) {
    const pattern = String(body?.pattern ?? '').trim();
    if (!pattern) return { ok: false, message: 'pattern 不能为空' };
    const id = `custom-${workspaceId.slice(0, 6)}-${Date.now().toString(36)}`;
    const isRegex = body?.is_regex ? 1 : 0;
    if (isRegex) {
      try {
        new RegExp(pattern, String(body?.flags ?? 'g'));
      } catch {
        return { ok: false, message: '正则语法有误' };
      }
    }
    this.db.run(
      'INSERT INTO compliance_rules (id,workspace_id,category,level,pattern,is_regex,flags,suggestion,platforms,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)',
      id,
      workspaceId,
      String(body?.category ?? '自定义'),
      String(body?.level ?? 'warn'),
      pattern,
      isRegex,
      String(body?.flags ?? 'g'),
      String(body?.suggestion ?? ''),
      Array.isArray(body?.platforms) ? body.platforms.join(',') : String(body?.platforms ?? ''),
      new Date().toISOString(),
    );
    return { ok: true, id };
  }

  removeCustomRule(workspaceId: string, ruleId: string) {
    this.db.run('DELETE FROM compliance_rules WHERE id=? AND workspace_id=?', ruleId, workspaceId);
    return { ok: true };
  }

  /** 统计：按分类看历史命中分布，给运营看词库是否需要补 */
  private countByCategory(hits: ComplianceHit[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const h of hits) out[h.category] = (out[h.category] ?? 0) + 1;
    return out;
  }

  stats(workspaceId: string) {
    const rows = this.db.all<any>(
      'SELECT * FROM compliance_checks WHERE workspace_id=? ORDER BY created_at DESC LIMIT 200',
      workspaceId,
    );
    const rules = this.rules(workspaceId);
    const byLevel = { block: 0, warn: 0, info: 0 };
    const byCategory = new Map<string, number>();
    for (const r of rows) {
      let parsed: any = null;
      try {
        parsed = JSON.parse(r.result ?? '{}');
      } catch {
        continue;
      }
      // 新记录有全量分类统计；老记录没有 cats，退回按 top 近似
      if (parsed.cats && typeof parsed.cats === 'object') {
        for (const [cat, n] of Object.entries(parsed.cats)) {
          byCategory.set(cat, (byCategory.get(cat) ?? 0) + Number(n ?? 0));
        }
      } else {
        for (const h of parsed.top ?? []) {
          byCategory.set(h.category, (byCategory.get(h.category) ?? 0) + 1);
        }
      }
      for (const h of parsed.top ?? []) {
        if (h.level in byLevel) byLevel[h.level as ComplianceLevel] += 1;
      }
    }
    return {
      checks: rows.length,
      wordCount: rules.reduce((n, r) => n + (r.words?.length ?? 0), 0),
      ruleCount: rules.length,
      byLevel,
      byCategory: Array.from(byCategory.entries())
        .map(([category, count]) => ({ category, count }))
        .sort((a, b) => b.count - a.count),
    };
  }
}
