import {
  BadRequestException, ForbiddenException, HttpException, Injectable, Logger,
  NotFoundException, OnModuleInit, Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import { BillingService } from '../billing/billing.service';
import { RealtimeService } from '../realtime/realtime.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { obsidianExport, obsidianListNotes, sanitizeFileName } from '../knowledge/knowledge-core';
import {
  AnalysisItem, AnalysisMode, BriefTopic, PRICE_CHANNELS, PROFILE_CATEGORIES, ScopeNode,
  buildConclusion, buildDecisionBrief, buildTopics, categoryLabel, collectLeaves, crossAnalysis,
  distillProfile, evolutionTimeline, exportProfileMarkdown, formLabel, inQuietHours, isSensitiveName,
  itemsContentHash, mergedThemes, nextWeeklyRun, quoteAnalysis, scopeParentCount, sha256, styleReport,
  validateSelectedLeaves,
} from './analysis-core';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();
const safeJson = (v: any, fallback: any) => {
  try { return typeof v === 'string' ? JSON.parse(v || 'null') ?? fallback : v ?? fallback; }
  catch { return fallback; }
};

export const ANALYSIS_STEPS = [
  { key: 'collect', label: '采集', description: '汇总授权范围数据清单与增量' },
  { key: 'distill', label: '蒸馏', description: '提炼画像六类，附出处与置信度' },
  { key: 'cross', label: '交叉', description: '画像 × 热点 × 对标找机会与缺口' },
  { key: 'brief', label: '简报', description: '生成行动简报与选题清单' },
  { key: 'feedback', label: '回流', description: '产物沉淀与效果回收' },
];

/**
 * 用户授权分析工作流服务层（P0+P1+P2）：
 * - allow_analysis 独立授权默认关，与连接授权互不蕴含；范围三级树只存叶级，
 *   服务端超范围整单拒绝，敏感叶单独勾选并审计。
 * - 五步固定流水线：进度落库可见可取消，同用户并发互斥；失败不扣费，
 *   降级（数据源不可用/无 AI 规则模式/向量未配）全部明示，不假装智能。
 * - 画像六类显式条目附出处与置信度，中置信待确认，可改可删，删除记否定清单；
 *   撤回即停定时，画像删/保留只读二选一，全程审计。
 * - 计费后端重算：首次免费、每月基础免费 4 次，深度/周报会员+积分双通道；
 *   发起按钮不展示积分，金额只在确认卡与账本。
 * - 管理端不可见画像内容，只可看聚合数（adminAggregate）。
 * - owner 隔离：所有表带 owner_id，查询一律带 owner 条件。
 */
@Injectable()
export class AnalysisService implements OnModuleInit {
  private readonly logger = new Logger(AnalysisService.name);
  private tableReady = false;
  private running = new Map<string, { run_id: string; cancelled: boolean }>();

  constructor(
    private readonly db: StorageService,
    private readonly billing: BillingService,
    private readonly knowledge: KnowledgeService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    this.ensureTables();
    // 定时周报调度：每分钟检查到期设置（静默时段顺延、增量跳过、连续失败暂停）
    this.realtime?.registerTask({
      id: 'analysis-weekly', title: '用户授权分析 · 本周作战简报（定时）',
      intervalMs: 60_000, enabled: true,
      run: () => this.runDueWeekly(),
    });
  }

  ensureTables() {
    if (this.tableReady) return;
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS analysis_settings (
          owner_id TEXT PRIMARY KEY,
          allow_analysis INTEGER DEFAULT 0,
          selected_leaf_ids_json TEXT DEFAULT '[]',
          writeback_enabled INTEGER DEFAULT 0,
          weekly_enabled INTEGER DEFAULT 0,
          weekly_day INTEGER DEFAULT 1,
          weekly_time TEXT DEFAULT '08:00',
          quiet_start TEXT DEFAULT '22:00',
          quiet_end TEXT DEFAULT '08:00',
          weekly_paused INTEGER DEFAULT 0,
          weekly_fail_streak INTEGER DEFAULT 0,
          last_weekly_at TEXT,
          next_weekly_at TEXT,
          profile_readonly INTEGER DEFAULT 0,
          created_at TEXT, updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS analysis_runs (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace_id TEXT,
          trigger TEXT, mode TEXT, status TEXT, current_step TEXT,
          steps_json TEXT DEFAULT '[]', scope_json TEXT DEFAULT '[]',
          item_count INTEGER, content_hash TEXT,
          quote_credits INTEGER DEFAULT 0, charged_credits INTEGER DEFAULT 0,
          channel TEXT, degraded_json TEXT DEFAULT '[]', error TEXT,
          brief_id TEXT, started_at TEXT, finished_at TEXT, created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_analysis_runs_owner ON analysis_runs(owner_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS analysis_profile_items (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, category TEXT, content TEXT,
          evidence_json TEXT DEFAULT '[]', confidence REAL, confidence_level TEXT,
          status TEXT DEFAULT 'active', dedupe_key TEXT, source_hashes_json TEXT DEFAULT '[]',
          user_edited INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT,
          UNIQUE(owner_id, dedupe_key)
        );
        CREATE INDEX IF NOT EXISTS idx_analysis_profile_owner ON analysis_profile_items(owner_id, category);
        CREATE TABLE IF NOT EXISTS analysis_negations (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, dedupe_key TEXT,
          content_snapshot TEXT, reason TEXT, created_at TEXT,
          UNIQUE(owner_id, dedupe_key)
        );
        CREATE TABLE IF NOT EXISTS analysis_briefs (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, run_id TEXT,
          conclusion TEXT, topics_json TEXT DEFAULT '[]', gaps_json TEXT DEFAULT '[]',
          cross_json TEXT DEFAULT '[]', style_json TEXT DEFAULT '{}',
          completeness_json TEXT DEFAULT '{}', created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_analysis_briefs_owner ON analysis_briefs(owner_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS analysis_audit_logs (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, action TEXT,
          detail_json TEXT DEFAULT '{}', created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_analysis_audit_owner ON analysis_audit_logs(owner_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS analysis_item_hashes (
          owner_id TEXT NOT NULL, item_key TEXT NOT NULL, content_hash TEXT,
          leaf_id TEXT, seen_at TEXT, PRIMARY KEY(owner_id, item_key)
        );
        CREATE TABLE IF NOT EXISTS analysis_confirmations (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT, mode TEXT,
          workspace_id TEXT, quote_json TEXT DEFAULT '{}', status TEXT DEFAULT 'pending',
          expires_at TEXT, created_at TEXT, decided_at TEXT
        );
        CREATE TABLE IF NOT EXISTS analysis_plugin_grants (
          owner_id TEXT NOT NULL, plugin_id TEXT NOT NULL, capability TEXT NOT NULL,
          enabled INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT,
          PRIMARY KEY(owner_id, plugin_id, capability)
        );
        CREATE TABLE IF NOT EXISTS analysis_writeback_records (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, target TEXT, path TEXT,
          status TEXT, detail TEXT, created_at TEXT
        );
      `);
      try {
        this.db.db.exec('ALTER TABLE analysis_briefs ADD COLUMN decision_json TEXT');
      } catch { /* 列已存在 */ }
      this.tableReady = true;
    } catch (e) {
      this.logger.warn(`analysis tables init deferred: ${(e as Error).message}`);
    }
  }

  /* ---------------- 基础 ---------------- */

  private audit(ownerId: string, action: string, detail: Record<string, any> = {}) {
    try {
      this.ensureTables();
      this.db.run(
        'INSERT INTO analysis_audit_logs (id,owner_id,action,detail_json,created_at) VALUES (?,?,?,?,?)',
        uid(), ownerId, action, JSON.stringify(detail ?? {}), now(),
      );
    } catch { /* 审计失败不拖垮业务 */ }
  }

  private settingsRow(ownerId: string): any {
    this.ensureTables();
    let row: any = this.db.get('SELECT * FROM analysis_settings WHERE owner_id=?', ownerId);
    if (!row) {
      this.db.run(
        'INSERT INTO analysis_settings (owner_id,created_at,updated_at) VALUES (?,?,?)',
        ownerId, now(), now(),
      );
      row = this.db.get('SELECT * FROM analysis_settings WHERE owner_id=?', ownerId);
    }
    return row;
  }

  private workspaceIds(ownerId: string): string[] {
    try {
      return (this.db.all(
        'SELECT workspace_id FROM members WHERE user_id=? ORDER BY rowid', ownerId,
      ) as any[]).map((r) => String(r.workspace_id));
    } catch { return []; }
  }

  private primaryWorkspace(ownerId: string, requested?: string): string {
    const ids = this.workspaceIds(ownerId);
    if (requested) {
      if (!ids.includes(requested)) throw new ForbiddenException('无权访问该工作台');
      return requested;
    }
    return ids[0] ?? '';
  }

  private tableExists(name: string): boolean {
    try {
      return !!this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name);
    } catch { return false; }
  }

  private count(sql: string, ...params: any[]): number | null {
    try {
      const row: any = this.db.get(sql, ...params);
      return row ? Number(row.n ?? 0) : null;
    } catch { return null; }
  }

  /* ---------------- 范围三级树 ---------------- */

  private knowledgeConnector(ownerId: string, provider: string) {
    if (!this.tableExists('knowledge_connectors')) return null;
    const row: any = this.db.get(
      'SELECT * FROM knowledge_connectors WHERE owner_id=? AND provider=?', ownerId, provider);
    if (!row) return null;
    return {
      enabled: !!row.enabled,
      permissions: safeJson(row.permissions_json, {}),
      config: safeJson(row.config_json, {}),
      updated_at: row.updated_at ?? null,
    };
  }

  /**
   * 范围树：数据源 → 分组 → 内容类型（叶）。
   * 条数叶级真实、父级服务端汇总，缺失 null 不假零；未连接/未授权只读置灰明示；
   * 敏感叶标红（父级勾选不带入由前端规则 + 服务端审计共同保证）。
   */
  scopeTree(ownerId: string) {
    this.ensureTables();
    const wsIds = this.workspaceIds(ownerId);
    const wsMarks = wsIds.length ? wsIds.map(() => '?').join(',') : "''";
    const leaf = (
      node_id: string, display_name: string, item_count: number | null,
      updated_at: string | null, extra: Partial<ScopeNode> = {},
    ): ScopeNode => ({
      node_id, node_level: 'content_type', display_name, item_count, updated_at,
      is_sensitive: false, is_disabled: false, disabled_reason: null, children: [], ...extra,
    });
    const group = (
      node_id: string, display_name: string, children: ScopeNode[],
      extra: Partial<ScopeNode> = {},
    ): ScopeNode => {
      // 父级汇总只算已连接可选叶（scopeParentCount 全数据源同口径）：
      // 未连接来源（如无监控账号的小红书存量）绝不计入父级可分析条数。
      const counted = scopeParentCount(children);
      return {
      node_id, node_level: 'group', display_name,
      item_count: counted.item_count,
      count_note: counted.count_note,
      updated_at: children.map((c) => c.updated_at).filter(Boolean).sort().slice(-1)[0] ?? null,
      is_sensitive: false,
      is_disabled: children.length > 0 && children.every((c) => c.is_disabled),
      disabled_reason: null, children, ...extra,
      };
    };
    const source = (
      node_id: string, display_name: string, children: ScopeNode[],
      extra: Partial<ScopeNode> = {},
    ): ScopeNode => ({
      ...group(node_id, display_name, children), node_level: 'source', ...extra,
    });

    // 1 知识连接
    const knowledgeGroups: ScopeNode[] = [];
    const obs = this.knowledgeConnector(ownerId, 'obsidian');
    if (obs?.enabled && obs.permissions?.read !== false && (obs.config.read_folders ?? []).length) {
      const folders: string[] = obs.config.read_folders;
      const leaves = folders.map((folder) => {
        const n = this.count(
          `SELECT COUNT(*) AS n FROM knowledge_index_entries
           WHERE owner_id=? AND provider='obsidian' AND (external_id=? OR external_id LIKE ?)`,
          ownerId, folder, `${folder}/%`);
        const upd: any = this.db.get(
          `SELECT MAX(updated_at) AS u FROM knowledge_index_entries
           WHERE owner_id=? AND provider='obsidian' AND (external_id=? OR external_id LIKE ?)`,
          ownerId, folder, `${folder}/%`);
        return leaf(
          `knowledge:obsidian:${folder}`, `${folder} · 笔记`, n, upd?.u ?? obs.updated_at,
          { is_sensitive: isSensitiveName(folder) },
        );
      });
      knowledgeGroups.push(group('knowledge:obsidian', 'Obsidian · 本地 vault', leaves));
    } else {
      knowledgeGroups.push(group('knowledge:obsidian', 'Obsidian · 本地 vault', [
        leaf('knowledge:obsidian:__none__', '勾选文件夹 · 笔记', null, null, {
          is_disabled: true,
          disabled_reason: !obs ? '未连接 · 连接后可选'
            : !obs.enabled ? '未启用 · 在插件中心开启后可选'
              : '尚未勾选只读文件夹 · 连接后可选',
        }),
      ]));
    }
    for (const [provider, label] of [['ima', 'ima 知识库'], ['feishu', '飞书资料']] as const) {
      const conn = this.knowledgeConnector(ownerId, provider);
      if (conn?.enabled && conn.permissions?.read !== false) {
        const n = this.count(
          'SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE owner_id=? AND provider=?',
          ownerId, provider);
        const upd: any = this.db.get(
          'SELECT MAX(updated_at) AS u FROM knowledge_index_entries WHERE owner_id=? AND provider=?',
          ownerId, provider);
        knowledgeGroups.push(group(`knowledge:${provider}`, label, [
          leaf(`knowledge:${provider}:indexed`, provider === 'ima' ? '已导入条目 · 笔记' : '已导入条目 · 文档',
            n, upd?.u ?? conn.updated_at),
        ]));
      } else {
        knowledgeGroups.push(group(`knowledge:${provider}`, label, [
          leaf(`knowledge:${provider}:__none__`, '指定知识库 · 笔记', null, null, {
            is_disabled: true,
            disabled_reason: !conn ? '未连接 · 连接后可选' : '未启用 · 在插件中心开启后可选',
          }),
        ]));
      }
    }

    // 2 素材库
    const savedForms: Array<[string, string, string]> = [
      ['image_card', '图卡笔记', "form IN ('image_card','note')"],
      ['long_form', '富文本长文', "form IN ('long_form','article')"],
      ['short_video', '短视频', "form IN ('short_video','video')"],
    ];
    const libraryLeaves = savedForms.map(([form, label, cond]) => leaf(
      `library:saved:${form}`, label,
      wsIds.length ? this.count(
        `SELECT COUNT(*) AS n FROM sources WHERE workspace_id IN (${wsMarks}) AND COALESCE(saved,0)=1 AND ${cond}`,
        ...wsIds) : 0,
      null,
    ));
    const otherSaved = wsIds.length ? this.count(
      `SELECT COUNT(*) AS n FROM sources WHERE workspace_id IN (${wsMarks}) AND COALESCE(saved,0)=1
       AND (form IS NULL OR form NOT IN ('image_card','note','long_form','article','short_video','video'))`,
      ...wsIds) : 0;
    if ((otherSaved ?? 0) > 0) {
      libraryLeaves.push(leaf('library:saved:other', '其他形态', otherSaved, null));
    }
    const topicLeaves = [
      leaf('library:topic:adopted', '采纳记录',
        wsIds.length ? this.count(
          `SELECT COUNT(*) AS n FROM sources WHERE workspace_id IN (${wsMarks}) AND COALESCE(saved,0)=1`,
          ...wsIds) : 0, null,
        { counts_toward_total: false, count_note: '与已加入素材同一批，不重复计入总数' }),
      leaf('library:topic:ignored', '忽略记录',
        this.tableExists('benchmark_candidates') && wsIds.length ? this.count(
          `SELECT COUNT(*) AS n FROM benchmark_candidates WHERE workspace_id IN (${wsMarks}) AND status='ignored'`,
          ...wsIds) : null, null),
    ];

    // 3 发布复盘
    const publishLeaves = savedForms.map(([form, label, cond]) => leaf(
      `publish:works:${form}`, label,
      wsIds.length && this.tableExists('content_threads') ? this.count(
        `SELECT COUNT(*) AS n FROM content_threads ct
         JOIN sources s ON s.id=ct.source_id
         WHERE ct.workspace_id IN (${wsMarks}) AND ${cond.replace(/\bform\b/g, 's.form')}
           AND (ct.publish IS NOT NULL AND ct.publish NOT IN ('','{}'))`,
        ...wsIds) : null,
      null,
    ));
    const reviewLeaf = leaf('publish:review:metrics', '指标数据',
      wsIds.length && this.tableExists('content_threads') ? this.count(
        `SELECT COUNT(*) AS n FROM content_threads
         WHERE workspace_id IN (${wsMarks}) AND review IS NOT NULL AND review NOT IN ('','[]')`,
        ...wsIds) : null, null,
      { counts_toward_total: false, count_note: '与已发布作品同一批，不重复计入总数' });

    // 4 对标监控（公开数据，明示纳入才交叉）
    // 计数口径：只算监控账号关联作品（author_id=external_uid 或 author=name，
    // 与 account-monitor 同口径）；无监控账号=未连接，叶条数 null 不计入父级，
    // 平台全量存量（如选题池小红书 28 条）绝不冒充对标可分析条数。
    const benchmarkGroups: ScopeNode[] = [];
    const platforms: Array<[string, string, string[]]> = [
      ['douyin', '抖音', ['douyin']],
      ['xiaohongshu', '小红书', ['xiaohongshu']],
      ['wechat_mp', '公众号', ['wechat_mp', 'wechat']],
    ];
    for (const [platform, label, aliases] of platforms) {
      const bench = this.benchmarkWorks(wsIds, platform, aliases);
      const accounts = bench.accounts;
      const connected = (accounts ?? 0) > 0;
      const works = connected ? bench.works.length : null;
      const upd = connected
        ? { u: bench.works.map((w) => w.created_at).filter(Boolean).sort().slice(-1)[0] ?? null }
        : null;
      const off = connected ? {} : {
        is_disabled: true,
        disabled_reason: '暂无监控账号 · 未连接不计入',
      };
      benchmarkGroups.push(group(`benchmark:${platform}`,
        `${label} · 监控账号${accounts !== null ? `（${accounts} 个）` : ''}`, [
          leaf(`benchmark:${platform}:works`, '对标池作品', works, upd?.u ?? null, { ...off }),
          leaf(`benchmark:${platform}:metrics`, '指标数据', works, upd?.u ?? null,
            { ...off, counts_toward_total: false,
              count_note: connected ? '与对标池作品同一批，不重复计入总数' : null }),
        ]));
    }

    const tree: ScopeNode[] = [
      source('knowledge', '知识连接', knowledgeGroups),
      source('library', '素材库', [
        group('library:saved', '已加入素材', libraryLeaves),
        group('library:topic', '选题记录', topicLeaves),
      ]),
      source('publish', '发布复盘', [
        group('publish:works', '已发布作品', publishLeaves),
        group('publish:review', '复盘数据', [reviewLeaf]),
      ]),
      source('benchmark', '对标监控', benchmarkGroups),
    ];
    return tree;
  }


  /**
   * 对标池作品：平台有监控账号才算已连接，池内作品（工作台该平台存量）
   * 全量计入与采集——这正是用户勾选时看到的条数；无监控账号的平台
   * 整组未连接，存量再多也不计入父级（George 计数问题根因）。
   */
  private benchmarkWorks(wsIds: string[], platform: string, aliases: string[]) {
    if (!wsIds.length || !this.tableExists('video_intel_accounts')) {
      return { accounts: null as number | null, works: [] as any[] };
    }
    const wsMarks = wsIds.map(() => '?').join(',');
    const marks = aliases.map(() => '?').join(',');
    const accounts = this.count(
      `SELECT COUNT(*) AS n FROM video_intel_accounts
       WHERE workspace_id IN (${wsMarks}) AND platform IN (${marks})
         AND COALESCE(status,'active')='active'`,
      ...wsIds, ...aliases);
    if (!accounts) return { accounts: accounts ?? 0, works: [] as any[] };
    const works = this.db.all(
      `SELECT id,title,digest,form,platform,published_at,created_at,likes,reads,plays,collects,author,url
         FROM sources WHERE workspace_id IN (${wsMarks}) AND platform IN (${marks})
         ORDER BY COALESCE(likes,0) DESC`,
      ...wsIds, ...aliases) as any[];
    void platform;
    return { accounts, works };
  }

  /* ---------------- 状态 / 授权 ---------------- */

  private monthlyFreeUsed(ownerId: string): number {
    const month = now().slice(0, 7);
    return this.count(
      `SELECT COUNT(*) AS n FROM analysis_runs
       WHERE owner_id=? AND mode='basic' AND status='succeeded' AND channel='free'
         AND substr(created_at,1,7)=?`,
      ownerId, month) ?? 0;
  }

  private hasSucceededRun(ownerId: string): boolean {
    return (this.count(
      "SELECT COUNT(*) AS n FROM analysis_runs WHERE owner_id=? AND status='succeeded'",
      ownerId) ?? 0) > 0;
  }

  private quoteFor(ownerId: string, mode: AnalysisMode, itemCount: number) {
    return quoteAnalysis({
      mode, item_count: itemCount,
      is_member: this.billing.isMemberUser(ownerId),
      is_first: !this.hasSucceededRun(ownerId),
      monthly_free_used: this.monthlyFreeUsed(ownerId),
    });
  }

  /** 页面一屏状态：授权、范围树、已选、报价预览、最近运行、画像计数、周报设置 */
  state(ownerId: string) {
    const s = this.settingsRow(ownerId);
    const tree = this.scopeTree(ownerId);
    const selected: string[] = safeJson(s.selected_leaf_ids_json, []);
    const leaves = collectLeaves(tree);
    const selectedLeaves = leaves.filter((l) => selected.includes(l.node_id));
    const itemCount = selectedLeaves
      .filter((l) => !l.is_disabled && l.counts_toward_total !== false)
      .reduce((n, l) => n + (l.item_count ?? 0), 0);
    const lastRun: any = this.db.get(
      'SELECT * FROM analysis_runs WHERE owner_id=? ORDER BY created_at DESC LIMIT 1', ownerId);
    const profileCounts = PROFILE_CATEGORIES.map((c) => ({
      category: c.key, label: c.label,
      active: this.count(
        "SELECT COUNT(*) AS n FROM analysis_profile_items WHERE owner_id=? AND category=? AND status='active'",
        ownerId, c.key) ?? 0,
      pending: this.count(
        "SELECT COUNT(*) AS n FROM analysis_profile_items WHERE owner_id=? AND category=? AND status='pending'",
        ownerId, c.key) ?? 0,
    }));
    const embedding = this.embeddingState();
    return {
      allow_analysis: !!s.allow_analysis,
      profile_readonly: !!s.profile_readonly,
      writeback_enabled: !!s.writeback_enabled,
      scope_tree: tree,
      selected_leaf_ids: selected,
      selected_summary: {
        leaf_count: selectedLeaves.length,
        item_count: itemCount,
        leaves: selectedLeaves.map((l) => ({
          node_id: l.node_id, display_name: l.display_name,
          item_count: l.item_count, is_sensitive: l.is_sensitive,
          counts_toward_total: l.counts_toward_total !== false, count_note: l.count_note ?? null,
        })),
      },
      trust_questions: [
        { key: 'read_what', title: '读什么', body: '只读下方勾选范围，逐项列明条数；范围外等于不存在。' },
        { key: 'store_where', title: '存哪', body: '画像结论与出处定位存你的账号，原文不全量复制，只存结论、出处与内容哈希。' },
        { key: 'who_sees', title: '谁能看', body: '只有你本人；管理端不可见；不用于训练；不跨用户混用。' },
        { key: 'how_delete', title: '怎么删', body: '关掉授权即停定时分析；画像与产物一键删除并明示条数；可导出带走。' },
      ],
      price_channels: PRICE_CHANNELS,
      quotes: {
        basic: this.quoteFor(ownerId, 'basic', itemCount),
        deep: this.quoteFor(ownerId, 'deep', itemCount),
        weekly: this.quoteFor(ownerId, 'weekly', itemCount),
      },
      analysis_mode_label: embedding.configured
        ? '向量+关键词模式（网关 embedding 已配置）'
        : '规则+关键词模式（无 AI / 向量上游未配置，不假装智能与语义）',
      embedding_configured: embedding.configured,
      weekly: this.weeklyView(s),
      last_run: lastRun ? this.runView(lastRun) : null,
      profile_counts: profileCounts,
      profile_total: profileCounts.reduce((n, c) => n + c.active + c.pending, 0),
      negation_count: this.count(
        'SELECT COUNT(*) AS n FROM analysis_negations WHERE owner_id=?', ownerId) ?? 0,
    };
  }

  private embeddingState(): { configured: boolean } {
    try {
      const cfg = (key: string) => {
        const r: any = this.db.get('SELECT value FROM system_configs WHERE key=?', key);
        return r?.value ? String(r.value) : '';
      };
      return { configured: !!(cfg('gateway.base_url') && cfg('gateway.api_key') && cfg('knowledge.embedding_model')) };
    } catch { return { configured: false }; }
  }

  private weeklyView(s: any) {
    return {
      enabled: !!s.weekly_enabled,
      day: Number(s.weekly_day ?? 1),
      time: String(s.weekly_time ?? '08:00'),
      quiet_start: String(s.quiet_start ?? '22:00'),
      quiet_end: String(s.quiet_end ?? '08:00'),
      paused: !!s.weekly_paused,
      fail_streak: Number(s.weekly_fail_streak ?? 0),
      last_run_at: s.last_weekly_at ?? null,
      next_run_at: s.next_weekly_at ?? null,
      price_channel: this.billing ? undefined : undefined,
    };
  }

  /**
   * 授权开关 + 范围保存（拨动即时生效）。
   * 超范围整单拒绝；敏感叶纳入写审计；关授权走撤回流程（停定时 + 删/保留二选一）。
   */
  updateSettings(ownerId: string, body: any) {
    const s = this.settingsRow(ownerId);
    const patch: Record<string, any> = {};

    if (Array.isArray(body?.selected_leaf_ids)) {
      const tree = this.scopeTree(ownerId);
      const check = validateSelectedLeaves(tree, body.selected_leaf_ids.map(String));
      if (!check.valid) {
        this.audit(ownerId, 'scope_rejected', { unknown: check.unknown, disabled: check.disabled });
        throw new BadRequestException(
          `分析范围超限，整单拒绝（不静默裁剪）：${[...check.unknown, ...check.disabled].join('、')} 不在当前连接范围内`,
        );
      }
      patch.selected_leaf_ids_json = JSON.stringify(check.ok);
      if (check.sensitive.length) {
        this.audit(ownerId, 'sensitive_scope_included', { leaf_ids: check.sensitive });
      }
      // 范围变更：范围外旧画像证据标记失效待清理（证据叶不在新范围的条目转 pending 并明示）
      const stale = (this.db.all(
        "SELECT id, evidence_json FROM analysis_profile_items WHERE owner_id=? AND status='active'",
        ownerId) as any[]).filter((r) => {
        const ev = safeJson(r.evidence_json, []);
        return ev.length && ev.every((e: any) => e.leaf_id && !check.ok.includes(e.leaf_id));
      });
      for (const r of stale) {
        this.db.run(
          "UPDATE analysis_profile_items SET status='pending', updated_at=? WHERE id=? AND owner_id=?",
          now(), r.id, ownerId);
      }
      if (stale.length) this.audit(ownerId, 'scope_stale_profile_marked', { count: stale.length });
    }

    if (typeof body?.writeback_enabled === 'boolean') {
      patch.writeback_enabled = body.writeback_enabled ? 1 : 0;
      this.audit(ownerId, body.writeback_enabled ? 'writeback_enabled' : 'writeback_disabled', {});
    }

    if (typeof body?.allow_analysis === 'boolean') {
      if (body.allow_analysis) {
        patch.allow_analysis = 1;
        patch.profile_readonly = 0;
        this.audit(ownerId, 'allow_analysis_on', {});
      } else {
        // 撤回即停：定时停、运行中取消；画像删/保留只读二选一（默认删，须显式传 keep）
        const keep = body?.revoke_profile === 'keep_readonly';
        patch.allow_analysis = 0;
        patch.weekly_enabled = 0;
        patch.next_weekly_at = null;
        const running = this.running.get(ownerId);
        if (running) running.cancelled = true;
        let deleted = { profile: 0, briefs: 0, hashes: 0 };
        if (!keep) {
          deleted = {
            profile: Number((this.db.run(
              'DELETE FROM analysis_profile_items WHERE owner_id=?', ownerId) as any)?.changes ?? 0),
            briefs: Number((this.db.run(
              'DELETE FROM analysis_briefs WHERE owner_id=?', ownerId) as any)?.changes ?? 0),
            hashes: Number((this.db.run(
              'DELETE FROM analysis_item_hashes WHERE owner_id=?', ownerId) as any)?.changes ?? 0),
          };
          patch.profile_readonly = 0;
        } else {
          patch.profile_readonly = 1;
        }
        this.audit(ownerId, 'allow_analysis_revoked', { keep_readonly: keep, deleted });
        this.applyPatch(ownerId, patch);
        return { ...this.state(ownerId), revoke_result: { keep_readonly: keep, deleted } };
      }
    }

    this.applyPatch(ownerId, patch);
    void s;
    return this.state(ownerId);
  }

  private applyPatch(ownerId: string, patch: Record<string, any>) {
    const keys = Object.keys(patch);
    if (!keys.length) return;
    this.db.run(
      `UPDATE analysis_settings SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE owner_id=?`,
      ...keys.map((k) => patch[k]), now(), ownerId,
    );
  }

  /* ---------------- 采集（第 1 步） ---------------- */

  private collectItems(ownerId: string, selected: string[]): {
    items: AnalysisItem[]; unique_count: number; degraded: string[]; completeness: Record<string, any>;
  } {
    const wsIds = this.workspaceIds(ownerId);
    const wsMarks = wsIds.length ? wsIds.map(() => '?').join(',') : "''";
    const items: AnalysisItem[] = [];
    const degraded: string[] = [];
    const perLeaf: Record<string, number> = {};
    const push = (it: AnalysisItem) => { items.push(it); perLeaf[it.leaf_id] = (perLeaf[it.leaf_id] ?? 0) + 1; };

    for (const leafId of selected) {
      try {
        if (leafId.startsWith('knowledge:obsidian:')) {
          const folder = leafId.slice('knowledge:obsidian:'.length);
          const conn = this.knowledgeConnector(ownerId, 'obsidian');
          if (!conn?.enabled || !(conn.config.read_folders ?? []).includes(folder)) {
            degraded.push(`Obsidian「${folder}」连接范围已变化，本轮跳过`);
            continue;
          }
          const notes = obsidianListNotes({
            vault_path: conn.config.vault_path, read_folders: [folder],
          });
          for (const n of notes) {
            push({
              item_key: `obsidian:${n.external_id}`, leaf_id: leafId,
              source_kind: 'knowledge', source_label: `Obsidian · ${folder}`,
              provider: 'obsidian', title: n.title, body: n.content_markdown,
              updated_at: n.updated_at,
            });
          }
          if (!notes.length) degraded.push(`Obsidian「${folder}」本轮枚举到 0 条（索引可能未建或文件夹为空）`);
        } else if (leafId.startsWith('knowledge:')) {
          const provider = leafId.split(':')[1];
          const rows = this.db.all(
            `SELECT e.external_id, e.title, e.updated_at, s.fulltext, s.title AS source_title
             FROM knowledge_index_entries e
             LEFT JOIN sources s ON s.id=e.source_id
             WHERE e.owner_id=? AND e.provider=? LIMIT 500`,
            ownerId, provider) as any[];
          for (const r of rows) {
            push({
              item_key: `${provider}:${r.external_id}`, leaf_id: leafId,
              source_kind: 'knowledge',
              source_label: provider === 'ima' ? 'ima 知识库' : '飞书资料',
              provider, title: String(r.title ?? r.source_title ?? ''),
              body: String(r.fulltext ?? ''), updated_at: r.updated_at ?? null,
            });
          }
          if (!rows.length) degraded.push(`${provider} 索引为空，本轮跳过（先在插件中心建索引）`);
        } else if (leafId.startsWith('library:saved:')) {
          const form = leafId.slice('library:saved:'.length);
          const cond = form === 'other'
            ? "(form IS NULL OR form NOT IN ('image_card','note','long_form','article','short_video','video'))"
            : form === 'image_card' ? "form IN ('image_card','note')"
              : form === 'long_form' ? "form IN ('long_form','article')" : "form IN ('short_video','video')";
          const rows = wsIds.length ? this.db.all(
            `SELECT id,title,fulltext,digest,form,platform,published_at,created_at,likes,reads,plays,collects,author
             FROM sources WHERE workspace_id IN (${wsMarks}) AND COALESCE(saved,0)=1 AND ${cond}
             ORDER BY created_at DESC LIMIT 500`, ...wsIds) as any[] : [];
          for (const r of rows) {
            push({
              item_key: `source:${r.id}`, leaf_id: leafId, source_kind: 'library',
              source_label: `素材库 · ${formLabel(r.form)}`, provider: r.platform ?? 'library',
              title: String(r.title ?? ''), body: String(r.fulltext || r.digest || ''),
              form: r.form ?? null, platform: r.platform ?? null,
              updated_at: r.published_at ?? r.created_at ?? null, author: r.author ?? null,
              metrics: { likes: r.likes ?? null, reads: r.reads ?? null, plays: r.plays ?? null, collects: r.collects ?? null },
            });
          }
        } else if (leafId === 'library:topic:adopted') {
          const rows = wsIds.length ? this.db.all(
            `SELECT id,title,form,platform,created_at FROM sources
             WHERE workspace_id IN (${wsMarks}) AND COALESCE(saved,0)=1 ORDER BY created_at DESC LIMIT 300`,
            ...wsIds) as any[] : [];
          for (const r of rows) {
            push({
              item_key: `adopted:${r.id}`, leaf_id: leafId, source_kind: 'topic',
              source_label: '选题记录 · 采纳', title: String(r.title ?? ''), body: '',
              form: r.form ?? null, platform: r.platform ?? null,
              updated_at: r.created_at ?? null, adopted: true,
            });
          }
        } else if (leafId === 'library:topic:ignored') {
          if (this.tableExists('benchmark_candidates') && wsIds.length) {
            const rows = this.db.all(
              `SELECT id,name,sample_title,updated_at FROM benchmark_candidates
               WHERE workspace_id IN (${wsMarks}) AND status='ignored' LIMIT 300`, ...wsIds) as any[];
            for (const r of rows) {
              push({
                item_key: `ignored:${r.id}`, leaf_id: leafId, source_kind: 'topic',
                source_label: '选题记录 · 忽略', title: String(r.sample_title || r.name || ''),
                body: '', updated_at: r.updated_at ?? null, adopted: false,
              });
            }
          } else degraded.push('忽略记录暂无数据源，本轮跳过并明示');
        } else if (leafId.startsWith('publish:works:') || leafId === 'publish:review:metrics') {
          const form = leafId.startsWith('publish:works:') ? leafId.slice('publish:works:'.length) : null;
          const formCond = !form ? ''
            : form === 'image_card' ? " AND s.form IN ('image_card','note')"
              : form === 'long_form' ? " AND s.form IN ('long_form','article')"
                : " AND s.form IN ('short_video','video')";
          const rows = wsIds.length && this.tableExists('content_threads') ? this.db.all(
            `SELECT ct.id, ct.title, ct.body, ct.publish, ct.review, ct.updated_at, s.form, s.platform, s.likes, s.reads
             FROM content_threads ct LEFT JOIN sources s ON s.id=ct.source_id
             WHERE ct.workspace_id IN (${wsMarks})${formCond}
               AND ((ct.publish IS NOT NULL AND ct.publish NOT IN ('','{}'))
                 OR (ct.review IS NOT NULL AND ct.review NOT IN ('','[]')))
             ORDER BY ct.updated_at DESC LIMIT 300`, ...wsIds) as any[] : [];
          for (const r of rows) {
            push({
              item_key: `publish:${r.id}`, leaf_id: leafId, source_kind: 'publish',
              source_label: '发布复盘 · 已发布作品', title: String(r.title ?? ''),
              body: String(r.body ?? ''), form: r.form ?? null, platform: r.platform ?? null,
              updated_at: r.updated_at ?? null,
              metrics: { likes: r.likes ?? null, reads: r.reads ?? null },
            });
          }
          if (!rows.length) degraded.push('发布复盘暂无已发布作品数据，本轮该类画像缺失不编造');
        } else if (leafId.startsWith('benchmark:')) {
          const platform = leafId.split(':')[1];
          const aliases = platform === 'wechat_mp' ? ['wechat_mp', 'wechat'] : [platform];
          const marks = aliases.map(() => '?').join(',');
          // 只采集监控账号关联作品，与范围树计数/监控页同口径，不超范围读平台全量存量
          void marks;
          const rows = this.benchmarkWorks(wsIds, platform, aliases).works
            .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0)).slice(0, 300);
          for (const r of rows) {
            push({
              item_key: `benchmark:${r.id}`, leaf_id: leafId, source_kind: 'benchmark',
              source_label: `对标监控 · ${platform}`, provider: platform,
              title: String(r.title ?? ''), body: String(r.digest ?? ''),
              form: r.form ?? null, platform, updated_at: r.published_at ?? r.created_at ?? null,
              author: r.author ?? null,
              metrics: { likes: r.likes ?? null, reads: r.reads ?? null, plays: r.plays ?? null, collects: r.collects ?? null },
            });
          }
        }
      } catch (e: any) {
        degraded.push(`范围「${leafId}」采集失败已跳过：${String(e?.message ?? e).slice(0, 120)}`);
      }
    }

    // 同一批数据被作品/指标两叶同时勾选时按 item_key 去重，不双计条数与报价
    const seenKeys = new Set<string>();
    const uniqueItems = items.filter((i) => {
      if (seenKeys.has(i.item_key)) return false;
      seenKeys.add(i.item_key);
      return true;
    });
    // 热点池（交叉用，不单独授权：只用已纳入素材/对标范围内的高互动条目，避免超范围读取）
    const hotspots = uniqueItems
      .filter((i) => ['library', 'benchmark'].includes(i.source_kind) && (i.metrics?.likes ?? 0) > 0)
      .sort((a, b) => (b.metrics?.likes ?? 0) - (a.metrics?.likes ?? 0))
      .slice(0, 60)
      .map((i) => ({ ...i, source_kind: 'hotspot' as const }));

    const degradedUnique = [...new Set(degraded)];
    return {
      items: [...uniqueItems, ...hotspots],
      unique_count: uniqueItems.length,
      degraded: degradedUnique,
      completeness: {
        selected_leaf_ids: selected,
        per_leaf_counts: perLeaf,
        total_items: uniqueItems.length,
        degraded: degradedUnique,
        note: degradedUnique.length ? '部分数据源本轮跳过，简报标注完整度，不拿旧数据冒充本轮' : '授权范围数据完整',
      },
    };
  }

  /* ---------------- 五步运行 ---------------- */

  private runView(r: any) {
    return {
      id: r.id, trigger: r.trigger, mode: r.mode, status: r.status,
      current_step: r.current_step, steps: safeJson(r.steps_json, []),
      scope_leaf_ids: safeJson(r.scope_json, []),
      item_count: r.item_count, quote_credits: r.quote_credits,
      charged_credits: r.charged_credits, channel: r.channel,
      channel_label: PRICE_CHANNELS.find((c) => c.key === r.channel)?.label ?? r.channel,
      degraded: safeJson(r.degraded_json, []), error: r.error ?? null,
      brief_id: r.brief_id ?? null,
      started_at: r.started_at, finished_at: r.finished_at, created_at: r.created_at,
    };
  }

  listRuns(ownerId: string, limit = 20) {
    this.ensureTables();
    const rows = this.db.all(
      'SELECT * FROM analysis_runs WHERE owner_id=? ORDER BY created_at DESC LIMIT ?',
      ownerId, Math.max(1, Math.min(100, limit))) as any[];
    return { runs: rows.map((r) => this.runView(r)) };
  }

  getRun(ownerId: string, runId: string) {
    const r: any = this.db.get(
      'SELECT * FROM analysis_runs WHERE id=? AND owner_id=?', runId, ownerId);
    if (!r) throw new NotFoundException('分析运行不存在');
    return this.runView(r);
  }

  /**
   * 手动一键 / 助手确认 / 定时共用同一条流水线。
   * 并发互斥：同用户同时只跑一条，重复触发返回正在跑的那条（合并明示）。
   * 计费：报价后端重算，成功才扣，失败/取消不扣；降级跑完按实际（规则模式免费额度口径不变）。
   */
  async startRun(ownerId: string, body: any = {}): Promise<any> {
    this.ensureTables();
    const s = this.settingsRow(ownerId);
    if (!s.allow_analysis) {
      throw new ForbiddenException('允许分析授权未开启：先在「作战简报」的分析设置里亲手开启并勾选，系统不会替你开');
    }
    const selected: string[] = safeJson(s.selected_leaf_ids_json, []);
    if (!selected.length) throw new BadRequestException('尚未勾选分析范围，至少勾一项再开始');
    const tree = this.scopeTree(ownerId);
    const check = validateSelectedLeaves(tree, selected);
    if (!check.valid) {
      throw new BadRequestException(
        `已选范围中有失效项（${[...check.unknown, ...check.disabled].join('、')}），请重新勾选后再跑，整单拒绝不静默裁剪`);
    }
    const existing = this.running.get(ownerId);
    if (existing) {
      return { merged: true, message: '已有一条分析在跑，本次触发已合并，不重复扣费', run: this.getRun(ownerId, existing.run_id) };
    }
    const mode: AnalysisMode = ['basic', 'deep', 'weekly'].includes(body?.mode) ? body.mode : 'basic';
    const trigger = String(body?.trigger ?? 'manual');
    const workspaceId = this.primaryWorkspace(ownerId, body?.workspace_id ? String(body.workspace_id) : undefined);

    // 先采集计数再报价（后端重算，不信前端 item_count/credits）
    const collected = this.collectItems(ownerId, selected);
    const quote = this.quoteFor(ownerId, mode, collected.unique_count);
    if (typeof body?.budget_credits === 'number' && quote.credits > body.budget_credits) {
      throw new HttpException(
        `预计 ${quote.credits} 积分超过预算护栏 ${body.budget_credits} 积分，未开始、未扣费`, 402);
    }
    if (quote.credits > 0 && Number(this.billing.balance(ownerId).credits ?? 0) < quote.credits) {
      throw new HttpException('积分不足，未开始、未扣费；可先充值或等每月免费次数', 402);
    }

    const runId = uid();
    const steps = ANALYSIS_STEPS.map((st) => ({ ...st, status: 'pending', detail: '' }));
    this.db.run(
      `INSERT INTO analysis_runs
       (id,owner_id,workspace_id,trigger,mode,status,current_step,steps_json,scope_json,
        item_count,quote_credits,charged_credits,channel,degraded_json,started_at,created_at)
       VALUES (?,?,?,?,?,'running','collect',?,?,?,?,0,?,?,?,?)`,
      runId, ownerId, workspaceId, trigger, mode, JSON.stringify(steps),
      JSON.stringify(selected), collected.unique_count, quote.credits, quote.channel,
      JSON.stringify(collected.degraded), now(), now(),
    );
    this.audit(ownerId, 'run_started', {
      run_id: runId, trigger, mode, scope_leaf_ids: selected,
      item_count: collected.unique_count, quote_credits: quote.credits, channel: quote.channel,
      sensitive_leaf_ids: check.sensitive,
    });
    const state = { run_id: runId, cancelled: false };
    this.running.set(ownerId, state);
    // 后台跑五步，接口立即返回进度句柄（进度落库，前端轮询）
    void this.executeRun(ownerId, runId, workspaceId, mode, collected, quote, state)
      .catch((e) => this.logger.error(`analysis run ${runId} crashed: ${e?.message ?? e}`))
      .finally(() => { if (this.running.get(ownerId)?.run_id === runId) this.running.delete(ownerId); });
    return { merged: false, quote, run: this.getRun(ownerId, runId) };
  }

  cancelRun(ownerId: string, runId: string) {
    const r: any = this.db.get('SELECT * FROM analysis_runs WHERE id=? AND owner_id=?', runId, ownerId);
    if (!r) throw new NotFoundException('分析运行不存在');
    const running = this.running.get(ownerId);
    if (running?.run_id === runId) running.cancelled = true;
    if (r.status === 'running') {
      this.db.run(
        "UPDATE analysis_runs SET status='cancelled', finished_at=?, error='用户取消，未跑部分不扣费' WHERE id=? AND owner_id=?",
        now(), runId, ownerId);
      this.audit(ownerId, 'run_cancelled', { run_id: runId });
    }
    return this.getRun(ownerId, runId);
  }

  private setStep(runId: string, key: string, status: string, detail = '') {
    const r: any = this.db.get('SELECT steps_json FROM analysis_runs WHERE id=?', runId);
    const steps = safeJson(r?.steps_json, []);
    for (const st of steps) if (st.key === key) { st.status = status; if (detail) st.detail = detail; }
    this.db.run(
      'UPDATE analysis_runs SET steps_json=?, current_step=? WHERE id=?',
      JSON.stringify(steps), key, runId);
  }

  private async executeRun(
    ownerId: string, runId: string, workspaceId: string, mode: AnalysisMode,
    collected: ReturnType<AnalysisService['collectItems']>, quote: any,
    state: { cancelled: boolean },
  ) {
    const tick = () => new Promise((res) => setTimeout(res, 350));
    const checkCancel = () => {
      if (state.cancelled) throw new Error('__cancelled__');
      const s = this.settingsRow(ownerId);
      if (!s.allow_analysis) throw new Error('__revoked__');
    };
    try {
      // 1 采集（已在 startRun 完成计数，这里落增量哈希）
      this.setStep(runId, 'collect', 'running', `授权范围 ${collected.unique_count} 条`);
      await tick(); checkCancel();
      const hash = itemsContentHash(collected.items.filter((i) => i.source_kind !== 'hotspot'));
      let incrementalNew = 0;
      for (const it of collected.items) {
        const h = sha256(`${it.title}\n${it.body}`);
        const prev: any = this.db.get(
          'SELECT content_hash FROM analysis_item_hashes WHERE owner_id=? AND item_key=?',
          ownerId, it.item_key);
        if (!prev || prev.content_hash !== h) incrementalNew++;
        this.db.run(
          `INSERT INTO analysis_item_hashes (owner_id,item_key,content_hash,leaf_id,seen_at)
           VALUES (?,?,?,?,?) ON CONFLICT(owner_id,item_key) DO UPDATE SET
             content_hash=excluded.content_hash, leaf_id=excluded.leaf_id, seen_at=excluded.seen_at`,
          ownerId, it.item_key, h, it.leaf_id, now());
      }
      this.db.run('UPDATE analysis_runs SET content_hash=? WHERE id=?', hash, runId);
      this.setStep(runId, 'collect', 'done',
        `${collected.unique_count} 条，新增/变更 ${incrementalNew} 条${collected.degraded.length ? `，降级跳过 ${collected.degraded.length} 项` : ''}`);

      // 2 蒸馏
      this.setStep(runId, 'distill', 'running', '规则蒸馏六类画像（无 AI 不假装智能）');
      await tick(); checkCancel();
      const negated = new Set((this.db.all(
        'SELECT dedupe_key FROM analysis_negations WHERE owner_id=?', ownerId) as any[])
        .map((r) => String(r.dedupe_key)));
      const { drafts, themes } = distillProfile(collected.items, { negated_keys: negated });
      let profileAdded = 0; let profileUpdated = 0;
      for (const d of drafts) {
        const prev: any = this.db.get(
          'SELECT id,user_edited,status FROM analysis_profile_items WHERE owner_id=? AND dedupe_key=?',
          ownerId, d.dedupe_key);
        if (prev?.user_edited) continue; // 用户改过的口径优先，蒸馏不覆盖
        if (prev) {
          this.db.run(
            `UPDATE analysis_profile_items SET content=?,evidence_json=?,confidence=?,
             confidence_level=?,source_hashes_json=?,updated_at=? WHERE id=? AND owner_id=?`,
            d.content, JSON.stringify(d.evidence), d.confidence, d.confidence_level,
            JSON.stringify(d.source_hashes), now(), prev.id, ownerId);
          profileUpdated++;
        } else {
          this.db.run(
            `INSERT INTO analysis_profile_items
             (id,owner_id,category,content,evidence_json,confidence,confidence_level,status,
              dedupe_key,source_hashes_json,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
            uid(), ownerId, d.category, d.content, JSON.stringify(d.evidence),
            d.confidence, d.confidence_level, d.status, d.dedupe_key,
            JSON.stringify(d.source_hashes), now(), now());
          profileAdded++;
        }
      }
      this.setStep(runId, 'distill', 'done',
        `画像新增 ${profileAdded} 条、更新 ${profileUpdated} 条，中置信待确认不自动生效`);

      // 3 交叉
      this.setStep(runId, 'cross', 'running', '画像 × 热点 × 对标');
      await tick(); checkCancel();
      const negatedThemes = (this.db.all(
        'SELECT content_snapshot FROM analysis_negations WHERE owner_id=?', ownerId) as any[])
        .map((r) => String(r.content_snapshot ?? ''));
      const cross = crossAnalysis({
        themes,
        own_items: collected.items,
        hotspots: collected.items.filter((i) => i.source_kind === 'hotspot'),
        benchmark: collected.items.filter((i) => i.source_kind === 'benchmark'),
        negated_themes: negatedThemes,
      });
      this.setStep(runId, 'cross', 'done',
        `机会 ${cross.filter((c) => c.kind === 'opportunity').length}、缺口 ${cross.filter((c) => c.kind.startsWith('gap')).length}、风险 ${cross.filter((c) => c.kind === 'risk').length}`);

      // 4 简报
      this.setStep(runId, 'brief', 'running', '结论先行：主推 1 条 + 备选三分工 + 别发清单');
      await tick(); checkCancel();
      const topics = buildTopics(cross, themes, collected.items);
      const style = styleReport(
        collected.items.filter((i) => ['knowledge', 'publish'].includes(i.source_kind)),
        collected.items.filter((i) => i.source_kind === 'publish'),
      );
      const gaps = cross.filter((c) => c.kind.startsWith('gap') || c.kind === 'risk');
      const briefId = uid();
      const previousTopics = this.previousTopicOutcomes(ownerId, workspaceId);
      const decision = buildDecisionBrief({
        topics, cross,
        items: collected.items.filter((i) => i.source_kind !== 'hotspot'),
        previous_topics: previousTopics,
        inventory: {
          library_count: collected.items.filter((i) => i.source_kind === 'library').length || null,
          ready_count: previousTopics.filter(
            (t) => t.status === 'joined_library' && !t.published).length,
          published_count: collected.items.filter((i) => i.source_kind === 'publish').length,
        },
        style_deviations: style.deviations,
      });
      const conclusion = decision.headline
        || buildConclusion(topics, cross, collected.items.length);
      this.db.run(
        `INSERT INTO analysis_briefs
         (id,owner_id,run_id,conclusion,topics_json,gaps_json,cross_json,style_json,completeness_json,decision_json,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        briefId, ownerId, runId, conclusion, JSON.stringify(topics), JSON.stringify(gaps),
        JSON.stringify(cross), JSON.stringify(style),
        JSON.stringify({
          ...collected.completeness,
          incremental_new: incrementalNew,
          deep: mode === 'deep' ? this.deepExtras(collected.items) : null,
        }),
        JSON.stringify(decision),
        now(),
      );
      this.setStep(runId, 'brief', 'done', `今日作战简报已生成：主推 1 条、备选 ${decision.backup_topics.length} 条、别发 ${decision.avoid_list.length} 条`);

      // 5 回流：效果对账（上轮选题采纳/发布表现 vs 预测）+ 回写规则触发（已授权时）
      this.setStep(runId, 'feedback', 'running', '效果对账与产物沉淀');
      await tick(); checkCancel();
      const reconciliation = this.reconcileTopics(ownerId, workspaceId);
      let writebackNote = '回写未授权，未强写（可在授权范围里开启回写授权）';
      const settings = this.settingsRow(ownerId);
      if (settings.writeback_enabled) {
        const wb = await this.writebackProfile(ownerId).catch((e: any) => ({
          ok: false, message: String(e?.message ?? e),
        }));
        writebackNote = wb.ok ? `画像正本已回写 Obsidian：${(wb as any).path}` : `回写失败明示：${(wb as any).message}`;
      }
      this.setStep(runId, 'feedback', 'done',
        `对账 ${reconciliation.length} 条；${writebackNote}`);

      // 成功才扣费（幂等 reference=run_id），失败/取消不扣
      let charged = 0;
      if (quote.credits > 0) {
        this.billing.charge(
          'knowledge_analysis', `用户授权分析（${mode === 'deep' ? '深度蒸馏' : mode === 'weekly' ? '本周作战简报' : '基础分析'}）`,
          quote.credits, runId, workspaceId, ownerId,
          { run_id: runId, mode, item_count: collected.unique_count, channel: quote.channel },
        );
        charged = quote.credits;
      }
      this.db.run(
        `UPDATE analysis_runs SET status='succeeded', current_step='feedback', brief_id=?,
         charged_credits=?, finished_at=? WHERE id=? AND owner_id=?`,
        briefId, charged, now(), runId, ownerId);
      this.audit(ownerId, 'run_succeeded', {
        run_id: runId, mode, item_count: collected.unique_count,
        charged_credits: charged, channel: quote.channel, brief_id: briefId,
        profile_added: profileAdded, profile_updated: profileUpdated,
      });
      this.realtime?.notify('user', ownerId, {
        level: 'success', title: '今日作战简报已生成',
        body: conclusion.slice(0, 120), refType: 'analysis_brief', refId: briefId,
      });
      this.appendAssistantMessage(ownerId, workspaceId,
        `分析跑完了：${conclusion} 今日简报在「今日简报」页；画像降为后台燃料，在「系统对你的理解」折叠区可改可删。`);
    } catch (e: any) {
      const cancelled = e?.message === '__cancelled__' || e?.message === '__revoked__';
      this.db.run(
        `UPDATE analysis_runs SET status=?, finished_at=?, error=?, charged_credits=0
         WHERE id=? AND owner_id=? AND status='running'`,
        cancelled ? 'cancelled' : 'failed', now(),
        cancelled ? (e.message === '__revoked__' ? '授权已撤回，分析即停，未扣费' : '用户取消，未扣费')
          : `分析失败未扣费：${String(e?.message ?? e).slice(0, 200)}`,
        runId, ownerId);
      this.audit(ownerId, cancelled ? 'run_cancelled' : 'run_failed', {
        run_id: runId, error: String(e?.message ?? e).slice(0, 200),
      });
      if (!cancelled) throw e;
    }
  }

  /** P2 深度蒸馏附加产物：向量未配诚实降级关键词并明示 */
  private deepExtras(items: AnalysisItem[]) {
    const embedding = this.embeddingState();
    const vectorCount = this.count(
      'SELECT COUNT(*) AS n FROM knowledge_index_entries WHERE vector_json IS NOT NULL') ?? 0;
    return {
      semantic_mode: embedding.configured && vectorCount > 0 ? 'vector' : 'keyword',
      semantic_note: embedding.configured && vectorCount > 0
        ? '网关 embedding 已配置且索引含向量，语义聚类可用'
        : '网关 embedding 未配置或索引无向量，深度蒸馏诚实降级关键词聚类，不假装语义',
      evolution_timeline: evolutionTimeline(items.filter((i) => i.source_kind !== 'hotspot')),
      merged_themes: mergedThemes(items.filter((i) => i.source_kind !== 'hotspot')),
    };
  }

  /** 上轮推荐对账输入：最新一份旧简报的选题 vs 实际加入/发布/指标 */
  private previousTopicOutcomes(ownerId: string, workspaceId: string) {
    const prev: any = this.db.get(
      'SELECT id,topics_json FROM analysis_briefs WHERE owner_id=? ORDER BY created_at DESC LIMIT 1',
      ownerId);
    if (!prev) return [];
    const topics: BriefTopic[] = safeJson(prev.topics_json, []);
    return topics.map((t) => {
      const src: any = t.source_id
        ? this.db.get('SELECT likes FROM sources WHERE id=?', t.source_id) : null;
      const thread: any = workspaceId && t.source_id ? this.db.get(
        'SELECT publish FROM content_threads WHERE workspace_id=? AND source_id=? LIMIT 1',
        workspaceId, t.source_id) : null;
      return {
        title: t.title, status: t.status,
        published: !!(thread && thread.publish && thread.publish !== '{}'),
        predicted_likes: t.predicted_likes ?? null,
        actual_likes: src?.likes ?? null,
      };
    });
  }

  /** 效果对账：已加入素材库的选题，后续发布表现 vs 预测，写进下轮简报依据 */
  private reconcileTopics(ownerId: string, workspaceId: string) {
    const briefs = this.db.all(
      'SELECT id,topics_json FROM analysis_briefs WHERE owner_id=? ORDER BY created_at DESC LIMIT 5',
      ownerId) as any[];
    const out: any[] = [];
    for (const b of briefs) {
      const topics: BriefTopic[] = safeJson(b.topics_json, []);
      for (const t of topics) {
        if (t.status !== 'joined_library' || !t.source_id) continue;
        const src: any = this.db.get(
          'SELECT likes,reads FROM sources WHERE id=?', t.source_id);
        const thread: any = workspaceId ? this.db.get(
          'SELECT id,publish,review FROM content_threads WHERE workspace_id=? AND source_id=? LIMIT 1',
          workspaceId, t.source_id) : null;
        out.push({
          topic_key: t.topic_key, title: t.title,
          predicted_likes: t.predicted_likes,
          actual_likes: src?.likes ?? null,
          actual_reads: src?.reads ?? null,
          published: !!(thread && thread.publish && thread.publish !== '{}'),
          note: src?.likes == null
            ? '实际互动指标缺失，对账待数据回流，不假零'
            : `预测 ${t.predicted_likes ?? '无'} vs 实际点赞 ${src.likes}`,
        });
      }
    }
    return out;
  }

  private appendAssistantMessage(ownerId: string, workspaceId: string, content: string) {
    try {
      if (!this.tableExists('assistant_conversations') || !this.tableExists('assistant_messages')) return;
      let conv: any = this.db.get(
        "SELECT id FROM assistant_conversations WHERE surface='user' AND owner_id=? ORDER BY created_at ASC LIMIT 1",
        ownerId);
      if (!conv) {
        const id = uid();
        this.db.run(
          `INSERT INTO assistant_conversations (id,surface,owner_id,workspace_id,title,created_at,updated_at)
           VALUES (?,'user',?,?,'我的 Agent',?,?)`, id, ownerId, workspaceId, now(), now());
        conv = { id };
      }
      this.db.run(
        `INSERT INTO assistant_messages
         (id,conversation_id,surface,owner_id,workspace_id,role,content,run_id,payload_json,created_at)
         VALUES (?,?,'user',?,?,'assistant',?,'',?,?)`,
        uid(), conv.id, ownerId, workspaceId, content.slice(0, 8000),
        JSON.stringify({ kind: 'analysis_brief' }), now());
    } catch { /* 助手回写失败不拖垮分析 */ }
  }

  /* ---------------- 画像 CRUD / 导出 ---------------- */

  listProfile(ownerId: string) {
    this.ensureTables();
    const rows = this.db.all(
      `SELECT * FROM analysis_profile_items WHERE owner_id=?
       ORDER BY category, confidence DESC, updated_at DESC`, ownerId) as any[];
    return {
      categories: PROFILE_CATEGORIES,
      items: rows.map((r) => this.profileView(r)),
      negations: (this.db.all(
        'SELECT id,content_snapshot,reason,created_at FROM analysis_negations WHERE owner_id=? ORDER BY created_at DESC',
        ownerId) as any[]).map((r) => ({
        id: r.id, content: r.content_snapshot, reason: r.reason, created_at: r.created_at,
      })),
    };
  }

  private profileView(r: any) {
    return {
      id: r.id, category: r.category, category_label: categoryLabel(r.category),
      content: r.content, evidence: safeJson(r.evidence_json, []),
      confidence: r.confidence, confidence_level: r.confidence_level,
      status: r.status, user_edited: !!r.user_edited,
      created_at: r.created_at, updated_at: r.updated_at,
    };
  }

  updateProfileItem(ownerId: string, id: string, body: any) {
    const row: any = this.db.get(
      'SELECT * FROM analysis_profile_items WHERE id=? AND owner_id=?', id, ownerId);
    if (!row) throw new NotFoundException('画像条目不存在');
    if (body?.action === 'confirm') {
      this.db.run(
        "UPDATE analysis_profile_items SET status='active', updated_at=? WHERE id=? AND owner_id=?",
        now(), id, ownerId);
      this.audit(ownerId, 'profile_confirmed', { id, category: row.category });
    } else if (typeof body?.content === 'string' && body.content.trim()) {
      this.db.run(
        `UPDATE analysis_profile_items SET content=?, user_edited=1, status='active', updated_at=?
         WHERE id=? AND owner_id=?`,
        body.content.trim().slice(0, 1000), now(), id, ownerId);
      this.audit(ownerId, 'profile_edited', { id, category: row.category });
    } else {
      throw new BadRequestException('传 action=confirm 确认生效，或 content 改写条目');
    }
    const updated: any = this.db.get(
      'SELECT * FROM analysis_profile_items WHERE id=? AND owner_id=?', id, ownerId);
    return this.profileView(updated);
  }

  deleteProfileItem(ownerId: string, id: string) {
    const row: any = this.db.get(
      'SELECT * FROM analysis_profile_items WHERE id=? AND owner_id=?', id, ownerId);
    if (!row) throw new NotFoundException('画像条目不存在');
    this.db.run('DELETE FROM analysis_profile_items WHERE id=? AND owner_id=?', id, ownerId);
    // 否定清单：下次蒸馏不许悄悄加回同一条
    this.db.run(
      `INSERT OR IGNORE INTO analysis_negations (id,owner_id,dedupe_key,content_snapshot,reason,created_at)
       VALUES (?,?,?,?,?,?)`,
      uid(), ownerId, row.dedupe_key, row.content, '用户删除', now());
    this.audit(ownerId, 'profile_deleted', { id, category: row.category });
    return { deleted: 1, negation_recorded: true, message: '已删除并记入否定清单，下次蒸馏不会加回' };
  }

  clearProfile(ownerId: string) {
    const rows = this.db.all(
      'SELECT dedupe_key,content FROM analysis_profile_items WHERE owner_id=?', ownerId) as any[];
    for (const r of rows) {
      this.db.run(
        `INSERT OR IGNORE INTO analysis_negations (id,owner_id,dedupe_key,content_snapshot,reason,created_at)
         VALUES (?,?,?,?,?,?)`,
        uid(), ownerId, r.dedupe_key, r.content, '用户删除全部画像', now());
    }
    const deleted = Number((this.db.run(
      'DELETE FROM analysis_profile_items WHERE owner_id=?', ownerId) as any)?.changes ?? 0);
    this.audit(ownerId, 'profile_cleared', { deleted });
    return { deleted, message: `画像已删除 ${deleted} 条并报数，否定清单保留防加回` };
  }

  exportProfile(ownerId: string, format: string) {
    const profile = this.listProfile(ownerId).items;
    const brief = this.latestBrief(ownerId);
    const exportedAt = now();
    if (format === 'json') {
      return {
        format: 'json', exported_at: exportedAt,
        profile, brief,
        watermark: '元弈梦媒 · 用户授权分析导出',
      };
    }
    return {
      format: 'markdown', exported_at: exportedAt,
      content: exportProfileMarkdown({
        profile: profile.map((p: any) => ({ ...p })),
        brief: brief ? { conclusion: brief.conclusion, topics: brief.topics, created_at: brief.created_at } : null,
        exported_at: exportedAt,
      }),
    };
  }

  /* ---------------- 简报 / 选题进素材库 ---------------- */

  private briefView(r: any) {
    const topics = (safeJson(r.topics_json, []) as any[]).map((t) => ({
      ...t,
      joined_library: t.status === 'joined_library',
      ignored: t.status === 'ignored',
    }));
    const cross = safeJson(r.cross_json, []);
    const style = safeJson(r.style_json, {});
    const decision = safeJson(r.decision_json, null) ?? buildDecisionBrief({
      topics: topics as BriefTopic[], cross, items: [],
      style_deviations: style.deviations ?? [],
    });
    return {
      id: r.id, run_id: r.run_id, conclusion: r.conclusion,
      topics,
      decision_brief: decision,
      main_topic: decision.main_topic,
      main_topics: decision.main_topic ? [decision.main_topic] : [],
      backup_topics: decision.backup_topics,
      avoid_list: decision.avoid_list,
      gaps: safeJson(r.gaps_json, []),
      cross,
      // 风格只留偏离点，不再回分数
      style_report: {
        sample_count: style.sample_count ?? 0,
        deviations: style.deviations ?? [],
        note: style.note ?? '',
      },
      completeness: safeJson(r.completeness_json, {}),
      created_at: r.created_at,
    };
  }

  latestBrief(ownerId: string) {
    this.ensureTables();
    const r: any = this.db.get(
      'SELECT * FROM analysis_briefs WHERE owner_id=? ORDER BY created_at DESC LIMIT 1', ownerId);
    return r ? this.briefView(r) : null;
  }

  listBriefs(ownerId: string, limit = 10) {
    const rows = this.db.all(
      'SELECT * FROM analysis_briefs WHERE owner_id=? ORDER BY created_at DESC LIMIT ?',
      ownerId, Math.max(1, Math.min(50, limit))) as any[];
    return { briefs: rows.map((r) => this.briefView(r)) };
  }

  /** 选题一键进素材库：落 sources saved=1，理由带出处可回查；重复加入幂等 */
  joinTopicToLibrary(ownerId: string, briefId: string, topicKey: string, body: any = {}) {
    const brief: any = this.db.get(
      'SELECT * FROM analysis_briefs WHERE id=? AND owner_id=?', briefId, ownerId);
    if (!brief) throw new NotFoundException('简报不存在');
    const topics: BriefTopic[] = safeJson(brief.topics_json, []);
    const topic = topics.find((t) => t.topic_key === topicKey);
    if (!topic) throw new NotFoundException('选题不存在');
    if (topic.status === 'joined_library' && topic.source_id) {
      return { joined: true, duplicate: true, source_id: topic.source_id, topic };
    }
    const workspaceId = this.primaryWorkspace(ownerId, body?.workspace_id ? String(body.workspace_id) : undefined);
    if (!workspaceId) throw new BadRequestException('没有可用工作台，先创建工作台再加入素材库');
    const sourceId = uid();
    const evidenceText = topic.evidence
      .map((e) => `- ${e.source_label}《${e.title}》${e.excerpt ? `「${e.excerpt}」` : ''}`).join('\n');
    this.db.run(
      `INSERT INTO sources
       (id,workspace_id,platform,title,author,url,kind,fulltext,saved,saved_at,saved_from,created_at,form,digest)
       VALUES (?,?,?,?,'',?, 'topic',?,1,?,'analysis_brief',?,?,?)`,
      sourceId, workspaceId, 'analysis', topic.title,
      `analysis://brief/${briefId}/${topicKey}`,
      `选题理由：${topic.reason}\n\n出处：\n${evidenceText || '（主题厚料补位，无单条出处）'}`,
      now(), now(), topic.suggested_form, topic.reason.slice(0, 300),
    );
    topic.status = 'joined_library';
    topic.source_id = sourceId;
    this.db.run(
      'UPDATE analysis_briefs SET topics_json=? WHERE id=? AND owner_id=?',
      JSON.stringify(topics), briefId, ownerId);
    this.audit(ownerId, 'topic_joined_library', { brief_id: briefId, topic_key: topicKey, source_id: sourceId });
    return { joined: true, duplicate: false, source_id: sourceId, workspace_id: workspaceId, topic };
  }

  ignoreTopic(ownerId: string, briefId: string, topicKey: string) {
    const brief: any = this.db.get(
      'SELECT * FROM analysis_briefs WHERE id=? AND owner_id=?', briefId, ownerId);
    if (!brief) throw new NotFoundException('简报不存在');
    const topics: BriefTopic[] = safeJson(brief.topics_json, []);
    const topic = topics.find((t) => t.topic_key === topicKey);
    if (!topic) throw new NotFoundException('选题不存在');
    topic.status = 'ignored';
    this.db.run(
      'UPDATE analysis_briefs SET topics_json=? WHERE id=? AND owner_id=?',
      JSON.stringify(topics), briefId, ownerId);
    this.audit(ownerId, 'topic_ignored', { brief_id: briefId, topic_key: topicKey });
    return { ignored: true, topic };
  }

  /* ---------------- 定时周报（P1） ---------------- */

  updateWeekly(ownerId: string, body: any) {
    const s = this.settingsRow(ownerId);
    if (body?.enabled && !s.allow_analysis) {
      throw new ForbiddenException('先开启允许分析授权，才能开本周作战简报定时');
    }
    const day = Math.max(1, Math.min(7, Math.floor(Number(body?.day ?? s.weekly_day ?? 1)) || 1));
    const time = /^\d{1,2}:\d{2}$/.test(String(body?.time ?? ''))
      ? String(body.time) : String(s.weekly_time ?? '08:00');
    const quietStart = /^\d{1,2}:\d{2}$/.test(String(body?.quiet_start ?? ''))
      ? String(body.quiet_start) : String(s.quiet_start ?? '22:00');
    const quietEnd = /^\d{1,2}:\d{2}$/.test(String(body?.quiet_end ?? ''))
      ? String(body.quiet_end) : String(s.quiet_end ?? '08:00');
    const enabled = typeof body?.enabled === 'boolean' ? body.enabled : !!s.weekly_enabled;
    const next = enabled ? nextWeeklyRun(day, time).toISOString() : null;
    this.applyPatch(ownerId, {
      weekly_enabled: enabled ? 1 : 0,
      weekly_day: day, weekly_time: time,
      quiet_start: quietStart, quiet_end: quietEnd,
      weekly_paused: body?.resume ? 0 : Number(s.weekly_paused ?? 0),
      weekly_fail_streak: body?.resume ? 0 : Number(s.weekly_fail_streak ?? 0),
      next_weekly_at: next,
    });
    this.audit(ownerId, 'weekly_updated', { enabled, day, time, quiet_start: quietStart, quiet_end: quietEnd });
    return { weekly: this.weeklyView(this.settingsRow(ownerId)) };
  }

  /** 调度入口（每分钟）：到期、非静默、增量有变化才跑；连续失败 3 次暂停明示 */
  async runDueWeekly(nowDate = new Date()) {
    this.ensureTables();
    let rows: any[] = [];
    try {
      rows = this.db.all(
        `SELECT * FROM analysis_settings
         WHERE weekly_enabled=1 AND allow_analysis=1 AND COALESCE(weekly_paused,0)=0
           AND next_weekly_at IS NOT NULL AND next_weekly_at<=?`,
        nowDate.toISOString()) as any[];
    } catch { return { due: 0 }; }
    let ran = 0; let skipped = 0;
    for (const s of rows) {
      const ownerId = String(s.owner_id);
      if (inQuietHours(nowDate, String(s.quiet_start ?? '22:00'), String(s.quiet_end ?? '08:00'))) {
        // 静默时段顺延到静默结束，不半夜推
        const [h, m] = String(s.quiet_end ?? '08:00').split(':').map(Number);
        const next = new Date(nowDate);
        next.setHours(h || 8, m || 0, 0, 0);
        if (next.getTime() <= nowDate.getTime()) next.setDate(next.getDate() + 1);
        this.applyPatch(ownerId, { next_weekly_at: next.toISOString() });
        skipped++;
        continue;
      }
      const selected: string[] = safeJson(s.selected_leaf_ids_json, []);
      const collected = this.collectItems(ownerId, selected);
      const hash = itemsContentHash(collected.items.filter((i) => i.source_kind !== 'hotspot'));
      const lastRun: any = this.db.get(
        "SELECT content_hash FROM analysis_runs WHERE owner_id=? AND status='succeeded' ORDER BY created_at DESC LIMIT 1",
        ownerId);
      const nextWeekly = nextWeeklyRun(Number(s.weekly_day ?? 1), String(s.weekly_time ?? '08:00'),
        new Date(nowDate.getTime() + 60_000)).toISOString();
      if (lastRun?.content_hash && lastRun.content_hash === hash) {
        // 增量跳过 0 成本，不假跑
        this.applyPatch(ownerId, { last_weekly_at: now(), next_weekly_at: nextWeekly });
        this.audit(ownerId, 'weekly_skipped_no_change', { item_count: collected.unique_count });
        this.realtime?.notify('user', ownerId, {
          level: 'info', title: '本周作战简报已跳过',
          body: '授权范围无新数据，本轮跳过 0 成本，不假跑。', refType: 'analysis_weekly',
        });
        skipped++;
        continue;
      }
      try {
        await this.startRun(ownerId, { mode: 'weekly', trigger: 'weekly' });
        this.applyPatch(ownerId, {
          last_weekly_at: now(), next_weekly_at: nextWeekly, weekly_fail_streak: 0,
        });
        ran++;
      } catch (e: any) {
        const streak = Number(s.weekly_fail_streak ?? 0) + 1;
        const paused = streak >= 3;
        this.applyPatch(ownerId, {
          weekly_fail_streak: streak, weekly_paused: paused ? 1 : 0,
          next_weekly_at: paused ? null : nextWeekly,
        });
        this.audit(ownerId, 'weekly_failed', { streak, paused, error: String(e?.message ?? e).slice(0, 200) });
        this.realtime?.notify('user', ownerId, {
          level: 'warning',
          title: paused ? '本周作战简报已暂停' : '本周作战简报本轮失败',
          body: paused
            ? `连续失败 ${streak} 次已自动暂停，未扣费；到「今日简报」页检查授权与范围后恢复。`
            : `本轮失败未扣费（连续 ${streak} 次）：${String(e?.message ?? e).slice(0, 100)}`,
          refType: 'analysis_weekly',
        });
      }
    }
    return { due: rows.length, ran, skipped };
  }

  /* ---------------- 助手一句话触发（P1 确认卡） ---------------- */

  /** 助手触发先出确认卡（范围+报价+预算护栏），用户确认才跑，产物回对话 */
  assistantTrigger(ownerId: string, body: any = {}) {
    const s = this.settingsRow(ownerId);
    if (!s.allow_analysis) {
      return {
        kind: 'analysis_blocked',
        answer: '允许分析授权还没开，我不能替你开。去「今日简报」页的授权范围里亲手开启并勾选，回来跟我说「分析一下我最近该写什么」就行。',
        confirmation: null,
      };
    }
    const selected: string[] = safeJson(s.selected_leaf_ids_json, []);
    if (!selected.length) {
      return {
        kind: 'analysis_blocked',
        answer: '分析授权开着，但还没勾选范围。去「今日简报」页的授权范围勾至少一项，我再跑。',
        confirmation: null,
      };
    }
    const mode: AnalysisMode = body?.mode === 'deep' ? 'deep' : 'basic';
    const collected = this.collectItems(ownerId, selected);
    const quote = this.quoteFor(ownerId, mode, collected.unique_count);
    const budget = typeof body?.budget_credits === 'number' ? body.budget_credits : 20;
    const id = uid();
    this.db.run(
      `INSERT INTO analysis_confirmations
       (id,owner_id,kind,mode,workspace_id,quote_json,status,expires_at,created_at)
       VALUES (?,?,'assistant_analysis',?,?,?,?,?,?)`,
      id, ownerId, mode, String(body?.workspace_id ?? ''),
      JSON.stringify({ ...quote, item_count: collected.unique_count, budget_credits: budget, scope_leaf_ids: selected }),
      'pending', new Date(Date.now() + 30 * 60_000).toISOString(), now(),
    );
    this.audit(ownerId, 'assistant_confirmation_created', { confirmation_id: id, quote_credits: quote.credits });
    return {
      kind: 'analysis_confirmation',
      answer: quote.credits > budget
        ? `预计 ${quote.credits} 积分，超过预算护栏 ${budget} 积分，我先不跑。确认卡在下面，你可以改预算或取消。`
        : `好，我按你勾选的 ${selected.length} 类范围（约 ${collected.unique_count} 条）跑一遍分析，${quote.channel === 'free' ? '本轮免费' : quote.channel === 'member' ? '会员包含' : `预计 ${quote.credits} 积分`}。确认后我开跑，简报回这个对话。`,
      confirmation: {
        id, mode, quote, item_count: collected.unique_count,
        scope_leaf_ids: selected, budget_credits: budget,
        over_budget: quote.credits > budget,
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    };
  }

  async decideAssistantConfirmation(ownerId: string, id: string, body: any = {}) {
    const row: any = this.db.get(
      'SELECT * FROM analysis_confirmations WHERE id=? AND owner_id=?', id, ownerId);
    if (!row) throw new NotFoundException('确认卡不存在');
    if (row.status !== 'pending') return { ok: false, already_handled: true, status: row.status };
    if (row.expires_at && row.expires_at < now()) {
      this.db.run("UPDATE analysis_confirmations SET status='expired' WHERE id=?", id);
      throw new BadRequestException('确认卡已过期，重新跟助手说一句再跑');
    }
    const approved = body?.approved === true || body?.decision === 'approve';
    this.db.run(
      'UPDATE analysis_confirmations SET status=?, decided_at=? WHERE id=? AND owner_id=?',
      approved ? 'approved' : 'rejected', now(), id, ownerId);
    this.audit(ownerId, approved ? 'assistant_confirmation_approved' : 'assistant_confirmation_rejected',
      { confirmation_id: id });
    if (!approved) return { ok: true, approved: false, message: '已取消，未扣费' };
    const quote = safeJson(row.quote_json, {});
    const budget = typeof body?.budget_credits === 'number'
      ? body.budget_credits : Number(quote.budget_credits ?? 20);
    const result = await this.startRun(ownerId, {
      mode: row.mode, trigger: 'assistant',
      workspace_id: row.workspace_id || undefined, budget_credits: budget,
    });
    return { ok: true, approved: true, ...result };
  }

  /* ---------------- P2：回写 Obsidian / 插件只读消费 ---------------- */

  /**
   * 画像正本回写 Obsidian：需回写授权（writeback_enabled + 连接器 write 档），
   * 未开明示不强写。走既有 obsidianExport 幂等与冲突保护。
   */
  async writebackProfile(ownerId: string) {
    const s = this.settingsRow(ownerId);
    if (!s.writeback_enabled) {
      return { ok: false, message: '画像回写授权未开，未强写；先在授权范围里开启回写授权' };
    }
    const conn = this.knowledgeConnector(ownerId, 'obsidian');
    if (!conn?.enabled) return { ok: false, message: 'Obsidian 未连接，无法回写画像正本' };
    if (!conn.permissions?.write) {
      return { ok: false, message: 'Obsidian 回写档授权未开（连接器 write 档），未强写' };
    }
    const exported = this.exportProfile(ownerId, 'markdown') as any;
    // 回写正本内容须稳定：去掉导出时间戳与重复标题，内容没变二次回写才幂等不另存冲突副本
    const stableContent = String(exported.content ?? '')
      .replace(/^# 我的画像\n+/, '')
      .replace(/^> 导出时间：.*$/m, '> 画像正本 · 回写同步（内容变更才更新，手写段保留）');
    const lastRecord: any = this.db.get(
      `SELECT detail FROM analysis_writeback_records
       WHERE owner_id=? AND target='obsidian' ORDER BY created_at DESC LIMIT 1`, ownerId);
    let previousHash: string | null = null;
    try { previousHash = JSON.parse(String(lastRecord?.detail ?? '{}')).content_hash ?? null; }
    catch { previousHash = null; }
    const result = await obsidianExport({
      vault_path: conn.config.vault_path,
      export_folder: conn.config.export_folder || '元弈梦媒',
      meta: {
        metadream_id: `analysis-profile-${ownerId.slice(0, 8)}`,
        title: '我的画像',
        source_platform: 'metadream',
        source_url: '',
        saved_at: now(),
        saved_from: 'analysis_profile',
        data_type: 'topic_brief',
        written_at: now(),
      },
      content_markdown: stableContent,
      previous_hash: previousHash,
      file_name: sanitizeFileName('我的画像'),
    });
    this.db.run(
      'INSERT INTO analysis_writeback_records (id,owner_id,target,path,status,detail,created_at) VALUES (?,?,?,?,?,?,?)',
      uid(), ownerId, 'obsidian', result.path, result.conflict ? 'conflict_copy' : 'ok',
      JSON.stringify({ message: result.message, content_hash: result.content_hash }), now());
    this.audit(ownerId, 'profile_writeback', { path: result.path, conflict: result.conflict });
    return { ok: true, path: result.path, conflict: result.conflict, message: result.message };
  }

  /**
   * 自制插件只读消费画像：能力声明 profile.read + 用户逐插件授权 + 审计。
   * 插件不得读分析原始数据，只拿画像结论（active 条目）。
   */
  pluginProfileAccess(ownerId: string, pluginId: string) {
    this.ensureTables();
    const manifest: any = this.tableExists('plugin_custom_manifests')
      ? this.db.get(
        `SELECT manifest_json FROM plugin_custom_manifests
         WHERE owner_user_id=? AND plugin_id=?`, ownerId, pluginId)
      : null;
    const declared = (() => {
      if (!manifest) return false;
      const m = safeJson(manifest.manifest_json, {});
      const caps: string[] = [
        ...(m.capabilities ?? []),
        ...(m.declarative?.system_capabilities ?? []),
        ...(m.script?.system_capabilities ?? []),
        ...(m.permissions ?? []),
      ].map(String);
      return caps.includes('profile.read');
    })();
    const grant: any = this.db.get(
      `SELECT enabled FROM analysis_plugin_grants
       WHERE owner_id=? AND plugin_id=? AND capability='profile.read'`,
      ownerId, pluginId);
    return {
      plugin_id: pluginId,
      capability: 'profile.read',
      declared,
      authorized: !!grant?.enabled,
      note: !manifest ? '未找到该自制插件（或不属于你）'
        : !declared ? '插件未声明 profile.read 能力，不能消费画像'
          : grant?.enabled ? '已授权只读消费画像结论，原始数据不可读'
            : '已声明能力，等你逐插件授权',
    };
  }

  setPluginProfileGrant(ownerId: string, pluginId: string, enabled: boolean) {
    const access = this.pluginProfileAccess(ownerId, pluginId);
    if (enabled && !access.declared) {
      throw new ForbiddenException('插件未声明 profile.read 能力，不能授权消费画像');
    }
    this.db.run(
      `INSERT INTO analysis_plugin_grants (owner_id,plugin_id,capability,enabled,created_at,updated_at)
       VALUES (?,?, 'profile.read',?,?,?)
       ON CONFLICT(owner_id,plugin_id,capability) DO UPDATE SET
         enabled=excluded.enabled, updated_at=excluded.updated_at`,
      ownerId, pluginId, enabled ? 1 : 0, now(), now());
    this.audit(ownerId, enabled ? 'plugin_profile_granted' : 'plugin_profile_revoked', { plugin_id: pluginId });
    return this.pluginProfileAccess(ownerId, pluginId);
  }

  readProfileForPlugin(ownerId: string, pluginId: string) {
    const access = this.pluginProfileAccess(ownerId, pluginId);
    if (!access.declared || !access.authorized) {
      this.audit(ownerId, 'plugin_profile_read_denied', { plugin_id: pluginId, declared: access.declared });
      throw new ForbiddenException(access.note);
    }
    const s = this.settingsRow(ownerId);
    if (!s.allow_analysis && !s.profile_readonly) {
      throw new ForbiddenException('允许分析授权已撤回，插件不能再读画像');
    }
    const items = (this.db.all(
      `SELECT category,content,confidence_level,updated_at FROM analysis_profile_items
       WHERE owner_id=? AND status='active' ORDER BY category, confidence DESC`, ownerId) as any[])
      .map((r) => ({
        category: r.category, category_label: categoryLabel(r.category),
        content: r.content, confidence_level: r.confidence_level, updated_at: r.updated_at,
      }));
    this.audit(ownerId, 'plugin_profile_read', { plugin_id: pluginId, item_count: items.length });
    return { plugin_id: pluginId, capability: 'profile.read', items, item_count: items.length };
  }

  /* ---------------- 审计 / 管理端聚合 ---------------- */

  listAudit(ownerId: string, limit = 50) {
    const rows = this.db.all(
      'SELECT * FROM analysis_audit_logs WHERE owner_id=? ORDER BY created_at DESC LIMIT ?',
      ownerId, Math.max(1, Math.min(200, limit))) as any[];
    return {
      logs: rows.map((r) => ({
        id: r.id, action: r.action, detail: safeJson(r.detail_json, {}), created_at: r.created_at,
      })),
    };
  }

  /** 管理端只可聚合数：开启人数、运行次数、渠道分布；绝不回画像/简报内容 */
  adminAggregate() {
    this.ensureTables();
    return {
      allow_analysis_users: this.count(
        'SELECT COUNT(*) AS n FROM analysis_settings WHERE allow_analysis=1') ?? 0,
      weekly_enabled_users: this.count(
        'SELECT COUNT(*) AS n FROM analysis_settings WHERE weekly_enabled=1') ?? 0,
      runs_total: this.count('SELECT COUNT(*) AS n FROM analysis_runs') ?? 0,
      runs_succeeded: this.count(
        "SELECT COUNT(*) AS n FROM analysis_runs WHERE status='succeeded'") ?? 0,
      runs_failed: this.count(
        "SELECT COUNT(*) AS n FROM analysis_runs WHERE status='failed'") ?? 0,
      charged_credits_total: this.count(
        'SELECT COALESCE(SUM(charged_credits),0) AS n FROM analysis_runs') ?? 0,
      by_channel: (this.db.all(
        'SELECT channel, COUNT(*) AS n FROM analysis_runs GROUP BY channel') as any[])
        .map((r) => ({ channel: r.channel, count: Number(r.n) })),
      note: '管理端只看聚合运营数，不看用户画像与简报内容',
    };
  }

  /** 供助手上下文引用：授权开才给 active 画像摘要，撤回即不再引用 */
  profileForAssistant(ownerId: string) {
    const s = this.settingsRow(ownerId);
    if (!s.allow_analysis) return { available: false, reason: '允许分析授权未开，助手不引用画像', items: [] };
    const items = (this.db.all(
      `SELECT category,content,evidence_json FROM analysis_profile_items
       WHERE owner_id=? AND status='active' ORDER BY confidence DESC LIMIT 12`, ownerId) as any[])
      .map((r) => ({
        category: r.category, category_label: categoryLabel(r.category), content: r.content,
        evidence: safeJson(r.evidence_json, []).slice(0, 2),
      }));
    return { available: true, items };
  }

  /** 本地文件存在性小工具（回写路径展示用，避免未使用导入告警） */
  private vaultFileExists(p: string): boolean {
    try { return !!p && fs.existsSync(path.resolve(p)); } catch { return false; }
  }
  voidVaultCheck(ownerId: string) {
    const conn = this.knowledgeConnector(ownerId, 'obsidian');
    return { vault_exists: conn ? this.vaultFileExists(String(conn.config.vault_path ?? '')) : false };
  }
}
