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
  requireProvider, resolveInsideVault, resolveLarkCliPath, sanitizeConfig, sha256,
  validateFeishuToken, validateReadFolders, validateVaultPath,
} from './knowledge-core';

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

  private publicView(state: ConnectorState) {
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
    };
  }

  listConnectors(ownerId: string) {
    return { connectors: KNOWLEDGE_PROVIDERS.map((p) => this.publicView(this.state(ownerId, p))) };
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
    return this.publicView(this.state(ownerId, provider));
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
    const receipts: any = this.db.run(
      'DELETE FROM knowledge_receipts WHERE owner_id=? AND provider=?', ownerId, provider);
    const connectors: any = this.db.run(
      'DELETE FROM knowledge_connectors WHERE owner_id=? AND provider=?', ownerId, provider);
    const deletedReceipts = Number(receipts?.changes ?? 0);
    const deletedConnectors = Number(connectors?.changes ?? 0);
    this.audit(ownerId, provider, 'disconnect', 'ok', {
      deleted_connectors: deletedConnectors, deleted_receipts: deletedReceipts,
    });
    return {
      provider,
      deleted_connectors: deletedConnectors,
      deleted_receipts: deletedReceipts,
      deleted_total: deletedConnectors + deletedReceipts,
      message: '已断开：配置与回执索引已删除，素材库已加入条目保留',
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
