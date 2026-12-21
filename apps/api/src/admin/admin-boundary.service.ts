import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import {
  BUILTIN_RULES,
  CATEGORY_LABEL,
  COMPLIANCE_PLATFORMS,
  PLATFORM_LABEL,
  type ComplianceLevel,
} from '../compliance/compliance.rules';

/**
 * 边界项 B 组后台服务：合规规则库 + 帮助手册内容。
 *
 * 合规：检测逻辑（ComplianceService）已合并「内置 BUILTIN_RULES + compliance_rules 表
 * enabled 行」，本服务只做后台维护面，不复制检测逻辑：
 * - 自定义规则直接 CRUD compliance_rules（workspace_id 为空 = 全局，检测即时生效，
 *   Trie 缓存按规则指纹失效，无需重启）；
 * - 内置规则随代码走，后台可启停 / 改命中动作，覆盖存 compliance_builtin_overrides，
 *   ComplianceService.rules() 读取覆盖（停用则不参与检测，level 覆盖命中动作）；
 *   改内置词表本身走「复制为自定义 + 停用内置」。
 * - 命中动作 = level：block 必拦 / warn 建议改 / info 仅标注（action 列与 level 同步存，
 *   供后台筛选与审计，检测以 level 为准）。
 *
 * 帮助：与公告同一模式（DB 表 + enabled 启停 + 前台只读接口），表 help_contents。
 * kind=article 为手册章节（slug 作锚点，正文按行拆条目），kind=faq 为常见问题
 * （title=问题，body=答案）。前台 /workspaces/:id/help 有启用内容时读表组装，
 * 无内容回退 settings.controller 的静态 HELP。
 *
 * 惰性建表/补列（与 AdminService / DynamicConfigService 同模式），不依赖
 * storage.service SCHEMA 先行登记；SCHEMA 登记片段见 CHANGES.md（可选）。
 */
const LEVELS: ComplianceLevel[] = ['block', 'warn', 'info'];
const now = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

@Injectable()
export class AdminBoundaryService {
  private ready = false;

  constructor(private readonly db: StorageService) {}

  private ensure() {
    if (this.ready) return;
    const cols = (table: string) =>
      (this.db.all<any>(`PRAGMA table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
    // compliance_rules 已在 SCHEMA 中；老库补 label/action/updated_at
    const ruleCols = cols('compliance_rules');
    if (ruleCols.length) {
      if (!ruleCols.includes('label')) this.db.db.exec('ALTER TABLE compliance_rules ADD COLUMN label TEXT');
      if (!ruleCols.includes('action')) this.db.db.exec('ALTER TABLE compliance_rules ADD COLUMN action TEXT');
      if (!ruleCols.includes('updated_at')) this.db.db.exec('ALTER TABLE compliance_rules ADD COLUMN updated_at TEXT');
    }
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS compliance_builtin_overrides (
        rule_id TEXT PRIMARY KEY,
        enabled INTEGER DEFAULT 1,
        level TEXT,
        updated_by TEXT,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS help_contents (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'article',
        slug TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_help_contents_kind_sort ON help_contents(kind, sort_order);
    `);
    this.ready = true;
  }

  /* ================= 合规规则库 ================= */

  private presentCustom(r: any) {
    return {
      id: r.id,
      source: 'custom' as const,
      workspace_id: r.workspace_id ?? null,
      scope: r.workspace_id ? 'workspace' : 'global',
      category: r.category ?? 'custom',
      category_label: CATEGORY_LABEL[r.category] ?? r.category ?? '自定义',
      label: r.label || CATEGORY_LABEL[r.category] || r.category || '自定义规则',
      level: (r.level ?? 'warn') as ComplianceLevel,
      action: (r.action ?? r.level ?? 'warn') as ComplianceLevel,
      pattern: r.pattern ?? '',
      is_regex: !!r.is_regex,
      flags: r.flags ?? 'g',
      suggestion: r.suggestion ?? '',
      platforms: r.platforms ? String(r.platforms).split(',').filter(Boolean) : [],
      enabled: r.enabled !== 0,
      word_count: r.is_regex
        ? 0
        : String(r.pattern ?? '').split(/[,，\n]/).map((s: string) => s.trim()).filter(Boolean).length,
      created_at: r.created_at ?? null,
      updated_at: r.updated_at ?? null,
    };
  }

  private presentBuiltin(overrides: Map<string, any>) {
    return BUILTIN_RULES.map((r) => {
      const ov = overrides.get(r.id);
      const level = (ov?.level && LEVELS.includes(ov.level) ? ov.level : r.level) as ComplianceLevel;
      return {
        id: r.id,
        source: 'builtin' as const,
        workspace_id: null,
        scope: 'global',
        category: r.category,
        category_label: CATEGORY_LABEL[r.category] ?? r.category,
        label: r.label,
        level,
        action: level,
        builtin_level: r.level,
        pattern: r.regex ?? (r.words ?? []).join('、'),
        is_regex: !!r.regex,
        flags: r.flags ?? 'g',
        suggestion: r.suggestion,
        platforms: r.platforms ?? [],
        enabled: ov ? ov.enabled !== 0 : true,
        overridden: !!ov,
        word_count: r.words?.length ?? 0,
        created_at: null,
        updated_at: ov?.updated_at ?? null,
      };
    });
  }

  listComplianceRules(query: any = {}) {
    this.ensure();
    const overrides = new Map(
      this.db.all<any>('SELECT * FROM compliance_builtin_overrides').map((r) => [r.rule_id, r]),
    );
    const custom = this.db
      .all<any>('SELECT * FROM compliance_rules ORDER BY created_at DESC')
      .map((r) => this.presentCustom(r));
    let items: any[] = [...this.presentBuiltin(overrides), ...custom];

    const q = String(query.q ?? '').trim().toLowerCase();
    if (query.source) items = items.filter((i) => i.source === query.source);
    if (query.category) items = items.filter((i) => i.category === query.category);
    if (query.level) items = items.filter((i) => i.level === query.level);
    if (query.enabled === '1' || query.enabled === '0') {
      items = items.filter((i) => i.enabled === (query.enabled === '1'));
    }
    if (q) {
      items = items.filter((i) =>
        [i.id, i.label, i.category, i.category_label, i.pattern, i.suggestion]
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    }
    const total = items.length;
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.page_size ?? 20) || 20));
    const paged = items.slice((page - 1) * pageSize, page * pageSize);

    const all = [...this.presentBuiltin(overrides), ...custom];
    return {
      items: paged,
      total,
      page,
      page_size: pageSize,
      categories: Object.entries(CATEGORY_LABEL).map(([key, label]) => ({ key, label })),
      platforms: COMPLIANCE_PLATFORMS.map((p) => ({ key: p, label: PLATFORM_LABEL[p] ?? p })),
      summary: {
        builtin: BUILTIN_RULES.length,
        builtin_disabled: all.filter((i) => i.source === 'builtin' && !i.enabled).length,
        custom: custom.length,
        custom_enabled: custom.filter((i) => i.enabled).length,
        words: all.filter((i) => i.enabled).reduce((n, i) => n + i.word_count, 0),
      },
    };
  }

  private validateRule(body: any) {
    const pattern = String(body?.pattern ?? '').trim();
    if (!pattern) throw new BadRequestException('敏感词 / 正则不能为空');
    const level = String(body?.level ?? body?.action ?? 'warn') as ComplianceLevel;
    if (!LEVELS.includes(level)) throw new BadRequestException('命中动作须为 block / warn / info');
    const isRegex = body?.is_regex ? 1 : 0;
    const flags = String(body?.flags ?? 'g').trim() || 'g';
    if (isRegex) {
      try {
        new RegExp(pattern, flags);
      } catch {
        throw new BadRequestException('正则语法有误');
      }
    }
    const platforms = (Array.isArray(body?.platforms) ? body.platforms : String(body?.platforms ?? '').split(','))
      .map((p: any) => String(p).trim())
      .filter(Boolean);
    const bad = platforms.filter((p) => !(COMPLIANCE_PLATFORMS as readonly string[]).includes(p));
    if (bad.length) throw new BadRequestException(`未知平台：${bad.join('、')}`);
    const category = String(body?.category ?? 'custom').trim() || 'custom';
    return {
      category,
      label: String(body?.label ?? '').trim() || CATEGORY_LABEL[category] || category,
      level,
      pattern,
      isRegex,
      flags,
      suggestion: String(body?.suggestion ?? '').trim(),
      platforms: platforms.join(','),
      enabled: body?.enabled === false || body?.enabled === 0 ? 0 : 1,
    };
  }

  createComplianceRule(body: any = {}) {
    this.ensure();
    const v = this.validateRule(body);
    const id = uid('cr');
    // 后台新建一律全局规则（workspace_id 为空）；工作台专属规则不在后台维护
    this.db.run(
      `INSERT INTO compliance_rules (id,workspace_id,category,label,level,action,pattern,is_regex,flags,suggestion,platforms,enabled,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, null, v.category, v.label, v.level, v.level, v.pattern, v.isRegex, v.flags,
      v.suggestion, v.platforms, v.enabled, now(), now(),
    );
    return { rule: this.presentCustom(this.db.get('SELECT * FROM compliance_rules WHERE id=?', id)) };
  }

  updateComplianceRule(id: string, body: any = {}) {
    this.ensure();
    const row = this.db.get<any>('SELECT * FROM compliance_rules WHERE id=?', id);
    if (!row) throw new NotFoundException('规则不存在（内置规则请用启停 / 改命中动作，或复制为自定义后编辑）');
    const v = this.validateRule({ ...this.presentCustom(row), ...body, pattern: body?.pattern ?? row.pattern });
    this.db.run(
      `UPDATE compliance_rules SET category=?,label=?,level=?,action=?,pattern=?,is_regex=?,flags=?,suggestion=?,platforms=?,enabled=?,updated_at=? WHERE id=?`,
      v.category, v.label, v.level, v.level, v.pattern, v.isRegex, v.flags,
      v.suggestion, v.platforms, v.enabled, now(), id,
    );
    return { rule: this.presentCustom(this.db.get('SELECT * FROM compliance_rules WHERE id=?', id)) };
  }

  /** 启停：自定义改 enabled；内置写覆盖表。body {enabled} */
  setComplianceRuleEnabled(id: string, enabled: boolean, adminId: string) {
    this.ensure();
    const row = this.db.get<any>('SELECT * FROM compliance_rules WHERE id=?', id);
    if (row) {
      this.db.run('UPDATE compliance_rules SET enabled=?,updated_at=? WHERE id=?', enabled ? 1 : 0, now(), id);
      return { rule: this.presentCustom(this.db.get('SELECT * FROM compliance_rules WHERE id=?', id)) };
    }
    if (!BUILTIN_RULES.some((r) => r.id === id)) throw new NotFoundException('规则不存在');
    this.db.run(
      `INSERT INTO compliance_builtin_overrides (rule_id,enabled,level,updated_by,updated_at) VALUES (?,?,NULL,?,?)
       ON CONFLICT(rule_id) DO UPDATE SET enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      id, enabled ? 1 : 0, adminId, now(),
    );
    return { rule: this.listComplianceRules({ q: id, page_size: 100 }).items.find((i: any) => i.id === id) };
  }

  /** 内置规则改命中动作（level 覆盖）；level 传 null/空 = 恢复内置动作 */
  setBuiltinLevel(id: string, level: string | null, adminId: string) {
    this.ensure();
    if (!BUILTIN_RULES.some((r) => r.id === id)) throw new NotFoundException('内置规则不存在');
    if (level && !LEVELS.includes(level as ComplianceLevel)) {
      throw new BadRequestException('命中动作须为 block / warn / info');
    }
    this.db.run(
      `INSERT INTO compliance_builtin_overrides (rule_id,enabled,level,updated_by,updated_at) VALUES (?,1,?,?,?)
       ON CONFLICT(rule_id) DO UPDATE SET level=excluded.level,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      id, level || null, adminId, now(),
    );
    return { rule: this.listComplianceRules({ q: id, page_size: 100 }).items.find((i: any) => i.id === id) };
  }

  deleteComplianceRule(id: string) {
    this.ensure();
    const row = this.db.get<any>('SELECT * FROM compliance_rules WHERE id=?', id);
    if (!row) throw new NotFoundException('规则不存在（内置规则不能删除，可停用）');
    this.db.run('DELETE FROM compliance_rules WHERE id=?', id);
    return { ok: true, deleted: this.presentCustom(row) };
  }

  /* ================= 帮助手册内容 ================= */

  private presentHelp(r: any) {
    return {
      id: r.id,
      kind: r.kind ?? 'article',
      slug: r.slug ?? '',
      title: r.title ?? '',
      body: r.body ?? '',
      sort_order: Number(r.sort_order ?? 0),
      enabled: r.enabled !== 0,
      created_at: r.created_at ?? null,
      updated_at: r.updated_at ?? null,
    };
  }

  listHelpContents(query: any = {}) {
    this.ensure();
    let rows = this.db.all<any>('SELECT * FROM help_contents ORDER BY kind, sort_order, created_at');
    if (query.kind) rows = rows.filter((r) => r.kind === query.kind);
    const items = rows.map((r) => this.presentHelp(r));
    return { items, total: items.length };
  }

  private validateHelp(body: any) {
    const kind = String(body?.kind ?? 'article');
    if (!['article', 'faq'].includes(kind)) throw new BadRequestException('类型须为 article / faq');
    const title = String(body?.title ?? '').trim();
    if (!title) throw new BadRequestException(kind === 'faq' ? '问题不能为空' : '章节标题不能为空');
    const bodyText = String(body?.body ?? '').trim();
    if (!bodyText) throw new BadRequestException('正文不能为空');
    const slug = String(body?.slug ?? '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    return {
      kind,
      slug: kind === 'article' ? slug || uid('sec') : '',
      title,
      body: bodyText,
      sort_order: Number(body?.sort_order ?? 0) || 0,
      enabled: body?.enabled === false || body?.enabled === 0 ? 0 : 1,
    };
  }

  createHelpContent(body: any = {}) {
    this.ensure();
    const v = this.validateHelp(body);
    const id = uid('help');
    this.db.run(
      'INSERT INTO help_contents (id,kind,slug,title,body,sort_order,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, v.kind, v.slug, v.title, v.body, v.sort_order, v.enabled, now(), now(),
    );
    return { item: this.presentHelp(this.db.get('SELECT * FROM help_contents WHERE id=?', id)) };
  }

  updateHelpContent(id: string, body: any = {}) {
    this.ensure();
    const row = this.db.get<any>('SELECT * FROM help_contents WHERE id=?', id);
    if (!row) throw new NotFoundException('帮助内容不存在');
    const v = this.validateHelp({ ...this.presentHelp(row), ...body });
    this.db.run(
      'UPDATE help_contents SET kind=?,slug=?,title=?,body=?,sort_order=?,enabled=?,updated_at=? WHERE id=?',
      v.kind, v.slug, v.title, v.body, v.sort_order, v.enabled, now(), id,
    );
    return { item: this.presentHelp(this.db.get('SELECT * FROM help_contents WHERE id=?', id)) };
  }

  deleteHelpContent(id: string) {
    this.ensure();
    const row = this.db.get<any>('SELECT * FROM help_contents WHERE id=?', id);
    if (!row) throw new NotFoundException('帮助内容不存在');
    this.db.run('DELETE FROM help_contents WHERE id=?', id);
    return { ok: true, deleted: this.presentHelp(row) };
  }
}
