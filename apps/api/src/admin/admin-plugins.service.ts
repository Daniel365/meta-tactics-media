import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StorageService } from '../storage/storage.service';
import { AdminService } from './admin.service';
import { PluginService } from '../plugins/plugin.service';
import { GatewayProxyService } from '../collect/gateway-proxy.service';
import { RealtimeService } from '../realtime/realtime.service';

/**
 * 管理端插件生态一期（surface=admin，host=media-admin）。
 * 与用户端插件严格分离：这里是管理员自己装、自己开关的管理插件，
 * 不配置/不上下架/不管控用户插件（用户插件中心在 3100）。
 * 安全口径（George 定版 2026-12-23）：
 * - 只认自家提供（provider 含 George/元弈）+ GitHub 安装（owner 白名单）；
 * - manifest 以 sha256 校验，管理员逐项确认权限后才可启用/运行，
 *   manifest 变更（hash 不符）必须重新确认；
 * - 只读默认；低风险动作可直写（只写运行记录/提议/审计，标注并审计），
 *   高风险一律「插件提议 → 管理员确认 → 宿主执行/人工执行 → 审计」，
 *   插件永不直接写业务数据（writeMode 只接受 propose）；
 * - 密钥不经插件：配置 schema 拒绝 password/sensitive，接口不回任何密钥明文；
 * - 令牌不跨端：状态只存本端 DB，hosts 必须包含 media-admin 才在本端出现；
 * - 不执行任意插件代码：宿主只按已知 plugin id 执行内置动作，
 *   GitHub 装入的未知插件只有 manifest，动作明示不可运行。
 */

export const ADMIN_PLUGIN_HOST = 'media-admin';
const SLOT_KINDS = ['menu-page', 'dashboard-card', 'row-action', 'batch-action', 'schedule'];
const BUILTIN_IDS = new Set(['admin-ops-inspector', 'admin-anomaly-advisor', 'admin-credits-anomaly']);

interface ManifestAction { id: string; label: string; risk: 'low' | 'high'; mode: 'direct' | 'propose' | 'readonly'; note?: string }
interface Manifest {
  id: string; name: string; version: string; description?: string;
  author?: string; provider?: string; icon?: string;
  surface: string; hosts: string[]; permissions: string[]; slots: string[];
  writeMode: string; actions?: ManifestAction[]; settings?: any[];
  [k: string]: any;
}

const now = () => new Date().toISOString();
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

@Injectable()
export class AdminPluginsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AdminPluginsService.name);
  private tableReady = false;
  private running = new Set<string>();

  constructor(
    private readonly db: StorageService,
    private readonly adminSvc: AdminService,
    @Optional() private readonly userPlugins?: PluginService,
    @Optional() private readonly gateway?: GatewayProxyService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit() {
    try { this.ensureReady(); } catch (e) { this.logger.warn(`admin_plugin_* 初始化延后: ${(e as Error).message}`); }
    // 定时任务 slot 收拢进 Scheduler Registry（间隔在插件配置里，0=关，默认关）
    this.realtime?.registerTask({
      id: 'admin-plugin-schedules', title: '管理插件定时任务', intervalMs: 60_000,
      run: () => this.runDueSchedules(),
    });
  }
  onModuleDestroy() {}

  private get dbReady() { try { return !!this.db?.db; } catch { return false; } }

  private ensureReady() {
    if (!this.dbReady || this.tableReady) return;
    this.db.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_plugin_state (
        plugin_id TEXT PRIMARY KEY,
        enabled INTEGER DEFAULT 0,
        config_json TEXT DEFAULT '{}',
        confirmed_sha256 TEXT,
        confirmed_permissions_json TEXT DEFAULT '[]',
        source TEXT DEFAULT 'builtin',
        repo TEXT,
        installed_at TEXT,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS admin_plugin_proposals (
        id TEXT PRIMARY KEY,
        plugin_id TEXT,
        action TEXT,
        title TEXT,
        detail_json TEXT DEFAULT '{}',
        fingerprint TEXT,
        status TEXT DEFAULT 'pending',
        created_by TEXT,
        decided_by TEXT,
        decision_reason TEXT,
        created_at TEXT,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_admin_plugin_proposals_status ON admin_plugin_proposals(status, created_at);
      CREATE TABLE IF NOT EXISTS admin_plugin_runs (
        id TEXT PRIMARY KEY,
        plugin_id TEXT,
        action TEXT,
        ok INTEGER DEFAULT 1,
        summary TEXT,
        detail_json TEXT DEFAULT '{}',
        actor TEXT,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_admin_plugin_runs_plugin ON admin_plugin_runs(plugin_id, created_at);
    `);
    this.tableReady = true;
  }

  /* ---------------- manifest 读取与校验 ---------------- */

  private pluginsDir(): string {
    let dir = __dirname;
    for (let i = 0; i < 8; i++) {
      const cand = path.join(dir, 'plugins');
      if (fs.existsSync(path.join(cand, 'admin-registry.json'))) return cand;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return path.resolve(__dirname, '../../../../plugins');
  }

  private readManifests(): Array<{ manifest: Manifest; raw: string; sha256: string }> {
    const base = this.pluginsDir();
    const out: Array<{ manifest: Manifest; raw: string; sha256: string }> = [];
    let entries: string[] = [];
    try { entries = fs.readdirSync(base); } catch { return out; }
    for (const entry of entries.sort()) {
      const file = path.join(base, entry, 'manifest.json');
      if (!fs.existsSync(file)) continue;
      try {
        const raw = fs.readFileSync(file, 'utf8');
        const manifest = JSON.parse(raw) as Manifest;
        if (manifest.surface !== 'admin') continue; // 用户端插件不在此出现
        if (!Array.isArray(manifest.hosts) || !manifest.hosts.includes(ADMIN_PLUGIN_HOST)) continue;
        out.push({ manifest, raw, sha256: sha256(raw) });
      } catch (e) {
        this.logger.warn(`管理插件 manifest 读取失败 ${entry}: ${(e as Error).message}`);
      }
    }
    return out;
  }

  /** manifest 校验：自家提供、surface/hosts、slots 五种、writeMode=propose、高风险不得 direct */
  validateManifest(m: any): Manifest {
    const bad = (msg: string) => { throw new BadRequestException(`manifest 校验失败：${msg}`); };
    if (!m || typeof m !== 'object') bad('不是 JSON 对象');
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(String(m.id ?? ''))) bad('id 须为小写字母/数字/连字符');
    if (!String(m.name ?? '').trim()) bad('缺少 name');
    if (!String(m.version ?? '').trim()) bad('缺少 version');
    if (m.surface !== 'admin') bad('surface 必须为 admin（用户插件不进管理端）');
    if (!Array.isArray(m.hosts) || !m.hosts.includes(ADMIN_PLUGIN_HOST)) bad(`hosts 必须包含 ${ADMIN_PLUGIN_HOST}（令牌不跨端）`);
    const provider = String(m.provider ?? m.author ?? '');
    if (!/George|元弈/.test(provider)) bad('只认自家提供（provider 须为 George / 元弈）');
    if (m.writeMode !== 'propose') bad('writeMode 只接受 propose（插件永不直接写业务数据）');
    if (!Array.isArray(m.permissions) || m.permissions.some((p: any) => !/^[a-z][a-z0-9-]*:(read|write)$/.test(String(p)))) {
      bad('permissions 须为形如 ledger:read 的能力声明');
    }
    if (!Array.isArray(m.slots) || m.slots.some((s: any) => !SLOT_KINDS.includes(String(s).split(':')[0]))) {
      bad(`slots 只支持五种扩展点：${SLOT_KINDS.join(' / ')}`);
    }
    for (const a of m.actions ?? []) {
      if (!a?.id || !a?.label) bad('actions 每项须有 id 与 label');
      if (!['low', 'high'].includes(a.risk)) bad(`动作 ${a.id} risk 须为 low/high`);
      if (!['direct', 'propose', 'readonly'].includes(a.mode)) bad(`动作 ${a.id} mode 不合法`);
      if (a.risk === 'high' && a.mode === 'direct') bad(`高风险动作 ${a.id} 不得 direct，必须提议确认`);
    }
    for (const s of m.settings ?? []) {
      if (s?.type === 'password' || s?.sensitive) bad(`配置 ${s?.key} 不得声明密钥项（密钥不经插件）`);
    }
    return m as Manifest;
  }

  private stateOf(pluginId: string): any {
    this.ensureReady();
    if (!this.tableReady) return null;
    return this.db.get('SELECT * FROM admin_plugin_state WHERE plugin_id=?', pluginId) ?? null;
  }

  private upsertState(pluginId: string, patch: Record<string, any>) {
    this.ensureReady();
    const cur = this.stateOf(pluginId);
    const row = {
      plugin_id: pluginId,
      enabled: cur?.enabled ?? 0,
      config_json: cur?.config_json ?? '{}',
      confirmed_sha256: cur?.confirmed_sha256 ?? null,
      confirmed_permissions_json: cur?.confirmed_permissions_json ?? '[]',
      source: cur?.source ?? (BUILTIN_IDS.has(pluginId) ? 'builtin' : 'github'),
      repo: cur?.repo ?? null,
      installed_at: cur?.installed_at ?? now(),
      ...patch,
      updated_at: now(),
    };
    this.db.run(
      `INSERT INTO admin_plugin_state (plugin_id,enabled,config_json,confirmed_sha256,confirmed_permissions_json,source,repo,installed_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(plugin_id) DO UPDATE SET enabled=excluded.enabled, config_json=excluded.config_json,
         confirmed_sha256=excluded.confirmed_sha256, confirmed_permissions_json=excluded.confirmed_permissions_json,
         source=excluded.source, repo=excluded.repo, installed_at=excluded.installed_at, updated_at=excluded.updated_at`,
      row.plugin_id, row.enabled, row.config_json, row.confirmed_sha256, row.confirmed_permissions_json,
      row.source, row.repo, row.installed_at, row.updated_at,
    );
    return row;
  }

  private configOf(manifest: Manifest, state: any): Record<string, any> {
    const defaults: Record<string, any> = {};
    for (const s of manifest.settings ?? []) if (s?.key) defaults[s.key] = s.default;
    let saved: any = {};
    try { saved = JSON.parse(state?.config_json ?? '{}'); } catch { saved = {}; }
    return { ...defaults, ...saved };
  }

  private lastRun(pluginId: string): any {
    if (!this.tableReady) return null;
    const r: any = this.db.get(
      'SELECT id,action,ok,summary,actor,created_at FROM admin_plugin_runs WHERE plugin_id=? ORDER BY created_at DESC LIMIT 1',
      pluginId,
    );
    return r ? { ...r, ok: r.ok === 1 } : null;
  }

  private async bridgeQuickProbe(): Promise<{ connected: boolean; detail: string }> {
    try {
      const res = await fetch('http://127.0.0.1:18472/v1/models', { signal: AbortSignal.timeout(800) });
      if (res.ok) return { connected: true, detail: '本地 Agent 桥在线（127.0.0.1:18472）' };
      return { connected: false, detail: `本地桥端点返回 HTTP ${res.status}，视为未连接` };
    } catch {
      return { connected: false, detail: '本地 Agent 桥未连接（127.0.0.1:18472 不可达）；研判将只给规则汇总' };
    }
  }

  async list() {
    this.ensureReady();
    const items = [];
    for (const { manifest: m, sha256: hash } of this.readManifests()) {
      let valid = true; let invalidReason = '';
      try { this.validateManifest(m); } catch (e) { valid = false; invalidReason = (e as Error).message; }
      const state = this.stateOf(m.id);
      const confirmed = !!state?.confirmed_sha256 && state.confirmed_sha256 === hash;
      const needsReconfirm = !!state?.confirmed_sha256 && state.confirmed_sha256 !== hash;
      let connection = { connected: true, detail: '宿主内置执行（只读/提议），无需外部连接' };
      if (m.id === 'admin-anomaly-advisor') connection = await this.bridgeQuickProbe();
      if (!BUILTIN_IDS.has(m.id)) connection = { connected: false, detail: '仅 manifest 已装入；宿主无此插件执行器，不运行任意代码' };
      items.push({
        id: m.id, name: m.name, version: m.version, description: m.description ?? '',
        author: m.author ?? '', provider: m.provider ?? '', icon: m.icon ?? 'puzzle',
        surface: m.surface, hosts: m.hosts, permissions: m.permissions, slots: m.slots,
        writeMode: m.writeMode, actions: m.actions ?? [], settings: m.settings ?? [],
        config: this.configOf(m, state),
        enabled: state?.enabled === 1,
        source: state?.source ?? (BUILTIN_IDS.has(m.id) ? 'builtin' : 'github'),
        repo: state?.repo ?? null,
        sha256: hash,
        confirmed, needsReconfirm,
        confirmedPermissions: (() => { try { return JSON.parse(state?.confirmed_permissions_json ?? '[]'); } catch { return []; } })(),
        valid, invalidReason,
        runnable: BUILTIN_IDS.has(m.id),
        connection,
        lastRun: this.lastRun(m.id),
      });
    }
    const proposals = this.tableReady
      ? this.db.all('SELECT * FROM admin_plugin_proposals ORDER BY created_at DESC LIMIT 100').map((p: any) => ({
          ...p, detail: (() => { try { return JSON.parse(p.detail_json ?? '{}'); } catch { return {}; } })(),
        }))
      : [];
    const runs = this.tableReady
      ? this.db.all('SELECT id,plugin_id,action,ok,summary,actor,created_at FROM admin_plugin_runs ORDER BY created_at DESC LIMIT 30')
          .map((r: any) => ({ ...r, ok: r.ok === 1 }))
      : [];
    return {
      host: ADMIN_PLUGIN_HOST,
      slotKinds: SLOT_KINDS,
      note: '管理员自装的管理插件，只对本后台生效；不含用户插件管控。低风险动作可直写（标注并审计），高风险提议确认。',
      plugins: items,
      proposals,
      runs,
    };
  }

  private findManifest(id: string) {
    const hit = this.readManifests().find((x) => x.manifest.id === id);
    if (!hit) throw new NotFoundException(`管理插件不存在：${id}`);
    this.validateManifest(hit.manifest);
    return hit;
  }

  private requireConfirmedEnabled(id: string) {
    const { manifest, sha256: hash } = this.findManifest(id);
    const state = this.stateOf(id);
    if (!state?.confirmed_sha256 || state.confirmed_sha256 !== hash) {
      throw new BadRequestException('插件尚未确认权限（或 manifest 已变更需重新确认），请先在插件页逐项确认');
    }
    if (state.enabled !== 1) throw new BadRequestException('插件未启用，请先打开开关');
    return { manifest, hash, state, config: this.configOf(manifest, state) };
  }

  /* ---------------- 开关 / 确认 / 配置（低风险直写，审计） ---------------- */

  toggle(adminId: string, id: string, enabled: boolean) {
    const { sha256: hash } = this.findManifest(id);
    const state = this.stateOf(id);
    if (enabled && (!state?.confirmed_sha256 || state.confirmed_sha256 !== hash)) {
      throw new BadRequestException('启用前须先确认 manifest 权限与 sha256');
    }
    this.upsertState(id, { enabled: enabled ? 1 : 0 });
    this.adminSvc.audit(adminId, `admin-plugin:${enabled ? 'enable' : 'disable'}`, id, { risk: 'low', mode: 'direct' });
    return { id, enabled };
  }

  confirm(adminId: string, id: string, body: any) {
    const { manifest, sha256: hash } = this.findManifest(id);
    if (String(body?.sha256 ?? '') !== hash) {
      throw new BadRequestException('sha256 与当前 manifest 不一致，请刷新后重新确认');
    }
    const granted: string[] = Array.isArray(body?.permissions) ? body.permissions.map(String) : [];
    const missing = manifest.permissions.filter((p) => !granted.includes(p));
    if (missing.length) throw new BadRequestException(`须逐项确认全部权限，尚缺：${missing.join('、')}`);
    this.upsertState(id, {
      confirmed_sha256: hash,
      confirmed_permissions_json: JSON.stringify(manifest.permissions),
      enabled: 1,
    });
    this.adminSvc.audit(adminId, 'admin-plugin:confirm', id, { sha256: hash, permissions: manifest.permissions });
    return { id, confirmed: true, enabled: true, sha256: hash };
  }

  saveConfig(adminId: string, id: string, body: any) {
    const { manifest } = this.findManifest(id);
    const input = (body?.config && typeof body.config === 'object') ? body.config : {};
    const schema = new Map((manifest.settings ?? []).map((s: any) => [s.key, s]));
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      const s: any = schema.get(k);
      if (!s) throw new BadRequestException(`未知配置项：${k}（密钥与未声明项不经插件）`);
      if (s.type === 'number') {
        const n = Number(v);
        if (!Number.isFinite(n)) throw new BadRequestException(`配置 ${k} 须为数字`);
        if (s.min !== undefined && n < s.min) throw new BadRequestException(`配置 ${k} 不得小于 ${s.min}`);
        if (s.max !== undefined && n > s.max) throw new BadRequestException(`配置 ${k} 不得大于 ${s.max}`);
        clean[k] = n;
      } else if (s.type === 'boolean') clean[k] = !!v;
      else clean[k] = String(v ?? '').slice(0, 500);
    }
    const state = this.stateOf(id);
    const merged = { ...this.configOf(manifest, state), ...clean };
    this.upsertState(id, { config_json: JSON.stringify(merged) });
    this.adminSvc.audit(adminId, 'admin-plugin:config', id, { keys: Object.keys(clean), risk: 'low', mode: 'direct' });
    return { id, config: merged };
  }

  /* ---------------- GitHub 安装（自家 owner 白名单 + sha256 + 权限确认） ---------------- */

  private githubOwners(): string[] {
    const extra = String(process.env.ADMIN_PLUGIN_GITHUB_OWNERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return [...new Set(['Daniel365', ...extra])];
  }

  private async fetchGithubManifest(body: any) {
    const repo = String(body?.repo ?? '').trim();
    const ref = String(body?.ref ?? 'main').trim() || 'main';
    const filePath = String(body?.path ?? 'manifest.json').trim() || 'manifest.json';
    const m = repo.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/);
    if (!m) throw new BadRequestException('仓库须为 owner/repo 形式');
    if (!this.githubOwners().some((o) => o.toLowerCase() === m[1].toLowerCase())) {
      throw new BadRequestException(`只认自家 GitHub 账号（白名单：${this.githubOwners().join('、')}），不开放第三方自助上架`);
    }
    if (filePath.includes('..') || filePath.startsWith('/') || !filePath.endsWith('.json')) {
      throw new BadRequestException('manifest 路径不合法');
    }
    const url = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${encodeURIComponent(ref)}/${filePath.split('/').map(encodeURIComponent).join('/')}`;
    let raw: string;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json,text/plain' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      raw = await res.text();
    } catch (e) {
      throw new BadRequestException(`拉取 GitHub manifest 失败：${(e as Error).message}（${url}）`);
    }
    if (Buffer.byteLength(raw, 'utf8') > 64 * 1024) throw new BadRequestException('manifest 过大（上限 64KB）');
    let manifest: Manifest;
    try { manifest = JSON.parse(raw); } catch { throw new BadRequestException('manifest 不是合法 JSON'); }
    this.validateManifest(manifest);
    return { repo, ref, path: filePath, url, raw, manifest, sha256: sha256(raw) };
  }

  async githubPreview(adminId: string, body: any) {
    const hit = await this.fetchGithubManifest(body);
    this.adminSvc.audit(adminId, 'admin-plugin:github_preview', hit.manifest.id, { repo: hit.repo, ref: hit.ref, sha256: hit.sha256 });
    return {
      repo: hit.repo, ref: hit.ref, path: hit.path, url: hit.url, sha256: hit.sha256,
      manifest: hit.manifest,
      note: '预览未安装。确认权限与 sha256 后点安装，manifest 将写入 plugins/<id>/，插件默认关闭待确认启用。',
    };
  }

  async githubInstall(adminId: string, body: any) {
    const hit = await this.fetchGithubManifest(body);
    if (String(body?.sha256 ?? '') !== hit.sha256) {
      throw new BadRequestException('sha256 与预览不一致（仓库内容可能已变更），请重新预览确认');
    }
    const granted: string[] = Array.isArray(body?.permissions) ? body.permissions.map(String) : [];
    const missing = hit.manifest.permissions.filter((p) => !granted.includes(p));
    if (missing.length) throw new BadRequestException(`须逐项确认全部权限，尚缺：${missing.join('、')}`);
    const dir = path.join(this.pluginsDir(), hit.manifest.id);
    const file = path.join(dir, 'manifest.json');
    if (fs.existsSync(file)) {
      const curHash = sha256(fs.readFileSync(file, 'utf8'));
      if (curHash !== hit.sha256 && body?.overwrite !== true) {
        throw new BadRequestException('同 id 插件已存在且 manifest 不同；确认覆盖请勾选覆盖并填写原因');
      }
      if (curHash !== hit.sha256 && !String(body?.reason ?? '').trim()) {
        throw new BadRequestException('覆盖已有插件须填写原因（记入审计）');
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, hit.raw.endsWith('\n') ? hit.raw : `${hit.raw}\n`, 'utf8');
    // 装入后默认关闭、未确认：管理员在列表里再次确认 sha256/权限才启用
    this.upsertState(hit.manifest.id, {
      enabled: 0, confirmed_sha256: null, confirmed_permissions_json: '[]',
      source: 'github', repo: `${hit.repo}@${hit.ref}:${hit.path}`, installed_at: now(),
    });
    this.adminSvc.audit(adminId, 'admin-plugin:github_install', hit.manifest.id, {
      repo: hit.repo, ref: hit.ref, path: hit.path, sha256: hit.sha256,
      permissions: hit.manifest.permissions, reason: String(body?.reason ?? ''),
    });
    return { id: hit.manifest.id, installed: true, enabled: false, sha256: hit.sha256, note: '已装入 manifest，默认关闭；请在列表确认权限后启用。宿主不执行任意插件代码。' };
  }

  /* ---------------- 运行记录 / 提议 ---------------- */

  private recordRun(pluginId: string, action: string, ok: boolean, summary: string, detail: any, actor: string) {
    this.ensureReady();
    const id = randomUUID().replace(/-/g, '');
    if (this.tableReady) {
      this.db.run(
        'INSERT INTO admin_plugin_runs (id,plugin_id,action,ok,summary,detail_json,actor,created_at) VALUES (?,?,?,?,?,?,?,?)',
        id, pluginId, action, ok ? 1 : 0, summary, JSON.stringify(detail ?? {}), actor, now(),
      );
    }
    return id;
  }

  private addProposal(pluginId: string, action: string, title: string, detail: any, fingerprint: string, actor: string) {
    this.ensureReady();
    if (!this.tableReady) return null;
    // 同一指纹只提议一次：pending 复用并刷新标题/明细（次数变化不新开一条）；
    // 已确认/已驳回的不再重生（旧逻辑只查 pending，驳回后下次扫描又冒出来）。
    // 兼容旧指纹尾缀 :次数（fingerprint 或 fingerprint:任意）。
    const dup: any = this.db.get(
      "SELECT id,status FROM admin_plugin_proposals WHERE fingerprint=? OR substr(fingerprint,1,length(?)+1)=?||':' ORDER BY created_at DESC LIMIT 1",
      fingerprint, fingerprint, fingerprint,
    );
    if (dup && dup.status === 'pending') {
      this.db.run('UPDATE admin_plugin_proposals SET title=?, detail_json=? WHERE id=?', title, JSON.stringify(detail ?? {}), dup.id);
      return { id: dup.id, deduped: true };
    }
    if (dup) return { id: dup.id, deduped: true, decided: true };
    const id = randomUUID().replace(/-/g, '');
    this.db.run(
      `INSERT INTO admin_plugin_proposals (id,plugin_id,action,title,detail_json,fingerprint,status,created_by,created_at)
       VALUES (?,?,?,?,?,?,'pending',?,?)`,
      id, pluginId, action, title, JSON.stringify(detail ?? {}), fingerprint, actor, now(),
    );
    return { id, deduped: false };
  }

  decideProposal(adminId: string, proposalId: string, body: any) {
    this.ensureReady();
    const p: any = this.db.get('SELECT * FROM admin_plugin_proposals WHERE id=?', proposalId);
    if (!p) throw new NotFoundException('提议不存在');
    if (p.status !== 'pending') throw new BadRequestException(`提议已处理（${p.status}），不可重复决定`);
    const decision = String(body?.decision ?? '');
    if (!['approve', 'reject'].includes(decision)) throw new BadRequestException('decision 须为 approve/reject');
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写决定原因（记入审计）');
    // 高风险提议确认后不由插件执行：退分等动作到对应管理页人工执行，宿主只留痕
    const status = decision === 'approve' ? 'approved_manual' : 'rejected';
    this.db.run(
      'UPDATE admin_plugin_proposals SET status=?, decided_by=?, decision_reason=?, decided_at=? WHERE id=?',
      status, adminId, reason, now(), proposalId,
    );
    this.adminSvc.audit(adminId, `admin-plugin:proposal_${decision}`, proposalId, {
      plugin: p.plugin_id, action: p.action, reason, risk: 'high', mode: 'propose',
    });
    return {
      id: proposalId, status,
      note: decision === 'approve' ? '已确认。插件不直接执行：请到「用户管理」按提议金额人工调账并填写原因。' : '已驳回。',
    };
  }

  /* ---------------- 首批三插件动作 ---------------- */

  async run(adminId: string, id: string, actionId: string) {
    const { manifest, config } = this.requireConfirmedEnabled(id);
    const action = (manifest.actions ?? []).find((a) => a.id === actionId);
    if (!action) throw new BadRequestException(`插件 ${id} 无动作 ${actionId}`);
    if (action.mode === 'propose') {
      throw new BadRequestException('高风险动作只能由插件生成提议、管理员确认，不能直接运行执行');
    }
    if (!BUILTIN_IDS.has(id)) {
      throw new BadRequestException('宿主无此插件执行器（不运行任意代码），动作不可运行');
    }
    if (this.running.has(id)) throw new BadRequestException('该插件正在运行，请稍后再试');
    this.running.add(id);
    try {
      let result: any;
      if (id === 'admin-ops-inspector') result = await this.runInspection(config);
      else if (id === 'admin-anomaly-advisor') result = await this.runAdvice(config);
      else result = this.runCreditsScan(config, adminId);
      const runId = this.recordRun(id, actionId, result.ok !== false, result.summary, result, adminId);
      this.adminSvc.audit(adminId, `admin-plugin:run:${actionId}`, id, {
        risk: action.risk, mode: action.mode, summary: result.summary,
      });
      return { runId, pluginId: id, action: actionId, risk: action.risk, mode: action.mode, ...result };
    } finally {
      this.running.delete(id);
    }
  }

  private async probePort(name: string, port: number, host: string, timeoutMs: number) {
    const started = Date.now();
    try {
      const res = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      return { name, port, host, up: true, status: res.status, latencyMs: Date.now() - started, detail: `HTTP ${res.status}` };
    } catch (e) {
      return { name, port, host, up: false, status: 0, latencyMs: Date.now() - started, detail: (e as Error)?.name === 'TimeoutError' ? '超时' : '连接失败' };
    }
  }

  private async runInspection(config: Record<string, any>) {
    const timeout = Math.min(10000, Math.max(300, Number(config.probeTimeoutMs) || 1500));
    const targets: Array<[string, number, string]> = [
      ['梦媒前台', 3100, '127.0.0.1'], ['梦媒 API', 3101, '127.0.0.1'],
      ['梦媒后台', 3102, '127.0.0.1'], ['梦媒 Agent', 3103, '127.0.0.1'],
      ['官网', 3200, 'localhost'],
      ['网关控制台', 3300, '127.0.0.1'], ['网关 API', 3301, '127.0.0.1'], ['网关后台', 3302, '127.0.0.1'],
    ];
    const ports = await Promise.all(targets.map(([n, p, h]) => this.probePort(n, p, h, timeout)));
    let channels: any[] = [];
    let channelError = '';
    try {
      const remote: any = await this.gateway?.channels();
      channels = (Array.isArray(remote) ? remote : []).map((c: any) => ({
        name: String(c?.name ?? c?.channel ?? '未知通道'),
        available: c?.available ?? c?.health?.available ?? null,
        detail: String(c?.reason ?? c?.health?.reason ?? ''),
      }));
    } catch (e) { channelError = (e as Error).message; }
    let sync: any[] = [];
    try {
      sync = this.db.all('SELECT endpoint,kind,last_status,last_error,item_count,last_synced_at,last_checked_at FROM gateway_sync_state ORDER BY kind,endpoint');
    } catch { sync = []; }
    const down = ports.filter((p) => !p.up);
    const syncBad = sync.filter((s: any) => s.last_status === 'error'); // not_modified=ETag未变属正常，旧逻辑误报
    const alerts = [
      ...down.map((p) => `${p.name}（${p.port}）未响应：${p.detail}`),
      ...syncBad.map((s: any) => `网关目录同步异常 ${s.kind}/${s.endpoint}：${s.last_status}${s.last_error ? `（${s.last_error}）` : ''}`),
      ...(this.gateway && !this.gateway.configured ? ['网关 internal key 未配置（只报状态，不读密钥）'] : []),
      ...(channelError ? [`采集通道查询失败：${channelError}`] : []),
    ];
    return {
      ok: alerts.length === 0,
      summary: alerts.length ? `巡检发现 ${alerts.length} 项异常` : '巡检正常：端口、通道与同步状态无异常',
      ports, channels, channelSource: channels.length ? 'gateway' : 'none',
      gatewayConfigured: !!this.gateway?.configured,
      sync, alerts, checkedAt: now(),
    };
  }

  private tableExists(name: string): boolean {
    try {
      return !!this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", name);
    } catch { return false; }
  }

  private async runAdvice(config: Record<string, any>) {
    const hours = Math.min(720, Math.max(1, Number(config.lookbackHours) || 24));
    const since = new Date(Date.now() - hours * 3600_000).toISOString();
    const auditTop = this.tableExists('admin_audit_logs')
      ? this.db.all('SELECT action, COUNT(*) AS n FROM admin_audit_logs WHERE created_at>=? GROUP BY action ORDER BY n DESC LIMIT 10', since)
      : [];
    let risk: any[] = [];
    try {
      // risk_alerts 时间列是 received_at（无 created_at）
      risk = this.tableExists('risk_alerts')
        ? this.db.all('SELECT status, COUNT(*) AS n FROM risk_alerts WHERE received_at>=? GROUP BY status', since)
        : [];
    } catch { risk = []; }
    const ledgerAgg: any = this.tableExists('ledger')
      ? this.db.get(
          `SELECT COUNT(*) AS n,
                  SUM(CASE WHEN delta<0 THEN 1 ELSE 0 END) AS deductions,
                  SUM(CASE WHEN balance_after<0 THEN 1 ELSE 0 END) AS negative_balance,
                  SUM(CASE WHEN ABS(delta)>=1000 AND NOT (delta>0 AND kind IN ('membership','topup','invite_bonus','coupon_redeem','refund')) THEN 1 ELSE 0 END) AS large_moves
           FROM ledger WHERE created_at>=?`, since)
      : { n: 0, deductions: 0, negative_balance: 0, large_moves: 0 };
    const pendingProposals: any = this.tableReady
      ? this.db.get("SELECT COUNT(*) AS n FROM admin_plugin_proposals WHERE status='pending'")
      : { n: 0 };

    const suggestions: string[] = [];
    if (Number(ledgerAgg?.negative_balance) > 0) suggestions.push(`账本有 ${ledgerAgg.negative_balance} 条负余额流水，建议跑「积分异常检测」核对。`);
    if (Number(ledgerAgg?.large_moves) > 0) suggestions.push(`窗口内大额积分变动 ${ledgerAgg.large_moves} 条，建议抽查关联单号与操作人。`);
    const riskOpen = (risk as any[]).filter((r) => !['resolved', 'ignored', 'closed'].includes(String(r.status))).reduce((s, r) => s + Number(r.n || 0), 0);
    if (riskOpen > 0) suggestions.push(`风控告警未处理 ${riskOpen} 条，建议到「风控告警」处理（封禁须管理员确认）。`);
    if (Number(pendingProposals?.n) > 0) suggestions.push(`管理插件待确认提议 ${pendingProposals.n} 条，请逐条确认或驳回。`);
    if (!suggestions.length) suggestions.push('窗口内未发现明显异常信号，保持巡检与定时扫描即可。');

    let bridge: any = { connected: false, detail: '未检测' };
    let modelAdvice = '';
    try {
      const probe: any = await this.userPlugins?.probe('local-agent-bridge');
      if (probe) bridge = { connected: !!probe.ok, detail: String(probe.detail ?? ''), url: probe.url ?? null, agents: probe.agents ?? [] };
    } catch (e) {
      bridge = { connected: false, detail: `本地桥探测失败：${(e as Error).message}` };
    }
    if (bridge.connected && bridge.url) {
      // 只把聚合计数发给本机桥，不发邮箱/密钥/明细；失败明示并回落规则建议
      try {
        const base = String(bridge.url).replace(/\/v1\/models$/, '');
        const modelsRes = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(3000) });
        const models: any = await modelsRes.json().catch(() => null);
        const model = models?.data?.[0]?.id;
        if (model) {
          const res = await fetch(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout(25000),
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: '你是后台运维研判助手。只根据聚合计数给只读建议，不要求执行任何写操作。用中文，3 条以内。' },
                { role: 'user', content: JSON.stringify({ hours, auditTop, risk, ledgerAgg, pendingProposals: pendingProposals?.n ?? 0 }) },
              ],
            }),
          });
          const data: any = await res.json().catch(() => null);
          modelAdvice = String(data?.choices?.[0]?.message?.content ?? '').trim();
          if (!modelAdvice) bridge.detail += '；桥已连接但模型未返回研判文本，已回落规则建议';
        } else {
          bridge.detail += '；桥已连接但无可用模型，已回落规则建议';
        }
      } catch (e) {
        bridge.detail += `；模型研判调用失败（${(e as Error).message}），已回落规则建议`;
      }
    }
    return {
      ok: true,
      summary: bridge.connected
        ? (modelAdvice ? '已接本地桥生成只读研判建议' : '本地桥已连接，规则汇总建议已生成')
        : '本地桥未连接：已生成规则汇总建议（未假装 AI 研判）',
      bridge, hours, auditTop, risk, ledger: ledgerAgg,
      pendingProposals: Number(pendingProposals?.n ?? 0),
      suggestions, modelAdvice, checkedAt: now(),
      note: '只读建议：不执行封禁、退款或改配置；高风险动作须走提议确认。',
    };
  }

  private runCreditsScan(config: Record<string, any>, actor: string) {
    const days = Math.min(365, Math.max(1, Number(config.lookbackDays) || 30));
    const large = Math.min(100000, Math.max(10, Number(config.largeDelta) || 1000));
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    const findings: any[] = [];
    const proposals: any[] = [];

    // 1) 同一关联号短时重复扣分（最像误扣）→ 高风险退分提议
    // reference 是内容/任务关联号，同一素材隔数小时/数天再次转写、成稿会再次扣分，
    // 那是再次使用不是重复扣：旧逻辑按 reference 全窗口计数，把历史正常复用全报异常
    // （如同一素材 7 天内转写 70 次）。只认 10 分钟内同额连扣的簇，并扣除该关联号
    // 已退金额（旧逻辑不看 refund 流水，已退的还会再提议退一次）。
    const chargeRows = this.db.all<any>(
      `SELECT user_id, kind, reference, delta, created_at FROM ledger
       WHERE created_at>=? AND delta<0 AND reference IS NOT NULL AND reference<>''
       ORDER BY created_at ASC LIMIT 20000`, since);
    const refundByRef = new Map<string, number>();
    for (const r of this.db.all<any>(
      "SELECT user_id, reference, SUM(delta) AS s FROM ledger WHERE kind='refund' AND delta>0 AND reference IS NOT NULL AND reference<>'' GROUP BY user_id, reference")) {
      refundByRef.set(`${r.user_id}|${r.reference}`, Number(r.s) || 0);
    }
    const byRef = new Map<string, any[]>();
    for (const r of chargeRows) {
      const key = `${r.user_id}|${r.kind}|${r.reference}|${r.delta}`;
      if (!byRef.has(key)) byRef.set(key, []);
      byRef.get(key)!.push(r);
    }
    let suppressedSpaced = 0;
    let suppressedRefunded = 0;
    for (const rows of byRef.values()) {
      if (rows.length < 2) continue;
      const clusters: any[][] = [[rows[0]]];
      for (let i = 1; i < rows.length; i++) {
        const gap = (Date.parse(rows[i].created_at) - Date.parse(rows[i - 1].created_at)) / 1000;
        if (gap >= 0 && gap <= 600) clusters[clusters.length - 1].push(rows[i]);
        else clusters.push([rows[i]]);
      }
      const dupClusters = clusters.filter((c) => c.length > 1);
      if (!dupClusters.length) { suppressedSpaced++; continue; }
      const r = rows[0];
      const extra = dupClusters.reduce((s, c) => s + c.length - 1, 0);
      const gross = Math.abs(Number(r.delta)) * extra;
      const alreadyRefunded = refundByRef.get(`${r.user_id}|${r.reference}`) ?? 0;
      const refund = Math.max(0, gross - alreadyRefunded);
      if (refund <= 0) { suppressedRefunded++; continue; }
      const firstAt = dupClusters[0][0].created_at;
      const lastAt = dupClusters[dupClusters.length - 1][dupClusters[dupClusters.length - 1].length - 1].created_at;
      const n = dupClusters.reduce((s, c) => s + c.length, 0);
      findings.push({ type: 'duplicate_reference', severity: 'high', user_id: r.user_id, kind: r.kind, reference: r.reference, delta: r.delta, n, totalCharges: rows.length, first_at: firstAt, last_at: lastAt, alreadyRefunded, suggestedRefund: refund });
      const p = this.addProposal(
        'admin-credits-anomaly', 'refund-proposal',
        `疑似重复扣分：用户 ${String(r.user_id).slice(0, 12)}… ${r.kind} 关联 ${r.reference} 10 分钟内连扣 ${n} 次，提议退 ${refund} 积分`,
        { userId: r.user_id, kind: r.kind, reference: r.reference, delta: r.delta, count: n, totalCharges: rows.length, suggestedRefund: refund, alreadyRefunded, firstAt, lastAt },
        `dup-ref:${r.user_id}:${r.kind}:${r.reference}:${r.delta}`, actor,
      );
      if (p && !p.decided) proposals.push(p);
    }

    // 2) 短时间内同额重复扣（不同关联也算疑似）
    const recent = this.db.all<any>(
      `SELECT id,user_id,kind,reference,delta,created_at FROM ledger
       WHERE created_at>=? AND delta<0 ORDER BY created_at DESC LIMIT 5000`, since);
    const groups = new Map<string, any[]>();
    for (const r of recent) {
      const key = `${r.user_id}|${r.kind}|${r.delta}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    let rapidDup = 0;
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      const sorted = rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      for (let i = 1; i < sorted.length && rapidDup < 20; i++) {
        const gap = (Date.parse(sorted[i].created_at) - Date.parse(sorted[i - 1].created_at)) / 1000;
        if (gap >= 0 && gap <= 120 && sorted[i].reference !== sorted[i - 1].reference) {
          rapidDup++;
          findings.push({
            type: 'rapid_same_amount', severity: 'medium',
            user_id: sorted[i].user_id, kind: sorted[i].kind, delta: sorted[i].delta,
            gapSeconds: Math.round(gap), at: sorted[i].created_at,
            references: [sorted[i - 1].reference, sorted[i].reference],
          });
        }
      }
    }

    // 3) 负余额 / 大额变动
    const negative = this.db.all<any>(
      `SELECT id,user_id,kind,reference,delta,balance_after,created_at FROM ledger
       WHERE created_at>=? AND balance_after<0 ORDER BY created_at DESC LIMIT 20`, since);
    for (const r of negative) findings.push({ type: 'negative_balance', severity: 'high', ...r });
    // 会员/充值/邀请/兑换到账是大额正入账，属正常业务，不报异常
    const largeMoves = this.db.all<any>(
      `SELECT id,user_id,kind,reference,delta,balance_after,created_at FROM ledger
       WHERE created_at>=? AND ABS(delta)>=?
         AND NOT (delta>0 AND kind IN ('membership','topup','invite_bonus','coupon_redeem','refund'))
       ORDER BY ABS(delta) DESC LIMIT 20`, since, large);
    for (const r of largeMoves) findings.push({ type: 'large_move', severity: 'medium', ...r });

    // 4) 刷分模式：单用户短时高频入账
    const farming = this.db.all<any>(
      `SELECT user_id, substr(created_at,1,13) AS hour, COUNT(*) AS n, SUM(delta) AS gained
       FROM ledger WHERE created_at>=? AND delta>0
       GROUP BY user_id, hour HAVING COUNT(*)>=20 ORDER BY n DESC LIMIT 20`, since);
    for (const r of farming) findings.push({ type: 'rapid_gain', severity: 'medium', ...r });

    // 5) 余额对账：balances 与最新流水 balance_after 不一致
    let mismatches: any[] = [];
    try {
      mismatches = this.db.all<any>(
        `SELECT b.user_id, b.credits AS balance, l.balance_after AS ledger_balance, l.created_at
         FROM balances b
         JOIN ledger l ON l.id = (SELECT id FROM ledger WHERE user_id=b.user_id ORDER BY created_at DESC, rowid DESC LIMIT 1)
         WHERE b.credits <> l.balance_after LIMIT 20`);
    } catch { mismatches = []; }
    for (const r of mismatches) findings.push({ type: 'balance_mismatch', severity: 'high', ...r });

    return {
      ok: findings.length === 0,
      summary: findings.length
        ? `扫描发现 ${findings.length} 项异常，生成/复用退分提议 ${proposals.length} 条（只提议不执行）`
        : `扫描完成（近 ${days} 天）：未发现重复扣、负余额、刷分或对账不一致`,
      days, largeDelta: large, findings, proposals, suppressedSpaced, suppressedRefunded, checkedAt: now(),
      suppressedNote: (suppressedSpaced || suppressedRefunded)
        ? `已排除误报：同关联号间隔复用 ${suppressedSpaced} 组、已退清 ${suppressedRefunded} 组，不计异常`
        : '',
      note: '退分提议须管理员确认，确认后到「用户管理」人工调账；插件不直接动积分。',
    };
  }

  /* ---------------- 定时任务 slot ---------------- */

  private async runDueSchedules() {
    if (!this.dbReady) return;
    try {
      this.ensureReady();
      for (const { manifest: m, sha256: hash } of this.readManifests()) {
        if (!BUILTIN_IDS.has(m.id) || !m.slots?.includes('schedule')) continue;
        const state = this.stateOf(m.id);
        if (!state || state.enabled !== 1 || state.confirmed_sha256 !== hash) continue;
        const config = this.configOf(m, state);
        const minutes = Number(config.scheduleMinutes) || 0;
        if (minutes <= 0) continue;
        const last = this.lastRun(m.id);
        const due = !last || (Date.now() - Date.parse(last.created_at)) >= minutes * 60_000;
        if (!due) continue;
        const action = (m.actions ?? []).find((a) => a.mode === 'direct');
        if (!action) continue;
        this.logger.log(`管理插件定时运行 ${m.id}/${action.id}（每 ${minutes} 分钟）`);
        await this.run('system:schedule', m.id, action.id).catch((e) =>
          this.logger.warn(`定时运行失败 ${m.id}: ${(e as Error).message}`));
      }
    } catch (e) {
      this.logger.warn(`管理插件定时检查失败: ${(e as Error).message}`);
    }
  }
}
