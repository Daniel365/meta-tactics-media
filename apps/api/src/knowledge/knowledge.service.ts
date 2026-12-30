import {
  BadRequestException, ForbiddenException, HttpException, Injectable, Logger, OnModuleInit,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import { SourcesService } from '../sources/sources.service';
import { decryptValue, encryptValue } from '../config-center/dynamic-config.service';
import {
  DEFAULT_PERMISSIONS, ImaClient, KnowledgeError, KnowledgePermissions, KnowledgeProvider,
  KNOWLEDGE_PROVIDERS, SAVED_FROM_BY_PROVIDER, assertConnectorAction, clampLimit,
  detectVaults, excerptOf, larkCreateDocArgv, larkFetchDocArgv, larkMinuteDetailArgv,
  larkSearchDocsArgv, larkSearchMinutesArgv, listVaultFolders, maskSecret,
  normalizePermissions, obsidianExport, obsidianReadNote, obsidianSearch,
  parseFeishuCreatedDoc, parseFeishuDocContent, parseFeishuExternalId,
  parseFeishuMinuteContent, parseFeishuSearchItems, parseLarkJson,
  obsidianListNotes, requireProvider, resolveInsideVault, resolveLarkCliPath, sanitizeConfig, sha256,
  validateFeishuToken, validateReadFolders, validateVaultPath,
} from './knowledge-core';
import {
  MIN_SEARCH_CONFIDENCE, bestParagraph, buildCitedDraft, cosine, crossRank, scoreTerms, termFreq,
  type CitationRef,
} from './knowledge-index';
import {
  RECOMMENDED_RULES, WRITE_DATA_LABELS, WRITE_DATA_TYPES, appendSourceSection,
  normalizeWriteRule, renderNameTemplate, writeIdempotencyKey,
  type WriteDataType, type WriteRuleInput,
} from './knowledge-writeback';

const uid = () => randomUUID().replace(/-/g, '');
const now = () => new Date().toISOString();

interface ConnectorRow {
  owner_id: string; provider: KnowledgeProvider; enabled: number;
  permissions_json: string; config_json: string; updated_at: string;
}
interface ConnectorState {
  provider: KnowledgeProvider; enabled: boolean;
  permissions: KnowledgePermissions; config: Record<string, any>; updated_at: string | null;
}

/**
 * 知识库对接 P0 服务层（Obsidian/飞书/ima）。
 * 能力写在服务层、权限与审计在服务层强制，HTTP 只是薄适配；
 * 将来 MCP/CLI/IM 渠道套同一服务，不返工。管理端不可见用户连接内容。
 * - 配置表 knowledge_connectors（owner 隔离）；ima api_key 经配置中心同一套
 *   AES-256-GCM（CONFIG_MASTER_KEY）加密落库，无主密钥时沿用现有开发期明文
 *   回落并 warn 明示（生产必须配主密钥，见 ENV-CONFIG.md），回显脱敏只写不读。
 * - 回执/索引表 knowledge_receipts：导入/导出留痕（来源、对方 id、链接/路径），
 *   断开连接删该方回执索引，素材库已加入条目保留。
 * - 审计表 knowledge_audit_logs：连接/搜索/导入/导出/断开全落审计，
 *   不落凭证、不落正文全文（搜索只记 query 哈希与条数）。
 */
@Injectable()
export class KnowledgeService implements OnModuleInit {
  private readonly logger = new Logger(KnowledgeService.name);
  private tableReady = false;
  private warnedPlaintext = false;

  constructor(
    private readonly db: StorageService,
    private readonly sources: SourcesService,
  ) {}

  onModuleInit() { this.ensureTables(); }

  ensureTables() {
    if (this.tableReady) return;
    try {
      this.db.db.exec(`
        CREATE TABLE IF NOT EXISTS knowledge_connectors (
          owner_id TEXT NOT NULL, provider TEXT NOT NULL,
          enabled INTEGER DEFAULT 0,
          permissions_json TEXT DEFAULT '{}',
          config_json TEXT DEFAULT '{}',
          updated_at TEXT,
          PRIMARY KEY (owner_id, provider)
        );
        CREATE TABLE IF NOT EXISTS knowledge_receipts (
          id TEXT PRIMARY KEY, owner_id TEXT, provider TEXT, action TEXT,
          external_id TEXT, source_id TEXT, workspace_id TEXT,
          url TEXT, path TEXT, title TEXT, content_hash TEXT,
          detail_json TEXT DEFAULT '{}', created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_receipts_owner
          ON knowledge_receipts(owner_id, provider, external_id);
        CREATE TABLE IF NOT EXISTS knowledge_audit_logs (
          id TEXT PRIMARY KEY, owner_id TEXT, provider TEXT, action TEXT,
          result TEXT, detail_json TEXT DEFAULT '{}', created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_audit_owner
          ON knowledge_audit_logs(owner_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS knowledge_index_entries (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, provider TEXT NOT NULL,
          external_id TEXT NOT NULL, title TEXT, source_url TEXT,
          content_hash TEXT, terms_json TEXT DEFAULT '{}',
          vector_json TEXT, embedding_model TEXT,
          scope_key TEXT, source_id TEXT,
          updated_at TEXT, indexed_at TEXT,
          UNIQUE(owner_id, provider, external_id)
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_index_owner
          ON knowledge_index_entries(owner_id, provider);
        CREATE TABLE IF NOT EXISTS knowledge_citations (
          id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, content_id TEXT,
          workspace_id TEXT, provider TEXT, external_id TEXT, title TEXT,
          source_url TEXT, paragraph_index INTEGER, excerpt TEXT,
          confidence REAL, created_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_knowledge_citations_owner
          ON knowledge_citations(owner_id, content_id);
      `);
      this.tableReady = true;
    } catch (e) {
      this.logger.warn(`knowledge tables init deferred: ${(e as Error).message}`);
    }
  }

  /* ---------------- 配置与状态 ---------------- */

  private row(ownerId: string, provider: KnowledgeProvider): ConnectorRow | undefined {
    this.ensureTables();
    return this.db.get(
      'SELECT * FROM knowledge_connectors WHERE owner_id=? AND provider=?', ownerId, provider,
    ) as ConnectorRow | undefined;
  }

  private state(ownerId: string, provider: KnowledgeProvider): ConnectorState {
    const row = this.row(ownerId, provider);
    if (!row) {
      return {
        provider, enabled: false, permissions: { ...DEFAULT_PERMISSIONS },
        config: sanitizeConfig(provider, {}), updated_at: null,
      };
    }
    let permissions = { ...DEFAULT_PERMISSIONS };
    let config = sanitizeConfig(provider, {});
    try { permissions = normalizePermissions(JSON.parse(row.permissions_json || '{}')); } catch { /* 损坏回落默认 */ }
    try { config = { ...config, ...JSON.parse(row.config_json || '{}') }; } catch { /* 损坏回落默认 */ }
    // ima api_key 解密供内部使用；对外视图另行脱敏，绝不回显明文
    if (provider === 'ima' && config.api_key) {
      try { config.api_key = decryptValue(String(config.api_key)); }
      catch { config.api_key = ''; }
    }
    return { provider, enabled: !!row.enabled, permissions, config, updated_at: row.updated_at ?? null };
  }

  private statusOf(state: ConnectorState): { status: string; status_message: string } {
    if (!state.enabled) return { status: 'disabled', status_message: '未启用：开启后按分级授权连接' };
    const c = state.config;
    if (state.provider === 'obsidian') {
      if (!c.vault_path) return { status: 'not_configured', status_message: '未配置 vault 路径' };
      try { validateVaultPath(c.vault_path); } catch (e: any) {
        return { status: 'error', status_message: String(e?.message ?? e) };
      }
      if (!(c.read_folders ?? []).length && !state.permissions.write) {
        return { status: 'not_configured', status_message: '尚未勾选只读范围文件夹（不做全库扫描）' };
      }
      return { status: 'ready', status_message: '已连接本地 vault（只读勾选范围、只写专用文件夹）' };
    }
    if (state.provider === 'feishu') {
      let cli: string | null = null;
      try { cli = resolveLarkCliPath(c.lark_cli_path ?? ''); } catch (e: any) {
        return { status: 'error', status_message: String(e?.message ?? e) };
      }
      if (!cli) {
        return {
          status: 'not_configured',
          status_message: '未找到 lark-cli：请在本机安装飞书 CLI 并登录授权，或在配置里填写 lark_cli_path',
        };
      }
      return { status: 'ready', status_message: '已找到 lark-cli（以你自己的飞书身份操作，授权留在本机密钥链）' };
    }
    if (!c.client_id || !c.api_key) {
      return { status: 'not_configured', status_message: '未配置 ima 凭证：请在 ima.qq.com/agent-interface 生成 Client ID 与 API Key 后填入' };
    }
    return { status: 'ready', status_message: '已配置 ima 凭证（加密存储、脱敏回显）' };
  }

  private publicView(state: ConnectorState, ownerId?: string) {
    const config = { ...state.config };
    if (state.provider === 'ima') config.api_key = maskSecret(String(config.api_key ?? ''));
    if (state.provider === 'obsidian') {
      // 探测本机已登记 vault 供配置页默认填入（只报路径与名称，不读正文）
      config.detected_vaults = detectVaults();
    }
    const { status, status_message } = this.statusOf(state);
    return {
      provider: state.provider,
      enabled: state.enabled,
      permissions: state.permissions,
      config,
      status,
      status_message,
      updated_at: state.updated_at,
      index: ownerId ? this.indexStatusOf(ownerId, state) : null,
    };
  }

  listConnectors(ownerId: string) {
    return { connectors: KNOWLEDGE_PROVIDERS.map((p) => this.publicView(this.state(ownerId, p), ownerId)) };
  }

  /**
   * 插件中心维护面状态（内置知识连接器插件）：单一真相仍是 knowledge_connectors，
   * 插件中心只读这里派生「未安装 / 已安装未连接 / 已连接 / 异常」，不另存一份启停与配置。
   * installed = 本人已有连接器行（装过/保存过）；无行 = 未安装（默认关闭）。
   * 只回状态与索引条数，绝不回凭证与配置明文（配置维护走连接中心组件的既有接口）。
   */
  pluginState(ownerId: string, providerRaw: string) {
    const provider = requireProvider(providerRaw);
    const installed = !!this.row(ownerId, provider);
    const state = this.state(ownerId, provider);
    const { status, status_message } = this.statusOf(state);
    const index = this.indexStatusOf(ownerId, state);
    return {
      provider,
      installed,
      enabled: state.enabled,
      // 分级授权投影（插件中心授权开关即时生效的单一真相，仍在 knowledge_connectors）
      permissions: state.permissions,
      status,
      status_message,
      index_entry_count: index?.entry_count ?? 0,
      updated_at: state.updated_at,
    };
  }

  /**
   * 插件中心启停委托到连接器本身：安装=首次启用建行，停用保留配置与索引，
   * 卸载删配置与索引走 disconnect（断开即删口径不变）。权限与配置原样保留，不双写。
   */
  setPluginEnabled(ownerId: string, providerRaw: string, enabled: boolean) {
    const provider = requireProvider(providerRaw);
    this.updateConnector(ownerId, provider, { enabled: !!enabled });
    return this.pluginState(ownerId, provider);
  }

  /**
   * 插件中心分级授权即时生效：只改 permissions（read/import/write），
   * enabled 与配置原样保留；后续 search/import/export 现读现判（assertConnectorAction）。
   * 配置不迁移、不双写，单一真相仍是 knowledge_connectors。
   */
  setPluginPermissions(ownerId: string, providerRaw: string, permissions: Record<string, any>) {
    const provider = requireProvider(providerRaw);
    const picked: Record<string, boolean> = {};
    for (const key of ['read', 'import', 'write'] as const) {
      if (typeof permissions?.[key] === 'boolean') picked[key] = permissions[key];
    }
    this.updateConnector(ownerId, provider, { permissions: picked });
    return this.pluginState(ownerId, provider);
  }

  updateConnector(ownerId: string, providerRaw: string, body: any) {
    const provider = requireProvider(providerRaw);
    const current = this.state(ownerId, provider);
    const enabled = typeof body?.enabled === 'boolean' ? body.enabled : current.enabled;
    const permissions = normalizePermissions(body?.permissions, current.permissions);
    const incoming = sanitizeConfig(provider, body?.config ?? {});
    const config: Record<string, any> = { ...current.config };
    if (body?.config && typeof body.config === 'object') {
      for (const [k, v] of Object.entries(incoming)) {
        if (!(k in body.config)) continue;
        // ima api_key 只写不回显：空值/掩码视为不修改（清除凭证走断开连接）
        if (provider === 'ima' && k === 'api_key' && (!v || String(v).includes('*'))) continue;
        config[k] = v;
      }
    }
    this.validateConfig(provider, config);
    const stored = { ...config };
    if (provider === 'ima' && stored.api_key) stored.api_key = this.encryptSecret(String(stored.api_key));
    this.ensureTables();
    this.db.run(
      `INSERT INTO knowledge_connectors (owner_id,provider,enabled,permissions_json,config_json,updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(owner_id,provider) DO UPDATE SET
         enabled=excluded.enabled, permissions_json=excluded.permissions_json,
         config_json=excluded.config_json, updated_at=excluded.updated_at`,
      ownerId, provider, enabled ? 1 : 0,
      JSON.stringify(permissions), JSON.stringify(stored), now(),
    );
    this.audit(ownerId, provider, 'connect', 'ok', { enabled, permissions });
    return this.publicView(this.state(ownerId, provider), ownerId);
  }

  private validateConfig(provider: KnowledgeProvider, config: Record<string, any>) {
    try {
      if (provider === 'obsidian') {
        if (config.vault_path) {
          const vault = validateVaultPath(config.vault_path);
          if ((config.read_folders ?? []).length) validateReadFolders(vault, config.read_folders);
          // export_folder 校验在导出时做（此处只查穿越形状，避免未建目录误报）
          resolveInsideVault(vault, config.export_folder || '元弈梦媒', '导出文件夹');
        }
      }
      if (provider === 'feishu') {
        if (config.lark_cli_path) resolveLarkCliPath(config.lark_cli_path);
        if (config.target_folder_token) validateFeishuToken(config.target_folder_token, '目标文件夹 token');
      }
    } catch (e) {
      throw this.toHttp(e);
    }
  }

  private encryptSecret(plain: string): string {
    if (process.env.CONFIG_MASTER_KEY) return encryptValue(plain);
    if (!this.warnedPlaintext) {
      this.warnedPlaintext = true;
      this.logger.warn('CONFIG_MASTER_KEY 未配置，ima api_key 将以明文落库（仅限开发环境，生产必须配置主密钥）');
    }
    return plain;
  }

  disconnect(ownerId: string, providerRaw: string) {
    const provider = requireProvider(providerRaw);
    this.ensureTables();
    const indexRows: any = this.db.run(
      'DELETE FROM knowledge_index_entries WHERE owner_id=? AND provider=?', ownerId, provider);
    const receipts: any = this.db.run(
      'DELETE FROM knowledge_receipts WHERE owner_id=? AND provider=?', ownerId, provider);
    const connectors: any = this.db.run(
      'DELETE FROM knowledge_connectors WHERE owner_id=? AND provider=?', ownerId, provider);
    // 断开后该方回写规则停用保留配置（已写内容归用户不回收）
    let disabledRules = 0;
    try {
      this.ensureWriteTables();
      const dr: any = this.db.run(
        'UPDATE knowledge_write_rules SET enabled=0, updated_at=? WHERE owner_id=? AND provider=? AND enabled=1',
        now(), ownerId, provider);
      disabledRules = Number(dr?.changes ?? 0);
    } catch { /* 规则表未就绪不拖垮断开 */ }
    const deletedIndex = Number(indexRows?.changes ?? 0);
    const deletedReceipts = Number(receipts?.changes ?? 0);
    const deletedConnectors = Number(connectors?.changes ?? 0);
    this.audit(ownerId, provider, 'disconnect', 'ok', {
      deleted_connectors: deletedConnectors, deleted_receipts: deletedReceipts, deleted_index_entries: deletedIndex, disabled_write_rules: disabledRules,
    });
    return {
      provider,
      deleted_connectors: deletedConnectors,
      deleted_receipts: deletedReceipts,
      deleted_index_entries: deletedIndex,
      disabled_write_rules: disabledRules,
      deleted_total: deletedConnectors + deletedReceipts + deletedIndex,
      message: `已断开：配置、回执与个人索引已删除（索引 ${deletedIndex} 条），素材库已加入条目保留`, 
    };
  }

  obsidianFolders(ownerId: string, vaultPath: string) {
    try {
      const folders = listVaultFolders(String(vaultPath ?? ''));
      this.audit(ownerId, 'obsidian', 'list_folders', 'ok', { folder_count: folders.length });
      return { folders, detected_vaults: detectVaults() };
    } catch (e) {
      throw this.toHttp(e);
    }
  }

  /* ---------------- 搜索 / 导入 / 导出 ---------------- */

  async search(ownerId: string, providerRaw: string, body: any) {
    const provider = requireProvider(providerRaw);
    const state = this.state(ownerId, provider);
    const query = String(body?.query ?? '').trim().slice(0, 200);
    const limit = clampLimit(body?.limit);
    try {
      assertConnectorAction(state, 'search');
      if (!query) throw new KnowledgeError(400, '搜索关键词不能为空');
      let items: any[] = [];
      if (provider === 'obsidian') {
        items = obsidianSearch(state.config as any, query, limit);
      } else if (provider === 'feishu') {
        items = await this.feishuSearch(state, query, limit);
      } else {
        items = await this.imaClient(state).search(query, limit, state.config.target_knowledge_base_id || undefined);
      }
      this.audit(ownerId, provider, 'search', 'ok', {
        query_hash: sha256(query).slice(0, 16), query_length: query.length, result_count: items.length,
      });
      return { items };
    } catch (e) {
      this.audit(ownerId, provider, 'search', 'error', { message: this.errMsg(e) });
      throw this.toHttp(e);
    }
  }

  async importItem(ownerId: string, providerRaw: string, body: any) {
    const provider = requireProvider(providerRaw);
    const state = this.state(ownerId, provider);
    const externalId = String(body?.external_id ?? '').trim();
    const workspaceId = String(body?.workspace_id ?? '').trim();
    const saveToLibrary = body?.save_to_library === true;
    try {
      assertConnectorAction(state, 'import');
      if (!externalId) throw new KnowledgeError(400, '缺少 external_id（先搜索再导入）');
      this.requireWorkspaceMember(ownerId, workspaceId);
      const note = await this.readExternal(state, externalId);
      const savedFrom = SAVED_FROM_BY_PROVIDER[provider];
      const url = `knowledge://${provider}/${encodeURIComponent(externalId)}`;
      const existing: any = this.db.get(
        'SELECT * FROM sources WHERE workspace_id=? AND url=?', workspaceId, url);
      let sourceId: string;
      if (existing) {
        sourceId = existing.id;
        this.db.run(
          'UPDATE sources SET title=?, fulltext=?, digest=? WHERE id=?',
          note.title, note.content_markdown, excerptOf(note.content_markdown, ''), sourceId);
        if (saveToLibrary && !existing.saved) {
          this.db.run(
            'UPDATE sources SET saved=1, saved_at=?, saved_from=? WHERE id=?', now(), savedFrom, sourceId);
        } else if (!existing.saved) {
          this.db.run('UPDATE sources SET saved_from=? WHERE id=?', savedFrom, sourceId);
        }
      } else {
        const created: any = this.sources.create(workspaceId, {
          platform: provider,
          title: note.title,
          author: note.author || undefined,
          url,
          form: 'rich_article',
          fulltext: note.content_markdown,
          digest: excerptOf(note.content_markdown, ''),
          published_at: note.published_at || undefined,
          saved: saveToLibrary ? 1 : 0,
          saved_from: savedFrom,
          topics: note.tags ?? [],
        });
        sourceId = created.id;
        if (!saveToLibrary) {
          // 进选题池（saved=0）也留来源痕：saved_from 记入口，素材库仍只认 saved=1
          this.db.run('UPDATE sources SET saved_from=? WHERE id=?', savedFrom, sourceId);
        }
      }
      const row: any = this.db.get('SELECT saved, saved_from FROM sources WHERE id=?', sourceId);
      this.receipt(ownerId, provider, 'import', {
        external_id: externalId, source_id: sourceId, workspace_id: workspaceId,
        url: note.source_url || null, title: note.title,
        detail: { saved: !!row?.saved, saved_from: savedFrom, source_url: note.source_url || null },
      });
      await this.upsertIndexEntry(ownerId, provider, externalId, note.title,
        note.content_markdown, note.source_url || null, sourceId, 'imported');
      this.audit(ownerId, provider, 'import', 'ok', {
        external_id: externalId, source_id: sourceId, saved: !!row?.saved,
      });
      return { source_id: sourceId, saved: !!row?.saved, saved_from: savedFrom };
    } catch (e) {
      this.audit(ownerId, provider, 'import', 'error', {
        external_id: externalId.slice(0, 200), message: this.errMsg(e),
      });
      throw this.toHttp(e);
    }
  }

  async exportItem(ownerId: string, providerRaw: string, body: any) {
    const provider = requireProvider(providerRaw);
    const state = this.state(ownerId, provider);
    const workspaceId = String(body?.workspace_id ?? '').trim();
    const sourceId = String(body?.source_id ?? '').trim();
    try {
      assertConnectorAction(state, 'export');
      this.requireWorkspaceMember(ownerId, workspaceId);
      let title = String(body?.title ?? '').trim().slice(0, 200);
      let content = String(body?.content_markdown ?? '');
      let sourceRow: any = null;
      if (sourceId) {
        sourceRow = this.db.get(
          'SELECT * FROM sources WHERE id=? AND workspace_id=?', sourceId, workspaceId);
        if (!sourceRow) throw new KnowledgeError(404, '素材不存在或不属于该工作台');
        if (!title) title = String(sourceRow.title ?? '');
        if (!content.trim()) content = String(sourceRow.fulltext ?? '');
      }
      if (!title) throw new KnowledgeError(400, '导出缺少标题（title）');
      if (!content.trim()) throw new KnowledgeError(400, '导出缺少正文（content_markdown 或带正文的 source_id）');
      if (content.length > 500_000) throw new KnowledgeError(400, '导出正文过长（上限 50 万字）');

      let result: { external_id: string; url: string | null; path: string | null; message?: string; conflict?: boolean; content_hash?: string; attachments_failed?: string[] };
      if (provider === 'obsidian') {
        const metadreamId = `md_${sha256(`${workspaceId}|${sourceId || title}`).slice(0, 24)}`;
        const prev: any = this.db.get(
          `SELECT content_hash FROM knowledge_receipts
           WHERE owner_id=? AND provider='obsidian' AND action='export' AND external_id LIKE ?
           ORDER BY created_at DESC LIMIT 1`,
          ownerId, `%${metadreamId}%`);
        // 回执 external_id 存相对路径，hash 按 metadream_id 在 detail 里查更准
        const prevByDetail: any = this.db.get(
          `SELECT content_hash FROM knowledge_receipts
           WHERE owner_id=? AND provider='obsidian' AND action='export'
             AND detail_json LIKE ?
           ORDER BY created_at DESC LIMIT 1`,
          ownerId, `%"metadream_id":"${metadreamId}"%`);
        const out = await obsidianExport({
          vault_path: state.config.vault_path,
          export_folder: state.config.export_folder || '元弈梦媒',
          meta: {
            title,
            source_platform: sourceRow?.platform ? String(sourceRow.platform) : 'metadream',
            source_url: sourceRow?.url && !String(sourceRow.url).startsWith('knowledge://')
              ? String(sourceRow.url) : '',
            author: sourceRow?.author ? String(sourceRow.author) : '',
            published_at: sourceRow?.published_at ? String(sourceRow.published_at) : '',
            saved_at: now(),
            saved_from: 'knowledge_obsidian',
            metadream_id: metadreamId,
            tags: [],
          },
          content_markdown: content,
          previous_hash: prevByDetail?.content_hash ?? prev?.content_hash ?? null,
          fetch_image: (url) => this.fetchImage(url),
        });
        result = {
          external_id: out.external_id, url: null, path: out.path,
          message: out.message + (out.attachments_failed.length
            ? `；${out.attachments_failed.length} 张图片未能落附件，已保留原链` : ''),
          conflict: out.conflict, content_hash: out.content_hash,
          attachments_failed: out.attachments_failed,
        };
        this.receipt(ownerId, provider, 'export', {
          external_id: out.external_id, source_id: sourceId || null, workspace_id: workspaceId,
          path: out.path, title, content_hash: out.content_hash,
          detail: { metadream_id: metadreamId, conflict: out.conflict, updated: out.updated },
        });
      } else if (provider === 'feishu') {
        const cli = this.requireLarkCli(state);
        const stdout = await this.runLark(cli, larkCreateDocArgv({
          title, target_folder_token: state.config.target_folder_token || undefined,
        }), content);
        const created = parseFeishuCreatedDoc(parseLarkJson(stdout));
        result = {
          external_id: created.external_id, url: created.url, path: null,
          message: '已创建飞书文档（以你自己的身份）',
        };
        this.receipt(ownerId, provider, 'export', {
          external_id: created.external_id, source_id: sourceId || null,
          workspace_id: workspaceId, url: created.url, title, detail: {},
        });
      } else {
        const out = await this.imaClient(state).exportNote(
          title, content, state.config.target_knowledge_base_id || undefined);
        result = { ...out };
        this.receipt(ownerId, provider, 'export', {
          external_id: out.external_id, source_id: sourceId || null,
          workspace_id: workspaceId, url: out.url, path: out.path, title, detail: {},
        });
      }
      this.audit(ownerId, provider, 'export', 'ok', {
        external_id: result.external_id, source_id: sourceId || null, conflict: !!result.conflict,
      });
      return { provider, ...result };
    } catch (e) {
      this.audit(ownerId, provider, 'export', 'error', { message: this.errMsg(e) });
      throw this.toHttp(e);
    }
  }

  /* ---------------- P1 个人索引 / 检索 / 引用 ----------------
   * 索引只存向量与元数据（词项哈希、标题、来源、内容哈希），原文回源取。
   * 向量走网关供给通道（gateway.base_url/api_key 配置中心，OpenAI 兼容
   * /v1/embeddings）；未配上游/调用失败诚实降级关键词模式，不假装语义。
   * 索引/检索/引用本身 0 积分（后端定价：对接动作不扣费，生成另计）。 */

  private indexStatusOf(ownerId: string, state: ConnectorState) {
    this.ensureTables();
    let row: any = null;
    try {
      row = this.db.get(
        `SELECT COUNT(*) AS n, SUM(CASE WHEN vector_json IS NOT NULL THEN 1 ELSE 0 END) AS vec,
                MAX(indexed_at) AS last_at
         FROM knowledge_index_entries WHERE owner_id=? AND provider=?`,
        ownerId, state.provider);
    } catch { /* 表未就绪按 0 */ }
    const count = Number(row?.n ?? 0);
    const vectors = Number(row?.vec ?? 0);
    const { status, status_message } = this.statusOf(state);
    let degraded: string | null = null;
    if (!state.enabled) degraded = '未启用连接，不建索引';
    else if (status !== 'ready') degraded = status_message;
    else if (state.provider === 'obsidian' && !(state.config.read_folders ?? []).length) {
      degraded = '尚未勾选只读范围文件夹，未勾选绝不扫描正文，索引为空';
    } else if (state.provider !== 'obsidian') {
      degraded = '该方无全量枚举接口：索引覆盖已导入/已回执条目，实时搜索仍可查全库';
    }
    return {
      entry_count: count,
      vector_count: vectors,
      mode: vectors > 0 ? 'hybrid' : 'keyword',
      mode_label: vectors > 0 ? '向量+关键词' : '关键词模式（向量上游未配置，不假装语义检索）',
      last_indexed_at: row?.last_at ?? null,
      degraded_reason: degraded,
      credits: 0,
    };
  }

  indexStatus(ownerId: string) {
    const providers = KNOWLEDGE_PROVIDERS.map((p) => ({
      provider: p, ...this.indexStatusOf(ownerId, this.state(ownerId, p)),
    }));
    return {
      providers,
      total_entries: providers.reduce((n, x) => n + x.entry_count, 0),
      mode: providers.some((x) => x.vector_count > 0) ? 'hybrid' : 'keyword',
      credits: 0,
    };
  }

  /** 网关向量：配置中心 gateway.base_url/api_key + knowledge.embedding_model；任一缺失返回 null 降级 */
  private async embedTexts(texts: string[]): Promise<{ vectors: number[][]; model: string } | null> {
    try {
      const cfg = (key: string) => {
        const r: any = this.db.get('SELECT value FROM system_configs WHERE key=?', key);
        return r?.value ? decryptValue(String(r.value)) : '';
      };
      const base = (cfg('gateway.base_url') || process.env.GATEWAY_URL || '').replace(/\/+$/, '');
      const key = cfg('gateway.api_key') || process.env.GATEWAY_KEY || '';
      const model = cfg('knowledge.embedding_model');
      if (!base || !key || !model || !texts.length) return null;
      const res: any = await (globalThis as any).fetch(`${base}/v1/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-api-key': key },
        body: JSON.stringify({ model, input: texts.map((t) => t.slice(0, 4000)) }),
        signal: (AbortSignal as any).timeout ? (AbortSignal as any).timeout(30_000) : undefined,
      });
      if (!res?.ok) return null;
      const json: any = await res.json();
      const vectors = (json?.data ?? []).map((d: any) => d?.embedding).filter(Array.isArray);
      return vectors.length === texts.length ? { vectors, model } : null;
    } catch { return null; }
  }

  private async upsertIndexEntry(
    ownerId: string, provider: KnowledgeProvider, externalId: string, title: string,
    body: string, sourceUrl: string | null, sourceId: string | null, scopeKey: string,
    updatedAt?: string | null,
  ): Promise<'added' | 'updated' | 'unchanged'> {
    this.ensureTables();
    const hash = sha256(`${title}\n${body}`);
    const prev: any = this.db.get(
      'SELECT id, content_hash FROM knowledge_index_entries WHERE owner_id=? AND provider=? AND external_id=?',
      ownerId, provider, externalId);
    if (prev && prev.content_hash === hash) return 'unchanged';
    const embedded = await this.embedTexts([`${title}\n${body.slice(0, 2000)}`]);
    this.db.run(
      `INSERT INTO knowledge_index_entries
       (id,owner_id,provider,external_id,title,source_url,content_hash,terms_json,vector_json,embedding_model,scope_key,source_id,updated_at,indexed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(owner_id,provider,external_id) DO UPDATE SET
         title=excluded.title, source_url=excluded.source_url, content_hash=excluded.content_hash,
         terms_json=excluded.terms_json, vector_json=excluded.vector_json,
         embedding_model=excluded.embedding_model, scope_key=excluded.scope_key,
         source_id=excluded.source_id, updated_at=excluded.updated_at, indexed_at=excluded.indexed_at`,
      prev?.id ?? uid(), ownerId, provider, externalId, title.slice(0, 300), sourceUrl, hash,
      JSON.stringify(termFreq(title, body)),
      embedded ? JSON.stringify(embedded.vectors[0]) : null,
      embedded?.model ?? null, scopeKey, sourceId, updatedAt ?? now(), now(),
    );
    return prev ? 'updated' : 'added';
  }

  /**
   * 增量重建索引：授权范围枚举 → 内容哈希判变（未变跳过）→ 范围外旧条目删除并报数。
   * Obsidian 枚举勾选文件夹；ima/飞书枚举已导入 sources + 导入回执（回源读正文算哈希，
   * 读不到的条目保留旧索引并计入 failed，不静默删）。
   */
  async rebuildIndex(ownerId: string, providerRaw?: string) {
    const providers = providerRaw ? [requireProvider(providerRaw)] : KNOWLEDGE_PROVIDERS;
    const results: any[] = [];
    for (const provider of providers) {
      const state = this.state(ownerId, provider);
      const status = this.indexStatusOf(ownerId, state);
      const before: any[] = this.db.all(
        'SELECT external_id FROM knowledge_index_entries WHERE owner_id=? AND provider=?',
        ownerId, provider) as any[];
      if (!state.enabled || this.statusOf(state).status !== 'ready'
        || (provider === 'obsidian' && !(state.config.read_folders ?? []).length)) {
        results.push({
          provider, skipped: true, reason: status.degraded_reason ?? '未就绪',
          added: 0, updated: 0, unchanged: 0, removed: 0, failed: 0,
          entry_count: status.entry_count,
        });
        continue;
      }
      let added = 0; let updated = 0; let unchanged = 0; let failed = 0;
      const seen = new Set<string>();
      const apply = async (externalId: string, title: string, body: string,
        url: string | null, sourceId: string | null, scope: string, upd?: string | null) => {
        seen.add(externalId);
        const r = await this.upsertIndexEntry(ownerId, provider, externalId, title, body, url, sourceId, scope, upd);
        if (r === 'added') added++; else if (r === 'updated') updated++; else unchanged++;
      };
      try {
        if (provider === 'obsidian') {
          for (const note of obsidianListNotes(state.config as any)) {
            await apply(note.external_id, note.title, note.content_markdown, note.source_url, null,
              (state.config.read_folders ?? []).join(','), note.updated_at);
          }
        }
        // 已导入条目（sources 统一模型）：三方都覆盖，原文在梦媒素材/选题池
        const imported: any[] = this.db.all(
          `SELECT s.id, s.title, s.fulltext, s.url, s.workspace_id FROM sources s
           JOIN members m ON m.workspace_id=s.workspace_id AND m.user_id=?
           WHERE s.platform=? OR s.saved_from=?`,
          ownerId, provider, SAVED_FROM_BY_PROVIDER[provider]) as any[];
        for (const row of imported) {
          const m = String(row.url ?? '').match(/^knowledge:\/\/[^/]+\/(.+)$/);
          const externalId = m ? decodeURIComponent(m[1]) : `source:${row.id}`;
          if (seen.has(externalId)) continue;
          await apply(externalId, String(row.title ?? ''), String(row.fulltext ?? ''),
            m ? null : (String(row.url ?? '') || null), String(row.id), 'imported');
        }
        // ima/飞书导入回执里还没进 sources 索引的：回源读正文
        if (provider !== 'obsidian') {
          const receipts: any[] = this.db.all(
            `SELECT DISTINCT external_id, title, url, source_id FROM knowledge_receipts
             WHERE owner_id=? AND provider=? AND action='import'`, ownerId, provider) as any[];
          for (const r of receipts) {
            if (seen.has(String(r.external_id))) continue;
            try {
              const note = await this.readExternal(state, String(r.external_id));
              await apply(String(r.external_id), note.title, note.content_markdown,
                note.source_url || r.url || null, r.source_id ?? null, 'receipt');
            } catch { failed++; seen.add(String(r.external_id)); }
          }
        }
      } catch (e) {
        this.audit(ownerId, provider, 'index_rebuild', 'error', { message: this.errMsg(e) });
        results.push({
          provider, skipped: false, error: this.errMsg(e),
          added, updated, unchanged, removed: 0, failed, entry_count: status.entry_count,
        });
        continue;
      }
      // 范围变更：枚举不到的旧条目删除并明示条数（failed 的已在 seen 里保留）
      let removed = 0;
      for (const row of before) {
        if (!seen.has(String(row.external_id))) {
          const del: any = this.db.run(
            'DELETE FROM knowledge_index_entries WHERE owner_id=? AND provider=? AND external_id=?',
            ownerId, provider, row.external_id);
          removed += Number(del?.changes ?? 0);
        }
      }
      const after = this.indexStatusOf(ownerId, state);
      this.audit(ownerId, provider, 'index_rebuild', 'ok', { added, updated, unchanged, removed, failed });
      results.push({
        provider, skipped: false, added, updated, unchanged, removed, failed,
        entry_count: after.entry_count, mode: after.mode, mode_label: after.mode_label,
        last_indexed_at: after.last_indexed_at, degraded_reason: after.degraded_reason,
      });
    }
    return { results, total_entries: this.indexStatus(ownerId).total_entries, credits: 0 };
  }

  /** 索引检索：关键词必达，向量有则混合；命中片段回源取原文段落，出处齐全 */
  async searchIndex(ownerId: string, body: any): Promise<any> {
    const query = String(body?.query ?? '').trim().slice(0, 200);
    const limit = clampLimit(body?.limit, 10, 30);
    const providerFilter = body?.provider ? requireProvider(body.provider) : null;
    // 置信阈值：默认滤掉低覆盖假阳性；选题交叉长标题查询可传更低值（内部调用）
    const minConfidence = typeof body?.min_confidence === 'number'
      ? Math.min(1, Math.max(0, body.min_confidence)) : MIN_SEARCH_CONFIDENCE;
    if (!query) throw new KnowledgeError(400, '检索关键词不能为空');
    this.ensureTables();
    const rows: any[] = (providerFilter
      ? this.db.all('SELECT * FROM knowledge_index_entries WHERE owner_id=? AND provider=?', ownerId, providerFilter)
      : this.db.all('SELECT * FROM knowledge_index_entries WHERE owner_id=?', ownerId)) as any[];
    const embedded = rows.some((r) => r.vector_json) ? await this.embedTexts([query]) : null;
    const qVector = embedded?.vectors?.[0] ?? null;
    const scored = rows.map((r) => {
      let freq: Record<string, number> = {};
      try { freq = JSON.parse(r.terms_json || '{}'); } catch { /* 损坏按空 */ }
      const kw = scoreTerms(freq, query);
      let vector: number[] | null = null;
      try { vector = r.vector_json ? JSON.parse(r.vector_json) : null; } catch { /* 忽略 */ }
      const sim = cosine(qVector, vector);
      const score = kw.score + (sim !== null ? Math.max(0, sim) * 50 : 0);
      return { row: r, kw, sim, score };
    }).filter((x) => (x.kw.matched_terms > 0 && x.kw.confidence >= minConfidence)
      || (x.sim !== null && x.sim > 0.5))
      .sort((a, b) => b.score - a.score).slice(0, limit);
    const items: any[] = [];
    for (const { row, kw, sim, score } of scored) {
      // 回源取原文片段：优先已导入 sources，其次按方读外部；读不到明示 excerpt_missing
      let excerpt = ''; let paragraphIndex = 0; let excerptMissing = false;
      try {
        let text = '';
        if (row.source_id) {
          const src: any = this.db.get('SELECT fulltext FROM sources WHERE id=?', row.source_id);
          text = String(src?.fulltext ?? '');
        }
        if (!text) {
          const state = this.state(ownerId, row.provider);
          if (state.enabled && state.permissions.read) {
            text = (await this.readExternal(state, String(row.external_id))).content_markdown;
          }
        }
        if (text) {
          const best = bestParagraph(text, query);
          excerpt = best.paragraph; paragraphIndex = best.paragraph_index;
        } else excerptMissing = true;
      } catch { excerptMissing = true; }
      items.push({
        provider: row.provider,
        external_id: row.external_id,
        title: row.title,
        source_url: row.source_url ?? null,
        source_id: row.source_id ?? null,
        excerpt: excerptMissing ? null : excerpt,
        excerpt_missing: excerptMissing,
        paragraph_index: paragraphIndex,
        confidence: kw.confidence,
        matched_terms: kw.matched_terms,
        total_terms: kw.total_terms,
        vector_similarity: sim !== null ? Math.round(sim * 1000) / 1000 : null,
        score: Math.round(score * 10) / 10,
        indexed_at: row.indexed_at,
      });
    }
    this.audit(ownerId, providerFilter ?? 'all', 'index_search', 'ok', {
      query_hash: sha256(query).slice(0, 16), result_count: items.length,
      mode: qVector ? 'hybrid' : 'keyword',
    });
    return {
      items,
      mode: qVector ? 'hybrid' : 'keyword',
      mode_label: qVector ? '向量+关键词' : '关键词模式（向量上游未配置，不假装语义检索）',
      index_entry_count: rows.length,
      credits: 0,
    };
  }

  /** 引用写稿：检索索引→回源段落→组装带出处草稿落 contents，引用回执落表。0 积分确定性组装 */
  async citedDraft(ownerId: string, body: any) {
    const workspaceId = String(body?.workspace_id ?? '').trim();
    const topic = String(body?.topic ?? body?.query ?? '').trim().slice(0, 200);
    if (!topic) throw new KnowledgeError(400, '引用写稿缺少主题（topic）');
    this.requireWorkspaceMember(ownerId, workspaceId);
    const found = await this.searchIndex(ownerId, { query: topic, limit: clampLimit(body?.limit, 5, 10) });
    const citations: CitationRef[] = found.items
      .filter((i: any) => !i.excerpt_missing && i.excerpt)
      .map((i: any) => ({
        provider: i.provider, external_id: i.external_id, title: i.title,
        source_url: i.source_url, paragraph_index: i.paragraph_index,
        excerpt: i.excerpt, confidence: i.confidence,
      }));
    const draft = buildCitedDraft(topic, citations);
    const contentId = uid();
    this.db.run(
      `INSERT INTO content_threads
       (id,workspace_id,source_id,source_origin,parent_id,title,body,mode,revision,status,script,
        writing_variants,video,cover,repurpose,publish,review,archived_at,deleted_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      contentId, workspaceId, '', 'manual', '', draft.title, draft.body, 'original', '1', 'draft', '',
      '[]', '{}', '{}', '[]', '{}', '[]', '', '', now(), now());
    for (const c of citations) {
      this.db.run(
        `INSERT INTO knowledge_citations
         (id,owner_id,content_id,workspace_id,provider,external_id,title,source_url,paragraph_index,excerpt,confidence,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(), ownerId, contentId, workspaceId, c.provider, c.external_id, c.title,
        c.source_url, c.paragraph_index, c.excerpt.slice(0, 600), c.confidence, now());
    }
    this.audit(ownerId, 'all', 'cited_draft', 'ok', {
      content_id: contentId, citation_count: citations.length, mode: found.mode,
    });
    return {
      content_id: contentId, title: draft.title, body: draft.body,
      citations, citation_count: citations.length,
      mode: found.mode, mode_label: found.mode_label,
      credits: 0,
      credits_note: '引用组装 0 积分（确定性拼装你的原文段落+出处）；要 AI 润色成稿走写稿流程另行计费',
      href: `/repurpose?content=${contentId}&from=knowledge_cited`,
    };
  }

  /** 稿件引用回查：段落级出处，点开看原文片段（excerpt 即回源段落） */
  listCitations(ownerId: string, contentId: string) {
    this.ensureTables();
    const rows: any[] = this.db.all(
      `SELECT provider,external_id,title,source_url,paragraph_index,excerpt,confidence,created_at
       FROM knowledge_citations WHERE owner_id=? AND content_id=? ORDER BY created_at`,
      ownerId, contentId) as any[];
    return { content_id: contentId, citations: rows };
  }

  /** 选题交叉：热点推荐（原序基线）× 个人索引命中重排；无索引原推荐不降级假装 */
  async topicCross(ownerId: string, workspaceId: string) {
    this.requireWorkspaceMember(ownerId, workspaceId);
    const base: any = await this.sources.topics(workspaceId);
    const topics: any[] = Array.isArray(base?.topics) ? base.topics : [];
    const status = this.indexStatus(ownerId);
    if (!status.total_entries) {
      return {
        ...base, topics,
        knowledge: {
          index_entry_count: 0, mode: status.mode,
          note: '个人索引为空：推荐保持原样（未做交叉），先在插件中心对应知识连接器勾范围建索引',
        },
        credits: 0,
      };
    }
    const hitsByTitle = new Map<string, CitationRef[]>();
    for (const t of topics) {
      const q = String(t.title ?? '').replace(/^[^：:]{1,12}[：:]/, '').slice(0, 60);
      const found = await this.searchIndex(ownerId, { query: q, limit: 3, min_confidence: 0.2 });
      const hits: CitationRef[] = found.items
        .filter((i: any) => i.confidence >= 0.2)
        .map((i: any) => ({
          provider: i.provider, external_id: i.external_id, title: i.title,
          source_url: i.source_url, paragraph_index: i.paragraph_index,
          excerpt: i.excerpt ?? '', confidence: i.confidence,
        }));
      if (hits.length) hitsByTitle.set(t.title, hits);
    }
    const ranked = crossRank(topics, hitsByTitle);
    return {
      ...base,
      topics: ranked.map((t: any) => ({
        ...t,
        reason: t.cross_reason ? `${t.cross_reason}。${t.reason ?? ''}` : t.reason,
      })),
      knowledge: {
        index_entry_count: status.total_entries, mode: status.mode,
        crossed_count: ranked.filter((t: any) => t.knowledge_hits.length).length,
        note: '已按「热点×你有料能写」交叉重排，理由与引用条目在每条推荐上',
      },
      credits: 0,
    };
  }

  /** 旧笔记一稿多吃入口：索引条目先导入成母稿 sources，再直达一稿多吃 */
  async repurposeFromIndex(ownerId: string, body: any) {
    const provider = requireProvider(body?.provider);
    const externalId = String(body?.external_id ?? '').trim();
    const workspaceId = String(body?.workspace_id ?? '').trim();
    if (!externalId) throw new KnowledgeError(400, '缺少 external_id（先在索引里挑一条）');
    const imported = await this.importItem(ownerId, provider, {
      external_id: externalId, workspace_id: workspaceId, save_to_library: true,
    });
    this.audit(ownerId, provider, 'repurpose_from_index', 'ok', {
      external_id: externalId, source_id: imported.source_id,
    });
    return {
      ...imported, provider, external_id: externalId,
      href: `/repurpose?content=${imported.source_id}&from=knowledge_index`,
      credits: 0,
      credits_note: '导入母稿 0 积分；一稿多吃生成按既有计费后端重算',
    };
  }

  /* ---------------- 回写规则 P0（§8.6：配置+预览+试写，manual） ----------------
   * 双重门：连接回写授权 × 规则启停；落点白名单服务层校验；
   * 幂等键 owner+rule+data_type+source_record+connector，重复试写不产生副本；
   * 冲突默认另存副本，「我的笔记」段永不覆盖；断开连接规则停用保留配置。 */

  private ensureWriteTables() {
    this.ensureTables();
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_write_rules (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, label TEXT,
        data_type TEXT NOT NULL, provider TEXT NOT NULL, target_json TEXT DEFAULT '{}',
        trigger_type TEXT DEFAULT 'manual', name_template TEXT DEFAULT '{{date}}_{{title}}',
        conflict_strategy TEXT DEFAULT 'copy', enabled INTEGER DEFAULT 0,
        is_recommended INTEGER DEFAULT 0, last_result_json TEXT,
        created_at TEXT, updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_write_rules_owner
        ON knowledge_write_rules(owner_id);
      CREATE TABLE IF NOT EXISTS knowledge_write_records (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, rule_id TEXT NOT NULL,
        idempotency_key TEXT UNIQUE, data_type TEXT, source_record_id TEXT,
        provider TEXT, status TEXT, external_id TEXT, url TEXT, path TEXT,
        content_hash TEXT, detail_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_write_records_rule
        ON knowledge_write_records(owner_id, rule_id, created_at DESC);
    `);
  }

  private seedRecommendedRules(ownerId: string) {
    this.ensureWriteTables();
    const existing: any = this.db.get(
      'SELECT COUNT(*) AS n FROM knowledge_write_rules WHERE owner_id=?', ownerId);
    if (Number(existing?.n ?? 0) > 0) return;
    for (const r of RECOMMENDED_RULES) {
      this.db.run(
        `INSERT INTO knowledge_write_rules
         (id,owner_id,label,data_type,provider,target_json,trigger_type,name_template,conflict_strategy,enabled,is_recommended,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,0,1,?,?)`,
        uid(), ownerId, r.label, r.data_type, r.provider, JSON.stringify(r.target),
        r.trigger_type, r.name_template, r.conflict_strategy, now(), now());
    }
  }

  /** 双重门状态：卡在哪一级明示（连接未启用/未配置/回写授权未开/规则未启用） */
  private writeGate(ownerId: string, rule: any): { ready: boolean; blocked_reason: string | null } {
    const state = this.state(ownerId, rule.provider);
    const label = { obsidian: 'Obsidian', feishu: '飞书', ima: 'ima' }[rule.provider as KnowledgeProvider];
    if (!state.enabled) return { ready: false, blocked_reason: `${label} 连接未启用（第一重门）` };
    const { status, status_message } = this.statusOf(state);
    if (status !== 'ready') return { ready: false, blocked_reason: `${label} 未就绪：${status_message}` };
    if (!state.permissions.write) {
      return { ready: false, blocked_reason: `${label} 回写授权未开（第一重门）：在连接卡打开「回写导出」并保存` };
    }
    if (!rule.enabled) return { ready: false, blocked_reason: '规则未启用（第二重门）：打开本条规则开关' };
    return { ready: true, blocked_reason: null };
  }

  private writeRuleView(ownerId: string, rule: any) {
    const gate = this.writeGate(ownerId, rule);
    let target: any = {};
    try { target = JSON.parse(rule.target_json || '{}'); } catch { /* 空 */ }
    let last: any = null;
    try { last = rule.last_result_json ? JSON.parse(rule.last_result_json) : null; } catch { /* 空 */ }
    return {
      id: rule.id, label: rule.label ?? '',
      data_type: rule.data_type, data_type_label: WRITE_DATA_LABELS[rule.data_type as WriteDataType] ?? rule.data_type,
      provider: rule.provider, target,
      trigger_type: rule.trigger_type, name_template: rule.name_template,
      conflict_strategy: rule.conflict_strategy,
      enabled: !!rule.enabled, is_recommended: !!rule.is_recommended,
      gate_ready: gate.ready, blocked_reason: gate.blocked_reason,
      last_result: last, created_at: rule.created_at, updated_at: rule.updated_at,
    };
  }

  listWriteRules(ownerId: string) {
    this.seedRecommendedRules(ownerId);
    const rows: any[] = this.db.all(
      'SELECT * FROM knowledge_write_rules WHERE owner_id=? ORDER BY is_recommended DESC, created_at',
      ownerId) as any[];
    return {
      rules: rows.map((r) => this.writeRuleView(ownerId, r)),
      data_types: WRITE_DATA_TYPES.map((d) => ({ value: d, label: WRITE_DATA_LABELS[d] })),
      credits: 0,
    };
  }

  /** 落点白名单：Obsidian 只能在导出专用文件夹树内；飞书 token 校验；ima 库 id 须与已配置一致或为空 */
  private validateWriteTarget(ownerId: string, input: WriteRuleInput) {
    const state = this.state(ownerId, input.provider);
    if (input.provider === 'obsidian') {
      const exportFolder = String(state.config.export_folder || '元弈梦媒').replace(/\/+$/, '');
      const folder = String(input.target.folder || exportFolder).replace(/\/+$/, '');
      if (folder !== exportFolder && !folder.startsWith(`${exportFolder}/`)) {
        throw new KnowledgeError(400,
          `落点不在授权白名单：Obsidian 只能写导出专用文件夹「${exportFolder}」及其子文件夹，收到「${folder}」`);
      }
      if (state.config.vault_path) {
        resolveInsideVault(validateVaultPath(state.config.vault_path), folder, '回写落点');
      }
      input.target = { folder };
    } else if (input.provider === 'feishu') {
      const token = String(input.target.folder_token || state.config.target_folder_token || '');
      if (token) validateFeishuToken(token, '飞书落点文件夹 token');
      input.target = token ? { folder_token: token } : {};
    } else {
      const kb = String(input.target.knowledge_base_id || state.config.target_knowledge_base_id || '');
      input.target = kb ? { knowledge_base_id: kb } : {};
    }
    return input;
  }

  createWriteRule(ownerId: string, body: any) {
    this.ensureWriteTables();
    let input: WriteRuleInput;
    try { input = this.validateWriteTarget(ownerId, normalizeWriteRule(body)); }
    catch (e) { throw this.toHttp(e); }
    const targetJson = JSON.stringify(input.target);
    // 幂等去重：同参数规则（含推荐规则）已存在时返回已有，不重复生成
    const existing: any = this.db.get(
      `SELECT * FROM knowledge_write_rules WHERE owner_id=? AND provider=? AND data_type=?
       AND target_json=? AND trigger_type=? AND name_template=? AND conflict_strategy=?
       ORDER BY is_recommended DESC, created_at LIMIT 1`,
      ownerId, input.provider, input.data_type, targetJson, input.trigger_type,
      input.name_template, input.conflict_strategy);
    if (existing) {
      return { ...this.writeRuleView(ownerId, existing), deduplicated: true };
    }
    const providerLabel = { obsidian: 'Obsidian', feishu: '飞书', ima: 'ima' }[input.provider as KnowledgeProvider];
    const label = String(body?.label ?? '').trim().slice(0, 120)
      || `${WRITE_DATA_LABELS[input.data_type as WriteDataType] ?? input.data_type} → ${providerLabel}`;
    const id = uid();
    this.db.run(
      `INSERT INTO knowledge_write_rules
       (id,owner_id,label,data_type,provider,target_json,trigger_type,name_template,conflict_strategy,enabled,is_recommended,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?)`,
      id, ownerId, label, input.data_type, input.provider,
      targetJson, input.trigger_type, input.name_template,
      input.conflict_strategy, input.enabled ? 1 : 0, now(), now());
    this.audit(ownerId, input.provider, 'write_rule_create', 'ok', {
      rule_id: id, data_type: input.data_type, enabled: input.enabled,
    });
    const rule: any = this.db.get('SELECT * FROM knowledge_write_rules WHERE id=?', id);
    return this.writeRuleView(ownerId, rule);
  }

  updateWriteRule(ownerId: string, ruleId: string, body: any) {
    this.ensureWriteTables();
    const rule: any = this.db.get(
      'SELECT * FROM knowledge_write_rules WHERE id=? AND owner_id=?', ruleId, ownerId);
    if (!rule) throw new KnowledgeError(404, '回写规则不存在');
    const merged = normalizeWriteRule({
      data_type: body?.data_type ?? rule.data_type,
      provider: body?.provider ?? rule.provider,
      target: body?.target ?? JSON.parse(rule.target_json || '{}'),
      trigger_type: body?.trigger_type ?? rule.trigger_type,
      name_template: body?.name_template ?? rule.name_template,
      conflict_strategy: body?.conflict_strategy ?? rule.conflict_strategy,
      enabled: typeof body?.enabled === 'boolean' ? body.enabled : !!rule.enabled,
    });
    try { this.validateWriteTarget(ownerId, merged); } catch (e) { throw this.toHttp(e); }
    this.db.run(
      `UPDATE knowledge_write_rules SET label=?,data_type=?,provider=?,target_json=?,
       trigger_type=?,name_template=?,conflict_strategy=?,enabled=?,updated_at=? WHERE id=?`,
      String(body?.label ?? rule.label ?? '').slice(0, 120), merged.data_type, merged.provider,
      JSON.stringify(merged.target), merged.trigger_type, merged.name_template,
      merged.conflict_strategy, merged.enabled ? 1 : 0, now(), ruleId);
    this.audit(ownerId, merged.provider, 'write_rule_update', 'ok', {
      rule_id: ruleId, enabled: merged.enabled,
    });
    const after: any = this.db.get('SELECT * FROM knowledge_write_rules WHERE id=?', ruleId);
    return this.writeRuleView(ownerId, after);
  }

  deleteWriteRule(ownerId: string, ruleId: string) {
    this.ensureWriteTables();
    const del: any = this.db.run(
      'DELETE FROM knowledge_write_rules WHERE id=? AND owner_id=?', ruleId, ownerId);
    this.audit(ownerId, 'all', 'write_rule_delete', 'ok', { rule_id: ruleId });
    return { deleted: Number(del?.changes ?? 0), message: '规则已删除，已写进知识库的内容不回收' };
  }

  /** 最近一条真实样例（预览/试写共用）；没有真实数据诚实标 sample_missing */
  private writeSample(ownerId: string, dataType: string, sourceRecordId?: string): {
    source_record_id: string; title: string; body: string; platform: string;
    source_url: string; author: string; published_at: string; sample_missing: boolean;
  } {
    const ws = `SELECT workspace_id FROM members WHERE user_id=?`;
    const contentRow = (where: string, ...args: any[]) => this.db.get(
      `SELECT * FROM content_threads WHERE workspace_id IN (${ws}) AND (deleted_at='' OR deleted_at IS NULL) ${where} ORDER BY updated_at DESC LIMIT 1`,
      ownerId, ...args) as any;
    const sourceRow = (where: string, ...args: any[]) => this.db.get(
      `SELECT * FROM sources WHERE workspace_id IN (${ws}) ${where} ORDER BY created_at DESC LIMIT 1`,
      ownerId, ...args) as any;
    if (sourceRecordId) {
      const c = contentRow('AND id=?', sourceRecordId);
      if (c) return { source_record_id: c.id, title: c.title || '未命名', body: c.body || '', platform: 'metadream', source_url: '', author: '', published_at: c.created_at ?? '', sample_missing: false };
      const s = sourceRow('AND id=?', sourceRecordId);
      if (s) return { source_record_id: s.id, title: s.title || '未命名', body: s.fulltext || s.digest || '', platform: s.platform || '', source_url: s.url || '', author: s.author || '', published_at: s.published_at || '', sample_missing: false };
      throw new KnowledgeError(404, '要回写的数据不存在或不属于你');
    }
    if (dataType === 'curated_material') {
      const s = sourceRow('AND saved=1');
      if (s) return { source_record_id: s.id, title: s.title || '未命名', body: s.fulltext || s.digest || '', platform: s.platform || '', source_url: s.url || '', author: s.author || '', published_at: s.published_at || '', sample_missing: false };
    } else if (dataType === 'topic_brief') {
      const rows: any[] = this.db.all(
        `SELECT title, platform, url FROM sources WHERE workspace_id IN (${ws})
         ORDER BY created_at DESC LIMIT 10`, ownerId) as any[];
      if (rows.length) {
        const date = new Date().toISOString().slice(0, 10);
        return {
          source_record_id: `topic_brief:${date}`, title: `选题简报 ${date}`,
          body: rows.map((r, i) => `${i + 1}. ${r.title}（${r.platform}）${r.url ? ` ${r.url}` : ''}`).join('\n'),
          platform: 'metadream', source_url: '', author: '', published_at: date, sample_missing: false,
        };
      }
    } else if (dataType === 'profile_doc') {
      return {
        source_record_id: 'profile_doc', title: '我的画像正本',
        body: '（画像蒸馏 P2 未上线：这里将是显式画像条目，每条带出处、置信度与更新时间，可看可改可删。当前为结构占位，不冒充已蒸馏。）',
        platform: 'metadream', source_url: '', author: '', published_at: '', sample_missing: true,
      };
    } else {
      const where = dataType === 'review_report' ? "AND (title LIKE '%复盘%' OR body LIKE '%复盘%')" : '';
      const c = contentRow(where) ?? (dataType === 'review_report' ? contentRow('') : null);
      if (c) return { source_record_id: c.id, title: c.title || '未命名', body: c.body || '', platform: 'metadream', source_url: '', author: '', published_at: c.created_at ?? '', sample_missing: dataType === 'review_report' && !String(c.title ?? '').includes('复盘') };
    }
    return {
      source_record_id: `sample:${dataType}`, title: `${WRITE_DATA_LABELS[dataType as WriteDataType] ?? dataType}样例`,
      body: '（还没有真实数据：这是预览样例结构，有真实成稿/素材后预览与试写自动换成最近一条。）',
      platform: 'metadream', source_url: '', author: '', published_at: '', sample_missing: true,
    };
  }

  previewWriteRule(ownerId: string, body: any) {
    this.ensureWriteTables();
    let rule: any = null;
    if (body?.rule_id) {
      rule = this.db.get('SELECT * FROM knowledge_write_rules WHERE id=? AND owner_id=?', body.rule_id, ownerId);
      if (!rule) throw new KnowledgeError(404, '回写规则不存在');
    }
    const input = rule
      ? normalizeWriteRule({
          data_type: rule.data_type, provider: rule.provider,
          target: JSON.parse(rule.target_json || '{}'), trigger_type: rule.trigger_type,
          name_template: rule.name_template, conflict_strategy: rule.conflict_strategy,
          enabled: !!rule.enabled,
        })
      : normalizeWriteRule(body);
    try { this.validateWriteTarget(ownerId, input); } catch (e) { throw this.toHttp(e); }
    const sample = this.writeSample(ownerId, input.data_type, body?.source_record_id);
    const fileName = renderNameTemplate(input.name_template, {
      title: sample.title, platform: sample.platform, data_type: input.data_type,
    });
    const state = this.state(ownerId, input.provider);
    const targetPath = input.provider === 'obsidian'
      ? `${input.target.folder}/${fileName}.md`
      : input.provider === 'feishu'
        ? `飞书文档「${fileName}」${input.target.folder_token ? '（指定文件夹）' : '（根目录）'}`
        : `ima ${input.target.knowledge_base_id ? `知识库 ${input.target.knowledge_base_id}` : '笔记'}「${fileName}」`;
    const gate = rule ? this.writeGate(ownerId, rule) : {
      ready: state.enabled && state.permissions.write && this.statusOf(state).status === 'ready',
      blocked_reason: !state.enabled ? '连接未启用（第一重门）'
        : !state.permissions.write ? '回写授权未开（第一重门）'
        : this.statusOf(state).status !== 'ready' ? this.statusOf(state).status_message : null,
    };
    return {
      data_type: input.data_type, provider: input.provider, target: input.target,
      file_name: fileName, target_path: targetPath,
      frontmatter: {
        title: sample.title, data_type: input.data_type, source_platform: sample.platform,
        source_url: sample.source_url, author: sample.author, published_at: sample.published_at,
        written_at: now(), write_rule_id: rule?.id ?? '(保存后生成)',
        metadream_id: '(写入时生成)', saved_from: `knowledge_${input.provider}`, tags: [],
      },
      excerpt: sample.body.slice(0, 500),
      source_record_id: sample.source_record_id,
      sample_missing: sample.sample_missing,
      gate_ready: gate.ready, blocked_reason: gate.blocked_reason,
      credits: 0,
    };
  }

  /** 试写/手动触发一条：双重门+白名单+幂等；失败明示并落记录 */
  async trialWrite(ownerId: string, ruleId: string, body: any = {}) {
    this.ensureWriteTables();
    const rule: any = this.db.get(
      'SELECT * FROM knowledge_write_rules WHERE id=? AND owner_id=?', ruleId, ownerId);
    if (!rule) throw new KnowledgeError(404, '回写规则不存在');
    const gate = this.writeGate(ownerId, rule);
    if (!gate.ready) throw new KnowledgeError(403, `回写被双重门拦下：${gate.blocked_reason}`);
    const input = normalizeWriteRule({
      data_type: rule.data_type, provider: rule.provider,
      target: JSON.parse(rule.target_json || '{}'), trigger_type: rule.trigger_type,
      name_template: rule.name_template, conflict_strategy: rule.conflict_strategy, enabled: true,
    });
    try { this.validateWriteTarget(ownerId, input); } catch (e) { throw this.toHttp(e); }
    const sample = this.writeSample(ownerId, input.data_type, body?.source_record_id);
    if (!sample.body.trim()) throw new KnowledgeError(400, '要回写的数据正文为空，未写入');
    const idem = writeIdempotencyKey(ownerId, ruleId, input.data_type, sample.source_record_id, input.provider);
    const contentHash = sha256(`${sample.title}\n${sample.body}`);
    const prev: any = this.db.get(
      'SELECT * FROM knowledge_write_records WHERE idempotency_key=?', idem);
    if (prev && prev.status === 'ok' && prev.content_hash === contentHash) {
      return {
        rule_id: ruleId, status: 'ok', idempotent: true,
        external_id: prev.external_id, url: prev.url, path: prev.path,
        message: '同一数据同一规则已写过且内容未变，幂等跳过，不产生副本', credits: 0,
      };
    }
    const state = this.state(ownerId, input.provider);
    const fileName = renderNameTemplate(input.name_template, {
      title: sample.title, platform: sample.platform, data_type: input.data_type,
    });
    const metadreamId = `md_${idem.slice(0, 24)}`;
    let result: { external_id: string; url: string | null; path: string | null; message: string; conflict?: boolean };
    try {
      if (input.provider === 'obsidian') {
        const out = await obsidianExport({
          vault_path: state.config.vault_path,
          export_folder: input.target.folder,
          file_name: fileName,
          conflict_strategy: input.conflict_strategy,
          meta: {
            title: sample.title, source_platform: sample.platform || 'metadream',
            source_url: sample.source_url, author: sample.author,
            published_at: sample.published_at, saved_at: now(),
            saved_from: 'knowledge_obsidian', metadream_id: metadreamId, tags: [],
            data_type: input.data_type, written_at: now(), write_rule_id: ruleId,
          },
          content_markdown: sample.body,
          previous_hash: prev?.detail_json ? (JSON.parse(prev.detail_json)?.managed_hash ?? null) : null,
          fetch_image: (url) => this.fetchImage(url),
        });
        result = { external_id: out.external_id, url: null, path: out.path, message: out.message, conflict: out.conflict };
        (result as any).managed_hash = out.content_hash;
      } else if (input.provider === 'feishu') {
        const cli = this.requireLarkCli(state);
        const content = appendSourceSection(sample.body, {
          title: sample.title, data_type: input.data_type, source_platform: sample.platform,
          source_url: sample.source_url, written_at: now(), write_rule_id: ruleId,
          metadream_id: metadreamId, saved_from: 'knowledge_feishu',
        });
        const stdout = await this.runLark(cli, larkCreateDocArgv({
          title: fileName, target_folder_token: input.target.folder_token || undefined,
        }), content);
        const created = parseFeishuCreatedDoc(parseLarkJson(stdout));
        result = { external_id: created.external_id, url: created.url, path: null, message: '已按规则创建飞书文档（以你自己的身份）' };
      } else {
        const content = appendSourceSection(sample.body, {
          title: sample.title, data_type: input.data_type, source_platform: sample.platform,
          source_url: sample.source_url, written_at: now(), write_rule_id: ruleId,
          metadream_id: metadreamId, saved_from: 'knowledge_ima',
        });
        const out = await this.imaClient(state).exportNote(
          fileName, content, input.target.knowledge_base_id || undefined);
        result = { external_id: out.external_id, url: out.url, path: out.path, message: out.message };
      }
    } catch (e) {
      const message = this.errMsg(e);
      this.db.run(
        `INSERT INTO knowledge_write_records
         (id,owner_id,rule_id,idempotency_key,data_type,source_record_id,provider,status,detail_json,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,'failed',?,?,?)
         ON CONFLICT(idempotency_key) DO UPDATE SET status='failed', detail_json=excluded.detail_json, updated_at=excluded.updated_at`,
        prev?.id ?? uid(), ownerId, ruleId, idem, input.data_type, sample.source_record_id,
        input.provider, JSON.stringify({ message, trigger: 'manual' }), now(), now());
      this.db.run('UPDATE knowledge_write_rules SET last_result_json=?, updated_at=? WHERE id=?',
        JSON.stringify({ status: 'failed', message, at: now() }), now(), ruleId);
      this.audit(ownerId, input.provider, 'write_rule_trial', 'error', { rule_id: ruleId, message });
      throw this.toHttp(e);
    }
    this.db.run(
      `INSERT INTO knowledge_write_records
       (id,owner_id,rule_id,idempotency_key,data_type,source_record_id,provider,status,external_id,url,path,content_hash,detail_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,'ok',?,?,?,?,?,?,?)
       ON CONFLICT(idempotency_key) DO UPDATE SET status='ok', external_id=excluded.external_id,
         url=excluded.url, path=excluded.path, content_hash=excluded.content_hash,
         detail_json=excluded.detail_json, updated_at=excluded.updated_at`,
      prev?.id ?? uid(), ownerId, ruleId, idem, input.data_type, sample.source_record_id,
      input.provider, result.external_id, result.url, result.path, contentHash,
      JSON.stringify({ message: result.message, conflict: !!result.conflict, trigger: 'manual', managed_hash: (result as any).managed_hash ?? null }),
      now(), now());
    this.receipt(ownerId, input.provider, 'write_rule', {
      external_id: result.external_id, url: result.url, path: result.path, title: sample.title,
      content_hash: contentHash,
      detail: { rule_id: ruleId, data_type: input.data_type, idempotency_key: idem, conflict: !!result.conflict },
    });
    this.db.run('UPDATE knowledge_write_rules SET last_result_json=?, updated_at=? WHERE id=?',
      JSON.stringify({ status: 'ok', message: result.message, path: result.path, url: result.url, at: now() }),
      now(), ruleId);
    this.audit(ownerId, input.provider, 'write_rule_trial', 'ok', {
      rule_id: ruleId, data_type: input.data_type, external_id: result.external_id, conflict: !!result.conflict,
    });
    return {
      rule_id: ruleId, status: 'ok', idempotent: false,
      external_id: result.external_id, url: result.url, path: result.path,
      message: result.message, conflict: !!result.conflict,
      sample_missing: sample.sample_missing, credits: 0,
    };
  }

  listWriteRecords(ownerId: string, ruleId?: string) {
    this.ensureWriteTables();
    const rows: any[] = (ruleId
      ? this.db.all(`SELECT * FROM knowledge_write_records WHERE owner_id=? AND rule_id=?
                     ORDER BY created_at DESC LIMIT 50`, ownerId, ruleId)
      : this.db.all(`SELECT * FROM knowledge_write_records WHERE owner_id=?
                     ORDER BY created_at DESC LIMIT 50`, ownerId)) as any[];
    return {
      records: rows.map((r) => ({
        id: r.id, rule_id: r.rule_id, data_type: r.data_type,
        source_record_id: r.source_record_id, provider: r.provider, status: r.status,
        external_id: r.external_id, url: r.url, path: r.path,
        detail: (() => { try { return JSON.parse(r.detail_json || '{}'); } catch { return {}; } })(),
        created_at: r.created_at, updated_at: r.updated_at,
      })),
    };
  }

  /* ---------------- 三方读取 ---------------- */

  private async readExternal(state: ConnectorState, externalId: string): Promise<{
    title: string; content_markdown: string; author: string;
    source_url: string; published_at: string; tags: string[];
  }> {
    if (state.provider === 'obsidian') {
      const note = obsidianReadNote(state.config as any, externalId);
      return { ...note };
    }
    if (state.provider === 'feishu') {
      const cli = this.requireLarkCli(state);
      const { kind, token } = parseFeishuExternalId(externalId);
      if (kind === 'minute') {
        const stdout = await this.runLark(cli, larkMinuteDetailArgv(token));
        const parsed = parseFeishuMinuteContent(parseLarkJson(stdout));
        return { ...parsed, author: '', source_url: '', published_at: '', tags: [] };
      }
      const stdout = await this.runLark(cli, larkFetchDocArgv(token));
      const data = parseLarkJson(stdout) ?? stdout;
      const parsed = parseFeishuDocContent(data, '飞书文档');
      return { ...parsed, author: '', source_url: '', published_at: '', tags: [] };
    }
    const client = this.imaClient(state);
    if (externalId.startsWith('wiki:')) {
      const out = await client.readWikiMedia(externalId.slice(5));
      return { ...out, author: '', published_at: '', tags: [] };
    }
    const docId = externalId.startsWith('note:') ? externalId.slice(5) : externalId;
    const out = await client.readNote(docId);
    return { ...out, author: '', source_url: '', published_at: '', tags: [] };
  }

  private async feishuSearch(state: ConnectorState, query: string, limit: number) {
    const cli = this.requireLarkCli(state);
    const stdout = await this.runLark(cli, larkSearchDocsArgv(query, limit));
    const items = parseFeishuSearchItems(parseLarkJson(stdout), 'doc', limit);
    // 妙记一并搜（原料形态）；妙记 scope 未授权时不拖垮文档搜索结果
    try {
      const mStdout = await this.runLark(cli, larkSearchMinutesArgv(query, limit));
      const minutes = parseFeishuSearchItems(parseLarkJson(mStdout), 'minute', limit);
      return [...items, ...minutes].slice(0, limit);
    } catch (e) {
      this.logger.warn(`feishu minutes search skipped: ${this.errMsg(e)}`);
      return items;
    }
  }

  private imaClient(state: ConnectorState): ImaClient {
    return new ImaClient(
      String(state.config.client_id ?? ''), String(state.config.api_key ?? ''));
  }

  private requireLarkCli(state: ConnectorState): string {
    let cli: string | null = null;
    try { cli = resolveLarkCliPath(state.config.lark_cli_path ?? ''); } catch (e) { throw e; }
    if (!cli) {
      throw new KnowledgeError(400,
        '未找到 lark-cli：请在本机安装飞书 CLI 并完成登录授权（lark-cli auth login），或在连接中心填写 lark_cli_path');
    }
    return cli;
  }

  /** 固定 argv、execFile 无 shell；正文经 stdin 传，不进命令行 */
  private runLark(cli: string, argv: string[], stdin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(cli, argv, {
        timeout: 60_000, maxBuffer: 10 * 1024 * 1024, shell: false,
      }, (error: any, stdout: string, stderr: string) => {
        if (error) {
          const detail = String(stderr || error.message || '').slice(0, 400);
          const hint = /auth|login|token|unauthor|permission|scope/i.test(detail)
            ? '（疑似未授权：请在本机运行 lark-cli auth login 以你的飞书身份登录）' : '';
          reject(new KnowledgeError(502, `飞书 CLI 执行失败${hint}：${detail}`));
          return;
        }
        resolve(String(stdout ?? ''));
      });
      if (stdin !== undefined) {
        child.stdin?.on('error', () => { /* CLI 提前退出时忽略 EPIPE */ });
        child.stdin?.end(stdin);
      }
    });
  }

  /** Obsidian 附件下载：/api/images 自有存储直读本地文件，外链 http(s) 下载限 10MB */
  private async fetchImage(url: string): Promise<Buffer | null> {
    if (url.startsWith('/api/images/')) {
      const name = path.basename(url);
      if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
      const file = path.resolve(__dirname, '../../data/images', name);
      try { return fs.readFileSync(file); } catch { return null; }
    }
    if (!/^https?:\/\//i.test(url)) return null;
    const res: any = await (globalThis as any).fetch(url, {
      signal: (AbortSignal as any).timeout ? (AbortSignal as any).timeout(20_000) : undefined,
    });
    if (!res?.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= 10 * 1024 * 1024 ? buf : null;
  }

  /* ---------------- 基础 ---------------- */

  private requireWorkspaceMember(ownerId: string, workspaceId: string) {
    if (!workspaceId) throw new KnowledgeError(400, '缺少 workspace_id');
    const member = this.db.get(
      'SELECT 1 FROM members WHERE workspace_id=? AND user_id=? LIMIT 1', workspaceId, ownerId);
    if (!member) throw new KnowledgeError(403, '无权访问该工作台');
  }

  private receipt(ownerId: string, provider: KnowledgeProvider, action: string, r: {
    external_id: string; source_id?: string | null; workspace_id?: string;
    url?: string | null; path?: string | null; title?: string;
    content_hash?: string; detail?: Record<string, any>;
  }) {
    this.ensureTables();
    this.db.run(
      `INSERT INTO knowledge_receipts
       (id,owner_id,provider,action,external_id,source_id,workspace_id,url,path,title,content_hash,detail_json,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid(), ownerId, provider, action, r.external_id, r.source_id ?? null,
      r.workspace_id ?? null, r.url ?? null, r.path ?? null, r.title ?? null,
      r.content_hash ?? null, JSON.stringify(r.detail ?? {}), now(),
    );
  }

  private audit(ownerId: string, provider: string, action: string, result: string, detail: Record<string, any>) {
    try {
      this.ensureTables();
      this.db.run(
        'INSERT INTO knowledge_audit_logs (id,owner_id,provider,action,result,detail_json,created_at) VALUES (?,?,?,?,?,?,?)',
        uid(), ownerId, provider, action, result, JSON.stringify(detail ?? {}), now(),
      );
    } catch { /* 审计失败不拖垮业务，但已尽力落库 */ }
  }

  private errMsg(e: any): string {
    return String(e?.message ?? e ?? '未知错误').slice(0, 300);
  }

  private toHttp(e: any): Error {
    if (e instanceof HttpException) return e;
    if (e instanceof KnowledgeError) return new HttpException(e.message, e.status);
    return new BadRequestException(this.errMsg(e));
  }
}
